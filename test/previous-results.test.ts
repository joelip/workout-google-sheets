import { expect, test } from 'bun:test';
import { verifyPreviousResults } from '../src/commands/previous-results';
import type { BlockWithDepth } from '../src/post-workout-rendering';

function block(id: string, text: string, type = 'paragraph'): BlockWithDepth {
  return { id, type, depth: 0, [type]: { rich_text: [{ plain_text: text }] } } as unknown as BlockWithDepth;
}

test('verifies a previous-result bullet immediately after the movement', () => {
  const before = [block('a', 'Movement'), block('b', 'Existing result')];
  const addition = { id: 'c', anchorId: 'a', text: 'Previous: 50 lb' };
  const bullet = block('c', addition.text, 'bulleted_list_item');
  expect(() => verifyPreviousResults(before, [before[0]!, bullet, before[1]!], [addition])).not.toThrow();
  expect(() => verifyPreviousResults(before, [...before, bullet], [addition])).toThrow();
  expect(() => verifyPreviousResults(before, [before[0]!, bullet, block('b', 'Changed')], [addition])).toThrow();
});
