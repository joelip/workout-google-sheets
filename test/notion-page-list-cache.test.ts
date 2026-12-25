import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileOlderPagesCache } from '../src/notion-page-list-cache';
import { NotionWorkoutPageClient } from '../src/notion-workout-pages';

const CONFIG = { notion: { token: 'fake', parentPageId: 'parent' } };
let directory: string;
let path: string;
let blocks: string[];
let requests: (string | null)[];
let fetchSpy: ReturnType<typeof spyOn>;

// Three blocks per response stands in for Notion's 100.
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'wgs-older-pages-'));
  path = join(directory, 'state', 'older-pages.json');
  blocks = Array.from({ length: 8 }, (_, index) => `page-${index}`);
  requests = [];
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL) => {
    const cursor = new URL(String(input)).searchParams.get('start_cursor');
    requests.push(cursor);
    const start = cursor ? blocks.indexOf(cursor) : 0;
    if (start < 0) {
      return Response.json(
        { object: 'error', status: 400, code: 'validation_error', message: 'bad cursor' },
        { status: 400 }
      );
    }
    const next = blocks[start + 3] ?? null;
    return Response.json({
      object: 'list',
      results: blocks.slice(start, start + 3).map(id => ({
        object: 'block', id, type: 'child_page', child_page: { title: id },
        created_time: 'created', last_edited_time: 'edited',
      })),
      has_more: next !== null,
      next_cursor: next,
    });
  }) as unknown as typeof fetch);
});

afterEach(() => {
  fetchSpy.mockRestore();
  rmSync(directory, { recursive: true, force: true });
});

const client = (now?: () => number) =>
  new NotionWorkoutPageClient(CONFIG, new FileOlderPagesCache(path, now));

describe('listRecentNestedPages', () => {
  test('reads only the newest pages the second time and still returns every page', async () => {
    const first = await client().listRecentNestedPages();
    expect(requests).toEqual([null, 'page-3', 'page-6']);
    expect(statSync(path).mode & 0o777).toBe(0o600);

    requests = [];
    blocks.push('page-8', 'page-9');
    const second = await client().listRecentNestedPages();

    expect(first.map(page => page.id)).toEqual(blocks.slice(0, 8));
    expect(second.map(page => page.id)).toEqual(blocks);
    expect(requests).toEqual(['page-3', 'page-6', 'page-9']);
  });

  test('lists everything again after a day, or when the resume block is gone', async () => {
    await client().listRecentNestedPages();
    requests = [];
    await client(() => Date.now() + 25 * 60 * 60 * 1_000).listRecentNestedPages();
    expect(requests[0]).toBeNull();

    requests = [];
    blocks.splice(3, 1);
    const pages = await client().listRecentNestedPages();
    expect(requests.slice(0, 2)).toEqual(['page-3', null]);
    expect(pages.map(page => page.id)).toEqual(blocks);
  });

  test('checks the full live list before reporting a page missing', async () => {
    await client().listRecentNestedPages();
    blocks[0] = 'renamed';
    expect(await client().findRecentNestedPage('renamed')).toBe('renamed');
  });

  test('refresh reads the full list and replaces the saved one', async () => {
    await client().listRecentNestedPages();
    blocks[0] = 'renamed';
    requests = [];
    const refreshed = await client().listRecentNestedPages({ refresh: true });
    expect(requests[0]).toBeNull();
    expect(refreshed[0]!.id).toBe('renamed');

    requests = [];
    const next = await client().listRecentNestedPages();
    expect(requests).toEqual(['page-3', 'page-6']);
    expect(next[0]!.id).toBe('renamed');
  });

  test('never uses the saved list for full listings', async () => {
    await client().listNestedPages();
    requests = [];
    await client().listNestedPages();
    expect(requests).toEqual([null, 'page-3', 'page-6']);
  });
});
