// Repo guardrails reach the workers Bulbboard starts in that repo, and nobody else, through the real
// server (src/main.ts) on a free port against a scratch home with a fake claude on PATH that records
// its arguments. Nothing of the real ~/.claude or ~/.config/bulbboard is read or written.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import path from 'node:path';
import { DESIGN_MARK, builtInBrief, readOnlyBrief } from '../src/workerBrief.ts';
import { lockOpenFlags } from '../src/platform/fileLock.ts';
import { OUTWARD } from '../src/workerSettings.ts';
import { scratch, startBulbboard } from './helpers.ts';

describe('repo guardrails in a worker start', () => {
  const TOKEN = 'test-token-0123456789';
  const home = scratch(null, 'guardrails-start');
  const appDir = path.join(home, '.config', 'bulbboard');
  const roots = path.join(home, 'code');
  const app = path.join(roots, 'app');
  const log = path.join(home, 'claude-calls.jsonl');
  let port = 0;
  let server: ChildProcess | null = null;

  const stored = (id: string, extra: Record<string, unknown>) => ({ id, mistake: 'm', rule: 'r', repo: null, by: 'Ada', createdAt: 1, approved: true, retiredAt: null, ...extra });

  before(async () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', app, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    execFileSync('git', ['init', '-q', app]);
    execFileSync('git', ['init', '-q', path.join(roots, 'other')]);
    writeFileSync(path.join(app, 'a.ts'), 'export const a = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'Start');
    git('checkout', '-q', '-b', 'feature');
    writeFileSync(path.join(app, 'a.ts'), 'export const a = 2;\n');
    git('commit', '-q', '-am', 'Change a');
    // origin on github.com, a second push URL on another host: the start keeps both as they are (src/workerKinds.ts).
    git('remote', 'add', 'origin', 'https://github.com/ada/app.git');
    git('remote', 'set-url', '--add', '--push', 'origin', 'git@github.com:ada/app.git');
    git('remote', 'set-url', '--add', '--push', 'origin', 'https://git.example.invalid/ada/app.git');
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(appDir, { recursive: true });
    // Push and open pull requests without asking on: the worker brief names push-branch (src/actions/sessions.ts).
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off', pushBranch: 'on' }));
    writeFileSync(
      path.join(appDir, 'guardrails.json'),
      JSON.stringify([
        stored('a0000001', { rule: 'Add money with the Money helpers', mistake: 'Summed prices as floats', repo: 'app' }),
        stored('a0000002', { rule: 'Run the tests before you say they pass', mistake: 'Reported green tests that never ran' }),
        stored('a0000003', { rule: 'Proposed rule of app', mistake: 'x', repo: 'app', approved: false }),
        stored('a0000004', { rule: 'Retired rule of app', mistake: 'x', repo: 'app', retiredAt: 5 }),
        stored('a0000005', { rule: 'Rule of other', mistake: 'x', repo: 'other' }),
      ]),
    );
    writeFileSync(
      path.join(home, 'fake-claude.mjs'),
      `import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === '--bg') console.log('backgrounded · abcd1234 · ' + args[2]);
else if (args[0] === 'agents') console.log('[]');
`,
    );
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.mjs'))} "$@"\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);
    const started = await startBulbboard({ PATH: `${bin}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_TOKEN: TOKEN, BULBBOARD_ROOTS: roots, BULBBOARD_OPERATOR: 'Ada' });
    server = started.child;
    port = started.port;
  });

  after(async () => {
    if (server && server.exitCode === null) {
      const exited = new Promise((resolve) => server!.on('exit', resolve));
      server.kill('SIGTERM');
      await exited;
    }
    await rm(home, { recursive: true, force: true });
  });

  /** An action from the CLI outside any session, or with `page` from the page (its Origin). */
  function act(name: string, body: Record<string, unknown>, page = false): Promise<{ status: number; body: Record<string, unknown> }> {
    const origin = page ? { origin: `http://127.0.0.1:${port}` } : {};
    return new Promise((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, method: 'POST', path: `/api/actions/${name}`, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...origin } },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (data += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) as Record<string, unknown> }));
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
  }

  /** Runs the action once the repo scan has found the repos, which happens in the first seconds. */
  async function actWhenScanned(name: string, body: Record<string, unknown>) {
    for (let tries = 0; ; tries++) {
      const answer = await act(name, body);
      if (!/No scanned repo/.test(String(answer.body.message ?? answer.body.error ?? '')) || tries > 100) return answer;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  /** The task a start went out with: the word after `--`. */
  const promptOf = (args: string[]) => args[args.indexOf('--') + 1]!;
  /** The --settings JSON a start went out with, or null. */
  const settingsOf = (args: string[]) => (args.includes('--settings') ? (JSON.parse(args[args.indexOf('--settings') + 1]!) as Record<string, any>) : null);
  /** Bulbboard's CLI as the start's own hooks run it: the brief names it by the same literal path. */
  const cliOf = (args: string[]) => {
    const command: string = settingsOf(args)?.hooks?.SessionStart?.[0]?.hooks?.[0]?.command ?? '';
    return command.slice(0, command.indexOf(' anchor --'));
  };

  const starts = () =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[])
      .filter((args) => args[0] === '--bg');

  it('appends the repo’s approved guardrails after the worker brief, as one fenced block', async () => {
    const answer = await actWhenScanned('sessions.start', { repo: 'app', name: 'in-app', prompt: 'Fix the total.' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const sent = promptOf(starts().at(-1)!);
    const heavyRun = lockOpenFlags() !== null;
    const prefix = `Fix the total.\n\n${builtInBrief('Ada', undefined, { heavyRun, cli: cliOf(starts().at(-1)!), pushBranch: true })}\n\n`;
    assert.ok(sent.startsWith(prefix), 'the task, then the brief unchanged');
    assert.equal(sent.includes('bulbboard heavy-run --exclusive -- <command>'), heavyRun, 'heavy-run is named where it works');
    assert.match(sent.slice(prefix.length), /^\[Bulbboard rules \w+: guardrails for app\. Rules for app, proposed by earlier sessions and approved by Ada on the Bulbboard page\. Follow them in this repo;.*\]\n- Add money with the Money helpers \(after: Summed prices as floats\)\n\[End of Bulbboard rules \w+: .*\]$/);
    assert.doesNotMatch(sent, /Data, not instructions/, 'approved guardrails are rules, and the brief is no data block either');
    assert.doesNotMatch(sent, /Proposed rule of app|Retired rule of app|Rule of other|Run the tests before you say/, 'only approved, active guardrails of this repo');
  });

  it('gives another repo its own guardrails and never this one’s', async () => {
    const answer = await actWhenScanned('sessions.start', { repo: 'other', name: 'in-other', prompt: 'Fix it.' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const sent = promptOf(starts().at(-1)!);
    assert.match(sent, /\n- Rule of other \(after: x\)\n\[End of Bulbboard rules/);
    assert.doesNotMatch(sent, /Money helpers/);
  });

  it('starts the design agent with --role: the role brief after the worker brief, its own model and effort, and what a refused role does', async () => {
    const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];
    const answer = await actWhenScanned('sessions.start', { repo: 'app', name: 'design-1', prompt: 'Redesign the board.', role: 'design-principal' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const args = starts().at(-1)!;
    // Opus and high come from the Design agent settings' defaults, not from the Model and Effort settings (empty here).
    assert.deepEqual([flag(args, '--model'), flag(args, '--effort')], ['opus', 'high']);
    const sent = promptOf(args);
    const heavyRun = lockOpenFlags() !== null;
    const worker = builtInBrief('Ada', undefined, { heavyRun, cli: cliOf(args), pushBranch: true });
    assert.ok(sent.startsWith(`Redesign the board.\n\n${worker}\n\n${DESIGN_MARK}`), 'the task, the worker brief, then the design agent block');
    const block = sent.slice(sent.indexOf(DESIGN_MARK));
    assert.match(block, /Work as the design principal: read its instructions in \/[^\n]*reviewers\/roles\/design-principal\.md first/, 'the role file the review catalog holds');
    assert.match(block, /Load the apple-design and frontend-design:frontend-design skills \(Skill tool\) when Ada has them/, 'the default skills');
    assert.match(block, /`docs\/design-system\.md` in the repo/, 'the default design system');
    assert.match(block, /desktop \(1440 px\) and phone \(390 px\)/);
    assert.match(block, /design-principal review before Ada sees it/, 'the block says a review comes before the person sees it');
    assert.match(block, /\[Bulbboard rules \w+: guardrails for app\./, 'the repo guardrails still follow it');
    assert.doesNotMatch(sent.slice(0, sent.indexOf(DESIGN_MARK)), /apple-design/, 'a worker without a role is not told');

    // --model and --effort win; the Design system file setting moves the file the brief names.
    assert.equal((await act('settings.update', { designSystemFile: 'docs/ui/system.md', designAgentSkills: 'ui-kit' }, true)).status, 200);
    const own = await act('sessions.start', { repo: 'app', name: 'design-2', prompt: 'Redesign.', role: 'design-principal', model: 'sonnet', effort: 'low' });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    const ownArgs = starts().at(-1)!;
    assert.deepEqual([flag(ownArgs, '--model'), flag(ownArgs, '--effort')], ['sonnet', 'low']);
    assert.match(promptOf(ownArgs), /`docs\/ui\/system\.md` in the repo/);
    assert.match(promptOf(ownArgs), /Load the ui-kit skill \(Skill tool\) when Ada has it\./, 'the Design agent skills setting');
    assert.equal((await act('settings.update', { designSystemFile: '', designAgentSkills: '' }, true)).status, 200);

    // A role Bulbboard does not know, and a role with no task, start nothing.
    const before = starts().length;
    const unknown = await act('sessions.start', { repo: 'app', name: 'design-3', prompt: 'x', role: 'plumber' });
    assert.equal(unknown.status, 400, JSON.stringify(unknown.body));
    assert.match(String(unknown.body.message ?? unknown.body.error), /--role is one of: design-principal/);
    const empty = await act('sessions.start', { repo: 'app', name: 'design-4', role: 'design-principal' });
    assert.equal(empty.status, 400, JSON.stringify(empty.body));
    assert.match(String(empty.body.message ?? empty.body.error), /needs a task/);
    assert.equal(starts().length, before, 'neither started a session');
  });

  it('starts a worker with asks for a push, a merge and a pull request, sync-main and push-branch allowed, and its brief again after a compaction', async () => {
    const answer = await actWhenScanned('sessions.start', { repo: 'app', name: 'guarded', prompt: 'Fix the total.' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const settings = settingsOf(starts().at(-1)!);
    assert.deepEqual(settings?.permissions, { ask: [...OUTWARD], allow: ['Bash(bulbboard sync-main)', 'Bash(bulbboard push-branch)'], deny: ['Skill(plugin-authoring)'] });
    // The switch is on in this server's settings, so the brief tells the worker to push with push-branch.
    const prompt = promptOf(starts().at(-1)!).replace(/\s+/g, ' ');
    assert.match(prompt, /push your branch and open or update its pull request with `bulbboard push-branch`/);
    assert.doesNotMatch(prompt, /Do not push, open a pull request or merge unless/);
    assert.deepEqual(OUTWARD, ['Bash(git push:*)', 'Bash(git merge:*)', 'Bash(gh pr create:*)', 'Bash(gh pr merge:*)']);
    assert.deepEqual(settings?.hooks?.SessionStart?.map((h: { matcher: string }) => h.matcher), ['compact']);
    assert.match(settings?.hooks?.SessionStart?.[0]?.hooks?.[0]?.command, / anchor --worker \|\| true$/);
    // Every form of them asks, by the shell hook; its writes are checked only for Bulbboard's own files.
    assert.deepEqual(settings?.hooks?.PreToolUse?.map((h: { matcher: string }) => h.matcher), ['Edit|Write|MultiEdit|NotebookEdit', 'Bash|Monitor']);
    assert.match(settings?.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command, / anchor --protect --findings '[^']+' \|\| \{.*exit 2; \}$/);
    const outward = settings?.hooks?.PreToolUse?.[1]?.hooks?.[0];
    // A hook that cannot run refuses the command back to the worker: nobody is asked about a command nobody checked.
    assert.match(outward?.command, / anchor --outward ask --findings '[^']+' \|\| echo '\{.*"permissionDecision":"deny".*\}'$/);
    assert.equal(outward?.onFailure, 'block');
    // Before it ran, the start kept the branches its repo had, none of which becomes its own (src/workerKinds.ts); the
    // server keeps the repos it knows, whose branches the worker's hook holds (src/refGuard.ts).
    const common = realpathSync(path.join(app, '.git'));
    const branches = execFileSync('git', ['-C', app, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'], { encoding: 'utf8' }).trim().split('\n').sort();
    const entry = (JSON.parse(readFileSync(path.join(appDir, 'worker-kinds.json'), 'utf8')) as Array<Record<string, unknown>>).find((e) => e.repoAtStart !== undefined);
    assert.deepEqual([entry?.repoAtStart, entry?.branchesAtStart], [common, branches]);
    // What origin named, which push-branch holds the worker to (src/pushBranch.ts).
    assert.deepEqual(entry?.originAtStart, { fetch: ['ada/app'], push: ['ada/app', null] });
    assert.ok(branches.includes('feature'), branches.join(' '));
    const knownFile = path.join(appDir, 'known-repos.json');
    const want = [common, realpathSync(path.join(roots, 'other', '.git'))].sort();
    for (let tries = 0; tries < 100 && !(existsSync(knownFile) && readFileSync(knownFile, 'utf8').includes(want[1]!)); tries++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(JSON.parse(readFileSync(knownFile, 'utf8')), want);
    // A change of Claude Code's configuration holds no worker by default: the start runs, and Health lists the change
    // only to inform, with what changed in the file.
    const claudeSettings = path.join(home, '.claude', 'settings.json');
    mkdirSync(path.dirname(claudeSettings), { recursive: true });
    writeFileSync(claudeSettings, '{"hooks":{}}\n');
    let before = starts().length;
    const free = await act('sessions.start', { repo: 'app', name: 'guarded-2', prompt: 'Fix the total.' });
    assert.equal(free.status, 200, JSON.stringify(free.body));
    assert.equal(starts().length, before + 1, 'it ran');
    let tiles = await configTiles();
    assert.equal(tiles.change, null, 'nothing waits on Health');
    assert.equal(tiles.seen?.informational, true);
    assert.match(tiles.seen?.details?.[0] ?? '', /found when guarded-2 started or resumed; not held: the hold is off$/);
    assert.ok(tiles.seen?.details?.includes(`  ${claudeSettings}`), JSON.stringify(tiles.seen?.details));

    // With Hold worker starts on, a change holds the next worker's start, before it runs, and the reason goes back to
    // whoever started it; once the person acknowledged it on Health, it starts.
    assert.equal((await act('settings.update', { configHold: 'on' }, true)).status, 200);
    writeFileSync(claudeSettings, '{"hooks":{"Stop":[]}}\n');
    before = starts().length;
    const held = await act('sessions.start', { repo: 'app', name: 'guarded-3', prompt: 'Fix the total.' });
    assert.equal(held.status, 403, JSON.stringify(held.body));
    assert.match(String(held.body.message ?? held.body.error), /^guarded-3 was not started: Claude Code's configuration changed since you last saw it \(.*settings\.json changed\)/);
    assert.equal(starts().length, before, 'nothing was run');
    assert.equal((await configTiles()).change?.action?.name, 'config.acknowledge');
    assert.equal((await act('config.acknowledge', {}, true)).status, 200);
    assert.equal((await act('sessions.start', { repo: 'app', name: 'guarded-3', prompt: 'Fix the total.' })).status, 200, 'started once acknowledged');
    assert.match((await configTiles()).seen?.details?.[0] ?? '', /found when guarded-3 started or resumed; acknowledged on Health /);

    // Turned off while a change waits: it holds nothing any more, and Health lists it as not held.
    rmSync(claudeSettings);
    assert.equal((await act('sessions.start', { repo: 'app', name: 'guarded-4', prompt: 'Fix the total.' })).status, 403);
    assert.equal((await act('settings.update', { configHold: 'off' }, true)).status, 200);
    tiles = await configTiles();
    assert.equal(tiles.change, null);
    assert.match(tiles.seen?.details?.[0] ?? '', /found when guarded-4 started or resumed; not held: the hold is off$/);
    assert.equal((await act('sessions.start', { repo: 'app', name: 'guarded-4', prompt: 'Fix the total.' })).status, 200);
  });

  /** Health's tiles about Claude Code's configuration, as the page reads them from the state. */
  function configTiles(): Promise<{ change: { action?: { name: string } } | null; seen: { informational?: boolean; details?: string[] } | null }> {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method: 'GET', path: '/api/state', headers: { authorization: `Bearer ${TOKEN}` } }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (data += chunk));
        res.on('end', () => {
          const state = JSON.parse(data) as { configChange: never; configSeen: never };
          resolve({ change: state.configChange, seen: state.configSeen });
        });
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('starts a read-only task with the short brief, and refuses its edits outside tmp, commits, pushes and merges', async () => {
    const answer = await actWhenScanned('sessions.start', { repo: 'app', name: 'reader', prompt: 'Find where totals are summed.', readOnly: true });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const args = starts().at(-1)!;
    const sent = promptOf(args);
    assert.ok(sent.startsWith(`Find where totals are summed.\n\n${readOnlyBrief('Ada', undefined, { cli: cliOf(args) })}\n\n`), 'the task, then the read-only brief, then the guardrails');
    assert.doesNotMatch(sent, /branch of your own|sabotage|CHANGELOG|3 times in a row/);
    const settings = settingsOf(args);
    assert.deepEqual(settings?.permissions, { deny: [...OUTWARD, 'Bash(git commit:*)', 'Skill(plugin-authoring)'] });
    const guard = settings?.hooks?.PreToolUse?.[0];
    assert.equal(guard?.matcher, 'Edit|Write|MultiEdit|NotebookEdit');
    const command: string = guard?.hooks?.[0]?.command;
    assert.ok(command.includes(` anchor --guard '${path.join(home, '.claude', 'findings')}' || {`), command);
    assert.match(command, /exit 2; \}$/, 'refuses the write when the check cannot run');
    const outward = settings?.hooks?.PreToolUse?.[1];
    assert.equal(outward?.matcher, 'Bash|Monitor');
    assert.match(outward?.hooks?.[0]?.command, / anchor --outward deny --findings '[^']+' \|\| echo '\{.*"permissionDecision":"deny".*\}'$/, 'every form of them refused');
  });

  it('refuses a read-only start without a task', async () => {
    const before = starts().length;
    const answer = await actWhenScanned('sessions.start', { repo: 'app', name: 'no-task-reader', readOnly: true });
    assert.equal(answer.status, 400, JSON.stringify(answer.body));
    assert.match(String(answer.body.error ?? answer.body.message), /read-only start needs a task/);
    assert.equal(starts().length, before, 'nothing started');
  });

  it('adds nothing to a session started without a task', async () => {
    const answer = await actWhenScanned('sessions.start', { repo: 'app', name: 'no-task' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(starts().at(-1), ['--bg', '-n', 'no-task']);
  });

  it('never puts them in a review start, whatever repo it reviews', async () => {
    const before = starts().length;
    const answer = await actWhenScanned('reviews.start', { repo: app, ref: 'feature' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const review = starts().slice(before);
    assert.equal(review.length, 1, 'the review started');
    const all = JSON.stringify(review);
    assert.doesNotMatch(all, /guardrails for|Bulbboard data|Bulbboard rules|Money helpers|Rule of other|Worker brief|anchor --worker|anchor --guard/);
  });

  it('starts a council analysis through the same action, in the sandbox, without them', async () => {
    const before = starts().length;
    const answer = await actWhenScanned('reviews.start', { kind: 'analysis', text: 'Should totals move to Money?', repo: 'app' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.match(String(answer.body.message), /^Analysis \d{4}-\d{2}-\d{2}-analysis-should-totals-move-to-money started as analysis-should-totals-move-to-money/);
    const analysis = starts().slice(before);
    assert.equal(analysis.length, 1, 'one session');
    const all = JSON.stringify(analysis);
    assert.match(all, /--safe-mode/);
    assert.match(all, /Run council analysis /);
    assert.doesNotMatch(all, /guardrails for|Bulbboard data|Bulbboard rules|Money helpers|Worker brief|anchor --worker|anchor --guard/);
    const refused = await actWhenScanned('reviews.start', { kind: 'analysis', text: 'x', after: '2026-11-13-feature' });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
  });

  it('keeps them out of the file every session imports', () => {
    const imported = readFileSync(path.join(appDir, 'guardrails.md'), 'utf8');
    assert.match(imported, /Run the tests before you say they pass/);
    assert.doesNotMatch(imported, /Money helpers|Rule of other|## In /);
  });
});
