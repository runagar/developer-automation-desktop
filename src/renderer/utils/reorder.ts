/** Drop target meaning "after the last item". */
export const DROP_END = '__end__';

/**
 * Move `id` so it sits directly before `target` (or last, for `DROP_END`).
 * Returns the input unchanged when either id is unknown.
 */
export function moveBefore(ids: string[], id: string, target: string): string[] {
  const from = ids.indexOf(id);
  if (from === -1 || id === target) return ids;
  const rest = ids.filter((candidate) => candidate !== id);
  if (target === DROP_END) return [...rest, id];
  const to = rest.indexOf(target);
  if (to === -1) return ids;
  return [...rest.slice(0, to), id, ...rest.slice(to)];
}
