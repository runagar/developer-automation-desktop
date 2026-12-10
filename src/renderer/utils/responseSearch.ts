import { buildRows, TreeRow } from '../stores/responseTree';
import { findTextMatches, SearchMatch } from './textSearch';

export interface ResponseSearch {
  byRow: Map<string, { label: SearchMatch[]; value: SearchMatch[] }>;
  matches: Array<SearchMatch & { rowId: string }>;
  count: number;
}

export function findResponseMatches(rows: TreeRow[], query: string): ResponseSearch {
  const byRow: ResponseSearch['byRow'] = new Map();
  const matches: ResponseSearch['matches'] = [];
  if (!query) return { byRow, matches, count: 0 };
  for (const row of rows) {
    const label = findTextMatches(row.label, query, matches.length);
    for (const match of label) matches.push({ ...match, rowId: row.id });
    const value = findTextMatches(row.value ?? '', query, matches.length);
    for (const match of value) matches.push({ ...match, rowId: row.id });
    if (label.length || value.length) byRow.set(row.id, { label, value });
  }
  return { byRow, matches, count: matches.length };
}

export function revealResponseMatch(
  data: unknown, expanded: Set<string>, rowId: string | undefined, maxRows: number
): { expanded: Set<string>; rows: TreeRow[]; tooLarge: boolean } {
  let next = expanded;
  if (rowId) {
    let separator = rowId.lastIndexOf('.');
    while (separator > 0) {
      const parent = rowId.slice(0, separator);
      if (!next.has(parent)) {
        if (next === expanded) next = new Set(expanded);
        next.add(parent);
      }
      separator = rowId.lastIndexOf('.', separator - 1);
    }
  }
  const rows = buildRows(data, next);
  return { expanded: next, rows, tooLarge: rowId !== undefined && rows.length > maxRows };
}
