// Turning a skill Bulbboard ships off and on (src/builtinSkills.ts, the agents.turnOff and agents.turnOn actions,
// the setting turnedOffSkills): off moves its folder out of ~/.claude/skills into the archive and keeps the name
// in the settings, and setup, Health and the Agents list then leave it alone. Every file here is in a scratch
// folder: nothing reads or writes the real ~/.claude or ~/.config/bulbboard.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ActionContext } from '../src/actions/context.ts';
import { agentActions } from '../src/actions/agents.ts';
import { listSources } from '../src/agentMatrix.ts';
import { agentRemover } from '../src/agentRemoval.ts';
import { installBuiltinSkill, packageSkillNames, readTurnedOff } from '../src/builtinSkills.ts';
import { type InstallContext, planInstall } from '../src/install.ts';
import { SettingsStore, settingProblem } from '../src/settings.ts';
import { readSetup, readSkills } from '../src/setup.ts';
import { result, scratch } from './helpers.ts';

const projectRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const page = { fromPage: true, sessionId: null, claim: null };
const exists = (p: string) =>
  lstat(p).then(
    () => true,
    () => false,
  );

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A package with two skills, an empty home, the settings file, the archive, and the actions over all of it. */
async function world() {
  const root = scratch(null, 'builtin-skills');
  const pkg = path.join(root, 'package');
  const home = path.join(root, 'home');
  const archive = path.join(root, 'archive');
  const file = path.join(root, 'settings.json');
  write(path.join(pkg, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha does its job.\n---\nalpha v1\n');
  write(path.join(pkg, 'skills', 'alpha', 'references', 'more.md'), 'more\n');
  write(path.join(pkg, 'skills', 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Beta does its job.\n---\nbeta v1\n');
  write(path.join(home, '.claude', 'skills', 'alpha', 'SKILL.md'), readFileSync(path.join(pkg, 'skills', 'alpha', 'SKILL.md'), 'utf8'));
  write(path.join(home, '.claude', 'skills', 'alpha', 'references', 'more.md'), 'more\n');
  write(path.join(home, '.claude', 'skills', 'beta', 'SKILL.md'), readFileSync(path.join(pkg, 'skills', 'beta', 'SKILL.md'), 'utf8'));
  write(path.join(home, '.claude', 'skills', 'mine', 'SKILL.md'), '---\nname: mine\ndescription: Mine.\n---\nmine\n');
  const settings = await SettingsStore.load(file, {});
  let changed = 0;
  const list = () => listSources({ home, repos: [], reviewRoles: [], projectRoot: pkg, turnedOff: settings.get('turnedOffSkills') });
  const remover = agentRemover({ list, home, repos: () => [], archiveDir: archive, changed: () => void changed++ });
  const actions = agentActions({ agentRemover: remover, settings, projectRoot: pkg, home } as unknown as ActionContext);
  const idOf = async (name: string) => {
    const found = (await list()).find((s) => s.name === name);
    assert.ok(found, `no source ${name}`);
    return found.source.id;
  };
  return { root, pkg, home, archive, file, settings, actions, list, idOf, changed: () => changed };
}

describe('the setting turnedOffSkills', () => {
  it('holds skill folder names only, each once, and is kept out of the settings dialog', async () => {
    assert.equal(settingProblem('turnedOffSkills', []), null);
    assert.equal(settingProblem('turnedOffSkills', ['bulbboard-park-finding', 'bulbboard-council-review']), null);
    for (const bad of ['bulbboard-park-finding', ['../etc'], ['a b'], ['a/b'], [''], ['a', 'a'], [1], Array.from({ length: 51 }, (_, i) => `s${i}`)]) {
      assert.match(settingProblem('turnedOffSkills', bad) ?? '', /Built-in skills turned off/, JSON.stringify(bad));
    }
    const w = await world();
    const spec = w.settings.report().specs.find((s) => s.key === 'turnedOffSkills');
    assert.equal(spec?.offDialog, 'Agents page', 'the Agents page sets it, not the dialog');
    assert.deepEqual(w.settings.get('turnedOffSkills'), []);
    assert.equal(readdirSync(w.root).includes('settings.json'), false, 'the default is never written');
    assert.deepEqual(await w.settings.update({ turnedOffSkills: ['alpha'] }), { ok: true });
    assert.deepEqual(JSON.parse(readFileSync(w.file, 'utf8')), { turnedOffSkills: ['alpha'] });
    assert.deepEqual((await SettingsStore.load(w.file, {})).get('turnedOffSkills'), ['alpha'], 'and read back');
  });

  it('is read for setup straight from the file: none without a file, with a bad value or with a broken file', async () => {
    const w = await world();
    assert.deepEqual(await readTurnedOff(w.file), []);
    writeFileSync(w.file, JSON.stringify({ turnedOffSkills: ['alpha', 'beta'] }));
    assert.deepEqual(await readTurnedOff(w.file), ['alpha', 'beta']);
    writeFileSync(w.file, JSON.stringify({ turnedOffSkills: ['../x'] }));
    assert.deepEqual(await readTurnedOff(w.file), [], 'a bad value turns nothing off');
    writeFileSync(w.file, '{ not json');
    assert.deepEqual(await readTurnedOff(w.file), []);
    assert.deepEqual(await packageSkillNames(w.pkg), ['alpha', 'beta']);
    assert.deepEqual(await packageSkillNames(null), []);
  });
});

describe('agents.turnOff', () => {
  it('may be taken by the page only, never by a session', async () => {
    const w = await world();
    assert.equal(typeof w.actions['agents.turnOff']!.pageOnly, 'string');
    assert.equal(typeof w.actions['agents.turnOn']!.pageOnly, 'string');
  });

  it('writes the name into the settings, moves the folder into the archive, and lists it from the package as off', async () => {
    const w = await world();
    const answer = await w.actions['agents.turnOff']!.run({ id: await w.idOf('alpha') }, page);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(w.settings.get('turnedOffSkills'), ['alpha']);
    assert.deepEqual(JSON.parse(readFileSync(w.file, 'utf8')), { turnedOffSkills: ['alpha'] }, 'stored in Bulbboard’s settings file');
    assert.equal(await exists(path.join(w.home, '.claude', 'skills', 'alpha')), false, 'sessions no longer see it');
    assert.equal(await exists(path.join(w.home, '.claude', 'skills', 'beta')), true, 'another one is left alone');
    const folders = readdirSync(w.archive);
    assert.equal(folders.length, 1);
    assert.match(folders[0]!, /-skills-alpha-[0-9a-f]{6}$/);
    assert.equal(readFileSync(path.join(w.archive, folders[0]!, 'alpha', 'references', 'more.md'), 'utf8'), 'more\n', 'the whole folder, kept');
    assert.equal(w.changed(), 1, 'the matrix is read again');
    const off = (await w.list()).find((s) => s.name === 'alpha')!;
    assert.equal(off.source.builtin?.state, 'off');
    assert.equal(off.source.file, `${w.pkg.startsWith(w.home) ? '~' : ''}${path.join(w.pkg, 'skills', 'alpha', 'SKILL.md')}`);
    const again = await w.actions['agents.turnOff']!.run({ id: off.source.id }, page);
    assert.equal(again.status, 403, 'off already');
    assert.match((again.body as { message: string }).message, /turned off already/);
  });

  it('refuses what Bulbboard does not ship, and an id nothing has, changing nothing', async () => {
    const w = await world();
    for (const id of [await w.idOf('mine'), 'f'.repeat(16)]) {
      const answer = await w.actions['agents.turnOff']!.run({ id }, page);
      assert.ok(answer.status === 403 || answer.status === 404, String(answer.status));
    }
    assert.equal((await w.actions['agents.turnOff']!.run({ id: 'nope' }, page)).status, 404);
    assert.deepEqual(w.settings.get('turnedOffSkills'), []);
    assert.equal(await exists(path.join(w.home, '.claude', 'skills', 'mine')), true);
    assert.equal(await exists(w.archive), false, 'nothing was archived');
  });

  it('puts the setting back when the move fails, so a skill that is still there is not recorded as off', async () => {
    const w = await world();
    // The archive cannot be made: its parent is a file.
    write(path.join(w.root, 'blocked'), 'a file');
    const remover = agentRemover({ list: w.list, home: w.home, repos: () => [], archiveDir: path.join(w.root, 'blocked', 'archive') });
    const actions = agentActions({ agentRemover: remover, settings: w.settings, projectRoot: w.pkg, home: w.home } as unknown as ActionContext);
    const answer = await actions['agents.turnOff']!.run({ id: await w.idOf('beta') }, page);
    assert.equal(answer.status, 502, JSON.stringify(answer.body));
    assert.deepEqual(w.settings.get('turnedOffSkills'), [], 'not off in the settings either');
    assert.equal(await exists(path.join(w.home, '.claude', 'skills', 'beta', 'SKILL.md')), true);
  });
});

describe('agents.turnOn', () => {
  it('copies the package’s skill back as setup does, takes the name out of the settings, and the skill is plain built in again', async () => {
    const w = await world();
    await w.actions['agents.turnOff']!.run({ id: await w.idOf('alpha') }, page);
    const answer = await w.actions['agents.turnOn']!.run({ id: await w.idOf('alpha') }, page);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(w.settings.get('turnedOffSkills'), []);
    assert.equal(readFileSync(path.join(w.home, '.claude', 'skills', 'alpha', 'references', 'more.md'), 'utf8'), 'more\n');
    assert.deepEqual(await readSkills(w.home, path.join(w.pkg, 'skills')), { stale: [], missing: [], off: [] }, 'identical to the package’s');
    assert.equal(w.changed(), 2);
    const on = (await w.list()).find((s) => s.name === 'alpha')!;
    assert.equal(on.source.builtin?.state, 'on');
    assert.equal((await w.actions['agents.turnOn']!.run({ id: on.source.id }, page)).status, 403, 'nothing to turn on');
  });

  it('keeps the name in the settings when the copy cannot be made, and copies over nothing', async () => {
    const w = await world();
    await w.actions['agents.turnOff']!.run({ id: await w.idOf('alpha') }, page);
    // ~/.claude/skills became a link to somewhere else: Bulbboard does not copy through it.
    const elsewhere = path.join(w.root, 'elsewhere');
    mkdirSync(elsewhere);
    const skills = path.join(w.home, '.claude', 'skills');
    rmSync(skills, { recursive: true });
    symlinkSync(elsewhere, skills);
    const answer = await w.actions['agents.turnOn']!.run({ id: await w.idOf('alpha') }, page);
    assert.equal(answer.status, 403, JSON.stringify(answer.body));
    assert.match((answer.body as { message: string }).message, /link to somewhere else/);
    assert.deepEqual(w.settings.get('turnedOffSkills'), ['alpha'], 'still off');
    assert.deepEqual(readdirSync(elsewhere), [], 'nothing copied through the link');
  });
});

describe('installBuiltinSkill', () => {
  it('never copies over what is there, and removes only the folder it made when the copy fails', async () => {
    const w = await world();
    const taken = await installBuiltinSkill(w.pkg, w.home, 'beta');
    assert.equal(taken.ok, false);
    assert.equal(!taken.ok && taken.code, 'forbidden');
    assert.equal(readFileSync(path.join(w.home, '.claude', 'skills', 'beta', 'SKILL.md'), 'utf8').includes('beta v1'), true, 'untouched');
    const missing = await installBuiltinSkill(w.pkg, w.home, 'gamma'); // the package has no gamma
    assert.equal(missing.ok, false);
    assert.equal(await exists(path.join(w.home, '.claude', 'skills', 'gamma')), false, 'the folder it made is gone again');
  });
});

describe('setup, updates and Health with a skill turned off', () => {
  const ALL = { login: false, statusLine: false, skill: true, cli: false, guardrails: false };
  function context() {
    const home = scratch(null, 'builtin-skills-install');
    mkdirSync(home, { recursive: true });
    const settings = path.join(home, '.config', 'bulbboard');
    const ctx: InstallContext = {
      home,
      projectRoot,
      env: { BULBBOARD_HOME: settings, PATH: `/usr/bin:${home}/.local/bin` },
      gitName: null,
      exec: async () => ({ code: 0, stdout: '', stderr: '' }),
      portBusy: async () => false,
      uid: 501,
      node: process.execPath,
      os: 'darwin',
    };
    return { ctx, home, settingsFile: path.join(settings, 'settings.json') };
  }
  const skillSteps = async (ctx: InstallContext) => (await planInstall(ctx, ALL)).filter((s) => ['skill', 'claude-md', 'council-skills'].includes(s.id));

  it('does not copy a turned-off skill, nor add the CLAUDE.md line for bulbboard-park-finding, and says why', async () => {
    const { ctx, home, settingsFile } = context();
    write(settingsFile, JSON.stringify({ turnedOffSkills: ['bulbboard-park-finding', 'bulbboard-council-review'] }));
    const steps = await skillSteps(ctx);
    for (const step of steps) await step.apply?.();
    const installed = readdirSync(path.join(home, '.claude', 'skills')).sort();
    const shipped = readdirSync(path.join(projectRoot, 'skills')).sort();
    assert.deepEqual(installed, shipped.filter((n) => n !== 'bulbboard-park-finding' && n !== 'bulbboard-council-review'), 'every shipped skill but the two that are off');
    assert.equal(await exists(path.join(home, '.claude', 'CLAUDE.md')), false, 'no line about a skill that is off');
    const details = steps.map((s) => s.detail).join('\n');
    assert.match(details, /bulbboard-park-finding is turned off on the Agents page/);
    assert.match(details, /bulbboard-council-review is turned off on the Agents page, so setup leaves it out/);
    // A second run, as an update followed by setup: still nothing to do, and still nothing copied back.
    assert.ok((await skillSteps(ctx)).every((s) => s.apply === undefined), 'nothing left to apply');
    assert.equal(await exists(path.join(home, '.claude', 'skills', 'bulbboard-park-finding')), false);
  });

  it('copies it once it is turned on again (the name leaves the settings)', async () => {
    const { ctx, home, settingsFile } = context();
    write(settingsFile, JSON.stringify({ turnedOffSkills: ['bulbboard-backlog-cleanup'] }));
    for (const step of await skillSteps(ctx)) await step.apply?.();
    assert.equal(await exists(path.join(home, '.claude', 'skills', 'bulbboard-backlog-cleanup')), false);
    write(settingsFile, JSON.stringify({}));
    for (const step of await skillSteps(ctx)) await step.apply?.();
    assert.equal(await exists(path.join(home, '.claude', 'skills', 'bulbboard-backlog-cleanup', 'SKILL.md')), true);
  });

  it('is never "missing" in Health: it is named as turned off, and the setup report carries it to the page', async () => {
    const { ctx, home } = context();
    const skillsDir = path.join(projectRoot, 'skills');
    const shipped = readdirSync(skillsDir).sort();
    for (const step of await skillSteps(ctx)) await step.apply?.();
    // Turned off by hand, as the page does: the folder is gone and the name is in the settings.
    rmSync(path.join(home, '.claude', 'skills', 'bulbboard-backlog-cleanup'), { recursive: true });
    assert.deepEqual(await readSkills(home, skillsDir, []), { stale: [], missing: ['bulbboard-backlog-cleanup'], off: [] }, 'without the setting it would be missing');
    assert.deepEqual(await readSkills(home, skillsDir, ['bulbboard-backlog-cleanup']), { stale: [], missing: [], off: ['bulbboard-backlog-cleanup'] });
    const run = async () => result({ code: 1 });
    const report = await readSetup(run, home, { PATH: '' }, undefined, skillsDir, null, ['bulbboard-backlog-cleanup']);
    assert.deepEqual(report.skills, { stale: [], missing: [], off: ['bulbboard-backlog-cleanup'] });
    assert.ok(shipped.includes('bulbboard-backlog-cleanup'));
  });
});
