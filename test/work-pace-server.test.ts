// Work pace in the real server (src/main.ts), on a free port against a scratch home, with a fake claude on PATH
// that records the arguments of every start. A level chosen from the page changes, in one go: the settings file,
// the state the page reads, the room Activity shows, the orchestrator's instructions and the brief of the next
// worker.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SETTINGS } from '../src/settings.ts';
import { PACE_KEYS, macSize, paceLevels } from '../src/workPace.ts';
import { startBulbboard } from './helpers.ts';

const TOKEN = 'test-token-0123456789';

interface Server {
  home: string;
  appDir: string;
  stop(): Promise<void>;
  call(method: string, route: string, body?: unknown, from?: { page?: boolean }): Promise<{ status: number; body: Record<string, unknown> }>;
  starts(): string[][];
}

async function startServer(settings: Record<string, unknown>): Promise<Server> {
  const home = mkdtempSync(path.join(tmpdir(), 'bulbboard-pace-server-'));
  const appDir = path.join(home, '.config', 'bulbboard');
  const repo = path.join(home, 'code', 'app');
  const log = path.join(home, 'claude-calls.jsonl');
  execFileSync('git', ['init', '-q', repo]);
  const bin = path.join(home, 'bin');
  mkdirSync(bin);
  mkdirSync(appDir, { recursive: true });
  writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify(settings));
  writeFileSync(
    path.join(home, 'fake-claude.mjs'),
    `import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === '--bg') console.log('backgrounded · ab000001 · ' + args[2]);
else if (args[0] === 'agents') console.log('[]');
`,
  );
  writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.mjs'))} "$@"\n`);
  chmodSync(path.join(bin, 'claude'), 0o755);
  const started = await startBulbboard({
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: home,
    BULBBOARD_HOME: appDir,
    BULBBOARD_TOKEN: TOKEN,
    BULBBOARD_ROOTS: path.join(home, 'code'),
    BULBBOARD_OPERATOR: 'Ada',
  });
  const server: ChildProcess = started.child;
  const call: Server['call'] = (method, route, body, from = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: started.port,
          method,
          path: route,
          headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...(from.page ? { origin: `http://127.0.0.1:${started.port}` } : {}) },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (data += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) as Record<string, unknown> }));
        },
      );
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  return {
    home,
    appDir,
    call,
    starts: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as string[])
            .filter((args) => args[0] === '--bg')
        : [],
    async stop() {
      if (server.exitCode === null) {
        const exited = new Promise((resolve) => server.on('exit', resolve));
        server.kill('SIGTERM');
        await exited;
      }
      await rm(home, { recursive: true, force: true });
    },
  };
}

type Pace = { level: string; levels: Array<{ id: string; values: Record<string, number> }> };
const paceOf = async (s: Server) => ((await s.call('GET', '/api/state')).body.settings as { workPace: Pace; values: Record<string, unknown> });
const fileOf = (s: Server) => JSON.parse(readFileSync(path.join(s.appDir, 'settings.json'), 'utf8')) as Record<string, unknown>;

/** A start of a worker with a task, retried while the repo scan has not listed the repo yet. */
async function startWorker(s: Server, name: string): Promise<string> {
  const before = s.starts().length;
  let start = await s.call('POST', '/api/actions/sessions.start', { repo: 'app', name, prompt: 'fix it' });
  for (let tries = 0; /No scanned repo/.test(String(start.body.message)) && tries < 100; tries++) {
    await new Promise((r) => setTimeout(r, 200));
    start = await s.call('POST', '/api/actions/sessions.start', { repo: 'app', name, prompt: 'fix it' });
  }
  assert.equal(start.status, 200, JSON.stringify(start.body));
  assert.equal(start.body.queued, undefined, 'it started at once');
  const args = s.starts().slice(before);
  assert.equal(args.length, 1, 'one start');
  return args[0]![6]!;
}

describe('Work pace in the running server', () => {
  let s: Server;
  before(async () => {
    // Adapt to the Mac off: a start is never held back by how busy this Mac is. It is not one of the five knobs.
    s = await startServer({ adaptToMac: 'off' });
  });
  after(async () => {
    await s?.stop();
  });

  const orchestratorText = () => readFileSync(path.join(s.appDir, 'orchestrator', 'CLAUDE.md'), 'utf8');
  const room = async () => ((await s.call('GET', '/api/sessions')).body as { room: { max: number } }).room.max;

  it('reads as Balanced with the defaults, and shows the table the page draws', async () => {
    const { workPace, values } = await paceOf(s);
    assert.equal(workPace.level, 'balanced');
    assert.deepEqual(workPace.levels.map((l) => l.id), ['light', 'balanced', 'full']);
    assert.deepEqual(workPace.levels.map(({ id, values }) => ({ id, values })), paceLevels(macSize()).map(({ id, values }) => ({ id, values })));
    assert.equal(values.maxBackground, 6);
    assert.equal(await room(), 6);
  });

  it('sets Light everywhere it shows: the file, the state, the room, the orchestrator and the next worker brief', async () => {
    const chosen = await s.call('POST', '/api/actions/settings.pace', { level: 'light' }, { page: true });
    assert.deepEqual(chosen, { status: 200, body: { ok: true, message: 'Work pace: Light.', level: 'light' } });
    assert.deepEqual(fileOf(s), { adaptToMac: 'off', maxBackground: 3, busyLoadPercent: 60, minFreeMemoryPercent: 35, heavyRunSlots: 1, workerSubagents: 1 });
    const { workPace, values } = await paceOf(s);
    assert.equal(workPace.level, 'light');
    assert.deepEqual([values.maxBackground, values.busyLoadPercent, values.minFreeMemoryPercent, values.heavyRunSlots, values.workerSubagents], [3, 60, 35, 1, 1]);
    assert.equal(await room(), 3, 'Trunks on Activity');
    assert.match(orchestratorText(), /At most 3 workers run at once/);
    assert.match(orchestratorText(), /one seat: the work against its task/, 'the milestone gate keeps one seat');
    const brief = await startWorker(s, 'light-1');
    assert.match(brief.replace(/\s+/g, ' '), /Run at most 1 subagent at a time; subagents use plan usage like any session\./);
  });

  it('is for the page only: a session or the CLI cannot change it', async () => {
    const refused = await s.call('POST', '/api/actions/settings.pace', { level: 'full' });
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.equal((await paceOf(s)).workPace.level, 'light', 'unchanged');
  });

  it('sets Balanced back: the file holds only what is not default, and the brief says nothing of subagents', async () => {
    const chosen = await s.call('POST', '/api/actions/settings.pace', { level: 'balanced' }, { page: true });
    assert.deepEqual([chosen.body.message, chosen.body.level], ['Work pace: Balanced.', 'balanced']);
    assert.deepEqual(fileOf(s), { adaptToMac: 'off' });
    assert.equal((await paceOf(s)).workPace.level, 'balanced');
    assert.equal(await room(), 6);
    assert.match(orchestratorText(), /At most 6 workers run at once/);
    assert.doesNotMatch(await startWorker(s, 'balanced-1'), /subagent/);
  });

  it('sets Full speed sized to this Mac, with the same effects', async () => {
    const full = paceLevels(macSize()).find((l) => l.id === 'full')!.values;
    const chosen = await s.call('POST', '/api/actions/settings.pace', { level: 'full' }, { page: true });
    assert.deepEqual([chosen.body.message, chosen.body.level], ['Work pace: Full speed.', 'full']);
    const onDisk = fileOf(s);
    for (const key of PACE_KEYS) {
      if (full[key] === SETTINGS[key].default) assert.ok(!(key in onDisk), `${key} is the default`);
      else assert.equal(onDisk[key], full[key], key);
    }
    assert.equal((await paceOf(s)).workPace.level, 'full');
    assert.equal(await room(), full.maxBackground);
    assert.match(orchestratorText(), new RegExp(`At most ${full.maxBackground} workers run at once`));
    assert.doesNotMatch(await startWorker(s, 'full-1'), /subagent/);
  });

  it('keeps every value when Custom is chosen, and refuses a level that is not one', async () => {
    const before = readFileSync(path.join(s.appDir, 'settings.json'), 'utf8');
    const custom = await s.call('POST', '/api/actions/settings.pace', { level: 'custom' }, { page: true });
    assert.deepEqual(custom.body, { ok: true, message: 'The values below are Full speed, so that is what it reads as. Change one of them and it reads as Custom.', level: 'full' });
    assert.equal(readFileSync(path.join(s.appDir, 'settings.json'), 'utf8'), before);
    assert.equal((await paceOf(s)).workPace.level, 'full', 'the values are still Full speed, so that is what they read as');
    const bad = await s.call('POST', '/api/actions/settings.pace', { level: 'turbo' }, { page: true });
    assert.equal(bad.status, 400);
    assert.equal(readFileSync(path.join(s.appDir, 'settings.json'), 'utf8'), before);
  });

  it('reads a hand-set knob as Custom', async () => {
    const saved = await s.call('POST', '/api/actions/settings.update', { maxBackground: 7 }, { page: true });
    assert.deepEqual(saved, { status: 200, body: { ok: true, message: 'Saved.', level: 'custom' } }, 'the save answers with the level the values read as');
    assert.equal((await paceOf(s)).workPace.level, 'custom');
    const fullTrunks = paceLevels(macSize()).find((l) => l.id === 'full')!.values.maxBackground;
    const back = await s.call('POST', '/api/actions/settings.update', { maxBackground: fullTrunks }, { page: true });
    assert.equal(back.body.level, 'full', 'put back, the values read as Full speed again');
  });
});
