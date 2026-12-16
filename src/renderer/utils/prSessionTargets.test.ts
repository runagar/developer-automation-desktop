import { describe, expect, it } from 'vitest';
import { groupSessionTargets, matchingWorkspaces } from './prSessionTargets';
import type { Session, WorkspaceGroup } from '../../main/types';

const ref = { owner: 'Nykredit', repo: 'rs-consent', number: 361 };
const groups: WorkspaceGroup[] = [{ group: 'Beta', workspaces: [
  { key: 'CONSENT', repo: 'rs-consent', workingDir: '/work/consent' },
] }];

describe('PR session target choices', () => {
  it('matches by owner and repository, not workspace key or topmost fallback', () => {
    // Given
    const duplicates = [{ ...groups[0], workspaces: [...groups[0].workspaces, { key: 'OTHER', repo: 'RS-CONSENT', workingDir: '/another' }] }];
    // When
    const matching = matchingWorkspaces(ref, duplicates);
    const foreign = matchingWorkspaces({ ...ref, owner: 'someone-else' }, duplicates);
    // Then
    expect(matching.map((workspace) => workspace.key)).toEqual(['CONSENT', 'OTHER']);
    expect(foreign).toEqual([]);
  });

  it('groups once per session, preserves user order and searches all terms across metadata', () => {
    // Given
    const sessions = [
      { id: 'outside', name: 'Review', project: null, agent: 'copilot', workingDir: '/elsewhere' },
      { id: 'same', name: 'Implement', project: 'CONSENT', agent: 'opencode', workingDir: '/work/consent' },
      { id: 'linked', name: 'Review', project: 'CONSENT', agent: 'opencode', workingDir: '/work/consent', archived: true },
    ] as Session[];
    // When
    const all = groupSessionTargets(sessions, groups, ref, ['linked'], '');
    const filtered = groupSessionTargets(sessions, groups, ref, ['linked'], 'review OPENCODE');
    const copilot = groupSessionTargets(sessions, groups, ref, ['linked'], 'review cli');
    // Then
    expect(all.map((group) => group.sessions.map((session) => session.id))).toEqual([['linked'], ['same'], ['outside']]);
    expect(filtered.flatMap((group) => group.sessions.map((session) => session.id))).toEqual(['linked']);
    expect(copilot.flatMap((group) => group.sessions.map((session) => session.id))).toEqual(['outside']);
  });
});
