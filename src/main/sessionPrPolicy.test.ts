import { describe, expect, it } from 'vitest';
import {
  BranchHit, PrSnapshot, QUERY_CHUNK, StoredSessionPr, buildSessionPrQueries, candidateToSnapshot,
  isRecordableBranch, isTurnEnd, parseLinkCandidate, prUrl, readSessionPrResponse, reconcileSessionPrs,
  targetKey, toPrSnapshot,
} from './sessionPrPolicy';
import { PrCandidate, SessionState } from './types';

const SESSION_CREATED = '2026-12-01T10:00:00.000Z';

function snapshot(over: Partial<PrSnapshot> = {}): PrSnapshot {
  return {
    prId: 'PR_1',
    owner: 'Nykredit',
    repo: 'rs-consent',
    number: 674,
    url: 'https://github.com/Nykredit/rs-consent/pull/674',
    title: 'NRPCON-1: Do things',
    state: 'OPEN',
    isDraft: false,
    createdAt: '2026-12-02T10:00:00.000Z',
    mergedAt: null,
    ...over,
  };
}

function stored(over: Partial<StoredSessionPr> = {}): StoredSessionPr {
  const pr = snapshot();
  return {
    sessionId: 's1',
    prId: pr.prId,
    status: 'suggested',
    owner: pr.owner,
    repo: pr.repo,
    number: pr.number,
    url: pr.url,
    title: pr.title,
    state: pr.state,
    isDraft: pr.isDraft,
    ...over,
  };
}

function hit(over: Partial<BranchHit> = {}, pr: Partial<PrSnapshot> = {}): BranchHit {
  return { sessionId: 's1', branch: 'feature/NRPCON-1', pr: snapshot(pr), ...over };
}

function reconcile(input: {
  stored?: StoredSessionPr[];
  refreshed?: PrSnapshot[];
  hits?: BranchHit[];
  createdAt?: Record<string, string>;
}): ReturnType<typeof reconcileSessionPrs> {
  return reconcileSessionPrs({
    stored: input.stored ?? [],
    refreshed: new Map((input.refreshed ?? []).map((pr) => [pr.prId, pr])),
    hits: input.hits ?? [],
    sessionCreatedAt: new Map(Object.entries(input.createdAt ?? { s1: SESSION_CREATED, s2: SESSION_CREATED })),
  });
}

describe('isRecordableBranch', () => {
  it.each([
    ['feature/NRPCON-1', true],
    ['main', false],
    ['develop', false],
    ['', false],
    [null, false],
  ])('treats %j as recordable: %s', (branch, expected) => {
    // When
    const result = isRecordableBranch(branch);

    // Then
    expect(result).toBe(expected);
  });
});

describe('isTurnEnd', () => {
  it.each<[SessionState, SessionState, boolean]>([
    ['running', 'idle', true],
    ['awaiting', 'idle', true],
    ['suspended', 'idle', false],
    ['idle', 'running', false],
    ['running', 'awaiting', false],
  ])('%s → %s is a turn end: %s', (previous, next, expected) => {
    // When
    const result = isTurnEnd(previous, next);

    // Then
    expect(result).toBe(expected);
  });
});

describe('prUrl', () => {
  it('builds the GitHub address of a pull request', () => {
    // When
    const url = prUrl({ owner: 'Nykredit', repo: 'rs-consent', number: 12 });

    // Then
    expect(url).toBe('https://github.com/Nykredit/rs-consent/pull/12');
  });
});

describe('toPrSnapshot', () => {
  it('normalises a GraphQL pull request node', () => {
    // Given
    const node = {
      id: 'PR_9', number: 9, title: 'Title', url: 'https://github.com/Nykredit/x/pull/9', state: 'MERGED',
      isDraft: false, createdAt: '2026-01-01T00:00:00Z', mergedAt: '2026-01-02T00:00:00Z',
      repository: { owner: { login: 'Nykredit' }, name: 'x' },
    };

    // When
    const pr = toPrSnapshot(node);

    // Then
    expect(pr).toEqual({
      prId: 'PR_9', owner: 'Nykredit', repo: 'x', number: 9, url: 'https://github.com/Nykredit/x/pull/9',
      title: 'Title', state: 'MERGED', isDraft: false, createdAt: '2026-01-01T00:00:00Z',
      mergedAt: '2026-01-02T00:00:00Z',
    });
  });

  it('rejects a vanished node', () => {
    // When
    const pr = toPrSnapshot(null);

    // Then
    expect(pr).toBeNull();
  });
});

describe('buildSessionPrQueries', () => {
  it('passes ids, repositories and branches as variables only', () => {
    // Given
    const branch = 'feature/"quoted"';

    // When
    const [query] = buildSessionPrQueries(['PR_1'], [{ repo: 'rs-consent', branch }]);

    // Then
    expect(query.query).not.toContain('rs-consent');
    expect(query.query).not.toContain(branch);
    expect(query.query).toContain('prs: nodes(ids: $ids)');
    expect(query.query).toContain('r0: repository(owner: $owner, name: $r0)');
    expect(query.query).toContain('b0_0: pullRequests(headRefName: $b0_0, states: [OPEN, MERGED]');
    expect(query.variables).toEqual({ ids: ['PR_1'], owner: 'Nykredit', r0: 'rs-consent', b0_0: branch });
  });

  it('groups branches of one repository under one alias', () => {
    // When
    const [query] = buildSessionPrQueries([], [
      { repo: 'a', branch: 'x' }, { repo: 'b', branch: 'y' }, { repo: 'a', branch: 'z' },
    ]);

    // Then
    expect(query.variables).toEqual({ owner: 'Nykredit', r0: 'a', b0_0: 'x', b0_1: 'z', r1: 'b', b1_0: 'y' });
    expect(query.query).not.toContain('nodes(ids:');
  });

  it('chunks ids and branch pairs into documents of at most fifty each', () => {
    // Given
    const ids = Array.from({ length: QUERY_CHUNK + 1 }, (_, i) => `PR_${i}`);
    const targets = Array.from({ length: QUERY_CHUNK * 2 + 1 }, (_, i) => ({ repo: 'a', branch: `b${i}` }));

    // When
    const queries = buildSessionPrQueries(ids, targets);

    // Then
    expect(queries).toHaveLength(3);
    expect(queries.map((q) => (q.variables.ids as string[] | undefined)?.length ?? 0)).toEqual([50, 1, 0]);
    expect(queries.map((q) => q.targets.length)).toEqual([50, 50, 1]);
  });

  it('builds nothing when there is nothing to ask', () => {
    // When
    const queries = buildSessionPrQueries([], []);

    // Then
    expect(queries).toEqual([]);
  });
});

describe('readSessionPrResponse', () => {
  it('maps aliases back to their branch and skips vanished nodes and repositories', () => {
    // Given
    const [query] = buildSessionPrQueries(['PR_1', 'PR_GONE'], [
      { repo: 'rs-consent', branch: 'feature/a' }, { repo: 'not-ours', branch: 'feature/b' },
    ]);
    const node = { id: 'PR_1', number: 1, state: 'OPEN', repository: { owner: { login: 'Nykredit' }, name: 'rs-consent' } };
    const data = { prs: [node, null], r0: { b0_0: { nodes: [node] } }, r1: null };

    // When
    const response = readSessionPrResponse(data, query);

    // Then
    expect([...response.refreshed.keys()]).toEqual(['PR_1']);
    expect(response.byTarget.get(targetKey({ repo: 'rs-consent', branch: 'feature/a' }))?.map((p) => p.prId))
      .toEqual(['PR_1']);
    expect(response.byTarget.get(targetKey({ repo: 'not-ours', branch: 'feature/b' }))).toEqual([]);
  });
});

describe('reconcileSessionPrs', () => {
  it('suggests an open pull request found on a recorded branch', () => {
    // When
    const result = reconcile({ hits: [hit()] });

    // Then
    expect(result.suggest).toEqual([hit()]);
  });

  it('suggests a draft', () => {
    // When
    const result = reconcile({ hits: [hit({}, { isDraft: true })] });

    // Then
    expect(result.suggest).toHaveLength(1);
  });

  it('suggests a pull request merged after the session was created', () => {
    // When
    const result = reconcile({ hits: [hit({}, { state: 'MERGED', mergedAt: '2026-12-03T00:00:00.000Z' })] });

    // Then
    expect(result.suggest).toHaveLength(1);
  });

  it('does not suggest a pull request merged before the session was created', () => {
    // When
    const result = reconcile({ hits: [hit({}, { state: 'MERGED', mergedAt: '2026-11-30T00:00:00.000Z' })] });

    // Then
    expect(result.suggest).toEqual([]);
  });

  it('judges a merge against the creation of the session the hit belongs to', () => {
    // Given
    const merged = { state: 'MERGED' as const, mergedAt: '2026-12-03T00:00:00.000Z' };

    // When
    const result = reconcile({
      hits: [hit({ sessionId: 's1' }, merged), hit({ sessionId: 's2' }, merged)],
      createdAt: { s1: SESSION_CREATED, s2: '2026-12-04T00:00:00.000Z' },
    });

    // Then
    expect(result.suggest.map((h) => h.sessionId)).toEqual(['s1']);
  });

  it('never suggests a closed pull request', () => {
    // When
    const result = reconcile({ hits: [hit({}, { state: 'CLOSED' })] });

    // Then
    expect(result.suggest).toEqual([]);
  });

  it('never suggests a dismissed pull request again', () => {
    // When
    const result = reconcile({ stored: [stored({ status: 'dismissed' })], hits: [hit()] });

    // Then
    expect(result.suggest).toEqual([]);
  });

  it('suggests one pull request to every session that worked on its branch', () => {
    // When
    const result = reconcile({ hits: [hit({ sessionId: 's1' }), hit({ sessionId: 's2' })] });

    // Then
    expect(result.suggest.map((h) => h.sessionId)).toEqual(['s1', 's2']);
  });

  it('withdraws a suggestion closed without merging', () => {
    // When
    const result = reconcile({ stored: [stored()], refreshed: [snapshot({ state: 'CLOSED' })] });

    // Then
    expect(result.withdraw).toEqual([{ sessionId: 's1', prId: 'PR_1' }]);
  });

  it('never withdraws a linked pull request', () => {
    // When
    const result = reconcile({ stored: [stored({ status: 'linked' })], refreshed: [snapshot({ state: 'CLOSED' })] });

    // Then
    expect(result.withdraw).toEqual([]);
    expect(result.refresh.map((pr) => pr.state)).toEqual(['CLOSED']);
  });

  it('refreshes only snapshots that changed, once per pull request', () => {
    // Given
    const rows = [stored(), stored({ sessionId: 's2' }), stored({ prId: 'PR_2' })];
    const refreshed = [snapshot({ title: 'Renamed' }), snapshot({ prId: 'PR_2' })];

    // When
    const result = reconcile({ stored: rows, refreshed });

    // Then
    expect(result.refresh.map((pr) => [pr.prId, pr.title])).toEqual([['PR_1', 'Renamed']]);
  });

  it('keeps the last known snapshot of a vanished pull request', () => {
    // When
    const result = reconcile({ stored: [stored({ status: 'linked' })] });

    // Then
    expect(result).toEqual({ refresh: [], suggest: [], withdraw: [] });
  });
});

describe('parseLinkCandidate', () => {
  const candidate: PrCandidate = {
    id: 'PR_1', number: 674, title: 'Title', owner: 'Nykredit', repo: 'rs-consent',
    nameWithOwner: 'Nykredit/rs-consent', headRefName: 'feature/a', baseRefName: 'develop', isDraft: false,
    state: 'OPEN', author: 'me', createdAt: '2026-12-02T10:00:00.000Z', closedAt: null, updatedAt: '',
  };

  it('accepts a well-formed candidate', () => {
    // When
    const parsed = parseLinkCandidate(candidate);

    // Then
    expect(parsed).toEqual({
      id: candidate.id, number: candidate.number, title: candidate.title, owner: candidate.owner,
      repo: candidate.repo, state: candidate.state, isDraft: candidate.isDraft, createdAt: candidate.createdAt,
    });
  });

  it.each([
    ['no id', { id: '' }],
    ['a fractional number', { number: 1.5 }],
    ['an owner with a slash', { owner: 'a/b' }],
    ['a repository with a space', { repo: 'a b' }],
    ['no title', { title: undefined }],
    ['no creation time', { createdAt: 1 }],
    ['an invalid creation time', { createdAt: '' }],
    ['an unknown state', { state: 'unknown' }],
    ['a non-boolean draft flag', { isDraft: 'yes' }],
  ])('rejects a candidate with %s', (_label, patch) => {
    // When
    const parsed = parseLinkCandidate({ ...candidate, ...patch });

    // Then
    expect(parsed).toBeNull();
  });

  it('turns a candidate into a snapshot with its GitHub address', () => {
    // When
    const pr = candidateToSnapshot(candidate);

    // Then
    expect(pr).toMatchObject({ prId: 'PR_1', url: 'https://github.com/Nykredit/rs-consent/pull/674', mergedAt: null });
  });
});
