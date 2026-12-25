import { describe, expect, test } from 'bun:test';
import { resolveHistoryLimit } from '../src/commands/history';
import { DEFAULT_HISTORY_PAGE_LIMIT } from '../src/workout-history';

describe('resolveHistoryLimit', () => {
  test('uses the given limit or the rolling-window default', () => {
    expect(resolveHistoryLimit(undefined)).toBe(DEFAULT_HISTORY_PAGE_LIMIT);
    expect(resolveHistoryLimit('12')).toBe(12);
  });

  test('rejects invalid limits', () => {
    expect(() => resolveHistoryLimit('0')).toThrow('positive integer');
    expect(() => resolveHistoryLimit('1.5')).toThrow('positive integer');
  });
});
