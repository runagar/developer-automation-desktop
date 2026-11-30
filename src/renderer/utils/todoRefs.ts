import { JIRA_KEY_PATTERN } from '../../main/jiraKeys';

export const JIRA_BROWSE_URL = 'https://features.tools.nykredit.it/browse/';

const HTTP_URL = /^https?:\/\/\S+$/i;
// `[link text|address]`; the text may contain `|`, so the address follows the last one.
const LINK_SYNTAX = /^\[([\s\S]*)\|([^|\]]*)\]$/;
// The same inside running text, on one line, with an http(s) address.
const INLINE_LINK = /\[([^[\]\n]+)\|(https?:\/\/[^\s[\]|]+)\]/gi;
const BROWSE_PATH = /\/browse\/([^/]+)\/*$/;

export interface TodoRef {
  /** What the chip shows. */
  label: string;
  /** Where clicking it goes; `null` for plain text. */
  href: string | null;
}

/** The issue key an `…/browse/<KEY>` address points at, if any. */
function browseKey(address: string): string | null {
  try {
    const key = BROWSE_PATH.exec(new URL(address).pathname)?.[1];
    return key && JIRA_KEY_PATTERN.test(key) ? key : null;
  } catch {
    // Not a parseable URL — it simply is not a Jira browse link.
    return null;
  }
}

export function isHttpUrl(text: string): boolean {
  return HTTP_URL.test(text);
}

/** `[text|address]`, with the text made safe for the syntax: one line, no brackets. */
export function linkRef(text: string, address: string): string {
  const label = text.replace(/\s+/g, ' ').replace(/\[/g, '(').replace(/\]/g, ')').trim();
  return `[${label}|${address}]`;
}

export interface InlineLink {
  from: number;
  to: number;
  label: string;
  href: string;
}

/** Every `[text|http(s) address]` in a text, for rendering as just its text. */
export function findInlineLinks(text: string): InlineLink[] {
  const links: InlineLink[] = [];
  for (const match of text.matchAll(INLINE_LINK)) {
    const label = match[1].trim();
    if (!label) continue;
    links.push({ from: match.index!, to: match.index! + match[0].length, label, href: match[2] });
  }
  return links;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === '#') {
      const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isNaN(point) ? entity : String.fromCodePoint(point);
    }
    return ENTITIES[code.toLowerCase()] ?? entity;
  });
}

const FRAGMENT = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i;
const LONE_ANCHOR = /^<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>$/i;

/**
 * The `[text|address]` for a pasted link. Edge copies a link as an `<a>` titled
 * with the page title, while its plain text is the bare address. Null unless
 * the HTML is exactly one link, to the address being pasted, with a text of
 * its own — anything richer is pasted as it is.
 */
export function pastedLink(html: string, plain: string): string | null {
  const address = plain.trim();
  if (!html || !isHttpUrl(address)) return null;
  const fragment = (FRAGMENT.exec(html)?.[1] ?? html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?(?:html|head|body|meta)\b[^>]*>/gi, '')
    .trim();
  const anchor = LONE_ANCHOR.exec(fragment);
  if (!anchor) return null;
  const href = decodeEntities(anchor[1] ?? anchor[2]).trim();
  const text = decodeEntities(anchor[3].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
  if (href !== address || !text || text === href) return null;
  return linkRef(text, href);
}

export function parseRef(raw: string): TodoRef {
  const value = raw.trim();

  const link = LINK_SYNTAX.exec(value);
  if (link) {
    const text = link[1].trim();
    const address = link[2].trim();
    return HTTP_URL.test(address)
      ? { label: text || address, href: address }
      : { label: value, href: null };
  }

  if (HTTP_URL.test(value)) return { label: browseKey(value) ?? value, href: value };
  if (JIRA_KEY_PATTERN.test(value)) return { label: value, href: `${JIRA_BROWSE_URL}${value}` };
  return { label: value, href: null };
}

export interface RefSegment {
  /** Start of the value's text, including any leading whitespace. */
  from: number;
  /** Just past its separator and the whitespace after it; `to` of the text when unfinished. */
  end: number;
  value: string;
  /** Ended by a comma or line break, i.e. confirmed as a singleton. */
  finished: boolean;
}

/**
 * Split typed reference text into values. A comma or line break ends a value,
 * except inside `[ … ]`, so link text may contain commas. Only text the user is
 * typing goes through this: stored values are never re-split, so one with an
 * unclosed `[` cannot swallow the values after it.
 */
export function refSegments(text: string): RefSegment[] {
  const segments: RefSegment[] = [];
  let from = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '[') depth++;
    else if (ch === ']') depth = Math.max(0, depth - 1);
    else if ((ch === ',' || ch === '\n') && depth === 0) {
      let end = i + 1;
      while (end < text.length && (text[end] === ' ' || text[end] === '\t')) end++;
      segments.push({ from, end, value: text.slice(from, i).trim(), finished: true });
      from = end;
      i = end - 1;
    }
  }
  if (from < text.length) {
    segments.push({ from, end: text.length, value: text.slice(from).trim(), finished: false });
  }
  return segments;
}

/** Trimmed values with empty ones dropped. */
export function normalizeRefs(values: string[]): string[] {
  return values.map((v) => v.trim()).filter((v) => v.length > 0);
}
