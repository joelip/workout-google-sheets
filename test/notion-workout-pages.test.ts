import { describe, expect, spyOn, test } from 'bun:test';
import { APIErrorCode, APIResponseError } from '@notionhq/client';
import { NotionWorkoutPageClient, withNotionReadRetry } from '../src/notion-workout-pages';

describe('withNotionReadRetry', () => {
  test('retries a rate-limited read using the larger server or exponential delay', async () => {
    let attempts = 0;
    const delays: number[] = [];

    const result = await withNotionReadRetry(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw rateLimitedError('3');
      }
      return 'ok';
    }, {
      sleep: async (milliseconds) => { delays.push(milliseconds); },
    });

    expect(result).toBe('ok');
    expect(attempts).toBe(2);
    expect(delays).toEqual([3_000]);
  });

  test('stops after the configured retry limit', async () => {
    let attempts = 0;

    await expect(withNotionReadRetry(async () => {
      attempts += 1;
      throw rateLimitedError();
    }, {
      maxRetries: 2,
      sleep: async () => {},
    })).rejects.toMatchObject({ code: APIErrorCode.RateLimited });
    expect(attempts).toBe(3);
  });

  test('does not retry non-rate-limit failures', async () => {
    const error = new Error('boom');
    let attempts = 0;

    await expect(withNotionReadRetry(async () => {
      attempts += 1;
      throw error;
    }, {
      sleep: async () => {},
    })).rejects.toBe(error);
    expect(attempts).toBe(1);
  });
});

describe('NotionWorkoutPageClient read pacing', () => {
  test('spaces request starts instead of pausing after each response', async () => {
    const { starts } = await readConcurrently(4, async () => {
      await Bun.sleep(300);
      return emptyList();
    });

    expect(starts).toHaveLength(4);
    for (let index = 1; index < starts.length; index += 1) {
      const gap = starts[index]! - starts[index - 1]!;
      expect(gap).toBeGreaterThanOrEqual(345);
      // The previous behavior was at least 650 ms: the 300 ms response plus a 350 ms pause.
      expect(gap).toBeLessThan(600);
    }
  });

  test('pauses every read while Notion rate limits one of them', async () => {
    const { starts, results } = await readConcurrently(3, async (call) => call === 1
      ? Response.json(
        { object: 'error', status: 429, code: 'rate_limited', message: 'slow down' },
        { status: 429, headers: { 'retry-after': '1' } }
      )
      : emptyList());

    expect(results).toEqual([[], [], []]);
    expect(starts).toHaveLength(4);
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(995);
    expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(345);
    expect(starts[3]! - starts[2]!).toBeGreaterThanOrEqual(345);
  });
});

async function readConcurrently(count: number, respond: (call: number) => Promise<Response>) {
  const starts: number[] = [];
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => {
    starts.push(performance.now());
    return respond(starts.length);
  }) as unknown as typeof fetch);
  const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const client = new NotionWorkoutPageClient({ notion: { token: 'fake', parentPageId: 'parent' } });
    const results = await Promise.all(
      Array.from({ length: count }, (_, index) => client.extractPageContent(`page-${index}`))
    );
    return { starts, results };
  } finally {
    fetchSpy.mockRestore();
    warnSpy.mockRestore();
  }
}

function emptyList(): Response {
  return Response.json({ object: 'list', results: [], has_more: false, next_cursor: null });
}

function rateLimitedError(retryAfter?: string): APIResponseError {
  const headers = new Headers();
  if (retryAfter) {
    headers.set('retry-after', retryAfter);
  }
  return new APIResponseError({
    code: APIErrorCode.RateLimited,
    status: 429,
    message: 'rate limited',
    headers,
    rawBodyText: '{}',
  });
}
