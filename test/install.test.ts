import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { PARK_FINDING } from '../src/brand.ts';
import { COPY_MARK, copySkill } from '../src/skillCopy.ts';
import { CLAUDE_MD_LINE, COUNCIL_SKILLS, type InstallContext, findingsOffer, launchAgentPlist, guardrailLines, planInstall, planRemove, setStartAtLogin, wrapperPair } from '../src/install.ts';
import { installInfo, stableNode } from '../src/installKind.ts';
import { run } from '../src/run.ts';
import { claudeForServer } from '../src/serverPath.ts';
import { shellInner } from '../src/shellQuote.ts';
import { readSetup } from '../src/setup.ts';
import { type StatusLineKind, parseStatusLine, statusLineKind, statusLineText } from '../src/statusLine.ts';
import { removedLater, result, scratch } from './helpers.ts';

const projectRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
/** The node that ran setup: a version manager's, which a login shell does not find. */
const FAKE_NODE = '/Users/ada/.nvm/versions/node/v24.3.0/bin/node';
const ALL = { login: true, statusLine: true, skill: true, cli: true, guardrails: true };

function context(extra: Partial<InstallContext> = {}) {
  const home = scratch(null, 'install');
  mkdirSync(path.join(home, 'Documents', 'GitHub'), { recursive: true });
  const calls: string[][] = [];
  const ctx: InstallContext = {
    home,
    projectRoot,
    env: { BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), PATH: `/usr/bin:${home}/.local/bin` },
    gitName: 'Ada Lovelace',
    exec: async (command, args) => {
      // Reading whether iCloud syncs Documents (src/macAccess.ts) changes nothing, so it is not recorded.
      if (command !== 'xattr') calls.push([command, ...args]);
      return { code: 0, stdout: '', stderr: '' };
    },
    portBusy: async () => false,
    uid: 501,
    node: FAKE_NODE,
    os: 'darwin', // the LaunchAgent steps below are macOS's, on whatever machine the tests run
    ...extra,
  };
  return { ctx, home, calls };
}

/** Every file and folder under `dir`, relative and sorted: what a step wrote, wherever it wrote it. */
const tree = (dir: string): string[] => (readdirSync(dir, { recursive: true }) as string[]).sort();

async function applyAll(steps: Array<{ apply?: () => Promise<void> }>) {
  for (const step of steps) await step.apply?.();
}

describe('planInstall', () => {
  it('trusts no folder from inside a Claude Code session, or before Claude Code made its config', async () => {
    const { ctx, home } = context();
    const none = (await planInstall(ctx, ALL)).find((s) => s.id === 'trust')!;
    assert.equal(none.apply, undefined);
    assert.match(none.detail, /is not there yet: run claude once/);
    writeFileSync(path.join(home, '.claude.json'), '{"projects": {}}\n');
    for (const env of [{ CLAUDE_CODE_SESSION_ID: 'abc' }, { CLAUDECODE: '1' }]) {
      const step = (await planInstall({ ...ctx, env: { ...ctx.env, ...env } }, ALL)).find((s) => s.id === 'trust')!;
      assert.equal(step.apply, undefined, JSON.stringify(env));
      assert.match(step.detail, /inside a Claude Code session, which never trusts a folder\. Trust them on the page/);
    }
    assert.equal(readFileSync(path.join(home, '.claude.json'), 'utf8'), '{"projects": {}}\n');
  });

  it('changes nothing while planning, then sets everything up, and a second run finds nothing to do', async () => {
    const { ctx, home, calls } = context();
    // Claude Code ran once: its config is there, with nothing trusted.
    const claudeJson = `${JSON.stringify({ numStartups: 1, projects: {} }, null, 2)}\n`;
    writeFileSync(path.join(home, '.claude.json'), claudeJson, { mode: 0o600 });
    const steps = await planInstall(ctx, ALL);
    assert.deepEqual(steps.map((s) => s.label), ['Settings', 'Findings skill', 'CLAUDE.md', 'Council skills', 'Guardrails', 'Status line', 'Command', 'Runtime', 'Start at login', 'Folder trust']);
    assert.ok(steps.every((s) => s.apply));
    assert.deepEqual(tree(home), ['.claude.json', 'Documents', path.join('Documents', 'GitHub')], 'planning wrote nothing anywhere in the home folder');
    assert.equal(readFileSync(path.join(home, '.claude.json'), 'utf8'), claudeJson);

    await applyAll(steps);
    const settings = JSON.parse(readFileSync(path.join(home, '.config', 'bulbboard', 'settings.json'), 'utf8'));
    assert.deepEqual(settings, { roots: ['~/Documents/GitHub'], operatorName: 'Ada Lovelace' });
    const memory = readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8');
    assert.match(memory, /bulbboard-park-finding skill/);
    assert.ok(memory.includes(`@${path.join(home, '.config', 'bulbboard', 'guardrails.md')}\n`), 'imports the guardrails');
    assert.match(memory, /bin\/bulbboard\.mjs' guardrail "<what went wrong>" --rule/);
    const claudeSettings = JSON.parse(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(claudeSettings.statusLine, { type: 'command', command: `'${FAKE_NODE}' '${path.join(projectRoot, 'bin', 'statusline.mjs')}'`, refreshInterval: 30 });
    const command = path.join(home, '.local', 'bin', 'bulbboard');
    assert.deepEqual(wrapperPair(readFileSync(command, 'utf8')), { node: FAKE_NODE, script: path.join(projectRoot, 'bin', 'bulbboard.mjs') }, 'a command that runs the recorded node');
    assert.equal(lstatSync(command).mode & 0o777, 0o755, 'runnable');
    const plist = readFileSync(path.join(home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist'), 'utf8');
    assert.ok(plist.includes(`exec '${FAKE_NODE}' '${path.join(projectRoot, 'bin', 'bulbboard.mjs')}' serve`), 'the absolute node and script, not whatever a login shell finds');
    assert.doesNotMatch(plist, /exec node /);
    assert.deepEqual(calls, [['launchctl', 'bootstrap', 'gui/501', path.join(home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist')]]);
    // Bulbboard's own two folders, made and trusted for Claude Code; nothing else in its config changed.
    const real = realpathSync(home);
    const trusted = JSON.parse(readFileSync(path.join(home, '.claude.json'), 'utf8'));
    assert.deepEqual(trusted, {
      numStartups: 1,
      projects: {
        [path.join(real, '.config', 'bulbboard', 'orchestrator')]: { hasTrustDialogAccepted: true },
        [path.join(real, '.config', 'bulbboard', 'reviews')]: { hasTrustDialogAccepted: true },
      },
    });

    const again = await planInstall(ctx, ALL);
    assert.deepEqual(again.filter((s) => s.apply).map((s) => s.label), []);
  });

  it('keeps your own status line and other settings, and backs the file up before changing it', async () => {
    const { ctx, home } = context();
    mkdirSync(path.join(home, '.claude'));
    const file = path.join(home, '.claude', 'settings.json');
    writeFileSync(file, JSON.stringify({ statusLine: { type: 'command', command: '~/bin/my-line.sh' } }));
    const kept = (await planInstall(ctx, { ...ALL, login: false })).find((s) => s.label === 'Status line')!;
    assert.equal(kept.apply, undefined);
    assert.match(kept.detail, /your own status line/);

    writeFileSync(file, JSON.stringify({ model: 'opus' }));
    await applyAll(await planInstall(ctx, { ...ALL, login: false }));
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).model, 'opus');
    assert.deepEqual(JSON.parse(readFileSync(`${file}.before-bulbboard`, 'utf8')), { model: 'opus' });
  });

  it('writes the LaunchAgent but does not start it while a server already holds the port', async () => {
    const { ctx, calls } = context({ portBusy: async () => true });
    const step = (await planInstall(ctx, { login: true, statusLine: false, skill: false, cli: false, guardrails: false })).find((s) => s.label === 'Start at login')!;
    assert.match(step.detail, /Port 4747 is in use/);
    await step.apply!();
    assert.deepEqual(calls.filter((c) => c[1] !== 'print'), [], 'not started (only asked: launchctl print changes nothing)');
    assert.equal(readFileSync(path.join(ctx.home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist'), 'utf8'), launchAgentPlist(ctx), 'but written');
  });

  it('keeps a findings or park rule of your own in CLAUDE.md and adds no second one', async () => {
    const rows: Array<[string, boolean]> = [
      ['Anything outside the task goes to my /park-finding skill.\n', true],
      ['Use park_finding for stray bugs.\n', true],
      ['Park Finding results in ~/notes.\n', true],
      ['Put leads in the Findings Inbox.\n', true],
      ['Nothing about parking here, only a finding of fact.\n', false],
    ];
    for (const [memory, keeps] of rows) {
      const { ctx, home } = context();
      mkdirSync(path.join(home, '.claude'));
      const file = path.join(home, '.claude', 'CLAUDE.md');
      writeFileSync(file, memory);
      const step = (await planInstall(ctx, { ...ALL, guardrails: false })).find((s) => s.id === 'claude-md')!;
      await step.apply?.();
      const after = readFileSync(file, 'utf8');
      if (keeps) {
        assert.equal(step.apply, undefined, memory);
        assert.match(step.detail, /findings or park rule of your own, so it is kept and no second rule is added/, memory);
        assert.equal(after, memory, 'the file is untouched');
      } else {
        assert.ok(step.apply, memory);
        assert.equal(after, `${memory}${CLAUDE_MD_LINE}\n`, memory);
      }
    }
  });

  it('says what a findings folder it did not create holds, and by default leaves it alone with a folder of its own; adopting it is a choice, which the setup guide asks until it is answered', async () => {
    const foreign = (home: string, names: string[]) => {
      mkdirSync(path.join(home, '.claude', 'findings'), { recursive: true });
      for (const name of names) writeFileSync(path.join(home, '.claude', 'findings', name), '{}');
    };
    const rows: Array<{ names: string[] | null; findings?: 'adopt' | 'own'; saved: Record<string, unknown>; said: RegExp | null }> = [
      { names: ['a.json', 'b.json', 'c.json'], saved: { findingsDir: '~/.config/bulbboard/findings' }, said: /~\/\.claude\/findings holds 3 files that Bulbboard did not create\. Start with an empty Inbox: your 3 files stay where they are, and Bulbboard uses its own folder ~\/\.config\/bulbboard\/findings/ },
      { names: ['a.json', 'b.json', 'c.json'], findings: 'own', saved: { findingsDir: '~/.config/bulbboard/findings' }, said: /holds 3 files/ },
      { names: ['a.json'], findings: 'adopt', saved: {}, said: /~\/\.claude\/findings holds 1 file that Bulbboard did not create\. Use my existing findings: the Inbox shows them.*Your files stay where they are\./ },
      { names: [], saved: {}, said: null },
      { names: null, saved: {}, said: null },
    ];
    const open = { status: null, findings: null };
    for (const row of rows) {
      const { ctx, home } = context();
      if (row.names) foreign(home, row.names);
      const asked = row.names?.length ? { dir: '~/.claude/findings', count: row.names.length } : null;
      // The guide asks on a first start with no settings file, as setup in a terminal does.
      assert.deepEqual(await findingsOffer({ home, env: ctx.env, savedFindingsDir: undefined, guide: open }), asked, JSON.stringify(row));
      const settings = (await planInstall(ctx, { ...ALL, ...(row.findings ? { findings: row.findings } : {}) })).find((s) => s.id === 'settings')!;
      if (row.said) assert.match(settings.detail, row.said, JSON.stringify(row));
      else assert.doesNotMatch(settings.detail, /findings/i, JSON.stringify(row));
      await settings.apply!();
      const saved = JSON.parse(readFileSync(path.join(home, '.config', 'bulbboard', 'settings.json'), 'utf8')) as Record<string, unknown>;
      assert.equal(saved.findingsDir, row.saved.findingsDir, JSON.stringify(row));
      // After setup: still asked while setup's own folder is only its default and the guide has not ended; adopted, it is answered.
      const offer = (guide: { status: string | null; findings: string | null }) => findingsOffer({ home, env: ctx.env, savedFindingsDir: saved.findingsDir as string | undefined, guide });
      assert.deepEqual(await offer(open), row.findings === 'adopt' ? null : asked, JSON.stringify(row));
      assert.equal(await offer({ status: 'finished', findings: null }), null, 'a guide that ended asks no more');
      assert.equal(await offer({ status: null, findings: 'own' }), null, 'answered in the guide');
      assert.deepEqual(await offer({ status: 'skipped', findings: 'pending' }), row.names?.length ? asked : null, 'asked at an earlier start and not answered: still asked, whatever was saved since');
      if (row.names) assert.deepEqual(readdirSync(path.join(home, '.claude', 'findings')).sort(), [...row.names].sort(), 'the other tool’s folder is not touched');
    }
  });

});

describe('the council skills', () => {
  const skillFile = (home: string, name: string) => path.join(home, '.claude', 'skills', name, 'SKILL.md');
  const ours = (name: string) => readFileSync(path.join(projectRoot, 'skills', name, 'SKILL.md'), 'utf8');

  it('copies bulbboard-council-review, bulbboard-council-analysis and bulbboard-backlog-cleanup into the scratch home, updates an unedited copy of an older version, and leaves an up-to-date one', async () => {
    const { ctx, home } = context();
    const step = (await planInstall(ctx, ALL)).find((s) => s.label === 'Council skills')!;
    assert.equal(step.id, 'council-skills');
    assert.match(step.detail, /Copy bulbboard-council-review, bulbboard-council-analysis and bulbboard-backlog-cleanup to /);
    await step.apply!();
    for (const name of COUNCIL_SKILLS) {
      assert.equal(readFileSync(skillFile(home, name), 'utf8'), ours(name), name);
      assert.ok(existsSync(path.join(path.dirname(skillFile(home, name)), COPY_MARK)), `${name}: marked as setup's copy`);
    }
    assert.match(ours('bulbboard-council-review'), /^---\nname: bulbboard-council-review\ndescription: Use when /);
    assert.match(ours('bulbboard-council-analysis'), /^---\nname: bulbboard-council-analysis\ndescription: Use before /);
    assert.match(ours('bulbboard-council-review'), /bulbboard council-review/);
    assert.match(ours('bulbboard-council-analysis'), /bulbboard council-analysis/);

    const fresh = (await planInstall(ctx, ALL)).find((s) => s.label === 'Council skills')!;
    assert.equal(fresh.apply, undefined, 'nothing to do');
    assert.match(fresh.detail, /up to date/);

    // What an older Bulbboard's setup left: its own copy, with its mark, of a text that has changed since.
    const older = scratch(null, 'older-package');
    mkdirSync(path.join(older, 'bulbboard-council-analysis'));
    writeFileSync(path.join(older, 'bulbboard-council-analysis', 'SKILL.md'), 'an older copy\n');
    await copySkill(path.join(older, 'bulbboard-council-analysis'), path.dirname(skillFile(home, 'bulbboard-council-analysis')));
    const stale = (await planInstall(ctx, ALL)).find((s) => s.label === 'Council skills')!;
    assert.match(stale.detail, /^Update bulbboard-council-analysis in /);
    await stale.apply!();
    assert.equal(readFileSync(skillFile(home, 'bulbboard-council-analysis'), 'utf8'), ours('bulbboard-council-analysis'));
    assert.equal((await planInstall(ctx, ALL)).find((s) => s.label === 'Council skills')!.apply, undefined, 'up to date again');
    assert.equal((await planInstall(ctx, { ...ALL, skill: false })).find((s) => s.label === 'Council skills'), undefined, '--no-skill leaves them out');
  });

  it('never replaces or removes a same-named skill it did not write, nor a copy you edited, and says so', async () => {
    const cases: Array<[string, (dir: string) => Promise<void>]> = [
      ['a skill of your own', async (dir) => {
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: mine\n---\nmy own skill\n');
      }],
      ['a copy of ours you edited', async (dir) => {
        await copySkill(path.join(projectRoot, 'skills', path.basename(dir)), dir);
        writeFileSync(path.join(dir, 'SKILL.md'), 'my own edit\n');
      }],
    ];
    for (const [what, make] of cases) {
      const { ctx, home } = context();
      const dirOf = (name: string) => path.dirname(skillFile(home, name));
      const theirs = [PARK_FINDING, 'bulbboard-council-review'];
      for (const name of theirs) await make(dirOf(name));
      const before = Object.fromEntries(theirs.map((name) => [name, readFileSync(skillFile(home, name), 'utf8')]));
      const steps = await planInstall(ctx, ALL);
      const findings = steps.find((s) => s.id === 'skill')!;
      const council = steps.find((s) => s.id === 'council-skills')!;
      assert.equal(findings.apply, undefined, `${what}: nothing to apply for the findings skill`);
      assert.equal(findings.detail, `${dirOf(PARK_FINDING)} holds a skill Bulbboard did not write (or edited since), so setup leaves it alone. Move it away to have Bulbboard's copied there.`, what);
      assert.match(council.detail, /^Copy bulbboard-council-analysis and bulbboard-backlog-cleanup to /, `${what}: the others are still copied`);
      assert.ok(council.detail.includes(`${dirOf('bulbboard-council-review')} holds a skill Bulbboard did not write (or edited since), so setup leaves it alone.`), what);
      await applyAll(steps);
      for (const name of theirs) assert.equal(readFileSync(skillFile(home, name), 'utf8'), before[name], `${what}: ${name} left as it was`);
      assert.equal(readFileSync(skillFile(home, 'bulbboard-council-analysis'), 'utf8'), ours('bulbboard-council-analysis'), what);
      assert.ok(readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8').includes(CLAUDE_MD_LINE), `${what}: the CLAUDE.md line is still added`);

      const remove = await planRemove(ctx);
      assert.equal(remove.find((s) => s.id === 'skill'), undefined, `${what}: --remove leaves the findings skill`);
      assert.doesNotMatch(remove.find((s) => s.id === 'council-skills')!.detail, /bulbboard-council-review/, what);
      await applyAll(remove);
      for (const name of theirs) assert.equal(readFileSync(skillFile(home, name), 'utf8'), before[name], `${what}: ${name} survives --remove`);
      assert.equal(existsSync(dirOf('bulbboard-council-analysis')), false, `${what}: setup's own copy goes`);
    }
  });

  it('removes only a copy that is still ours', async () => {
    const { ctx, home } = context();
    await applyAll(await planInstall(ctx, ALL));
    writeFileSync(skillFile(home, 'bulbboard-council-review'), 'my own edit\n');
    const step = (await planRemove(ctx)).find((s) => s.label === 'Council skills')!;
    assert.match(step.detail, /Remove .*bulbboard-council-analysis/);
    assert.doesNotMatch(step.detail, /bulbboard-council-review/);
    await step.apply!();
    assert.equal(existsSync(path.dirname(skillFile(home, 'bulbboard-council-analysis'))), false);
    assert.equal(readFileSync(skillFile(home, 'bulbboard-council-review'), 'utf8'), 'my own edit\n', 'an edited copy is yours now');
  });
});

describe('planRemove', () => {
  it('takes back only what setup added', async () => {
    const { ctx, home } = context();
    await applyAll(await planInstall(ctx, ALL));
    const memory = path.join(home, '.claude', 'CLAUDE.md');
    const guardrails = guardrailLines({ node: FAKE_NODE, script: path.join(projectRoot, 'bin', 'bulbboard.mjs') }, path.join(home, '.config', 'bulbboard', 'guardrails.md'));
    writeFileSync(memory, `# Mine\n${CLAUDE_MD_LINE}\n- my own rule\n${guardrails}`);

    const steps = await planRemove(ctx);
    assert.deepEqual(steps.map((s) => s.label), ['Start at login', 'Status line', 'Findings skill', 'Council skills', 'Guardrails', 'CLAUDE.md', 'Command', 'Runtime', 'Kept']);
    await applyAll(steps);
    assert.equal(readFileSync(memory, 'utf8'), '# Mine\n- my own rule\n');
    assert.equal(JSON.parse(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).statusLine, undefined);
    assert.throws(() => lstatSync(path.join(home, '.local', 'bin', 'bulbboard')));
    assert.ok(lstatSync(path.join(home, '.config', 'bulbboard', 'settings.json')).isFile(), 'settings are kept');
  });
});

describe('setStartAtLogin', () => {
  const agent = (home: string) => path.join(home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist');

  it('writes the LaunchAgent for the next login and starts nothing now: the server that answers is this one', async () => {
    const { ctx, home, calls } = context();
    const result = await setStartAtLogin(ctx, true);
    assert.equal(result.ok, true);
    assert.equal(readFileSync(agent(home), 'utf8'), launchAgentPlist(ctx));
    assert.match(result.message, /next login/);
    assert.deepEqual(calls, [], 'no launchctl: bootstrap would start a second server, bootout would stop this one');
  });

  it('turned off, removes the LaunchAgent and stops nothing: the server runs on until you stop it', async () => {
    const { ctx, home, calls } = context();
    await setStartAtLogin(ctx, true);
    const result = await setStartAtLogin(ctx, false);
    assert.equal(result.ok, true);
    assert.equal(existsSync(agent(home)), false);
    assert.match(result.message, /keeps running/);
    assert.deepEqual(calls, []);
  });

  it('rewrites a LaunchAgent that starts another copy of Bulbboard, and says when nothing changes', async () => {
    const { ctx, home } = context();
    mkdirSync(path.dirname(agent(home)), { recursive: true });
    writeFileSync(agent(home), launchAgentPlist({ ...ctx, projectRoot: '/elsewhere/bulbboard' }));
    await setStartAtLogin(ctx, true);
    assert.equal(readFileSync(agent(home), 'utf8'), launchAgentPlist(ctx));
    assert.match((await setStartAtLogin(ctx, true)).message, /already starts at login/);
    await setStartAtLogin(ctx, false);
    assert.match((await setStartAtLogin(ctx, false)).message, /already does not start at login/);
  });

  it('writes the launcher the LaunchAgent names again when it is gone or changed, from setup and from the settings', async () => {
    const { ctx, home } = context();
    const launcher = path.join(home, '.config', 'bulbboard', 'Bulbboard');
    await applyAll(await planInstall(ctx, ALL));
    const written = readFileSync(launcher, 'utf8');
    const loginStep = async () => (await planInstall(ctx, ALL)).find((s) => s.id === 'login')!;
    for (const damage of [() => rmSync(launcher), () => writeFileSync(launcher, '#!/bin/sh\n'), () => chmodSync(launcher, 0o600)]) {
      damage();
      const step = await loginStep();
      assert.ok(step.apply, 'setup offers the step, though the plist is current');
      await step.apply();
      assert.equal(readFileSync(launcher, 'utf8'), written);
      assert.ok(lstatSync(launcher).mode & 0o100, 'runnable');
      damage();
      assert.doesNotMatch((await setStartAtLogin(ctx, true)).message, /already/);
      assert.equal(readFileSync(launcher, 'utf8'), written);
    }
    assert.equal((await loginStep()).apply, undefined);
  });
});


const unescapeXml = (text: string) => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

/** ProgramArguments, as launchd reads them. */
function plistArguments(plist: string): string[] {
  const array = /<key>ProgramArguments<\/key>\s*<array>([^]*?)<\/array>/.exec(plist)![1]!;
  return [...array.matchAll(/<string>([^]*?)<\/string>/g)].map((m) => unescapeXml(m[1]!));
}

/** The command the LaunchAgent's login shell runs, as the shell reads it. */
function plistCommand(plist: string): string {
  return unescapeXml(/<string>-lc<\/string>\s*<string>([^]*?)<\/string>/.exec(plist)![1]!);
}

/** The PATH the LaunchAgent gives the server (EnvironmentVariables), or null without one. */
function plistPath(plist: string): string | null {
  const found = /<key>EnvironmentVariables<\/key>\s*<dict>\s*<key>PATH<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1];
  return found === undefined ? null : unescapeXml(found);
}

/** A clone with what setup reads from it: the skill and the two bin files. */
function clone(): string {
  const dir = scratch(null, 'clone');
  cpSync(path.join(projectRoot, 'skills'), path.join(dir, 'skills'), { recursive: true });
  mkdirSync(path.join(dir, 'bin'));
  writeFileSync(path.join(dir, 'bin', 'statusline.mjs'), '// statusline\n');
  // A stand-in for the CLI, which starts the server with `serve`.
  writeFileSync(path.join(dir, 'bin', 'bulbboard.mjs'), "console.log('server started from', process.cwd(), process.argv[2]);\n");
  return dir;
}

describe('the node the server starts with', () => {
  it('is the absolute path of the node that ran setup, in the plist', () => {
    const { ctx, home } = context();
    const plist = launchAgentPlist(ctx);
    assert.ok(plistCommand(plist).endsWith(`exec '${FAKE_NODE}' '${path.join(projectRoot, 'bin', 'bulbboard.mjs')}' serve`));
    // A login shell reads .zprofile (Homebrew's shellenv, say) but not .zshrc: claude is found on the PATH setup records, not by the shell.
    assert.deepEqual(plistArguments(plist).slice(0, 2), [path.join(home, '.config', 'bulbboard', 'Bulbboard'), '-lc'], 'the launcher macOS names the item after, then a login shell');
    assert.ok(plistCommand(plist).startsWith(`PATH='${plistPath(plist)}'; export PATH; `), 'which then sets the recorded PATH, after its own files');
  });

  it('finds claude where only .zshrc puts it on PATH (the official installer), which a login shell alone does not: in the plist, in the server it starts, and in setup’s check', async () => {
    const home = scratch(null, 'zshrc-only');
    const bin = path.join(home, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "claude from .zshrc"\n', { mode: 0o755 });
    writeFileSync(path.join(home, '.zshrc'), 'export PATH="$HOME/.local/bin:$PATH"\n');
    const shell = (env: string[], command: string) => spawnSync('/usr/bin/env', ['-i', `HOME=${home}`, ...env, '/bin/zsh', '-lc', command], { cwd: home, encoding: 'utf8', timeout: 20_000 });
    assert.ok(!shell([], 'command -v claude').stdout.includes(bin), 'a login shell that is not interactive does not read .zshrc');

    // Setup ran in a terminal that did read it; the server's stand-in CLI runs claude as the server would.
    const root = clone();
    writeFileSync(path.join(root, 'bin', 'bulbboard.mjs'), "import { execFileSync } from 'node:child_process';\nconsole.log(execFileSync('claude', { encoding: 'utf8' }).trim());\n");
    const { ctx } = context({ home, projectRoot: root, node: process.execPath, env: { BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), PATH: `${bin}:/usr/bin:/bin` } });
    const plist = launchAgentPlist(ctx);
    const recorded = plistPath(plist)!;
    const node = stableNode(process.execPath).path; // the one setup saves (opt for Homebrew)
    assert.equal(recorded, [bin, path.dirname(node), '/usr/bin', '/bin'].filter((d, i, all) => all.indexOf(d) === i).join(':'), "claude's folder first, then node's, then the terminal's PATH");
    const started = shell([`PATH=${recorded}`], plistCommand(plist));
    assert.equal(started.stdout.trim(), 'claude from .zshrc', started.stderr);

    assert.deepEqual(await claudeForServer(run, home, recorded), { ok: true, claude: path.join(bin, 'claude') }, 'setup’s check finds it');
    const without = await claudeForServer(run, home, '/usr/bin:/bin');
    assert.equal(without.ok, false);
    assert.ok(!without.ok && without.problem.includes('(/usr/bin:/bin)') && /run bulbboard setup there/.test(without.problem), 'and names the PATH and the fix when it does not');
  });

  it('starts that node, from the clone, run as launchd runs it: the login shell reads .zprofile and keeps the recorded PATH', async () => {
    const root = clone();
    writeFileSync(path.join(root, 'bin', 'bulbboard.mjs'), "console.log(process.argv[2], process.env.FROM_PROFILE, process.env.PATH);\n");
    const { ctx, home } = context({ projectRoot: root, node: process.execPath });
    writeFileSync(path.join(home, '.zprofile'), 'export FROM_PROFILE=read PATH=/from/zprofile\n');
    await setStartAtLogin(ctx, true);
    const plist = readFileSync(path.join(home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist'), 'utf8');
    const [program, ...args] = plistArguments(plist);
    const out = execFileSync(program!, args, { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 20_000 });
    assert.equal(out.trim(), `serve read ${plistPath(plist)}`);
  });

  /** Runs the plist's command in a shell: exit status and what it said on stderr. */
  function runPlist(ctx: InstallContext) {
    const out = spawnSync('/bin/sh', ['-c', plistCommand(launchAgentPlist(ctx))], { encoding: 'utf8' });
    return { code: out.status, stderr: out.stderr };
  }

  it('says which node is missing and exits 0, so launchd does not restart it, when that node has moved', () => {
    const root = clone();
    const missing = '/Users/ada/.nvm/versions/node/v24.3.0/bin/node';
    const { code, stderr } = runPlist(context({ projectRoot: root, node: missing }).ctx);
    assert.equal(code, 0, stderr);
    assert.ok(stderr.includes(missing), stderr);
    assert.match(stderr, /bulbboard setup/);
  });

  it('exits 0 with the reason, not 78, when the script is gone (uninstalled or moved): no restart loop', () => {
    const root = clone();
    const { ctx } = context({ projectRoot: root, node: process.execPath });
    rmSync(path.join(root, 'bin', 'bulbboard.mjs'));
    const { code, stderr } = runPlist(ctx);
    assert.equal(code, 0, stderr);
    assert.ok(stderr.includes(path.join(root, 'bin', 'bulbboard.mjs')), stderr);
    assert.match(stderr, /uninstalled or moved/);
  });

  it('a root that is gone does not even reach cd: still exit 0', () => {
    const { ctx } = context({ projectRoot: '/nonexistent/bulbboard', node: process.execPath });
    assert.equal(runPlist(ctx).code, 0);
  });

  it('is remembered for the Mac app by setup, and set again when node has moved', async () => {
    const { ctx, home } = context();
    const file = path.join(home, '.config', 'bulbboard', 'runtime.json');
    const first = (await planInstall(ctx, ALL)).find((s) => s.label === 'Runtime')!;
    assert.ok(first.apply);
    assert.ok(first.detail.includes(FAKE_NODE));
    await first.apply();
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
      kind: installInfo({ root: projectRoot, execPath: FAKE_NODE }).kind,
      node: FAKE_NODE,
      root: projectRoot,
      path: `${path.dirname(FAKE_NODE)}:/usr/bin:${home}/.local/bin`,
    });
    assert.equal((await planInstall(ctx, ALL)).find((s) => s.label === 'Runtime')!.apply, undefined, 'nothing to change');

    const upgraded = { ...ctx, node: '/Users/ada/.nvm/versions/node/v24.9.0/bin/node' };
    await (await planInstall(upgraded, ALL)).find((s) => s.label === 'Runtime')!.apply!();
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).node, upgraded.node);
  });

  it('is written into a new LaunchAgent after an nvm upgrade, and the old agent is replaced', async () => {
    const { ctx, home, calls } = context();
    await applyAll(await planInstall(ctx, ALL));
    calls.length = 0;
    const upgraded = { ...ctx, node: '/Users/ada/.nvm/versions/node/v24.9.0/bin/node' };
    await applyAll(await planInstall(upgraded, ALL));
    const plist = readFileSync(path.join(home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist'), 'utf8');
    assert.ok(plist.includes('v24.9.0/bin/node'));
    assert.ok(!plist.includes('v24.3.0'));
    assert.deepEqual(calls.map((c) => c[1]), ['bootout', 'bootstrap']);
  });

  it('is taken back with the rest: --remove deletes the remembered node', async () => {
    const { ctx, home } = context();
    await applyAll(await planInstall(ctx, ALL));
    await applyAll(await planRemove(ctx));
    assert.equal(existsSync(path.join(home, '.config', 'bulbboard', 'runtime.json')), false);
  });
});

describe('setup after the clone moved', () => {
  const memoryOf = (home: string) => path.join(home, '.claude', 'CLAUDE.md');

  /** Set up from a clone, put the user's own lines around Bulbboard's, and move the clone. */
  async function moved() {
    const before = clone();
    const { ctx, home } = context({ projectRoot: before });
    mkdirSync(path.join(home, '.claude'), { recursive: true });
    writeFileSync(memoryOf(home), '# Mine\n- my own rule\n');
    writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus' }));
    await applyAll(await planInstall(ctx, ALL));
    const after = path.join(path.dirname(before), `moved-${path.basename(before)}`);
    renameSync(before, after);
    removedLater(after);
    // A line of the user's own after Bulbboard's, which setup must not touch.
    writeFileSync(memoryOf(home), `${readFileSync(memoryOf(home), 'utf8')}- another own rule, mentions ${before}\n`);
    return { ctx: { ...ctx, projectRoot: after }, home, before, after };
  }

  it('moves all four places, and the command link, to the new folder', async () => {
    const { ctx, home, before, after } = await moved();
    const steps = await planInstall(ctx, ALL);
    await applyAll(steps);

    const plist = readFileSync(path.join(home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist'), 'utf8');
    assert.ok(plist.includes(after) && !plist.includes(before), 'plist');
    const claudeSettings = JSON.parse(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
    assert.equal(claudeSettings.statusLine.command, `'${FAKE_NODE}' '${path.join(after, 'bin', 'statusline.mjs')}'`, 'statusLine');
    assert.equal(claudeSettings.model, 'opus', 'other settings stay');
    const memory = readFileSync(memoryOf(home), 'utf8');
    assert.ok(memory.includes(`'${FAKE_NODE}' '${path.join(after, 'bin', 'bulbboard.mjs')}' guardrail "<what went wrong>"`), 'the guardrail line');
    assert.ok(!memory.includes(`'${path.join(before, 'bin', 'bulbboard.mjs')}'`));
    assert.equal(JSON.parse(readFileSync(path.join(home, '.config', 'bulbboard', 'runtime.json'), 'utf8')).root, after, 'what the Mac app reads');
    assert.equal(wrapperPair(readFileSync(path.join(home, '.local', 'bin', 'bulbboard'), 'utf8'))?.script, path.join(after, 'bin', 'bulbboard.mjs'), 'the command');

    assert.deepEqual((await planInstall(ctx, ALL)).filter((s) => s.apply).map((s) => s.label), [], 'a second run finds nothing to do');
  });

  it('rewrites only the lines Bulbboard wrote, and keeps a copy of each file the first time', async () => {
    const { ctx, home, before } = await moved();
    const memoryBefore = readFileSync(memoryOf(home), 'utf8');
    await applyAll(await planInstall(ctx, ALL));
    const memory = readFileSync(memoryOf(home), 'utf8');
    const isGuardrail = (line: string) => line.includes('guardrail "<what went wrong>"');
    assert.deepEqual(memory.split('\n').filter((l) => !isGuardrail(l)), memoryBefore.split('\n').filter((l) => !isGuardrail(l)), 'every other line is as it was');
    assert.ok(memory.includes(`- another own rule, mentions ${before}\n`));
    assert.equal(readFileSync(`${memoryOf(home)}.before-bulbboard`, 'utf8'), memoryBefore, 'the copy holds the file as it was');
    assert.deepEqual(JSON.parse(readFileSync(path.join(home, '.claude', 'settings.json.before-bulbboard'), 'utf8')), { model: 'opus' }, 'the first copy stays');
  });

  it('leaves a guardrail line that is not exactly the one Bulbboard writes', async () => {
    const { ctx, home } = await moved();
    const own =
      `- When the user corrects a mistake, record it with '/elsewhere/bin/bulbboard.mjs' guardrail "x"\n` +
      `- Record guardrails: '/elsewhere/tool.mjs' guardrail "<what went wrong>" --rule "<what to do instead>" (add --repo <repo> when it only applies there).\n`;
    writeFileSync(memoryOf(home), readFileSync(memoryOf(home), 'utf8') + own);
    await applyAll(await planInstall(ctx, ALL));
    assert.ok(readFileSync(memoryOf(home), 'utf8').endsWith(own));
  });

  it('leaves a status line of your own, even one named bin/statusline.mjs', async () => {
    const { ctx, home } = await moved();
    const mine = scratch(null, 'own-line');
    mkdirSync(path.join(mine, 'bin'));
    writeFileSync(path.join(mine, 'bin', 'statusline.mjs'), '// my own\n');
    const file = path.join(home, '.claude', 'settings.json');
    writeFileSync(file, JSON.stringify({ statusLine: { type: 'command', command: path.join(mine, 'bin', 'statusline.mjs') } }));
    const step = (await planInstall(ctx, ALL)).find((s) => s.label === 'Status line')!;
    assert.equal(step.apply, undefined);
    assert.match(step.detail, /your own status line/);
  });

  it('leaves a command link that is not Bulbboard’s, and one that points at a clone that still exists', async () => {
    const { ctx, home } = await moved();
    const link = path.join(home, '.local', 'bin', 'bulbboard');
    renameSync(link, `${link}.old`);
    symlinkSync(process.execPath, link);
    assert.equal((await planInstall(ctx, ALL)).find((s) => s.label === 'Command')!.apply, undefined);
    renameSync(link, `${link}.other`);
    const other = clone();
    symlinkSync(path.join(other, 'bin', 'bulbboard.mjs'), link);
    assert.equal((await planInstall(ctx, ALL)).find((s) => s.label === 'Command')!.apply, undefined);
  });

  it('is taken back by --remove too, whichever clone wrote the lines', async () => {
    const { ctx, home } = await moved();
    await applyAll(await planRemove(ctx));
    const memory = readFileSync(memoryOf(home), 'utf8');
    assert.doesNotMatch(memory, /guardrail "<what went wrong>"/);
    assert.doesNotMatch(memory, /bulbboard-park-finding/);
    assert.equal(JSON.parse(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).statusLine, undefined);
    assert.match(memory, /# Mine\n- my own rule\n/);
  });
});

describe('the bulbboard command in ~/.local/bin', () => {
  it('runs the node setup recorded, not a node first on PATH that exits 1; the next setup replaces a link of the form before, and --remove takes it back', async () => {
    const root = clone();
    const script = path.join(root, 'bin', 'bulbboard.mjs');
    writeFileSync(script, `#!/usr/bin/env node\n${readFileSync(script, 'utf8')}`);
    chmodSync(script, 0o755);
    const { ctx, home } = context({ projectRoot: root, node: process.execPath });
    const command = path.join(home, '.local', 'bin', 'bulbboard');
    mkdirSync(path.dirname(command), { recursive: true });
    symlinkSync(script, command); // what setup wrote before
    // A version manager's older default node, first on PATH: it refuses to run anything.
    const old = scratch(null, 'old-node');
    writeFileSync(path.join(old, 'node'), '#!/bin/sh\necho "this node is too old" >&2\nexit 1\n', { mode: 0o755 });
    const bulbboard = () => spawnSync(command, ['serve'], { cwd: home, env: { HOME: home, PATH: `${old}:/usr/bin:/bin` }, encoding: 'utf8', timeout: 20_000 });
    assert.equal(bulbboard().status, 1, 'the link runs the first node on PATH');

    const step = (await planInstall(ctx, ALL)).find((s) => s.id === 'cli')!;
    assert.match(step.detail, /is a link to .*bulbboard\.mjs; write it again as a small script that runs .* with .*node, whichever node is first on PATH/);
    const cliBefore = readFileSync(script, 'utf8');
    await step.apply!();
    assert.ok(lstatSync(command).isFile(), 'the link itself is replaced by a file');
    assert.equal(readFileSync(script, 'utf8'), cliBefore, 'not written through the link into the CLI');
    assert.deepEqual(readdirSync(path.dirname(command)), ['bulbboard'], 'no temp file left beside it');
    const ran = bulbboard();
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stdout, /^server started from .* serve$/m, 'the recorded node ran the CLI with the words given');
    assert.equal((await planInstall(ctx, ALL)).find((s) => s.id === 'cli')!.apply, undefined, 'a second setup leaves it');

    const remove = (await planRemove(ctx)).find((s) => s.id === 'cli')!;
    await remove.apply!();
    assert.throws(() => lstatSync(command), 'taken back');
  });
});

describe('setup rewrites the guardrail line of another install (src/brand.ts)', () => {
  const memoryOf = (home: string) => path.join(home, '.claude', 'CLAUDE.md');
  const guardrailFor = (cli: string) =>
    `- When the user corrects a mistake you could make again, record it once: '${cli}' guardrail "<what went wrong>" --rule "<what to do instead>" (add --repo <repo> when it only applies there).`;
  const guardrailsIn = (text: string) => text.split('\n').filter((l) => l.includes('guardrail "<what went wrong>"'));
  const current = guardrailFor(`${FAKE_NODE}' '${path.join(projectRoot, 'bin', 'bulbboard.mjs')}`); // today's form: '<node>' '<cli>'

  for (const [what, cli] of [
    ['this clone', path.join(projectRoot, 'bin', 'bulbboard.mjs')],
    ['a clone that is gone', '/gone/clone/bin/bulbboard.mjs'],
  ] as const) {
    it(`replaces the guardrail line naming ${path.basename(cli)} of ${what}, and does not add a second one`, async () => {
      const { ctx, home } = context();
      mkdirSync(path.join(home, '.claude'), { recursive: true });
      writeFileSync(memoryOf(home), `# Mine\n${guardrailFor(cli)}\n- my own rule\n`);
      await applyAll(await planInstall(ctx, ALL));
      const memory = readFileSync(memoryOf(home), 'utf8');
      assert.deepEqual(guardrailsIn(memory), [current]);
      assert.ok(memory.startsWith(`# Mine\n${current}\n- my own rule\n`), 'in the same place');
    });
  }
});

describe('a status line of your own, and one whose Bulbboard is gone', () => {
  const readReport = async (home: string) => (await readSetup(async () => result({ code: 1 }), home, { PATH: '' })).statusLine;
  const settingsOf = (home: string) => path.join(home, '.claude', 'settings.json');
  const lineOf = (home: string) => JSON.parse(readFileSync(settingsOf(home), 'utf8')).statusLine;
  const statusStep = async (ctx: InstallContext, wrap = true) => (await planInstall(ctx, { ...ALL, login: false, wrapOwnStatusLine: wrap })).find((s) => s.id === 'statusline')!;

  it('keeps it and adds the reading with one change: its output is unchanged byte for byte, the reading arrives, Undo gives back the same entry', async () => {
    // A real node, so the command that setup writes can run; a folder with a quote in its name, so quoting is tried.
    const { ctx, home } = context({ node: process.execPath });
    const mine = path.join(home, "it's mine");
    mkdirSync(mine, { recursive: true });
    const script = path.join(mine, 'my-line.sh');
    // Colour codes, a byte that is not UTF-8, no newline at the end, and what it read: all of it must come out as it is.
    writeFileSync(script, '#!/bin/sh\nprintf \'\\033[1mmine\\033[0m \\377 %s\' "$(cat | wc -c | tr -d \' \')"\n', { mode: 0o755 });
    const theirs = `'${shellInner(script)}' --dim`;
    const original = { type: 'command', command: theirs, padding: 2, refreshInterval: 10 };
    mkdirSync(path.join(home, '.claude'));
    writeFileSync(settingsOf(home), JSON.stringify({ model: 'opus', statusLine: original }));

    // A terminal setup never changes a line of your own; the page's button asks for it.
    const kept = await statusStep(ctx, false);
    assert.equal(kept.apply, undefined);
    assert.equal(await readReport(home), 'other');

    const step = await statusStep(ctx);
    assert.ok(step.apply, 'one change that keeps yours and adds the reading');
    assert.equal(lineOf(home).command, theirs, 'planning changes nothing');
    await step.apply!();
    const after = lineOf(home);
    assert.deepEqual({ ...after, command: theirs }, original, 'only the command changed: padding and refresh stay yours');
    // The node setup saves (opt for Homebrew), not the one that happens to run the test.
    assert.equal(after.command, statusLineText(stableNode(process.execPath).path, path.join(projectRoot, 'bin', 'statusline.mjs'), theirs));
    assert.equal(JSON.parse(readFileSync(settingsOf(home), 'utf8')).model, 'opus');
    assert.equal(await readReport(home), 'wrapped');
    assert.equal((await statusStep(ctx)).apply, undefined, 'a second run finds nothing to do');

    // What Claude Code does with the command: run it in a shell with the session on stdin.
    const input = JSON.stringify({ session_id: 'wrapped-1', rate_limits: { five_hour: { used_percentage: 41, resets_at: 1_900_000_000 } } });
    const appHome = path.join(home, '.config', 'bulbboard');
    const run = (command: string) => execFileSync('/bin/sh', ['-c', command], { input, env: { ...process.env, BULBBOARD_HOME: appHome } });
    const direct = run(theirs);
    assert.ok(direct.length > 10, 'their own line prints something');
    assert.ok(run(after.command).equals(direct), 'their output, byte for byte');
    assert.deepEqual(JSON.parse(readFileSync(path.join(appHome, 'limits', 'wrapped-1.json'), 'utf8')).fiveHour, { used_percentage: 41, resets_at: 1_900_000_000 }, 'and the reading arrives');

    const undo = (await planRemove(ctx)).find((s) => s.id === 'statusline')!;
    assert.match(undo.detail, /Put your own status line back/);
    await undo.apply!();
    assert.deepEqual(lineOf(home), original, 'the exact entry of before');
    assert.equal(await readReport(home), 'other');
  });

  it('a status line whose Bulbboard or node is gone is stale, and one change points it at this install: bare path, pair or around your own line', async () => {
    const gone = '/opt/homebrew/Cellar/bulbboard/1.0.5/libexec/lib/node_modules/bulbboard/bin/statusline.mjs';
    const goneNode = '/opt/homebrew/Cellar/node/25.0.0/bin/node';
    const here = path.join(projectRoot, 'bin', 'statusline.mjs');
    // A real node, so the line this install writes is not stale itself; the one setup saves (opt for Homebrew).
    const node = stableNode(process.execPath).path;
    const rows: Array<[string, string, string | null, RegExp]> = [
      ['the bare path of the older form', gone, null, /which is gone/],
      ['a pair', statusLineText(goneNode, gone), null, /which is gone/],
      ['around your own line', statusLineText(goneNode, gone, '~/bin/my-line.sh'), '~/bin/my-line.sh', /which is gone/],
      // A version manager's node pinned in the line, removed by a change of version: the script is there, nothing runs it.
      ['around your own line, its node gone', statusLineText(goneNode, here, '~/bin/my-line.sh'), '~/bin/my-line.sh', /whose node is gone/],
      ['a pair, its node gone', statusLineText(goneNode, here), null, /whose node is gone/],
    ];
    for (const [what, command, wraps, why] of rows) {
      const { ctx, home } = context({ node: process.execPath });
      mkdirSync(path.join(home, '.claude'));
      writeFileSync(settingsOf(home), JSON.stringify({ statusLine: { type: 'command', command, padding: 1 } }));
      assert.equal(await readReport(home), 'stale', what);
      const step = await statusStep(ctx);
      assert.match(step.detail, why, what);
      await step.apply!();
      const after = lineOf(home);
      assert.equal(after.command, statusLineText(node, here, wraps), what);
      assert.equal(after.padding, 1, `${what}: what else is in the entry stays`);
      assert.equal(after.refreshInterval, wraps === null ? 30 : undefined, `${what}: Bulbboard's own line refreshes, yours keeps its own`);
      // This install's script is there, so the report no longer calls it gone.
      assert.equal(await readReport(home), wraps === null ? 'bulbboard' : 'wrapped', what);
      assert.equal((await statusStep(ctx)).apply, undefined, `${what}: a second run finds nothing to do`);
    }
  });

  it('reads a status line command as none, Bulbboard’s, around yours, gone or yours, and gets back what it wrapped', () => {
    const real = path.join(projectRoot, 'bin', 'statusline.mjs');
    const lone = scratch(null, 'lone-script');
    mkdirSync(path.join(lone, 'bin'));
    writeFileSync(path.join(lone, 'bin', 'statusline.mjs'), '// my own\n');
    const gone = '/opt/homebrew/Cellar/bulbboard/9.9.9/bin/statusline.mjs';
    const tricky = [`it's "mine" \\ $HOME`, `a\nb`, `x ' --wrap ' y`, ' --wrap '];
    // A node that is there, and one that is not (FAKE_NODE: a version manager's, gone after a change of version).
    const node = process.execPath;
    const rows: Array<[string, unknown, StatusLineKind]> = [
      ['no command', undefined, 'none'],
      ['not text', 42, 'none'],
      ['yours', '~/bin/my-line.sh', 'other'],
      ['empty', '', 'other'],
      ['Bulbboard’s pair', statusLineText(node, real), 'bulbboard'],
      ['Bulbboard’s bare path', real, 'bulbboard'],
      ['a script of that name that is not Bulbboard’s', path.join(lone, 'bin', 'statusline.mjs'), 'other'],
      ['gone', statusLineText(node, gone), 'stale'],
      ['its node gone', statusLineText(FAKE_NODE, real), 'stale'],
      ['around yours', statusLineText(node, real, '~/bin/my-line.sh'), 'wrapped'],
      ['around yours, gone', statusLineText(node, gone, '~/bin/my-line.sh'), 'stale'],
      ['around yours, its node gone', statusLineText(FAKE_NODE, real, '~/bin/my-line.sh'), 'stale'],
      ['--wrap without a quoted command', `'${FAKE_NODE}' '${real}' --wrap ~/bin/my-line.sh`, 'other'],
      ['--wrap with nothing to run', `'${FAKE_NODE}' '${real}' --wrap ''`, 'other'],
      ['--wrap with more than one word', `'${FAKE_NODE}' '${real}' --wrap 'a' 'b'`, 'other'],
      ['something else after the script', `'${FAKE_NODE}' '${real}' --verbose`, 'other'],
      ['a bare path with --wrap', `${real} --wrap 'x'`, 'other'],
    ];
    for (const [what, command, kind] of rows) assert.equal(statusLineKind(command), kind, what);
    for (const wraps of tricky) assert.deepEqual(parseStatusLine(statusLineText(FAKE_NODE, real, wraps)), { script: real, node: FAKE_NODE, wraps }, JSON.stringify(wraps));
  });
});
