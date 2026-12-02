// `bulbboard setup` alone asks nothing: it opens Bulbboard as `bulbboard` does (src/openApp.ts), and the setup guide
// on the page makes each change with its own button. For scripts and uninstalling:
// `bulbboard setup --yes | --dry-run [--no-login] [--no-statusline] [--no-skill (bulbboard-park-finding and the council skills)] [--no-cli] [--no-guardrails] [--no-app (the Mac app)] [--adopt-findings] [--agent claude]`
// and `bulbboard setup --remove` (which shows what it takes back and asks first, in a terminal).
// --agent is claude, which is also what it is without it: Codex and the others are planned, not supported yet.
// bin/bulbboard.mjs runs it (`npm run setup` too); scripts/setup.ts is a shim for the old way in.

import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseAgentArg } from './agentChoice.ts';
import { CLI, NAME } from './brand.ts';
import { claudeVersionProblem } from './claudeVersion.ts';
import { checkPty } from './ptyCheck.ts';
import { type InstallContext, installContext, planInstall, planRemove, serverPathFor } from './install.ts';
import { installInfo } from './installKind.ts';
import { platformFor } from './platform/index.ts';
import { type Runner, run as realRun } from './run.ts';
import { claudeForServer, loginShellFor } from './serverPath.ts';
import { openBulbboard, openDeps } from './openApp.ts';
import { type OpenWait, type PageOpener, openWhenAnswering, opensPage, pageOpener } from './setupOpen.ts';

const OPTIONS = ['--dry-run', '--yes', '--remove', '--no-login', '--no-statusline', '--no-skill', '--no-cli', '--no-guardrails', '--no-app', '--adopt-findings'];

export const SETUP_USAGE = `Usage: ${CLI} setup
       ${CLI} setup --yes | --dry-run [--no-login] [--no-statusline] [--no-skill] [--no-cli] [--no-guardrails] [--no-app] [--adopt-findings] [--agent claude]
       ${CLI} setup --remove [--yes]

Alone it asks nothing: it opens ${NAME} as \`${CLI}\` does, and the setup guide makes each change with your click.
  --yes             make every change at once, for scripts
  --dry-run         only show the changes
  --adopt-findings  read the findings another tool left in ~/.claude/findings; without it ${CLI} uses a folder of its own there
  --remove          the uninstall: take back what setup added, after a y/N (with --yes, at once); findings, settings and the token stay
  --no-login        no start at login
  --no-statusline   leave Claude Code's status line alone
  --no-skill        no bulbboard-park-finding and council skills
  --no-cli          no ${CLI} command in ~/.local/bin
  --no-guardrails   no guardrail lines in ~/.claude/CLAUDE.md
  --no-app          no Mac app in ~/Applications
  --agent claude    the agent to set up (Claude Code, the only one supported now)`;

/** What setup says, and its exit code 2, when it would open the guide or ask, and no person is at a terminal. */
export const NO_TERMINAL =
  `${CLI} setup alone opens the setup guide for a person at a terminal, and there is none here, so nothing was changed. ` +
  `Rerun it with --yes to make the changes, or with --dry-run to see them first.`;

/** What setup says, with exit code 2, to an option that only goes with --yes or --dry-run. */
export const NEEDS_YES = (option: string) =>
  `${option} goes with --yes or --dry-run. ${CLI} setup alone asks nothing and opens the setup guide, where each change has its own button.`;

/** The machine setup acts on; tests pass a scratch one. */
export interface SetupDeps {
  /** Whether a person can answer the question (stdin is a terminal). */
  terminal: boolean;
  context: (projectRoot: string) => Promise<InstallContext>;
  run: Runner;
  /** Whether a person reads the output (stdout is a terminal): only then setup opens the page (src/setupOpen.ts). */
  stdoutTerminal: boolean;
  /** Asks a person one question and returns the answer; stdin and stdout by default. */
  ask: (question: string) => Promise<string>;
  /** The server and the browser setup opens the page with. */
  opener: PageOpener;
  /** How long and how often it asks the server (openWhenAnswering); tests pass a sleep that does not wait. */
  openWait: OpenWait;
  /** `bulbboard` itself (src/openApp.ts), which setup alone runs; resolves with the exit code. */
  openBulbboard: () => Promise<number>;
}

/** Runs setup for the package at `projectRoot` with the words after `setup`; resolves with the exit code. */
export async function runSetup(argv: string[], projectRoot: string, deps: Partial<SetupDeps> = {}): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(SETUP_USAGE);
    return 0;
  }
  // Before anything is read or written: another agent ends here, with no change on disk.
  const agentArg = parseAgentArg(argv);
  if (!agentArg.ok) {
    console.error(agentArg.message);
    return 2;
  }
  const args = new Set(agentArg.rest);
  for (const arg of args) {
    if (!OPTIONS.includes(arg)) {
      console.error(`Unknown option ${arg}.\n\n${SETUP_USAGE}`);
      return 2;
    }
  }
  // Without a terminal there is nobody to open the guide for, or to answer --remove's question: said at once, nothing written.
  const terminal = deps.terminal ?? Boolean(process.stdin.isTTY);
  const scripted = args.has('--yes') || args.has('--dry-run');
  if (!scripted && !terminal) {
    console.error(NO_TERMINAL);
    return 2;
  }
  if (!scripted && !args.has('--remove')) {
    const alone = [...args][0];
    if (alone !== undefined) {
      console.error(NEEDS_YES(alone));
      return 2;
    }
    // Setup alone is `bulbboard`: no question, no change outside Bulbboard's folder; the guide does the rest.
    return (deps.openBulbboard ?? (() => openBulbboard(openDeps(path.resolve(projectRoot)))))();
  }
  const run = deps.run ?? realRun;
  const ask =
    deps.ask ??
    (async (question: string) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    });

  async function check(): Promise<void> {
    const [major, minor] = process.versions.node.split('.').map(Number) as [number, number];
    if (major < 24 || (major === 24 && minor < 3)) throw new Error(`Node 24.3 or newer is needed; this is ${process.version}.`);
    const claude = await exec('claude', ['--version']);
    if (claude.code !== 0) throw new Error('claude is not on your PATH. Install Claude Code and sign in first.');
    const git = await exec('git', ['--version']);
    if (git.code !== 0) throw new Error('git is not on your PATH (xcode-select --install).');
    const old = claudeVersionProblem(claude.stdout);
    if (old) console.warn(`Warning: ${old}`);
    console.log(`Node ${process.version}, Claude Code ${claude.stdout.trim()}, ${git.stdout.trim()}.`);
    if (!platform.startAtLogin) console.log(`${platform.noStartAtLogin} "Start at login" is skipped.`);
    // claude as the server will look for it, on the PATH setup records (src/serverPath.ts), before anything is
    // written: a setup that cannot give the server claude stops with nothing half done. Nothing recorded (npx): nothing to check.
    const node = (ctx.info ?? installInfo({ root: ctx.projectRoot, execPath: ctx.node })).node;
    if (node === null) return;
    const found = await claudeForServer(run, ctx.home, serverPathFor(ctx.env, node), loginShellFor(platform.os, ctx.env));
    if (!found.ok) throw new Error(`Setup stopped, nothing was changed: ${found.problem}`);
  }

  const ctx = await (deps.context ?? installContext)(path.resolve(projectRoot));
  const { exec } = ctx;
  /** Start at login on this system (src/platform/): a LaunchAgent on macOS; skipped where there is none. */
  const platform = platformFor(ctx.os ?? process.platform, { home: ctx.home, env: ctx.env });
  const login = !args.has('--no-login') && platform.startAtLogin !== null;
  const next = login ? `Open the page: ${CLI} open (on the first visit the setup guide comes first, then a short tour).` : `Start Bulbboard and open the page: ${CLI} serve --open`;

  try {
    if (!args.has('--remove')) await check();
    if (!args.has('--remove') && !args.has('--dry-run')) {
      // node-pty has no install script: its spawn-helper is made executable here (and again at every server start).
      const pty = checkPty();
      for (const file of pty.changed) console.log(`Made ${file} executable (terminals need it).`);
      if (pty.problem) console.warn(`Warning: ${pty.problem}`);
    }
    // A findings folder another tool filled: Bulbboard's own folder, unless --adopt-findings (the guide asks the person).
    const findings: 'adopt' | undefined = args.has('--adopt-findings') ? 'adopt' : undefined;
    const steps = args.has('--remove')
      ? await planRemove(ctx)
      : await planInstall(ctx, {
          ...(findings ? { findings } : {}),
          login,
          statusLine: !args.has('--no-statusline'),
          skill: !args.has('--no-skill'),
          cli: !args.has('--no-cli'),
          guardrails: !args.has('--no-guardrails'),
          app: !args.has('--no-app'),
          restartLogin: true,
        });

    const todo = steps.filter((s) => s.apply);
    console.log('');
    for (const step of steps) console.log(`${step.apply ? '•' : '✓'} ${step.label}: ${step.detail}`);
    console.log('');
    let applied = false;
    if (args.has('--dry-run')) {
      console.log(todo.length === 0 ? 'Nothing to change.' : `Dry run: ${todo.length} change(s) above were not made.`);
    } else if (todo.length === 0) {
      console.log('Nothing to change.');
      if (!args.has('--remove')) console.log(next);
    } else {
      if (!args.has('--yes')) {
        const answer = await ask(`Make these ${todo.length} change(s)? [y/N] `);
        if (!/^y(es)?$/i.test(answer.trim())) {
          console.log('Nothing changed.');
          return 0;
        }
      }
      for (const step of todo) {
        await step.apply!();
        console.log(`done: ${step.label}`);
      }
      applied = true;
      console.log(args.has('--remove') ? '\nRemoved.' : `\nDone. Running sessions pick up the skills after /reload-plugins (Reload plugins on the page).\n${next}`);
    }
    const stdoutTerminal = deps.stdoutTerminal ?? Boolean(process.stdout.isTTY);
    if (opensPage({ stdoutTerminal, remove: args.has('--remove'), applied, login })) {
      console.log(await openWhenAnswering(deps.opener ?? pageOpener(ctx.env, run), deps.openWait));
    }
  } catch (err) {
    console.error((err as Error).message);
    return 1;
  }
  return 0;
}
