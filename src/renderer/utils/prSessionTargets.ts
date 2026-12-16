import type { PrRef, Session, WorkspaceEntry, WorkspaceGroup } from '../../main/types';
import { TRACK_PR_OWNER } from '../../main/githubPrLists';

export function matchingWorkspaces(ref: PrRef, groups: WorkspaceGroup[]): WorkspaceEntry[] {
  if (ref.owner.toLowerCase() !== TRACK_PR_OWNER.toLowerCase()) return [];
  return groups.flatMap((group) => group.workspaces)
    .filter((workspace) => workspace.repo.toLowerCase() === ref.repo.toLowerCase());
}

export function groupSessionTargets(
  sessions: Session[], groups: WorkspaceGroup[], ref: PrRef, linkedIds: readonly string[], query: string,
): Array<{ label: string; sessions: Session[] }> {
  const linked = new Set(linkedIds);
  const matches = new Set(matchingWorkspaces(ref, groups).map((workspace) => workspace.key));
  const workspaces = new Map(groups.flatMap((group) => group.workspaces).map((workspace) => [workspace.key, workspace]));
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const result = ['LINKED SESSIONS', 'OTHER SESSIONS IN THIS WORKSPACE', 'OTHER SESSIONS']
    .map((label) => ({ label, sessions: [] as Session[] }));
  for (const session of sessions) {
    const workspace = session.project ? workspaces.get(session.project) : undefined;
    const harness = session.agent === 'copilot' ? 'Copilot CLI' : 'OpenCode';
    const searchable = `${session.name} ${harness} ${session.project ?? ''} ${workspace?.repo ?? ''} ${session.workingDir}`.toLowerCase();
    if (!terms.every((term) => searchable.includes(term))) continue;
    const group = linked.has(session.id) ? 0 : session.project && matches.has(session.project) ? 1 : 2;
    result[group].sessions.push(session);
  }
  return result.filter((group) => group.sessions.length > 0);
}
