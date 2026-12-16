import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { PtySession } from './pty';
import { Session, SessionState, SessionAgent, CreateSessionOptions, JiraIssue, PrPasteRequest, PrPastePreparation, PrPasteResult } from './types';
import { BrowserWindow } from 'electron';
import {
  tmuxSessionName, hasTmuxSession, createTmuxSession,
  getSessionInfo, listSmithSessions, killTmuxSession, getPanePid, isAgentTmuxAlive,
  isLegacyOpenCodeRuntime, snapshotTmux, TmuxSnapshot, inspectAgentPrompt,
} from './tmux';
import { PollableSession, readSessionState, detectStateFromPane } from './statePoller';
import { parsePrPasteRequest, promptPasteBlocker, prPasteText } from './agentPromptPolicy';
import { formatRef } from './githubPrLists';
import { isTerminalQueryResponse } from './termColors';
import { ensureWhitelistConfig } from './whitelist';
import { ArchivedRow, selectDemotionCandidates } from './archivePolicy';

interface SessionRow {
  id: string;
  name: string;
  working_dir: string;
  project: string | null;
  agent: SessionAgent;
  agent_session_id: string | null;
  state: SessionState;
  dead: number;
  archived: number;
  archived_at: string | null;
  sort_order: number;
  created_at: string;
  last_active: string;
  jira_key: string | null;
  jira_data: string | null;
}

interface PrPasteToken {
  token: string;
  request: PrPasteRequest;
  agent: SessionAgent;
  pty: PtySession;
  expiresAt: number;
  ready: boolean;
  revision: number;
  resized: boolean;
}

const PR_PASTE_PREPARATION_TTL_MS = 2000;
const PR_PASTE_SNAPSHOT_ATTEMPTS = 3;
const PR_PASTE_SETTLE_INTERVAL_MS = 50;

export class SessionManager {
  private db!: Database.Database;
  // Panel-instance-keyed PTY attachments (multiple panels can attach to the same session's tmux)
  private ptyAttachments: Map<string, PtySession> = new Map();
  private panelToSession: Map<string, string> = new Map();
  private dataDir: string;
  private window: BrowserWindow | null = null;
  private sessionsRestored = false;
  // IDs of sessions whose tmux is currently being created. The state poller
  // skips these to avoid a race where the poller marks a session dead before
  // its tmux session finishes spawning.
  private pendingTmuxIds = new Set<string>();
  // Per-session in-flight tmux creations. `restoreSessions` and renderer-driven
  // `ptyAttach` calls race on startup; without this both pass the has-session
  // check, the loser gets tmux's "duplicate session" error, and a perfectly
  // healthy session is marked dead.
  private tmuxCreating = new Map<string, Promise<void>>();
  // IDs of archived sessions whose copilot tmux is still alive ("warm").
  // Runtime only — reconciled against real tmux state, never persisted.
  private warmIds = new Set<string>();
  // Per-session promise queues serialising lifecycle operations.
  private locks = new Map<string, Promise<unknown>>();
  private prPastePreparations = new Map<string, PrPasteToken>();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  /**
   * Serialise lifecycle operations (archive/unarchive/revive/destroy/reap/evict)
   * per session id, so that e.g. the reaper cannot kill a tmux session that a
   * concurrent restore has just recreated. Re-check eligibility inside `fn` —
   * holding the lock is not enough if the decision was made outside it.
   */
  private withSessionLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const next = prev.catch(() => { /* previous failure must not block the queue */ }).then(fn);
    this.locks.set(id, next);
    void next.catch(() => { /* handled by the caller */ }).finally(() => {
      if (this.locks.get(id) === next) this.locks.delete(id);
    });
    return next;
  }

  setWindow(win: BrowserWindow | null): void {
    this.window = win;
  }

  async initialize(): Promise<void> {
    fs.mkdirSync(this.dataDir, { recursive: true });

    this.db = new Database(path.join(this.dataDir, 'sessions.db'));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        working_dir TEXT NOT NULL,
        project TEXT,
        state TEXT DEFAULT 'idle',
        dead INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        last_active TEXT NOT NULL
      )
    `);

    // Migration-safe additions
    try { this.db.exec('ALTER TABLE sessions ADD COLUMN jira_key TEXT'); } catch { /* already exists */ }
    try { this.db.exec('ALTER TABLE sessions ADD COLUMN jira_data TEXT'); } catch { /* already exists */ }
    try { this.db.exec('ALTER TABLE sessions ADD COLUMN archived INTEGER DEFAULT 0'); } catch { /* already exists */ }
    try { this.db.exec('ALTER TABLE sessions ADD COLUMN sort_order INTEGER DEFAULT 0'); } catch { /* already exists */ }
    try { this.db.exec('ALTER TABLE sessions ADD COLUMN archived_at TEXT'); } catch { /* already exists */ }
    const columns = this.db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
    if (!columns.some((column) => column.name === 'agent')) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN agent TEXT NOT NULL DEFAULT 'copilot'");
    }
    if (!columns.some((column) => column.name === 'agent_session_id')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN agent_session_id TEXT');
    }

    // `dead` is meaningless for an archived session: before archived sessions
    // were excluded from polling, every launch after a reboot flipped them to
    // dead = 1 (their tmux was gone), so they rendered as DEAD even though
    // restoring them worked. Clear it once.
    this.db.prepare('UPDATE sessions SET dead = 0 WHERE archived = 1 AND dead = 1').run();

    // Backfill sort_order for existing rows that have 0
    const unordered = this.db.prepare('SELECT id FROM sessions WHERE sort_order = 0 ORDER BY created_at ASC').all() as any[];
    if (unordered.length > 1) {
      const update = this.db.prepare('UPDATE sessions SET sort_order = ? WHERE id = ?');
      const tx = this.db.transaction(() => {
        unordered.forEach((row: any, i: number) => update.run(i + 1, row.id));
      });
      tx();
    }

    // Ensure Jira whitelist config exists (creates default on first run)
    ensureWhitelistConfig(this.dataDir);
  }

  // Called from the renderer:ready IPC event, after the window is set,
  // so PTY events are never emitted while this.window is null.
  async restoreSessions(): Promise<void> {
    if (this.sessionsRestored) return;
    this.sessionsRestored = true;

    // Clean up orphaned tmux sessions (no matching DB row)
    await this.cleanupOrphanedSessions();

    // Establish which archived sessions still have a live copilot tmux. A
    // previous run may have left some alive (e.g. a crash before eviction).
    await this.reconcileWarmth(await snapshotTmux());

    // Revive the tmux session behind every live row.
    // PTY attachment is deferred to renderer-driven ptyAttach calls.
    const rows = this.db.prepare(
      'SELECT * FROM sessions WHERE dead = 0 AND archived = 0'
    ).all() as SessionRow[];

    for (const row of rows) {
      try {
        await this.ensureTmuxSession(row.id, row.working_dir);
      } catch (error) {
        console.error(`[sessions] Could not restore session ${row.id}`, error);
      }
    }
  }

  async createSession(opts: CreateSessionOptions): Promise<Session> {
    if (!opts || typeof opts.workingDir !== 'string' || !opts.workingDir.trim()) {
      throw new Error('A working directory is required');
    }
    const agent = opts.agent === undefined ? 'opencode' : opts.agent;
    if (agent !== 'copilot' && agent !== 'opencode') throw new Error('Unknown session agent');
    const id = uuidv4();
    const now = new Date().toISOString();
    const name = opts.name || `Session ${this.getSessionCount() + 1}`;

    // New sessions get sort_order after all existing ones
    const maxSort = (this.db.prepare('SELECT MAX(sort_order) as m FROM sessions').get() as any)?.m ?? 0;

    this.db.prepare(`
      INSERT INTO sessions (id, name, working_dir, project, agent, state, dead, archived, sort_order, created_at, last_active)
      VALUES (?, ?, ?, ?, ?, 'idle', 0, 0, ?, ?, ?)
    `).run(id, name, opts.workingDir, opts.project ?? null, agent, maxSort + 1, now, now);

    const startup = this.ensureTmuxSession(id, opts.workingDir);
    if (agent === 'opencode') {
      void startup.catch(() => { /* createTmuxSessionOnce marks the row dead and notifies the renderer */ });
    } else {
      await startup;
    }

    return this.getSession(id)!;
  }

  /**
   * Ensure the tmux session exists for a given app session. Creates it if needed.
   * Does NOT attach a PTY — the renderer drives attachment via ptyAttach.
   *
   * Concurrent calls for the same session share a single creation attempt.
   */
  private async ensureTmuxSession(id: string, workingDir: string, replaceLegacy = false): Promise<void> {
    const inFlight = this.tmuxCreating.get(id);
    if (inFlight) return inFlight;

    this.pendingTmuxIds.add(id);
    const creation = this.createTmuxSessionOnce(id, workingDir, replaceLegacy);
    this.tmuxCreating.set(id, creation);
    try {
      await creation;
    } finally {
      if (this.tmuxCreating.get(id) === creation) this.tmuxCreating.delete(id);
      this.pendingTmuxIds.delete(id);
    }
  }

  private async createTmuxSessionOnce(id: string, workingDir: string, replaceLegacy: boolean): Promise<void> {
    const tmuxName = tmuxSessionName(id);
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
    if (!row) throw new Error('Session no longer exists');
    if (row.agent === 'copilot' && await hasTmuxSession(tmuxName)) return;
    try {
      await createTmuxSession(id, workingDir, {
        agent: row.agent,
        agentSessionId: row.agent_session_id,
        name: row.name,
        replaceLegacy,
        onConversationCreated: (conversationId) => {
          this.db.prepare('UPDATE sessions SET agent_session_id = ? WHERE id = ?').run(conversationId, id);
        },
        onPhase: (phase) => this.window?.webContents.send('session:startupPhase', id, phase),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[sessions] Failed to start ${id}: ${message}`);
      const result = this.db.prepare('UPDATE sessions SET dead = 1 WHERE id = ? AND archived = 0').run(id);
      if (result.changes > 0) {
        this.window?.webContents.send('session:died', id);
      }
      throw error;
    } finally {
      this.window?.webContents.send('session:startupPhase', id, null);
    }
  }

  // -----------------------------------------------------------------------
  // Panel-instance-keyed PTY attachment
  // -----------------------------------------------------------------------

  /**
   * Attach a panel instance to a session's terminal tmux.
   * Creates a new PtySession (tmux attach-session client) keyed by panelInstanceId.
   */
  async ptyAttach(sessionId: string, panelInstanceId: string, cols?: number, rows?: number): Promise<void> {
    // Detach existing if any
    this.ptyDetach(panelInstanceId);

    const ptySession = new PtySession(sessionId);
    this.ptyAttachments.set(panelInstanceId, ptySession);
    this.panelToSession.set(panelInstanceId, sessionId);

    ptySession.on('data', (data: string) => {
      // Guard: only forward if we're still the active attachment for this panel.
      // Concurrent ptyAttach calls can orphan us during the async spawn window.
      if (this.ptyAttachments.get(panelInstanceId) !== ptySession) return;
      this.invalidatePrPastes(sessionId, 'redraw');
      this.window?.webContents.send('pty:data', panelInstanceId, sessionId, data);
    });

    ptySession.on('died', () => {
      // Guard: ignore if superseded by a newer attachment
      if (this.ptyAttachments.get(panelInstanceId) !== ptySession) return;
      this.ptyAttachments.delete(panelInstanceId);
      this.panelToSession.delete(panelInstanceId);
      // Check if any other attachment already triggered died for this session
      const otherAttached = Array.from(this.panelToSession.values()).includes(sessionId);
      if (!otherAttached) {
        void this.handleDied(sessionId).catch((error) => console.error('[sessions] Failed to clean up dead session', error));
      }
    });

    await this.withSessionLock(sessionId, async () => {
      if (this.ptyAttachments.get(panelInstanceId) !== ptySession) return;
      const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as SessionRow | undefined;
      if (!row || row.archived === 1 || row.dead === 1) {
        this.ptyDetach(panelInstanceId);
        return;
      }
      try {
        await this.ensureTmuxSession(sessionId, row.working_dir);
        if (this.ptyAttachments.get(panelInstanceId) !== ptySession) return;
        await ptySession.spawn(row.working_dir, cols ?? 120, rows ?? 36);
        if (this.ptyAttachments.get(panelInstanceId) !== ptySession) ptySession.kill();
      } catch (err) {
        if (this.ptyAttachments.get(panelInstanceId) !== ptySession) return;
        this.ptyDetach(panelInstanceId);
        const msg = err instanceof Error ? err.message : String(err);
        this.window?.webContents.send(
          'pty:data', panelInstanceId, sessionId,
          `\r\n\x1b[31m[DAD] Failed to attach: ${msg}\x1b[0m\r\n`
        );
      }
    });
  }

  /**
   * Detach a panel instance's PTY (keeps tmux running).
   */
  ptyDetach(panelInstanceId: string): void {
    this.prPastePreparations.delete(panelInstanceId);
    const pty = this.ptyAttachments.get(panelInstanceId);
    if (pty) {
      pty.kill();
      this.ptyAttachments.delete(panelInstanceId);
      this.panelToSession.delete(panelInstanceId);
    }
  }

  /**
   * Detach all PTY attachments for a given session.
   */
  private detachAllPtysForSession(sessionId: string): void {
    this.invalidatePrPastes(sessionId);
    for (const [panelId, sid] of this.panelToSession) {
      if (sid === sessionId) {
        const pty = this.ptyAttachments.get(panelId);
        if (pty) pty.kill();
        this.ptyAttachments.delete(panelId);
        this.panelToSession.delete(panelId);
      }
    }
  }

  ptyWritePanel(panelInstanceId: string, data: string): void {
    const sessionId = this.panelToSession.get(panelInstanceId);
    if (sessionId) this.invalidatePrPastes(sessionId, isTerminalQueryResponse(data) ? 'redraw' : 'input');
    this.ptyAttachments.get(panelInstanceId)?.write(data);
  }

  ptyResizePanel(panelInstanceId: string, cols: number, rows: number): void {
    const sessionId = this.panelToSession.get(panelInstanceId);
    if (sessionId) this.invalidatePrPastes(sessionId, 'resize');
    this.ptyAttachments.get(panelInstanceId)?.resize(cols, rows);
  }

  private invalidatePrPastes(sessionId: string, change: 'input' | 'redraw' | 'resize' | 'running' = 'input'): void {
    for (const [panelId, preparation] of this.prPastePreparations) {
      if (preparation.request.sessionId !== sessionId) continue;
      const recheck = change === 'redraw' || change === 'resize' ||
        (change === 'running' && preparation.request.intent === 'explicit');
      if (recheck && !preparation.ready) {
        preparation.revision++;
        if (change === 'resize') preparation.resized = true;
      } else this.prPastePreparations.delete(panelId);
    }
  }

  private isCurrentPrPaste(preparation: PrPasteToken): boolean {
    const { sessionId, panelId } = preparation.request;
    const session = this.getSession(sessionId);
    return this.prPastePreparations.get(panelId) === preparation &&
      this.ptyAttachments.get(panelId) === preparation.pty && this.panelToSession.get(panelId) === sessionId &&
      !!session && !session.archived && !session.dead && session.agent === preparation.agent &&
      !this.pendingTmuxIds.has(sessionId);
  }

  async preparePrPaste(value: unknown): Promise<PrPastePreparation> {
    const request = parsePrPasteRequest(value);
    if (!request) throw new Error('Invalid PR paste request');
    const { sessionId, panelId, intent } = request;
    this.prPastePreparations.delete(panelId);
    const session = this.getSession(sessionId);
    const pty = this.ptyAttachments.get(panelId);
    if (!session || session.archived || session.dead || !pty || this.panelToSession.get(panelId) !== sessionId) {
      return { kind: 'blocked', reason: 'The destination terminal is no longer attached to a live session.', retryable: false };
    }
    if (session.agent === 'copilot' && intent !== 'explicit') {
      return { kind: 'blocked', reason: 'Copilot requires an explicit paste action.', retryable: false };
    }
    if (this.pendingTmuxIds.has(sessionId)) {
      return { kind: 'blocked', reason: 'The agent is still starting.', retryable: true };
    }
    const preparation: PrPasteToken = {
      token: uuidv4(), request, agent: session.agent, pty, expiresAt: Date.now() + PR_PASTE_PREPARATION_TTL_MS,
      ready: false, revision: 0, resized: false,
    };
    this.prPastePreparations.set(panelId, preparation);
    try {
      for (let attempt = 0; attempt < PR_PASTE_SNAPSHOT_ATTEMPTS; attempt++) {
        const openCodeState = session.agent === 'opencode' ? await readSessionState(session) : null;
        if (!this.isCurrentPrPaste(preparation)) {
          return { kind: 'blocked', reason: 'The terminal or its input changed during preparation. Choose Paste PR reference to try again.', retryable: false };
        }
        const revision = preparation.revision;
        const snapshot = await inspectAgentPrompt(sessionId, session.agent);
        if (!this.isCurrentPrPaste(preparation)) {
          return { kind: 'blocked', reason: 'The terminal or its input changed during preparation. Choose Paste PR reference to try again.', retryable: false };
        }
        const state = session.agent === 'opencode' ? openCodeState : detectStateFromPane(snapshot.content);
        const reason = promptPasteBlocker(session.agent, intent, state, snapshot);
        if (reason) {
          if (preparation.resized && (state === 'idle' || (intent === 'explicit' && state === 'running')) &&
              attempt + 1 < PR_PASTE_SNAPSHOT_ATTEMPTS) {
            await new Promise<void>((resolve) => setTimeout(resolve, PR_PASTE_SETTLE_INTERVAL_MS));
            continue;
          }
          this.prPastePreparations.delete(panelId);
          return { kind: 'blocked', reason, retryable: state === 'idle' || state === null };
        }
        if (preparation.revision !== revision) {
          if (attempt + 1 < PR_PASTE_SNAPSHOT_ATTEMPTS) {
            await new Promise<void>((resolve) => setTimeout(resolve, PR_PASTE_SETTLE_INTERVAL_MS));
          }
          continue;
        }
        preparation.ready = true;
        preparation.expiresAt = Date.now() + PR_PASTE_PREPARATION_TTL_MS;
        return { kind: 'ready', token: preparation.token };
      }
      this.prPastePreparations.delete(panelId);
      return { kind: 'blocked', reason: 'The agent prompt is still redrawing. Choose Paste PR reference when it has settled.', retryable: intent === 'explicit' };
    } catch (error) {
      if (this.prPastePreparations.get(panelId) === preparation) this.prPastePreparations.delete(panelId);
      console.warn('[sessions] Could not prepare PR paste', error);
      return { kind: 'blocked', reason: 'Could not verify the agent prompt. The PR reference has not been pasted.', retryable: false };
    }
  }

  pastePrReference(value: unknown, token: unknown): PrPasteResult {
    const request = parsePrPasteRequest(value);
    if (!request || typeof token !== 'string') throw new Error('Invalid PR paste request');
    const preparation = this.prPastePreparations.get(request.panelId);
    if (!preparation || preparation.token !== token) {
      return { kind: 'blocked', reason: 'Paste preparation expired or the terminal changed. Try the explicit paste action again.' };
    }
    this.prPastePreparations.delete(request.panelId);
    const session = this.getSession(request.sessionId);
    if (!preparation.ready || preparation.expiresAt < Date.now() ||
        preparation.request.sessionId !== request.sessionId || preparation.request.intent !== request.intent ||
        formatRef(preparation.request.ref) !== formatRef(request.ref) ||
        !session || session.archived || session.dead || this.pendingTmuxIds.has(session.id) ||
        session.agent !== preparation.agent || (session.agent === 'copilot' && request.intent !== 'explicit') ||
        this.panelToSession.get(request.panelId) !== session.id || this.ptyAttachments.get(request.panelId) !== preparation.pty) {
      return { kind: 'blocked', reason: 'The destination or paste request changed. The reference has not been pasted.' };
    }
    this.invalidatePrPastes(session.id);
    try {
      return preparation.pty.write(prPasteText(request.ref))
        ? { kind: 'pasted' }
        : { kind: 'blocked', reason: 'The terminal detached before the reference could be pasted.' };
    } catch (error) {
      console.warn('[sessions] PR paste outcome is uncertain', error);
      return { kind: 'uncertain', reason: 'The terminal write could not be confirmed. Check the draft before pasting again.' };
    }
  }

  /**
   * Archive a session: detach all PTYs but keep the tmux session alive ("warm").
   */
  async archiveSession(id: string): Promise<void> {
    return this.withSessionLock(id, async () => {
      await this.tmuxCreating.get(id)?.catch((error) => console.warn('[sessions] Archiving after failed startup', error));
      this.detachAllPtysForSession(id);
      const result = this.db.prepare('UPDATE sessions SET archived = 1, dead = 0, archived_at = ? WHERE id = ?')
        .run(new Date().toISOString(), id);
      if (result.changes === 0) return;
      if (await hasTmuxSession(tmuxSessionName(id))) this.warmIds.add(id);
      this.window?.webContents.send('session:archived', id);
    });
  }

  /**
   * Unarchive a session: mark as unarchived. PTY attachment is deferred to renderer.
   */
  async unarchiveSession(id: string, _cols?: number, _rows?: number): Promise<void> {
    return this.withSessionLock(id, async () => {
      const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as any;
      if (!row) return;

      // Mark as pending so the state poller skips this session while tmux spawns.
      this.pendingTmuxIds.add(id);
      try {
        await this.ensureTmuxSession(id, row.working_dir, true);
        this.db.prepare(
          "UPDATE sessions SET archived = 0, dead = 0, archived_at = NULL, state = 'idle' WHERE id = ?"
        ).run(id);
        this.warmIds.delete(id);
      } finally {
        this.pendingTmuxIds.delete(id);
      }
    });
  }

  /**
   * Permanently destroy a session: kill tmux session and delete DB row.
   */
  async destroySession(id: string): Promise<void> {
    return this.withSessionLock(id, async () => {
      await this.tmuxCreating.get(id)?.catch((error) => console.warn('[sessions] Destroying after failed startup', error));
      this.detachAllPtysForSession(id);
      await killTmuxSession(tmuxSessionName(id));
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
      this.warmIds.delete(id);
    });
  }

  renameSession(id: string, name: string): void {
    this.db.prepare('UPDATE sessions SET name = ? WHERE id = ?').run(name, id);
  }

  /**
   * Follow a workspace key rename. `sessions.project` is a denormalised copy of
   * the workspace key, so it must track renames or every existing session shows
   * a stale badge and the has-active-sessions removal guard stops matching.
   */
  reassignProject(oldKey: string, newKey: string): void {
    this.db.prepare('UPDATE sessions SET project = ? WHERE project = ?').run(newKey, oldKey);
  }

  async reviveSession(id: string, _cols?: number, _rows?: number): Promise<void> {
    this.invalidatePrPastes(id);
    return this.withSessionLock(id, async () => {
      const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as any;
      if (!row) return;

      // Mark as pending so the state poller skips this session while tmux spawns.
      this.pendingTmuxIds.add(id);
      try {
        await this.ensureTmuxSession(id, row.working_dir, true);
        this.db.prepare('UPDATE sessions SET dead = 0, state = ? WHERE id = ?').run('idle', id);
      } finally {
        this.pendingTmuxIds.delete(id);
      }
    });
  }

  /**
   * Resume a suspended copilot session by sending SIGCONT to its process group.
   */
  async resumeSession(id: string): Promise<void> {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as any;
    if (!row || row.dead === 1 || row.archived === 1 || row.agent !== 'copilot') return;

    const tmuxName = tmuxSessionName(id);
    const pid = await getPanePid(tmuxName);
    if (!pid) {
      console.log(`[resume] Could not get pane PID for session ${id}`);
      return;
    }

    try {
      // Signal the entire process group so child processes are also resumed
      process.kill(-pid, 'SIGCONT');
      console.log(`[resume] Sent SIGCONT to process group ${pid} for session ${id}`);
    } catch (err: any) {
      if (err?.code === 'ESRCH') {
        console.log(`[resume] Process ${pid} already dead for session ${id}`);
      } else {
        console.error(`[resume] Failed to send SIGCONT for session ${id}:`, err);
      }
    }
  }

  /** Legacy: write to any PTY attached to the given session (used by JiraPlan). */
  ptyWrite(id: string, data: string): void {
    this.invalidatePrPastes(id, isTerminalQueryResponse(data) ? 'redraw' : 'input');
    for (const [panelId, sid] of this.panelToSession) {
      if (sid === id) {
        this.ptyAttachments.get(panelId)?.write(data);
        return;
      }
    }
  }

  /** Legacy: resize any PTY attached to the given session. */
  ptyResize(id: string, cols: number, rows: number): void {
    this.invalidatePrPastes(id, 'resize');
    for (const [panelId, sid] of this.panelToSession) {
      if (sid === id) {
        this.ptyAttachments.get(panelId)?.resize(cols, rows);
        return;
      }
    }
  }

  getSessions(): Session[] {
    const rows = this.db.prepare('SELECT * FROM sessions ORDER BY sort_order ASC, created_at ASC').all() as any[];
    return rows.map(this.rowToSession);
  }

  getSession(id: string): Session | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as any;
    return row ? this.rowToSession(row) : null;
  }

  reorderSessions(orderedIds: string[]): void {
    const update = this.db.prepare('UPDATE sessions SET sort_order = ? WHERE id = ?');
    const tx = this.db.transaction(() => {
      orderedIds.forEach((id, i) => update.run(i + 1, id));
    });
    tx();
  }

  /**
   * Kill the copilot tmux session for every archived session. Shell tmux
   * sessions and non-archived sessions are left running so the app can
   * reattach on next launch.
   *
   * Unconditional by design: a busy archived session is interrupted rather
   * than leaked as a ~350 MB copilot process that outlives the app.
   */
  async evictArchivedSessions(): Promise<void> {
    const rows = this.db.prepare(
      'SELECT id FROM sessions WHERE archived = 1'
    ).all() as Array<{ id: string }>;
    await Promise.all(rows.map((row) => this.withSessionLock(row.id, async () => {
      const current = this.getSession(row.id);
      if (!current?.archived) return;
      await killTmuxSession(tmuxSessionName(row.id));
      this.warmIds.delete(row.id);
    })));
  }

  // --- Warm/cold lifecycle for archived sessions ---

  /**
   * Rebuild `warmIds` from the tmux sessions that actually exist.
   *
   * Warmth cannot be tracked by bookkeeping alone: a copilot process can exit
   * on its own, and a previous run may have left tmux sessions alive. Notifies
   * the renderer only when the set actually changed.
   */
  private async reconcileWarmth(tmux: TmuxSnapshot): Promise<void> {
    const archived = this.db.prepare(
      'SELECT id, agent FROM sessions WHERE archived = 1'
    ).all() as Array<{ id: string; agent: SessionAgent }>;

    const next = new Set<string>();
    for (const { id, agent } of archived) {
      const name = tmuxSessionName(id);
      if (!tmux.has(name)) continue;
      await this.withSessionLock(id, async () => {
        if (!this.getSession(id)?.archived) return;
        if (await this.isWarmRuntime(name, agent, tmux) || await this.isWarmRuntime(name, agent, await snapshotTmux())) {
          next.add(id);
        } else {
          await killTmuxSession(name);
        }
      });
    }

    this.warmIds = next;
    // Always notify: `renderer:ready` fires from preload before the renderer
    // registers its listeners, so a change-only notification could be missed
    // at startup and leave a stale badge forever. The renderer ignores
    // no-op updates, so re-sending costs nothing.
    this.notifyWarmth();
  }

  private async isWarmRuntime(name: string, agent: SessionAgent, tmux: TmuxSnapshot): Promise<boolean> {
    if (agent === 'opencode' && await isLegacyOpenCodeRuntime(name, tmux)) return false;
    return isAgentTmuxAlive(name, agent, tmux);
  }

  private notifyWarmth(): void {
    this.window?.webContents.send('sessions:warmthChanged', [...this.warmIds]);
  }

  /**
   * Demote archived sessions that have outlived their warm period, or that fall
   * outside the warm-session cap, by killing their copilot tmux session. The
   * shell tmux session is deliberately left running.
   */
  async reapArchivedSessions(tmux?: TmuxSnapshot): Promise<void> {
    const live = tmux ?? await snapshotTmux();
    await this.reconcileWarmth(live);

    const rows = this.db.prepare(
      `SELECT id, state, archived_at, agent, agent_session_id, working_dir FROM sessions
       WHERE archived = 1 ORDER BY archived_at DESC`
    ).all() as (ArchivedRow & Pick<SessionRow, 'agent' | 'agent_session_id' | 'working_dir'>)[];

    const warm = rows.filter((r) => this.warmIds.has(r.id));
    if (warm.length === 0) return;

    const unverified = new Set<string>();
    for (const row of warm) {
      if (row.agent === 'copilot' && row.state !== 'running' && row.state !== 'awaiting') continue;
      try {
        const fresh = await readSessionState({
          id: row.id, state: row.state as SessionState, agent: row.agent,
          agentSessionId: row.agent_session_id, workingDir: row.working_dir,
        }, live);
        if (fresh && fresh !== row.state) {
          this.db.prepare('UPDATE sessions SET state = ? WHERE id = ? AND archived = 1')
            .run(fresh, row.id);
          row.state = fresh;
        }
      } catch (error) {
        unverified.add(row.id);
        console.error(`[sessions] Keeping archived session ${row.id} warm: status unavailable`, error);
      }
    }

    const candidates = selectDemotionCandidates(
      warm.map((row) => unverified.has(row.id) ? { ...row, state: 'running' } : row),
      Date.now(),
    );
    if (candidates.length === 0) return;

    for (const id of candidates) {
      await this.withSessionLock(id, async () => {
        // Re-check inside the lock: the session may have been restored or
        // destroyed while we were awaiting an earlier kill.
        const session = this.getSession(id);
        if (!session?.archived) return;
        if (session.agent === 'opencode') {
          try {
            const state = await readSessionState(session);
            if (state !== 'idle') return;
          } catch (error) {
            console.error(`[sessions] Skipping demotion of ${id}: status unavailable`, error);
            return;
          }
        }

        const tmuxName = tmuxSessionName(id);
        await killTmuxSession(tmuxName);
        if (!await hasTmuxSession(tmuxName)) this.warmIds.delete(id);
      });
    }
    this.notifyWarmth();
  }

  async persistAll(): Promise<void> {
    // Update last_active for all live sessions
    this.db.prepare('UPDATE sessions SET last_active = ? WHERE dead = 0')
      .run(new Date().toISOString());

    // Kill all attach PTYs — tmux sessions keep running
    for (const [, pty] of this.ptyAttachments) {
      pty.kill();
    }
    this.ptyAttachments.clear();
    this.panelToSession.clear();
    this.prPastePreparations.clear();
  }

  getPollableSessions(): PollableSession[] {
    const rows = this.db.prepare(
      'SELECT id, state, agent, agent_session_id, working_dir FROM sessions WHERE dead = 0 AND archived = 0'
    ).all() as Pick<SessionRow, 'id' | 'state' | 'agent' | 'agent_session_id' | 'working_dir'>[];
    return rows
      .filter((row) => !this.pendingTmuxIds.has(row.id))
      .map((row) => ({
        id: row.id, state: row.state, agent: row.agent,
        agentSessionId: row.agent_session_id, workingDir: row.working_dir,
      }));
  }

  getUnarchivedSessions(): Array<{ id: string; workingDir: string }> {
    const rows = this.db.prepare(
      'SELECT id, working_dir FROM sessions WHERE archived = 0'
    ).all() as Pick<SessionRow, 'id' | 'working_dir'>[];
    return rows.map((row) => ({ id: row.id, workingDir: row.working_dir }));
  }

  handleStateChange(id: string, state: SessionState): void {
    if (state !== 'idle') this.invalidatePrPastes(id, state === 'running' ? 'running' : 'input');
    // State changes come from the state poller, not from PTY sessions.
    // The `archived = 0` guard covers a poll cycle that was already in flight
    // when the session was archived — its stale result must not be applied.
    const res = this.db.prepare(
      'UPDATE sessions SET state = ?, last_active = ? WHERE id = ? AND archived = 0'
    ).run(state, new Date().toISOString(), id);
    if (res.changes === 0) return;
    this.window?.webContents.send('session:stateChange', id, state);
  }

  async handleDied(id: string): Promise<void> {
    return this.withSessionLock(id, async () => {
      const session = this.getSession(id);
      if (!session || session.archived || session.dead || this.pendingTmuxIds.has(id)) return;
      const name = tmuxSessionName(id);
      if (await isAgentTmuxAlive(name, session.agent)) return;
      await killTmuxSession(name);
      this.db.prepare("UPDATE sessions SET dead = 1, state = 'idle' WHERE id = ?").run(id);
      this.detachAllPtysForSession(id);
      this.window?.webContents.send('session:died', id);
    });
  }

  // --- Orphan cleanup ---

  private async cleanupOrphanedSessions(): Promise<void> {
    const tmuxSessions = await listSmithSessions();
    const dbIds = (this.db.prepare('SELECT id FROM sessions').all() as any[]).map((r) => r.id);

    // Build a Set of 12-char prefixes for O(1) lookup
    const dbPrefixes = new Set(dbIds.map((id: string) => id.slice(0, 12)));

    for (const ts of tmuxSessions) {
      const isShell = ts.name.startsWith('smith-shell-');
      const prefix = ts.name.slice(isShell ? 'smith-shell-'.length : 'smith-'.length);
      if (!dbPrefixes.has(prefix)) {
        console.log(`[tmux] Cleaning up orphaned tmux session: ${ts.name}`);
        await killTmuxSession(ts.name);
      }
    }
  }

  // --- tmux metadata for renderer ---

  async getSessionTmuxInfo(id: string): Promise<{ activity: number; attached: number } | null> {
    return getSessionInfo(tmuxSessionName(id));
  }

  private getSessionCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) as count FROM sessions').get() as any;
    return row.count;
  }

  // Arrow property so `this` is bound correctly when passed as a .map() callback.
  private rowToSession = (row: SessionRow): Session => ({
    id: row.id,
    agent: row.agent,
    agentSessionId: row.agent_session_id,
    name: row.name,
    workingDir: row.working_dir,
    project: row.project,
    state: row.state as SessionState,
    dead: row.dead === 1,
    archived: row.archived === 1,
    warm: this.warmIds.has(row.id),
    createdAt: row.created_at,
    lastActive: row.last_active,
    jiraKey: row.jira_key ?? null,
    jiraData: row.jira_data ? JSON.parse(row.jira_data) as JiraIssue : null,
  });

  saveJiraIssue(sessionId: string, issue: JiraIssue): void {
    this.db.prepare(`UPDATE sessions SET jira_key = ?, jira_data = ? WHERE id = ?`)
      .run(issue.key, JSON.stringify(issue), sessionId);
  }

  clearJiraIssue(sessionId: string): void {
    this.db.prepare(`UPDATE sessions SET jira_key = NULL, jira_data = NULL WHERE id = ?`)
      .run(sessionId);
  }
}
