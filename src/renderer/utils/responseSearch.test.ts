import { describe, expect, it } from 'vitest';
import { allExpandableIds, buildRows } from '../stores/responseTree';
import { findResponseMatches, revealResponseMatch } from './responseSearch';

describe('findResponseMatches', () => {
  it('searches collapsed descendants and orders key/value occurrences by document order', () => {
    // Given
    const data = { targetKey: 'TARGET target', nested: { deeper: [{ target: 'Target' }] } };
    const visible = buildRows(data, new Set());
    const allRows = buildRows(data, new Set(allExpandableIds(data)));

    // When
    const search = findResponseMatches(allRows, 'target');

    // Then
    expect(visible.map((row) => row.id)).not.toContain('1.0.0.0');
    expect(search.count).toBe(5);
    expect(search.matches.map(({ rowId, index }) => ({ rowId, index }))).toEqual([
      { rowId: '0', index: 0 },
      { rowId: '0', index: 1 },
      { rowId: '0', index: 2 },
      { rowId: '1.0.0.0', index: 3 },
      { rowId: '1.0.0.0', index: 4 },
    ]);
    expect(search.byRow.get('0')).toEqual({
      label: [{ from: 0, to: 6, index: 0 }],
      value: [{ from: 0, to: 6, index: 1 }, { from: 7, to: 13, index: 2 }],
    });
  });

  it('uses structural ids for property names containing dots and brackets', () => {
    // Given
    const data = { 'a.b': 'target', a: { b: 'target' }, 'items[0]': 'target', items: [{ deep: 'target' }] };
    const rows = buildRows(data, new Set(allExpandableIds(data)));

    // When
    const search = findResponseMatches(rows, 'target');

    // Then
    expect([...search.byRow.keys()]).toEqual(['0', '1.0', '2', '3.0.0']);
    expect(search.count).toBe(4);
  });

  it('searches displayed array labels, empty containers and scalar values literally', () => {
    // Given
    const data = [{ empty: [], other: {}, number: 42, bool: false, nothing: null, text: '.*[x]' }];
    const rows = buildRows(data, new Set(allExpandableIds(data)));

    // When
    const queries = ['[0]', '[]', '{}', '42', 'FALSE', 'null', '.*[X]'];
    const counts = queries.map((query) => findResponseMatches(rows, query).count);

    // Then
    expect(counts).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  it('searches link values and root scalars without adding JSON punctuation', () => {
    // Given
    const linkRows = buildRows({ href: 'https://example.net/Target' }, new Set());
    const scalarRows = buildRows('Target', new Set());

    // When
    const link = findResponseMatches(linkRows, 'target');
    const scalar = findResponseMatches(scalarRows, 'target');
    const serialized = findResponseMatches(linkRows, 'href:');

    // Then
    expect(link.byRow.get('0')?.value).toHaveLength(1);
    expect(scalar.byRow.get('0')?.label).toEqual([]);
    expect(scalar.byRow.get('0')?.value).toEqual([{ from: 0, to: 6, index: 0 }]);
    expect(serialized.count).toBe(0);
  });

  it('returns an empty index for empty or missing queries and never joins fields', () => {
    // Given
    const rows = buildRows({ key: 'value' }, new Set());

    // When
    const searches = ['', 'absent', 'keyvalue'].map((query) => findResponseMatches(rows, query));

    // Then
    for (const search of searches) {
      expect(search.count).toBe(0);
      expect(search.byRow.size).toBe(0);
      expect(search.matches).toEqual([]);
    }
  });
});

describe('revealResponseMatch', () => {
  it('temporarily opens only the active match ancestors and keeps existing expansion intact', () => {
    // Given
    const data = { selected: { deeper: { target: 1 }, sibling: { hidden: 2 } }, other: { existing: 3 } };
    const expanded = new Set(['1']);

    // When
    const revealed = revealResponseMatch(data, expanded, '0.0.0', 10_000);

    // Then
    expect(revealed.expanded).toEqual(new Set(['1', '0', '0.0']));
    expect(expanded).toEqual(new Set(['1']));
    expect(revealed.rows.map((row) => row.label)).toEqual([
      'selected', 'deeper', 'target', 'sibling', 'other', 'existing',
    ]);
    expect(revealed.tooLarge).toBe(false);
  });

  it('does not open a matching container itself or accumulate previously revealed branches', () => {
    // Given
    const data = { first: { target: 1 }, second: { target: { hidden: 2 } } };
    const expanded = new Set<string>();

    // When
    const first = revealResponseMatch(data, expanded, '0.0', 10_000);
    const second = revealResponseMatch(data, expanded, '1.0', 10_000);

    // Then
    expect(first.expanded).toEqual(new Set(['0']));
    expect(second.expanded).toEqual(new Set(['1']));
    expect(second.rows.map((row) => row.label)).not.toContain('hidden');
  });

  it('restores saved expansion with no active match and reuses an unchanged set', () => {
    // Given
    const data = { a: { target: 1 }, b: 2 };
    const expanded = new Set(['0']);

    // When
    const closed = revealResponseMatch(data, expanded, undefined, 10_000);
    const visible = revealResponseMatch(data, expanded, '0.0', 10_000);
    const root = revealResponseMatch(data, expanded, '1', 10_000);

    // Then
    expect(closed.expanded).toBe(expanded);
    expect(visible.expanded).toBe(expanded);
    expect(root.expanded).toBe(expanded);
    expect(closed.rows).toEqual(buildRows(data, expanded));
  });

  it('reports an oversized reveal without modifying the saved tree state', () => {
    // Given
    const data = { wide: Array.from({ length: 10_000 }, (_, i) => i) };
    const expanded = new Set<string>();

    // When
    const revealed = revealResponseMatch(data, expanded, '0.9999', 10_000);
    const closed = revealResponseMatch(data, expanded, undefined, 10_000);

    // Then
    expect(revealed.tooLarge).toBe(true);
    expect(revealed.rows).toHaveLength(10_001);
    expect(expanded.size).toBe(0);
    expect(closed.rows).toHaveLength(1);
    expect(closed.tooLarge).toBe(false);
  });

  it('allows exactly the row budget', () => {
    // Given
    const data = { wide: [1, 2] };

    // When
    const revealed = revealResponseMatch(data, new Set(), '0.1', 3);

    // Then
    expect(revealed.rows).toHaveLength(3);
    expect(revealed.tooLarge).toBe(false);
  });
});
