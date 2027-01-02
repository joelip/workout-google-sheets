import fs from 'fs/promises';
import {
  APIErrorCode,
  APIResponseError,
  Client,
  isFullBlock,
} from '@notionhq/client';
import type { BlockObjectResponse } from '@notionhq/client';
import type { R2Config } from './r2';
import type { BlockWithDepth } from './post-workout-rendering';
import { fail } from './command-runtime';
import { FileOlderPagesCache } from './notion-page-list-cache';
import type { OlderPagesCache } from './notion-page-list-cache';

// Notion allows an average of three requests per second. Spacing request starts, rather than
// pausing after each response, keeps reads under that limit without adding to their latency.
const READ_START_INTERVAL_MS = 350;

export interface WorkoutPagesConfig {
  notion: {
    token: string;
    parentPageId: string;
  };
  r2?: R2Config;
  defaults?: {
    sheetOwner?: string;
    sheetTitle?: string;
  };
}

export interface NestedWorkoutPage {
  id: string;
  title: string;
  createdTime: string;
  lastEditedTime: string;
}

export async function loadWorkoutPagesConfig(
  configPath: string = 'config.json'
): Promise<WorkoutPagesConfig> {
  const configContent = await fs.readFile(configPath, 'utf8');
  return JSON.parse(configContent);
}

export function parseWorkoutDateInput(dateInput: string): ParsedWorkoutDate | null {
  return parseWorkoutDate(dateInput.trim());
}

export function formatWorkoutISODate(dateInput: string): string {
  const parsedDate = parseWorkoutDateInput(dateInput);

  if (!parsedDate) {
    fail(
      `Invalid workout date "${dateInput}". Use YYYY-MM-DD or M/D/YYYY (for example, 2026-01-27 or 1/27/2026).`
    );
  }

  return [
    String(parsedDate.year).padStart(4, '0'),
    String(parsedDate.month).padStart(2, '0'),
    String(parsedDate.day).padStart(2, '0'),
  ].join('-');
}

export function formatWorkoutDatePageTitle(dateInput: string): string {
  const trimmed = dateInput.trim();
  const parsedDate = parseWorkoutDateInput(trimmed);

  if (!parsedDate) {
    fail(
      `Invalid workout date "${dateInput}". Use YYYY-MM-DD or M/D/YYYY (for example, 2026-01-27 or 1/27/2026).`
    );
  }

  return `${parsedDate.month}/${parsedDate.day}/${parsedDate.year}`;
}

export function formatWorkoutDatePageTitleFromDate(date: Date): string {
    return `${date.getMonth() + 1}/${date.getDate()}/${date.getFullYear()}`;
}

export class NotionWorkoutPageClient {
  private notion: Client;
  private parentPageId: string;
  private nextReadRequestAt = 0;

  constructor(
    config: WorkoutPagesConfig,
    private readonly olderPages: OlderPagesCache = new FileOlderPagesCache()
  ) {
    this.notion = new Client({
      auth: config.notion.token,
    });
    this.parentPageId = config.notion.parentPageId;
  }

  async findNestedPage(pageTitle: string): Promise<string | null> {
    const pages = await this.listNestedPages();
    const page = pages.find((nestedPage) => nestedPage.title === pageTitle);
    return page?.id ?? null;
  }

  /** Like findNestedPage, for reads. Checks the full live list before reporting a page missing. */
  async findRecentNestedPage(
    pageTitle: string,
    options: { refresh?: boolean } = {}
  ): Promise<string | null> {
    if (options.refresh) {
      return this.findNestedPage(pageTitle);
    }
    const pages = await this.listRecentNestedPages();
    const page = pages.find((nestedPage) => nestedPage.title === pageTitle);
    return page?.id ?? this.findNestedPage(pageTitle);
  }

  async listNestedPages(): Promise<NestedWorkoutPage[]> {
    const { chunks, pages } = await this.walkNestedPages();
    // Keep the last two requests' worth of blocks live. New workouts are added at the end.
    const live = chunks.at(-2);
    if (live?.cursor) {
      this.olderPages.save({
        parentPageId: this.parentPageId,
        savedAt: Date.now(),
        resumeCursor: live.cursor,
        pages: pages.slice(0, live.firstPage),
      });
    }
    return pages;
  }

  /**
   * Lists every page, but reads only the newest ones from Notion when the older ones were listed
   * in the last day, unless refresh is set. Use listNestedPages when old titles, edit times or deletions must be current.
   */
  async listRecentNestedPages(options: { refresh?: boolean } = {}): Promise<NestedWorkoutPage[]> {
    const older = options.refresh ? null : this.olderPages.load(this.parentPageId);
    if (older) {
      try {
        const { pages } = await this.walkNestedPages(older.resumeCursor);
        const live = new Set(pages.map((page) => page.id));
        return [...older.pages.filter((page) => !live.has(page.id)), ...pages];
      } catch (error) {
        // The block the list resumes from may have been deleted.
        if (
          !APIResponseError.isAPIResponseError(error)
          || (error.code !== APIErrorCode.ValidationError && error.code !== APIErrorCode.ObjectNotFound)
        ) {
          throw error;
        }
      }
    }
    return this.listNestedPages();
  }

  private async walkNestedPages(startCursor?: string): Promise<{
    chunks: { cursor: string | undefined; firstPage: number }[];
    pages: NestedWorkoutPage[];
  }> {
    const chunks: { cursor: string | undefined; firstPage: number }[] = [];
    const pages: NestedWorkoutPage[] = [];
    let hasMore = true;
    let nextCursor = startCursor;

    while (hasMore) {
      chunks.push({ cursor: nextCursor, firstPage: pages.length });
      const response = await this.scheduleRead(() =>
        this.notion.blocks.children.list({
          block_id: this.parentPageId,
          page_size: 100,
          start_cursor: nextCursor,
        })
      );

      for (const block of response.results) {
        if (!isFullBlock(block)) {
          continue;
        }

        if (block.type === 'child_page') {
          pages.push({
            id: block.id,
            title: block.child_page.title,
            createdTime: block.created_time,
            lastEditedTime: block.last_edited_time,
          });
        }
      }

      hasMore = response.has_more;
      nextCursor = response.next_cursor || undefined;
    }

    return { chunks, pages };
  }

  /**
   * Reads one workout page's metadata without paginating the whole parent page.
   * Returns null when the page is gone, trashed, or no longer directly under the parent,
   * the same cases in which listNestedPages would not include it.
   */
  async getNestedPage(pageId: string): Promise<NestedWorkoutPage | null> {
    let block;
    try {
      block = await this.scheduleRead(() => this.notion.blocks.retrieve({ block_id: pageId }));
    } catch (error) {
      if (APIResponseError.isAPIResponseError(error) && error.code === APIErrorCode.ObjectNotFound) {
        return null;
      }
      throw error;
    }

    if (
      !isFullBlock(block)
      || block.type !== 'child_page'
      || block.in_trash
      || block.archived
      || block.parent.type !== 'page_id'
      || compactId(block.parent.page_id) !== compactId(this.parentPageId)
    ) {
      return null;
    }

    return {
      id: block.id,
      title: block.child_page.title,
      createdTime: block.created_time,
      lastEditedTime: block.last_edited_time,
    };
  }

  async extractPageContent(pageId: string): Promise<BlockWithDepth[]> {
    return this.extractDescendants(pageId, 0);
  }

  async updateParagraphText(blockId: string, text: string): Promise<void> {
    await this.notion.blocks.update({
      block_id: blockId,
      paragraph: {
        rich_text: [{
          type: 'text',
          text: { content: text },
        }],
      },
    });
  }

  async insertPreviousResult(pageId: string, after: string, text: string): Promise<string> {
    const response = await this.notion.blocks.children.append({
      block_id: pageId,
      after,
      children: [{ object: 'block', type: 'bulleted_list_item', bulleted_list_item: {
        rich_text: [{ type: 'text', text: { content: text } }],
      } }],
    });
    const block = response.results[0];
    if (!block?.id) throw new Error('Insertion returned no block ID; inspect Notion before retrying');
    return block.id;
  }

  private async listChildren(blockId: string): Promise<BlockObjectResponse[]> {
    const children: BlockObjectResponse[] = [];
    let hasMore = true;
    let nextCursor: string | undefined;

    while (hasMore) {
      const response = await this.scheduleRead(() =>
        this.notion.blocks.children.list({
          block_id: blockId,
          page_size: 100,
          start_cursor: nextCursor,
        })
      );

      for (const block of response.results) {
        if (isFullBlock(block)) {
          children.push(block);
        }
      }

      hasMore = response.has_more;
      nextCursor = response.next_cursor || undefined;
    }

    return children;
  }

  private async extractDescendants(blockId: string, depth: number): Promise<BlockWithDepth[]> {
    const descendants: BlockWithDepth[] = [];
    const children = await this.listChildren(blockId);

    for (const child of children) {
      descendants.push({
        ...child,
        depth,
      });

      if (child.has_children) {
        const childDescendants = await this.extractDescendants(child.id, depth + 1);
        descendants.push(...childDescendants);
      }
    }

    return descendants;
  }

  private scheduleRead<T>(operation: () => Promise<T>): Promise<T> {
    return withNotionReadRetry(async () => {
      await this.waitForReadSlot();
      return operation();
    }, {
      // Hold back every read, not just the rejected one, until Notion accepts requests again.
      sleep: async (milliseconds) => {
        this.nextReadRequestAt = Math.max(this.nextReadRequestAt, Date.now() + milliseconds);
      },
    });
  }

  private async waitForReadSlot(): Promise<void> {
    // Recheck after sleeping because another read may have taken the slot or been rate limited.
    while (this.nextReadRequestAt > Date.now()) {
      await sleep(this.nextReadRequestAt - Date.now());
    }
    this.nextReadRequestAt = Date.now() + READ_START_INTERVAL_MS;
  }
}

export async function withNotionReadRetry<T>(
  operation: () => Promise<T>,
  options: {
    maxRetries?: number;
    sleep?: (milliseconds: number) => Promise<void>;
  } = {}
): Promise<T> {
  const maxRetries = options.maxRetries ?? 4;
  const wait = options.sleep ?? sleep;

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (
        !APIResponseError.isAPIResponseError(error)
        || error.code !== APIErrorCode.RateLimited
        || attempt >= maxRetries
      ) {
        throw error;
      }

      const retryAfterMilliseconds = readRetryAfterMilliseconds(error.headers);
      const exponentialBackoffMilliseconds = 1_000 * (2 ** attempt);
      await wait(Math.max(retryAfterMilliseconds, exponentialBackoffMilliseconds));
    }
  }
}

export interface ParsedWorkoutDate {
  year: number;
  month: number;
  day: number;
}

function parseWorkoutDate(dateInput: string): ParsedWorkoutDate | null {
  const isoMatch = dateInput.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    return validatedDate({
      year: Number(isoMatch[1]),
      month: Number(isoMatch[2]),
      day: Number(isoMatch[3]),
    });
  }

  const slashMatch = dateInput.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (slashMatch) {
    const rawYear = Number(slashMatch[3]);
    return validatedDate({
      year: rawYear < 100 ? 2000 + rawYear : rawYear,
      month: Number(slashMatch[1]),
      day: Number(slashMatch[2]),
    });
  }

  return null;
}

function validatedDate(date: ParsedWorkoutDate): ParsedWorkoutDate | null {
  const candidate = new Date(date.year, date.month - 1, date.day);

  if (
    candidate.getFullYear() !== date.year
    || candidate.getMonth() !== date.month - 1
    || candidate.getDate() !== date.day
  ) {
    return null;
  }

  return date;
}

function readRetryAfterMilliseconds(headers: unknown): number {
  if (!headers || typeof headers !== 'object' || !('get' in headers)) {
    return 0;
  }
  const get = (headers as { get?: unknown }).get;
  if (typeof get !== 'function') {
    return 0;
  }
  const rawValue = get.call(headers, 'retry-after');
  const seconds = typeof rawValue === 'string' ? Number(rawValue) : Number.NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : 0;
}

function compactId(id: string): string {
  return id.replace(/-/g, '').toLowerCase();
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
