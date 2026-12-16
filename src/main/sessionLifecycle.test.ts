import { EventEmitter } from 'events';
import Database from 'better-sqlite3';
import type { BrowserWindow } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionManager } from './sessions';
import { createTmuxSession, hasTmuxSession, isAgentTmuxAlive, isLegacyOpenCodeRuntime, killTmuxSession, listSmithSessions, snapshotTmux, tmuxSessionName, TmuxSnapshot, inspectAgentPrompt } from './tmux';
import { readSessionState, detectStateFromPane } from './statePoller';
import type { CreateSessionOptions, PrPasteRequest } from './types';
import prompts from './fixtures/agentPrompts.json';

const pty = vi.hoisted(() => ({ spawn: vi.fn(), kill: vi.fn(), write: vi.fn(), resize: vi.fn(), instances: [] as EventEmitter[] }));
vi.mock('electron', () => ({}));
vi.mock('./pty', () => ({
  PtySession: class extends EventEmitter {
    constructor() { super(); pty.instances.push(this); }
    spawn = pty.spawn;
    kill = pty.kill;
    write = pty.write;
    resize = pty.resize;
  },
}));
vi.mock('./tmux', () => ({
  ANSI_RE: /\x1b\[[0-9;]*m/g,
  inspectAgentPrompt: vi.fn(),
  tmuxSessionName: (id: string) => `smith-${id.slice(0, 12)}`,
  createTmuxSession: vi.fn(),
  hasTmuxSession: vi.fn(),
  isAgentTmuxAlive: vi.fn(),
  isLegacyOpenCodeRuntime: vi.fn(),
  killTmuxSession: vi.fn(),
  listSmithSessions: vi.fn(),
  snapshotTmux: vi.fn(),
}));
vi.mock('./statePoller', () => ({ readSessionState: vi.fn(), detectStateFromPane: vi.fn().mockReturnValue(null) }));

let directory: string;
let manager: SessionManager;
let db: Database.Database;
let live: Set<string>;
let created: number;

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dad-session-lifecycle-'));
  live = new Set();
  created = 0;
  vi.mocked(hasTmuxSession).mockImplementation(async (name) => live.has(name));
  vi.mocked(isAgentTmuxAlive).mockImplementation(async (name) => live.has(name));
  vi.mocked(isLegacyOpenCodeRuntime).mockResolvedValue(false);
  vi.mocked(listSmithSessions).mockImplementation(async () =>
    [...live].map((name) => ({ name, activity: 0, attached: 0 })));
  vi.mocked(snapshotTmux).mockImplementation(async () =>
    new Map([...live].map((name) => [name, { identity: name, panes: [] }])));
  vi.mocked(createTmuxSession).mockImplementation(async (id, _workingDir, options) => {
    if (options.agent === 'opencode') {
      options.onConversationCreated(options.agentSessionId ?? `ses_created${++created}`);
    }
    const name = tmuxSessionName(id);
    live.add(name);
    return name;
  });
  vi.mocked(killTmuxSession).mockImplementation(async (name) => { live.delete(name); });
  vi.mocked(readSessionState).mockResolvedValue('idle');
  vi.mocked(detectStateFromPane).mockReturnValue(null);
  pty.spawn.mockResolvedValue(undefined);
  pty.write.mockReturnValue(true);
  pty.instances.length = 0;
  vi.mocked(inspectAgentPrompt).mockResolvedValue(prompts.opencode);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  manager = new SessionManager(directory);
  await manager.initialize();
  db = new Database(path.join(directory, 'sessions.db'));
});

async function createReady(options: CreateSessionOptions) {
  const session = await manager.createSession(options);
  await vi.waitFor(() => expect(manager.getPollableSessions().some((candidate) => candidate.id === session.id)).toBe(true));
  return manager.getSession(session.id)!;
}

function attachRenderer(): ReturnType<typeof vi.fn> {
  const send = vi.fn();
  manager.setWindow({ webContents: { send } } as unknown as BrowserWindow);
  return send;
}

function sentOn(send: ReturnType<typeof vi.fn>, channel: string): unknown[][] {
  return send.mock.calls.filter(([sent]) => sent === channel);
}

afterEach(() => {
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('session agent persistence', () => {
  it('backfills legacy active and archived sessions as Copilot', async () => {
    // Given
    db.exec('ALTER TABLE sessions DROP COLUMN agent; ALTER TABLE sessions DROP COLUMN agent_session_id');
    const insert = db.prepare(`INSERT INTO sessions
      (id, name, working_dir, state, dead, archived, created_at, last_active)
      VALUES (?, 'Legacy', '/work', 'idle', 0, ?, '2026-01-01', '2026-01-01')`);
    insert.run('old-active', 0);
    insert.run('old-archived', 1);
    const restored = new SessionManager(directory);
    // When
    await restored.initialize();
    // Then
    expect(restored.getSessions().map((session) => [session.agent, session.agentSessionId])).toEqual([
      ['copilot', null], ['copilot', null],
    ]);
  });

  it('returns a new OpenCode session before its runtime finishes booting, then persists its conversation', async () => {
    // Given
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(createTmuxSession).mockImplementationOnce(async (id, _workingDir, options) => {
      await blocked;
      options.onConversationCreated('ses_created1');
      live.add(tmuxSessionName(id));
      return tmuxSessionName(id);
    });
    // When
    const openCode = await manager.createSession({ workingDir: '/work' });
    // Then
    expect(openCode).toMatchObject({ agent: 'opencode', agentSessionId: null, dead: false });
    expect(manager.getPollableSessions()).toEqual([]);
    release();
    await vi.waitFor(() => expect(manager.getSession(openCode.id)?.agentSessionId).toBe('ses_created1'));
    expect(manager.getPollableSessions().map((session) => session.id)).toEqual([openCode.id]);
  });

  it('keeps explicit Copilot creation unchanged', async () => {
    // Given
    const workingDir = '/work';
    // When
    const copilot = await manager.createSession({ workingDir, agent: 'copilot' });
    // Then
    expect(copilot).toMatchObject({ agent: 'copilot', agentSessionId: null });
    expect(live.has(tmuxSessionName(copilot.id))).toBe(true);
  });

  it('rejects an invalid IPC agent without inserting a row', async () => {
    // Given
    const options: CreateSessionOptions = { workingDir: '/work' };
    Object.defineProperty(options, 'agent', { value: 'other' });
    // When
    const result = manager.createSession(options);
    // Then
    await expect(result).rejects.toThrow('Unknown session agent');
    expect(manager.getSessions()).toEqual([]);
  });

  it('marks a background startup failure dead for retry instead of leaving it alive', async () => {
    // Given
    vi.mocked(createTmuxSession).mockRejectedValueOnce(new Error('OpenCode is not installed'));
    // When
    await manager.createSession({ workingDir: '/work' });
    // Then
    await vi.waitFor(() => expect(manager.getSessions()[0]?.dead).toBe(true));
    expect(manager.getSessions()).toHaveLength(1);
    expect(manager.getSessions()[0]).toMatchObject({ dead: true, agent: 'opencode', agentSessionId: null });
    expect(manager.getPollableSessions()).toEqual([]);
  });
});

describe('OpenCode lifecycle', () => {
  it('cold-restores each exact conversation when two sessions share a working directory', async () => {
    // Given
    const first = await createReady({ workingDir: '/same' });
    const second = await createReady({ workingDir: '/same' });
    await manager.archiveSession(first.id);
    await manager.archiveSession(second.id);
    await manager.evictArchivedSessions();
    vi.mocked(createTmuxSession).mockClear();
    // When
    await manager.unarchiveSession(first.id);
    await manager.unarchiveSession(second.id);
    // Then
    expect(vi.mocked(createTmuxSession).mock.calls.map((call) => call[2].agentSessionId)).toEqual([
      first.agentSessionId, second.agentSessionId,
    ]);
    expect(first.agentSessionId).not.toBe(second.agentSessionId);
  });

  it('awaits the same bootstrap when restore races with panel attachment', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    live.clear();
    vi.mocked(createTmuxSession).mockClear();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(createTmuxSession).mockImplementationOnce(async (id) => {
      live.add(tmuxSessionName(id));
      await blocked;
      return tmuxSessionName(id);
    });
    const restore = manager.restoreSessions();
    await vi.waitFor(() => expect(createTmuxSession).toHaveBeenCalledTimes(1));
    // When
    const attach = manager.ptyAttach(session.id, 'panel', 96, 28);
    await Promise.resolve();
    expect(pty.spawn).not.toHaveBeenCalled();
    release();
    await Promise.all([restore, attach]);
    // Then
    expect(createTmuxSession).toHaveBeenCalledTimes(1);
    expect(pty.spawn).toHaveBeenCalledWith('/work', 96, 28);
  });

  it('keeps a failed cold restore archived and preserves the conversation binding', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    await manager.archiveSession(session.id);
    await manager.evictArchivedSessions();
    vi.mocked(createTmuxSession).mockRejectedValueOnce(new Error('Saved conversation is unavailable'));
    // When
    const result = manager.unarchiveSession(session.id);
    // Then
    await expect(result).rejects.toThrow('Saved conversation');
    expect(manager.getSession(session.id)).toMatchObject({
      archived: true, dead: false, agentSessionId: session.agentSessionId,
    });
  });

  it('cancels a panel attachment closed while its runtime is booting', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    live.clear();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(createTmuxSession).mockImplementationOnce(async (id) => {
      await blocked;
      live.add(tmuxSessionName(id));
      return tmuxSessionName(id);
    });
    const attach = manager.ptyAttach(session.id, 'closed-panel', 96, 28);
    await vi.waitFor(() => expect(createTmuxSession).toHaveBeenCalledTimes(2));
    // When
    manager.ptyDetach('closed-panel');
    release();
    await attach;
    // Then
    expect(pty.spawn).not.toHaveBeenCalled();
  });

  it('serializes archive behind bootstrap and detaches the completed attachment', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    live.clear();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(createTmuxSession).mockImplementationOnce(async (id) => {
      await blocked;
      live.add(tmuxSessionName(id));
      return tmuxSessionName(id);
    });
    const attach = manager.ptyAttach(session.id, 'panel', 96, 28);
    await vi.waitFor(() => expect(createTmuxSession).toHaveBeenCalledTimes(2));
    // When
    const archive = manager.archiveSession(session.id);
    release();
    await Promise.all([attach, archive]);
    // Then
    expect(pty.spawn).toHaveBeenCalledTimes(1);
    expect(pty.kill).toHaveBeenCalledTimes(1);
    expect(manager.getSession(session.id)?.archived).toBe(true);
  });

  it('cleans the surviving runtime when one required CLI process dies', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    vi.mocked(isAgentTmuxAlive).mockResolvedValue(false);
    // When
    await manager.handleDied(session.id);
    // Then
    expect(killTmuxSession).toHaveBeenCalledWith(tmuxSessionName(session.id));
    expect(manager.getSession(session.id)?.dead).toBe(true);
    expect(live.size).toBe(0);
  });

  it('does not let a stale died callback kill a healthy revived runtime', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    // When
    await manager.handleDied(session.id);
    // Then
    expect(killTmuxSession).not.toHaveBeenCalled();
    expect(manager.getSession(session.id)?.dead).toBe(false);
  });
});

describe('OpenCode archive reaping', () => {
  it.each(['running', 'awaiting'] as const)('protects expired archived %s work even if its stored state was idle', async (state) => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    await manager.archiveSession(session.id);
    db.prepare("UPDATE sessions SET archived_at = '2020-01-01' WHERE id = ?").run(session.id);
    vi.mocked(readSessionState).mockResolvedValue(state);
    // When
    await manager.reapArchivedSessions();
    // Then
    expect(killTmuxSession).not.toHaveBeenCalled();
    expect(manager.getSession(session.id)).toMatchObject({ warm: true, state });
  });

  it('does not demote an expired idle session when its API is unavailable', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    await manager.archiveSession(session.id);
    db.prepare("UPDATE sessions SET archived_at = '2020-01-01' WHERE id = ?").run(session.id);
    vi.mocked(readSessionState).mockRejectedValue(new Error('API unavailable'));
    // When
    await manager.reapArchivedSessions();
    // Then
    expect(killTmuxSession).not.toHaveBeenCalled();
    expect(manager.getSession(session.id)?.warm).toBe(true);
  });

  it('demotes verified idle work and preserves the exact ID for later restore', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    await manager.archiveSession(session.id);
    db.prepare("UPDATE sessions SET archived_at = '2020-01-01' WHERE id = ?").run(session.id);
    // When
    await manager.reapArchivedSessions();
    // Then
    expect(killTmuxSession).toHaveBeenCalledWith(tmuxSessionName(session.id));
    expect(manager.getSession(session.id)).toMatchObject({
      warm: false, archived: true, agentSessionId: session.agentSessionId,
    });
  });

  it('asks tmux again before evicting a runtime the poll snapshot saw without its agent', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    await manager.archiveSession(session.id);
    const stale: TmuxSnapshot = new Map([[tmuxSessionName(session.id), { identity: 'stale', panes: [] }]]);
    vi.mocked(isAgentTmuxAlive).mockImplementation(async (name, _agent, tmux) => tmux !== stale && live.has(name));
    // When
    await manager.reapArchivedSessions(stale);
    // Then
    expect(killTmuxSession).not.toHaveBeenCalled();
    expect(manager.getSession(session.id)?.warm).toBe(true);
  });
});

describe('OpenCode 1 runtimes left running by the upgrade', () => {
  function replaceLegacyFlags(): Array<boolean | undefined> {
    return vi.mocked(createTmuxSession).mock.calls.map((call) => call[2].replaceLegacy);
  }

  it('marks an active session dead at restore without killing its OpenCode 1 runtime', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    vi.mocked(createTmuxSession).mockRejectedValueOnce(
      new Error('This session is still running OpenCode 1. Revive it to restart it on OpenCode 2.'),
    );
    // When
    await manager.restoreSessions();
    // Then
    expect(manager.getSession(session.id)?.dead).toBe(true);
    expect(killTmuxSession).not.toHaveBeenCalled();
    expect(live.has(tmuxSessionName(session.id))).toBe(true);
  });

  it('never replaces a runtime when restoring at startup or attaching a panel', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    live.clear();
    vi.mocked(createTmuxSession).mockClear();
    // When
    await manager.restoreSessions();
    live.clear();
    await manager.ptyAttach(session.id, 'panel', 96, 28);
    // Then
    expect(replaceLegacyFlags()).toEqual([false, false]);
  });

  it('replaces an OpenCode 1 runtime when the user revives or restores the session', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    db.prepare('UPDATE sessions SET dead = 1 WHERE id = ?').run(session.id);
    vi.mocked(createTmuxSession).mockClear();
    // When
    await manager.reviveSession(session.id);
    await manager.archiveSession(session.id);
    await manager.evictArchivedSessions();
    await manager.unarchiveSession(session.id);
    // Then
    expect(replaceLegacyFlags()).toEqual([true, true]);
  });

  it('evicts an archived session\'s OpenCode 1 runtime instead of reporting it warm', async () => {
    // Given
    const session = await createReady({ workingDir: '/work' });
    await manager.archiveSession(session.id);
    vi.mocked(isLegacyOpenCodeRuntime).mockResolvedValue(true);
    // When
    await manager.reapArchivedSessions();
    // Then
    expect(killTmuxSession).toHaveBeenCalledWith(tmuxSessionName(session.id));
    expect(manager.getSession(session.id)).toMatchObject({ archived: true, warm: false });
  });
});

describe('renderer notifications', () => {
  it('forwards each OpenCode startup phase and clears it once the runtime is ready', async () => {
    // Given
    const send = attachRenderer();
    vi.mocked(createTmuxSession).mockImplementationOnce(async (id, _workingDir, options) => {
      options.onPhase?.('server');
      options.onPhase?.('create-conversation');
      options.onConversationCreated('ses_created1');
      options.onPhase?.('tui');
      live.add(tmuxSessionName(id));
      return tmuxSessionName(id);
    });
    // When
    const session = await createReady({ workingDir: '/work' });
    // Then
    expect(sentOn(send, 'session:startupPhase')).toEqual([
      ['session:startupPhase', session.id, 'server'],
      ['session:startupPhase', session.id, 'create-conversation'],
      ['session:startupPhase', session.id, 'tui'],
      ['session:startupPhase', session.id, null],
    ]);
  });

  it('clears the startup phase when the runtime fails to start', async () => {
    // Given
    const send = attachRenderer();
    vi.mocked(createTmuxSession).mockImplementationOnce(async (_id, _workingDir, options) => {
      options.onPhase?.('server');
      throw new Error('OpenCode server exited');
    });
    // When
    const session = await manager.createSession({ workingDir: '/work' });
    // Then
    await vi.waitFor(() => expect(manager.getSession(session.id)?.dead).toBe(true));
    expect(sentOn(send, 'session:startupPhase')).toEqual([
      ['session:startupPhase', session.id, 'server'],
      ['session:startupPhase', session.id, null],
    ]);
  });

  it('tags attached terminal output with the session it came from', async () => {
    // Given
    const send = attachRenderer();
    const session = await createReady({ workingDir: '/work' });
    let client: EventEmitter | undefined;
    pty.spawn.mockImplementation(async function (this: EventEmitter) { client = this; });
    await manager.ptyAttach(session.id, 'panel', 96, 28);
    // When
    client?.emit('data', 'frame');
    // Then
    expect(sentOn(send, 'pty:data')).toEqual([['pty:data', 'panel', session.id, 'frame']]);
  });
});

describe('guarded PR paste', () => {
  async function attached(agent: 'opencode' | 'copilot' = 'opencode'): Promise<PrPasteRequest> {
    const session = await createReady({ workingDir: '/work', agent });
    await manager.ptyAttach(session.id, 'panel', 120, 40);
    vi.mocked(inspectAgentPrompt).mockResolvedValue(prompts[agent]);
    return { sessionId: session.id, panelId: 'panel', intent: agent === 'opencode' ? 'automatic' : 'explicit',
      ref: { owner: 'Nykredit', repo: 'rs-consent', number: 361 } };
  }

  it('writes one unsent reference to the exact prepared attachment, once', async () => {
    // Given
    const request = await attached();
    const prepared = await manager.preparePrPaste(request);
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') return;
    // When
    const result = manager.pastePrReference(request, prepared.token);
    const again = manager.pastePrReference(request, prepared.token);
    // Then
    expect(result.kind).toBe('pasted');
    expect(again.kind).toBe('blocked');
    expect(pty.write).toHaveBeenCalledExactlyOnceWith('\x1b[200~Nykredit/rs-consent#361 \x1b[201~');
  });

  it.each(['redraw', 'resize'])('accepts a settled idle prompt after a navigation %s during the state read', async (change) => {
    // Given
    const request = await attached();
    let resolve!: (state: 'idle') => void;
    vi.mocked(readSessionState).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const pending = manager.preparePrPaste(request);
    // When
    if (change === 'redraw') pty.instances[0].emit('data', 'idle prompt repainted');
    else manager.ptyResizePanel('panel', 120, 38);
    resolve('idle');
    const prepared = await pending;
    // Then
    expect(prepared.kind).toBe('ready');
    if (prepared.kind === 'ready') expect(manager.pastePrReference(request, prepared.token).kind).toBe('pasted');
    expect(pty.write).toHaveBeenCalledExactlyOnceWith('\x1b[200~Nykredit/rs-consent#361 \x1b[201~');
  });

  it('recaptures a frame that changes during inspection before preparing a paste', async () => {
    // Given
    const request = await attached();
    vi.mocked(inspectAgentPrompt).mockImplementationOnce(async () => {
      pty.instances[0].emit('data', 'frame changed during capture');
      return prompts.opencode;
    });
    // When
    const prepared = await manager.preparePrPaste(request);
    // Then
    expect(prepared.kind).toBe('ready');
    expect(readSessionState).toHaveBeenCalledTimes(2);
    expect(inspectAgentPrompt).toHaveBeenCalledTimes(2);
    if (prepared.kind === 'ready') expect(manager.pastePrReference(request, prepared.token).kind).toBe('pasted');
    expect(pty.write).toHaveBeenCalledOnce();
  });

  it('revalidates a temporarily clipped prompt while the notification layout resize settles', async () => {
    // Given
    const request = await attached();
    vi.mocked(inspectAgentPrompt).mockImplementationOnce(async () => {
      manager.ptyResizePanel('panel', 120, 38);
      return { ...prompts.opencode, content: prompts.opencode.content.split('  ~/project')[0] };
    });
    // When
    const prepared = await manager.preparePrPaste(request);
    // Then
    expect(prepared.kind).toBe('ready');
    expect(readSessionState).toHaveBeenCalledTimes(2);
    expect(inspectAgentPrompt).toHaveBeenCalledTimes(2);
    expect(pty.write).not.toHaveBeenCalled();
  });

  it('stops rather than waiting for idle if a redraw recheck finds a running agent', async () => {
    // Given
    const request = await attached();
    vi.mocked(readSessionState).mockResolvedValueOnce('idle').mockResolvedValueOnce('running');
    vi.mocked(inspectAgentPrompt).mockImplementationOnce(async () => {
      manager.ptyResizePanel('panel', 120, 38);
      pty.instances[0].emit('data', 'agent started running');
      return prompts.opencode;
    });
    // When
    const prepared = await manager.preparePrPaste(request);
    // Then
    expect(prepared).toMatchObject({ kind: 'blocked', retryable: false });
    expect(readSessionState).toHaveBeenCalledTimes(2);
    expect(pty.write).not.toHaveBeenCalled();
  });

  it('bounds redraw recaptures instead of retrying an unstable prompt indefinitely', async () => {
    // Given
    const request = await attached();
    vi.mocked(inspectAgentPrompt).mockImplementation(async () => {
      pty.instances[0].emit('data', 'another redraw');
      return prompts.opencode;
    });
    // When
    const prepared = await manager.preparePrPaste(request);
    // Then
    expect(prepared).toMatchObject({ kind: 'blocked', retryable: false });
    expect(inspectAgentPrompt).toHaveBeenCalledTimes(3);
    expect(pty.write).not.toHaveBeenCalled();
  });

  it('does not retry or prepare after input arrives during the state read', async () => {
    // Given
    const request = await attached();
    let resolve!: (state: 'idle') => void;
    vi.mocked(readSessionState).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const pending = manager.preparePrPaste(request);
    // When
    manager.ptyWritePanel('panel', 'user input');
    pty.write.mockClear();
    resolve('idle');
    const prepared = await pending;
    // Then
    expect(prepared).toMatchObject({ kind: 'blocked', retryable: false });
    expect(inspectAgentPrompt).not.toHaveBeenCalled();
    expect(pty.write).not.toHaveBeenCalled();
  });

  it.each(['panel', 'legacy'])('does not mistake %s terminal negotiation for typing during preparation', async (path) => {
    // Given
    const request = await attached();
    let resolve!: (state: 'idle') => void;
    vi.mocked(readSessionState).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const pending = manager.preparePrPaste(request);
    // When
    if (path === 'panel') manager.ptyWritePanel('panel', '\x1b[?1;2c');
    else manager.ptyWrite(request.sessionId, '\x1b]10;rgb:0000/ffff/0000\x1b\\');
    resolve('idle');
    const prepared = await pending;
    // Then
    expect(prepared.kind).toBe('ready');
    expect(pty.write).toHaveBeenCalledOnce();
    if (prepared.kind === 'ready') expect(manager.pastePrReference(request, prepared.token).kind).toBe('pasted');
    expect(pty.write).toHaveBeenCalledTimes(2);
  });

  it('refuses automatic Copilot preparation even when the database says idle', async () => {
    // Given
    const request = { ...await attached('copilot'), intent: 'automatic' };
    // When
    const result = await manager.preparePrPaste(request);
    // Then
    expect(result).toMatchObject({ kind: 'blocked', retryable: false });
    expect(inspectAgentPrompt).not.toHaveBeenCalled();
    expect(pty.write).not.toHaveBeenCalled();
  });

  it('allows explicit Copilot input with an unknown execution state but refuses a changed intent', async () => {
    // Given
    const request = await attached('copilot');
    const prepared = await manager.preparePrPaste(request);
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') return;
    // When
    const forged = manager.pastePrReference({ ...request, intent: 'automatic' }, prepared.token);
    const next = await manager.preparePrPaste(request);
    const explicit = next.kind === 'ready' ? manager.pastePrReference(request, next.token) : next;
    // Then
    expect(forged.kind).toBe('blocked');
    expect(explicit.kind).toBe('pasted');
    expect(pty.write).toHaveBeenCalledOnce();
  });

  it.each(['opencode', 'copilot'] as const)('pastes an unsent reference into a running %s agent only on explicit request', async (agent) => {
    // Given
    const request = { ...await attached(agent), intent: 'explicit' as const };
    manager.handleStateChange(request.sessionId, 'running');
    vi.mocked(readSessionState).mockResolvedValue('running');
    vi.mocked(detectStateFromPane).mockReturnValue('running');
    // When
    const prepared = await manager.preparePrPaste(request);
    // Then
    expect(prepared.kind).toBe('ready');
    if (prepared.kind === 'ready') expect(manager.pastePrReference(request, prepared.token).kind).toBe('pasted');
    expect(pty.write).toHaveBeenCalledExactlyOnceWith('\x1b[200~Nykredit/rs-consent#361 \x1b[201~');
  });

  it.each(['opencode', 'copilot'] as const)('refuses a manual %s override when a fresh check finds awaiting input', async (agent) => {
    // Given
    const request = { ...await attached(agent), intent: 'explicit' as const };
    manager.handleStateChange(request.sessionId, 'running');
    vi.mocked(readSessionState).mockResolvedValue('awaiting');
    vi.mocked(detectStateFromPane).mockReturnValue('awaiting');
    // When
    const prepared = await manager.preparePrPaste(request);
    // Then
    expect(prepared).toMatchObject({ kind: 'blocked', retryable: false, reason: expect.stringContaining('awaiting') });
    expect(pty.write).not.toHaveBeenCalled();
  });

  it('invalidates a running manual override if an awaiting-input state arrives before commit', async () => {
    // Given
    const request = { ...await attached(), intent: 'explicit' as const };
    vi.mocked(readSessionState).mockResolvedValue('running');
    const prepared = await manager.preparePrPaste(request);
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') return;
    // When
    manager.handleStateChange(request.sessionId, 'awaiting');
    const result = manager.pastePrReference(request, prepared.token);
    // Then
    expect(result.kind).toBe('blocked');
    expect(pty.write).not.toHaveBeenCalled();
  });

  it.each(['automatic', 'explicit'] as const)('handles a running-state poll during %s preparation according to its intent', async (intent) => {
    // Given
    const request = { ...await attached(), intent };
    let resolve!: (state: 'running') => void;
    vi.mocked(readSessionState).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const pending = manager.preparePrPaste(request);
    // When
    manager.handleStateChange(request.sessionId, 'running');
    resolve('running');
    const prepared = await pending;
    // Then
    expect(prepared.kind).toBe(intent === 'explicit' ? 'ready' : 'blocked');
    expect(pty.write).not.toHaveBeenCalled();
  });

  it.each(['input', 'protocol', 'output', 'resize', 'legacy resize', 'reattach', 'archive', 'destroy', 'busy', 'expiry'])('invalidates preparation after %s', async (change) => {
    // Given
    const request = await attached();
    const prepared = await manager.preparePrPaste(request);
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') return;
    // When
    if (change === 'input') manager.ptyWritePanel('panel', 'typed');
    if (change === 'protocol') manager.ptyWritePanel('panel', '\x1b[?1;2c');
    if (change === 'output') pty.instances[0].emit('data', 'changed frame');
    if (change === 'resize') manager.ptyResizePanel('panel', 120, 38);
    if (change === 'legacy resize') manager.ptyResize(request.sessionId, 120, 38);
    if (change === 'reattach') await manager.ptyAttach(request.sessionId, 'panel', 120, 40);
    if (change === 'archive') await manager.archiveSession(request.sessionId);
    if (change === 'destroy') await manager.destroySession(request.sessionId);
    if (change === 'busy') manager.handleStateChange(request.sessionId, 'running');
    if (change === 'expiry') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3000);
    pty.write.mockClear();
    const result = manager.pastePrReference(request, prepared.token);
    // Then
    expect(result.kind).toBe('blocked');
    expect(pty.write).not.toHaveBeenCalled();
  });

  it('does not prepare a stale attachment when async checks finish after a switch', async () => {
    // Given
    const request = await attached();
    let resolve!: (value: typeof prompts.opencode) => void;
    vi.mocked(inspectAgentPrompt).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const pending = manager.preparePrPaste(request);
    await vi.waitFor(() => expect(inspectAgentPrompt).toHaveBeenCalledOnce());
    // When
    await manager.ptyAttach(request.sessionId, 'panel', 120, 40);
    resolve(prompts.opencode);
    const result = await pending;
    // Then
    expect(result.kind).toBe('blocked');
    expect(pty.write).not.toHaveBeenCalled();
  });

  it('reports an uncertain write without retrying it', async () => {
    // Given
    const request = await attached();
    const prepared = await manager.preparePrPaste(request);
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') return;
    pty.write.mockImplementationOnce(() => { throw new Error('write failed'); });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // When
    const result = manager.pastePrReference(request, prepared.token);
    const again = manager.pastePrReference(request, prepared.token);
    // Then
    expect(result.kind).toBe('uncertain');
    expect(again.kind).toBe('blocked');
    expect(pty.write).toHaveBeenCalledOnce();
  });
});
