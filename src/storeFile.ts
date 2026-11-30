import { readFile } from 'node:fs/promises';

/**
 * A store's file is there and cannot be used (tasks, decisions, ideas): Bulbboard does not start, and nothing
 * was written over it. The same rule as GuardrailStoreError (src/guardrails.ts): a list that loaded empty would
 * be saved empty at the next change and the file with the real list lost.
 */
export class StoreFileError extends Error {
  constructor(file: string, what: string, why: string) {
    super(
      `${file} cannot be read as the list of ${what} (${why.replace(/\s+/g, ' ').slice(0, 200)}). Bulbboard did not start, and nothing was written over it. ` +
        `Fix the file by hand or put a copy back, and start Bulbboard again; delete it only to start with an empty list.`,
    );
    this.name = 'StoreFileError';
  }
}

/**
 * The JSON object a store keeps in `file`, with a list under `key`; null when the file is not there (a first
 * start). One that is there and cannot be read, parsed, or is no such object throws a StoreFileError.
 */
export async function readStoreObject(file: string, what: string, key: string): Promise<Record<string, unknown> | null> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new StoreFileError(file, what, (err as Error).message);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new StoreFileError(file, what, (err as Error).message);
  }
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as Record<string, unknown>)[key])) throw new StoreFileError(file, what, `it holds JSON without a "${key}" list`);
  return parsed as Record<string, unknown>;
}
