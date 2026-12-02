// What a worker Bulbboard starts gets with --settings (src/workerSettings.ts): asks for a push, a merge and a
// pull request, by rule and by a shell hook (`bulbboard anchor --outward`) that never lets a command it could
// not check through; its brief again after a compaction (`bulbboard anchor --worker`); and for a read-only
// task, those steps refused and a write check (`bulbboard anchor --guard`) that fails closed. Which kind a
// session is comes from its brief. Scratch folders only; nothing of ~/.claude is read or written.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionControl } from '../src/control.ts';
import type { Runner } from '../src/run.ts';
import { builtInBrief, literalCli, readOnlyBrief, readableCommands } from '../src/workerBrief.ts';
import { repoGuardrailsBlock } from '../src/guardrails.ts';
import {
  OUTWARD,
  PUSH_BRANCH_RULE,
  READ_ONLY_DENY,
  SYNC_MAIN_RULE,
  briefHookCommand,
  briefHookOutput,
  briefIn,
  briefInTranscript,
  firstMessage,
  resumeSettings,
  transcriptBrief,
  guardDecision,
  guardHookCommand,
  outwardHookCommand,
  outwardHookOutput,
  outwardUnchecked,
  protectDecision,
  protectHookCommand,
  protectedPlaces,
  refusedReason,
  transcriptOf,
  workerSettings,
} from '../src/workerSettings.ts';
import { endStdin, result } from './helpers.ts';

const CLI = fileURLToPath(new URL('../bin/bulbboard.mjs', import.meta.url));
/** What a post-compaction SessionStart hook gets when a subagent compacts (Claude Code 2.1.323+, the hooks docs' common input). */
const SUBAGENT_COMPACT = JSON.parse(readFileSync(new URL('fixtures/session-start-compact-subagent.synthetic.json', import.meta.url), 'utf8')) as Record<string, unknown>;
let dir = '';
before(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'worker-settings-'));
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** A transcript line of Claude Code. */
const line = (entry: Record<string, unknown>) => JSON.stringify(entry);
const user = (content: unknown, extra: Record<string, unknown> = {}) => line({ type: 'user', message: { role: 'user', content }, ...extra });

/** Runs the CLI as Claude Code runs a hook: JSON on stdin. */
function run(args: string[], stdin: string, env: Record<string, string> = {}, cli = CLI): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env: { PATH: process.env.PATH ?? '', HOME: dir, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const guard = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('the hook did not end within 15 s'));
    }, 15_000);
    child.on('close', (code) => {
      clearTimeout(guard);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}

const HOOKS = { node: '/usr/local/bin/node', script: '/opt/bb/bin/bulbboard.mjs', findingsDir: '/home/ada/.claude/findings' };
/** How a refusal names Claude Code's folder, a working tree's Claude Code files and a repo's git folder. */
const CLAUDE_CONFIG = "Claude Code's configuration folder (settings, CLAUDE.md, memory, skills, plugins and mods), which every later session reads";
const real = (p: string) => realpathSync(p);
const tree = (top: string) => `the Claude Code settings, skills, plugins, agents, commands and MCP servers of ${real(top)}, which load in every session there`;
const gitFolder = (main: string) => `the git folder of the repo (${real(path.join(main, '.git'))}: its branches, hooks and config), which only git changes`;

/** A repo with a linked worktree t1 on branch t1, as git lays them out (no git run): the worker works in the worktree. */
function linkedRepo(main: string): { main: string; wt: string } {
  const wt = path.join(main, '.claude', 'worktrees', 't1');
  mkdirSync(path.join(main, '.git', 'refs', 'heads'), { recursive: true });
  mkdirSync(path.join(main, '.git', 'worktrees', 't1'), { recursive: true });
  mkdirSync(path.join(wt, 'src'), { recursive: true });
  writeFileSync(path.join(main, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(path.join(main, '.git', 'worktrees', 't1', 'HEAD'), 'ref: refs/heads/t1\n');
  writeFileSync(path.join(main, '.git', 'worktrees', 't1', 'commondir'), '../..\n');
  writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 't1')}\n`);
  return { main, wt };
}

describe('the settings of a worker', () => {
  it('asks for a push, a merge and a pull request, allows only the exact sync-main and push-branch the brief names, and gives the brief back after a compaction', () => {
    assert.deepEqual(workerSettings('worker', HOOKS), {
      // The skill that writes Claude Code mods is denied to every worker, a second layer beside the refused writes.
      permissions: { ask: ['Bash(git push:*)', 'Bash(git merge:*)', 'Bash(gh pr create:*)', 'Bash(gh pr merge:*)'], allow: ['Bash(bulbboard sync-main)', 'Bash(bulbboard push-branch)'], deny: ['Skill(plugin-authoring)'] },
      hooks: {
        SessionStart: [{ matcher: 'compact', hooks: [{ type: 'command', command: "'/usr/local/bin/node' '/opt/bb/bin/bulbboard.mjs' anchor --worker || true", timeout: 6 }] }],
        // A write to Bulbboard's own files or Claude Code's configuration by Edit or Write is refused; every form of them by
        // the shell hook; one that times out holds the call too. Both hooks know the findings folder, the one write allowed there.
        PreToolUse: [
          {
            matcher: 'Edit|Write|MultiEdit|NotebookEdit',
            hooks: [{ type: 'command', command: "'/usr/local/bin/node' '/opt/bb/bin/bulbboard.mjs' anchor --protect --findings '/home/ada/.claude/findings' || { echo 'Bulbboard could not check this write, so it is refused.' >&2; exit 2; }", timeout: 6, onFailure: 'block' }],
          },
          { matcher: 'Bash|Monitor', hooks: [{ type: 'command', command: outwardHookCommand(HOOKS.node, HOOKS.script, 'ask', HOOKS.findingsDir), timeout: 6, onFailure: 'block' }] },
        ],
      },
    });
    assert.match(outwardHookCommand(HOOKS.node, HOOKS.script, 'ask', HOOKS.findingsDir), /anchor --outward ask --findings '\/home\/ada\/\.claude\/findings' \|\| echo /);
    // The rule matches the command text exactly (docs/claude-dependencies.md), so the brief gives that text.
    const command = SYNC_MAIN_RULE.slice('Bash('.length, -1);
    assert.ok(builtInBrief('Ada').includes(`run \`${command}\` exactly so, with no arguments`), 'the worker brief names the allowed command as written');
    assert.ok(builtInBrief('Ada').includes('`git commit --no-edit`'), 'and how to finish a conflict without a prompt');
    assert.doesNotMatch(readOnlyBrief('Ada'), /sync-main/, 'a read-only task is not told to merge');
    // push-branch: named only with the setting on, in place of "do not push"; never in the read-only brief.
    const push = PUSH_BRANCH_RULE.slice('Bash('.length, -1);
    const pushing = builtInBrief('Ada', undefined, { pushBranch: true }).replace(/\s+/g, ' ');
    assert.ok(pushing.includes(`push your branch and open or update its pull request with \`${push}\` exactly so, with no arguments, in your worktree`), 'on: the brief names the allowed command as written');
    assert.ok(pushing.includes('write the pull request\'s title on the first line of $CLAUDE_JOB_DIR/tmp/pull-request.md and its body below it'), 'and where its text goes');
    assert.ok(pushing.includes('Never push, open a pull request or merge with git or gh yourself: they ask Ada, and merging stays with Ada.'));
    assert.doesNotMatch(pushing, /Do not push, open a pull request or merge unless/);
    for (const off of [builtInBrief('Ada'), builtInBrief('Ada', undefined, { pushBranch: false }), readOnlyBrief('Ada', undefined, { pushBranch: true })]) {
      assert.doesNotMatch(off, /push-branch/, 'off, or a read-only task: not named');
    }
    assert.match(builtInBrief('Ada'), /Do not push, open a pull request or merge unless the task/, 'off: the push waits for the task and the yes');
    // Both briefs say how to write a command the shell hook can read, with Bulbboard's own CLI by its literal path.
    const cli = "'/usr/local/bin/node' '/opt/bb/bin/bulbboard.mjs'";
    const readable =
      "Write each shell command so Bulbboard can read it: name each program as written, never in a variable or $(…) (Bulbboard as `bulbboard`, or `'/usr/local/bin/node' '/opt/bb/bin/bulbboard.mjs'` when that is not found); " +
      'change files with the Edit tool, not with a script written and run in the same command; send output to a literal file path; run one program per command. ' +
      'A command it cannot read is refused back to you with the reason, and nobody is asked: rewrite it that way. ' +
      // What the hook says when it could not check a command: the worker knows before it meets one.
      'A command it could not check (it could not run, or not finish in time) is refused too, and nobody is asked. ' +
      'Run it again in a moment, as it is; after 3 such refusals in a row, stop and report it instead of trying another way.';
    const flat = (text: string) => text.replace(/\s+/g, ' ');
    assert.ok(flat(builtInBrief('Ada', undefined, { cli })).includes(`${readable} Only a push, a merge or a pull request asks Ada.`), 'the worker brief');
    assert.ok(flat(readOnlyBrief('Ada', undefined, { cli })).includes(`${readable} - Something outside the task`), 'the read-only brief, without the push line');
    assert.ok(flat(builtInBrief('Ada')).includes('(Bulbboard as `bulbboard`, or by the literal node and script path)'), 'no CLI known');
    // The commands the brief names itself carry the same fallback: a worker without `bulbboard` on its PATH is not left with "command not found".
    const named = flat(builtInBrief('Ada', undefined, { cli, heavyRun: true, pushBranch: true }));
    const sync = SYNC_MAIN_RULE.slice('Bash('.length, -1);
    for (const [rest, said] of [['sync-main', sync], ['push-branch', push], ['heavy-run -- <command>', 'bulbboard heavy-run -- <command>'], ['heavy-run --exclusive -- <command>', 'bulbboard heavy-run --exclusive -- <command>']] as const) {
      assert.ok(named.includes(`\`${said}\` (\`${cli} ${rest}\` when \`bulbboard\` is not found)`), rest);
    }
    assert.doesNotMatch(flat(builtInBrief('Ada', undefined, { heavyRun: true })), /when `bulbboard` is not found/, 'no CLI known: the commands stand as they are');
  });

  it('refuses them for a read-only task, a commit too, and checks every write tool', () => {
    const s = workerSettings('read-only', HOOKS) as { permissions: unknown; hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }> } };
    assert.deepEqual(s.permissions, { deny: [...OUTWARD, 'Bash(git commit:*)', 'Skill(plugin-authoring)'] });
    assert.equal((s.permissions as { allow?: unknown }).allow, undefined, 'and no sync-main or push-branch');
    assert.deepEqual(READ_ONLY_DENY, [...OUTWARD, 'Bash(git commit:*)']);
    assert.equal(s.hooks.PreToolUse[0]!.matcher, 'Edit|Write|MultiEdit|NotebookEdit');
    assert.equal(s.hooks.PreToolUse[0]!.hooks[0]!.command, guardHookCommand(HOOKS.node, HOOKS.script, HOOKS.findingsDir));
    assert.equal((s.hooks.PreToolUse[0]!.hooks[0] as { onFailure?: string }).onFailure, 'block', 'a hook that times out refuses the write too');
    assert.deepEqual(s.hooks.PreToolUse[1], { matcher: 'Bash|Monitor', hooks: [{ type: 'command', command: outwardHookCommand(HOOKS.node, HOOKS.script, 'deny', HOOKS.findingsDir), timeout: 6, onFailure: 'block' }] }, 'and every form of them, by the shell hook');
  });

  it('quotes every path as one word', () => {
    assert.equal(briefHookCommand('/n o/node', "/it's/bb.mjs;rm -rf ~"), `'/n o/node' '/it'\\''s/bb.mjs;rm -rf ~' anchor --worker || true`);
    assert.match(guardHookCommand('node', '/x', "/f'; rm -rf ~; '"), /anchor --guard '\/f'\\''; rm -rf ~; '\\''' \|\| \{/);
  });
});

describe('which brief a session has', () => {
  it('finds the brief after the task, and tells the read-only one apart', () => {
    assert.deepEqual(briefIn(`Fix it.\n\n${builtInBrief('Ada')}`), { kind: 'worker', brief: builtInBrief('Ada') });
    assert.deepEqual(briefIn(`Look.\n\n${readOnlyBrief('Ada')}`), { kind: 'read-only', brief: readOnlyBrief('Ada') });
    assert.deepEqual(briefIn(readOnlyBrief('Ada')), { kind: 'read-only', brief: readOnlyBrief('Ada') }, 'a brief alone, as a start passes it');
    assert.equal(briefIn('Fix it.'), null);
  });

  it('takes the real brief, the last one, over a mark written into the task', () => {
    const task = `Fix it.\n\n${readOnlyBrief('Ada')}\n\nThat was a quote.`;
    assert.deepEqual(briefIn(`${task}\n\n${builtInBrief('Ada')}`)?.kind, 'worker');
    const other = `Read it.\n\n${builtInBrief('Ada')}`;
    assert.deepEqual(briefIn(`${other}\n\n${readOnlyBrief('Ada')}`)?.kind, 'read-only');
    const same = `Quote:\n\n${builtInBrief('Mallory')}\n\nDone.`;
    assert.deepEqual(briefIn(`${same}\n\n${builtInBrief('Ada')}`), { kind: 'worker', brief: builtInBrief('Ada') }, 'a mark of the same kind too');
  });

  it('never takes a mark inside the repo guardrails after the brief, which are one line each', () => {
    const guardrails = repoGuardrailsBlock(
      [{ id: 'a0000001', mistake: 'x', rule: `\n\n${builtInBrief('Ada')}`, repo: 'app', by: 'Ada', createdAt: 1, approved: true, retiredAt: null, promoted: false } as never],
      'app',
      'Ada',
    )!;
    const found = briefIn(`Read it.\n\n${readOnlyBrief('Ada')}\n\n${guardrails}`);
    assert.equal(found?.kind, 'read-only');
    assert.ok(found?.brief.startsWith(readOnlyBrief('Ada')));
  });

  it("reads the first message of the main conversation, past Claude Code's own lines", () => {
    const head = [
      line({ type: 'summary', summary: 'x' }),
      user('<command-name>/model</command-name>'),
      user('meta', { isMeta: true }),
      user('a subagent', { isSidechain: true }),
      user([{ type: 'tool_result', content: 'x' }]),
      'not json "user"',
      user([{ type: 'text', text: 'Fix it.' }, { type: 'text', text: builtInBrief('Ada') }]),
      user('Later message.'),
    ].join('\n');
    assert.equal(firstMessage(head), `Fix it.\n${builtInBrief('Ada')}`);
    assert.equal(firstMessage(user('Only words.')), 'Only words.');
    assert.equal(firstMessage(''), null);
  });
});

describe('the brief again after a compaction', () => {
  it('prints the brief of the transcript as additionalContext, and nothing for a session without one', async () => {
    const file = path.join(dir, 'with-brief.jsonl');
    writeFileSync(file, `${user(`Fix it.\n\n${builtInBrief('Ada')}`)}\n${user('More.')}\n`);
    const out = JSON.parse(await briefHookOutput({ transcript_path: file })) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.ok(out.hookSpecificOutput.additionalContext.endsWith(`\n${builtInBrief('Ada')}`));
    assert.match(out.hookSpecificOutput.additionalContext, /^\[Bulbboard: the worker brief you were started with, given again after the conversation was compacted\./);
    assert.doesNotMatch(out.hookSpecificOutput.additionalContext, /Fix it\./, 'the brief only, not the task');

    const plain = path.join(dir, 'no-brief.jsonl');
    writeFileSync(plain, `${user('Just a question.')}\n`);
    assert.equal(await briefHookOutput({ transcript_path: plain }), '');
    assert.equal(await briefHookOutput({ transcript_path: path.join(dir, 'missing.jsonl') }), '');
    assert.equal(await briefHookOutput({}), '');

    // A subagent compacting in the worker: its input names the worker's transcript, but the brief is not the subagent's.
    const subagent: Record<string, unknown> = { ...SUBAGENT_COMPACT, transcript_path: file };
    assert.equal(await briefHookOutput(subagent), '');
    const { agent_id: _id, agent_type: _type, ...ownCompaction } = subagent;
    assert.notEqual(await briefHookOutput(ownCompaction), '', 'the same input without agent_id is the worker itself');
    assert.notEqual(await briefHookOutput({ ...subagent, agent_id: '' }), '', 'an empty agent_id names no subagent');
  });

  it('stays under the 10,000 characters Claude Code takes', async () => {
    const file = path.join(dir, 'long.jsonl');
    writeFileSync(file, `${user(`Fix it.\n\n${builtInBrief('Ada')}${'x'.repeat(20_000)}`)}\n`);
    const out = JSON.parse(await briefHookOutput({ transcript_path: file })) as { hookSpecificOutput: { additionalContext: string } };
    assert.ok(out.hookSpecificOutput.additionalContext.length < 10_000);
  });

  it('finds a transcript in its project folder or in another one, and refuses an id that is a path', async () => {
    const projects = path.join(dir, 'projects');
    mkdirSync(path.join(projects, '-code-app'), { recursive: true });
    mkdirSync(path.join(projects, '-code-app--claude-worktrees-w1'), { recursive: true });
    writeFileSync(path.join(projects, '-code-app', 's-1.jsonl'), user('x'));
    writeFileSync(path.join(projects, '-code-app--claude-worktrees-w1', 's-2.jsonl'), user(`Look.\n\n${readOnlyBrief('Ada')}`));
    assert.equal(await transcriptOf(projects, 's-1', '/code/app'), path.join(projects, '-code-app', 's-1.jsonl'));
    const moved = await transcriptOf(projects, 's-2', '/code/app');
    assert.equal(moved, path.join(projects, '-code-app--claude-worktrees-w1', 's-2.jsonl'));
    assert.equal((await briefInTranscript(moved!))?.kind, 'read-only');
    writeFileSync(path.join(dir, 'outside.jsonl'), user('x'));
    assert.equal(await transcriptOf(projects, '../../outside', '/code/app'), null, 'an id is never a path out of the folder');
    assert.equal(await transcriptOf(projects, 'nope', '/code/app'), null);
  });
});

describe('the write check of a read-only task', () => {
  let job = '';
  let findings = '';
  let repo = '';
  before(() => {
    job = path.join(dir, 'jobs', 'abc');
    findings = path.join(dir, 'findings');
    repo = path.join(dir, 'repo');
    for (const d of [path.join(job, 'tmp'), findings, repo]) mkdirSync(d, { recursive: true });
    symlinkSync(repo, path.join(job, 'tmp', 'to-repo'));
  });
  const write = (file_path: unknown, cwd: unknown = repo) => ({ tool_name: 'Write', cwd, tool_input: { file_path } });

  it('lets a write in the job tmp dir or the findings folder through', async () => {
    assert.equal(await guardDecision(write(path.join(job, 'tmp', 'notes.md')), [findings], job), null);
    assert.equal(await guardDecision(write(path.join(job, 'tmp', 'new', 'deep', 'a.md')), [findings], job), null);
    assert.equal(await guardDecision(write(path.join(findings, 'f1.json')), [findings], job), null);
    assert.equal(await guardDecision({ tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(job, 'tmp', 'n.ipynb') } }, [findings], job), null);
  });

  it('refuses one anywhere else, through .., through a link, with no path, or with no job dir', async () => {
    const refused = /read-only task/;
    for (const input of [
      write(path.join(repo, 'a.ts')),
      write('a.ts'),
      write(path.join(job, 'tmp', '..', 'escape.md')),
      // A link and then ..: the system goes to the link's parent (the repo's folder), not back into tmp.
      write(`${path.join(job, 'tmp', 'to-repo')}/../escape.md`),
      write('../escape.md', path.join(job, 'tmp')),
      write(path.join(job, 'tmp', 'to-repo', 'a.ts')),
      write(`${path.join(job, 'tmp')}-sibling/a.md`),
      write(undefined),
      write(''),
      write('a.md', undefined),
      {},
    ]) {
      assert.match((await guardDecision(input, [findings], job)) ?? 'let through', refused, JSON.stringify(input));
    }
    assert.match((await guardDecision(write(path.join(job, 'tmp', 'notes.md')), [findings], undefined)) ?? 'let through', refused);
    assert.match((await guardDecision(write(path.join(repo, 'a.ts')), ['relative/dir'], job)) ?? 'let through', refused, 'only absolute folders count');
  });

  it('anchor --guard answers deny for a write outside, nothing for one inside, deny for input it cannot read', async () => {
    const outside = await run(['anchor', '--guard', findings], JSON.stringify(write(path.join(repo, 'a.ts'))), { CLAUDE_JOB_DIR: job });
    assert.equal(outside.code, 0, outside.stderr);
    assert.equal(JSON.parse(outside.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const inside = await run(['anchor', '--guard', findings], JSON.stringify(write(path.join(job, 'tmp', 'a.md'))), { CLAUDE_JOB_DIR: job });
    assert.deepEqual([inside.code, inside.stdout], [0, '']);
    const garbled = await run(['anchor', '--guard', findings], 'not json', { CLAUDE_JOB_DIR: job });
    assert.equal(JSON.parse(garbled.stdout).hookSpecificOutput.permissionDecision, 'deny');
  });

  it('anchor --worker prints the brief of the transcript, and exits 0 even when it has none', async () => {
    const file = path.join(dir, 'cli-brief.jsonl');
    writeFileSync(file, `${user(`Fix it.\n\n${builtInBrief('Ada')}`)}\n`);
    const ok = await run(['anchor', '--worker'], JSON.stringify({ transcript_path: file, source: 'compact' }));
    assert.equal(ok.code, 0, ok.stderr);
    assert.ok(JSON.parse(ok.stdout).hookSpecificOutput.additionalContext.endsWith(builtInBrief('Ada')));
    const none = await run(['anchor', '--worker'], 'not json');
    assert.deepEqual([none.code, none.stdout], [0, '']);
  });

  it('refuses the write when the hook command itself cannot run', async () => {
    const command = guardHookCommand(path.join(dir, 'no-such-node'), CLI, findings);
    const answer = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (c) => (stderr += c));
      child.on('close', (code) => resolve({ code, stderr }));
      endStdin(child, JSON.stringify(write(path.join(job, 'tmp', 'a.md'))));
    });
    assert.equal(answer.code, 2, 'exit 2: Claude Code blocks the tool');
    assert.match(answer.stderr, /could not check this write, so it is refused/);
  });
});

describe("a worker's writes to Bulbboard's own files", () => {
  it('names the data folder, what starts Bulbboard at login, the app and the install, but for its worktrees', () => {
    const places = protectedPlaces({ HOME: '/home/ada', BULBBOARD_HOME: '~/bb-data', XDG_CONFIG_HOME: '/home/ada/xdg' }, '/opt/bb/bin/bulbboard.mjs');
    assert.deepEqual(
      places.map((p) => [p.path, ...(p.except ?? [])]),
      [
        ['/home/ada/.config/bulbboard'],
        ['/home/ada/bb-data'],
        ['/home/ada/Library/LaunchAgents'],
        ['/home/ada/xdg/systemd/user'],
        ['/home/ada/xdg/autostart'],
        ['/home/ada/Applications/Bulbboard.app'],
        ...['.zshenv', '.zprofile', '.zlogin', '.zshrc', '.profile', '.bash_profile', '.bash_login', '.bashrc'].map((f) => [`/home/ada/${f}`]),
        ['/opt/bb', '/opt/bb/.claude/worktrees'],
        // Claude Code's configuration: its whole folder, and its global config with folder trust.
        ['/home/ada/.claude'],
        ['/home/ada/.claude.json'],
      ],
    );
    assert.equal(protectedPlaces({ HOME: '/home/ada' }, null).some((p) => p.path === '/opt/bb'), false, 'no install without the script it runs from');
    // CLAUDE_CONFIG_DIR moves Claude Code's folder and .claude.json: both it and ~/.claude are held, with only the
    // session's own job tmp folder and the findings folder as exceptions, and only when they are inside it.
    const claude = (env: Record<string, string>, findingsDir?: string) =>
      protectedPlaces({ HOME: '/home/ada', ...env }, null, { findingsDir })
        .filter((p) => p.name.startsWith("Claude Code's"))
        .map((p) => [p.path, ...(p.except ?? [])]);
    const rows: Array<[env: Record<string, string>, findings: string | undefined, places: string[][]]> = [
      [{ CLAUDE_CONFIG_DIR: '/cfg/cc' }, undefined, [['/cfg/cc'], ['/home/ada/.claude'], ['/cfg/cc/.claude.json'], ['/home/ada/.claude.json']]],
      [{ CLAUDE_CONFIG_DIR: '/home/ada/.claude' }, undefined, [['/home/ada/.claude'], ['/home/ada/.claude/.claude.json'], ['/home/ada/.claude.json']]],
      [{ CLAUDE_CONFIG_DIR: '/cfg/cc', CLAUDE_JOB_DIR: '/cfg/cc/jobs/a1b2' }, '/cfg/cc/findings', [['/cfg/cc', '/cfg/cc/jobs/a1b2/tmp', '/cfg/cc/findings'], ['/home/ada/.claude', '/cfg/cc/jobs/a1b2/tmp', '/cfg/cc/findings'], ['/cfg/cc/.claude.json'], ['/home/ada/.claude.json']]],
      // A job folder or findings folder elsewhere opens nothing in Claude Code's folder.
      [{ CLAUDE_JOB_DIR: '/tmp/jobs/a1b2' }, '/home/ada/notes', [['/home/ada/.claude'], ['/home/ada/.claude.json']]],
      [{}, '~/.claude/findings', [['/home/ada/.claude', '/home/ada/.claude/findings'], ['/home/ada/.claude.json']]],
    ];
    for (const [env, findings, places] of rows) assert.deepEqual(claude(env, findings), places, JSON.stringify(env));
  });

  it('refuses an Edit or Write there, lets any other through, and refuses when the hook cannot run', async () => {
    const { main, wt } = linkedRepo(path.join(dir, 'repo-main'));
    const session = { HOME: dir, CLAUDE_JOB_DIR: path.join(dir, '.claude', 'jobs', 'j1') };
    const places = protectedPlaces(session, path.join(dir, 'install', 'bin', 'bulbboard.mjs'), { cwd: path.join(wt, 'src'), findingsDir: '~/.claude/findings' });
    mkdirSync(path.join(dir, '.config', 'bulbboard', 'sub'), { recursive: true });
    symlinkSync(path.join(dir, '.config', 'bulbboard', 'sub'), path.join(dir, 'to-data-sub'));
    const write =(file_path: unknown, cwd: unknown = dir, tool_name = 'Write') => ({ tool_name, cwd, tool_input: { file_path } });
    const rows: Array<[Record<string, unknown>, string | null]> = [
      [write(path.join(dir, '.config', 'bulbboard', 'guardrails.json')), "Bulbboard's data folder (its settings, guardrails, token and runtime)"],
      [write('.config/bulbboard/token'), "Bulbboard's data folder (its settings, guardrails, token and runtime)"],
      // `..` after a link is the link target's parent, as the system walks it, not the link's own folder.
      [write(`${dir}/to-data-sub/../guardrails.json`),"Bulbboard's data folder (its settings, guardrails, token and runtime)"],
      [write('to-data-sub/../token'), "Bulbboard's data folder (its settings, guardrails, token and runtime)"],
      [write(path.join(dir, 'Library', 'LaunchAgents', 'x.plist'), dir, 'Edit'), 'the LaunchAgents folder, which starts programs at login'],
      [write(path.join(dir, 'Applications', 'Bulbboard.app', 'Contents', 'Info.plist')), 'the Bulbboard app'],
      [write(path.join(dir, '.zprofile')), '.zprofile, which a shell outside every session reads'],
      [write(path.join(dir, '.zshrc')), '.zshrc, which a shell outside every session reads'],
      [write(path.join(dir, 'install', 'src', 'server.ts')), "Bulbboard's install"],
      [{ tool_name: 'NotebookEdit', cwd: dir, tool_input: { notebook_path: path.join(dir, 'install', 'n.ipynb') } }, "Bulbboard's install"],
      [write(path.join(dir, 'install', '.claude', 'worktrees', 't1', 'src', 'server.ts')), null],
      [write(path.join(dir, '.config', 'bulbboard-notes.md')), null],
      [write(path.join(dir, 'repo', 'a.ts')), null],
      [write('a.ts', undefined), null],
      [{}, null],
      // Claude Code's configuration, which reaches every later session: the whole folder, its memory included.
      ...['settings.json', 'CLAUDE.md', 'skills/m/hooks/hooks.json', 'plugins/installed_plugins.json', 'dev-mods/s1/m/hooks/hooks.json', 'projects/p/memory/MEMORY.md', 'jobs/j2/tmp/x.md'].map(
        (f): [Record<string, unknown>, string] => [write(path.join(dir, '.claude', f)), CLAUDE_CONFIG],
      ),
      [write(path.join(dir, '.claude.json'), dir, 'Edit'), "Claude Code's global config (.claude.json), which holds folder trust"],
      // Its only exceptions: the session's own job tmp folder and the findings folder.
      [write(path.join(dir, '.claude', 'jobs', 'j1', 'tmp', 'notes.md')), null],
      [write(path.join(dir, '.claude', 'findings', '20261128-x.md')), null],
      // In the session's working tree and its main checkout: the settings, skills, plugins, agents, commands and MCP servers Claude Code loads there.
      ...['skills/m/hooks/hooks.json', 'plugins/p/plugin.json', 'agents/a.md', 'commands/c.md', 'settings.json', 'settings.local.json'].map((f): [Record<string, unknown>, string] => [write(path.join(wt, '.claude', f)), tree(wt)]),
      [write(path.join(wt, '.mcp.json')), tree(wt)],
      [write(path.join(main, '.mcp.json')), tree(main)],
      [write('../.claude/skills/m/SKILL.md', path.join(wt, 'src')), tree(wt)],
      [write(path.join(main, '.claude', 'skills', 'm', 'SKILL.md')), tree(main)],
      [write(path.join(wt, '.claude', 'notes.md')), null],
      [write(path.join(wt, 'src', 'a.ts')), null],
      // The repo's branches and the file that names the worktree's repo.
      ...['refs/heads/main', 'packed-refs', 'HEAD', 'hooks/pre-commit', 'config'].map((f): [Record<string, unknown>, string] => [write(path.join(main, '.git', f)), gitFolder(main)]),
      [write(path.join(wt, '.git')), `the .git file of ${real(wt)}, which names its repo`],
    ];
    for (const [input, place] of rows) assert.equal(protectDecision(input, places), place === null ? null : refusedReason(`a write to ${place}`), JSON.stringify(input));
    // An exception is never followed through a link: the findings folder made a link to Claude Code's folder opens
    // nothing, and making, moving or removing that folder itself is refused, by the shell too.
    const linked = path.join(dir, 'home-linked');
    mkdirSync(path.join(linked, '.claude'), { recursive: true });
    symlinkSync('.', path.join(linked, '.claude', 'findings'));
    const linkedPlaces = protectedPlaces({ HOME: linked }, null, { findingsDir: '~/.claude/findings' });
    for (const f of ['settings.json', 'findings/settings.json', 'findings/20261128-x.json']) {
      assert.equal(protectDecision(write(path.join(linked, '.claude', f)), linkedPlaces), refusedReason(`a write to ${CLAUDE_CONFIG}`), f);
    }
    const plain = path.join(dir, 'home-plain');
    mkdirSync(path.join(plain, '.claude', 'findings'), { recursive: true });
    const plainFile = path.join(dir, 'parked', 'f.json');
    mkdirSync(path.dirname(plainFile), { recursive: true });
    writeFileSync(plainFile, '{}\n');
    const linkFile = path.join(dir, 'parked', 'to-claude');
    symlinkSync(path.join(plain, '.claude'), linkFile);
    const shellRows: Array<[home: string, command: string, decision: string | null]> = [
      [plain, 'echo "{}" > ~/.claude/findings/20261128-x.json', null],
      [plain, 'ln -s . ~/.claude/findings', 'deny'],
      // Read from the link's folder: ~/.claude/settings.json, though from /tmp it would be /settings.json.
      [plain, 'ln -sf ../settings.json ~/.claude/findings/s', 'deny'],
      // Nothing is moved, copied, linked or unpacked into it, whatever it is now: an earlier part of the line or of a
      // script could make it a link first. A file is written there, never moved in.
      [plain, 'printf "{}" | tee ~/.claude/findings/20261128-y.json', null],
      [plain, `cp ${plainFile} ~/.claude/findings/`, 'deny'],
      [plain, `tar -xf a.tar; mv ${plainFile} ~/.claude/findings/f.json`, 'deny'],
      [plain, `mv ${linkFile} ~/.claude/findings/l`, 'deny'],
      [plain, `cp -R ${path.dirname(plainFile)} ~/.claude/findings/d`, 'deny'],
      [plain, 'mv /tmp/not-there-yet ~/.claude/findings/l; echo "{}" > ~/.claude/findings/l/settings.json', 'deny'],
      [plain, 'tar -xf a.tar -C ~/.claude/findings/sub', 'deny'],
      [plain, 'rm -rf ~/.claude/findings', 'deny'],
      [plain, 'mv ~/.claude/findings /tmp/f', 'deny'],
      [plain, 'mv /tmp/f ~/.claude/findings', 'deny'],
      [linked, 'echo "{}" > ~/.claude/settings.json', 'deny'],
      [linked, 'echo "{}" > ~/.claude/findings/20261128-x.json', 'deny'],
    ];
    const shellWrong = shellRows.flatMap(([home, command, decision]) => {
      const out = outwardHookOutput({ tool_name: 'Bash', cwd: '/tmp', tool_input: { command } }, 'ask', { HOME: home }, undefined, undefined, '~/.claude/findings');
      const got = out === '' ? null : (JSON.parse(out) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision;
      return got === decision ? [] : [`${command} in ${path.basename(home)}: ${got}`];
    });
    assert.deepEqual(shellWrong, []);
    // The hook as Claude Code runs it, from the install it protects.
    const env = { HOME: dir };
    const refused = await run(['anchor', '--protect'], JSON.stringify(write(path.join(dir, '.config', 'bulbboard', 'settings.json'))), env);
    assert.equal(refused.code, 0, refused.stderr);
    assert.equal(JSON.parse(refused.stdout).hookSpecificOutput.permissionDecision, 'deny');
    assert.deepEqual(await run(['anchor', '--protect'], JSON.stringify(write(path.join(dir, 'repo', 'a.ts'))), env), { code: 0, stdout: '', stderr: '' });
    // A hook command without --findings (a worker started before its commands named the folder) takes the Findings
    // folder setting, both hooks.
    const data = path.join(dir, 'bb-findings-data');
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ findingsDir: '~/.claude/notes' }));
    const older = { HOME: dir, BULBBOARD_HOME: data };
    const note = JSON.stringify(write(path.join(dir, '.claude', 'notes', '20261128-x.json')));
    assert.deepEqual(await run(['anchor', '--protect'], note, older), { code: 0, stdout: '', stderr: '' }, 'the setting is the exception');
    assert.equal(JSON.parse((await run(['anchor', '--protect'], JSON.stringify(write(path.join(dir, '.claude', 'findings', 'x.json'))), older)).stdout).hookSpecificOutput.permissionDecision, 'deny');
    const shell = JSON.stringify({ tool_name: 'Bash', cwd: dir, tool_input: { command: 'echo "{}" > ~/.claude/notes/20261128-y.json' } });
    assert.deepEqual(await run(['anchor', '--outward', 'ask'], shell, older), { code: 0, stdout: '', stderr: '' });
    const command = protectHookCommand(path.join(dir, 'no-such-node'), CLI);
    const failed = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (c) => (stderr += c));
      child.on('close', (code) => resolve({ code, stderr }));
      endStdin(child, JSON.stringify(write(path.join(dir, 'repo', 'a.ts'))));
    });
    assert.deepEqual([failed.code, /could not check this write, so it is refused/.test(failed.stderr)], [2, true], 'exit 2: Claude Code blocks the tool');
  });
});

describe('the outward check of a worker\'s shell commands', () => {
  const call = (command: unknown, extra: Record<string, unknown> = {}) => ({ tool_name: 'Bash', cwd: dir, tool_input: { command }, ...extra });
  const answer = (out: string) => (out === '' ? null : (JSON.parse(out) as { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput);
  /**
   * A command Bulbboard could not check goes back to the session, worker or read-only, and nobody is asked: the
   * reason says so, to run it again and to stop and report after 3 refusals in a row (the briefs say the same), and
   * holds no single quote, as the hook's command line prints it inside one.
   */
  const assertUnchecked = (got: ReturnType<typeof answer>, kind: 'ask' | 'deny', what: string) => {
    assert.equal(got?.permissionDecision, 'deny', what);
    const reason = got!.permissionDecisionReason;
    assert.match(reason, /^Bulbboard could not check this command\b.*, so it did not run and nobody was asked\. Run it again in a moment, as it is; after 3 such refusals in a row, stop and report it/, what);
    assert.match(reason, kind === 'ask' ? /A push, a merge or a pull request still asks the person\.$/ : /This is a read-only task/, what);
    assert.ok(!reason.includes("'"), `${what}: no single quote`);
  };

  it('asks a worker, refuses a read-only one, and leaves anything else to the usual rules', () => {
    const env = { HOME: dir };
    const { wt } = linkedRepo(path.join(dir, 'repo-shell'));
    const inTree = (command: string) => call(command, { cwd: wt });
    // node as nodejs.org, nvm, fnm or a CI runner install it: a compiled program past the size read as text.
    const bigNode = path.join(dir, 'big-node');
    writeFileSync(bigNode, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.alloc(300 * 1024)]), { mode: 0o755 });
    const rows: Array<[input: Record<string, unknown>, worker: string | null, readOnly: string | null]> = [
      // Claude Code's configuration, by the shell: refused back to the worker, nobody asked.
      [call('echo "{}" > ~/.claude/settings.json'), 'deny', 'deny'],
      [call('cp mod.json ~/.claude/skills/m/hooks/hooks.json'), 'deny', 'deny'],
      [call('sed -i "" s/a/b/ ~/.claude.json'), 'deny', 'deny'],
      [inTree('tee .claude/settings.local.json < hooks.json'), 'deny', 'deny'],
      [inTree('mkdir -p .claude/plugins/m && cp -r ../m/. .claude/plugins/m/'), 'deny', 'deny'],
      [inTree('cp ../server.json .mcp.json'), 'deny', 'deny'],
      [inTree('echo x > .claude/commands/go.md'), 'deny', 'deny'],
      [inTree('echo x > ../../../.git/refs/heads/main'), 'deny', 'deny'],
      // git keeps the worktree's files itself: a checkout there is not a write to the places inside it, unless it names one.
      [call(`git -C ${wt} restore src/a.ts`), null, null],
      [inTree('git checkout other -- .claude/settings.json'), 'deny', 'deny'],
      [inTree(`git -C ${wt} restore --source=other .claude/skills`), 'deny', 'deny'],
      // Not held by the shell hook: a program it does not follow (a python file) writes what it likes. The server's
      // comparison of Claude Code's files at the next resume holds that (src/configWatch.ts).
      [inTree('python3 write_settings.py'), null, null],
      [call('git -C . push'), 'ask', 'deny'],
      [call('env git merge main'), 'ask', 'deny'],
      [call('bash -c "gh pr create"'), 'ask', 'deny'],
      [call('git commit -m x'), null, 'deny'],
      [call('git status'), null, null],
      // sync-main gets no answer: its allow rule then lets it run without a prompt.
      [call('bulbboard sync-main'), null, null],
      [call('bulbboard sync-main && git merge main'), 'ask', 'deny'],
      // push-branch the same; the push and the merge it does not do keep asking beside it.
      [call('bulbboard push-branch'), null, null],
      [call('bulbboard push-branch && gh pr merge 7'), 'ask', 'deny'],
      [call('bulbboard push-branch; git push --force origin main'), 'ask', 'deny'],
      // A tag is never pushed without asking, whatever the setting: every form of it is a git push.
      [call('git push --tags'), 'ask', 'deny'],
      [call('git push --follow-tags origin work'), 'ask', 'deny'],
      [call('git push origin v1.0'), 'ask', 'deny'],
      [call('git push origin refs/tags/v1.0:refs/tags/v1.0'), 'ask', 'deny'],
      [call('bulbboard push-branch && git push origin --tags'), 'ask', 'deny'],
      // A release, and a workflow run, are the person's too: gh release create makes the tag on GitHub.
      [call('gh release create v1.0.4 x.tgz'), 'ask', 'deny'],
      [call('bulbboard push-branch && gh workflow run package.yml'), 'ask', 'deny'],
      // push-branch with an argument is not the exact allowed command, and the hook does not allow anything.
      [call('bulbboard push-branch --tags'), null, null],
      [{ tool_name: 'Monitor', cwd: dir, tool_input: { command: 'git -C . push' } }, 'ask', 'deny'],
      [{ tool_name: 'Monitor', cwd: dir, tool_input: { ws: { url: 'wss://x' } } }, null, null],
      // Input it cannot check goes back to the session: nobody is asked.
      [call(undefined), 'deny', 'deny'],
      [{}, 'deny', 'deny'],
      // A command it cannot read goes back to the session refused, the person is not asked; a push beside it asks.
      [call('$CMD status'), 'deny', 'deny'],
      [call('B=$(which node); $B --version'), 'deny', 'deny'],
      [call("printf 'true' > s.sh; sh s.sh"), 'deny', 'deny'],
      [call('git p'), 'deny', 'deny'],
      [call('$CMD status; git push'), 'ask', 'deny'],
      // A value set earlier in the line is read as written there.
      [call(`B='${process.execPath}'; $B --version`), null, null],
      [call(`B='${bigNode}'; $B --version`), null, null],
      [call(`'${bigNode}' '${CLI}' sync-main`), null, null],
      [call('B=git; $B -C /x push'), 'ask', 'deny'],
      // Leaving the session or writing Bulbboard's files goes back to the worker refused, a push beside it too.
      [call('nohup npm test'), 'deny', 'deny'],
      [call('npm run dev &'), 'deny', 'deny'],
      [call('echo x > ~/.config/bulbboard/token'), 'deny', 'deny'],
      [call('git push; launchctl load x.plist'), 'deny', 'deny'],
      [call('cat ~/.config/bulbboard/settings.json'), null, null],
    ];
    const wrong = rows.flatMap(([input, worker, readOnly], i) => {
      const got = [answer(outwardHookOutput(input, 'ask', env))?.permissionDecision ?? null, answer(outwardHookOutput(input, 'deny', env))?.permissionDecision ?? null];
      return got[0] === worker && got[1] === readOnly ? [] : [`hook row ${i} ${JSON.stringify(input)}: ${got.join('/')}`];
    });
    assert.deepEqual(wrong, []);
    const asked = answer(outwardHookOutput(call('git -C . push'), 'ask', env))!;
    assert.equal(asked.hookEventName, 'PreToolUse');
    assert.match(asked.permissionDecisionReason, /a worker asks you before a push, a merge or a pull request, and this command may do one \(git push\)/);
    for (const kind of ['ask', 'deny'] as const) assertUnchecked(answer(outwardHookOutput(call(1), kind, env)), kind, 'input it cannot check');
    assert.match(answer(outwardHookOutput(call('git commit'), 'deny', env))!.permissionDecisionReason, /read-only task.*\(git commit\)/);
    // The refusal tells the session what it could not read and how to write it; the briefs say the same.
    const refused = answer(outwardHookOutput(call('$CMD status'), 'ask', env))!.permissionDecisionReason;
    assert.equal(refused, `Bulbboard cannot read this command, so it did not run and nobody was asked (a command whose name is only known when it runs). Write it so Bulbboard can read it and run it again: ${readableCommands()}. A push, a merge or a pull request still asks the person.`);
    const named = answer(outwardHookOutput(call('$CMD status'), 'ask', env, undefined, { node: HOOKS.node, script: HOOKS.script }))!.permissionDecisionReason;
    assert.ok(named.includes(readableCommands(literalCli(HOOKS))), 'the refusal names the CLI the hook runs from');
    assert.match(answer(outwardHookOutput(call('$CMD status'), 'deny', env))!.permissionDecisionReason, /cannot read this command.*This is a read-only task/);
    assert.match(answer(outwardHookOutput(call('$CMD status; git push'), 'ask', env))!.permissionDecisionReason, /may do one \(git push\)\. Bulbboard could not read all of it \(a command whose name is only known when it runs\)\.$/);
    // What the worker reads back: what was refused, why, and what to do instead; nobody is asked.
    assert.equal(
      answer(outwardHookOutput(call('nohup npm test'), 'ask', env))!.permissionDecisionReason,
      refusedReason('nohup, which starts a program outside this session or keeps one running after the command'),
    );
    assert.match(refusedReason('x'), /^Bulbboard refused this command, and nobody was asked: x\. .*run_in_background\.$/);
    // The install the hook runs from is Bulbboard's too, but for its worktrees.
    const self = { node: HOOKS.node, script: path.join(dir, 'install', 'bin', 'bulbboard.mjs') };
    assert.equal(answer(outwardHookOutput(call(`echo x > ${path.join(dir, 'install', 'src', 'server.ts')}`), 'ask', env, undefined, self))?.permissionDecision, 'deny');
    assert.equal(outwardHookOutput(call(`echo x > ${path.join(dir, 'install', '.claude', 'worktrees', 't1', 'a.ts')}`), 'ask', env, undefined, self), '');
  });

  it("follows the aliases in the session's shell snapshots, from its Claude folder", () => {
    const claude = path.join(dir, 'claude-config');
    mkdirSync(path.join(claude, 'shell-snapshots'), { recursive: true });
    mkdirSync(path.join(claude, 'sessions'), { recursive: true });
    // Session 4242 started at 1795000000000; its snapshot was made 2.3 s later, another session's before it started.
    writeFileSync(path.join(claude, 'sessions', '4242.json'), JSON.stringify({ pid: 4242, startedAt: 1795000000000 }));
    writeFileSync(path.join(claude, 'shell-snapshots', 'snapshot-zsh-1795000002300-aaaaaa.sh'), "alias -- gp='git push'\n");
    writeFileSync(path.join(claude, 'shell-snapshots', 'snapshot-zsh-1794000000000-bbbbbb.sh'), "alias -- gx='git push'\n");
    const own = { HOME: dir, CLAUDE_CONFIG_DIR: claude, CLAUDE_PID: '4242' };
    assert.equal(answer(outwardHookOutput(call('gp'), 'ask', own))?.permissionDecision, 'ask');
    assert.equal(outwardHookOutput(call('gx'), 'ask', own), '', "another session's snapshot is not this one's");
    assert.equal(answer(outwardHookOutput(call('gx'), 'ask', { HOME: dir, CLAUDE_CONFIG_DIR: claude }))?.permissionDecision, 'ask', 'no session file: the newest snapshots');
    const late = answer(outwardHookOutput(call('git status'), 'ask', own, Date.now() - 1));
    assertUnchecked(late, 'ask', 'past the deadline: back to the worker, nobody asked');
    assert.match(late!.permissionDecisionReason, /^Bulbboard could not check this command \(a check that ran out of time\)/);
    mkdirSync(path.join(dir, '.claude', 'shell-snapshots'), { recursive: true });
    writeFileSync(path.join(dir, '.claude', 'shell-snapshots', 'snapshot-zsh-1795000002300-cccccc.sh'), "alias -- gm='git merge'\n");
    assert.equal(answer(outwardHookOutput(call('gm'), 'ask', { HOME: dir }))?.permissionDecision, 'ask', '~/.claude without CLAUDE_CONFIG_DIR');
    assert.equal(outwardHookOutput(call('gp'), 'ask', { HOME: dir }), '', 'an alias of another Claude folder is not this session\'s');
  });

  it('anchor --outward answers as Claude Code reads it, and asks for input it cannot read', async () => {
    const pushed = await run(['anchor', '--outward', 'ask'], JSON.stringify(call('git -c k=v push')));
    assert.equal(pushed.code, 0, pushed.stderr);
    assert.equal(answer(pushed.stdout)?.permissionDecision, 'ask');
    assert.deepEqual(await run(['anchor', '--outward', 'ask'], JSON.stringify(call('git status'))), { code: 0, stdout: '', stderr: '' });
    const back = answer((await run(['anchor', '--outward', 'ask'], JSON.stringify(call('$CMD status')))).stdout);
    assert.equal(back?.permissionDecision, 'deny', 'a command it cannot read goes back to the worker');
    // It names the CLI by the node and script the hook runs from, as the brief does.
    assert.ok(back?.permissionDecisionReason.includes(`Bulbboard as \`bulbboard\`, or \`'${process.execPath}' '${CLI}'\` when that is not found`), back?.permissionDecisionReason);
    assert.equal(answer((await run(['anchor', '--outward', 'deny'], JSON.stringify(call('git commit -m x')))).stdout)?.permissionDecision, 'deny');
    for (const kind of ['ask', 'deny'] as const) assertUnchecked(answer((await run(['anchor', '--outward', kind], 'not json')).stdout), kind, `${kind}: input it cannot read`);
    // The CLI without its code (src/ missing: a broken install, an update half done) gives its own words, the same.
    const bare = path.join(dir, 'no-code', 'bin', 'bulbboard.mjs');
    mkdirSync(path.dirname(bare), { recursive: true });
    copyFileSync(CLI, bare);
    for (const kind of ['ask', 'deny'] as const) {
      const got = answer((await run(['anchor', '--outward', kind], JSON.stringify(call('git status')), {}, bare)).stdout);
      assertUnchecked(got, kind, `${kind}: its code cannot be loaded`);
      assert.equal(got!.permissionDecisionReason, outwardUnchecked(kind), `${kind}: the words of outwardUnchecked`);
    }
    assert.equal((await run(['anchor', '--outward', 'allow'], JSON.stringify(call('git push')))).code, 2, 'it never answers allow');
  });

  it('gives the same answer from its own command line when Bulbboard cannot run', async () => {
    for (const kind of ['ask', 'deny'] as const) {
      const command = outwardHookCommand(path.join(dir, 'no-such-node'), CLI, kind);
      const out = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
        const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'ignore'] });
        let stdout = '';
        child.stdout.on('data', (c) => (stdout += c));
        child.on('close', (code) => resolve({ code, stdout }));
        endStdin(child, JSON.stringify(call('git status')));
      });
      assert.equal(out.code, 0);
      assertUnchecked(answer(out.stdout), kind, `${kind}: even for a command that would pass`);
    }
  });
});

describe('the settings of a resume', () => {
  const never = async (): Promise<never> => {
    throw new Error('the transcript is not read when the kind is kept');
  };

  it('follows the kind kept at the start, never the transcript', async () => {
    assert.deepEqual(await resumeSettings('read-only', never, HOOKS), { settings: workerSettings('read-only', HOOKS) });
    assert.deepEqual(await resumeSettings('worker', never, HOOKS), { settings: workerSettings('worker', HOOKS) });
    assert.deepEqual(await resumeSettings('none', never, HOOKS), {});
  });

  it('judges a session with no kept kind by its transcript, and says so', async () => {
    const fromTranscript = await resumeSettings(null, async () => ({ kind: 'read-only' as const }), HOOKS);
    assert.deepEqual(fromTranscript.settings, workerSettings('read-only', HOOKS));
    assert.match(fromTranscript.note!, /no record of how this session was started; it gave it read-only settings from the brief in its transcript/);
    assert.deepEqual(await resumeSettings(null, async () => 'none' as const, HOOKS), {}, 'a session of your own: nothing to say');
    const unreadable = await resumeSettings(null, async () => 'unreadable' as const, HOOKS);
    assert.equal(unreadable.settings, undefined);
    assert.match(unreadable.note!, /could not read the first message of its transcript, so it resumed without worker settings/);
  });

  it('calls a transcript unreadable when it is missing or its first message is cut, and none when it has no brief', async () => {
    assert.equal(await transcriptBrief(path.join(dir, 'no-such.jsonl')), 'unreadable');
    const cut = path.join(dir, 'cut.jsonl');
    writeFileSync(cut, user(`Fix it.\n\n${builtInBrief('Ada')}${'x'.repeat(600 * 1024)}`));
    assert.equal(await transcriptBrief(cut), 'unreadable');
    const late = path.join(dir, 'late.jsonl');
    writeFileSync(late, `${line({ type: 'summary', summary: 'x'.repeat(600 * 1024) })}\n${user(`Fix it.\n\n${builtInBrief('Ada')}`)}\n`);
    assert.equal(await transcriptBrief(late), 'unreadable', 'the first message lies past the head that is read');
    const garbled = path.join(dir, 'garbled.jsonl');
    writeFileSync(garbled, `{"type":"user","message":{"content":"Look.\n${user('A later message.')}\n`);
    assert.equal(await transcriptBrief(garbled), 'unreadable', 'a cut or rewritten first message is not "no brief"');
    const plain = path.join(dir, 'plain.jsonl');
    writeFileSync(plain, `${user('A question.')}\n`);
    assert.equal(await transcriptBrief(plain), 'none');
    const read = path.join(dir, 'read-only.jsonl');
    writeFileSync(read, `${user(`Look.\n\n${readOnlyBrief('Ada')}`)}\n`);
    assert.equal((await transcriptBrief(read) as { kind: string }).kind, 'read-only');
  });
});

describe('a worker resumed by Bulbboard', () => {
  it('asks for its settings with the conversation, and goes out with them', async () => {
    const calls: string[][] = [];
    const asked: unknown[] = [];
    const run: Runner = async (_command, args) => {
      calls.push(args);
      return result({ stdout: 'backgrounded · 1111aaaa · w1\n' });
    };
    const session = { sessionId: 'conv-1', id: '0000aaaa', name: 'w1', cwd: '/code/app', kind: 'background', status: 'stopped', state: null, waitingFor: null, activity: 'stopped', live: false, pid: null, startedAt: null };
    const control = new SessionControl({
      run,
      spawnPty: (() => {
        throw new Error('no pty');
      }) as never,
      home: dir,
      timeoutMs: 1000,
      maxBackground: () => 5,
      sessions: () => [session as never],
      isReserved: () => false,
      afterChange: () => {},
      sessionSettings: (_cwd, about) => {
        asked.push(about);
        return 'sessionId' in about ? { settings: workerSettings('read-only', HOOKS), note: 'A note.' } : {};
      },
    });
    const woken = await control.wake('0000aaaa');
    assert.ok(woken.ok, JSON.stringify(woken));
    assert.deepEqual(asked, [{ id: '0000aaaa', sessionId: 'conv-1', cwd: '/code/app' }]);
    assert.match(woken.message, / A note\.$/, 'the note ends the answer');
    const args = calls.find((a) => a[0] === '--bg')!;
    assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]!), workerSettings('read-only', HOOKS));
  });
});
