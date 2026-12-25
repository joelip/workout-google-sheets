import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { NestedWorkoutPage } from './notion-workout-pages';

const MAX_AGE_MS = 24 * 60 * 60 * 1_000;

/** The older part of the workout page list, and the block where the live part starts. */
export interface OlderPages {
  parentPageId: string;
  savedAt: number;
  resumeCursor: string;
  pages: NestedWorkoutPage[];
}

export interface OlderPagesCache {
  load(parentPageId: string): OlderPages | null;
  save(older: OlderPages): void;
}

export class FileOlderPagesCache implements OlderPagesCache {
  constructor(
    private readonly path = join(homedir(), '.codex/state/workout-google-sheets/older-pages.json'),
    private readonly now: () => number = Date.now
  ) {}

  load(parentPageId: string): OlderPages | null {
    try {
      const older = JSON.parse(readFileSync(this.path, 'utf8')) as OlderPages;
      const age = this.now() - older.savedAt;
      const usable = older.parentPageId === parentPageId
        && age >= 0 && age < MAX_AGE_MS
        && typeof older.resumeCursor === 'string'
        && Array.isArray(older.pages);
      return usable ? older : null;
    } catch {
      return null;
    }
  }

  // The list is only a shortcut, so a command must not fail because it could not be saved.
  save(older: OlderPages): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      const temporary = `${this.path}.${process.pid}`;
      writeFileSync(temporary, JSON.stringify(older), { mode: 0o600 });
      chmodSync(temporary, 0o600);
      renameSync(temporary, this.path);
    } catch {}
  }
}
