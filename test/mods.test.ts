// src/mods.ts: the Claude Code mods that can switch off the worker guard, found on disk where Claude Code
// loads them from, and the warning the checkup and Health give. Each case is a made-up home in a scratch folder.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runCheckup } from '../src/checkup.ts';
import { MODS_ADVICE, type ModsInputs, modsLines, readMods } from '../src/mods.ts';
import type { Runner } from '../src/run.ts';
import { result, scratch } from './helpers.ts';

/** Writes `files` (path relative to `root` → JSON value, or text) under `root`. */
function lay(root: string, files: Record<string, unknown>): void {
  for (const [rel, value] of Object.entries(files)) {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
}

/** A plugin folder: a manifest, and a hooks file that lists a hooks module (a mod) or only command hooks (not one). */
const plugin = (dir: string, name: string, mod: boolean): Record<string, unknown> => ({
  [`${dir}/.claude-plugin/plugin.json`]: { name, version: '0.1.0' },
  [`${dir}/hooks/hooks.json`]: mod ? { modules: ['./register.ts'] } : { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'true' }] }] } },
  ...(mod ? { [`${dir}/hooks/register.ts`]: 'export const register = () => {};\n' } : {}),
});

const installed = (entries: Record<string, { installPath: string; scope?: string; projectPath?: string }>) => ({
  '.claude/plugins/installed_plugins.json': { version: 2, plugins: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, [{ scope: 'user', version: '1.0.0', ...v }]])) },
});

interface Case {
  name: string;
  /** Builds the home's files; `home` is the scratch home, `repo` a repo Bulbboard knows inside it. */
  files: (home: string, repo: string) => Record<string, unknown>;
  env?: (home: string) => NodeJS.ProcessEnv;
  /** Links to make after the files: link path → target, both relative to the home. */
  links?: Record<string, string>;
  /** The mods found, as "name|where" with the where cut to what tells how it loads. */
  mods: string[];
  managed?: boolean;
}

const CASES: Case[] = [
  { name: 'nothing installed', files: () => ({}), mods: [] },
  {
    name: 'installed plugins without a hooks module (skills, command hooks) are not mods',
    files: (home) => ({ ...plugin('.claude/plugins/cache/m/skills-only/1.0.0', 'skills-only', false), ...installed({ 'skills-only@m': { installPath: `${home}/.claude/plugins/cache/m/skills-only/1.0.0` } }) }),
    mods: [],
  },
  {
    name: 'an installed mod',
    files: (home) => ({ ...plugin('.claude/plugins/cache/m/tally/0.1.0', 'tally', true), ...installed({ 'tally@m': { installPath: `${home}/.claude/plugins/cache/m/tally/0.1.0` } }) }),
    mods: ['tally|installed plugin tally@m (~/.claude/plugins/cache/m/tally/0.1.0)'],
  },
  {
    name: 'an installed mod the user settings turn off does not load',
    files: (home) => ({
      ...plugin('.claude/plugins/cache/m/tally/0.1.0', 'tally', true),
      ...installed({ 'tally@m': { installPath: `${home}/.claude/plugins/cache/m/tally/0.1.0` } }),
      '.claude/settings.json': { enabledPlugins: { 'tally@m': false } },
    }),
    mods: [],
  },
  {
    name: 'a project-scope mod counts whatever the user settings say, and names its project',
    files: (home) => ({
      ...plugin('.claude/plugins/cache/m/tally/0.1.0', 'tally', true),
      ...installed({ 'tally@m': { installPath: `${home}/.claude/plugins/cache/m/tally/0.1.0`, scope: 'project', projectPath: `${home}/code/app` } }),
      '.claude/settings.json': { enabledPlugins: { 'tally@m': false } },
    }),
    mods: ['tally|installed plugin tally@m for ~/code/app (~/.claude/plugins/cache/m/tally/0.1.0)'],
  },
  {
    name: 'a manifest that names its hooks file elsewhere',
    files: (home) => ({
      'dev/odd/.claude-plugin/plugin.json': { name: 'odd', hooks: './custom/hooks.json' },
      'dev/odd/custom/hooks.json': { modules: ['./m.ts'] },
      ...installed({ 'odd@m': { installPath: `${home}/dev/odd` } }),
    }),
    mods: ['odd|installed plugin odd@m (~/dev/odd)'],
  },
  {
    name: 'CLAUDE_CODE_PLUGIN_DIRS, from the environment and from the env block of the user settings',
    files: () => ({ ...plugin('dev/a', 'from-env', true), ...plugin('dev/b', 'from-settings', true), '.claude/settings.json': { env: { CLAUDE_CODE_PLUGIN_DIRS: '~/dev/b' } } }),
    env: (home) => ({ CLAUDE_CODE_PLUGIN_DIRS: `${home}/dev/a${path.delimiter}${home}/dev/none` }),
    mods: ['from-env|CLAUDE_CODE_PLUGIN_DIRS (~/dev/a)', 'from-settings|CLAUDE_CODE_PLUGIN_DIRS (~/dev/b)'],
  },
  {
    name: "a plugin in the user's skills folder or a repo's, beside plain skills (Bulbboard's own are plain)",
    files: () => ({ '.claude/skills/bulbboard-park-finding/SKILL.md': '---\nname: bulbboard-park-finding\n---\n', ...plugin('.claude/skills/band', 'band', true), ...plugin('code/app/.claude/skills/shipped', 'shipped', true) }),
    mods: ['band|skills folder (~/.claude/skills/band)', 'shipped|skills folder of ~/code/app (~/code/app/.claude/skills/shipped)'],
  },
  {
    name: 'a mod a session wrote',
    files: () => plugin('.claude/dev-mods/5f0c2a9e/pane', 'pane', true),
    mods: ['pane|written by a session (~/.claude/dev-mods/5f0c2a9e/pane)'],
  },
  {
    name: 'a mod linked into the skills folder: the link is followed',
    files: () => plugin('dev/linked', 'linked', true),
    links: { '.claude/skills/linked': 'dev/linked' },
    mods: ['linked|skills folder (~/.claude/skills/linked)'],
  },
  {
    name: 'a folder found twice is one mod',
    files: (home) => ({ ...plugin('dev/a', 'twice', true), ...installed({ 'twice@m': { installPath: `${home}/dev/a` } }) }),
    env: (home) => ({ CLAUDE_CODE_PLUGIN_DIRS: `${home}/dev/a` }),
    mods: ['twice|installed plugin twice@m (~/dev/a)'],
  },
  {
    name: 'with managed settings: still listed, and the warning says the built-in guard is loaded',
    files: (home) => ({ ...plugin('dev/a', 'tally', true), ...installed({ 'tally@m': { installPath: `${home}/dev/a` } }), 'managed/managed-settings.json': {} }),
    mods: ['tally|installed plugin tally@m (~/dev/a)'],
    managed: true,
  },
];

describe('Claude Code mods and the worker guard', () => {
  it('finds the mods where Claude Code loads them from, and only those', async (t) => {
    for (const c of CASES) {
      const home = scratch(t, 'mods');
      const repo = path.join(home, 'code', 'app');
      lay(home, c.files(home, repo));
      for (const [link, target] of Object.entries(c.links ?? {})) {
        mkdirSync(path.dirname(path.join(home, link)), { recursive: true });
        symlinkSync(path.join(home, target), path.join(home, link));
      }
      const inputs: ModsInputs = { home, env: c.env?.(home) ?? {}, managedDir: path.join(home, 'managed'), repos: [repo] };
      const note = await readMods(inputs);
      assert.deepEqual(note?.mods.map((m) => `${m.name}|${m.where}`) ?? [], c.mods, c.name);
      if (!note) continue;
      // The warning names every mod, says what it can do to the guard, and says what to do.
      for (const m of note.mods) assert.ok(note.text.includes(m.name), `${c.name}: names ${m.name}`);
      assert.match(note.text, /push, merge or open a pull request without asking/, c.name);
      assert.equal(note.advice, MODS_ADVICE);
      assert.equal(note.managed.length > 0, c.managed === true, c.name);
      assert.match(note.text, c.managed ? /Managed settings are present .* built-in guard/ : /none is set here/, c.name);
    }
  });

  it('the checkup carries the warning with a mod and none without, beside the checks, not as a changed surface', async (t) => {
    const runner: Runner = async (_command, args) => (args[0] === '--version' ? result({ stdout: '2.1.331' }) : result({ stdout: '[]' }));
    const base = { run: runner, timeoutMs: 1000, limits: null, transcripts: null };
    const home = scratch(t, 'mods-checkup');
    const mods: ModsInputs = { home, env: {}, managedDir: path.join(home, 'managed') };

    const without = await runCheckup({ ...base, mods });
    assert.equal(without.mods, null);
    assert.deepEqual(modsLines(without.mods), [], 'bulbboard checkup prints no mods line');

    lay(home, { ...plugin('dev/a', 'tally', true), ...installed({ 'tally@m': { installPath: `${home}/dev/a` } }) });
    const withMod = await runCheckup({ ...base, mods });
    assert.deepEqual(withMod.mods?.mods.map((m) => m.name), ['tally']);
    assert.deepEqual(withMod.checks.map((c) => c.surface), without.checks.map((c) => c.surface), 'no check of its own: a mod is no Claude Code change');
    // What bulbboard checkup prints (src/actions/health.ts): the warning, then what to do.
    assert.deepEqual(modsLines(withMod.mods), [`WARN  Mods: ${withMod.mods!.text}`, `      ${MODS_ADVICE}`]);
    // Left out, not looked for.
    assert.equal((await runCheckup(base)).mods, null);
  });
});
