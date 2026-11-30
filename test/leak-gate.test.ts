// A guard over the tracked tree for what only the machine it runs on can tell: a session id that is real
// here (the names in ~/.claude/projects/<project>/) and the login name of this Mac or Linux user in a
// path (/Users/<login>, /home/<login>). Test data copied from a real session or a real home would
// publish them; made-up ids and the made-up homes (/Users/ada, /Users/dev) are fine. The folder is read
// at test time only, and nothing of it is kept or printed beyond the id that was found.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { scratch } from './helpers.ts';
import { MADE_UP_USERS } from './private-words.ts';

const root = new URL('..', import.meta.url);
const BINARY = /\.(png|jpe?g|gif|webp|ico|icns|woff2?|ttf|pdf|gz|tgz|zip)$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
/** A whole id, or the 8 characters Claude Code shows for one (`claude agents`, `claude logs <id>`). */
const ID_SHAPE = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\b/g;

/** The ids of every session under a Claude Code `projects` folder: a file `<id>.jsonl` or a folder `<id>`. */
export function sessionIdsIn(projectsDir: string): Set<string> {
  const ids = new Set<string>();
  for (const project of readdirSync(projectsDir, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    for (const entry of readdirSync(path.join(projectsDir, project.name))) {
      const id = UUID.exec(entry)?.[0];
      if (id) ids.add(id);
    }
  }
  return ids;
}

/** What `files` (path → text) holds of the given real session ids and of the login's paths. */
export function leaksIn(files: Map<string, string>, known: { sessionIds: Set<string>; login: string }): string[] {
  const full = known.sessionIds;
  const short = new Set([...full].map((id) => id.slice(0, 8)));
  const loginPath = known.login.length > 2 && !MADE_UP_USERS.includes(known.login) ? new RegExp(`/(?:Users|home)/${known.login.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9._-])`) : null;
  const found = new Set<string>();
  for (const [file, text] of files) {
    for (const token of text.match(ID_SHAPE) ?? []) {
      if (full.has(token) || short.has(token)) found.add(`${file}: a real session id (${token.slice(0, 8)}…)`);
    }
    const home = loginPath?.exec(text);
    if (home) found.add(`${file}: the login's own path (${home[0]})`);
  }
  return [...found];
}

function trackedText(): Map<string, string> {
  const names = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter((file) => file !== '' && !BINARY.test(file));
  return new Map(names.filter((file) => existsSync(new URL(file, root))).map((file) => [file, readFileSync(new URL(file, root), 'utf8')]));
}

describe('what only this machine knows is not in the tracked tree', () => {
  const ID = '3f9c1a7e-5b2d-4e68-9a14-7c0d8e2b6f31';

  it('finds a real session id, whole or as its first 8 characters, and a login path, and nothing made up', () => {
    const known = { sessionIds: new Set([ID]), login: 'jdoe' };
    const files = new Map([
      ['a.json', `{"sessionId": "${ID}"}`],
      ['b.md', 'claude logs 3f9c1a7e shows it'],
      ['c.ts', "const root = '/Users/jdoe/dev';"],
      ['d.ts', "const home = '/home/jdoe';"],
      ['e.txt', 'ada works in /Users/ada/code, session 0a000001-1111-4111-8111-000000000001, id 0a000001, home /Users/jdoe2/x'],
    ]);
    assert.deepEqual(leaksIn(files, known), [
      'a.json: a real session id (3f9c1a7e…)',
      'b.md: a real session id (3f9c1a7e…)',
      "c.ts: the login's own path (/Users/jdoe)",
      "d.ts: the login's own path (/home/jdoe)",
    ]);
  });

  it('does not take a longer hex string for an id, and leaves the made-up users alone', () => {
    const known = { sessionIds: new Set([ID]), login: 'ada' };
    const files = new Map([['f.txt', 'sha 3f9c1a7e5b2d4e689a147c0d8e2b6f31 and /Users/ada/dev']]);
    assert.deepEqual(leaksIn(files, known), []);
  });

  it('reads the session ids of a projects folder: files and folders named by an id, nothing else', (t) => {
    const dir = scratch(t, 'leak-gate');
    mkdirSync(path.join(dir, '-Users-ada-code-app', ID), { recursive: true });
    writeFileSync(path.join(dir, '-Users-ada-code-app', `${ID}.jsonl`), '');
    writeFileSync(path.join(dir, '-Users-ada-code-app', 'memory.md'), '');
    writeFileSync(path.join(dir, 'stray.jsonl'), '');
    assert.deepEqual([...sessionIdsIn(dir)], [ID]);
  });

  // Machine-bound: a CI runner has no ~/.claude/projects. The test then checks nothing and passes, and is not
  // marked skipped: a skip fails the gate on macOS, whose allow-list is empty (docs/testing.md).
  it('has no session id of ~/.claude/projects and no path of this login in a tracked file', () => {
    const projects = path.join(homedir(), '.claude', 'projects');
    if (!existsSync(projects)) return;
    const ids = sessionIdsIn(projects);
    const jobs = path.join(homedir(), '.claude', 'jobs'); // a job folder is named by the first 8 characters of its session id
    if (existsSync(jobs)) for (const job of readdirSync(jobs)) if (/^[0-9a-f]{8}$/.test(job)) ids.add(job);
    const found = leaksIn(trackedText(), { sessionIds: ids, login: userInfo().username });
    assert.deepEqual(found, [], 'replace each with a made-up id or home, and tell no one which was real');
  });
});
