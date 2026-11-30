// npm run rollback: puts the clone back where the last update from the page found it, from the record
// the update wrote before it switched the files (~/.config/bulbboard/last-update.json), and restarts
// the login item. For a new version that does not start; docs/updates.md has the whole flow.
import { readFile, realpath, rm } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { appPaths } from '../src/paths.ts';
import { isRecord } from '../src/parsers/errors.ts';
import { type Runner, run } from '../src/run.ts';
import { platformFor } from '../src/platform/index.ts';
import { UPDATE_RECORD, type UpdateRecord, lockDiffers } from '../src/updates.ts';

export interface RollbackOptions {
  root: string;
  recordFile: string;
  run: Runner;
  uid: number;
  npm?: string;
  /** Whose login item restarts (src/platform/); process.platform when absent. */
  os?: NodeJS.Platform;
}

export type RollbackResult = { ok: boolean; message: string };

const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** What a clone's update recorded: the commits it went between and the git command back. */
type CloneRecord = UpdateRecord & { fromCommit: string; toCommit: string; undo: string; mode: 'main' | 'tag' };

function parseRecord(text: string): CloneRecord | null {
  try {
    const r: unknown = JSON.parse(text);
    if (!isRecord(r)) return null;
    const strings = ['root', 'from', 'to', 'fromCommit', 'toCommit', 'undo'] as const;
    if (!strings.every((k) => typeof r[k] === 'string') || (r.mode !== 'main' && r.mode !== 'tag')) return null;
    if (!HASH.test(r.fromCommit as string) || !HASH.test(r.toCommit as string)) return null;
    return r as unknown as CloneRecord;
  } catch {
    return null;
  }
}

/**
 * The record of an update a package manager made (Homebrew, npm; src/updates.ts, mode `package`) as a sentence: there
 * are no commits in it to go back to, so what the page said about the way back is said again. Null for any other text.
 */
function packageRecordWords(text: string): string | null {
  try {
    const r: unknown = JSON.parse(text);
    if (!isRecord(r) || r.mode !== 'package') return null;
    const short = (v: unknown) => (typeof v === 'string' ? v.slice(0, 80) : '?');
    const by = r.kind === 'homebrew' ? 'Homebrew' : r.kind === 'npm' ? 'npm' : 'a package manager';
    const way =
      typeof r.rollback === 'string'
        ? r.rollback.slice(0, 400)
        : typeof r.undo === 'string'
          ? `To go back to ${short(r.from)}: ${r.undo.slice(0, 200)}`
          : 'The record has no way back.';
    return `The last update (${short(r.from)} to ${short(r.to)}) was installed by ${by}, not in a clone, so there are no commits to go back to and this script changes nothing. ${way}`;
  } catch {
    return null;
  }
}

export async function rollback({ root, recordFile, run, uid, npm = 'npm', os = process.platform }: RollbackOptions): Promise<RollbackResult> {
  const fail = (message: string): RollbackResult => ({ ok: false, message });
  const text = await readFile(recordFile, 'utf8').catch(() => null);
  if (text === null) return fail(`No update to go back from: ${recordFile} is not there.`);
  const packaged = packageRecordWords(text);
  if (packaged) return fail(packaged);
  const record = parseRecord(text);
  if (!record) return fail(`${recordFile} is not an update record. Go back by hand with git.`);
  const real = async (p: string) => realpath(p).catch(() => p);
  if ((await real(record.root)) !== (await real(root))) return fail(`The last update was in ${record.root}, not in this clone (${root}).`);

  const git = (...args: string[]) => run('git', args, { cwd: root, timeoutMs: 30_000, env: { GIT_TERMINAL_PROMPT: '0' } });
  const head = (await git('rev-parse', 'HEAD')).stdout.trim();
  if (head !== record.toCommit) {
    return fail(`HEAD is at ${head.slice(0, 12)}, not where the update to ${record.to} left it (${record.toCommit.slice(0, 12)}), so nothing was changed. If you still want ${record.from}: ${record.undo}`);
  }
  const status = await git('status', '--porcelain', '--untracked-files=no');
  if (status.code !== 0 || status.stdout.trim() !== '') return fail('The clone has uncommitted changes. Commit or stash them first.');
  if (record.mode === 'main') {
    const branch = await git('symbolic-ref', '--quiet', '--short', 'HEAD');
    if (branch.stdout.trim() !== 'main') return fail('The update moved main, but the clone is no longer on main. Switch to main first.');
  }

  const back = record.mode === 'main' ? await git('reset', '--quiet', '--keep', record.fromCommit) : await git('checkout', '--quiet', '--detach', record.fromCommit);
  if (back.code !== 0) return fail(`git did not go back: ${back.stderr.trim() || back.stdout.trim()}`);
  const steps = [`The clone is back on ${record.from} (${record.fromCommit.slice(0, 12)}).`];

  const [before, after] = await Promise.all([git('show', `${record.toCommit}:package-lock.json`), git('show', `${record.fromCommit}:package-lock.json`)]);
  if (before.code !== 0 || after.code !== 0 || lockDiffers(before.stdout, after.stdout)) {
    const installed = await run(npm, ['ci'], { cwd: root, timeoutMs: 10 * 60_000 });
    if (installed.code !== 0) return fail(`${steps[0]} npm ci did not finish: ${installed.stderr.trim().split('\n').at(-1) ?? ''}. Run npm ci in ${root}, then restart Bulbboard.`);
    steps.push('Its dependencies are installed again (npm ci).');
  }
  await rm(recordFile, { force: true });

  const login = platformFor(os, { run, uid }).startAtLogin;
  if (login && (await login.service(10_000)).loaded) {
    const byHand = await login.restart(30_000);
    steps.push(byHand === null ? 'The login item restarted with it.' : `The login item did not restart: run ${byHand}.`);
  } else {
    steps.push('Start Bulbboard again (npm start, or the Mac app) to run it.');
  }
  return { ok: true, message: steps.join(' ') };
}

// Run as a script (npm run rollback). The same test as import.meta.main.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const root = path.resolve(import.meta.dirname, '..');
  const result = await rollback({ root, recordFile: path.join(appPaths().dir, UPDATE_RECORD), run, uid: process.getuid?.() ?? 0 });
  console.log(result.message);
  process.exitCode = result.ok ? 0 : 1;
}
