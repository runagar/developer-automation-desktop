import { execFile } from 'child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getOpenCodeConnection, isAgentTmuxAlive, snapshotTmux } from './tmux';

vi.mock('child_process', () => ({ execFile: vi.fn() }));

const RUNTIME_ENVIRONMENT = [
  'DAD_OPENCODE_PORT=43210',
  'DAD_OPENCODE_RUNTIME=2',
  'OPENCODE_PASSWORD=secret',
].join('\n');

let panes: string[];

function tmuxCalls(command: string): unknown[][] {
  return vi.mocked(execFile).mock.calls.filter(([, args]) => (args as string[])[0] === command);
}

async function forgetCachedRuntimes(): Promise<void> {
  panes = [];
  await snapshotTmux();
}

beforeEach(async () => {
  vi.mocked(execFile).mockReset();
  vi.mocked(execFile).mockImplementation(((
    _cmd: unknown, args: string[], _opts: unknown, cb: (e: unknown, o: string) => void,
  ) => {
    cb(null, args[0] === 'show-environment' ? RUNTIME_ENVIRONMENT : `${panes.join('\n')}\n`);
  }) as never);
  await forgetCachedRuntimes();
  vi.mocked(execFile).mockClear();
  panes = [
    'smith-open\t100:$1\tdad-opencode-server\t11\t0\topencode',
    'smith-open\t100:$1\tdad-opencode-agent\t12\t0\topencode',
    'smith-broken\t100:$2\tdad-opencode-server\t21\t0\topencode',
    'smith-broken\t100:$2\tdad-opencode-agent\t22\t1\tzsh',
    'smith-copilot\t100:$3\tzsh\t31\t0\tcopilot',
    'personal\t100:$4\tzsh\t41\t0\tzsh',
  ];
});

describe('snapshotTmux', () => {
  it('reads every DAD session and its panes in a single tmux call', async () => {
    // When
    const tmux = await snapshotTmux();
    // Then
    expect(execFile).toHaveBeenCalledOnce();
    expect([...tmux.keys()]).toEqual(['smith-open', 'smith-broken', 'smith-copilot']);
    expect(tmux.get('smith-broken')).toEqual({
      identity: '100:$2',
      panes: [
        { window: 'dad-opencode-server', pid: 21, dead: false, command: 'opencode' },
        { window: 'dad-opencode-agent', pid: 22, dead: true, command: 'zsh' },
      ],
    });
  });

  it('answers liveness from the snapshot without asking tmux again', async () => {
    // Given
    const tmux = await snapshotTmux();
    vi.mocked(execFile).mockClear();
    // When
    const alive = await Promise.all([
      isAgentTmuxAlive('smith-open', 'opencode', tmux),
      isAgentTmuxAlive('smith-broken', 'opencode', tmux),
      isAgentTmuxAlive('smith-copilot', 'copilot', tmux),
      isAgentTmuxAlive('smith-gone', 'copilot', tmux),
    ]);
    // Then
    expect(alive).toEqual([true, false, true, false]);
    expect(execFile).not.toHaveBeenCalled();
  });

  it('reads a runtime environment once while its tmux session lives', async () => {
    // Given
    const first = await snapshotTmux();
    await getOpenCodeConnection('smith-open', '/work', first);
    // When
    const connection = await getOpenCodeConnection('smith-open', '/work', await snapshotTmux());
    // Then
    expect(connection).toEqual({ port: 43210, password: 'secret', workingDir: '/work' });
    expect(tmuxCalls('show-environment')).toHaveLength(1);
  });

  it('reads the environment again once the session is recreated under the same name', async () => {
    // Given
    await getOpenCodeConnection('smith-open', '/work', await snapshotTmux());
    panes = panes.map((line) => line.replace('smith-open\t100:$1', 'smith-open\t100:$9'));
    // When
    await getOpenCodeConnection('smith-open', '/work', await snapshotTmux());
    // Then
    expect(tmuxCalls('show-environment')).toHaveLength(2);
  });
});
