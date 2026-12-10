import { DiffHunk, DiffLine } from '../../main/githubDiff';
import { findTextMatches, SearchMatch } from './textSearch';

export interface DiffSearch {
  byLine: Map<DiffLine, SearchMatch[]>;
  count: number;
}

export function findDiffMatches(hunks: DiffHunk[], query: string): DiffSearch {
  const byLine = new Map<DiffLine, SearchMatch[]>();
  let count = 0;
  if (!query) return { byLine, count };
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      const matches = findTextMatches(line.content, query, count);
      count += matches.length;
      if (matches.length) byLine.set(line, matches);
    }
  }
  return { byLine, count };
}
