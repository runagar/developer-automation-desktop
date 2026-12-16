import { create } from 'zustand';
import { SessionPrLinkInput, SessionPr } from '../../main/types';
import { compareDesc } from '../../main/githubPrLists';
import { findPrLinks } from '../utils/prLinks';
import { STALE_MS } from './githubStore';

const SHELL_TAIL_CHARS = 200;
const SHELL_DEBOUNCE_MS = 2000;

const shellTails = new Map<string, string>();
const seenLinks = new Map<string, Map<string, number>>();
const shellTimers = new Map<string, ReturnType<typeof setTimeout>>();

function samePr(a: SessionPr, b: SessionPr): boolean {
  return a.prId === b.prId
    && a.status === b.status
    && a.state === b.state
    && a.isDraft === b.isDraft
    && a.title === b.title
    && a.url === b.url
    && a.number === b.number
    && a.owner === b.owner
    && a.repo === b.repo
    && a.branch === b.branch
    && a.prCreatedAt === b.prCreatedAt;
}

function sameList(a: SessionPr[], b: SessionPr[]): boolean {
  return a.length === b.length && a.every((pr, i) => samePr(pr, b[i]));
}

function byStatusThenNewest(a: SessionPr, b: SessionPr): number {
  if (a.status !== b.status) return a.status === 'linked' ? -1 : 1;
  return compareDesc(a.prCreatedAt, b.prCreatedAt);
}

export function groupSessionPrs(
  prs: SessionPr[],
  previous: Readonly<Record<string, SessionPr[]>> = {},
): Record<string, SessionPr[]> {
  const grouped: Record<string, SessionPr[]> = {};
  for (const pr of prs) (grouped[pr.sessionId] ??= []).push(pr);
  for (const [sessionId, list] of Object.entries(grouped)) {
    list.sort(byStatusThenNewest);
    const before = previous[sessionId];
    if (before && sameList(before, list)) grouped[sessionId] = before;
  }
  return grouped;
}

interface SessionPrStore {
  bySession: Record<string, SessionPr[]>;
  byPr: Record<string, string[]>;
  lastFullLookupAt: number | null;
  fullLookupInFlight: boolean;

  apply: (prs: SessionPr[]) => void;
  load: () => Promise<void>;
  lookup: (sessionIds?: string[]) => Promise<void>;
  pollTick: () => void;
  maybePollTick: () => void;
  link: (sessionId: string, candidate: SessionPrLinkInput) => Promise<void>;
  confirm: (sessionId: string, prId: string) => Promise<void>;
  dismiss: (sessionId: string, prId: string) => Promise<void>;
  handleShellOutput: (sessionId: string, data: string) => void;
  cleanupSession: (sessionId: string) => void;
}

export const useSessionPrStore = create<SessionPrStore>((set, get) => ({
  bySession: {},
  byPr: {},
  lastFullLookupAt: null,
  fullLookupInFlight: false,

  apply: (prs) => {
    set((s) => {
      const byPr: Record<string, string[]> = {};
      for (const pr of prs) {
        if (pr.status === 'linked') (byPr[pr.prId] ??= []).push(pr.sessionId);
      }
      for (const [id, ids] of Object.entries(byPr)) {
        const before = s.byPr[id];
        if (before?.length === ids.length && before.every((value, i) => value === ids[i])) byPr[id] = before;
      }
      return { bySession: groupSessionPrs(prs, s.bySession), byPr };
    });
  },

  load: async () => {
    get().apply(await window.dad.sessionPrsList());
  },

  lookup: async (sessionIds) => {
    if (sessionIds) {
      await window.dad.sessionPrsLookup(sessionIds);
      return;
    }
    if (get().fullLookupInFlight) return;
    set({ fullLookupInFlight: true });
    try {
      await window.dad.sessionPrsLookup();
      set({ lastFullLookupAt: Date.now() });
    } finally {
      set({ fullLookupInFlight: false });
    }
  },

  pollTick: () => {
    void get().lookup();
  },

  maybePollTick: () => {
    const { lastFullLookupAt } = get();
    if (lastFullLookupAt === null || Date.now() - lastFullLookupAt >= STALE_MS) void get().lookup();
  },

  link: (sessionId, candidate) => window.dad.sessionPrsLink(sessionId, candidate),

  confirm: (sessionId, prId) => window.dad.sessionPrsConfirm(sessionId, prId),

  dismiss: (sessionId, prId) => window.dad.sessionPrsDismiss(sessionId, prId),

  handleShellOutput: (sessionId, data) => {
    const text = (shellTails.get(sessionId) ?? '') + data;
    shellTails.set(sessionId, text.slice(-SHELL_TAIL_CHARS));

    const now = Date.now();
    const seen = seenLinks.get(sessionId) ?? new Map<string, number>();
    seenLinks.set(sessionId, seen);
    let fresh = false;
    for (const link of findPrLinks(text)) {
      const seenAt = seen.get(link);
      if (seenAt !== undefined && now - seenAt < STALE_MS) continue;
      seen.set(link, now);
      fresh = true;
    }
    if (!fresh) return;

    shellTails.set(sessionId, '');
    const pending = shellTimers.get(sessionId);
    if (pending) clearTimeout(pending);
    shellTimers.set(sessionId, setTimeout(() => {
      shellTimers.delete(sessionId);
      void get().lookup([sessionId]);
    }, SHELL_DEBOUNCE_MS));
  },

  cleanupSession: (sessionId) => {
    shellTails.delete(sessionId);
    seenLinks.delete(sessionId);
    const pending = shellTimers.get(sessionId);
    if (pending) clearTimeout(pending);
    shellTimers.delete(sessionId);
    get().apply(Object.values(get().bySession).flat().filter((pr) => pr.sessionId !== sessionId));
  },
}));

export function registerSessionPrListeners(): () => void {
  const unsubscribe = window.dad.onSessionPrsChanged((prs) => useSessionPrStore.getState().apply(prs));
  void useSessionPrStore.getState().load().catch((error) => {
    console.error('[sessionPrs] Could not load session pull requests', error);
  });
  return unsubscribe;
}
