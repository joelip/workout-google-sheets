import { describe, expect, test } from 'bun:test';
import type { WorkoutSheetCell } from '../src/sheets';
import { assessUnpostedWorkouts } from '../src/unposted-workouts';

const squat = 'A. Box squat: 3 sets of 6';
const row = 'B. Ring row: 3 sets of 12';
const run = 'A. Couch stretch: 2 x 30s';
const intervals = 'B. 4 sets';
const intervalPlan = 'Run 2 minutes, rest 2 minutes';
const squatPlan = `B Week\nDay 1\nLower Body:\n${squat}\n*Box below parallel\n${row}`;
const runPlan = `B Week\nDay 3\nRun:\n${run}\n${intervals}\n${intervalPlan}`;
const squatNotes = `B Week\nDay 1\n### Lower Body:\n${squat}\n- Did all sets at 100 lb\n${row}\n- 12 / 12 / 11`;
const runNotes = `B Week\nDay 3\nRun:\n${run}\n- Felt good\n${intervals}\n- ${intervalPlan}\n  - Ran all four at 9:30 pace`;

function page(day: number, text: string) {
  return {
    date: `2026-11-${day}`,
    notionPageTitle: `11/${day}/2026`,
    notionUrl: `https://www.notion.so/workout-${day}`,
    text,
  };
}

function cell(reference: string, plan: string, commentThreads: string[][] = []): WorkoutSheetCell {
  return { cell: reference, plan, commentThreads };
}

describe('assessUnpostedWorkouts', () => {
  test('matches by workout across a skipped sheet day and ignores unrelated comments', () => {
    const result = assessUnpostedWorkouts([
      cell('B2', squatPlan),
      cell('C2', 'B Week\nDay 2\nA. Bench press: 3 sets of 6'),
      cell('D2', runPlan, [['I updated Thursday’s plan.']]),
    ], [page(24, squatNotes), page(27, runNotes)]);

    expect(result.candidates.map(({ date, cell }) => [date, cell])).toEqual([
      ['2026-11-24', 'B2'],
      ['2026-11-27', 'D2'],
    ]);
    expect(result.needsReview).toEqual([]);
  });

  test('detects a workout posted across the head and replies of a real cell thread', () => {
    expect(assessUnpostedWorkouts([
      cell('B2', squatPlan, [['### Lower Body:\nA. Box squat: 3 sets of 6', 'Did all sets at 100 lb']]),
    ], [page(24, squatNotes)])).toEqual({ candidates: [], needsReview: [] });
  });

  test('flags a draft when remaining text is prescription, guidance, or history', () => {
    const draft = `${squatPlan}\n- Previous: 12 reps\n- *Start light\n- ToDo\n- https://example.test/demo`;
    const result = assessUnpostedWorkouts([cell('B2', squatPlan)], [page(24, draft)]);
    expect(result.candidates).toEqual([]);
    expect(result.needsReview[0]).toMatchObject({
      cells: ['B2'],
      missingNotes: ['a. box squat: 3 sets of 6', 'b. ring row: 3 sets of 12'],
    });
  });

  test('holds for review if two Notion pages could target the same cell', () => {
    const result = assessUnpostedWorkouts(
      [cell('B2', squatPlan)],
      [page(24, squatNotes), page(27, squatNotes)]
    );
    expect(result.candidates).toEqual([]);
    expect(result.needsReview.map(({ reason }) => reason)).toEqual([
      'Ambiguous workout-to-cell match',
      'Ambiguous workout-to-cell match',
    ]);
  });
});
