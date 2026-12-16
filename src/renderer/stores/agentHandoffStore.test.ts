import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerAgentHandoffListeners, useAgentHandoffStore } from './agentHandoffStore';
import { useSessionStore } from './sessionStore';
import { useSessionPrStore } from './sessionPrStore';
import { useLayoutStore } from './layoutStore';
import { defaultState } from '../dashboard/layout';
import type { PrPastePreparation, Session, SessionPrLinkInput } from '../../main/types';

const pr: SessionPrLinkInput = {
  id: 'PR_361', owner: 'Nykredit', repo: 'rs-consent', number: 361, title: 'Consent validation',
  state: 'OPEN', isDraft: true, createdAt: '2026-12-01T10:00:00Z',
};
const workspace = { key: 'CONSENT', repo: 'rs-consent', workingDir: '/work/consent' };

function session(id: string, agent: Session['agent'] = 'opencode'): Session {
  return {
    id, agent, agentSessionId: agent === 'opencode' ? `ses_${id}` : null, name: id, project: 'CONSENT',
    workingDir: '/work/consent', state: 'idle', dead: false, archived: false,
    createdAt: '2026-12-01T00:00:00Z', lastActive: '', jiraKey: null, jiraData: null,
  };
}

let cleanup: () => void;
let dad: {
  ptyPreparePrPaste: ReturnType<typeof vi.fn>;
  ptyPastePrReference: ReturnType<typeof vi.fn>;
  sessionPrsLink: ReturnType<typeof vi.fn>;
  createSession: ReturnType<typeof vi.fn>;
  unarchiveSession: ReturnType<typeof vi.fn>;
  reviveSession: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.useFakeTimers();
  dad = {
    ptyPreparePrPaste: vi.fn().mockResolvedValue({ kind: 'ready', token: 'token' }),
    ptyPastePrReference: vi.fn().mockResolvedValue({ kind: 'pasted' }),
    sessionPrsLink: vi.fn().mockResolvedValue(undefined),
    createSession: vi.fn().mockResolvedValue(session('new')),
    unarchiveSession: vi.fn().mockResolvedValue(undefined), reviveSession: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal('window', { dad, addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout });
  vi.stubGlobal('document', new EventTarget());
  useSessionStore.setState({ sessions: [session('open'), session('copilot', 'copilot')], activeSessionId: 'open', attachGen: new Map(), startupPhases: new Map(), newSessionAgent: 'opencode' });
  const layout = useLayoutStore.getState();
  useLayoutStore.setState({ activeTab: 'agent-smith', tabs: { ...layout.tabs, 'agent-smith': defaultState('agent-smith') } });
  useAgentHandoffStore.setState({ picker: null, pickerBusy: false, pickerError: null, request: null, pendingOpen: null, openError: null, staged: {} });
  useSessionPrStore.setState({ bySession: {}, byPr: {} });
  cleanup = registerAgentHandoffListeners();
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function terminalReady(newAttachment = false): Promise<void> {
  const request = useAgentHandoffStore.getState().request;
  expect(request).not.toBeNull();
  if (request) await useAgentHandoffStore.getState().terminalReady(request.id, newAttachment);
}

describe('agent PR handoff', () => {
  it('links the clicked PR, reveals OpenCode and inserts once after terminal readiness', async () => {
    // Given
    useLayoutStore.getState().setActiveTab('tab-pull-request');
    useAgentHandoffStore.getState().openPicker(pr, 'notify');
    // When
    await useAgentHandoffStore.getState().chooseSession('open');
    const requestId = useAgentHandoffStore.getState().request!.id;
    await terminalReady();
    await useAgentHandoffStore.getState().terminalReady(requestId);
    // Then
    expect(dad.sessionPrsLink).toHaveBeenCalledWith('open', pr);
    expect(useLayoutStore.getState().activeTab).toBe('agent-smith');
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'open', ref: { owner: pr.owner, repo: pr.repo, number: pr.number }, intent: 'automatic',
    }));
    expect(dad.ptyPastePrReference).toHaveBeenCalledOnce();
    expect(useAgentHandoffStore.getState().staged.open).toEqual([]);
  });

  it('always stages Copilot notify and never pastes on readiness, idle changes or timers', async () => {
    // Given
    useAgentHandoffStore.getState().openPicker(pr, 'notify');
    // When
    await useAgentHandoffStore.getState().chooseSession('copilot');
    await terminalReady();
    useSessionStore.getState().updateSession('copilot', { state: 'running' });
    useSessionStore.getState().updateSession('copilot', { state: 'idle' });
    useSessionStore.getState().setStartupPhase('copilot', null);
    await vi.advanceTimersByTimeAsync(60000);
    // Then
    expect(useAgentHandoffStore.getState().staged.copilot).toHaveLength(1);
    expect(useSessionStore.getState().activeSessionId).toBe('copilot');
    expect(dad.ptyPreparePrPaste).not.toHaveBeenCalled();
    expect(dad.ptyPastePrReference).not.toHaveBeenCalled();
  });

  it('treats a Copilot chip paste action as explicit without requiring a second paste gesture', async () => {
    // Given
    useAgentHandoffStore.getState().paste('copilot', pr);
    // When
    await terminalReady();
    // Then
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'copilot', intent: 'explicit' }));
    expect(dad.ptyPastePrReference).toHaveBeenCalledOnce();
  });

  it('does not repaste a busy OpenCode reference when the agent later becomes idle', async () => {
    // Given
    dad.ptyPreparePrPaste.mockResolvedValue({ kind: 'blocked', reason: 'busy', retryable: false });
    useAgentHandoffStore.getState().notify('open', pr);
    // When
    await terminalReady();
    useSessionStore.getState().updateSession('open', { state: 'idle' });
    await vi.advanceTimersByTimeAsync(60000);
    // Then
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledOnce();
    expect(dad.ptyPastePrReference).not.toHaveBeenCalled();
    expect(useAgentHandoffStore.getState().staged.open[0].error).toBe('busy');
  });

  it('lets the explicit paste action reach the guarded input path while the agent is running', async () => {
    // Given
    useSessionStore.getState().updateSession('open', { state: 'running' });
    // When
    useAgentHandoffStore.getState().paste('open', pr);
    await terminalReady();
    // Then
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledWith(expect.objectContaining({ intent: 'explicit' }));
    expect(dad.ptyPastePrReference).toHaveBeenCalledOnce();
  });

  it('can finish one manual running-agent paste after a definitely blocked redraw without a new gesture', async () => {
    // Given
    useSessionStore.getState().updateSession('open', { state: 'running' });
    dad.ptyPastePrReference.mockResolvedValueOnce({ kind: 'blocked', reason: 'output redrew the terminal' });
    useAgentHandoffStore.getState().paste('open', pr);
    // When
    const pending = terminalReady();
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    // Then
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledTimes(2);
    expect(dad.ptyPastePrReference).toHaveBeenCalledTimes(2);
    expect(useAgentHandoffStore.getState().staged.open).toEqual([]);
  });

  it('does not keep a manual override armed while the agent awaits input', async () => {
    // Given
    dad.ptyPreparePrPaste.mockResolvedValue({ kind: 'blocked', reason: 'awaiting user input', retryable: false });
    useAgentHandoffStore.getState().paste('open', pr);
    // When
    await terminalReady();
    await vi.advanceTimersByTimeAsync(10000);
    // Then
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledOnce();
    expect(dad.ptyPastePrReference).not.toHaveBeenCalled();
    expect(useAgentHandoffStore.getState().staged.open[0].error).toContain('awaiting');
  });

  it('never retries an uncertain manual override outcome', async () => {
    // Given
    dad.ptyPastePrReference.mockResolvedValue({ kind: 'uncertain', reason: 'check the draft' });
    useAgentHandoffStore.getState().paste('open', pr);
    // When
    await terminalReady();
    await vi.advanceTimersByTimeAsync(10000);
    // Then
    expect(dad.ptyPastePrReference).toHaveBeenCalledOnce();
    expect(useAgentHandoffStore.getState().staged.open[0].error).toBe('check the draft');
  });

  it.each(['navigation', 'typing', 'paste', 'generation'])('drops an async preparation after %s', async (change) => {
    // Given
    let resolve!: (value: PrPastePreparation) => void;
    dad.ptyPreparePrPaste.mockReturnValue(new Promise((done) => { resolve = done; }));
    useAgentHandoffStore.getState().notify('open', pr);
    const pending = terminalReady();
    // When
    if (change === 'navigation') useLayoutStore.getState().setActiveTab('rest-room');
    if (change === 'typing') document.dispatchEvent(new Event('keydown'));
    if (change === 'paste') document.dispatchEvent(new Event('paste'));
    if (change === 'generation') useSessionStore.getState().bumpAttachGen('open');
    resolve({ kind: 'ready', token: 'old-token' });
    await pending;
    // Then
    expect(dad.ptyPastePrReference).not.toHaveBeenCalled();
    expect(useAgentHandoffStore.getState().staged.open[0].busy).toBe(false);
  });

  it('retries readiness only for the active new OpenCode startup', async () => {
    // Given
    dad.ptyPreparePrPaste.mockResolvedValueOnce({ kind: 'blocked', reason: 'starting', retryable: true });
    useAgentHandoffStore.getState().notify('open', pr, true);
    // When
    const pending = terminalReady();
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    // Then
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledTimes(2);
    expect(dad.ptyPastePrReference).toHaveBeenCalledOnce();
  });

  it('settles an already-linked inactive session after replacing the default terminal attachment', async () => {
    // Given
    useSessionStore.getState().addSession(session('target'));
    useLayoutStore.getState().switchDefaultPanels('open');
    useLayoutStore.getState().setActiveTab('tab-pull-request');
    useSessionPrStore.getState().apply([{ sessionId: 'target', prId: pr.id, ...pr,
      url: '', prCreatedAt: pr.createdAt, status: 'linked', branch: null }]);
    dad.ptyPreparePrPaste.mockResolvedValueOnce({ kind: 'blocked', reason: 'initial repaint', retryable: true });
    useAgentHandoffStore.getState().openPicker(pr, 'notify');
    // When
    await useAgentHandoffStore.getState().chooseSession('target');
    const pending = terminalReady(true);
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    // Then
    expect(dad.sessionPrsLink).not.toHaveBeenCalled();
    expect(useSessionStore.getState().activeSessionId).toBe('target');
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledTimes(2);
    expect(dad.ptyPastePrReference).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'target' }), 'token');
  });

  it('reprepares a fresh attachment after a definitely blocked commit, but never retries an uncertain write', async () => {
    // Given
    dad.ptyPastePrReference.mockResolvedValueOnce({ kind: 'blocked', reason: 'initial terminal negotiation' });
    useAgentHandoffStore.getState().notify('open', pr);
    // When
    const pending = terminalReady(true);
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    // Then
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledTimes(2);
    expect(dad.ptyPastePrReference).toHaveBeenCalledTimes(2);
    expect(useAgentHandoffStore.getState().staged.open).toEqual([]);
  });

  it('does not let attachment settling wait for a busy agent to become idle', async () => {
    // Given
    dad.ptyPreparePrPaste.mockResolvedValueOnce({ kind: 'blocked', reason: 'busy', retryable: false });
    useAgentHandoffStore.getState().notify('open', pr);
    // When
    await terminalReady(true);
    useSessionStore.getState().updateSession('open', { state: 'idle' });
    await vi.advanceTimersByTimeAsync(10000);
    // Then
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledOnce();
    expect(dad.ptyPastePrReference).not.toHaveBeenCalled();
  });

  it('ends attachment settling as soon as a recheck finds a busy agent', async () => {
    // Given
    dad.ptyPreparePrPaste.mockResolvedValueOnce({ kind: 'blocked', reason: 'initial repaint', retryable: true })
      .mockResolvedValueOnce({ kind: 'blocked', reason: 'busy', retryable: false });
    useAgentHandoffStore.getState().notify('open', pr);
    // When
    const pending = terminalReady(true);
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    useSessionStore.getState().updateSession('open', { state: 'idle' });
    await vi.advanceTimersByTimeAsync(10000);
    // Then
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledTimes(2);
    expect(dad.ptyPastePrReference).not.toHaveBeenCalled();
  });

  it('cancels a fresh-attachment settling check immediately when the user types', async () => {
    // Given
    dad.ptyPreparePrPaste.mockResolvedValueOnce({ kind: 'blocked', reason: 'initial repaint', retryable: true });
    useAgentHandoffStore.getState().notify('open', pr);
    const pending = terminalReady(true);
    await vi.advanceTimersByTimeAsync(1);
    // When
    document.dispatchEvent(new Event('beforeinput'));
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    // Then
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledOnce();
    expect(dad.ptyPastePrReference).not.toHaveBeenCalled();
    expect(useAgentHandoffStore.getState().request).toBeNull();
  });

  it('can finish the fresh attachment for a directly requested Copilot paste without making Notify automatic', async () => {
    // Given
    dad.ptyPreparePrPaste.mockResolvedValueOnce({ kind: 'blocked', reason: 'initial repaint', retryable: true });
    useAgentHandoffStore.getState().paste('copilot', pr);
    // When
    const pending = terminalReady(true);
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    // Then
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledTimes(2);
    expect(dad.ptyPastePrReference).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'copilot', intent: 'explicit' }), 'token');
  });

  it('bounds fresh attachment settling instead of leaving an automatic paste armed', async () => {
    // Given
    dad.ptyPreparePrPaste.mockResolvedValue({ kind: 'blocked', reason: 'not painted', retryable: true });
    useAgentHandoffStore.getState().notify('open', pr);
    // When
    const pending = terminalReady(true);
    await vi.advanceTimersByTimeAsync(2001);
    await pending;
    const attempts = dad.ptyPreparePrPaste.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    // Then
    expect(useAgentHandoffStore.getState().request).toBeNull();
    expect(dad.ptyPreparePrPaste).toHaveBeenCalledTimes(attempts);
    expect(dad.ptyPastePrReference).not.toHaveBeenCalled();
  });

  it('still never arms automatic Copilot paste for a fresh terminal attachment', async () => {
    // Given
    useAgentHandoffStore.getState().notify('copilot', pr);
    // When
    await terminalReady(true);
    await vi.advanceTimersByTimeAsync(10000);
    // Then
    expect(dad.ptyPreparePrPaste).not.toHaveBeenCalled();
    expect(dad.ptyPastePrReference).not.toHaveBeenCalled();
    expect(useAgentHandoffStore.getState().staged.copilot).toHaveLength(1);
  });

  it('does not create another session after creation succeeds but linking fails', async () => {
    // Given
    useLayoutStore.getState().setActiveTab('tab-pull-request');
    dad.sessionPrsLink.mockRejectedValueOnce(new Error('link failed'));
    useAgentHandoffStore.getState().openPicker(pr, 'link');
    // When
    await useAgentHandoffStore.getState().createAndChoose(workspace);
    const createdId = useAgentHandoffStore.getState().picker?.createdSessionId;
    await useAgentHandoffStore.getState().createAndChoose(workspace);
    // Then
    expect(createdId).toBe('new');
    expect(dad.createSession).toHaveBeenCalledOnce();
    expect(dad.sessionPrsLink).toHaveBeenCalledTimes(2);
    expect(useLayoutStore.getState().activeTab).toBe('tab-pull-request');
    expect(useSessionStore.getState().activeSessionId).toBe('open');
  });

  it('requires explicit restore and leaves a Copilot reference staged after restoration', async () => {
    // Given
    useSessionStore.getState().updateSession('copilot', { archived: true });
    useAgentHandoffStore.getState().paste('copilot', pr);
    expect(dad.unarchiveSession).not.toHaveBeenCalled();
    // When
    await useAgentHandoffStore.getState().confirmOpen();
    await terminalReady();
    // Then
    expect(dad.unarchiveSession).toHaveBeenCalledWith('copilot');
    expect(useAgentHandoffStore.getState().staged.copilot).toHaveLength(1);
    expect(dad.ptyPreparePrPaste).not.toHaveBeenCalled();
  });

  it('keeps backlinks navigation-only and de-duplicates staged references until destruction', async () => {
    // Given
    useAgentHandoffStore.getState().notify('copilot', pr);
    useAgentHandoffStore.getState().notify('copilot', pr);
    expect(useAgentHandoffStore.getState().staged.copilot).toHaveLength(1);
    // When
    useAgentHandoffStore.getState().openSession('open');
    await terminalReady();
    useSessionStore.getState().removeSession('copilot');
    // Then
    expect(dad.ptyPreparePrPaste).not.toHaveBeenCalled();
    expect(useAgentHandoffStore.getState().staged.copilot).toBeUndefined();
  });

  it('does not navigate after a picker is cancelled during linking', async () => {
    // Given
    let resolve!: () => void;
    dad.sessionPrsLink.mockReturnValue(new Promise<void>((done) => { resolve = done; }));
    useLayoutStore.getState().setActiveTab('tab-pull-request');
    useAgentHandoffStore.getState().openPicker(pr, 'notify');
    const pending = useAgentHandoffStore.getState().chooseSession('open');
    // When
    useAgentHandoffStore.getState().closePicker();
    resolve();
    await pending;
    // Then
    expect(useLayoutStore.getState().activeTab).toBe('tab-pull-request');
    expect(useAgentHandoffStore.getState().request).toBeNull();
    expect(dad.ptyPreparePrPaste).not.toHaveBeenCalled();
  });

  it('does not steal selection or navigate after user input during a restore', async () => {
    // Given
    let resolve!: () => void;
    dad.unarchiveSession.mockReturnValue(new Promise<void>((done) => { resolve = done; }));
    useSessionStore.getState().updateSession('copilot', { archived: true });
    useAgentHandoffStore.getState().notify('copilot', pr);
    const pending = useAgentHandoffStore.getState().confirmOpen();
    // When
    document.dispatchEvent(new Event('pointerdown'));
    resolve();
    await pending;
    // Then
    expect(useSessionStore.getState().activeSessionId).toBe('open');
    expect(useAgentHandoffStore.getState().request).toBeNull();
    expect(useAgentHandoffStore.getState().staged.copilot).toHaveLength(1);
  });

  it('does not commit an expired async readiness response', async () => {
    // Given
    let resolve!: (value: PrPastePreparation) => void;
    dad.ptyPreparePrPaste.mockReturnValue(new Promise((done) => { resolve = done; }));
    useAgentHandoffStore.getState().notify('open', pr);
    const pending = terminalReady();
    // When
    await vi.advanceTimersByTimeAsync(10001);
    resolve({ kind: 'ready', token: 'late-token' });
    await pending;
    // Then
    expect(dad.ptyPastePrReference).not.toHaveBeenCalled();
    expect(useAgentHandoffStore.getState().staged.open[0].error).toContain('expired');
  });

  it('leaves uncertain outcomes staged without automatically retrying', async () => {
    // Given
    dad.ptyPastePrReference.mockResolvedValue({ kind: 'uncertain', reason: 'Check the draft' });
    useAgentHandoffStore.getState().notify('open', pr, true);
    // When
    await terminalReady(true);
    await vi.advanceTimersByTimeAsync(60000);
    // Then
    expect(dad.ptyPastePrReference).toHaveBeenCalledOnce();
    expect(useAgentHandoffStore.getState().staged.open[0]).toMatchObject({ busy: false, error: 'Check the draft' });
  });

  it('does not recreate destroyed-session state when a pending check later fails', async () => {
    // Given
    let reject!: (error: Error) => void;
    dad.ptyPreparePrPaste.mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }));
    useAgentHandoffStore.getState().notify('open', pr);
    const pending = terminalReady();
    // When
    useSessionStore.getState().removeSession('open');
    reject(new Error('session destroyed'));
    await pending;
    // Then
    expect(useAgentHandoffStore.getState().staged.open).toBeUndefined();
    expect(dad.ptyPastePrReference).not.toHaveBeenCalled();
  });
});
