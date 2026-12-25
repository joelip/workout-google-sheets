import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runResolveReferences } from '../src/commands/resolve-references';
import { NotionWorkoutPageClient } from '../src/notion-workout-pages';
import type { BlockWithDepth } from '../src/post-workout-rendering';
import { WorkoutHistoryStore } from '../src/workout-history';

const PARENT_ID = '00000000-0000-4000-8000-00000000aaaa';
const TARGET_ID = '00000000-0000-4000-8000-00000000bbbb';
const EDITED = '2026-08-28T10:00:00.000Z';
const EDITED_AFTER_APPLY = '2026-08-28T10:05:00.000Z';
const MOVEMENT = 'A. Example Movement: 3 x 8 reps';
const PACE_TARGET = '2 Minute Bike Erg @ 7 minute pace';

type FakeBlock = Record<string, unknown> & { id: string; type: string };

let directory: string;
let originalDirectory: string;
let page: FakeBlock;
let blocks: FakeBlock[];
let requests: string[];
let onRequest: (request: string) => void;
let spies: Array<{ mockRestore(): void }>;
let output: string[];

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'wgs-apply-test-'));
  originalDirectory = process.cwd();
  await Bun.write(join(directory, 'config.json'), JSON.stringify({
    // The configured ID commonly has no dashes, while the API returns dashes.
    notion: { token: 'fake', parentPageId: PARENT_ID.replace(/-/g, '') },
  }));
  process.chdir(directory);
  page = {
    ...textBlock(TARGET_ID, 'child_page', ''),
    child_page: { title: '8/28/2026' },
    parent: { type: 'page_id', page_id: PARENT_ID },
  };
  blocks = [
    textBlock('movement', 'paragraph', MOVEMENT),
    textBlock('pace', 'paragraph', PACE_TARGET),
  ];
  requests = [];
  output = [];
  onRequest = () => {};
  spies = [
    spyOn(globalThis, 'fetch').mockImplementation(fakeNotion as unknown as typeof fetch),
    spyOn(console, 'log').mockImplementation((value) => output.push(String(value))),
    spyOn(console, 'warn').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  process.chdir(originalDirectory);
  rmSync(directory, { recursive: true, force: true });
});

describe('getNestedPage', () => {
  const client = () => new NotionWorkoutPageClient({ notion: { token: 'fake', parentPageId: PARENT_ID } });

  test('returns the same metadata as listing the parent page', async () => {
    const single = await client().getNestedPage(TARGET_ID);
    expect(single).toEqual({
      id: TARGET_ID, title: '8/28/2026', createdTime: EDITED, lastEditedTime: EDITED,
    });
    expect(await client().listNestedPages()).toEqual([single!]);
  });

  test('treats trashed, archived, moved, non-page and deleted targets as missing', async () => {
    const original = page;
    for (const change of [
      { in_trash: true },
      { archived: true },
      { parent: { type: 'page_id', page_id: 'elsewhere' } },
      { parent: { type: 'workspace', workspace: true } },
      { type: 'paragraph' },
    ]) {
      page = { ...original, ...change } as FakeBlock;
      expect(await client().getNestedPage(TARGET_ID)).toBeNull();
    }
    expect(await client().getNestedPage('deleted')).toBeNull();
  }, 10_000);

  test('does not hide other API failures as a missing page', async () => {
    await expect(client().getNestedPage('unauthorized')).rejects.toMatchObject({ code: 'unauthorized' });
  });
});

describe('applying to one Notion page', () => {
  test('inserts previous results without listing the parent page', async () => {
    const options = await previousResultsOptions();

    await runResolveReferences(options);

    expect(JSON.parse(output.at(-1)!)).toMatchObject({ mode: 'apply', verifiedBullets: 1 });
    expect(requests).toEqual([
      `GET ${TARGET_ID}`, `GET ${TARGET_ID}/children`,
      `PATCH ${TARGET_ID}/children`,
      `GET ${TARGET_ID}`, `GET ${TARGET_ID}/children`,
    ]);
    expect(cachedTarget()).toMatchObject({ lastEditedTime: EDITED_AFTER_APPLY });
    expect(cachedTarget().rawBlocks).toHaveLength(3);
  });

  test('replaces pace references without listing the parent page', async () => {
    const options = await paceOptions();

    await runResolveReferences(options);

    expect(JSON.parse(output.at(-1)!)).toMatchObject({ mode: 'apply', appliedEdits: 1 });
    expect(requests).toEqual([
      `GET ${TARGET_ID}`, `GET ${TARGET_ID}/children`,
      'PATCH pace',
      `GET ${TARGET_ID}`, `GET ${TARGET_ID}/children`,
    ]);
    expect(cachedTarget()).toMatchObject({ lastEditedTime: EDITED_AFTER_APPLY });
  });

  test('refuses to write when the live page changed after the preview', async () => {
    const changes: Array<() => void> = [
      () => { page = { ...page, last_edited_time: EDITED_AFTER_APPLY }; },
      () => { blocks = [textBlock('movement', 'paragraph', 'Changed'), textBlock('pace', 'paragraph', 'Changed')]; },
      () => { page = { ...page, in_trash: true }; },
    ];
    for (const makeOptions of [previousResultsOptions, paceOptions]) {
      for (const change of changes) {
        const [savedPage, savedBlocks] = [page, blocks];
        const options = await makeOptions();
        change();
        await expect(runResolveReferences(options)).rejects.toThrow(/changed after|missing/);
        [page, blocks] = [savedPage, savedBlocks];
      }
    }
    expect(requests.filter((request) => request.startsWith('PATCH'))).toEqual([]);
  }, 10_000);

  test('leaves an edit made during verification for the next sync to refetch', async () => {
    const options = await previousResultsOptions();
    onRequest = (request) => {
      // A person edits between the last metadata read and the final content read.
      if (requests.length === 5 && request === `GET ${TARGET_ID}/children`) {
        page = { ...page, last_edited_time: '2026-08-28T10:09:00.000Z' };
      }
    };

    await runResolveReferences(options);

    expect(cachedTarget().lastEditedTime).not.toBe(page.last_edited_time as string);
  });
});

async function previousResultsOptions() {
  const previousResults = join(directory, 'results.json');
  await Bun.write(previousResults, JSON.stringify([{
    movement: MOVEMENT,
    text: 'Previous: 10 lb; 3 × 8 reps on 8/16/2026.',
    sourceDate: '2026-08-16',
    evidence: ['7min pace: 2:03'],
  }]));
  return reviewedOptions({ previousResults });
}

function paceOptions() {
  return reviewedOptions({});
}

async function reviewedOptions(extra: { previousResults?: string }) {
  const state = join(directory, 'history.sqlite');
  const store = new WorkoutHistoryStore(state);
  const nested = (id: string, title: string) => ({
    id, title, createdTime: EDITED, lastEditedTime: EDITED,
  });
  store.upsertPage({
    page: nested('source', '8/16/2026'),
    workoutDate: '2026-08-16',
    rawBlocks: withDepth([
      textBlock('source-context', 'paragraph', '3 Minute Bike Erg'),
      textBlock('source-pace', 'bulleted_list_item', '7min pace: 2:03'),
    ]),
    syncedAt: 'sync',
  });
  store.upsertPage({
    page: nested(TARGET_ID, '8/28/2026'),
    workoutDate: '2026-08-28',
    rawBlocks: withDepth(blocks),
    syncedAt: 'sync',
  });
  store.close();
  const options = { date: '2026-08-28', state, json: true, ...extra };
  await runResolveReferences(options);
  const preview = JSON.parse(output.at(-1)!);
  return { ...options, apply: true, planHash: (preview.planHash ?? preview.plan.planHash) as string };
}

function cachedTarget() {
  const store = new WorkoutHistoryStore(join(directory, 'history.sqlite'), { readOnly: true });
  try {
    return store.getPage(TARGET_ID)!;
  } finally {
    store.close();
  }
}

async function fakeNotion(input: string, init: { method: string; body?: string }): Promise<Response> {
  const path = new URL(input).pathname.replace('/v1/blocks/', '');
  const request = `${init.method} ${path}`;
  requests.push(request);
  onRequest(request);

  if (init.method === 'PATCH') {
    page = { ...page, last_edited_time: EDITED_AFTER_APPLY };
    const body = JSON.parse(init.body!);
    if (path === `${TARGET_ID}/children`) {
      const added = textBlock('added', 'bulleted_list_item', body.children[0].bulleted_list_item.rich_text[0].text.content);
      const index = blocks.findIndex((block) => block.id === body.after);
      blocks = blocks.toSpliced(index + 1, 0, added);
      return Response.json({ object: 'list', results: [added] });
    }
    const updated = textBlock(path, 'paragraph', body.paragraph.rich_text[0].text.content);
    blocks = blocks.map((block) => block.id === path ? updated : block);
    return Response.json(updated);
  }
  if (path === TARGET_ID) return Response.json(page);
  if (path === `${TARGET_ID}/children`) return list(blocks);
  if (path.replace(/-/g, '') === `${PARENT_ID}/children`.replace(/-/g, '')) return list([page]);
  return path === 'unauthorized'
    ? Response.json({ object: 'error', status: 401, code: 'unauthorized', message: 'no' }, { status: 401 })
    : Response.json({ object: 'error', status: 404, code: 'object_not_found', message: 'no' }, { status: 404 });
}

function list(results: FakeBlock[]): Response {
  return Response.json({ object: 'list', results, has_more: false, next_cursor: null });
}

function withDepth(values: FakeBlock[]): BlockWithDepth[] {
  return values.map((block) => ({ ...block, depth: 0 })) as unknown as BlockWithDepth[];
}

function textBlock(id: string, type: string, text: string): FakeBlock {
  return {
    object: 'block',
    id,
    type,
    parent: { type: 'page_id', page_id: TARGET_ID },
    has_children: false,
    archived: false,
    in_trash: false,
    created_time: EDITED,
    last_edited_time: EDITED,
    [type]: {
      rich_text: [{
        type: 'text',
        plain_text: text,
        text: { content: text, link: null },
        annotations: {
          bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default',
        },
      }],
    },
  };
}
