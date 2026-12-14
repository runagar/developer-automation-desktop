import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSessionState, StatePoller } from './statePoller';
import { capturePane, getOpenCodeConnection, isAgentTmuxAlive, snapshotTmux, TmuxSnapshot } from './tmux';
import { getOpenCodeState } from './opencode';
import type { PollableSession } from './statePoller';

vi.mock('./tmux', () => ({
  ANSI_RE: /\x1b\[[0-9;]*m/g,
  tmuxSessionName: (id: string) => `smith-${id}`,
  capturePane: vi.fn(),
  getOpenCodeConnection: vi.fn(),
  isAgentTmuxAlive: vi.fn(),
  snapshotTmux: vi.fn(),
}));
vi.mock('./opencode', () => ({ getOpenCodeState: vi.fn() }));

const openCode: PollableSession = {
  id: 'open', agent: 'opencode', agentSessionId: 'ses_original', workingDir: '/work', state: 'running',
};
const copilot: PollableSession = { ...openCode, id: 'copilot', agent: 'copilot', agentSessionId: null };
const tmux: TmuxSnapshot = new Map([
  ['smith-open', { identity: '1:$1', panes: [] }],
  ['smith-copilot', { identity: '1:$2', panes: [] }],
]);
let poller: StatePoller | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(getOpenCodeConnection).mockResolvedValue({ port: 43210, password: 'secret', workingDir: '/work' });
  vi.mocked(getOpenCodeState).mockResolvedValue('awaiting');
  vi.mocked(capturePane).mockResolvedValue('/ commands');
  vi.mocked(isAgentTmuxAlive).mockResolvedValue(true);
  vi.mocked(snapshotTmux).mockResolvedValue(tmux);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  poller?.stop();
  poller = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('agent-specific polling', () => {
  it('uses the bound API conversation for OpenCode and pane detection for Copilot', async () => {
    // Given
    const connection = await getOpenCodeConnection('smith-open', '/work');
    // When
    const states = await Promise.all([readSessionState(openCode), readSessionState(copilot)]);
    // Then
    expect(states).toEqual(['awaiting', 'idle']);
    expect(getOpenCodeState).toHaveBeenCalledWith(connection, 'ses_original');
    expect(capturePane).toHaveBeenCalledExactlyOnceWith('smith-copilot');
  });

  it('does not infer idle when the OpenCode binding has not been persisted', async () => {
    // Given
    const unbound = { ...openCode, agentSessionId: null };
    // When
    const result = readSessionState(unbound);
    // Then
    await expect(result).rejects.toThrow('conversation has not been recorded');
    expect(getOpenCodeState).not.toHaveBeenCalled();
  });

  it('preserves failed API state while other sessions and archive reaping continue', async () => {
    // Given
    vi.mocked(getOpenCodeState).mockRejectedValue(new Error('API unavailable'));
    const onStateChange = vi.fn();
    const onDied = vi.fn();
    const onReap = vi.fn().mockResolvedValue(undefined);
    poller = new StatePoller({ pollMs: 3000, getSessionIds: () => [openCode, copilot], onStateChange, onDied, onReap });
    poller.start();
    // When
    await vi.advanceTimersByTimeAsync(3000);
    // Then
    expect(onStateChange).toHaveBeenCalledExactlyOnceWith('copilot', 'idle', 'running');
    expect(onDied).not.toHaveBeenCalled();
    expect(onReap).toHaveBeenCalledWith(tmux);
  });

  it('answers every session from one tmux snapshot per poll', async () => {
    // Given
    poller = new StatePoller({
      pollMs: 3000, getSessionIds: () => [openCode, copilot], onStateChange: vi.fn(), onDied: vi.fn(),
      onReap: vi.fn().mockResolvedValue(undefined),
    });
    poller.start();
    // When
    await vi.advanceTimersByTimeAsync(3000);
    // Then
    expect(snapshotTmux).toHaveBeenCalledOnce();
    expect(isAgentTmuxAlive).toHaveBeenCalledWith('smith-open', 'opencode', tmux);
    expect(isAgentTmuxAlive).toHaveBeenCalledWith('smith-copilot', 'copilot', tmux);
    expect(getOpenCodeConnection).toHaveBeenCalledExactlyOnceWith('smith-open', '/work', tmux);
  });

  it('treats a missing OpenCode server or terminal as death even if tmux itself is still alive', async () => {
    // Given
    vi.mocked(isAgentTmuxAlive).mockResolvedValue(false);
    const onDied = vi.fn();
    poller = new StatePoller({
      pollMs: 3000, getSessionIds: () => [openCode], onStateChange: vi.fn(), onDied,
      onReap: vi.fn().mockResolvedValue(undefined),
    });
    poller.start();
    // When
    await vi.advanceTimersByTimeAsync(3000);
    // Then
    expect(onDied).toHaveBeenCalledExactlyOnceWith('open');
    expect(getOpenCodeState).not.toHaveBeenCalled();
  });

  it('runs the tick hook on a tick with no pollable sessions', async () => {
    // Given
    const onTick = vi.fn().mockResolvedValue(undefined);
    poller = new StatePoller({
      pollMs: 3000, getSessionIds: () => [], onStateChange: vi.fn(), onDied: vi.fn(),
      onReap: vi.fn().mockResolvedValue(undefined), onTick,
    });
    poller.start();
    // When
    await vi.advanceTimersByTimeAsync(3000);
    // Then
    expect(onTick).toHaveBeenCalledOnce();
  });

  it('runs the tick hook even when reaping fails', async () => {
    // Given
    const onTick = vi.fn().mockResolvedValue(undefined);
    poller = new StatePoller({
      pollMs: 3000, getSessionIds: () => [openCode], onStateChange: vi.fn(), onDied: vi.fn(),
      onReap: vi.fn().mockRejectedValue(new Error('reap failed')), onTick,
    });
    poller.start();
    // When
    await vi.advanceTimersByTimeAsync(3000);
    // Then
    expect(onTick).toHaveBeenCalledOnce();
  });

  it('keeps polling when the tick hook fails', async () => {
    // Given
    const onReap = vi.fn().mockResolvedValue(undefined);
    poller = new StatePoller({
      pollMs: 3000, getSessionIds: () => [openCode], onStateChange: vi.fn(), onDied: vi.fn(),
      onReap, onTick: vi.fn().mockRejectedValue(new Error('tick failed')),
    });
    poller.start();
    // When
    await vi.advanceTimersByTimeAsync(6000);
    // Then
    expect(onReap).toHaveBeenCalledTimes(2);
  });
});
