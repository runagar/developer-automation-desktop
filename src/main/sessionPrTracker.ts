import type { BrowserWindow } from 'electron';
import {
  GitHubAuthError, GitHubRateLimitError, GitHubServerError, GitHubUnavailableError, ghGraphql,
} from './github';
import { REPO_NAME } from './githubPrLists';
import { VANISHED_NODE_ERRORS } from './githubPrs';
import { readCurrentBranch } from './gitHead';
import { SessionPrManager } from './sessionPrs';
import {
  BranchHit, BranchTarget, LOOKUP_PAUSE_MS, PrSnapshot, buildSessionPrQueries, candidateToSnapshot,
  isRecordableBranch, readSessionPrResponse, reconcileSessionPrs, targetKey,
} from './sessionPrPolicy';
import { SessionPrLinkInput, Session, SessionPr, WorkspaceEntry } from './types';

export interface SessionPrTrackerDeps {
  store: SessionPrManager;
  getSessions: () => Session[];
  getUnarchivedSessions: () => Array<{ id: string; workingDir: string }>;
  getWorkspaces: () => WorkspaceEntry[];
  getWindow: () => BrowserWindow | null;
  readBranch?: (workingDir: string) => Promise<string | null>;
  now?: () => number;
}

type LookupScope = ReadonlySet<string> | 'all';

interface DiscoveryPlan {
  targets: BranchTarget[];
  sessionsByTarget: Map<string, Array<{ sessionId: string; branch: string }>>;
}

export class SessionPrTracker {
  private readonly deps: SessionPrTrackerDeps;
  private readonly readBranch: (workingDir: string) => Promise<string | null>;
  private readonly now: () => number;
  private lastBranch = new Map<string, string | null>();
  private recording: Promise<void> | null = null;
  private running: Promise<void> | null = null;
  private pending: LookupScope | null = null;
  private pausedUntil = 0;

  constructor(deps: SessionPrTrackerDeps) {
    this.deps = deps;
    this.readBranch = deps.readBranch ?? readCurrentBranch;
    this.now = deps.now ?? Date.now;
  }

  list(): SessionPr[] {
    return this.deps.store.list();
  }

  branches(sessionId: string): string[] {
    return this.deps.store.branches(sessionId);
  }

  recordBranches(): Promise<void> {
    if (!this.recording) {
      this.recording = this.recordAll().finally(() => { this.recording = null; });
    }
    return this.recording;
  }

  requestLookup(sessionIds?: string[]): Promise<void> {
    if (this.isPaused()) return Promise.resolve();
    this.pending = mergeScopes(this.pending, sessionIds ? new Set(sessionIds) : 'all');
    if (!this.running) {
      this.running = Promise.resolve().then(() => this.drain());
    }
    return this.running;
  }

  link(sessionId: string, candidate: SessionPrLinkInput): void {
    if (!this.deps.getSessions().some((session) => session.id === sessionId)) throw new Error('Session no longer exists');
    this.deps.store.link(sessionId, candidateToSnapshot(candidate), this.nowIso());
    this.notify();
  }

  confirm(sessionId: string, prId: string): void {
    if (this.deps.store.confirm(sessionId, prId)) this.notify();
  }

  dismiss(sessionId: string, prId: string): void {
    if (this.deps.store.dismiss(sessionId, prId)) this.notify();
  }

  async destroySession(sessionId: string): Promise<void> {
    await this.recording;
    this.lastBranch.delete(sessionId);
    this.deps.store.destroySession(sessionId);
    this.notify();
  }

  private async recordAll(): Promise<void> {
    try {
      const sessions = this.deps.getUnarchivedSessions();
      const listed = new Set(sessions.map((session) => session.id));
      for (const id of [...this.lastBranch.keys()]) {
        if (!listed.has(id)) this.lastBranch.delete(id);
      }
      await Promise.all(sessions.map(async ({ id, workingDir }) => {
        const branch = await this.readBranch(workingDir);
        if (this.lastBranch.has(id) && this.lastBranch.get(id) === branch) return;
        if (isRecordableBranch(branch)) this.deps.store.recordBranch(id, branch, this.nowIso());
        this.lastBranch.set(id, branch);
      }));
    } catch (error) {
      console.error('[sessionPrs] Could not record branches', error);
    }
  }

  private async drain(): Promise<void> {
    try {
      while (this.pending) {
        const scope = this.pending;
        this.pending = null;
        if (!this.isPaused()) await this.runLookup(scope);
      }
    } finally {
      this.running = null;
    }
  }

  private async runLookup(scope: LookupScope): Promise<void> {
    try {
      await this.recording;
      const ids = [...new Set(this.deps.store.list().map((pr) => pr.prId))];
      const plan = this.planDiscovery(
        this.deps.getSessions().filter((session) => !session.archived && inScope(scope, session.id)),
      );
      if (ids.length === 0 && plan.targets.length === 0) return;

      const refreshed = new Map<string, PrSnapshot>();
      const byTarget = new Map<string, PrSnapshot[]>();
      for (const query of buildSessionPrQueries(ids, plan.targets)) {
        try {
          const data = await ghGraphql<unknown>(query.query, query.variables, { tolerate: VANISHED_NODE_ERRORS });
          const response = readSessionPrResponse(data, query);
          response.refreshed.forEach((pr, id) => refreshed.set(id, pr));
          response.byTarget.forEach((prs, key) => byTarget.set(key, prs));
        } catch (error) {
          if (this.pauseOn(error)) break;
          console.warn('[sessionPrs] Lookup request failed', error);
        }
      }

      this.applyLookup(refreshed, toHits(plan, byTarget));
    } catch (error) {
      console.error('[sessionPrs] Lookup failed', error);
    }
  }

  private planDiscovery(sessions: Session[]): DiscoveryPlan {
    const plan: DiscoveryPlan = { targets: [], sessionsByTarget: new Map() };
    if (sessions.length === 0) return plan;

    const repos = new Map(this.deps.getWorkspaces().map((workspace) => [workspace.key, workspace.repo]));
    for (const session of sessions) {
      const repo = session.project ? repos.get(session.project) : undefined;
      if (!repo || !REPO_NAME.test(repo)) continue;
      for (const branch of this.deps.store.branches(session.id)) {
        const target = { repo, branch };
        const key = targetKey(target);
        const entries = plan.sessionsByTarget.get(key);
        if (entries) {
          entries.push({ sessionId: session.id, branch });
        } else {
          plan.targets.push(target);
          plan.sessionsByTarget.set(key, [{ sessionId: session.id, branch }]);
        }
      }
    }
    return plan;
  }

  private applyLookup(refreshed: ReadonlyMap<string, PrSnapshot>, hits: BranchHit[]): void {
    const sessions = this.deps.getSessions();
    const reconciliation = reconcileSessionPrs({
      stored: this.deps.store.stored(),
      refreshed,
      hits,
      sessionCreatedAt: new Map(sessions.map((session) => [session.id, session.createdAt])),
    });
    const live = new Set(sessions.map((session) => session.id));
    if (this.deps.store.apply(reconciliation, live, this.nowIso())) this.notify();
  }

  private pauseOn(error: unknown): boolean {
    if (error instanceof GitHubRateLimitError) {
      this.pausedUntil = error.resetAt ?? this.now() + LOOKUP_PAUSE_MS;
    } else if (
      error instanceof GitHubAuthError
      || error instanceof GitHubUnavailableError
      || error instanceof GitHubServerError
    ) {
      this.pausedUntil = this.now() + LOOKUP_PAUSE_MS;
    } else {
      return false;
    }
    console.warn(
      `[sessionPrs] Pausing background lookups until ${new Date(this.pausedUntil).toISOString()}:`,
      (error as Error).message,
    );
    return true;
  }

  private isPaused(): boolean {
    return this.now() < this.pausedUntil;
  }

  private notify(): void {
    const win = this.deps.getWindow();
    if (!win || win.isDestroyed()) return;
    win.webContents.send('sessionPrs:changed', this.deps.store.list());
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }
}

function mergeScopes(current: LookupScope | null, next: LookupScope): LookupScope {
  if (current === 'all' || next === 'all') return 'all';
  return current ? new Set([...current, ...next]) : next;
}

function inScope(scope: LookupScope, sessionId: string): boolean {
  return scope === 'all' || scope.has(sessionId);
}

function toHits(plan: DiscoveryPlan, byTarget: ReadonlyMap<string, PrSnapshot[]>): BranchHit[] {
  const hits: BranchHit[] = [];
  plan.sessionsByTarget.forEach((entries, key) => {
    for (const pr of byTarget.get(key) ?? []) {
      for (const { sessionId, branch } of entries) hits.push({ sessionId, branch, pr });
    }
  });
  return hits;
}
