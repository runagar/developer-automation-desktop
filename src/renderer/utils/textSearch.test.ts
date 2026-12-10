import { describe, expect, it } from 'vitest';
import { findTextMatches, splitSearchTokens } from './textSearch';

describe('findTextMatches', () => {
  it('finds case-insensitive partial occurrences with a shared starting index', () => {
    // Given
    const text = 'prefixTARGETsuffix target';

    // When
    const matches = findTextMatches(text, 'tarGET', 4);

    // Then
    expect(matches).toEqual([
      { from: 6, to: 12, index: 4 },
      { from: 19, to: 25, index: 5 },
    ]);
  });

  it('treats every regex metacharacter as literal text', () => {
    // Given
    const text = 'a.*+?^${}()|[]\\ A.*+?^${}()|[]\\';

    // When
    const matches = findTextMatches(text, 'a.*+?^${}()|[]\\');

    // Then
    expect(matches).toHaveLength(2);
    expect(matches.map((match) => text.slice(match.from, match.to)))
      .toEqual(['a.*+?^${}()|[]\\', 'A.*+?^${}()|[]\\']);
  });

  it('returns no matches for an empty query, empty text, or absent text', () => {
    // Given
    const text = 'response';

    // When
    const emptyQuery = findTextMatches(text, '');
    const emptyText = findTextMatches('', 'response');
    const missing = findTextMatches(text, 'absent');

    // Then
    expect(emptyQuery).toEqual([]);
    expect(emptyText).toEqual([]);
    expect(missing).toEqual([]);
  });

  it('uses non-overlapping occurrences and preserves offsets after Unicode text', () => {
    // Given
    const text = '😀 aaaa\nAa';

    // When
    const matches = findTextMatches(text, 'aa');

    // Then
    expect(matches).toEqual([
      { from: 3, to: 5, index: 0 },
      { from: 5, to: 7, index: 1 },
      { from: 8, to: 10, index: 2 },
    ]);
  });

  it('matches multiline raw response text without changing its offsets', () => {
    // Given
    const text = '<value>First\nSecond</value>';

    // When
    const matches = findTextMatches(text, 'first\nsecond');

    // Then
    expect(matches).toEqual([{ from: 7, to: 19, index: 0 }]);
  });
});

describe('splitSearchTokens', () => {
  it('preserves arbitrary token metadata across match boundaries', () => {
    // Given
    const tokens = [
      { text: 'one tar', kind: 'first', source: 1 },
      { text: '', kind: 'empty', source: 2 },
      { text: 'get two', kind: 'second', source: 3 },
    ];
    const matches = findTextMatches('one target two', 'target', 7);

    // When
    const result = splitSearchTokens(tokens, matches);

    // Then
    expect(result).toEqual([
      { text: 'one ', kind: 'first', source: 1, matchIndex: null },
      { text: 'tar', kind: 'first', source: 1, matchIndex: 7 },
      { text: 'get', kind: 'second', source: 3, matchIndex: 7 },
      { text: ' two', kind: 'second', source: 3, matchIndex: null },
    ]);
    expect(result.map((token) => token.text).join('')).toBe('one target two');
  });

  it('preserves raw text and adjacent matches with no empty chunks', () => {
    // Given
    const text = 'aaaa';

    // When
    const highlighted = splitSearchTokens([{ text }], findTextMatches(text, 'aa'));
    const plain = splitSearchTokens([{ text }], []);

    // Then
    expect(highlighted).toEqual([
      { text: 'aa', matchIndex: 0 },
      { text: 'aa', matchIndex: 1 },
    ]);
    expect(plain).toEqual([{ text, matchIndex: null }]);
  });
});
