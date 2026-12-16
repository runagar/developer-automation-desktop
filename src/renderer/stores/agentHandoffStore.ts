import { create } from 'zustand';
import type { PrPasteRequest, PrRef, SessionPrLinkInput, WorkspaceEntry } from '../../main/types';
import { formatRef } from '../../main/githubPrLists';
import { useLayoutStore } from './layoutStore';
import { useSessionStore } from './sessionStore';
import { useSessionPrStore } from './sessionPrStore';
import { suppressClicksFor } from '../utils/clickGuard';

interface PickerRequest {
  id: number;
  pr: SessionPrLinkInput;
  mode: 'link' | 'notify';
  createdSessionId?: string;
}

export interface StagedPrReference {
  id: number;
  ref: PrRef;
  error: string | null;
  busy: boolean;
}

interface OpenRequest {
  id: number;
  sessionId: string;
  ref?: PrRef;
  intent?: PrPasteRequest['intent'];
  waitForStartup: boolean;
}

interface TerminalRequest extends OpenRequest {
  panelId: string;
  attachGen: number;
  started: boolean;
  expiresAt: number;
}

interface AgentHandoffStore {
  picker: PickerRequest | null;
  pickerBusy: boolean;
  pickerError: string | null;
  pendingOpen: OpenRequest | null;
  openError: string | null;
  request: TerminalRequest | null;
  staged: Record<string, StagedPrReference[]>;
  openPicker: (pr: SessionPrLinkInput, mode: PickerRequest['mode']) => void;
  closePicker: () => void;
  chooseSession: (id: string, waitForStartup?: boolean) => Promise<void>;
  createAndChoose: (workspace: WorkspaceEntry) => Promise<void>;
  openSession: (id: string) => void;
  notify: (id: string, ref: PrRef, waitForStartup?: boolean) => void;
  paste: (id: string, ref: PrRef) => void;
  confirmOpen: () => Promise<void>;
  cancelOpen: () => void;
  clearOpenError: () => void;
  terminalReady: (requestId: number, newAttachment?: boolean) => Promise<void>;
  cancelAttempt: (reason?: string) => void;
  dismiss: (sessionId: string, ref: PrRef) => void;
  cleanupSession: (sessionId: string) => void;
}

let sequence = 0;
let openGeneration = 0;
const HANDOFF_STARTUP_TIMEOUT_MS = 30000;
const HANDOFF_ATTACH_TIMEOUT_MS = 10000;
const HANDOFF_RETRY_MS = 200;
const HANDOFF_INPUT_SETTLE_MS = 2000;

function stage(sessionId: string, ref: PrRef): void {
  useAgentHandoffStore.setState((state) => {
    const before = state.staged[sessionId] ?? [];
    if (before.some((entry) => formatRef(entry.ref) === formatRef(ref))) return state;
    return { staged: { ...state.staged, [sessionId]: [...before, { id: ++sequence, ref, error: null, busy: false }] } };
  });
}

function updateStage(sessionId: string, ref: PrRef, patch: Partial<StagedPrReference>): void {
  useAgentHandoffStore.setState((state) => {
    const entries = state.staged[sessionId];
    if (!entries?.some((entry) => formatRef(entry.ref) === formatRef(ref))) return state;
    return { staged: { ...state.staged, [sessionId]: entries
      .map((entry) => formatRef(entry.ref) === formatRef(ref) ? { ...entry, ...patch } : entry) } };
  });
}

function revealTerminal(open: OpenRequest): void {
  const sessionStore = useSessionStore.getState();
  const session = sessionStore.sessions.find((candidate) => candidate.id === open.sessionId);
  if (!session || session.archived || session.dead) throw new Error('The session is no longer available');
  useAgentHandoffStore.getState().cancelAttempt();
  const layout = useLayoutStore.getState();
  sessionStore.setActiveSessionId(session.id);
  layout.switchDefaultPanels(session.id);
  layout.setActiveTab('agent-smith');
  let panel = layout.findLinkedPanel('terminal', session.id, 'agent-smith') ?? layout.getDefaultPanel('terminal', 'agent-smith');
  if (!panel) {
    const id = layout.spawnPanel('terminal', session.id);
    if (id) panel = useLayoutStore.getState().getInstance(id, 'agent-smith');
  }
  if (!panel) throw new Error('Could not open an agent terminal');
  layout.setPlacement(panel.id, { ...panel.placement, visible: true });
  layout.bringToFront(panel.id);
  suppressClicksFor(500);
  useAgentHandoffStore.setState({
    request: {
      ...open, panelId: panel.id, attachGen: sessionStore.attachGen.get(session.id) ?? 0,
      started: false, expiresAt: Date.now() + (open.waitForStartup ? HANDOFF_STARTUP_TIMEOUT_MS : HANDOFF_ATTACH_TIMEOUT_MS),
    }, openError: null,
  });
}

function openDestination(sessionId: string, ref?: PrRef, intent?: PrPasteRequest['intent'], waitForStartup = false): void {
  openGeneration++;
  const store = useAgentHandoffStore.getState();
  store.cancelAttempt();
  const session = useSessionStore.getState().sessions.find((candidate) => candidate.id === sessionId);
  if (!session) {
    useAgentHandoffStore.setState({ openError: 'The session no longer exists.' });
    return;
  }
  const reference = ref ? { owner: ref.owner, repo: ref.repo, number: ref.number } : undefined;
  if (reference) stage(sessionId, reference);
  const open: OpenRequest = {
    id: ++sequence, sessionId, ref: reference, intent,
    waitForStartup: session.agent === 'opencode' && (waitForStartup || useSessionStore.getState().startupPhases.has(sessionId)),
  };
  if (session.archived || session.dead) {
    useAgentHandoffStore.setState({ pendingOpen: open, openError: null });
    return;
  }
  try {
    revealTerminal(open);
  } catch (error) {
    useAgentHandoffStore.setState({ openError: error instanceof Error ? error.message : String(error) });
  }
}

function isCurrentRequest(id: number): boolean {
  const request = useAgentHandoffStore.getState().request;
  if (!request || request.id !== id) return false;
  const sessions = useSessionStore.getState();
  const session = sessions.sessions.find((candidate) => candidate.id === request.sessionId);
  const layout = useLayoutStore.getState();
  const panel = layout.getInstance(request.panelId, 'agent-smith');
  return !!session && !session.archived && !session.dead && layout.activeTab === 'agent-smith' &&
    sessions.activeSessionId === session.id && (sessions.attachGen.get(session.id) ?? 0) === request.attachGen &&
    panel?.currentSessionId === session.id && panel.placement.visible;
}

export const useAgentHandoffStore = create<AgentHandoffStore>((set, get) => ({
  picker: null, pickerBusy: false, pickerError: null, pendingOpen: null, openError: null, request: null, staged: {},

  openPicker: (pr, mode) => {
    const { id, owner, repo, number, title, state, isDraft, createdAt } = pr;
    set({ picker: { id: ++sequence, pr: { id, owner, repo, number, title, state, isDraft, createdAt }, mode }, pickerError: null, pickerBusy: false });
  },
  closePicker: () => set({ picker: null, pickerBusy: false, pickerError: null }),
  clearOpenError: () => set({ openError: null }),

  chooseSession: async (id, waitForStartup = false) => {
    const picker = get().picker;
    if (!picker || get().pickerBusy) return;
    set({ pickerBusy: true, pickerError: null });
    try {
      if (!useSessionStore.getState().sessions.some((session) => session.id === id)) throw new Error('Session no longer exists');
      const alreadyLinked = useSessionPrStore.getState().bySession[id]?.some((pr) => pr.prId === picker.pr.id && pr.status === 'linked');
      if (!alreadyLinked) await useSessionPrStore.getState().link(id, picker.pr);
      if (get().picker?.id !== picker.id) return;
      set({ picker: null, pickerBusy: false });
      if (picker.mode === 'notify') get().notify(id, picker.pr, waitForStartup);
    } catch (error) {
      if (get().picker?.id === picker.id) set({ pickerBusy: false, pickerError: error instanceof Error ? error.message : String(error) });
    }
  },

  createAndChoose: async (workspace) => {
    const picker = get().picker;
    if (!picker || get().pickerBusy) return;
    let id = picker.createdSessionId;
    if (!id) {
      set({ pickerBusy: true, pickerError: null });
      try {
        const session = await useSessionStore.getState().createSession({ workingDir: workspace.workingDir, project: workspace.key }, false);
        if (get().picker?.id !== picker.id) return;
        id = session.id;
        set({ picker: { ...picker, createdSessionId: id }, pickerBusy: false });
      } catch (error) {
        if (get().picker?.id === picker.id) set({ pickerBusy: false, pickerError: error instanceof Error ? error.message : String(error) });
        return;
      }
    }
    await get().chooseSession(id, true);
  },

  openSession: (id) => openDestination(id),
  notify: (id, ref, waitForStartup) => {
    const agent = useSessionStore.getState().sessions.find((session) => session.id === id)?.agent;
    openDestination(id, ref, agent === 'opencode' ? 'automatic' : undefined, waitForStartup);
  },
  paste: (id, ref) => openDestination(id, ref, 'explicit'),
  cancelOpen: () => { openGeneration++; set({ pendingOpen: null }); },

  confirmOpen: async () => {
    const open = get().pendingOpen;
    if (!open) return;
    const generation = openGeneration;
    set({ pendingOpen: null });
    try {
      const session = useSessionStore.getState().sessions.find((candidate) => candidate.id === open.sessionId);
      if (!session) throw new Error('Session no longer exists');
      if (session.archived) await useSessionStore.getState().unarchiveSession(session.id, false);
      else if (session.dead) await useSessionStore.getState().reviveSession(session.id, false);
      if (generation !== openGeneration) return;
      const copilot = session.agent === 'copilot';
      revealTerminal({ ...open, intent: copilot ? undefined : open.intent, waitForStartup: !copilot });
    } catch (error) {
      if (generation === openGeneration) set({ openError: error instanceof Error ? error.message : String(error) });
    }
  },

  terminalReady: async (id, newAttachment = false) => {
    const request = get().request;
    if (!request || request.id !== id || request.started || !isCurrentRequest(id)) return;
    set({ request: { ...request, started: true } });
    if (!request.ref || !request.intent) { set({ request: null }); return; }
    const ref = request.ref;
    const settleDeadline = newAttachment || request.intent === 'explicit'
      ? Math.min(request.expiresAt, Date.now() + HANDOFF_INPUT_SETTLE_MS) : 0;
    updateStage(request.sessionId, ref, { busy: true, error: null });
    const payload: PrPasteRequest = { sessionId: request.sessionId, panelId: request.panelId, ref, intent: request.intent };
    try {
      while (isCurrentRequest(id)) {
        if (Date.now() > request.expiresAt) { get().cancelAttempt('The prompt was not ready in time. Choose Paste PR reference when ready.'); return; }
        const preparation = await window.dad.ptyPreparePrPaste(payload);
        if (!isCurrentRequest(id)) return;
        if (Date.now() > request.expiresAt) { get().cancelAttempt('The paste request expired. Choose Paste PR reference to try again.'); return; }
        if (preparation.kind === 'blocked') {
          if (preparation.retryable && ((request.waitForStartup && request.intent === 'automatic') || Date.now() < settleDeadline)) {
            await new Promise<void>((resolve) => setTimeout(resolve, HANDOFF_RETRY_MS));
            continue;
          }
          get().cancelAttempt(preparation.reason);
          return;
        }
        const result = await window.dad.ptyPastePrReference(payload, preparation.token);
        if (result.kind === 'blocked' && Date.now() < settleDeadline && isCurrentRequest(id)) {
          await new Promise<void>((resolve) => setTimeout(resolve, HANDOFF_RETRY_MS));
          continue;
        }
        if (result.kind === 'pasted') get().dismiss(request.sessionId, ref);
        else updateStage(request.sessionId, ref, { busy: false, error: result.reason });
        if (get().request?.id === id) set({ request: null });
        return;
      }
    } catch (error) {
      const current = get().request;
      if (!current || current.id === id || current.sessionId !== request.sessionId ||
          !current.ref || formatRef(current.ref) !== formatRef(ref)) {
        updateStage(request.sessionId, ref, { busy: false, error: `Paste could not be confirmed. Check the draft before trying again. ${error instanceof Error ? error.message : String(error)}` });
      }
      if (get().request?.id === id) set({ request: null });
    } finally {
      const entry = get().staged[request.sessionId]?.find((candidate) => formatRef(candidate.ref) === formatRef(ref));
      if (entry?.busy && (!get().request || get().request?.id === id)) updateStage(request.sessionId, ref, { busy: false });
    }
  },

  cancelAttempt: (reason) => {
    const request = get().request;
    if (request?.ref) updateStage(request.sessionId, request.ref, { busy: false, ...(reason ? { error: reason } : {}) });
    set({ request: null });
  },

  dismiss: (sessionId, ref) => {
    set((state) => state.staged[sessionId] ? { staged: { ...state.staged, [sessionId]: state.staged[sessionId]
      .filter((entry) => formatRef(entry.ref) !== formatRef(ref)) } } : state);
  },

  cleanupSession: (sessionId) => {
    if (get().request?.sessionId === sessionId) get().cancelAttempt();
    if (get().pendingOpen?.sessionId === sessionId) get().cancelOpen();
    set((state) => {
      const staged = { ...state.staged };
      delete staged[sessionId];
      const picker = state.picker?.createdSessionId === sessionId ? { ...state.picker, createdSessionId: undefined } : state.picker;
      return { staged, picker };
    });
  },
}));

export function registerAgentHandoffListeners(): () => void {
  const check = () => {
    const store = useAgentHandoffStore.getState();
    if (store.request && !isCurrentRequest(store.request.id)) store.cancelAttempt();
  };
  const sessions = useSessionStore.subscribe((state, previous) => {
    const liveIds = new Set(state.sessions.map((session) => session.id));
    for (const session of previous.sessions) {
      if (!liveIds.has(session.id)) useAgentHandoffStore.getState().cleanupSession(session.id);
    }
    check();
  });
  const layout = useLayoutStore.subscribe(check);
  const userInput = () => { openGeneration++; useAgentHandoffStore.getState().cancelAttempt(); };
  const inputEvents = ['keydown', 'pointerdown', 'paste', 'beforeinput', 'compositionstart'] as const;
  for (const event of inputEvents) document.addEventListener(event, userInput, true);
  return () => {
    sessions(); layout();
    for (const event of inputEvents) document.removeEventListener(event, userInput, true);
  };
}
