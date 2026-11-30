// Health compares every installed skill with the package's copy (S2): setup copies the skills into
// ~/.claude/skills and an update of Bulbboard does not touch them, so sessions kept following old text.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type InstallContext, planInstall } from '../src/install.ts';
import type { DashboardState } from '../src/state.ts';
import { readSetup, readSkills, setupCommandFor } from '../src/setup.ts';
import { copySkill } from '../src/skillCopy.ts';
import { result, scratch, startBulbboard } from './helpers.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { parkFindingOff, setupItems, skillsItem } from '../public/health.js';

const projectRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

/** A package skills folder with two skills (one with a second file), and an empty home. */
function fixture() {
  const root = scratch(null, 'skills-health');
  const skills = path.join(root, 'package', 'skills');
  const home = path.join(root, 'home');
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  write(path.join(skills, 'alpha', 'SKILL.md'), 'alpha v2\n');
  write(path.join(skills, 'beta', 'SKILL.md'), 'beta v1\n');
  write(path.join(skills, 'beta', 'references', 'more.md'), 'more v1\n');
  const installed = (name: string, file: string, text: string) => write(path.join(home, '.claude', 'skills', name, file), text);
  return { skills, home, installed };
}

describe('skills in Health: readSkills', () => {
  it('reports nothing when every installed skill is the package\'s, and stays quiet without a package folder', async () => {
    const { skills, home, installed } = fixture();
    installed('alpha', 'SKILL.md', 'alpha v2\n');
    installed('beta', 'SKILL.md', 'beta v1\n');
    installed('beta', 'references/more.md', 'more v1\n');
    assert.deepEqual(await readSkills(home, skills), { stale: [], missing: [], off: [] });
    assert.deepEqual(await readSkills(home, null), { stale: [], missing: [], off: [] }, 'no skills folder to compare with');
    assert.deepEqual(await readSkills(home, path.join(home, 'nowhere')), { stale: [], missing: [], off: [] });
  });

  it('says a skill is out of date when its SKILL.md differs, however slightly', async () => {
    const { skills, home, installed } = fixture();
    installed('alpha', 'SKILL.md', 'alpha v1\n');
    installed('beta', 'SKILL.md', 'beta v1\n');
    installed('beta', 'references/more.md', 'more v1\n');
    assert.deepEqual(await readSkills(home, skills), { stale: ['alpha'], missing: [], off: [] });
    installed('alpha', 'SKILL.md', 'alpha v2');
    assert.deepEqual((await readSkills(home, skills)).stale, ['alpha'], 'a missing final newline is a difference');
  });

  it('says a skill is out of date when another file of it differs or is not there, not only SKILL.md', async () => {
    const { skills, home, installed } = fixture();
    installed('alpha', 'SKILL.md', 'alpha v2\n');
    installed('beta', 'SKILL.md', 'beta v1\n');
    assert.deepEqual(await readSkills(home, skills), { stale: ['beta'], missing: [], off: [] }, 'references/more.md is not installed');
    installed('beta', 'references/more.md', 'more v0\n');
    assert.deepEqual((await readSkills(home, skills)).stale, ['beta'], 'it differs');
  });

  it('says a skill is missing when there is none, and names several in order', async () => {
    const { skills, home, installed } = fixture();
    assert.deepEqual(await readSkills(home, skills), { stale: [], missing: ['alpha', 'beta'], off: [] });
    installed('beta', 'SKILL.md', 'beta v0\n');
    assert.deepEqual(await readSkills(home, skills), { stale: ['beta'], missing: ['alpha'], off: [] });
  });

  it('ignores a file of your own beside an installed skill, and a skill the package does not ship', async () => {
    const { skills, home, installed } = fixture();
    installed('alpha', 'SKILL.md', 'alpha v2\n');
    installed('alpha', 'my-notes.md', 'mine\n');
    installed('beta', 'SKILL.md', 'beta v1\n');
    installed('beta', 'references/more.md', 'more v1\n');
    installed('own-skill', 'SKILL.md', 'yours\n');
    assert.deepEqual(await readSkills(home, skills), { stale: [], missing: [], off: [] });
  });

  it('does not call a turned-off skill missing or out of date, and names it as off', async () => {
    const { skills, home, installed } = fixture();
    installed('beta', 'SKILL.md', 'beta v0\n'); // out of date, but beta is off: no word about that
    assert.deepEqual(await readSkills(home, skills, ['alpha', 'beta']), { stale: [], missing: [], off: ['alpha', 'beta'] }, 'off is neither missing nor stale');
    assert.deepEqual(await readSkills(home, skills, ['alpha']), { stale: ['beta'], missing: [], off: ['alpha'] }, 'only the named one is left out');
    assert.deepEqual(await readSkills(home, skills, ['not-shipped']), { stale: ['beta'], missing: ['alpha'], off: [] }, 'a name the package does not ship is no skill that is off');
  });

  it('ties readSetup to it, so the page gets it in the setup report', async () => {
    const { skills, home, installed } = fixture();
    installed('alpha', 'SKILL.md', 'alpha v1\n');
    const run = async () => result({ code: 1 });
    const report = await readSetup(run, home, { PATH: '' }, undefined, skills);
    assert.deepEqual(report.skills, { stale: ['alpha'], missing: ['beta'], off: [] });
    assert.deepEqual((await readSetup(run, home, { PATH: '' })).skills, { stale: [], missing: [], off: [] }, 'no package folder given');
  });

  it('names the command that puts it right by how Bulbboard was installed: npm run setup in a clone, bulbboard setup otherwise', async () => {
    const { skills, home } = fixture();
    const run = async () => result({ code: 1 });
    assert.equal((await readSetup(run, home, { PATH: '' }, undefined, skills, 'clone')).setupCommand, 'npm run setup');
    for (const kind of ['homebrew', 'npm', 'npx', 'unknown', null] as const) {
      assert.equal(setupCommandFor(kind), 'bulbboard setup', String(kind));
      assert.equal((await readSetup(run, home, { PATH: '' }, undefined, skills, kind)).setupCommand, 'bulbboard setup', String(kind));
    }
    assert.equal((await readSetup(run, home, { PATH: '' })).setupCommand, 'bulbboard setup', 'no install kind given');
  });
});

describe('skills in Health: against what setup installs', () => {
  const ALL = { login: false, statusLine: false, skill: true, cli: false, guardrails: false };
  function context(): { ctx: InstallContext; home: string } {
    const home = scratch(null, 'skills-health-install');
    mkdirSync(home, { recursive: true });
    const ctx: InstallContext = {
      home,
      projectRoot,
      env: { BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), PATH: `/usr/bin:${home}/.local/bin` },
      gitName: null,
      exec: async () => ({ code: 0, stdout: '', stderr: '' }),
      portBusy: async () => false,
      uid: 501,
      node: process.execPath,
      os: 'darwin',
    };
    return { ctx, home };
  }

  it('finds every shipped skill missing before setup, current after it, and stale with an older copy of ours, which setup replaces', async () => {
    const shipped = readdirSync(path.join(projectRoot, 'skills')).sort();
    assert.ok(shipped.length >= 4, shipped.join(', '));
    const { ctx, home } = context();
    const skillsDir = path.join(projectRoot, 'skills');
    assert.deepEqual(await readSkills(home, skillsDir), { stale: [], missing: shipped, off: [] });
    for (const step of await planInstall(ctx, ALL)) if (step.id === 'skill' || step.id === 'council-skills') await step.apply?.();
    assert.deepEqual(await readSkills(home, skillsDir), { stale: [], missing: [], off: [] }, 'setup installs every skill the package ships');
    // The copy an older Bulbboard's setup left: its own, with its mark, of a text that has changed since.
    const older = path.join(scratch(null, 'older-package'), 'bulbboard-council-review');
    mkdirSync(older);
    writeFileSync(path.join(older, 'SKILL.md'), `${readFileSync(path.join(skillsDir, 'bulbboard-council-review', 'SKILL.md'), 'utf8')}\nan old line\n`);
    await copySkill(older, path.join(home, '.claude', 'skills', 'bulbboard-council-review'));
    assert.deepEqual(await readSkills(home, skillsDir), { stale: ['bulbboard-council-review'], missing: [], off: [] });
    for (const step of await planInstall(ctx, ALL)) if (step.id === 'council-skills') await step.apply?.();
    assert.deepEqual(await readSkills(home, skillsDir), { stale: [], missing: [], off: [] }, 'and setup replaces it');
  });
});

describe('skills in Health: in the real server', () => {
  it('reads the package skills against an empty home and names npm run setup for a clone, as /api/state tells the page', { timeout: 90_000 }, async () => {
    const home = scratch(null, 'skills-health-server');
    const token = 'test-token-0123456789';
    const server = await startBulbboard({ PATH: '/usr/bin:/bin', HOME: home, BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), BULBBOARD_TOKEN: token });
    try {
      const read = async () => {
        const res = await fetch(`http://127.0.0.1:${server.port}/api/state`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5_000) });
        return (await res.json()) as DashboardState;
      };
      let state = await read();
      for (const end = Date.now() + 30_000; !state.setup && Date.now() < end; state = await read()) await sleep(250);
      assert.ok(state.setup, 'the setup report arrived');
      assert.equal(state.setup.setupCommand, 'npm run setup', 'this checkout is a clone (a worktree has a .git file)');
      assert.deepEqual(state.setup.skills, { stale: [], missing: readdirSync(path.join(projectRoot, 'skills')).sort(), off: [] }, 'every shipped skill is missing from an empty home: the server compares with its own skills folder');
    } finally {
      await server.stop();
    }
  });
});

describe('skills in Health: the install guide', () => {
  it('no longer says setup need not run again after an update, without the skills exception', () => {
    const text = readFileSync(path.join(projectRoot, 'docs', 'install.md'), 'utf8').replace(/\s+/g, ' ');
    assert.doesNotMatch(text, /Setup does not need to run again after an update: the paths it wrote stay the same/);
    assert.match(text, /Setup does not need to run again after an update, with one exception: the skills it copied into `~\/\.claude\/skills`\. When a release changes one, Health says so \(\*\*Skills out of date\*\*\) and `bulbboard setup` replaces it/);
  });
});

describe('skills in Health: the page line', () => {
  // The line is built in public/health.js (the page draws it), so the text is tested as shipped.
  it('is fine when nothing is stale or missing, and when the server sent nothing', () => {
    assert.deepEqual(skillsItem({ stale: [], missing: [] }), { ok: true, label: 'Skills', text: 'The skills are the ones this version ships.' });
    assert.equal(skillsItem(undefined).ok, true);
  });

  it('names the stale ones, the missing ones and both, and the setup command: npm run setup in a clone, bulbboard setup otherwise', () => {
    const rows: Array<[unknown, string | undefined, string]> = [
      [{ stale: ['bulbboard-park-finding', 'bulbboard-council-review'], missing: [] }, undefined, 'Skills out of date: bulbboard-park-finding, bulbboard-council-review; run bulbboard setup.'],
      [{ stale: ['a'], missing: [] }, 'npm run setup', 'Skills out of date: a; run npm run setup.'],
      [{ stale: [], missing: ['b'] }, 'npm run setup', 'Skills missing: b; run npm run setup.'],
      [{ stale: [], missing: ['bulbboard-backlog-cleanup'] }, undefined, 'Skills missing: bulbboard-backlog-cleanup; run bulbboard setup.'],
      [{ stale: ['bulbboard-council-review'], missing: ['bulbboard-backlog-cleanup'] }, undefined, 'Skills out of date: bulbboard-council-review; missing: bulbboard-backlog-cleanup; run bulbboard setup.'],
      [{ stale: ['a', 'b', 'c', 'd'], missing: [] }, undefined, 'Skills out of date: a, b and 2 more; run bulbboard setup.'],
    ];
    for (const [skills, command, text] of rows) {
      const item = skillsItem(skills, command);
      assert.equal(item.ok, false);
      assert.equal(item.text, text);
    }
  });

  it('never calls a skill turned off on the Agents page missing or out of date', () => {
    const only = skillsItem({ stale: [], missing: [], off: ['bulbboard-backlog-cleanup', 'bulbboard-council-review'] });
    assert.equal(only.ok, true);
    assert.doesNotMatch(only.text, /missing/i);
    assert.equal(skillsItem({ stale: ['bulbboard-park-finding'], missing: [], off: ['bulbboard-backlog-cleanup'] }).ok, false, 'a stale one still counts');
  });

  it('lets Findings and the setup guide accept a bulbboard-park-finding that is turned off, instead of asking setup to install it', () => {
    assert.equal(parkFindingOff({ skills: { stale: [], missing: [], off: ['bulbboard-park-finding'] } }), true);
    assert.equal(parkFindingOff({ skills: { stale: [], missing: [], off: ['bulbboard-council-review'] } }), false);
    assert.equal(parkFindingOff({ skills: { stale: [], missing: ['bulbboard-park-finding'], off: [] } }), false, 'missing is not off');
    assert.equal(parkFindingOff({}), false);
    const source = readFileSync(path.join(projectRoot, 'public', 'app.js'), 'utf8');
    assert.match(source, /case 'connect':\n\s+return Boolean\(.*parkFindingOff\(s\.setup\)\)/, 'the setup guide’s connect step');
    const state = { setup: { agent: 'claude', claudeVersion: '2.1.1', statusLine: 'bulbboard', skills: { stale: [], missing: [], off: ['bulbboard-park-finding'] }, skill: false, claudeMd: false }, limits: { pauseAt: { fiveHour: 0, sevenDay: 0 } }, startAtLogin: null };
    assert.deepEqual(setupItems(state, (a: string) => a).find((i: { label: string }) => i.label === 'Findings'), { ok: true, label: 'Findings', text: 'The bulbboard-park-finding skill is turned off.' });
  });

  it('is one of the items Health counts: setupItems has it between Plan usage and Findings', () => {
    const state = { setup: { agent: 'claude', claudeVersion: '2.1.1', statusLine: 'bulbboard', skills: { stale: ['x'], missing: [] }, skill: true, claudeMd: true }, limits: { pauseAt: { fiveHour: 0, sevenDay: 0 } }, startAtLogin: null };
    assert.deepEqual(setupItems(state, (a: string) => a).map((i: { label: string }) => i.label), ['claude', 'Plan usage', 'Skills', 'Findings', 'Start at login']);
  });
});

