import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubAuthError, ghGraphql } from './github';
import { SessionPrManager } from './sessionPrs';
import { SessionPrTracker } from './sessionPrTracker';
import { LOOKUP_PAUSE_MS } from './sessionPrPolicy';
import { Session, WorkspaceEntry } from './types';

vi.mock('./github', async (importOriginal) => ({
  ...await importOriginal<typeof import('./github')>(),
  ghGraphql: vi.fn(),
}));

const SESSION_CREATED = '2026-12-01T10:00:00.000Z';
const WORKSPACES: WorkspaceEntry[] = [{ key: 'NRPCON', repo: 'rs-consent', workingDir: '/w/rs-consent' }];

let db: Database.Database;
let store: SessionPrManager;
let sessions: Session[];
let branches: Map<string, string | null>;
let now: number;
let send: ReturnType<typeof vi.fn>;
let tracker: SessionPrTracker;

function session(id: string, over: Partial<Session> = {}): Session {
  return {
    id, agent: 'opencode', agentSessionId: null, name: id, workingDir: `/w/${id}`, project: 'NRPCON',
    state: 'idle', dead: false, archived: false, createdAt: SESSION_CREATED, lastActive: SESSION_CREATED,
    jiraKey: null, jiraData: null, ...over,
  };
}

function prNode(id = 'PR_1', over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, number: 674, title: 'Title', url: 'https://github.com/Nykredit/rs-consent/pull/674', state: 'OPEN',
    isDraft: false, createdAt: '2026-12-02T10:00:00.000Z', mergedAt: null, headRefName: 'feature/a',
    repository: { owner: { login: 'Nykredit' }, name: 'rs-consent' }, ...over,
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function variablesOf(call: number): Record<string, unknown> {
  return vi.mocked(ghGraphql).mock.calls[call][1] as Record<string, unknown>;
}

beforeEach(() => {
  db = new Database(':memory:');
  store = new SessionPrManager(db);
  store.initialize();
  sessions = [session('s1')];
  branches = new Map([['/w/s1', 'feature/a']]);
  now = Date.parse('2026-12-11T12:00:00.000Z');
  send = vi.fn();
  tracker = new SessionPrTracker({
    store,
    getSessions: () => sessions,
    getUnarchivedSessions: () => sessions.filter((s) => !s.archived).map((s) => ({ id: s.id, workingDir: s.workingDir })),
    getWorkspaces: () => WORKSPACES,
    getWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
    readBranch: async (dir) => branches.get(dir) ?? null,
    now: () => now,
  });
  vi.mocked(ghGraphql).mockResolvedValue({ r0: { b0_0: { nodes: [prNode()] } } });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('SessionPrTracker.recordBranches', () => {
  it('records a branch only when it changes', async () => {
    // Given
    const record = vi.spyOn(store, 'recordBranch');
    await tracker.recordBranches();

    // When
    await tracker.recordBranches();
    branches.set('/w/s1', 'feature/b');
    await tracker.recordBranches();

    // Then
    expect(record.mock.calls.map((call) => call[1])).toEqual(['feature/a', 'feature/b']);
  });

  it('never records main or develop', async () => {
    // Given
    branches.set('/w/s1', 'develop');

    // When
    await tracker.recordBranches();

    // Then
    expect(store.branches('s1')).toEqual([]);
  });
});

describe('SessionPrTracker.requestLookup', () => {
  it('suggests a pull request found on a recorded branch and pushes the change', async () => {
    // Given
    await tracker.recordBranches();

    // When
    await tracker.requestLookup();

    // Then
    expect(variablesOf(0)).toMatchObject({ owner: 'Nykredit', r0: 'rs-consent', b0_0: 'feature/a' });
    expect(store.list().map((pr) => [pr.sessionId, pr.status, pr.branch])).toEqual([['s1', 'suggested', 'feature/a']]);
    expect(send).toHaveBeenCalledWith('sessionPrs:changed', store.list());
  });

  it('does not push when nothing changed', async () => {
    // Given
    await tracker.recordBranches();
    await tracker.requestLookup();
    send.mockClear();
    vi.mocked(ghGraphql).mockResolvedValue({ prs: [prNode()], r0: { b0_0: { nodes: [prNode()] } } });

    // When
    await tracker.requestLookup();

    // Then
    expect(send).not.toHaveBeenCalled();
  });

  it('asks GitHub nothing when there is nothing to ask', async () => {
    // Given
    sessions = [session('s1', { project: null })];
    await tracker.recordBranches();

    // When
    await tracker.requestLookup();

    // Then
    expect(ghGraphql).not.toHaveBeenCalled();
  });

  it('refreshes every stored pull request, even on a lookup scoped to another session', async () => {
    // Given
    sessions = [session('s1'), session('s2', { archived: true })];
    store.link('s2', {
      prId: 'PR_9', owner: 'Nykredit', repo: 'rs-consent', number: 9, url: 'u', title: 't', state: 'OPEN',
      isDraft: false, createdAt: SESSION_CREATED, mergedAt: null,
    }, SESSION_CREATED);
    vi.mocked(ghGraphql).mockResolvedValue({ prs: [prNode('PR_9', { number: 9, state: 'MERGED' })] });

    // When
    await tracker.requestLookup(['s1']);

    // Then
    expect(variablesOf(0).ids).toEqual(['PR_9']);
    expect(store.list().map((pr) => pr.state)).toEqual(['MERGED']);
  });

  it('gives no rows to a session destroyed while the lookup was in flight', async () => {
    // Given
    await tracker.recordBranches();
    const response = deferred<unknown>();
    vi.mocked(ghGraphql).mockReturnValue(response.promise as never);
    const lookup = tracker.requestLookup();
    await vi.waitFor(() => expect(ghGraphql).toHaveBeenCalled());

    // When
    sessions = [];
    response.resolve({ r0: { b0_0: { nodes: [prNode()] } } });
    await lookup;

    // Then
    expect(store.list()).toEqual([]);
  });

  it('serves requests made during a run with exactly one follow-up run', async () => {
    // Given
    await tracker.recordBranches();
    const first = deferred<unknown>();
    vi.mocked(ghGraphql).mockReturnValueOnce(first.promise as never);
    const running = tracker.requestLookup();
    await vi.waitFor(() => expect(ghGraphql).toHaveBeenCalledOnce());

    // When
    void tracker.requestLookup(['s1']);
    const last = tracker.requestLookup();
    first.resolve({});
    await Promise.all([running, last]);

    // Then
    expect(ghGraphql).toHaveBeenCalledTimes(2);
  });

  it('waits for a branch recording in flight', async () => {
    // Given
    const read = deferred<string | null>();
    tracker = new SessionPrTracker({
      store,
      getSessions: () => sessions,
      getUnarchivedSessions: () => [{ id: 's1', workingDir: '/w/s1' }],
      getWorkspaces: () => WORKSPACES,
      getWindow: () => null,
      readBranch: () => read.promise,
      now: () => now,
    });
    const recording = tracker.recordBranches();

    // When
    const lookup = tracker.requestLookup();
    read.resolve('feature/late');
    await Promise.all([recording, lookup]);

    // Then
    expect(variablesOf(0)).toMatchObject({ b0_0: 'feature/late' });
  });

  it('pauses background lookups after an authentication failure', async () => {
    // Given
    await tracker.recordBranches();
    vi.mocked(ghGraphql).mockRejectedValueOnce(new GitHubAuthError());
    await tracker.requestLookup();

    // When
    await tracker.requestLookup();
    now += LOOKUP_PAUSE_MS;
    await tracker.requestLookup();

    // Then
    expect(ghGraphql).toHaveBeenCalledTimes(2);
  });
});

describe('SessionPrTracker user actions', () => {
  it('rejects a manual link to a session that was destroyed before the request arrived', () => {
    // Given
    const candidate = { id: 'PR_1', owner: 'Nykredit', repo: 'rs-consent', number: 1, title: 'Title',
      state: 'OPEN' as const, isDraft: false, createdAt: '2026-12-01T00:00:00Z' };
    // When
    const link = () => tracker.link('missing', candidate);
    // Then
    expect(link).toThrow('Session no longer exists');
    expect(store.stored()).toEqual([]);
  });
  it('pushes a link, a confirmation and a dismissal', async () => {
    // Given
    await tracker.recordBranches();
    await tracker.requestLookup();
    send.mockClear();

    // When
    tracker.confirm('s1', 'PR_1');
    tracker.dismiss('s1', 'PR_1');

    // Then
    expect(send).toHaveBeenCalledTimes(2);
    expect(store.list()).toEqual([]);
  });

  it('forgets a destroyed session', async () => {
    // Given
    await tracker.recordBranches();
    await tracker.requestLookup();

    // When
    await tracker.destroySession('s1');

    // Then
    expect(store.stored()).toEqual([]);
    expect(store.branches('s1')).toEqual([]);
  });
});
