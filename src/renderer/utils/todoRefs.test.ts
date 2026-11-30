import { describe, it, expect } from 'vitest';
import {
  JIRA_BROWSE_URL, findInlineLinks, linkRef, normalizeRefs, parseRef, pastedLink, refSegments,
} from './todoRefs';

describe('parseRef', () => {
  it('shows an address as itself and links to it', () => {
    expect(parseRef('https://github.com/Nykredit/x/pull/1')).toEqual({
      label: 'https://github.com/Nykredit/x/pull/1',
      href: 'https://github.com/Nykredit/x/pull/1',
    });
  });

  it('shows only the link text of [text|address]', () => {
    expect(parseRef('[The PR, finally|https://github.com/a/b/pull/2]')).toEqual({
      label: 'The PR, finally',
      href: 'https://github.com/a/b/pull/2',
    });
  });

  it('takes the address after the last pipe', () => {
    expect(parseRef('[a|b|https://x.y/z]')).toEqual({ label: 'a|b', href: 'https://x.y/z' });
  });

  it('keeps [text|address] as plain text when the address is not http(s)', () => {
    expect(parseRef('[notes|somewhere]')).toEqual({ label: '[notes|somewhere]', href: null });
  });

  it('shows a Jira browse address as its issue key, on any host', () => {
    expect(parseRef('https://features.tools.nykredit.it/browse/NRPCON-361')).toEqual({
      label: 'NRPCON-361',
      href: 'https://features.tools.nykredit.it/browse/NRPCON-361',
    });
    expect(parseRef('https://jira.example.com/browse/ABC-1/')).toEqual({
      label: 'ABC-1',
      href: 'https://jira.example.com/browse/ABC-1/',
    });
  });

  it('links a bare issue key to Jira', () => {
    expect(parseRef('PROJ-1234')).toEqual({ label: 'PROJ-1234', href: `${JIRA_BROWSE_URL}PROJ-1234` });
  });

  it('keeps anything else as plain text', () => {
    expect(parseRef('This is an external reference')).toEqual({
      label: 'This is an external reference',
      href: null,
    });
  });
});

describe('refSegments', () => {
  it('finishes a value at each comma and keeps the unfinished tail', () => {
    // When
    const segments = refSegments('a, b,c');

    // Then
    expect(segments).toEqual([
      { from: 0, end: 3, value: 'a', finished: true },
      { from: 3, end: 5, value: 'b', finished: true },
      { from: 5, end: 6, value: 'c', finished: false },
    ]);
  });

  it('does not split on a comma inside brackets', () => {
    // When
    const segments = refSegments('[a, b|https://x.y], c');

    // Then
    expect(segments.map((s) => s.value)).toEqual(['[a, b|https://x.y]', 'c']);
  });

  it('treats a line break as a separator', () => {
    expect(refSegments('a\nb').map((s) => [s.value, s.finished])).toEqual([['a', true], ['b', false]]);
  });

  it('has no segments for empty text', () => {
    expect(refSegments('')).toEqual([]);
  });
});

describe('normalizeRefs', () => {
  it('trims values and drops empty ones', () => {
    expect(normalizeRefs([' a ', '', '  ', 'b'])).toEqual(['a', 'b']);
  });
});

const INCIDENT = 'https://nykredit.service-now.com/now/sow/record/incident/92e390993bf4df108efe0e9985e45a18';
const EDGE_HTML = '<html>\n<body>\n<!--StartFragment--><a href="' + INCIDENT
  + '">INC0088436 | Service Operations Workspace | ServiceNow</a><!--EndFragment-->\n</body>\n</html>\n';

describe('pastedLink', () => {
  it('turns a link copied from Edge into [title|address]', () => {
    // When
    const text = pastedLink(EDGE_HTML, INCIDENT);

    // Then
    expect(text).toBe(`[INC0088436 | Service Operations Workspace | ServiceNow|${INCIDENT}]`);
    expect(parseRef(text!)).toEqual({ label: 'INC0088436 | Service Operations Workspace | ServiceNow', href: INCIDENT });
  });

  it('decodes entities and keeps the title on one line without brackets', () => {
    // Given
    const html = `<meta charset="utf-8"><a href="https://x.y/?a=1&amp;b=2">Q&amp;A\n [draft]</a>`;

    // When
    const text = pastedLink(html, 'https://x.y/?a=1&b=2');

    // Then
    expect(text).toBe('[Q&A (draft)|https://x.y/?a=1&b=2]');
  });

  it('ignores HTML that is not a single link to the pasted address', () => {
    expect(pastedLink(EDGE_HTML, 'https://somewhere.else/')).toBeNull();
    expect(pastedLink(`<p>See <a href="${INCIDENT}">this</a></p>`, INCIDENT)).toBeNull();
    expect(pastedLink(`<a href="${INCIDENT}">${INCIDENT}</a>`, INCIDENT)).toBeNull();
    expect(pastedLink('', INCIDENT)).toBeNull();
    expect(pastedLink(EDGE_HTML, 'not a link')).toBeNull();
  });
});

describe('linkRef', () => {
  it('replaces brackets and collapses whitespace in the text', () => {
    expect(linkRef(' a [b]\n c ', 'https://x.y')).toBe('[a (b) c|https://x.y]');
  });
});

describe('findInlineLinks', () => {
  it('finds each [text|address] in running text, the address after the last pipe', () => {
    // Given
    const text = `See [INC1 | Ops | ServiceNow|${INCIDENT}] and [docs|https://x.y/z].`;

    // When
    const links = findInlineLinks(text);

    // Then
    expect(links).toEqual([
      { from: 4, to: 4 + `[INC1 | Ops | ServiceNow|${INCIDENT}]`.length, label: 'INC1 | Ops | ServiceNow', href: INCIDENT },
      { from: text.indexOf('[docs'), to: text.indexOf('].') + 1, label: 'docs', href: 'https://x.y/z' },
    ]);
  });

  it('leaves markdown links, plain text and non-http addresses alone', () => {
    expect(findInlineLinks('[a](https://x.y) [b|ftp://x.y] [c|d]')).toEqual([]);
  });
});
