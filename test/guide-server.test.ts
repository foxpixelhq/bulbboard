// The setup guide on the real server (src/main.ts), on a free port against a scratch home that another tool left a
// finding in: before a click nothing changes where setup writes (~/.claude, ~/Library/LaunchAgents and the rest), the
// guide asks adopt or own, and the answer shows in the state, settings.json, guide.json and the Inbox. Nothing here
// reads the real ~/.claude.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DashboardState } from '../src/state.ts';
import { type RunningBulbboard, emptySessionList, scratch, startBulbboard } from './helpers.ts';

const TOKEN = 'test-token-guide-0123456789';
const FOREIGN = '20261201-120000-left-by-another-tool.json';

/** Every file and folder under `dir` with its size and time, or that it is absent: what a change would show in. */
function snapshot(dir: string): string[] {
  if (!existsSync(dir)) return [`${dir} absent`];
  const out: string[] = [];
  const walk = (at: string) => {
    const stat = lstatSync(at);
    out.push(`${path.relative(dir, at) || '.'} ${stat.isDirectory() ? 'dir' : stat.size} ${stat.mtimeMs}`);
    if (stat.isDirectory()) for (const name of readdirSync(at).sort()) walk(path.join(at, name));
  };
  walk(dir);
  return out;
}

/**
 * A scratch home with a finding of another tool's in ~/.claude/findings, a repo, and no settings file: a first start.
 * Given `again`, the server starts again in that home (a restart).
 */
async function firstStart(again?: string): Promise<{ home: string; appDir: string; server: RunningBulbboard; page: (name: string, body?: unknown) => Promise<Record<string, unknown>>; state: () => Promise<DashboardState>; places: () => string[] }> {
  const home = again ?? scratch(null, 'guide-server');
  const appDir = path.join(home, '.config', 'bulbboard');
  if (!again) {
    mkdirSync(path.join(home, '.claude', 'findings'), { recursive: true });
    writeFileSync(
      path.join(home, '.claude', 'findings', FOREIGN),
      JSON.stringify({ type: 'bug', title: 'Left by another tool', repo: 'app', evidence: ['a.ts:1 throws'], foundBy: { session: 'other', task: 'x' }, status: 'new', createdAt: '2026-12-01T12:00:00Z' }),
    );
    mkdirSync(path.join(home, 'code', 'app', '.git'), { recursive: true });
  }
  const bin = emptySessionList(home);
  const server = await startBulbboard({ PATH: `${bin}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_TOKEN: TOKEN });
  servers.push(server);
  const call = async (route: string, init: RequestInit = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.port}${route}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', origin: `http://127.0.0.1:${server.port}`, ...init.headers } });
    return (await res.json()) as Record<string, unknown>;
  };
  // Where `bulbboard setup` writes: Claude Code's folder and file, the login item, the command and the Mac app.
  const places = () => ['.claude', '.claude.json', 'Library/LaunchAgents', '.local/bin', 'Applications'].flatMap((p) => snapshot(path.join(home, p)));
  return {
    home,
    appDir,
    server,
    page: (name, body = {}) => call(`/api/actions/${name}`, { method: 'POST', body: JSON.stringify(body) }),
    state: async () => (await call('/api/state')) as unknown as DashboardState,
    places,
  };
}

/** Polls `check` until it answers; the server's readers refresh on their own time. */
async function until<T>(what: string, check: () => Promise<T | null>): Promise<T> {
  for (let tries = 0; tries < 150; tries++) {
    const found = await check();
    if (found) return found;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Never happened: ${what}`);
}

/** The Inbox once it reads `dir`: what it lists. */
async function inboxOf(g: { state: () => Promise<DashboardState> }, dir: string) {
  return until(`the Inbox reads ${dir}`, async () => {
    const findings = (await g.state()).findings;
    return findings?.dir === dir ? findings : null;
  });
}
const lists = (inbox: { items: Array<{ file: string }> }) => inbox.items.some((f) => f.file.endsWith(FOREIGN));
const onDisk = (appDir: string, file: string) => JSON.parse(readFileSync(path.join(appDir, file), 'utf8')) as Record<string, unknown>;

const servers: RunningBulbboard[] = [];
after(async () => {
  for (const server of servers) await server.stop();
});

describe('the setup guide on a first start', () => {
  it('changes nothing before a click, asks adopt or own while another tool’s findings are there, and own leaves them out of the Inbox', async () => {
    const g = await firstStart();
    const before = g.places();
    const state = await g.state();
    assert.deepEqual(state.guide.findings, { dir: '~/.claude/findings', count: 1 }, 'the guide asks');
    assert.equal(state.guide.auto, true);

    // Everything the guide reads on its way, as the page asks it: folders, the plan in a browser and in the app, a typed folder.
    assert.equal((await g.page('guide.folders')).ok, true);
    const browser = (await g.page('setup.plan', {})) as { items: Array<{ id: string; step: string; canApply: boolean; unavailable: string | null }> };
    const inApp = (await g.page('setup.plan', { inApp: true })) as typeof browser;
    assert.equal((await g.page('guide.count', { path: '~/code' })).repos, 1);
    assert.deepEqual(g.places(), before, 'nothing changed in ~/.claude, ~/.claude.json, ~/Library/LaunchAgents, ~/.local/bin or ~/Applications');
    // Until the person chooses: Bulbboard's own folder (own), and the question kept as pending, both in Bulbboard's own folder.
    assert.deepEqual(onDisk(g.appDir, 'settings.json'), { findingsDir: '~/.config/bulbboard/findings' }, 'own until a choice');
    assert.equal(onDisk(g.appDir, 'guide.json').findings, 'pending');
    assert.equal(lists(await inboxOf(g, path.join(g.appDir, 'findings'))), false, 'the Inbox lists no file Bulbboard did not create before the choice');

    // Each change of `bulbboard setup` is an item of a step; the Mac app only in a browser on a Mac.
    const steps = Object.fromEntries(browser.items.map((i) => [i.id, i.step]));
    assert.deepEqual(steps, {
      statusline: 'connect', guardrails: 'connect', skill: 'connect', council: 'connect', cli: 'connect', trust: 'connect',
      ...(process.platform === 'darwin' ? { app: 'start' } : {}),
      login: 'start',
    });
    assert.deepEqual(inApp.items.map((i) => i.id), browser.items.map((i) => i.id).filter((id) => id !== 'app'), 'in the app, no item for the app');
    const app = browser.items.find((i) => i.id === 'app');
    if (app) assert.ok(app.canApply !== Boolean(app.unavailable), 'the app is either buildable or says why not, never done unbuilt');

    // Only the page answers, and it answers once.
    const outside = await fetch(`http://127.0.0.1:${g.server.port}/api/actions/guide.findings`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '{"choice":"adopt"}' });
    assert.equal(outside.status, 403, 'not without the page');
    assert.equal((await g.page('guide.findings', { choice: 'maybe' })).ok, false);
    const own = await g.page('guide.findings', { choice: 'own' });
    assert.equal(own.ok, true, JSON.stringify(own));
    assert.deepEqual(g.places(), before, 'own changes nothing outside Bulbboard’s own folder either');
    assert.deepEqual(onDisk(g.appDir, 'settings.json'), { findingsDir: '~/.config/bulbboard/findings' });
    assert.equal(onDisk(g.appDir, 'guide.json').findings, 'own');
    const after = await g.state();
    assert.equal(after.guide.findings, null, 'answered: the guide asks no more');
    assert.equal(after.guide.auto, true, 'still a first start: the guide has not ended');
    assert.equal(lists(await inboxOf(g, path.join(g.appDir, 'findings'))), false, 'the other tool’s finding stays out of the Inbox');
    assert.deepEqual(readdirSync(path.join(g.home, '.claude', 'findings')), [FOREIGN], 'and stays where it was');
    assert.equal((await g.page('guide.findings', { choice: 'adopt' })).ok, false, 'asked once');

    // A status line of your own is kept, and one change adds the reading to it: the change names yours and says its output
    // stays. Whether that is done or needs you is the page's to say from the readings (public/health.js setupItemState),
    // never the server's. Undo gives back the same entry.
    mkdirSync(path.join(g.home, '.claude'), { recursive: true });
    const settingsFile = path.join(g.home, '.claude', 'settings.json');
    const original = { statusLine: { type: 'command', command: '~/bin/my-line.sh', padding: 1 } };
    writeFileSync(settingsFile, JSON.stringify(original));
    type PlanItem = { id: string; canApply: boolean; canUndo: boolean; unavailable: string | null; detail: string; undoDetail: string };
    const statusItem = async () => ((await g.page('setup.plan', {})) as { items: PlanItem[] }).items.find((i) => i.id === 'statusline')!;
    const mine = await statusItem();
    assert.deepEqual([mine.canApply, mine.canUndo, mine.unavailable], [true, false, null], 'yours is offered to be kept with the reading added');
    assert.match(mine.detail, /Keep your own status line and add the reading.*~\/bin\/my-line\.sh.*unchanged/);
    assert.equal('state' in mine, false, 'the server sends no state of its own for the page to disagree with');
    assert.deepEqual(onDisk(path.dirname(settingsFile), 'settings.json'), original, 'planning changed nothing');
    assert.equal((await g.page('setup.apply', { id: 'statusline', detail: 'stale' })).ok, false, 'not on a plan the page did not see');

    assert.equal((await g.page('setup.apply', { id: 'statusline', detail: mine.detail })).ok, true);
    const wrapped = onDisk(path.dirname(settingsFile), 'settings.json').statusLine as { type: string; command: string; padding: number };
    assert.match(wrapped.command, / --wrap '~\/bin\/my-line\.sh'$/);
    assert.deepEqual([wrapped.type, wrapped.padding], ['command', 1]);
    const set = await statusItem();
    assert.deepEqual([set.canApply, set.canUndo], [false, true], 'set, and it can be taken back');
    assert.match(set.undoDetail, /Put your own status line back.*~\/bin\/my-line\.sh/);
    assert.ok(readFileSync(path.join(g.appDir, 'changes.log'), 'utf8').includes('applied statusline:'), 'written to the change log');

    assert.equal((await g.page('setup.undo', { id: 'statusline' })).ok, true);
    assert.deepEqual(onDisk(path.dirname(settingsFile), 'settings.json'), original, 'the same entry as before');
  });

  it('still asks after a restart once settings.json was saved, keeps the other tool’s findings out of the Inbox until then, and adopt lists them, after a restart too', async () => {
    const first = await firstStart();
    assert.equal((await first.page('settings.update', { operatorName: 'Ada' })).ok, true, 'another step saved settings.json');
    await first.server.stop();

    const g = await firstStart(first.home);
    const state = await g.state();
    assert.deepEqual(state.guide.findings, { dir: '~/.claude/findings', count: 1 }, 'the restart still asks');
    assert.equal(state.guide.auto, true, 'and the guide still opens by itself');
    assert.equal(lists(await inboxOf(g, path.join(g.appDir, 'findings'))), false, 'still only its own folder');

    assert.equal((await g.page('guide.findings', { choice: 'adopt' })).ok, true);
    assert.deepEqual(onDisk(g.appDir, 'settings.json'), { operatorName: 'Ada' }, 'the default folder, the other setting kept');
    assert.equal(onDisk(g.appDir, 'guide.json').findings, 'adopt');
    assert.equal(lists(await inboxOf(g, path.join(g.home, '.claude', 'findings'))), true, 'adopted: the Inbox lists them');
    assert.equal((await g.state()).guide.findings, null);
    await g.server.stop();

    const later = await firstStart(first.home);
    assert.equal((await later.state()).guide.findings, null, 'answered: a later start asks no more');
    assert.equal(lists(await inboxOf(later, path.join(g.home, '.claude', 'findings'))), true, 'and keeps them');
  });
});
