import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionPrManager } from './sessionPrs';
import { MAX_RECORDED_BRANCHES, PrSnapshot, Reconciliation } from './sessionPrPolicy';

const NOW = '2026-12-11T12:00:00.000Z';

let db: Database.Database;
let manager: SessionPrManager;

function snapshot(over: Partial<PrSnapshot> = {}): PrSnapshot {
  return {
    prId: 'PR_1',
    owner: 'Nykredit',
    repo: 'rs-consent',
    number: 674,
    url: 'https://github.com/Nykredit/rs-consent/pull/674',
    title: 'Title',
    state: 'OPEN',
    isDraft: false,
    createdAt: '2026-12-02T10:00:00.000Z',
    mergedAt: null,
    ...over,
  };
}

function reconciliation(over: Partial<Reconciliation> = {}): Reconciliation {
  return { refresh: [], suggest: [], withdraw: [], ...over };
}

function suggest(sessionId: string, pr: PrSnapshot = snapshot()): void {
  manager.apply(reconciliation({ suggest: [{ sessionId, branch: 'feature/a', pr }] }), new Set([sessionId]), NOW);
}

beforeEach(() => {
  db = new Database(':memory:');
  manager = new SessionPrManager(db);
  manager.initialize();
});

afterEach(() => {
  db.close();
});

describe('SessionPrManager.recordBranch', () => {
  it('lists branches most recently seen first, without duplicates', () => {
    // Given
    manager.recordBranch('s1', 'a', '2026-12-01T00:00:00.000Z');
    manager.recordBranch('s1', 'b', '2026-12-02T00:00:00.000Z');

    // When
    manager.recordBranch('s1', 'a', '2026-12-03T00:00:00.000Z');

    // Then
    expect(manager.branches('s1')).toEqual(['a', 'b']);
  });

  it('keeps only the most recently seen branches', () => {
    // Given
    for (let i = 0; i <= MAX_RECORDED_BRANCHES; i++) {
      manager.recordBranch('s1', `b${i}`, new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString());
    }

    // When
    const branches = manager.branches('s1');

    // Then
    expect(branches).toHaveLength(MAX_RECORDED_BRANCHES);
    expect(branches).not.toContain('b0');
  });
});

describe('SessionPrManager suggestions and links', () => {
  it('lists a suggestion with its branch', () => {
    // When
    suggest('s1');

    // Then
    expect(manager.list()).toEqual([expect.objectContaining({
      sessionId: 's1', prId: 'PR_1', status: 'suggested', branch: 'feature/a', prCreatedAt: '2026-12-02T10:00:00.000Z',
    })]);
  });

  it('skips suggestions for sessions that no longer exist', () => {
    // When
    const changed = manager.apply(
      reconciliation({ suggest: [{ sessionId: 'gone', branch: 'feature/a', pr: snapshot() }] }), new Set(), NOW,
    );

    // Then
    expect(changed).toBe(false);
    expect(manager.list()).toEqual([]);
  });

  it('reports no change for an empty reconciliation', () => {
    // Given
    suggest('s1');

    // When
    const changed = manager.apply(reconciliation(), new Set(['s1']), NOW);

    // Then
    expect(changed).toBe(false);
  });

  it('confirms a suggestion into a link', () => {
    // Given
    suggest('s1');

    // When
    const changed = manager.confirm('s1', 'PR_1');

    // Then
    expect(changed).toBe(true);
    expect(manager.list()[0].status).toBe('linked');
  });

  it('hides a dismissed pull request but remembers it', () => {
    // Given
    suggest('s1');

    // When
    manager.dismiss('s1', 'PR_1');

    // Then
    expect(manager.list()).toEqual([]);
    expect(manager.stored().map((row) => row.status)).toEqual(['dismissed']);
  });

  it('withdraws only rows that are still suggestions', () => {
    // Given
    suggest('s1');
    suggest('s2');
    manager.confirm('s2', 'PR_1');

    // When
    manager.apply(reconciliation({
      withdraw: [{ sessionId: 's1', prId: 'PR_1' }, { sessionId: 's2', prId: 'PR_1' }],
    }), new Set(['s1', 's2']), NOW);

    // Then
    expect(manager.list().map((pr) => [pr.sessionId, pr.status])).toEqual([['s2', 'linked']]);
  });

  it('refreshes a snapshot across every session', () => {
    // Given
    suggest('s1');
    suggest('s2');

    // When
    manager.apply(reconciliation({ refresh: [snapshot({ state: 'MERGED', title: 'Merged' })] }), new Set(), NOW);

    // Then
    expect(manager.list().map((pr) => [pr.state, pr.title])).toEqual([['MERGED', 'Merged'], ['MERGED', 'Merged']]);
  });

  it('links a dismissed pull request again', () => {
    // Given
    suggest('s1');
    manager.dismiss('s1', 'PR_1');

    // When
    manager.link('s1', snapshot(), NOW);

    // Then
    expect(manager.list().map((pr) => pr.status)).toEqual(['linked']);
  });

  it('forgets everything about a destroyed session', () => {
    // Given
    suggest('s1');
    manager.recordBranch('s1', 'feature/a', NOW);

    // When
    manager.destroySession('s1');

    // Then
    expect(manager.stored()).toEqual([]);
    expect(manager.branches('s1')).toEqual([]);
  });
});
