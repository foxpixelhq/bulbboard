// A fresh install shows only built-ins: setup's skill install into an empty temporary HOME puts exactly the
// skills of skills/ there and nothing else, and the Agents view of that HOME lists only items that are built in,
// every one labelled "Built in". Nothing here touches the real ~/.claude or runs setup against the real HOME.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { originChip as pageChip } from '../public/agents.js';
import { BUILT_IN_AGENTS, readAgentMatrix } from '../src/agentMatrix.ts';
import { type InstallContext, planInstall } from '../src/install.ts';
import { loadCatalog } from '../src/reviewers.ts';
import { readSkills } from '../src/setup.ts';
import { scratch } from './helpers.ts';

const projectRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const originChip = pageChip as (row: unknown) => { group: string; label: string; detail: string };

/** An empty HOME, and an install context that points at it and at a settings folder inside it. */
function freshHome() {
  const home = scratch(null, 'fresh-install');
  mkdirSync(home, { recursive: true });
  const app = path.join(home, '.config', 'bulbboard');
  const ctx: InstallContext = {
    home,
    projectRoot,
    env: { BULBBOARD_HOME: app, PATH: `/usr/bin:${home}/.local/bin` },
    gitName: null,
    exec: async () => ({ code: 0, stdout: '', stderr: '' }),
    portBusy: async () => false,
    uid: 501,
    node: process.execPath,
    os: 'darwin',
  };
  return { home, app, ctx };
}

describe('a fresh install shows only built-ins', () => {
  const shipped = readdirSync(path.join(projectRoot, 'skills'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();

  it('installs exactly the skills in skills/ into an empty HOME, and nothing else', async () => {
    assert.ok(shipped.length >= 4, `the package ships ${shipped.join(', ')}`);
    const { home, ctx } = freshHome();
    assert.equal(existsSync(path.join(home, '.claude')), false, 'the HOME starts empty');
    const steps = await planInstall(ctx, { login: false, statusLine: false, skill: true, cli: false, guardrails: false });
    for (const step of steps) if (['skill', 'council-skills'].includes(step.id)) await step.apply?.();
    const claude = path.join(home, '.claude');
    assert.deepEqual(readdirSync(path.join(claude, 'skills')).sort(), shipped, 'exactly the skills of skills/: none missing, none extra');
    for (const name of shipped) assert.ok(readFileSync(path.join(claude, 'skills', name, 'SKILL.md'), 'utf8').length > 0, `${name} has its SKILL.md`);
    assert.deepEqual(await readSkills(home, path.join(projectRoot, 'skills')), { stale: [], missing: [], off: [] }, 'each is the package’s own copy, file for file');
    assert.deepEqual(readdirSync(claude).sort(), ['skills'], 'no agents, commands or settings of anyone’s were made beside them');
  });

  it('shows only built-in items in the Agents view of that HOME, every one labelled Built in', async () => {
    const { home, app, ctx } = freshHome();
    const steps = await planInstall(ctx, { login: false, statusLine: false, skill: true, cli: false, guardrails: false });
    for (const step of steps) if (['skill', 'council-skills'].includes(step.id)) await step.apply?.();

    const catalog = await loadCatalog(path.join(projectRoot, 'reviewers'), path.join(app, 'reviewers'));
    const matrix = await readAgentMatrix({
      home,
      repos: [],
      orchestrator: path.join(app, 'orchestrator'),
      reviews: path.join(app, 'reviews'),
      cacheFile: path.join(app, 'cache', 'usage.json'),
      reviewRoles: catalog.roles.map((r) => ({ id: r.id, name: r.name, lane: r.lane, defaultModel: r.defaultModel, file: r.file })),
      projectRoot,
      turnedOff: [],
      now: Date.now(),
    });

    assert.deepEqual(matrix.skills.rows.map((r) => r.name).sort(), shipped, 'the skills tab lists the shipped skills and nothing else');
    const roles = catalog.roles.map((r) => r.id);
    assert.ok(roles.length >= 20, 'the package ships its review roles');
    assert.deepEqual(
      matrix.agents.rows.map((r) => r.name).sort(),
      [...BUILT_IN_AGENTS.map((a) => a.name), ...roles].sort(),
      'the agents tab lists Claude Code’s own agents and Bulbboard’s review roles, and nothing of anyone’s',
    );

    for (const row of [...matrix.agents.rows, ...matrix.skills.rows]) {
      assert.equal(row.sources.length, 1, `${row.name} has a definition`);
      assert.notEqual(row.group, 'unknown', `${row.name} is not unknown`);
      assert.notEqual(row.group, 'yours', `${row.name} is not yours`);
      assert.notEqual(row.group, 'web', `${row.name} is not from a plugin`);
      const chip = originChip(row);
      assert.equal(chip.label, 'Built in', `${row.name} is labelled built in: ${chip.label} · ${chip.detail}`);
      assert.match(chip.detail, /^(Bulbboard|Claude Code)$/, row.name);
    }
    assert.ok(matrix.skills.rows.every((r) => originChip(r).detail === 'Bulbboard'), 'skills are Bulbboard’s');
    assert.ok(matrix.skills.rows.every((r) => r.sources[0]!.builtin?.state === 'on'), 'and all of them are on');
  });
});
