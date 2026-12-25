import { createHash } from 'node:crypto';
import { formatWorkoutISODate, loadWorkoutPagesConfig, NotionWorkoutPageClient } from '../notion-workout-pages';
import { createWorkoutContentHash, WorkoutHistoryStore } from '../workout-history';
import type { BlockWithDepth } from '../post-workout-rendering';

interface Entry {
  movement: string;
  text: string;
  sourceDate: string;
  sourceId?: string;
  evidence: string[];
}

export function blockText(block: BlockWithDepth): string {
  const value = (block as unknown as Record<string, { rich_text?: { plain_text: string }[] }>)[block.type];
  return value?.rich_text?.map((item) => item.plain_text).join('') ?? '';
}

export function verifyPreviousResults(before: BlockWithDepth[], after: BlockWithDepth[], additions: { id: string; anchorId: string; text: string }[]): void {
  const newIds = new Set(additions.map((item) => item.id));
  if (after.length !== before.length + additions.length) throw new Error('Unexpected block count after insertion');
  if (createWorkoutContentHash(before) !== createWorkoutContentHash(after.filter((block) => !newIds.has(block.id)))) {
    throw new Error('Existing page content changed; manual review required');
  }
  for (const item of additions) {
    const index = after.findIndex((block) => block.id === item.anchorId);
    const block = after[index + 1];
    if (index < 0 || block?.id !== item.id || block.type !== 'bulleted_list_item' || blockText(block) !== item.text) {
      throw new Error('Previous-result bullet content or position could not be verified');
    }
  }
}

export async function runPreviousResults(options: { date?: string; previousResults?: string; state?: string; apply?: boolean; planHash?: string }): Promise<void> {
  if (!options.date || !options.previousResults) throw new Error('Date and previous-results file are required');
  const date = formatWorkoutISODate(options.date);
  const entries: Entry[] = await Bun.file(options.previousResults).json();
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('Expected a nonempty array of reviewed results');
  const store = new WorkoutHistoryStore(options.state, { readOnly: !options.apply });
  try {
    const target = store.getPageByWorkoutDate(date);
    if (!target) throw new Error('Target is missing from history; refresh first');
    const edits = entries.map((entry) => {
      if (typeof entry.text !== 'string' || !entry.text.startsWith('Previous: ') || /[()\n\r]/.test(entry.text) || entry.text.length > 2000) {
        throw new Error('Use a single Previous: bullet without parentheses');
      }
      const anchors = target.rawBlocks.filter((block) => blockText(block) === entry.movement);
      if (anchors.length !== 1 || anchors[0]!.depth !== 0) throw new Error('Movement must match exactly one top-level block');
      const anchor = anchors[0]!;
      const index = target.rawBlocks.findIndex((block) => block.id === anchor.id);
      const following = target.rawBlocks.slice(index + 1);
      for (const block of following) {
        if (/^[A-Z]\d?\./.test(blockText(block)) || block.type.startsWith('heading')) break;
        if (/^Previous\b/i.test(blockText(block))) throw new Error('Existing previous result found; review it instead of duplicating');
      }
      const sourceDate = formatWorkoutISODate(entry.sourceDate);
      const source = entry.sourceId ? store.getPage(entry.sourceId) : store.getPageByWorkoutDate(sourceDate);
      if (!source || source.workoutDate !== sourceDate || sourceDate >= date ||
          !Array.isArray(entry.evidence) || entry.evidence.length === 0) {
        throw new Error('A preceding source with exact evidence is required');
      }
      for (const text of entry.evidence) {
        if (typeof text !== 'string' || !text.trim() || !source.rawBlocks.some((block) => blockText(block) === text)) {
          throw new Error(`Source evidence missing on ${source.title}`);
        }
      }
      return { ...entry, anchorId: anchor.id, sourceId: source.id, sourceHash: source.contentHash };
    });
    if (new Set(edits.map((edit) => edit.anchorId)).size !== edits.length) throw new Error('Duplicate target movements');
    const plan = { pageId: target.id, date, contentHash: target.contentHash, lastEditedTime: target.lastEditedTime, edits };
    const planHash = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
    if (!options.apply) {
      console.log(JSON.stringify({ mode: 'preview', plan, planHash }, null, 2));
      return;
    }
    if (options.planHash !== planHash) throw new Error('Plan hash mismatch; review a fresh preview');
    const client = new NotionWorkoutPageClient(await loadWorkoutPagesConfig());
    const page = await client.getNestedPage(target.id);
    const before = await client.extractPageContent(target.id);
    if (page?.lastEditedTime !== target.lastEditedTime || createWorkoutContentHash(before) !== target.contentHash) {
      throw new Error('Target changed after preview; refresh and review again');
    }
    const additions: { id: string; anchorId: string; text: string }[] = [];
    try {
      for (const edit of edits) {
        const id = await client.insertPreviousResult(target.id, edit.anchorId, edit.text);
        additions.push({ id, anchorId: edit.anchorId, text: edit.text });
      }
      // Read the edit time before the content so a concurrent edit is refetched by the next sync.
      const refreshed = await client.getNestedPage(target.id);
      const after = await client.extractPageContent(target.id);
      verifyPreviousResults(before, after, additions);
      if (!refreshed) throw new Error('Updated page missing');
      store.upsertPage({ page: refreshed, workoutDate: date, rawBlocks: after, syncedAt: new Date().toISOString() });
      console.log(JSON.stringify({ mode: 'apply', verifiedBullets: additions.length, planHash }, null, 2));
    } catch (error) {
      throw new Error(`Stopped after ${additions.length} confirmed insertions. Inspect Notion before retrying: ${error}`);
    }
  } finally {
    store.close();
  }
}
