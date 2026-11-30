const pad = (n: number): string => String(n).padStart(2, '0');

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** Local `DD-MM-YYYY`, e.g. "26-09-2026"; `''` for a missing or invalid value. */
export function absoluteDate(iso: string | null | undefined): string {
  const at = parse(iso);
  if (!at) return '';
  return `${pad(at.getDate())}-${pad(at.getMonth() + 1)}-${at.getFullYear()}`;
}

/** Local `DD-MM-YYYY HH:mm`, e.g. "26-09-2026 14:55"; `''` for a missing or invalid value. */
export function absoluteTime(iso: string | null | undefined): string {
  const at = parse(iso);
  if (!at) return '';
  return `${absoluteDate(iso)} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}
