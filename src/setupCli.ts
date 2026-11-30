// `bulbboard setup [--dry-run] [--yes] [--remove] [--no-login] [--no-statusline] [--no-skill (bulbboard-park-finding and the council skills)] [--no-cli] [--no-guardrails] [--no-app (the Mac app)] [--agent claude]`
// Shows every change first; changes outside ~/.config/bulbboard only with your yes (or --yes).
// --agent is claude, which is also what it is without it: Codex and the others are planned, not supported yet.
// bin/bulbboard.mjs runs it (`npm run setup` too); scripts/setup.ts is a shim for the old way in.

import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseAgentArg } from './agentChoice.ts';
import { claudeVersionProblem } from './claudeVersion.ts';
import { checkPty } from './ptyCheck.ts';
import { installContext, planInstall, planRemove } from './install.ts';
import { platformFor } from './platform/index.ts';

const OPTIONS = ['--dry-run', '--yes', '--remove', '--no-login', '--no-statusline', '--no-skill', '--no-cli', '--no-guardrails', '--no-app'];

/** Runs setup for the package at `projectRoot` with the words after `setup`; resolves with the exit code. */
export async function runSetup(argv: string[], projectRoot: string): Promise<number> {
  // Before anything is read or written: another agent ends here, with no change on disk.
  const agentArg = parseAgentArg(argv);
  if (!agentArg.ok) {
    console.error(agentArg.message);
    return 2;
  }
  const args = new Set(agentArg.rest);
  for (const arg of args) {
    if (!OPTIONS.includes(arg)) {
      console.error(`Unknown option ${arg}. Options: ${OPTIONS.join(' ')}`);
      return 2;
    }
  }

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
  }

  const ctx = await installContext(path.resolve(projectRoot));
  const { exec } = ctx;
  /** Start at login on this system (src/platform/): a LaunchAgent on macOS; skipped where there is none. */
  const platform = platformFor(process.platform, { home: ctx.home, env: ctx.env });

  try {
    if (!args.has('--remove')) await check();
    if (!args.has('--remove') && !args.has('--dry-run')) {
      // node-pty has no install script: its spawn-helper is made executable here (and again at every server start).
      const pty = checkPty();
      for (const file of pty.changed) console.log(`Made ${file} executable (terminals need it).`);
      if (pty.problem) console.warn(`Warning: ${pty.problem}`);
    }
    const steps = args.has('--remove')
      ? await planRemove(ctx)
      : await planInstall(ctx, {
          login: !args.has('--no-login') && platform.startAtLogin !== null,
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
    if (todo.length === 0) {
      console.log('Nothing to change.');
      return 0;
    }
    if (args.has('--dry-run')) {
      console.log(`Dry run: ${todo.length} change(s) above were not made.`);
      return 0;
    }
    if (!args.has('--yes')) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question(`Make these ${todo.length} change(s)? [y/N] `);
      rl.close();
      if (!/^y(es)?$/i.test(answer.trim())) {
        console.log('Nothing changed.');
        return 0;
      }
    }
    for (const step of todo) {
      await step.apply!();
      console.log(`done: ${step.label}`);
    }
    console.log(args.has('--remove') ? '\nRemoved.' : '\nDone. Running sessions pick up the skills after /reload-plugins (Reload plugins on the page).');
  } catch (err) {
    console.error((err as Error).message);
    return 1;
  }
  return 0;
}
