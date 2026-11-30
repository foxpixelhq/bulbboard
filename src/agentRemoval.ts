import { randomBytes } from 'node:crypto';
import { link, lstat, mkdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ListedSource } from './agentMatrix.ts';
import { type Removal, diskProblem } from './agentOrigin.ts';

/**
 * Deleting an agent or skill from the Agents section: never rm, always a move into the archive
 * (~/.config/bulbboard/archive/agents-and-skills/<when>-<kind>-<name>-<random>/), with a restore.json
 * beside it, written before the move, that says where it came from. The page sends only an id; the
 * definition is looked up in a fresh read of the disk, the rules in src/agentOrigin.ts decide, and the disk
 * is asked once more right before the move. Undo moves it back while the server runs (the page offers it
 * while it is open), and never over anything that has taken its place (putBack).
 * Only the page may ask (pageOnly on agents.remove and agents.restore, src/actions/agents.ts).
 */

export type RemoveAnswer =
  | { ok: true; from: string; archived: string; undo: string; name: string; kind: 'agents' | 'skills' | 'command' }
  | { ok: false; code: 'invalid' | 'not-found' | 'forbidden' | 'failed'; message: string };

export type RestoreAnswer = { ok: true; restored: string } | { ok: false; code: 'invalid' | 'not-found' | 'forbidden' | 'failed'; message: string };

export interface RemoverOptions {
  /** Every definition, placed, read from the disk now (listSources). */
  list: () => Promise<ListedSource[]>;
  home: string;
  /** The scanned repos, whose .claude/agents and .claude/skills a delete may move out of. */
  repos: () => Array<{ path: string; name: string }>;
  /** Where moved definitions go. */
  archiveDir: string;
  now?: () => number;
  /** Writes restore.json into a new archive folder before the move; by default a new file only (flag wx). */
  writeNote?: (file: string, text: string) => Promise<void>;
  /** After a move: the matrix the page reads is out of date. */
  changed?: () => void;
}

const ID = /^[0-9a-f]{16}$/;

/** The archive's folder for agents and skills, in Bulbboard's folder (appPaths().dir). */
export const agentArchiveDir = (bulbboardDir: string) => path.join(bulbboardDir, 'archive', 'agents-and-skills');
const tilde = (file: string, home: string) => (file.startsWith(`${home}/`) ? `~/${file.slice(home.length + 1)}` : file);

/**
 * Moves an archived agent file or skill folder back to its place, and fails with EEXIST when anything holds
 * that place, even something put there after every check: rename alone would replace a file or an empty
 * folder there without a word.
 * - A file: link() makes the old name, and fails with EEXIST at once when the name is taken (by a file, a
 *   folder or a link); only then the archived name goes.
 * - A folder: mkdir() takes the place, and fails with EEXIST when it is taken. rename then replaces only that
 *   empty folder of ours; anything put inside it meanwhile makes rename fail (ENOTEMPTY), and it stays.
 */
export async function putBack(archived: string, original: string, what: 'file' | 'folder'): Promise<void> {
  if (what === 'file') {
    await link(archived, original);
    // Both names are the same file now; the archive's goes. Should that fail, the file is back all the same.
    await unlink(archived).catch(() => undefined);
    return;
  }
  await mkdir(original);
  try {
    await rename(archived, original);
  } catch (err) {
    await rmdir(original).catch(() => undefined); // only while empty: never what someone put in it
    throw err;
  }
}

/** Writes restore.json, failing when the file is there already. */
const writeNewNote = (file: string, text: string) => writeFile(file, text, { flag: 'wx', mode: 0o600 });

/** 20261114-102030, in UTC. */
function stamp(at: number): string {
  return new Date(at).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

export function agentRemover(options: RemoverOptions) {
  const { home, archiveDir } = options;
  const now = options.now ?? Date.now;
  /** What Undo can move back, by its own random id: only what this server moved. */
  const undos = new Map<string, { from: string; to: string; folder: string; what: 'file' | 'folder' }>();
  /** One move at a time: two clicks must not race for the same file. */
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  /**
   * Moves one definition into the archive. `mode` says why: 'delete' is for what is yours, and refuses a built-in
   * skill (it would only come back with setup); 'turn-off' is for a built-in skill, and keeps no Undo: turning it
   * on again is a copy from the package (src/builtinSkills.ts), and the setting turnedOffSkills says which are off.
   */
  async function remove(id: unknown, mode: 'delete' | 'turn-off' = 'delete'): Promise<RemoveAnswer> {
    if (typeof id !== 'string' || !ID.test(id)) return { ok: false, code: 'invalid', message: 'Name the agent or skill by the id the page was given.' };
    const listed = (await options.list()).find((s) => s.source.id === id);
    if (!listed) return { ok: false, code: 'not-found', message: 'No agent or skill has that id now. Refresh the page and look again.' };
    const { builtin } = listed.source;
    let removal: Removal;
    if (mode === 'turn-off') {
      if (!builtin) return { ok: false, code: 'forbidden', message: 'Only a skill that Bulbboard ships can be turned off.' };
      if (builtin.state === 'off') return { ok: false, code: 'forbidden', message: 'It is turned off already.' };
      if (!builtin.turnOff.allowed) return { ok: false, code: 'forbidden', message: builtin.turnOff.reason };
      removal = { allowed: true, target: builtin.turnOff.target, what: 'folder', note: builtin.turnOff.note };
    } else {
      removal = listed.source.removal;
    }
    if (!removal.allowed) return { ok: false, code: 'forbidden', message: removal.reason };
    const entry = listed.entry;
    if (!entry) return { ok: false, code: 'forbidden', message: 'It has no file to move.' };
    const place = { home, repos: options.repos() };
    const problem = await diskProblem(entry, removal.what, place);
    if (problem) return { ok: false, code: 'forbidden', message: problem };

    // A slash command is archived as a "command", not as a skill, though discovery lists it with the skills.
    const kind = removal.command ? 'command' : listed.kind;
    const safeName = listed.name.replace(/[^\w.-]+/g, '-').slice(0, 60) || 'item';
    const folder = path.join(archiveDir, `${stamp(now())}-${kind}-${safeName}-${randomBytes(3).toString('hex')}`);
    const to = path.join(folder, path.basename(entry));
    const note = path.join(folder, 'restore.json');
    const errCode = (err: unknown) => (err as NodeJS.ErrnoException).code;
    try {
      await mkdir(archiveDir, { recursive: true, mode: 0o700 });
      await mkdir(folder, { mode: 0o700 }); // a new folder of its own, or EEXIST: never one that is there
    } catch (err) {
      return { ok: false, code: 'failed', message: `Could not make a folder in the archive${errCode(err) ? ` (${errCode(err)})` : ''}. Nothing changed.` };
    }
    // The note first: an archived definition never lies there without a word of where it came from.
    try {
      await (options.writeNote ?? writeNewNote)(note, `${JSON.stringify({ from: entry, kind, name: listed.name, at: new Date(now()).toISOString() }, null, 2)}\n`);
    } catch (err) {
      if (errCode(err) !== 'EEXIST') await unlink(note).catch(() => undefined); // a part of ours, never one that was there
      await rmdir(folder).catch(() => undefined);
      return { ok: false, code: 'failed', message: `Could not write restore.json in the archive${errCode(err) ? ` (${errCode(err)})` : ''}, so ${tilde(entry, home)} was not moved. Nothing changed.` };
    }
    try {
      // rename never follows a link in the last component: should a link be put in the entry's place after
      // diskProblem, it is the link that goes into the archive, never what it points to. A folder above the
      // entry swapped for a link after that check is the known TOCTOU window; out of scope (it needs a local
      // attacker with write access to ~/.claude or the repo).
      await rename(entry, to);
    } catch (err) {
      await unlink(note).catch(() => undefined);
      await rmdir(folder).catch(() => undefined);
      const code = errCode(err);
      const message =
        code === 'EXDEV'
          ? `${tilde(entry, home)} is on another disk than the archive, so it was not moved. Nothing changed; move it yourself if you mean to.`
          : `Could not move ${tilde(entry, home)} into the archive${code ? ` (${code})` : ''}. Nothing changed.`;
      return { ok: false, code: 'failed', message };
    }
    const undo = randomBytes(12).toString('hex');
    if (mode === 'delete') undos.set(undo, { from: entry, to, folder, what: removal.what });
    options.changed?.();
    return { ok: true, from: tilde(entry, home), archived: tilde(to, home), undo: mode === 'delete' ? undo : '', name: listed.name, kind };
  }

  async function restore(undo: unknown): Promise<RestoreAnswer> {
    if (typeof undo !== 'string' || undo === '') return { ok: false, code: 'invalid', message: 'Name the Undo the page was given.' };
    const moved = undos.get(undo);
    if (!moved) return { ok: false, code: 'not-found', message: 'Nothing to undo: it was undone already, or Bulbboard restarted since. It is still in the archive.' };
    const problem = await folderProblem(path.dirname(moved.from));
    if (problem) return { ok: false, code: 'forbidden', message: `${problem} It stays in the archive at ${tilde(moved.to, home)}.` };
    try {
      await putBack(moved.to, moved.from, moved.what);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST' || code === 'ENOTEMPTY') {
        return { ok: false, code: 'forbidden', message: `Something is already at ${tilde(moved.from, home)}, so it stays in the archive at ${tilde(moved.to, home)}.` };
      }
      return { ok: false, code: 'failed', message: `Could not move it back${code ? ` (${code})` : ''}. It is still in the archive at ${tilde(moved.to, home)}.` };
    }
    undos.delete(undo);
    // Only the note this server wrote, and the folder once empty: never anything else.
    await unlink(path.join(moved.folder, 'restore.json')).catch(() => undefined);
    await rmdir(moved.folder).catch(() => undefined);
    options.changed?.();
    return { ok: true, restored: tilde(moved.from, home) };
  }

  /**
   * The folder to move back into, and its .claude, must still be real folders, not links put there since:
   * the same two checks diskProblem makes before a delete.
   */
  async function folderProblem(folder: string): Promise<string | null> {
    // From .claude down to the folder: a command in a subfolder has the commands folder and more in between.
    const chain = [folder];
    while (path.basename(chain[0]!) !== '.claude' && chain.length < 12 && path.dirname(chain[0]!) !== chain[0]) chain.unshift(path.dirname(chain[0]!));
    for (const at of chain) {
      try {
        const stats = await lstat(at);
        if (stats.isSymbolicLink()) return `${tilde(at, home)} is a link now.`;
        if (!stats.isDirectory()) return `${tilde(at, home)} is no folder now.`;
      } catch {
        return `${tilde(at, home)} is gone.`;
      }
    }
    return null;
  }

  return {
    /** The definition an id names, from a fresh read of the disk; null when none has it now. */
    lookup: async (id: unknown): Promise<ListedSource | null> => (typeof id === 'string' && ID.test(id) ? ((await options.list()).find((s) => s.source.id === id) ?? null) : null),
    /** Tells the matrix reader that something changed on disk that this module did not move. */
    changed: () => options.changed?.(),
    remove: (id: unknown, mode: 'delete' | 'turn-off' = 'delete') => serial(() => remove(id, mode)),
    restore: (undo: unknown) => serial(() => restore(undo)),
  };
}

export type AgentRemover = ReturnType<typeof agentRemover>;
