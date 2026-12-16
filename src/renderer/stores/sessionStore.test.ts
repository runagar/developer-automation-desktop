import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { pickNextActiveSessionId, useSessionStore } from './sessionStore';
import { Session } from '../../main/types';

/** Minimal session stub — only id/archived matter for successor selection. */
function session(id: string, archived = false): Session {
  return { id, name: id, workingDir: '/tmp', state: 'idle', archived } as Session;
}

describe('pickNextActiveSessionId', () => {
  it('returns null when the archived session was the only one', () => {
    expect(pickNextActiveSessionId([session('a')], 'a')).toBeNull();
  });

  it('hands over to the session below', () => {
    const list = [session('a'), session('b'), session('c')];
    expect(pickNextActiveSessionId(list, 'b')).toBe('c');
  });

  it('hands over to the session below when archiving the first one', () => {
    const list = [session('a'), session('b'), session('c')];
    expect(pickNextActiveSessionId(list, 'a')).toBe('b');
  });

  it('falls back to the session above when archiving the last one', () => {
    const list = [session('a'), session('b'), session('c')];
    expect(pickNextActiveSessionId(list, 'c')).toBe('b');
  });

  it('skips already-archived sessions when picking the successor', () => {
    const list = [session('a'), session('b'), session('c', true), session('d')];
    expect(pickNextActiveSessionId(list, 'b')).toBe('d');
  });

  it('never returns the archived session itself', () => {
    const list = [session('a', true), session('b')];
    expect(pickNextActiveSessionId(list, 'b')).toBeNull();
  });
});

describe('startup phases', () => {
  beforeEach(() => {
    useSessionStore.setState({ sessions: [], activeSessionId: null, startupPhases: new Map() });
  });

  it('keeps the latest phase and forgets it once startup ends', () => {
    // Given
    const { setStartupPhase } = useSessionStore.getState();
    setStartupPhase('a', 'server');
    setStartupPhase('a', 'tui');
    const during = useSessionStore.getState().startupPhases.get('a');
    // When
    setStartupPhase('a', null);
    // Then
    expect(during).toBe('tui');
    expect(useSessionStore.getState().startupPhases.has('a')).toBe(false);
  });

  it('drops the phase of a destroyed session', () => {
    // Given
    useSessionStore.setState({ sessions: [session('a')] });
    useSessionStore.getState().setStartupPhase('a', 'server');
    // When
    useSessionStore.getState().removeSession('a');
    // Then
    expect(useSessionStore.getState().startupPhases.has('a')).toBe(false);
  });
});

describe('shared session lifecycle actions', () => {
  beforeEach(() => {
    useSessionStore.setState({ sessions: [session('existing')], activeSessionId: 'existing', attachGen: new Map(), newSessionAgent: 'opencode' });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('creates a linked-only session without selecting it, using the shared harness choice', async () => {
    // Given
    const created = session('new');
    const createSession = vi.fn().mockResolvedValue(created);
    vi.stubGlobal('window', { dad: { createSession } });
    useSessionStore.getState().setNewSessionAgent('copilot');
    // When
    const result = await useSessionStore.getState().createSession({ workingDir: '/work' }, false);
    // Then
    expect(result.id).toBe('new');
    expect(createSession).toHaveBeenCalledWith({ workingDir: '/work', agent: 'copilot' });
    expect(useSessionStore.getState().activeSessionId).toBe('existing');
    expect(useSessionStore.getState().sessions.map((candidate) => candidate.id)).toEqual(['existing', 'new']);
  });

  it('waits for unarchive before changing flags and the attach generation', async () => {
    // Given
    let resolve!: () => void;
    const unarchiveSession = vi.fn().mockReturnValue(new Promise<void>((done) => { resolve = done; }));
    vi.stubGlobal('window', { dad: { unarchiveSession } });
    useSessionStore.getState().updateSession('existing', { archived: true });
    // When
    const pending = useSessionStore.getState().unarchiveSession('existing');
    const during = useSessionStore.getState().sessions[0].archived;
    resolve();
    await pending;
    // Then
    expect(during).toBe(true);
    expect(useSessionStore.getState().sessions[0].archived).toBe(false);
    expect(useSessionStore.getState().attachGen.get('existing')).toBe(1);
  });

  it('reconciles persisted rows after a failed create without selecting a broken session', async () => {
    // Given
    vi.stubGlobal('window', { dad: {
      createSession: vi.fn().mockRejectedValue(new Error('startup failed')),
      getSessions: vi.fn().mockResolvedValue([session('existing'), { ...session('failed'), dead: true }]),
    } });
    // When
    const pending = useSessionStore.getState().createSession({ workingDir: '/work' });
    // Then
    await expect(pending).rejects.toThrow('startup failed');
    expect(useSessionStore.getState().activeSessionId).toBe('existing');
    expect(useSessionStore.getState().sessions).toHaveLength(2);
  });
});
