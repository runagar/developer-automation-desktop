export interface SearchMatch {
  from: number;
  to: number;
  index: number;
}

export function findTextMatches(text: string, query: string, startIndex = 0): SearchMatch[] {
  if (!query) return [];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  return Array.from(text.matchAll(pattern), (match, index) => ({
    from: match.index!,
    to: match.index! + match[0].length,
    index: startIndex + index,
  }));
}

export function splitSearchTokens<T extends { text: string }>(
  tokens: T[], matches: SearchMatch[]
): Array<T & { matchIndex: number | null }> {
  const result: Array<T & { matchIndex: number | null }> = [];
  let offset = 0;
  let matchIndex = 0;
  for (const token of tokens) {
    const end = offset + token.text.length;
    let from = offset;
    while (from < end) {
      while (matchIndex < matches.length && matches[matchIndex].to <= from) matchIndex++;
      const match = matches[matchIndex];
      const inside = match && match.from <= from;
      const to = Math.min(end, match ? (inside ? match.to : match.from) : end);
      result.push({
        ...token,
        text: token.text.slice(from - offset, to - offset),
        matchIndex: inside ? match.index : null,
      });
      from = to;
    }
    offset = end;
  }
  return result;
}
