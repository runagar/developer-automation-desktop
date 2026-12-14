import { PrCandidate, PrRef, PrState, SessionState } from './types';
import { REPO_NAME, TRACK_PR_OWNER, toPrState } from './githubPrLists';
import { SESSION_PR_FIELDS } from './githubQueries';

export const IGNORED_BRANCHES: ReadonlySet<string> = new Set(['main', 'develop']);
export const MAX_RECORDED_BRANCHES = 10;
export const LOOKUP_PAUSE_MS = 5 * 60_000;
export const QUERY_CHUNK = 50;
const PRS_PER_BRANCH = 5;

export type StoredSessionPrStatus = 'suggested' | 'linked' | 'dismissed';

export interface PrSnapshot {
  prId: string;
  owner: string;
  repo: string;
  number: number;
  url: string;
  title: string;
  state: PrState;
  isDraft: boolean;
  createdAt: string;
  mergedAt: string | null;
}

export interface StoredSessionPr {
  sessionId: string;
  prId: string;
  status: StoredSessionPrStatus;
  owner: string;
  repo: string;
  number: number;
  url: string;
  title: string;
  state: PrState;
  isDraft: boolean;
}

export interface BranchTarget {
  repo: string;
  branch: string;
}

export interface BranchHit {
  sessionId: string;
  branch: string;
  pr: PrSnapshot;
}

export interface Reconciliation {
  refresh: PrSnapshot[];
  suggest: BranchHit[];
  withdraw: Array<{ sessionId: string; prId: string }>;
}

interface AliasedTarget {
  repoAlias: string;
  branchAlias: string;
  target: BranchTarget;
}

export interface SessionPrQuery {
  query: string;
  variables: Record<string, unknown>;
  targets: AliasedTarget[];
}

export interface SessionPrResponse {
  refreshed: Map<string, PrSnapshot>;
  byTarget: Map<string, PrSnapshot[]>;
}

export function isRecordableBranch(branch: string | null): branch is string {
  return !!branch && !IGNORED_BRANCHES.has(branch);
}

export function isTurnEnd(previous: SessionState, next: SessionState): boolean {
  return next === 'idle' && (previous === 'running' || previous === 'awaiting');
}

export function prUrl(ref: PrRef): string {
  return `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`;
}

export function targetKey(target: BranchTarget): string {
  return `${target.repo}\u0000${target.branch}`;
}

export function parseLinkCandidate(value: unknown): PrCandidate | null {
  const raw = value as Partial<Record<keyof PrCandidate, unknown>> | null;
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || raw.id === '') return null;
  if (typeof raw.number !== 'number' || !Number.isInteger(raw.number) || raw.number <= 0) return null;
  if (typeof raw.owner !== 'string' || !REPO_NAME.test(raw.owner)) return null;
  if (typeof raw.repo !== 'string' || !REPO_NAME.test(raw.repo)) return null;
  if (typeof raw.title !== 'string' || typeof raw.createdAt !== 'string' || typeof raw.isDraft !== 'boolean') {
    return null;
  }
  return {
    id: raw.id,
    number: raw.number,
    title: raw.title,
    owner: raw.owner,
    repo: raw.repo,
    nameWithOwner: `${raw.owner}/${raw.repo}`,
    headRefName: typeof raw.headRefName === 'string' ? raw.headRefName : '',
    baseRefName: typeof raw.baseRefName === 'string' ? raw.baseRefName : '',
    isDraft: raw.isDraft,
    state: toPrState(typeof raw.state === 'string' ? raw.state : null),
    author: typeof raw.author === 'string' ? raw.author : null,
    createdAt: raw.createdAt,
    closedAt: typeof raw.closedAt === 'string' ? raw.closedAt : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

export function candidateToSnapshot(candidate: PrCandidate): PrSnapshot {
  return {
    prId: candidate.id,
    owner: candidate.owner,
    repo: candidate.repo,
    number: candidate.number,
    url: prUrl(candidate),
    title: candidate.title,
    state: candidate.state,
    isDraft: candidate.isDraft,
    createdAt: candidate.createdAt,
    mergedAt: null,
  };
}

export function toPrSnapshot(node: unknown): PrSnapshot | null {
  const raw = node as {
    id?: string; number?: number; title?: string; url?: string; state?: string; isDraft?: boolean;
    createdAt?: string; mergedAt?: string | null; repository?: { owner?: { login?: string }; name?: string };
  } | null;
  if (!raw?.id || typeof raw.number !== 'number') return null;
  const owner = raw.repository?.owner?.login ?? TRACK_PR_OWNER;
  const repo = raw.repository?.name ?? '';
  return {
    prId: raw.id,
    owner,
    repo,
    number: raw.number,
    url: raw.url ?? prUrl({ owner, repo, number: raw.number }),
    title: raw.title ?? '',
    state: toPrState(raw.state),
    isDraft: raw.isDraft === true,
    createdAt: raw.createdAt ?? '',
    mergedAt: raw.mergedAt ?? null,
  };
}

export function buildSessionPrQueries(ids: string[], targets: BranchTarget[]): SessionPrQuery[] {
  const count = Math.max(Math.ceil(ids.length / QUERY_CHUNK), Math.ceil(targets.length / QUERY_CHUNK));
  return Array.from({ length: count }, (_, i) => buildSessionPrQuery(
    ids.slice(i * QUERY_CHUNK, (i + 1) * QUERY_CHUNK),
    targets.slice(i * QUERY_CHUNK, (i + 1) * QUERY_CHUNK),
  ));
}

function buildSessionPrQuery(ids: string[], targets: BranchTarget[]): SessionPrQuery {
  const declarations: string[] = [];
  const selections: string[] = [];
  const variables: Record<string, unknown> = {};
  const aliased: AliasedTarget[] = [];

  if (ids.length > 0) {
    declarations.push('$ids: [ID!]!');
    variables.ids = ids;
    selections.push(`prs: nodes(ids: $ids) { ... on PullRequest { ${SESSION_PR_FIELDS} } }`);
  }

  const byRepo = groupBranchesByRepo(targets);
  if (byRepo.size > 0) {
    declarations.push('$owner: String!');
    variables.owner = TRACK_PR_OWNER;
  }
  [...byRepo].forEach(([repo, branches], i) => {
    const repoAlias = `r${i}`;
    declarations.push(`$${repoAlias}: String!`);
    variables[repoAlias] = repo;
    const fields = branches.map((branch, j) => {
      const branchAlias = `b${i}_${j}`;
      declarations.push(`$${branchAlias}: String!`);
      variables[branchAlias] = branch;
      aliased.push({ repoAlias, branchAlias, target: { repo, branch } });
      return `${branchAlias}: pullRequests(headRefName: $${branchAlias}, states: [OPEN, MERGED], `
        + `first: ${PRS_PER_BRANCH}, orderBy: { field: CREATED_AT, direction: DESC }) `
        + `{ nodes { ${SESSION_PR_FIELDS} } }`;
    });
    selections.push(`${repoAlias}: repository(owner: $owner, name: $${repoAlias}) { ${fields.join(' ')} }`);
  });

  return {
    query: `query SessionPrs(${declarations.join(', ')}) { ${selections.join(' ')} }`,
    variables,
    targets: aliased,
  };
}

function groupBranchesByRepo(targets: BranchTarget[]): Map<string, string[]> {
  const byRepo = new Map<string, string[]>();
  for (const { repo, branch } of targets) {
    const branches = byRepo.get(repo) ?? [];
    if (!branches.includes(branch)) branches.push(branch);
    byRepo.set(repo, branches);
  }
  return byRepo;
}

export function readSessionPrResponse(data: unknown, query: SessionPrQuery): SessionPrResponse {
  const root = (data ?? {}) as Record<string, any>;
  const refreshed = new Map<string, PrSnapshot>();
  for (const node of Array.isArray(root.prs) ? root.prs : []) {
    const pr = toPrSnapshot(node);
    if (pr) refreshed.set(pr.prId, pr);
  }

  const byTarget = new Map<string, PrSnapshot[]>();
  for (const { repoAlias, branchAlias, target } of query.targets) {
    const nodes = root[repoAlias]?.[branchAlias]?.nodes;
    const prs = (Array.isArray(nodes) ? nodes : [])
      .map(toPrSnapshot)
      .filter((pr): pr is PrSnapshot => pr !== null);
    byTarget.set(targetKey(target), prs);
  }
  return { refreshed, byTarget };
}

function rowKey(sessionId: string, prId: string): string {
  return `${sessionId}\u0000${prId}`;
}

function isEligible(pr: PrSnapshot, sessionCreatedAt: string | undefined): boolean {
  if (pr.state === 'OPEN') return true;
  if (pr.state !== 'MERGED' || !pr.mergedAt || !sessionCreatedAt) return false;
  return Date.parse(pr.mergedAt) >= Date.parse(sessionCreatedAt);
}

function differs(row: StoredSessionPr, pr: PrSnapshot): boolean {
  return row.owner !== pr.owner
    || row.repo !== pr.repo
    || row.number !== pr.number
    || row.url !== pr.url
    || row.title !== pr.title
    || row.state !== pr.state
    || row.isDraft !== pr.isDraft;
}

export function reconcileSessionPrs(input: {
  stored: StoredSessionPr[];
  refreshed: ReadonlyMap<string, PrSnapshot>;
  hits: BranchHit[];
  sessionCreatedAt: ReadonlyMap<string, string>;
}): Reconciliation {
  const latest = new Map(input.refreshed);
  for (const hit of input.hits) latest.set(hit.pr.prId, hit.pr);

  const refreshedIds = new Set<string>();
  const refresh: PrSnapshot[] = [];
  for (const row of input.stored) {
    const pr = latest.get(row.prId);
    if (!pr || refreshedIds.has(pr.prId) || !differs(row, pr)) continue;
    refreshedIds.add(pr.prId);
    refresh.push(pr);
  }

  const withdraw = input.stored
    .filter((row) => row.status === 'suggested' && latest.get(row.prId)?.state === 'CLOSED')
    .map(({ sessionId, prId }) => ({ sessionId, prId }));

  const known = new Set(input.stored.map((row) => rowKey(row.sessionId, row.prId)));
  const suggest: BranchHit[] = [];
  for (const hit of input.hits) {
    const key = rowKey(hit.sessionId, hit.pr.prId);
    if (known.has(key) || !isEligible(hit.pr, input.sessionCreatedAt.get(hit.sessionId))) continue;
    known.add(key);
    suggest.push(hit);
  }

  return { refresh, suggest, withdraw };
}
