import { describe, it, expect } from 'vitest';
import { absoluteDate, absoluteTime } from './absoluteTime';

describe('absoluteDate', () => {
  it('formats as DD-MM-YYYY in local time', () => {
    // Given
    const local = new Date(2026, 8, 6, 23, 59);

    // When
    const text = absoluteDate(local.toISOString());

    // Then
    expect(text).toBe('06-09-2026');
  });

  it('returns an empty string for a missing or invalid value', () => {
    expect(absoluteDate(null)).toBe('');
    expect(absoluteDate('not a date')).toBe('');
  });
});

describe('absoluteTime', () => {
  it('formats as DD-MM-YYYY HH:mm in local time', () => {
    // Given
    const local = new Date(2026, 8, 6, 4, 5);

    // When
    const text = absoluteTime(local.toISOString());

    // Then
    expect(text).toBe('06-09-2026 04:05');
  });

  it('returns an empty string for a missing or invalid value', () => {
    expect(absoluteTime(null)).toBe('');
    expect(absoluteTime(undefined)).toBe('');
    expect(absoluteTime('not a date')).toBe('');
  });
});
