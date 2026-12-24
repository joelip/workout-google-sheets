import type { WorkoutSheetCell } from './sheets';

interface WorkoutPage {
  date: string;
  notionPageTitle: string;
  notionUrl: string;
  text: string;
}

interface Movement {
  heading: string;
  lines: string[];
}

type WorkoutRef = Omit<WorkoutPage, 'text'>;
type Candidate = WorkoutRef & { cell: string };
type Review = WorkoutRef & { cells: string[]; reason: string; missingNotes?: string[] };

const LETTERED_MOVEMENT = /^[a-z]\d*\.\s/i;
const SECTION = /^(?:upper body|lower body|warm[ -]?up|cool[ -]?down|run|sprint|run\/walk progression|(?:mixed )?conditioning|(?:deep tier )?plyo(?: progression)?)(?:$|:)/i;
const SESSION_LABEL = /^(?:[a-z] week|week [a-z]|day \d+)$/i;

export function selectWorkoutPages<T extends { workoutDate: string; id: string }>(
  refs: T[], slots: number, week?: { startDate: string; endDate: string }
): T[] {
  const ordered = refs.filter(page => !week || (
    page.workoutDate >= week.startDate && page.workoutDate <= week.endDate
  )).sort((a, b) => a.workoutDate.localeCompare(b.workoutDate) || a.id.localeCompare(b.id));
  return week ? ordered : ordered.slice(-slots);
}

export function assessUnpostedWorkouts(
  cells: WorkoutSheetCell[], pages: WorkoutPage[], options: { matchedOnly?: boolean } = {}
): {
  candidates: Candidate[];
  needsReview: Review[];
} {
  const candidates: Candidate[] = [];
  const needsReview: Review[] = [];
  const plans = cells.map(cell => {
    const lines = workoutLines(cell.plan);
    return {
      ...cell,
      lines,
      movements: movementsIn(lines).filter(movement =>
        LETTERED_MOVEMENT.test(movement.heading) || movement.lines.some(isSubstantiveLine)
      ),
    };
  });

  const matches = pages.map(({ text, ...page }) => {
    const lines = workoutLines(text);
    const movements = movementsIn(lines);
    const labels = lines.filter(line => SESSION_LABEL.test(line));
    const matchingPlans = plans.flatMap(plan => {
      if (!plan.movements.length || (labels.length && plan.lines.some(line =>
        SESSION_LABEL.test(line) && !labels.includes(line)
      ))) {
        return [];
      }
      const matchingMovements = matchMovements(plan.movements, movements);
      return matchingMovements ? [{ plan, movements: matchingMovements }] : [];
    });
    return { page, matchingPlans };
  });

  for (const { page, matchingPlans } of matches) {
    const [match] = matchingPlans;
    const matchingCells = matchingPlans.map(({ plan }) => plan.cell);
    if (!match) {
      if (!options.matchedOnly) {
        needsReview.push({ ...page, cells: [], reason: 'No matching workout in the sheet range' });
      }
      continue;
    }
    if (matchingPlans.length > 1 || matches.some(other =>
      other.page !== page && other.matchingPlans.some(({ plan }) => plan.cell === match.plan.cell)
    )) {
      needsReview.push({ ...page, cells: matchingCells, reason: 'Ambiguous workout-to-cell match' });
      continue;
    }

    const { plan, movements } = match;
    const plannedLines = new Set(plan.lines);
    const notes = movements.map(({ lines }) =>
      lines.filter(line => !plannedLines.has(line) && isSubstantiveLine(line))
    );
    const allNotes = new Set(notes.flat());
    const movementHeadings = new Set(movements.map(({ heading }) => heading));
    if (plan.commentThreads.some(posts => {
      const lines = new Set(workoutLines(posts.join('\n')));
      const headingCount = [...lines].filter(line => movementHeadings.has(line)).length;
      const noteCount = [...lines].filter(line => allNotes.has(line)).length;
      return headingCount >= 2 || (headingCount > 0 && noteCount > 0) || noteCount >= 2;
    })) {
      continue;
    }

    const missingNotes = movements.filter((_, index) => !notes[index]?.length)
      .map(({ heading }) => heading);
    if (missingNotes.length) {
      needsReview.push({
        ...page,
        cells: matchingCells,
        reason: 'Some movements may still need notes',
        missingNotes,
      });
      continue;
    }

    candidates.push({ ...page, cell: plan.cell });
  }

  return { candidates, needsReview };
}

function workoutLines(text: string): string[] {
  return text.split('\n')
    .map(line => line.trim()
      .replace(/^(?:#{1,6}\s+|-\s+|\d+\.\s+)/, '')
      .normalize('NFKC')
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[–—]/g, '-')
      .replace(/\s+/g, ' ')
      .toLowerCase())
    .filter(Boolean);
}

function movementsIn(lines: string[]): Movement[] {
  const movements: Movement[] = [];
  let current: Movement | undefined;
  for (const line of lines) {
    if (LETTERED_MOVEMENT.test(line) || SECTION.test(line)) {
      current = { heading: line, lines: [] };
      movements.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return movements;
}

function matchMovements(plan: Movement[], page: Movement[]): Movement[] | null {
  const matched: Movement[] = [];
  let nextIndex = 0;
  for (const movement of plan) {
    const index = page.findIndex((actual, index) =>
      index >= nextIndex
      && actual.heading === movement.heading
      && (LETTERED_MOVEMENT.test(movement.heading)
        || movement.lines.some(line => isSubstantiveLine(line) && actual.lines.includes(line)))
    );
    const actual = page[index];
    if (!actual) {
      return null;
    }
    matched.push(actual);
    nextIndex = index + 1;
  }
  return matched;
}

function isSubstantiveLine(line: string): boolean {
  return /[\p{L}\p{N}]/u.test(line)
    && !/^(?:\*|https?:\/\/|www\.|previous(?: result)?\s*:|image(?:\s|:)|tbd\b|todo\b)/i.test(line)
    && !line.endsWith(':')
    && !SESSION_LABEL.test(line);
}
