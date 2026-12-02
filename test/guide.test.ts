import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { type GuideFile, isFirstStart, readGuide, readGuideStatus, writeGuide, writeGuideStatus } from '../src/guide.ts';
import { guideActions } from '../src/actions/guide.ts';
import type { ActionContext } from '../src/actions/context.ts';
import { type InstallContext, planInstall, planRemove } from '../src/install.ts';
import { type SetupReport, parseAuth, setupIntervalMs } from '../src/setup.ts';
import { TerminalManager } from '../src/terminals.ts';
import { fakePtys, result, scratch } from './helpers.ts';

describe('parseAuth', () => {
  it('passes on only what the page shows, and tells signed out from unknown', () => {
    const json = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max', email: 'ada@example.com', orgId: 'secret-org' });
    assert.deepEqual(parseAuth(result({ stdout: json })), { loggedIn: true, method: 'claude.ai', provider: 'firstParty', plan: 'max', email: 'ada@example.com' });
    assert.equal(parseAuth(result({ code: 1, stdout: json })).loggedIn, false, 'a failed command is signed out');
    assert.equal(parseAuth(result({ stdout: '{"loggedIn": false}' })).loggedIn, false);
    assert.equal(parseAuth(result({ stdout: 'not json' })).loggedIn, false);
    assert.equal(parseAuth(result({ code: null, timedOut: true })).loggedIn, null, 'a timeout is unknown');
  });
});

describe('setupIntervalMs', () => {
  const ready: SetupReport = {
    agent: 'claude',
    agents: [],
    claudeVersion: '2.3.0 (Claude Code)',
    auth: { loggedIn: true, method: 'claude.ai', provider: 'firstParty', plan: 'max', email: null },
    git: '2.50.1',
    node: 'v24.0.0',
    statusLine: 'bulbboard',
    skill: true,
    skills: { stale: [], missing: [], off: [] },
    setupCommand: 'bulbboard setup',
    claudeMd: true,
    guardrails: 'yes',
    cli: '/usr/local/bin',
  };

  it('reads every 10 minutes once Claude Code is found and signed in and the guide is done', () => {
    assert.equal(setupIntervalMs(ready, true), 600_000);
  });

  it('reads every minute while something the guide waits for is missing, so the page notices a sign-in', () => {
    assert.equal(setupIntervalMs(null, true), 60_000, 'nothing read yet');
    assert.equal(setupIntervalMs({ ...ready, auth: { ...ready.auth, loggedIn: false } }, true), 60_000, 'signed out');
    assert.equal(setupIntervalMs({ ...ready, auth: { ...ready.auth, loggedIn: null } }, true), 60_000, 'no answer in time');
    assert.equal(setupIntervalMs({ ...ready, claudeVersion: null }, true), 60_000, 'claude not found');
    assert.equal(setupIntervalMs({ ...ready, git: null }, true), 60_000, 'git not found');
    assert.equal(setupIntervalMs(ready, false), 60_000, 'the setup guide is not finished or skipped');
  });
});

describe('guide status', () => {
  it('reads nothing until the guide is finished or skipped', async () => {
    const file = path.join(scratch(null, 'guide'), 'guide.json');
    assert.equal(await readGuideStatus(file), null);
    await writeGuideStatus(file, 'skipped');
    assert.equal(await readGuideStatus(file), 'skipped');
  });
});

describe('the guided tour state, kept in guide.json beside the setup guide', () => {
  const file = () => path.join(scratch(null, 'guide-tour'), 'guide.json');

  it('reads a guide.json from before the tour as: finished, no tour', async () => {
    const f = file();
    writeFileSync(f, JSON.stringify({ status: 'finished', at: '2026-01-01T00:00:00.000Z' }));
    assert.deepEqual(await readGuide(f), { status: 'finished', tour: null, findings: null });
  });

  it('reads nothing from a missing, unreadable or odd file, and ignores values it does not know', async () => {
    const f = file();
    assert.deepEqual(await readGuide(f), { status: null, tour: null, findings: null });
    writeFileSync(f, 'not json');
    assert.deepEqual(await readGuide(f), { status: null, tour: null, findings: null });
    writeFileSync(f, JSON.stringify({ status: 'sulking', tour: 'maybe', findings: 'both' }));
    assert.deepEqual(await readGuide(f), { status: null, tour: null, findings: null });
    writeFileSync(f, JSON.stringify([1]));
    assert.deepEqual(await readGuide(f), { status: null, tour: null, findings: null });
  });

  it('writing the status keeps the tour and the findings answer, and writing either keeps the rest', async () => {
    const f = file();
    assert.deepEqual(await writeGuide(f, { status: 'skipped', tour: 'due', findings: null }), { status: 'skipped', tour: 'due', findings: null });
    assert.deepEqual(await writeGuideStatus(f, 'finished'), { status: 'finished', tour: 'due', findings: null }, 'the setup guide run again does not forget the tour');
    assert.deepEqual(await writeGuide(f, { tour: 'seen', findings: null }), { status: 'finished', tour: 'seen', findings: null });
    assert.deepEqual(await readGuide(f), { status: 'finished', tour: 'seen', findings: null });
    const raw = JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;
    assert.deepEqual(Object.keys(raw).sort(), ['at', 'status', 'tour']);
    // The guide's adopt/own answer, given before the guide ends: kept by every later write.
    const g = file();
    assert.deepEqual(await writeGuide(g, { findings: 'adopt' }), { status: null, tour: null, findings: 'adopt' });
    assert.deepEqual(await writeGuideStatus(g, 'finished'), { status: 'finished', tour: null, findings: 'adopt' });
    assert.deepEqual(await writeGuide(g, { tour: 'seen' }), { status: 'finished', tour: 'seen', findings: 'adopt' });
    assert.deepEqual(await readGuide(g), { status: 'finished', tour: 'seen', findings: 'adopt' });
    // Asked and not answered yet: pending, read back as such, until the answer replaces it.
    const p = file();
    await writeGuide(p, { findings: 'pending' });
    assert.deepEqual(await readGuide(p), { status: null, tour: null, findings: 'pending' });
    assert.deepEqual(await writeGuide(p, { findings: 'own' }), { status: null, tour: null, findings: 'own' });
  });

  it('a first start is a guide that never ended and whose tour never ran, whatever findings answer it holds', () => {
    const cases: Array<[Partial<GuideFile>, boolean]> = [
      [{}, true],
      [{ findings: 'own' }, true],
      [{ findings: 'adopt' }, true],
      [{ findings: 'pending' }, true],
      [{ status: 'skipped' }, false],
      [{ status: 'finished', findings: 'own' }, false],
      [{ tour: 'seen' }, false],
    ];
    for (const [file, first] of cases) assert.equal(isFirstStart({ status: null, tour: null, findings: null, ...file }), first, JSON.stringify(file));
  });

  /** guide.finish and guide.tour as the server runs them, with a first start or not. */
  function actions(f: string, auto: boolean) {
    const set: GuideFile[] = [];
    const ctx = { paths: { guide: f }, guideAuto: () => auto, setGuide: (g: GuideFile) => set.push(g) } as unknown as ActionContext;
    const table = guideActions(ctx);
    const caller = { fromSession: null } as never;
    return { set, finish: (body: Record<string, unknown>) => table['guide.finish']!.run(body, caller), tour: () => table['guide.tour']!.run({}, caller), table };
  }

  it('guide.finish on a first start makes the tour due, and says so; the page then starts it', async () => {
    const f = file();
    const { set, finish } = actions(f, true);
    const answer = await finish({ skipped: true });
    assert.equal(answer.status, 200);
    assert.equal((answer.body as { tour: unknown }).tour, 'due');
    assert.deepEqual(await readGuide(f), { status: 'skipped', tour: 'due', findings: null });
    assert.deepEqual(set, [{ status: 'skipped', tour: 'due', findings: null }], 'the state the page reads');
  });

  it('guide.finish run again from Settings, or after the tour was seen, makes none due', async () => {
    const f = file();
    const again = actions(f, false);
    const answer = await again.finish({});
    assert.equal((answer.body as { tour: unknown }).tour, null);
    assert.deepEqual(await readGuide(f), { status: 'finished', tour: null, findings: null });
    // A first start whose tour was seen already (a guide.json written by an older run of the same start).
    const g = file();
    await writeGuide(g, { tour: 'seen', findings: null });
    const first = actions(g, true);
    assert.equal(((await first.finish({})).body as { tour: unknown }).tour, null);
    assert.deepEqual(await readGuide(g), { status: 'finished', tour: 'seen', findings: null });
  });

  it('guide.tour records the tour as seen, keeps how the setup guide ended, and is the page’s alone', async () => {
    const f = file();
    await writeGuide(f, { status: 'skipped', tour: 'due', findings: null });
    const { set, tour, table } = actions(f, false);
    assert.equal((await tour()).status, 200);
    assert.deepEqual(await readGuide(f), { status: 'skipped', tour: 'seen', findings: null });
    assert.deepEqual(set, [{ status: 'skipped', tour: 'seen', findings: null }]);
    assert.ok(table['guide.tour']!.pageOnly, 'a session through the CLI cannot say the person saw the tour');
    assert.ok(table['guide.finish']!.pageOnly);
  });
});

describe('the sign-in terminal', () => {
  it('runs claude auth login in the home folder and takes nothing from the request', () => {
    const { spawn, spawned } = fakePtys();
    const terminals = new TerminalManager({ spawn, max: () => 4, home: '/home/ada' });
    terminals.open({ kind: 'auth', label: 'Sign in to Claude Code' });
    assert.deepEqual([spawned[0]!.file, spawned[0]!.args, spawned[0]!.cwd], ['claude', ['auth', 'login'], '/home/ada']);
  });
});

describe('install step ids', () => {
  it('name every step, so the guide can apply and undo one item', async () => {
    const home = scratch(null, 'ids');
    mkdirSync(path.join(home, 'Documents', 'GitHub'), { recursive: true });
    const ctx: InstallContext = {
      home,
      projectRoot: fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, ''),
      env: { BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), PATH: '/usr/bin' },
      gitName: null,
      exec: async () => ({ code: 0, stdout: '', stderr: '' }),
      portBusy: async () => false,
      uid: 501,
      node: process.execPath,
      os: 'darwin',
    };
    const steps = await planInstall(ctx, { login: true, statusLine: true, skill: true, cli: true, guardrails: true });
    assert.deepEqual(steps.map((s) => s.id), ['settings', 'skill', 'claude-md', 'council-skills', 'guardrails', 'statusline', 'cli', 'runtime', 'login', 'trust']);
    for (const step of steps) await step.apply?.();
    assert.deepEqual((await planRemove(ctx)).map((s) => s.id), ['login', 'statusline', 'skill', 'council-skills', 'guardrails', 'claude-md', 'cli', 'runtime', 'kept']);
  });
});
