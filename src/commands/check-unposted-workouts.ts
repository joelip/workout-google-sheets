import { GoogleSheetsAuth } from '../auth';
import { fail } from '../command-runtime';
import { listCompletedWorkoutPageRefs } from '../completed-workout-document';
import {
  loadWorkoutPagesConfig,
  NotionWorkoutPageClient,
} from '../notion-workout-pages';
import { WorkoutParser } from '../parser';
import { renderBlocksToText } from '../post-workout-rendering';
import { GoogleSheetsClient } from '../sheets';
import type { WorkoutSheetCell } from '../sheets';
import { assessUnpostedWorkouts, selectWorkoutPages } from '../unposted-workouts';
import { resolveWorkoutDateRangeOptions } from '../workout-date-ranges';

interface CheckUnpostedWorkoutsOptions {
  weekOf?: string;
  cellRange?: string;
  json?: boolean;
  refresh?: boolean;
}

export async function runCheckUnpostedWorkouts(options: CheckUnpostedWorkoutsOptions): Promise<void> {
  const range = options.cellRange?.trim() ?? 'B2:E2';
  const row = Number(range.match(/^(?:.+!)?B([1-9]\d*):E\1$/i)?.[1]);
  if (!Number.isSafeInteger(row)) {
    fail('--cell-range must cover columns B through E on one row, such as B2:E2 or B3:E3.');
  }

  const week = options.weekOf === undefined ? undefined : resolveWorkoutDateRangeOptions({ weekOf: options.weekOf });
  const config = await loadWorkoutPagesConfig();
  const { sheetOwner, sheetTitle } = config.defaults ?? {};
  if (!sheetOwner || !sheetTitle) {
    fail('Set defaults.sheetOwner and defaults.sheetTitle in config.json.');
  }

  const notion = new NotionWorkoutPageClient(config);
  const sheets = new GoogleSheetsClient(await new GoogleSheetsAuth().authenticate({ interactive: false }));
  const file = await sheets.findSheetByOwnerAndTitle(sheetOwner, sheetTitle);
  if (!file) {
    fail('Configured workout sheet not found.');
  }

  const [sheet, pageRefs] = await Promise.all([
    sheets.getWorkoutRowWithComments(file.id, range, row),
    listCompletedWorkoutPageRefs({ config, notionClient: notion, refresh: options.refresh }),
  ]);
  const cells = await Promise.all(sheet.cells.map(resolvePlan));
  const pages = await Promise.all(selectWorkoutPages(pageRefs, cells.length, week)
    .map(async page => {
      const blocks = await notion.extractPageContent(page.id);
      const text = await renderBlocksToText(blocks.filter(block => block.type !== 'image'), {
        pageId: page.id,
      });
      return {
        date: page.workoutDate,
        notionPageTitle: page.title,
        notionUrl: `https://www.notion.so/${page.id.replace(/-/g, '')}`,
        text,
      };
    }));

  const assessment = assessUnpostedWorkouts(cells, pages, { matchedOnly: !week });
  const result = {
    weekStart: week?.startDate,
    weekEnd: week?.endDate,
    workoutWeek: sheet.workoutWeek,
    checkedDates: pages.map(page => page.date),
    sheetTitle: sheet.sheetTitle,
    sheetUrl: `https://docs.google.com/spreadsheets/d/${file.id}/edit#gid=${sheet.sheetId}`,
    range,
    ...assessment,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const scope = week ? `${week.startDate} to ${week.endDate}` : `Latest ${pages.length} workouts`;
  console.log([sheet.sheetTitle, sheet.workoutWeek, range, scope].filter(Boolean).join(' · '));
  if (!assessment.candidates.length) {
    console.log('No workouts appear ready to post.');
  }
  for (const candidate of assessment.candidates) {
    console.log(`${candidate.notionPageTitle} → ${candidate.cell} · Potentially ready · ${candidate.notionUrl}`);
  }
  for (const review of assessment.needsReview) {
    console.log(`${review.notionPageTitle} · ${review.reason} · ${review.notionUrl}`);
  }
}

async function resolvePlan(cell: WorkoutSheetCell): Promise<WorkoutSheetCell> {
  if (!cell.plan.trim()) {
    return cell;
  }
  const session = await WorkoutParser.resolveRepMaxes(WorkoutParser.parseSingleCell(cell.plan));
  return {
    ...cell,
    plan: session.sections.flatMap(({ header, content }) =>
      header ? [header, ...content] : content
    ).join('\n'),
  };
}
