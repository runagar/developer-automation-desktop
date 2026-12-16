import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionPr } from '../../main/types';
import { STALE_MS } from './githubStore';
import { groupSessionPrs, useSessionPrStore } from './sessionPrStore';

const LINK = 'https://github.com/Nykredit/rs-consent/pull/674';

function pr(over: Partial<SessionPr> = {}): SessionPr {
  return {
    sessionId: 's1', prId: 'PR_1', owner: 'Nykredit', repo: 'rs-consent', number: 674, url: LINK, title: 'Title',
    state: 'OPEN', isDraft: false, prCreatedAt: '2026-12-02T10:00:00.000Z', status: 'linked', branch: null, ...over,
  };
}

describe('groupSessionPrs', () => {
  it('lists linked pull requests before suggestions, each newest first', () => {
    // Given
    const prs = [
      pr({ prId: 'old-suggested', status: 'suggested', prCreatedAt: '2026-12-01T00:00:00Z' }),
      pr({ prId: 'old-linked', prCreatedAt: '2026-12-01T00:00:00Z' }),
      pr({ prId: 'new-suggested', status: 'suggested', prCreatedAt: '2026-12-03T00:00:00Z' }),
      pr({ prId: 'new-linked', prCreatedAt: '2026-12-03T00:00:00Z' }),
      pr({ prId: 'elsewhere', sessionId: 's2' }),
    ];

    // When
    const grouped = groupSessionPrs(prs);

    // Then
    expect(grouped.s1.map((p) => p.prId)).toEqual(['new-linked', 'old-linked', 'new-suggested', 'old-suggested']);
    expect(grouped.s2.map((p) => p.prId)).toEqual(['elsewhere']);
  });

  it('keeps the previous list of a session whose pull requests did not change', () => {
    // Given
    const previous = groupSessionPrs([pr(), pr({ sessionId: 's2' })]);

    // When
    const next = groupSessionPrs([pr(), pr({ sessionId: 's2', title: 'Renamed' })], previous);

    // Then
    expect(next.s1).toBe(previous.s1);
    expect(next.s2).not.toBe(previous.s2);
  });
});

describe('useSessionPrStore', () => {
  let dad: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    vi.useFakeTimers();
    dad = {
      sessionPrsList: vi.fn().mockResolvedValue([]),
      sessionPrsLookup: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal('window', { dad });
    useSessionPrStore.setState({ bySession: {}, byPr: {}, lastFullLookupAt: null, fullLookupInFlight: false });
    useSessionPrStore.getState().cleanupSession('s1');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('looks everything up when nothing has been looked up yet', () => {
    // When
    useSessionPrStore.getState().maybePollTick();

    // Then
    expect(dad.sessionPrsLookup).toHaveBeenCalledOnce();
  });

  it('skips the activation lookup while the last full lookup is fresh', () => {
    // Given
    useSessionPrStore.setState({ lastFullLookupAt: Date.now() - STALE_MS + 1000 });

    // When
    useSessionPrStore.getState().maybePollTick();

    // Then
    expect(dad.sessionPrsLookup).not.toHaveBeenCalled();
  });

  it('looks up a session when a pull request link appears in its shell, even split across chunks', async () => {
    // Given
    const { handleShellOutput } = useSessionPrStore.getState();

    // When
    handleShellOutput('s1', `Creating pull request\nhttps://github.com/Nykredit/rs-con`);
    handleShellOutput('s1', 'sent/pull/674\n');
    await vi.advanceTimersByTimeAsync(2000);

    // Then
    expect(dad.sessionPrsLookup).toHaveBeenCalledExactlyOnceWith(['s1']);
  });

  it('debounces a burst of links into one lookup', async () => {
    // Given
    const { handleShellOutput } = useSessionPrStore.getState();

    // When
    handleShellOutput('s1', `${LINK}\n`);
    handleShellOutput('s1', 'https://github.com/Nykredit/rs-consent/pull/675\n');
    await vi.advanceTimersByTimeAsync(2000);

    // Then
    expect(dad.sessionPrsLookup).toHaveBeenCalledOnce();
  });

  it('ignores a link repainted on screen again', async () => {
    // Given
    const { handleShellOutput } = useSessionPrStore.getState();
    handleShellOutput('s1', `${LINK}\n`);
    await vi.advanceTimersByTimeAsync(2000);

    // When
    handleShellOutput('s1', `prompt$ ${LINK}\n`);
    await vi.advanceTimersByTimeAsync(2000);

    // Then
    expect(dad.sessionPrsLookup).toHaveBeenCalledOnce();
  });

  it('forgets a destroyed session', () => {
    // Given
    useSessionPrStore.getState().apply([pr()]);

    // When
    useSessionPrStore.getState().cleanupSession('s1');

    // Then
    expect(useSessionPrStore.getState().bySession).toEqual({});
    expect(useSessionPrStore.getState().byPr).toEqual({});
  });

  it('projects only confirmed relationships and preserves unchanged id arrays across snapshot refreshes', () => {
    // Given
    useSessionPrStore.getState().apply([pr(), pr({ sessionId: 's2', status: 'suggested' })]);
    const before = useSessionPrStore.getState().byPr.PR_1;
    // When
    useSessionPrStore.getState().apply([pr({ title: 'Renamed' }), pr({ sessionId: 's2', status: 'suggested' })]);
    const unchanged = useSessionPrStore.getState().byPr.PR_1;
    useSessionPrStore.getState().apply([pr(), pr({ sessionId: 's2' })]);
    // Then
    expect(before).toEqual(['s1']);
    expect(unchanged).toBe(before);
    expect(useSessionPrStore.getState().byPr.PR_1).toEqual(['s1', 's2']);
  });
});
