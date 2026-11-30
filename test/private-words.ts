// Guards against personal data in what ships (the demo, the reviewer roles) without spelling any of it
// out here: the home folder of the Mac the tests run on, any /Users/<name> path but the made-up ones,
// and, when it exists, the words in test/private-words.local.txt (one per line, # for a comment). That
// file is git-ignored: each person lists their own private names there.
import { existsSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';

/** Home folders the tests and the demo make up. */
export const MADE_UP_USERS = ['ada', 'dev'];

const LOCAL = new URL('./private-words.local.txt', import.meta.url);

/** The words of the local list, or none when there is no list. */
export function localWords(file: URL | string = LOCAL): string[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim())
    .filter((line) => line.length > 0);
}

/**
 * The first private thing found in `text`, or null: this Mac's home folder, a /Users/<name> path whose
 * name is not made up, or a word of the local list (any case).
 */
export function findPrivate(text: string, options: { home?: string; words?: string[] } = {}): string | null {
  const home = options.home ?? userInfo().homedir;
  if (home.length > 1 && text.includes(home)) return home;
  for (const match of text.matchAll(/\/Users\/([A-Za-z0-9._-]+)/g)) {
    if (!MADE_UP_USERS.includes(match[1]!)) return match[0];
  }
  const lower = text.toLowerCase();
  for (const word of options.words ?? localWords()) {
    if (lower.includes(word.toLowerCase())) return word;
  }
  return null;
}
