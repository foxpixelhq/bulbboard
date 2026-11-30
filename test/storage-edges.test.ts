// Small stores and paths: who started a session, findings on disk, the app folder, settings. Each case
// closes a gap that scripts/mutation-check.ts found in the tests next to them.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseFinding, readFindings, setFindingStatus } from '../src/findings.ts';
import { appPaths, expandHome } from '../src/paths.ts';
import { SETTINGS, SettingsStore, settingProblem } from '../src/settings.ts';
import { Starters, mayResume } from '../src/starters.ts';
import { ParseError } from '../src/parsers/errors.ts';
import { scratch } from './helpers.ts';

const quiet = () => {};

describe('Starters', () => {
  it('keeps at most 1000 entries when it loads, the newest ones', async () => {
    const file = path.join(scratch(null, 'storage'), 'starters.json');
    const sessions = Array.from({ length: 1001 }, (_, i) => ({ id: `s${i}`, by: 'caller', at: i }));
    writeFileSync(file, JSON.stringify({ sessions }));
    const store = await Starters.load(file, quiet);
    assert.equal(store.startedBy({ id: 's0', sessionId: 'x' }, []), null, 'the oldest is dropped');
    assert.equal(store.startedBy({ id: 's1000', sessionId: 'x' }, []), 'caller');
  });

  it('drops loaded entries whose ids are not plain', async () => {
    const file = path.join(scratch(null, 'storage'), 'starters.json');
    writeFileSync(file, JSON.stringify({ sessions: [{ id: '../x', by: 'caller', at: 1 }, { id: 'ok', by: 'a b', at: 1 }, { id: 'fine', by: 'caller', at: 1 }] }));
    const store = await Starters.load(file, quiet);
    assert.equal(store.startedBy({ id: '../x', sessionId: 'x' }, []), null);
    assert.equal(store.startedBy({ id: 'ok', sessionId: 'x' }, []), null);
    assert.equal(store.startedBy({ id: 'fine', sessionId: 'x' }, []), 'caller');
  });

  it('answers with the latest starter of a session, and records a session once', async () => {
    const file = path.join(scratch(null, 'storage'), 'starters.json');
    const store = await Starters.load(file, quiet);
    await store.record('abc', 'first');
    await store.record('abc', 'second');
    await store.record('bad id', 'first');
    assert.equal(store.startedBy({ id: 'abc', sessionId: 'x' }, []), 'second');
    assert.equal(store.startedBy({ id: 'bad id', sessionId: 'x' }, []), null);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).sessions.length, 1, 'recorded once, not listed twice');
  });

  it('shows the latest entry when a file lists one id twice', async () => {
    const file = path.join(scratch(null, 'storage'), 'starters.json');
    writeFileSync(file, JSON.stringify({ sessions: [{ id: 'abc', by: 'old', at: 1 }, { id: 'abc', by: 'new', at: 2 }] }));
    assert.equal((await Starters.load(file, quiet)).startedBy({ id: 'abc', sessionId: 'x' }, []), 'new');
  });

  it('does not record a session that kept its id as a new one', async () => {
    const file = path.join(scratch(null, 'storage'), 'starters.json');
    const store = await Starters.load(file, quiet);
    await store.record('abc', 'caller', 1);
    await store.follow('abc', 'abc', 2);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).sessions, [{ id: 'abc', by: 'caller', at: 1 }]);
  });

  it('lets only the page, the orchestrator and the starter resume', () => {
    assert.equal(mayResume({ fromPage: false, sessionId: null, orchestrator: false }, null), false, 'a CLI call from outside a session');
    assert.equal(mayResume({ fromPage: false, sessionId: 'a', orchestrator: false }, 'b'), false);
    assert.equal(mayResume({ fromPage: false, sessionId: 'a', orchestrator: false }, 'a'), true);
  });
});

describe('findings on disk', () => {
  const finding = (extra: Record<string, unknown>) => JSON.stringify({ type: 'bug', title: 'Login breaks', evidence: 'npm test fails', ...extra });

  it('refuses a finding without a title, with blank evidence, or with an unknown status', () => {
    assert.throws(() => parseFinding('a.json', finding({ title: '' })), ParseError);
    assert.throws(() => parseFinding('a.json', finding({ evidence: ['', '  '] })), /no evidence/);
    assert.throws(() => parseFinding('a.json', finding({ status: 'maybe' })), /"status" must be one of/);
    assert.throws(() => parseFinding('a.json', finding({ status: 7 })), /"status" must be one of/);
  });

  it('starts a finding without a status as new, and cuts a long title at 300 characters', () => {
    const parsed = parseFinding('a.json', finding({ title: 'x'.repeat(400) }));
    assert.equal(parsed.status, 'new');
    assert.equal(parsed.title.length, 300);
  });

  it('keeps only the evidence lines that say something', () => {
    assert.equal(parseFinding('a.json', finding({ evidence: ['one', '  ', 'two'] })).evidence, 'one\ntwo');
  });

  it('lists findings in the order of their file names', async () => {
    const dir = scratch(null, 'storage');
    for (const name of ['c.json', 'a.json', 'b.json']) writeFileSync(path.join(dir, name), finding({}));
    assert.deepEqual((await readFindings(dir)).findings.map((f) => f.file), ['a.json', 'b.json', 'c.json']);
  });

  it('refuses to change the status of a finding that is not a JSON object', async () => {
    const dir = scratch(null, 'storage');
    writeFileSync(path.join(dir, 'list.json'), '[1, 2]');
    assert.equal(await setFindingStatus(dir, 'list.json', 'done'), 'That finding is not a JSON object.');
    assert.equal(readFileSync(path.join(dir, 'list.json'), 'utf8'), '[1, 2]');
  });
});

describe('appPaths and expandHome', () => {
  it('expands BULBBOARD_HOME, and puts every file where the rest of the code expects it', () => {
    const paths = appPaths({ BULBBOARD_HOME: '~/sb-test' });
    assert.equal(paths.dir, path.join(homedir(), 'sb-test'));
    assert.equal(paths.limits, path.join(paths.dir, 'limits'));
    assert.equal(paths.sessionArchive, path.join(paths.dir, 'archive', 'sessions'));
  });

  it('knows "~", "~/x" and relative paths', () => {
    assert.equal(expandHome('~'), homedir());
    assert.equal(expandHome('~/x/y'), path.join(homedir(), 'x', 'y'));
    assert.equal(expandHome('~other/x'), path.resolve('~other/x'), '"~name" is not the home folder');
    assert.equal(expandHome('relative/x'), path.resolve('relative/x'));
  });
});

describe('settings edges', () => {
  it('limits the length of paths and names', () => {
    assert.equal(settingProblem('findingsDir', `/${'x'.repeat(399)}`), null);
    assert.match(settingProblem('findingsDir', `/${'x'.repeat(400)}`) ?? '', /full path/);
    assert.equal(settingProblem('findingsDir', '~'), null, '"~" alone is the home folder');
    assert.equal(settingProblem('operatorName', 'A'.repeat(40)), null);
    assert.match(settingProblem('operatorName', 'A'.repeat(41)) ?? '', /up to 40 characters/);
  });

  it('wants whole numbers, and 1 to 20 folders', () => {
    assert.match(settingProblem('maxBackground', 2.5) ?? '', /whole number/);
    assert.match(settingProblem('roots', []) ?? '', /1 to 20 folders/);
    assert.equal(settingProblem('roots', Array.from({ length: 20 }, (_, i) => `/r${i}`)), null);
    assert.match(settingProblem('roots', Array.from({ length: 21 }, (_, i) => `/r${i}`)) ?? '', /1 to 20 folders/);
  });

  it('reads a number and a folder list from the environment', async () => {
    const store = await SettingsStore.load(path.join(scratch(null, 'storage'), 's.json'), { BULBBOARD_PORT: '5050', BULBBOARD_ROOTS: '/a::/b:' });
    assert.equal(store.get('port'), 5050);
    assert.deepEqual(store.get('roots'), ['/a', '/b'], 'empty entries are left out');
  });

  it('does not share the default folder list between stores, and lists a repo folder once', async () => {
    const one = await SettingsStore.load(path.join(scratch(null, 'storage'), 's.json'), {});
    one.get('roots').push('/mutated');
    const two = await SettingsStore.load(path.join(scratch(null, 'storage'), 's.json'), {});
    assert.ok(!two.get('roots').includes('/mutated'));
    const dup = await SettingsStore.load(path.join(scratch(null, 'storage'), 's.json'), { BULBBOARD_ROOTS: '/a:/a' });
    assert.deepEqual(dup.roots(), ['/a']);
  });

  it('uses defaults for a settings file that is not an object', async () => {
    const file = path.join(scratch(null, 'storage'), 's.json');
    writeFileSync(file, '[1, 2]');
    const store = await SettingsStore.load(file, {});
    assert.equal(store.get('scanDepth'), 2);
    assert.match(store.report().problems[0] ?? '', /must hold a JSON object/);
  });

  it('does not write a setting fixed by the environment into the file, and forgets old problems after a save', async () => {
    const file = path.join(scratch(null, 'storage'), 's.json');
    writeFileSync(file, JSON.stringify({ nope: 1 }));
    const store = await SettingsStore.load(file, { BULBBOARD_PORT: '5050' });
    assert.equal(store.report().problems.length, 1);
    assert.deepEqual(await store.update({ port: 5050, scanDepth: 3 }), { ok: true });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { scanDepth: 3 });
    assert.deepEqual(store.report().problems, []);
  });

  it('asks for a restart only for settings that need one, and hands out a copy of the values', async () => {
    const store = await SettingsStore.load(path.join(scratch(null, 'storage'), 's.json'), {});
    await store.update({ scanDepth: 3, port: 4800 });
    assert.deepEqual(store.report().restartNeeded, ['port']);
    store.report().values.scanDepth = 99;
    assert.equal(store.get('scanDepth'), 3);
  });

  it('pauses at 80 percent of each plan window by default', () => {
    assert.deepEqual([SETTINGS.pauseAtFiveHour.default, SETTINGS.pauseAtWeek.default], [80, 80]);
  });
});
