import { describe, it, expect } from 'vitest';
import { DROP_END, moveBefore } from './reorder';

describe('moveBefore', () => {
  it('moves an item up to sit before the target', () => {
    // When
    const result = moveBefore(['a', 'b', 'c', 'd'], 'd', 'b');

    // Then
    expect(result).toEqual(['a', 'd', 'b', 'c']);
  });

  it('moves an item down to sit before the target', () => {
    // When
    const result = moveBefore(['a', 'b', 'c', 'd'], 'a', 'd');

    // Then
    expect(result).toEqual(['b', 'c', 'a', 'd']);
  });

  it('moves an item to the end', () => {
    // When
    const result = moveBefore(['a', 'b', 'c'], 'a', DROP_END);

    // Then
    expect(result).toEqual(['b', 'c', 'a']);
  });

  it('leaves the order alone for an unknown item or target', () => {
    const ids = ['a', 'b', 'c'];
    expect(moveBefore(ids, 'x', 'b')).toBe(ids);
    expect(moveBefore(ids, 'a', 'x')).toBe(ids);
    expect(moveBefore(ids, 'a', 'a')).toBe(ids);
  });
});
