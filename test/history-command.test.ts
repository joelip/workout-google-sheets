import { describe, expect, test } from 'bun:test';
import { resolveHistoryLimit } from '../src/commands/history';
import { DEFAULT_HISTORY_PAGE_LIMIT } from '../src/workout-history';

describe('resolveHistoryLimit', () => {
  test('defaults to the rolling-window limit', () => {
    expect(resolveHistoryLimit(undefined)).toBe(DEFAULT_HISTORY_PAGE_LIMIT);
  });

  test('rejects invalid limits', () => {
    expect(() => resolveHistoryLimit('0')).toThrow('positive integer');
    expect(() => resolveHistoryLimit('1.5')).toThrow('positive integer');
  });
});
