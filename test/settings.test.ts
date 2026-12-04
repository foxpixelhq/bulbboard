import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { childEnv } from '../src/sessionEnv.ts';
import { SETTINGS, SettingsStore, autoRestartOn, settingProblem, updateChecksOn } from '../src/settings.ts';
import { loadToken } from '../src/token.ts';
import { scratch } from './helpers.ts';


function settingsFile(content?: unknown): string {
  const file = path.join(scratch(null, 'settings'), 'settings.json');
  if (content !== undefined) writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

describe('SettingsStore', () => {
  it('uses defaults without a file', async () => {
    const store = await SettingsStore.load(settingsFile(), {});
    assert.deepEqual(store.roots(), [path.join(homedir(), 'Developer')]);
    assert.equal(store.get('port'), 4747);
    assert.equal(store.operator(), 'the user');
    assert.equal(store.report().sources.port, 'default');
  });

  it('a saved repo folder stays as it is: only the default for new installs is ~/Developer', async () => {
    const saved = await SettingsStore.load(settingsFile({ roots: ['~/Documents/GitHub'] }), {});
    assert.deepEqual(saved.roots(), [path.join(homedir(), 'Documents', 'GitHub')]);
    assert.equal(saved.report().sources.roots, 'file');
  });

  it('busy at CPU defaults to 85%, and a saved value stays as it is', async () => {
    assert.equal((await SettingsStore.load(settingsFile(), {})).get('busyLoadPercent'), 85);
    const saved = await SettingsStore.load(settingsFile({ busyLoadPercent: 100 }), {});
    assert.equal(saved.get('busyLoadPercent'), 100);
    assert.equal(saved.report().sources.busyLoadPercent, 'file');
  });

  it('holds the design agent to Opus, high and docs/design-system.md by default, and takes only a path inside the repo as the design system file', async () => {
    const store = await SettingsStore.load(settingsFile(), {});
    assert.deepEqual([store.get('designAgentModel'), store.get('designAgentEffort'), store.get('designSystemFile')], ['opus', 'high', 'docs/design-system.md']);
    assert.equal(settingProblem('designAgentModel', ''), null, 'empty: the Model setting');
    assert.notEqual(settingProblem('designAgentModel', 'gpt'), null);
    assert.notEqual(settingProblem('designAgentEffort', 'huge'), null);
    const files: Array<[string, boolean]> = [
      ['docs/design-system.md', true],
      ['DESIGN.md', true],
      ['design/tokens.v2.md', true],
      ['', true],
      ['/etc/passwd', false],
      ['~/design.md', false],
      ['../other/design.md', false],
      ['docs/../x.md', false],
      ['my design.md', false],
      ['x'.repeat(201), false],
    ];
    assert.equal(store.get('designAgentSkills'), 'apple-design, frontend-design:frontend-design');
    const skills: Array<[string, boolean]> = [['apple-design, frontend-design:frontend-design', true], ['ui-kit', true], ['a,b', true], ['', true], ['a:b:c', false], ['a b', false], ['a,', false], [',a', false], ['x'.repeat(201), false]];
    for (const [value, ok] of skills) assert.equal(settingProblem('designAgentSkills', value) === null, ok, `skills: ${value}`);
    for (const [file, ok] of files) {
      const problem = settingProblem('designSystemFile', file);
      assert.equal(problem === null, ok, file);
      if (!ok) assert.match(problem!, /a path inside the repo, such as docs\/design-system\.md/, 'the message says what is allowed, not a name rule');
    }
  });

  it('hands the orchestrator off at 300k by default, in the Orchestrator group, and 0 is Off', async () => {
    const store = await SettingsStore.load(settingsFile(), {});
    assert.equal(store.get('handoffAt'), 300_000);
    assert.equal(SETTINGS.handoffAt.group, 'orchestrator');
    assert.equal(store.report().groups.orchestrator, 'Orchestrator');
    assert.equal(settingProblem('handoffAt', 0), null, 'Off is a choice');
    assert.equal(settingProblem('handoffAt', 450_000), null);
    assert.match(settingProblem('handoffAt', 50_000) ?? '', /or 0 for off/);
    const off = await SettingsStore.load(settingsFile({ handoffAt: 0 }), {});
    assert.equal(off.get('handoffAt'), 0);
  });

  it('resolves environment over file over default, and skips values that fail validation', async () => {
    const file = settingsFile({ port: 5000, roots: ['~/code', '~/code'], maxBackground: 99, nope: 1 });
    const store = await SettingsStore.load(file, { BULBBOARD_ROOTS: '/a:/b', BULBBOARD_PORT: 'http' });
    assert.equal(store.get('port'), 5000);
    assert.deepEqual(store.roots(), ['/a', '/b']);
    assert.equal(store.get('maxBackground'), 6);
    const { sources, problems } = store.report();
    assert.equal(sources.port, 'file');
    assert.equal(sources.roots, 'env');
    assert.equal(sources.maxBackground, 'default');
    assert.equal(problems.length, 3);
    assert.match(problems.join('\n'), /unknown setting "nope"/);
    assert.match(problems.join('\n'), /Trunks must be between 1 and 32/);
    assert.match(problems.join('\n'), /BULBBOARD_PORT: Port must be a whole number/);
  });

  it('keeps going on a broken file', async () => {
    const store = await SettingsStore.load(settingsFile('{nope'), {});
    assert.equal(store.get('scanDepth'), 2);
    assert.match(store.report().problems[0] ?? '', /not valid JSON/);
  });

  it('saves only valid changes, leaves defaults out of the file, and refuses env-locked ones', async () => {
    const file = settingsFile({ scanDepth: 3 });
    const store = await SettingsStore.load(file, { BULBBOARD_PORT: '6000' });

    assert.deepEqual(await store.update({ operatorName: '  Ada Lovelace ', scanDepth: 2, compactAt: 400_000 }), { ok: true });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { operatorName: 'Ada Lovelace', compactAt: 400_000 });
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(store.operator(), 'Ada Lovelace');

    const bad = await store.update({ compactAt: 120_000, operatorName: 'Eve' });
    assert.equal(!bad.ok && bad.code, 'invalid');
    assert.equal(store.operator(), 'Ada Lovelace', 'nothing is saved when one change is refused');

    const locked = await store.update({ port: 7000 });
    assert.deepEqual(locked, { ok: false, code: 'locked', message: 'Port is set by BULBBOARD_PORT; change it there.' });
    assert.deepEqual(await store.update({ port: 6000 }), { ok: true }, 'sending the locked value back unchanged is fine');
    assert.deepEqual(await store.update({ shell: 'rm -rf /' }), { ok: false, code: 'invalid', message: 'There is no setting called "shell".' });
  });

  it('keeps both of two changes saved at once', async () => {
    const file = settingsFile();
    const store = await SettingsStore.load(file, {});
    // The page's Settings and keep-awake switch, or two CLI calls, saving in the same moment.
    const both = await Promise.all([store.update({ operatorName: 'Ada' }), store.update({ scanDepth: 3 })]);
    assert.deepEqual(both, [{ ok: true }, { ok: true }]);
    assert.equal(store.operator(), 'Ada', 'the first change is still in effect');
    assert.equal(store.get('scanDepth'), 3);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { operatorName: 'Ada', scanDepth: 3 }, 'and both are on disk');
  });

  it('flags a restart setting that changed since start', async () => {
    const store = await SettingsStore.load(settingsFile(), {});
    await store.update({ port: 4800 });
    assert.deepEqual(store.report().restartNeeded, ['port']);
    await store.update({ port: 4747 });
    assert.deepEqual(store.report().restartNeeded, []);
  });

  it('"Check for updates" and "Restart onto a newer build" are in Updates, on by default, take only on or off, and the live predicates follow them', async () => {
    const cases = [
      ['checkForUpdates', updateChecksOn],
      ['autoRestart', autoRestartOn],
    ] as const;
    for (const [key, on] of cases) {
      assert.equal(SETTINGS[key].group, 'updates', key);
      assert.equal(SETTINGS[key].default, 'on', key);
      assert.equal(settingProblem(key, 'on'), null);
      assert.equal(settingProblem(key, 'off'), null);
      for (const bad of ['yes', 'ON', true, 1, null, '']) assert.notEqual(settingProblem(key, bad), null, `${key} ${String(bad)}`);
      assert.equal(on(await SettingsStore.load(settingsFile(), {})), true, `${key}: on without a file, for every install kind and an existing settings file`);
      assert.equal(on(await SettingsStore.load(settingsFile({ [key]: 'off' }), {})), false, key);
      const store = await SettingsStore.load(settingsFile({ [key]: 'off' }), {});
      await store.update({ [key]: 'on' });
      assert.equal(on(store), true, `${key}: a change from the page applies now`);
    }
  });

  it('"Merge main without asking", "Push and open pull requests without asking" and "Hold worker starts after a change" are off by default and for a file without them, take only on or off, and apply now', async () => {
    // Each is read when it is used (sync-main, push-branch, a worker's start or resume), so a change applies at once.
    for (const key of ['syncMain', 'pushBranch', 'configHold'] as const) {
      assert.equal(SETTINGS[key].group, 'sessions', key);
      assert.equal(SETTINGS[key].apply, 'now', key);
      assert.equal((await SettingsStore.load(settingsFile(), {})).get(key), 'off', `${key}: off without a file`);
      assert.equal((await SettingsStore.load(settingsFile({ heavyRunSlots: 3 }), {})).get(key), 'off', `${key}: off in a file saved before it existed`);
      assert.equal((await SettingsStore.load(settingsFile({ [key]: 'on' }), {})).get(key), 'on', key);
      for (const bad of ['yes', 'ON', true, 1, null, '']) assert.notEqual(settingProblem(key, bad), null, `${key} ${String(bad)}`);
      const file = settingsFile({ [key]: 'on' });
      const store = await SettingsStore.load(file, {});
      await store.update({ [key]: 'off' });
      assert.equal(store.get(key), 'off', key);
      assert.equal(JSON.parse(readFileSync(file, 'utf8'))[key], undefined, `${key}: the default is left out of the file`);
      await store.update({ [key]: 'on' });
      assert.equal((await SettingsStore.load(file, {})).get(key), 'on', `${key}: what a new read of the file, as its command does, sees`);
    }
  });

  // "Pause at plan usage" (pauseAtPercent) was one line for both plan windows: it moves to the 5-hour and the weekly line.
  it('carries the retired Pause at plan usage over to both windows without loss, once, and leaves what a window already has', async () => {
    const rows: Array<[string, Record<string, unknown>, [number, number], Record<string, unknown>]> = [
      ['a saved line', { pauseAtPercent: 90, scanDepth: 3 }, [90, 90], { pauseAtFiveHour: 90, pauseAtWeek: 90, scanDepth: 3 }],
      ['never pausing', { pauseAtPercent: 0 }, [0, 0], { pauseAtFiveHour: 0, pauseAtWeek: 0 }],
      ['the top of the range', { pauseAtPercent: 100 }, [100, 100], { pauseAtFiveHour: 100, pauseAtWeek: 100 }],
      ['a window with a line of its own keeps it', { pauseAtPercent: 90, pauseAtWeek: 70 }, [90, 70], { pauseAtWeek: 70, pauseAtFiveHour: 90 }],
      ['the old default written in the file', { pauseAtPercent: 80 }, [80, 80], { pauseAtFiveHour: 80, pauseAtWeek: 80 }],
    ];
    for (const [what, before, [five, week], after] of rows) {
      const file = settingsFile(before);
      const store = await SettingsStore.load(file, {});
      assert.deepEqual([store.get('pauseAtFiveHour'), store.get('pauseAtWeek')], [five, week], `${what}: the values`);
      assert.deepEqual(
        [store.report().sources.pauseAtFiveHour, store.report().sources.pauseAtWeek],
        ['file', 'file'],
        `${what}: they come from the file`,
      );
      assert.deepEqual(store.report().problems, [], `${what}: nothing is reported`);
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), after, `${what}: the file holds the two lines and not the old one`);
      assert.deepEqual([(await SettingsStore.load(file, {})).get('pauseAtFiveHour'), (await SettingsStore.load(file, {})).get('pauseAtWeek')], [five, week], `${what}: a second start reads the same`);
    }
    // Nothing to carry: the file is left as it is (no rewrite), and each window has its own default.
    const plain = settingsFile({ scanDepth: 3 });
    const fresh = await SettingsStore.load(plain, {});
    assert.deepEqual([fresh.get('pauseAtFiveHour'), fresh.get('pauseAtWeek')], [80, 80]);
    assert.equal(readFileSync(plain, 'utf8'), JSON.stringify({ scanDepth: 3 }));
    // A value that was never allowed is not carried, and is said: the lines stay at their defaults.
    const badFile = settingsFile({ pauseAtPercent: 42 });
    const bad = await SettingsStore.load(badFile, {});
    assert.deepEqual([bad.get('pauseAtFiveHour'), bad.get('pauseAtWeek')], [80, 80]);
    assert.equal(bad.report().problems.length, 1, 'said once');
    assert.deepEqual(JSON.parse(readFileSync(badFile, 'utf8')), {}, 'nothing of it is kept in the file');
    assert.match(bad.report().problems.join('\n'), /pauseAtPercent.*Pause at 5-hour usage must be between 50 and 100/);
    // And each line is its own setting afterwards: changing one leaves the other.
    const own = await SettingsStore.load(settingsFile({ pauseAtPercent: 90 }), {});
    assert.deepEqual(await own.update({ pauseAtWeek: 60 }), { ok: true });
    assert.deepEqual([own.get('pauseAtFiveHour'), own.get('pauseAtWeek')], [90, 60]);
  });

  // A setting has one place to change it. A setting another part of the page sets says where in `offDialog`,
  // and a setting with that has no field in the dialog (public/settings.js leaves it out); every other setting is a field there.
  it('gives each setting one place: the dialog, or the place offDialog names, never both', async () => {
    const report = (await SettingsStore.load(settingsFile(), {})).report();
    const places = Object.fromEntries(report.specs.map((s) => [s.key, s.offDialog ?? 'Settings']));
    assert.deepEqual(
      Object.entries(places).filter(([, place]) => place !== 'Settings'),
      [['turnedOffSkills', 'Agents page'], ['keepAwake', 'Keep awake button in the toolbar and rail, and the ⌘K palette']],
      'the settings that are changed elsewhere, and where',
    );
    for (const spec of report.specs) assert.ok(spec.group in report.groups, `${spec.key} is in a group the dialog draws`);
    // Every group the dialog draws has a sentence for its folded section, and a group of only moved settings is not drawn at all.
    for (const group of Object.keys(report.groups)) {
      assert.ok(report.summaries[group as keyof typeof report.summaries].length > 20, `${group} has a summary`);
      assert.ok(report.specs.some((s) => s.group === group && !s.offDialog), `${group} holds a field of the dialog`);
    }
  });

  it('describes the allowed range in its refusals', () => {
    for (const key of ['pauseAtFiveHour', 'pauseAtWeek'] as const) {
      assert.equal(settingProblem(key, 0), null, key);
      assert.equal(settingProblem(key, 85), null, key);
      assert.equal(settingProblem(key, 99), null, `${key}: every whole percent from 50 to 100 is allowed`);
      for (const bad of [42, 49, 101]) assert.match(settingProblem(key, bad) ?? '', /between 50 and 100, or 0 for off/, `${key} ${bad}`);
    }
    assert.match(settingProblem('roots', ['relative/path']) ?? '', /full path/);
    assert.match(settingProblem('defaultModel', 'gpt') ?? '', /listed choices/);
    assert.equal(settingProblem('operatorName', ''), null);
    assert.match(settingProblem('operatorName', 'Robert"); drop') ?? '', /letters/);
  });
});

describe('loadToken', () => {
  it('creates a private token file once and reads it back; the environment wins', async () => {
    const file = path.join(scratch(null, 'settings'), 'nested', 'token');
    const first = await loadToken(file, {});
    assert.match(first, /^[\w-]{32}$/);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
    assert.equal(await loadToken(file, {}), first);
    assert.equal(await loadToken(file, { BULBBOARD_TOKEN: 'from-env' }), 'from-env');
  });

  it('replaces a saved token that is too short to be one, and keeps the new one in the file', async () => {
    const file = path.join(scratch(null, 'settings'), 'token');
    writeFileSync(file, 'abc\n');
    const token = await loadToken(file, {});
    assert.notEqual(token, 'abc');
    assert.match(token, /^[\w-]{32}$/);
    assert.equal(readFileSync(file, 'utf8').trim(), token);
  });

  it('replaces a saved token with characters a token never has', async () => {
    const file = path.join(scratch(null, 'settings'), 'token');
    writeFileSync(file, `${'a b '.repeat(10)}\n`);
    assert.match(await loadToken(file, {}), /^[\w-]{32}$/);
  });
});

describe('childEnv', () => {
  it('drops the variables a parent Claude Code session sets, keeps the rest', () => {
    const env = childEnv(
      { PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_CODE_MESSAGING_SOCKET: '/s', CLAUDE_CODE_USE_BEDROCK: '1' },
      { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' },
    );
    assert.deepEqual(env, { PATH: '/bin', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' });
  });

  it('never passes API credentials, so the sessions it starts run on the subscription', () => {
    const env = childEnv(
      { PATH: '/bin', ANTHROPIC_API_KEY: 'sk-ant-x', ANTHROPIC_AUTH_TOKEN: 'tok', ANTHROPIC_MODEL: 'opus' },
      { ANTHROPIC_API_KEY: 'sk-ant-extra' },
    );
    assert.deepEqual(env, { PATH: '/bin', ANTHROPIC_MODEL: 'opus' });
  });

  it('lets the extra variables win over the environment, and leaves out undefined values', () => {
    assert.deepEqual(childEnv({ A: '1', B: undefined, PATH: '/bin' }, { A: '2' }), { A: '2', PATH: '/bin' });
  });
});

describe('the Model settings', () => {
  it('offers fable for reviewers and merging, and says the orchestrator\'s choice wins over the Model setting', () => {
    for (const key of ['reviewModel', 'reviewMergeModel'] as const) assert.equal(settingProblem(key, 'fable'), null, key);
    assert.match(SETTINGS.defaultModel.help, /only when no one passes one/);
    assert.match(SETTINGS.defaultModel.help, /orchestrator/);
  });
});

describe('settings from the environment (src/brand.ts)', () => {
  it('reads BULBBOARD_<name>, and names the variable that was set when it locks a setting', async () => {
    const store = await SettingsStore.load(settingsFile(), { BULBBOARD_PORT: '6100', BULBBOARD_ROOTS: '/a' });
    assert.equal(store.get('port'), 6100);
    assert.deepEqual(store.roots(), ['/a']);
    const locked = await store.update({ port: 7000 });
    assert.deepEqual(locked, { ok: false, code: 'locked', message: 'Port is set by BULBBOARD_PORT; change it there.' });
    const specs = Object.fromEntries(store.report().specs.map((s) => [s.key, s.env]));
    assert.equal(specs.port, 'BULBBOARD_PORT', 'the page says which variable locks it');
    assert.equal(specs.roots, 'BULBBOARD_ROOTS');
    assert.equal(specs.operatorName, 'BULBBOARD_OPERATOR', 'one not set is named too');
    assert.equal(specs.scanDepth, undefined, 'a setting no variable overrides has none');
  });

  it('keeps only the part after the prefix in SETTINGS, so the prefix lives in src/brand.ts alone', () => {
    for (const [key, spec] of Object.entries(SETTINGS) as Array<[string, { env?: string }]>) {
      if (spec.env) assert.match(spec.env, /^[A-Z_]+$/, key);
      if (spec.env) assert.ok(!/^BULBBOARD_/.test(spec.env), key);
    }
  });
});
