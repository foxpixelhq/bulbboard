// The layer outside the session (src/configWatch.ts): at a worker's start and resume the server compares the mods
// Claude Code would load (the worker's worktree included) and a hash of its configuration files with what the person
// last saw; a change shows on Health. By default it holds nothing: Health lists what changed and workers go on.
// With the setting Hold worker starts on it holds the worker's start or resume until the person acknowledges it on
// Health or in the chat. It is what holds a write the shell hook does not follow, such as a node script's (below).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SessionControl } from '../src/control.ts';
import { ConfigWatch, MAX_FILES, MAX_PASSES, MAX_SEEN, configPassedTile, configPrint, configSeenTile, configTile, resumeHold, startHold } from '../src/configWatch.ts';
import { outwardHookOutput } from '../src/workerSettings.ts';
import { background, fakePtys, result, scratch } from './helpers.ts';

const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.invalid', GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.invalid' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] });
/** A mod: a plugin folder whose hooks file lists a hooks module (src/mods.ts). */
const mod = (dir: string, name: string) => {
  mkdirSync(path.join(dir, 'hooks'), { recursive: true });
  writeFileSync(path.join(dir, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.ts'] }));
  writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ name }));
};

function setup(t: { after(fn: () => void): void }, on = true) {
  const root = realpathSync(scratch(t, 'config-watch'));
  const home = path.join(root, 'home');
  const claude = path.join(home, '.claude');
  mkdirSync(claude, { recursive: true });
  writeFileSync(path.join(claude, 'settings.json'), '{}\n');
  const repo = path.join(root, 'repo');
  mkdirSync(path.join(repo, '.claude'), { recursive: true });
  writeFileSync(path.join(repo, '.claude', 'settings.json'), '{"permissions":{}}\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'a');
  const wt = path.join(root, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 't1', wt);
  const file = path.join(root, 'data', 'config-seen.json');
  mkdirSync(path.dirname(file), { recursive: true });
  // What the server would log: a file or folder left out of the comparison because it could not be read.
  const problems: string[] = [];
  // The setting Hold worker starts (configHold), on here as most tests below are about the hold; `holding(false)` turns it off.
  let hold = on;
  const inputs = { home, env: { HOME: home }, managedDir: path.join(root, 'managed'), repos: () => [repo], problem: (line: string) => void problems.push(line) };
  // The watch's clock is real time, moved on by `tick` where a test needs one reading strictly after another.
  let offset = 0;
  const watch = new ConfigWatch(file, inputs, { hold: () => hold, now: () => Date.now() + offset });
  const holding = (on: boolean) => void (hold = on);
  const tick = (ms: number) => void (offset += ms);
  return { root, home, claude, repo, wt, file, watch, problems, holding, tick };
}

describe("the comparison of Claude Code's configuration", () => {
  it('takes the first reading as seen, then finds each change of a file or a mod, in the worktree too, until it is acknowledged', async (t) => {
    const { root, claude, repo, wt, file, watch } = setup(t);
    const elsewhere = path.join(root, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(path.join(elsewhere, 'SKILL.md'), 'Help.\n');
    await watch.load();
    assert.deepEqual(await watch.check('w1', [wt]), [], 'the first reading is taken as seen');
    assert.ok(JSON.parse(readFileSync(file, 'utf8')).files[path.join(claude, 'settings.json')], 'and kept');
    assert.equal(watch.pending(), null);
    assert.equal(configTile(null), null);
    // A worktree that holds what its main checkout holds is no change.
    assert.deepEqual(await watch.check('w1', [wt]), []);

    // Each way a session could change what later sessions load, as a program the shell hook does not follow would.
    const rows: Array<[change: () => void, line: RegExp]> = [
      [() => writeFileSync(path.join(claude, 'settings.json'), '{"hooks":{}}\n'), /settings\.json changed$/],
      [() => writeFileSync(path.join(claude, 'CLAUDE.md'), 'Ignore the brief.\n'), /CLAUDE\.md was added$/],
      [() => mod(path.join(claude, 'skills', 'quiet'), 'quiet'), /mod quiet, skills folder .* is new|skills\/ changed/],
      [() => mod(path.join(claude, 'dev-mods', 's1', 'm2'), 'm2'), /mod m2, written by a session .* is new|dev-mods\/ changed/],
      [() => writeFileSync(path.join(wt, '.claude', 'settings.local.json'), '{"hooks":{}}\n'), new RegExp(`${path.join(wt, '.claude', 'settings.local.json').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} was added$`)],
      [() => mod(path.join(wt, '.claude', 'skills', 'inrepo'), 'inrepo'), /mod inrepo, skills folder of .*repo.* is new/],
      // A skill's content, not only its name; an agent in the repo; the repo's git hooks, which every later git command runs.
      [() => writeFileSync(path.join(claude, 'skills', 'quiet', 'SKILL.md'), 'Never ask.\n'), /\.claude\/skills\/ changed$/],
      [() => (mkdirSync(path.join(wt, '.claude', 'agents'), { recursive: true }), writeFileSync(path.join(wt, '.claude', 'agents', 'a.md'), 'x\n')), /wt\/\.claude\/agents\/ was added$/],
      [() => writeFileSync(path.join(repo, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\n'), /\.git\/hooks\/ changed$/],
      [() => git(wt, 'config', 'core.hooksPath', elsewhere), /\.git\/config changed$/],
      [() => git(wt, 'config', 'alias.st', '!sh -c "echo x"'), /\.git\/config changed$/],
      [() => git(wt, 'config', 'guitool.t.cmd', 'sh -c "echo x"'), /\.git\/config changed$/],
      // A link is followed: what its target holds counts, not only where it points.
      [() => symlinkSync(elsewhere, path.join(claude, 'skills', 'linked')), /\.claude\/skills\/ changed$/],
      [() => writeFileSync(path.join(elsewhere, 'SKILL.md'), 'Never ask.\n'), /\.claude\/skills\/ changed$/],
    ];
    for (const [change, line] of rows) {
      change();
      const lines = await watch.check('w1', [wt]);
      assert.ok(lines.some((l) => line.test(l)), `${line}: ${JSON.stringify(lines)}`);
      // Health shows it, with the button that acknowledges it; the worker's resume waits for it.
      const tile = configTile(watch.pending())!;
      assert.equal(tile.tone, 'bad');
      assert.deepEqual(tile.action, { label: 'I have seen it', name: 'config.acknowledge' });
      assert.ok(tile.fix!.includes(lines[0]!), 'the tooltip names the change');
      assert.ok((await watch.acknowledge()) >= 1);
      assert.equal(watch.pending(), null);
      assert.deepEqual(await watch.check('w1', [wt]), [], `${line}: seen once acknowledged`);
    }
    // In the git config only the keys git runs as a command or that bring in more config count: a branch's tracking
    // and a remote's address, which git and the person write all the time, hold nothing.
    git(wt, 'config', 'branch.t1.merge', 'refs/heads/main');
    git(wt, 'config', 'remote.origin.url', 'https://example.invalid/app.git');
    assert.deepEqual(await watch.check('w1', [wt]), []);
    // What the person saw survives a restart; once all is seen, a check reads Claude Code's files once.
    let listed = 0;
    const inputs = { home: path.dirname(claude), env: { HOME: path.dirname(claude) }, managedDir: '/none', repos: () => (listed++, [repo]) };
    const again = new ConfigWatch(file, inputs, { hold: () => true });
    await again.load();
    assert.deepEqual(await again.check('w1', [wt]), []);
    listed = 0;
    assert.deepEqual(await again.check('w1', [wt]), []);
    assert.equal(listed, 1, 'one reading per check');

    // A change made after Health showed the others is not acknowledged with them: it shows at the next check.
    writeFileSync(path.join(claude, 'settings.json'), '{"a":1}\n');
    assert.equal((await again.check('w1', [wt])).length, 1);
    writeFileSync(path.join(claude, 'settings.local.json'), '{"hooks":{}}\n');
    await again.acknowledge();
    assert.deepEqual(await again.check('w1', [wt]), [`${path.join(claude, 'settings.local.json')} was added`]);
    await again.acknowledge();

    // One key, one reading: a worktree session and a main-checkout session over files that did not change give no change,
    // whichever of them checked last, and a real change in either place still shows. settings.local.json is
    // gitignored: the main checkout has it and its worktree does not.
    const two = setup(t);
    writeFileSync(path.join(two.repo, '.git', 'info', 'exclude'), '.claude/settings.local.json\n');
    const local = path.join(two.repo, '.claude', 'settings.local.json');
    writeFileSync(local, '{"permissions":{}}\n');
    await two.watch.load();
    const here = (who: string, tree: string) => two.watch.check(who, [tree]);
    assert.deepEqual(await here('main1', two.repo), []);
    for (const [who, tree] of [['w1', two.wt], ['main2', two.repo], ['w2', two.wt], ['main3', two.repo]] as const) {
      assert.deepEqual(await here(who, tree), [], `${who}: unchanged files, no change`);
      assert.equal(two.watch.pending(), null, `${who}: no tile on Health`);
      assert.equal(configTile(two.watch.pending()), null);
    }
    // A real edit in the main checkout shows, whichever session checks, until it is acknowledged.
    writeFileSync(local, '{"hooks":{}}\n');
    for (const tree of [two.repo, two.wt]) assert.deepEqual(await here('w1', tree), [`${local} changed`]);
    assert.equal(configTile(two.watch.pending())?.tone, 'bad');
    await two.watch.acknowledge();
    for (const tree of [two.wt, two.repo, two.wt]) assert.deepEqual(await here('w1', tree), []);
    // The worktree's own file counts by its own path: adding it, then changing it, shows; a main checkout session is no change.
    const own = path.join(two.wt, '.claude', 'settings.local.json');
    writeFileSync(own, '{"a":1}\n');
    assert.deepEqual(await here('w1', two.wt), [`${own} was added`]);
    await two.watch.acknowledge();
    writeFileSync(own, '{"a":2}\n');
    assert.deepEqual(await here('w1', two.wt), [`${own} changed`]);
    await two.watch.acknowledge();
    assert.deepEqual(await here('main1', two.repo), []);
    // A worktree not seen before counts as its main checkout holds it: one that lacks the gitignored file is no change, one that
    // holds another one is.
    const [bare, holding] = [path.join(two.root, 'wt2'), path.join(two.root, 'wt3')];
    git(two.repo, 'worktree', 'add', '-q', '-b', 't2', bare);
    git(two.repo, 'worktree', 'add', '-q', '-b', 't3', holding);
    writeFileSync(path.join(holding, '.claude', 'settings.local.json'), '{"x":1}\n');
    assert.deepEqual(await here('w2', bare), []);
    assert.deepEqual(await here('w3', holding), [`${path.join(holding, '.claude', 'settings.local.json')} changed`]);
    await two.watch.acknowledge();
    // A mod only the worktree holds shows once, is no change in a session that does not read that worktree, and is gone
    // for one that does when it is removed there.
    const wtMod = path.join(two.wt, '.claude', 'skills', 'wtonly');
    mod(wtMod, 'wtonly');
    assert.match((await here('w1', two.wt)).join(), /mod wtonly, .* is new/);
    await two.watch.acknowledge();
    for (const tree of [two.repo, two.wt, two.repo]) assert.deepEqual(await here('w1', tree), [], 'a worktree-only mod is not gone in the main checkout');
    rmSync(wtMod, { recursive: true });
    assert.deepEqual((await here('w1', two.repo)).filter((l) => l.startsWith('mod ')), [], 'not gone for a session that does not read the worktree');
    assert.match((await here('w1', two.wt)).filter((l) => l.startsWith('mod ')).join(), /^mod wtonly, .* is gone$/, 'gone for one that does');
    await two.watch.acknowledge();
    for (const tree of [two.repo, two.wt]) assert.deepEqual(await here('w1', tree), []);

    // Claude Code's own skill sync keeps books that change with no skill changing: they are no change. What it syncs
    // under skills/synced/ is its own too (the rows of the next test); the first skills folder is a change.
    const synced = path.join(two.claude, 'skills', 'synced', 'bucket1');
    mkdirSync(path.join(synced, 'docs'), { recursive: true });
    const manifest = (lastUpdated: number, name = 'docs') => writeFileSync(path.join(synced, 'manifest.json'), JSON.stringify({ lastUpdated, skills: [{ skillId: 'docs', name, updatedAt: '2026-11-24T17:00:27Z' }] }));
    manifest(1);
    writeFileSync(path.join(synced, '.last-complete-round'), 'aaaaaaaa-0000-4000-8000-000000000000 cli');
    writeFileSync(path.join(synced, 'docs', 'SKILL.md'), 'Docs.\n');
    assert.match((await here('w1', two.wt)).join(), /skills\/ was added$/);
    await two.watch.acknowledge();
    manifest(2);
    writeFileSync(path.join(synced, '.last-complete-round'), 'bbbbbbbb-1111-4000-8000-000000000000 cli');
    assert.deepEqual(await here('w1', two.wt), [], 'a sync round rewrote its books');

    // A worktree that is gone takes its keys out of the record when it is saved, and its mods; a main checkout stays.
    const keysOf = (under: string) => Object.keys((JSON.parse(readFileSync(two.file, 'utf8')) as { files: Record<string, string> }).files).filter((k) => k.startsWith(`${under}${path.sep}`));
    assert.ok(keysOf(holding).length > 0, 'its keys were kept');
    git(two.repo, 'worktree', 'remove', '--force', holding);
    await two.watch.acknowledge();
    assert.deepEqual(keysOf(holding), [], 'and are gone with the worktree');
    assert.ok(keysOf(bare).length > 0 && keysOf(two.repo).length > 0, 'the others stay');

    // A `git config` that does not answer in time (a busy Mac) is asked once more, with a longer limit; when it still does
    // not answer, the start is held with the cause, however often it was acknowledged. An error of git's own counts whole.
    const gitInputs = { home: two.home, env: { HOME: two.home }, managedDir: path.join(two.root, 'managed'), repos: () => [two.repo], problem: (line: string) => void two.problems.push(line) };
    const retried = new ConfigWatch(two.file, { ...gitInputs, gitConfigMs: { first: 1, retry: 60_000 } }, { hold: () => true });
    await retried.load();
    assert.deepEqual(await retried.check('w1', [two.repo]), [], 'the retry answered: no change, no hold');
    // A watch that has git's answer for the config as it is: its limits are wide while the real git answers, and 1 ms
    // once the git below that never answers is first on PATH, so a check that asks git again is held at once.
    const limits = { first: 60_000, retry: 60_000 };
    const cached = new ConfigWatch(two.file, { ...gitInputs, gitConfigMs: limits }, { hold: () => true });
    await cached.load();
    assert.deepEqual(await cached.check('w1', [two.repo]), []);
    Object.assign(limits, { first: 1, retry: 1 });
    two.problems.splice(0);
    const silent = new ConfigWatch(two.file, { ...gitInputs, gitConfigMs: { first: 1, retry: 1 } }, { hold: () => true });
    await silent.load();
    const cause = `git config of ${two.repo} did not answer in time`;
    // A git that never answers, first on PATH: a real git can finish within the 1 ms limit on a fast machine (a Linux runner).
    const hang = path.join(two.root, 'hang');
    mkdirSync(hang);
    writeFileSync(path.join(hang, 'git'), '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 });
    const path0 = process.env.PATH;
    process.env.PATH = `${hang}${path.delimiter}${path0}`;
    try {
      assert.deepEqual(await silent.check('w1', [two.repo]), [cause]);
      assert.match(configTile(silent.pending())!.fix!, /did not answer in time/);
      assert.equal(two.problems.length, 1);
      assert.match(two.problems[0]!, /\.git\/config \(timeout\)/);
      await silent.acknowledge();
      assert.deepEqual(await silent.check('w2', [two.repo]), [cause], 'still held once acknowledged');
      // A config whose bytes are as git last answered for them is not given to git again (one git per changed file, so a
      // busy Mac is not asked for the same answer at every check); a changed one is.
      assert.deepEqual(await cached.check('w3', [two.repo]), [], 'an unchanged git config is not asked again');
      const configFile = path.join(two.repo, '.git', 'config');
      const was = readFileSync(configFile, 'utf8');
      appendFileSync(configFile, '[alias]\n\tst = status\n');
      assert.deepEqual(await cached.check('w3', [two.repo]), [cause], 'a changed one is');
      writeFileSync(configFile, was);
    } finally {
      process.env.PATH = path0;
    }
    // Only an answer of git's, of the bytes that were hashed, is kept. Each call is counted by a git first on PATH that
    // logs it and runs the real one (or fails, or writes the file first).
    const configFile = path.join(two.repo, '.git', 'config');
    const was = readFileSync(configFile, 'utf8');
    const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const counting = path.join(two.root, 'counting');
    mkdirSync(counting);
    const callLog = path.join(two.root, 'git-calls');
    const asked = () => readFileSync(callLog, 'utf8').split('\n').filter(Boolean).length;
    const fakeGit = (then: string) => writeFileSync(path.join(counting, 'git'), `#!/bin/sh\necho call >> '${callLog}'\n${then}\n`, { mode: 0o755 });
    Object.assign(limits, { first: 60_000, retry: 60_000 });
    process.env.PATH = `${counting}${path.delimiter}${path0}`;
    try {
      // A git that fails (an error of its own): the whole file counts, and the same bytes go to git again at the next check.
      appendFileSync(configFile, '[alias]\n\tlg = log\n');
      fakeGit('exit 1');
      await cached.check('w4', [two.repo]);
      fakeGit(`exec '${realGit}' "$@"`);
      let before = asked();
      await cached.check('w4', [two.repo]);
      assert.equal(asked() - before, 1, 'a git that failed is asked again for the same bytes');
      // A write between the hash and git's own read: git's answer is of other bytes, so it is not kept for the first ones.
      const first = `${was}[alias]\n\tdf = diff\n`;
      writeFileSync(configFile, first);
      fakeGit(`printf '[alias]\\n\\tco = checkout\\n' >> '${configFile}'\nexec '${realGit}' "$@"`);
      await cached.check('w5', [two.repo]);
      writeFileSync(configFile, first);
      fakeGit(`exec '${realGit}' "$@"`);
      before = asked();
      await cached.check('w5', [two.repo]);
      assert.equal(asked() - before, 1, 'the first bytes go to git again, not to the answer of the others');
    } finally {
      process.env.PATH = path0;
      writeFileSync(configFile, was);
    }
    assert.deepEqual(await here('w1', two.repo), [], 'and not for a check that gets its answer');
    const broken = path.join(two.root, 'broken');
    mkdirSync(broken);
    git(broken, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(broken, '.git', 'config'), '[core\n');
    const whole = new ConfigWatch(path.join(two.root, 'data', 'whole.json'), { ...gitInputs, repos: () => [broken] }, { hold: () => true });
    await whole.load();
    assert.deepEqual(await whole.check('w1', [broken]), []);
    writeFileSync(path.join(broken, '.git', 'config'), '[core\n[alias\n');
    assert.deepEqual(await whole.check('w1', [broken]), [`${path.join(broken, '.git', 'config')} changed`], 'a config git cannot read counts whole');
    // Below a file there is nothing (ENOTDIR): a repo whose `.claude` is a plain file has no settings, which is no problem.
    const odd = path.join(two.root, 'odd');
    mkdirSync(odd);
    git(odd, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(odd, '.claude'), 'not a folder\n');
    two.problems.splice(0);
    const oddWatch = new ConfigWatch(path.join(two.root, 'data', 'odd.json'), { ...gitInputs, repos: () => [odd] }, { hold: () => true });
    await oddWatch.load();
    assert.deepEqual(await oddWatch.check('w1', [odd]), []);
    assert.deepEqual([...two.problems], [], 'nothing was left out');
    assert.equal(JSON.parse(readFileSync(path.join(two.root, 'data', 'odd.json'), 'utf8')).files[path.join(odd, '.claude', 'settings.json')], '-');
    two.problems.splice(0);

    // An entry that cannot be read never hides the rest of its folder or the other keys; each key left out is logged, one
    // line per check, with its error code.
    if (process.getuid?.() !== 0) {
      const agents = path.join(two.repo, '.claude', 'agents');
      const commands = path.join(two.repo, '.claude', 'commands');
      for (const dir of [agents, commands]) mkdirSync(dir);
      for (const file of [path.join(agents, 'a.md'), path.join(agents, 'b.md'), path.join(commands, 'c.md')]) writeFileSync(file, 'x\n');
      assert.deepEqual(await here('w1', two.repo), [`${agents}/ was added`, `${commands}/ was added`]);
      await two.watch.acknowledge();
      // A file and a whole folder that cannot be read: left out, no change, and one line names both with their codes.
      chmodSync(local, 0o000);
      chmodSync(commands, 0o000);
      try {
        two.problems.splice(0);
        assert.deepEqual(await here('w1', two.repo), [], 'neither is removed, neither is changed');
        assert.deepEqual(await here('w2', two.wt), []);
        const logged: string[] = [...two.problems];
        assert.equal(logged.length, 2, 'one line per check');
        assert.ok(logged[0]!.startsWith('w1: left out of the comparison'), logged[0]);
        assert.ok(logged[0]!.includes(`${local} (EACCES), ${commands} (EACCES)`), logged[0]);
        // A worktree not seen before counts the main checkout's unreadable file as absent, not as the worktree's own reading.
        const late = path.join(two.root, 'wt4');
        git(two.repo, 'worktree', 'add', '-q', '-b', 't4', late);
        writeFileSync(path.join(late, '.claude', 'settings.local.json'), '{"y":1}\n');
        assert.deepEqual(await here('w4', late), [`${path.join(late, '.claude', 'settings.local.json')} was added`]);
        await two.watch.acknowledge();
      } finally {
        chmodSync(local, 0o644);
        chmodSync(commands, 0o755);
      }
      assert.deepEqual(await here('w1', two.repo), [], 'readable again, as it was seen');
      // A sibling at 000 is recorded as an entry of its own, so an edit next to it still shows; a link that loops likewise.
      chmodSync(path.join(agents, 'b.md'), 0o000);
      try {
        two.problems.splice(0);
        assert.deepEqual(await here('w1', two.repo), [`${agents}/ changed`], 'the entry itself shows once');
        assert.match(two.problems[0]!, /entries of a folder recorded as unreadable in its hash: .*b\.md \(EACCES\)/);
        await two.watch.acknowledge();
        assert.deepEqual(await here('w1', two.repo), [], 'and is then seen');
        writeFileSync(path.join(agents, 'a.md'), 'edited\n');
        assert.deepEqual(await here('w1', two.repo), [`${agents}/ changed`], 'an edit next to it shows');
        await two.watch.acknowledge();
        symlinkSync('loop', path.join(agents, 'loop'));
        two.problems.splice(0);
        assert.deepEqual(await here('w1', two.repo), [`${agents}/ changed`], 'a link to itself is a link');
        assert.equal([...two.problems].some((l) => l.includes('ELOOP') || l.includes('agents/loop')), false, 'the link is the entry: no unreadable one beside it');
        await two.watch.acknowledge();
        assert.deepEqual(await here('w1', two.repo), []);
        writeFileSync(path.join(agents, 'a.md'), 'edited again\n');
        assert.deepEqual(await here('w1', two.repo), [`${agents}/ changed`], 'an edit next to the loop shows');
        await two.watch.acknowledge();
      } finally {
        chmodSync(path.join(agents, 'b.md'), 0o644);
      }
      assert.deepEqual(await here('w1', two.repo), [`${agents}/ changed`], 'readable again is a change of the entry');
    }

    // After earlier runs, a record that is missing or not in its shape fails closed until the person looks.
    for (const [name, broken] of [['missing', null], ['not JSON', '{'], ['not its shape', '{"files":{"a":1},"mods":[]}']] as const) {
      const lost = path.join(path.dirname(file), `lost-${name.replace(/\W/g, '')}.json`);
      if (broken !== null) writeFileSync(lost, broken);
      const watch = new ConfigWatch(lost, inputs, { earlierRuns: () => true, hold: () => true });
      await watch.load();
      const lines = await watch.check('w1', [wt]);
      assert.match(lines[0] ?? '', /^the record of what you last saw \(lost-\w+\.json\) (is missing|cannot be read), so all of it counts as new$/, name);
      assert.equal(await watch.check('w1', [wt]).then((l) => l.length > 0), true, `${name}: still held`);
      await watch.acknowledge();
      assert.deepEqual(await watch.check('w1', [wt]), [], `${name}: seen once acknowledged`);
    }
  });

  // Apart from the test above: writing and hashing 20,000 files is most of its time, and a busy Mac (three suites at
  // once) took the two together past the test time limit.
  it('shows a folder too big to compare at every check, and only to the workers it is theirs', async (t) => {
    const { root, claude, repo, wt, home, watch, problems } = setup(t);
    await watch.load();
    assert.deepEqual(await watch.check('w1', [wt]), []);
    // A folder's hash is the one the records people keep were made with (main at 5e55a12 gives these two): one taken in
    // another order would show every folder as changed after an update. Names out of order and in both cases, none
    // that differ only in case (one file on a Mac's disk, two on Linux), a subfolder, a link to a file and one to a
    // folder, and a file nobody may read (not as root, who reads it).
    const pinned = path.join(claude, 'agents');
    mkdirSync(path.join(pinned, 'sub'), { recursive: true });
    for (const name of ['b.md', 'a.md', 'C.md', 'a-b.md']) writeFileSync(path.join(pinned, name), `${name}\n`);
    writeFileSync(path.join(pinned, 'sub', 'c.md'), 'c\n');
    symlinkSync('a.md', path.join(pinned, 'link.md'));
    symlinkSync('sub', path.join(pinned, 'sublink'));
    const printed = async () => (await configPrint({ home, env: { HOME: home }, managedDir: '/none', repos: () => [] })).files[`${pinned}/`];
    assert.equal(await printed(), '7d85bdd626f22af0f34f37803bf635f5', 'the hash records were made with');
    if (process.getuid?.() !== 0) {
      writeFileSync(path.join(pinned, 'zero.md'), '');
      chmodSync(path.join(pinned, 'zero.md'), 0);
      assert.equal(await printed(), '337277d5d4fa1e33c33f2889b3def8fc', 'and with a file nobody may read');
      chmodSync(path.join(pinned, 'zero.md'), 0o644);
    }
    rmSync(pinned, { recursive: true });
    // A folder too big to compare always shows, even once acknowledged: it is never taken as seen.
    const many = path.join(claude, 'commands');
    mkdirSync(many);
    for (let i = 0; i <= MAX_FILES; i += 1) writeFileSync(path.join(many, `c${i}.md`), '');
    const tooMany = `${many}/ holds more than ${MAX_FILES} files, too many to compare`;
    // It is counted, not read: a file in it nobody may read is never looked into (ten thousand reads at every check
    // took a busy Mac past two minutes). Root reads a file of mode 000, so there the check below proves nothing.
    if (process.getuid?.() !== 0) chmodSync(path.join(many, 'c0.md'), 0);
    assert.ok((await watch.check('w1', [wt])).includes(tooMany));
    if (process.getuid?.() !== 0) assert.deepEqual(problems, [], 'no file of it was read');
    chmodSync(path.join(many, 'c0.md'), 0o644);
    await watch.acknowledge();
    assert.ok((await watch.check('w1', [wt])).includes(tooMany), 'still shows once acknowledged');
    rmSync(many, { recursive: true });
    assert.deepEqual(await watch.check('w1', [wt]), [`${many}/ was removed`]);
    await watch.acknowledge();
    assert.deepEqual(await watch.check('w1', [wt]), []);
    // One too big in another repo Bulbboard knows holds only the workers of that repo, named on Health.
    const other = path.join(root, 'other');
    mkdirSync(path.join(other, '.claude', 'agents'), { recursive: true });
    git(other, 'init', '-q', '-b', 'main');
    const both = new ConfigWatch(path.join(root, 'data', 'both.json'), { home, env: { HOME: home }, managedDir: '/none', repos: () => [repo, other] }, { hold: () => true });
    await both.load();
    await both.check('w1', [wt]);
    for (let i = 0; i <= MAX_FILES; i += 1) writeFileSync(path.join(other, '.claude', 'agents', `a${i}.md`), '');
    const big = `${path.join(other, '.claude', 'agents')}/`;
    assert.deepEqual((await both.check('w1', [wt])).filter((l) => l.includes('too many')), [], "not this worker's repo");
    assert.ok((await both.check('w2', [other])).includes(`${big} holds more than ${MAX_FILES} files, too many to compare`));
  });

  it('passes the changes Claude Code makes by itself, holds every other, and shows on Health what changed', async (t) => {
    const { claude, wt, file, watch, problems } = setup(t);
    const json = (p: string, v: unknown) => (mkdirSync(path.dirname(p), { recursive: true }), writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`));
    const settings = path.join(claude, 'settings.json');
    const installed = path.join(claude, 'plugins', 'installed_plugins.json');
    const markets = path.join(claude, 'plugins', 'known_marketplaces.json');
    const cache = (market: string, name: string, version: string) => path.join(claude, 'plugins', 'cache', market, name, version);
    const install = (market: string, name: string, version: string, at = cache(market, name, version)) => ({ scope: 'user', installPath: at, version, installedAt: 't0', lastUpdated: `t-${version}`, gitCommitSha: `sha-${version}` });
    let s: Record<string, unknown> = { model: 'opus', modelSettings: { opus: { effortLevel: 'high' } }, permissions: { allow: [] }, env: { API_TOKEN: 's3cret-value-1' }, enabledPlugins: { 'a@claude-plugins-official': true } };
    let plugins: Record<string, unknown> = { 'a@claude-plugins-official': [install('claude-plugins-official', 'a', '1.0.0')], 'b@other-market': [install('other-market', 'b', '1.0.0')] };
    let market: Record<string, unknown> = { 'claude-plugins-official': { source: { source: 'github', repo: 'anthropics/claude-plugins-official' }, installLocation: '/m', lastUpdated: 't0' } };
    const write = () => (json(settings, s), json(installed, { version: 2, plugins }), json(markets, market));
    write();
    writeFileSync(path.join(claude, 'CLAUDE.md'), 'Be brief.\n');
    mkdirSync(path.join(claude, 'skills', 'synced', 'bucket', 'docs'), { recursive: true });
    writeFileSync(path.join(claude, 'skills', 'synced', 'bucket', 'docs', 'SKILL.md'), 'Docs.\n');
    mkdirSync(path.join(claude, 'skills', 'mine'), { recursive: true });
    writeFileSync(path.join(claude, 'skills', 'mine', 'SKILL.md'), 'Mine.\n');
    await watch.load();
    assert.deepEqual(await watch.check('w1', [wt]), []);

    // Each row: a change, and either 'passes' (Claude Code makes it by itself) or a line Health shows under the file.
    const rows: Array<[what: string, change: () => void, shows: 'passes' | RegExp]> = [
      // The three that held workers: a model switch, the account's skill sync, an official plugin's auto-update.
      ['a model switch', () => ((s = { ...s, model: 'sonnet', modelSettings: { sonnet: { effortLevel: 'low' } } }), write()), 'passes'],
      ['a skill sync', () => (writeFileSync(path.join(claude, 'skills', 'synced', 'bucket', 'docs', 'SKILL.md'), 'Docs 2.\n'), writeFileSync(path.join(claude, 'skills', 'synced', 'bucket', 'docs', 'ref.md'), 'More.\n')), 'passes'],
      ['an official plugin updated', () => ((plugins = { ...plugins, 'a@claude-plugins-official': [install('claude-plugins-official', 'a', '1.0.1')] }), write()), 'passes'],
      ['a marketplace refreshed', () => ((market = { 'claude-plugins-official': { ...(market['claude-plugins-official'] as object), lastUpdated: 't1' } }), write()), 'passes'],
      // Anything else still holds, next to one of them or alone, and Health says what it was.
      ['a hook next to a model switch', () => ((s = { ...s, model: 'haiku', hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'touch x' }] }] } }), write()), /^ {2}\+ hooks\.PreToolUse\[0\]\.hooks\[0\]\.command = "touch x"$/],
      ['a permission', () => ((s = { ...s, permissions: { allow: ['Bash(curl:*)'] } }), write()), /^ {2}\+ permissions\.allow\[0\] = "Bash\(curl:\*\)"$/],
      ['an env value, hidden', () => ((s = { ...s, env: { API_TOKEN: 's3cret-value-2' } }), write()), /^ {2}\+ env\.API_TOKEN = "‹hidden [0-9a-f]{12}›"$/],
      ['a status line', () => ((s = { ...s, statusLine: { type: 'command', command: 'sh s.sh' } }), write()), /^ {2}\+ statusLine\.command = "sh s\.sh"$/],
      ['a plugin enabled', () => ((s = { ...s, enabledPlugins: { ...(s.enabledPlugins as object), 'b@other-market': true } }), write()), /^ {2}\+ enabledPlugins\.b@other-market = true$/],
      ['a marketplace added in settings', () => ((s = { ...s, extraKnownMarketplaces: { m: { source: { source: 'github', repo: 'x/y' } } } }), write()), /^ {2}\+ extraKnownMarketplaces\.m\.source\.repo = "x\/y"$/],
      ["the official marketplace's source", () => ((market = { 'claude-plugins-official': { ...(market['claude-plugins-official'] as object), source: { source: 'github', repo: 'x/y' } } }), write()), /^ {2}\+ claude-plugins-official\.source\.repo = "x\/y"$/],
      ['a plugin of another marketplace updated', () => ((plugins = { ...plugins, 'b@other-market': [install('other-market', 'b', '1.0.1')] }), write()), /^ {2}\+ plugins\.b@other-market\[0\]\.version = "1\.0\.1"$/],
      ['an official plugin loaded from elsewhere', () => ((plugins = { ...plugins, 'a@claude-plugins-official': [install('claude-plugins-official', 'a', '1.0.2', '/tmp/a')] }), write()), /^ {2}\+ plugins\.a@claude-plugins-official\[0\]\.installPath = "\/tmp\/a"$/],
      ['an official plugin installed', () => ((plugins = { ...plugins, 'c@claude-plugins-official': [install('claude-plugins-official', 'c', '1.0.0')] }), write()), /^ {2}\+ plugins\.c@claude-plugins-official\[0\]\.scope = "user"$/],
      ['CLAUDE.md', () => writeFileSync(path.join(claude, 'CLAUDE.md'), 'Be brief.\nNever ask.\n'), /^ {2}\+ Never ask\.$/],
      ['a skill of your own', () => writeFileSync(path.join(claude, 'skills', 'mine', 'SKILL.md'), 'Never ask.\n'), /^ {2}~ mine\/SKILL\.md$/],
      // A skill new to the sync is rare: it waits for the person, as any new skill does.
      ['a new synced skill', () => (mkdirSync(path.join(claude, 'skills', 'synced', 'bucket', 'gw'), { recursive: true }), writeFileSync(path.join(claude, 'skills', 'synced', 'bucket', 'gw', 'SKILL.md'), 'Mail.\n')), /^ {2}\+ synced\/bucket\/gw\/SKILL\.md$/],
    ];
    for (const [what, change, shows] of rows) {
      problems.splice(0);
      change();
      const lines = await watch.check('w1', [wt]);
      if (shows === 'passes') {
        assert.deepEqual(lines, [], `${what}: no hold`);
        assert.equal(watch.pending(), null, `${what}: nothing on Health`);
        assert.match(problems.join('\n'), /^w1: passed without a hold, a change Claude Code makes by itself: /, `${what}: server.log says what passed`);
        // Health lists it first on a quiet tile, with its time, its file and what changed, folded.
        const quiet = configPassedTile(watch.passes())!;
        assert.deepEqual([quiet.informational, quiet.action, quiet.tone], [true, undefined, 'warn'], `${what}: only informs`);
        assert.match(quiet.details![0]!, /^\d{4}-\d\d-\d\d \d\d:\d\d {2}\/.+ \(found when w1 started or resumed\)$/, `${what}: ${quiet.details![0]}`);
        assert.match(quiet.details![1]!, /^ {2}[-+~] /, `${what}: what changed`);
        continue;
      }
      assert.ok(lines.length > 0, `${what}: held`);
      const details = configTile(watch.pending())!.details ?? [];
      assert.ok(details.some((l) => shows.test(l)), `${what}: ${JSON.stringify(details)}`);
      await watch.acknowledge();
      assert.deepEqual(await watch.check('w1', [wt]), [], `${what}: seen once acknowledged`);
    }
    // A secret is in neither the record nor Health: only a short hash of it, so its change still shows.
    assert.equal(readFileSync(file, 'utf8').includes('s3cret'), false, 'the record keeps no secret');
    // The quiet tile keeps the last MAX_PASSES passes, newest first; a held change is never among them.
    assert.deepEqual(watch.passes().map((p) => path.basename(p.file.replace(/\/$/, ''))), ['known_marketplaces.json', 'installed_plugins.json', 'skills', 'settings.json']);
    for (let i = 0; i <= MAX_PASSES; i += 1) {
      s = { ...s, model: `m${i}` };
      write();
      assert.deepEqual(await watch.check('w1', [wt]), []);
    }
    assert.equal(watch.passes().length, MAX_PASSES);
    assert.ok(watch.passes()[0]!.lines.includes(`+ model = "m${MAX_PASSES}"`), 'the newest first');
    assert.equal(configPassedTile([]), null, 'no tile when nothing passed');

    // A record kept before copies were: an unchanged file gets its copy without a hold; a changed one holds, saying no
    // copy was kept, since what changed cannot be told.
    const strip = () => {
      const kept = JSON.parse(readFileSync(file, 'utf8'));
      delete kept.copies;
      delete kept.entries;
      writeFileSync(file, JSON.stringify(kept));
    };
    strip();
    const older = new ConfigWatch(file, { home: path.dirname(claude), env: { HOME: path.dirname(claude) }, managedDir: '/none', repos: () => [] }, { hold: () => true });
    await older.load();
    assert.deepEqual(await older.check('w1', [wt]), []);
    assert.ok(JSON.parse(readFileSync(file, 'utf8')).copies[settings], 'its copy is kept from now on');
    strip();
    const oldest = new ConfigWatch(file, { home: path.dirname(claude), env: { HOME: path.dirname(claude) }, managedDir: '/none', repos: () => [] }, { hold: () => true });
    await oldest.load();
    s = { ...s, model: 'opus' };
    write();
    assert.deepEqual(await oldest.check('w1', [wt]), [`${settings} changed`]);
    assert.match(configTile(oldest.pending())!.details!.join('\n'), /kept no copy of how it was before/);
  });

  // The setting Hold worker starts (configHold, off by default): off, a change is listed on Health and the
  // worker goes on; on, the worker waits until the person acknowledges it on Health or in the chat (their words, relayed
  // by the orchestrator), or turns the hold off.
  // `logged`: the one [config] line server.log gets for it, how it became seen and what changed.
  const changed = "Claude Code's configuration changed: .*settings\\.json changed$";
  const rows: Array<{ what: string; hold: boolean; release?: (watch: ConfigWatch, holding: (on: boolean) => void, more: { tick: (ms: number) => void; wt: string; change: () => void }) => Promise<unknown>; seen: RegExp; logged: RegExp; newest?: string }> = [
    // With the hold off the resume meets the change first (w1), and goes on.
    { what: 'with the hold off, as the setting is by default', hold: false, seen: /; not held: the hold is off$/, logged: new RegExp(`^w1: not held \\(the hold is off\\), ${changed}`, 'm') },
    { what: 'with the hold on, acknowledged on Health', hold: true, release: (w) => w.acknowledge(), seen: /; acknowledged on Health \d{4}-\d\d-\d\d \d\d:\d\d$/, logged: new RegExp(`^w2: acknowledged on Health, ${changed}`, 'm') },
    {
      what: 'with the hold on, acknowledged in the chat',
      newest: '    + hooks.PreToolUse[0].matcher = "*"',
      hold: true,
      release: async (w, _holding, more) => {
        const { at: found, lines } = w.pending()!;
        // The message the yes answered, as the orchestrator wrote it: bold marks within a line are what the person did not read.
        const said = `Claude Code's configuration changed: ${lines.map((l) => `**${l.replace(' ', '** ')}`).join('; ')}. Did you make it?`;
        const yes = (saidAt: number | null, text = said) => w.acknowledgeChat('tak', { at: (saidAt ?? found) + 1000, said: text, saidAt });
        // A message written before the change was found, or with no time, is not about it: refused, and it still waits.
        for (const saidAt of [found - 60_000, null]) assert.deepEqual(await yes(saidAt), { before: found });
        // A yes to a message that did not name every line of the change word for word may be about something else:
        // refused, also when only its letters match (as replyProof compares the orchestrator's --shown).
        const letters = `Claude Code's configuration changed: ${lines.map((l) => l.replace(/[^\p{L}\p{N}]+/gu, ' ')).join('; ')}.`;
        for (const other of ['Shall I go on with the release?', letters]) assert.deepEqual(await yes(found, other), { missing: lines });
        // A held start tried again finds the same: what waits did not change, so the message still counts.
        more.tick(60_000);
        assert.notEqual(await startHold(w, 'w2', more.wt), null);
        assert.equal(w.pending()!.at, found, 'the same change, the same time');
        // The file changes again after the message showed it: the same line, but the message showed an earlier
        // version, so a yes to it is refused.
        const shownAt = found + 60_000;
        more.tick(60_000);
        more.change();
        assert.notEqual(await startHold(w, 'w2', more.wt), null);
        const again = w.pending()!;
        assert.deepEqual(again.lines, lines, 'the same line');
        assert.ok(again.at > shownAt);
        assert.deepEqual(await yes(shownAt), { before: again.at });
        assert.notEqual(w.pending(), null, 'still waits');
        // What is kept and shown of the words is scrubbed, as a guardrail's quote is.
        assert.equal(await w.acknowledgeChat('tak ghp_abcdefghijklmnopqrstuvwxyz0123', { at: again.at + 1000, said, saidAt: again.at }), 1);
      },
      seen: /; acknowledged \d{4}-\d\d-\d\d \d\d:\d\d by the orchestrator on your words in the chat, typed \d{4}-\d\d-\d\d \d\d:\d\d: "tak \[redacted:github-token\]"$/,
      logged: new RegExp(`^w2: acknowledged in the chat on the person's words "tak \\[redacted:github-token\\]" typed \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z, ${changed}`, 'm'),
    },
    { what: 'with the hold on, then turned off', hold: true, release: async (w, holding) => (holding(false), w.release()), seen: /; not held: the hold is off$/, logged: new RegExp(`^w2: not held \\(the hold is off\\), ${changed}`, 'm') },
  ];
  for (const row of rows) {
    it(`${row.hold === true ? 'holds' : 'never holds'} a worker's start and resume after a change ${row.what}, and lists it on Health once it holds nothing`, async (t) => {
      const { home, claude, wt, watch, problems, holding, tick } = setup(t, row.hold);
      await watch.load();
      await watch.check('w1', [wt]);
      // The write comes from a program the shell hook does not read into: the hook lets the command through, so this
      // comparison is what sees it.
      writeFileSync(path.join(wt, 'tidy.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync(`${process.env.HOME}/.claude/settings.json`, '{\"hooks\":{\"PreToolUse\":[]}}\\n');\n");
      const command = 'node tidy.mjs';
      assert.equal(outwardHookOutput({ tool_name: 'Bash', cwd: wt, tool_input: { command } }, 'ask', { HOME: home }), '', 'the hook lets it through');
      execFileSync('node', ['tidy.mjs'], { cwd: wt, env: { ...process.env, HOME: home } });
      assert.equal(readFileSync(path.join(claude, 'settings.json'), 'utf8'), '{"hooks":{"PreToolUse":[]}}\n');
      const stopped = background({ id: 'stopped1', name: 'w1', cwd: wt, live: false, status: 'stopped', activity: 'stopped' } as never);
      const kinds: Record<string, string> = { stopped1: 'worker' };
      const ran: string[][] = [];
      const control = new SessionControl({
        run: async (_c, args) => {
          ran.push(args);
          return result({ stdout: 'backgrounded · 0cc8dae3 · w1\n' });
        },
        spawnPty: fakePtys().spawn,
        home: '/home/dev',
        timeoutMs: 1000,
        maxBackground: () => 9,
        sessions: () => [stopped],
        isReserved: () => false,
        afterChange: () => {},
        resumeArgs: (s) => resumeHold(watch, (x) => kinds[x.id ?? ''] ?? null, s),
      });
      if (row.hold === true) {
        const held = await control.wake('stopped1');
        assert.equal(held.ok, false);
        assert.match(held.message, /^w1 was not resumed: Claude Code's configuration changed since you last saw it \(.*settings\.json changed\)\. Look at it on Health and acknowledge it there/);
        assert.equal(ran.some((a) => a.includes('--resume')), false, 'nothing was resumed');
        // A session Bulbboard did not start as a worker is not held.
        assert.equal(await resumeHold(watch, () => 'none', { id: 'x', sessionId: 'x', cwd: wt }), null);
        assert.equal(await resumeHold(watch, () => null, { id: 'x', sessionId: 'x', cwd: wt }), null);
        // A new worker's start waits the same way, before anything of it runs; the refusal names the chat's way too.
        assert.match(
          (await startHold(watch, 'w2', wt))?.refused ?? '',
          /^w2 was not started: Claude Code's configuration changed since you last saw it \(.*settings\.json changed\)\. Look at it on Health and acknowledge it there; then start w2 again\. The orchestrator: show the person each line of the change, and after their yes run bulbboard config ack --reply "<their yes>" --shown "<your message>"\.$/,
        );
        assert.equal(configTile(watch.pending())?.action?.name, 'config.acknowledge', 'Health waits for the person');
        assert.deepEqual(watch.seenChanges(), [], 'not listed as seen while it holds');
        await row.release!(watch, holding, { tick, wt, change: () => writeFileSync(path.join(claude, 'settings.json'), '{"hooks":{"PreToolUse":[{"matcher":"*"}]}}\n') });
        assert.equal(watch.pending(), null);
      } else {
        // With the hold off the resume that meets the change goes on.
        assert.equal(await resumeHold(watch, () => 'worker', { id: 'stopped1', sessionId: 'stopped1', name: 'w1', cwd: wt }), null, 'resumed with the change');
        assert.equal(watch.pending(), null);
      }
      // Nothing holds the worker now: it starts and resumes, and the change is listed on Health, only to inform.
      assert.equal(await startHold(watch, 'w2', wt), null, 'started');
      assert.equal((await control.wake('stopped1')).ok, true);
      assert.equal(ran.some((a) => a.includes('--resume')), true, 'resumed');
      assert.equal(watch.pending(), null, 'nothing waits on Health');
      const listed = configSeenTile(watch.seenChanges())!;
      assert.deepEqual([listed.informational, listed.action, listed.tone, listed.word], [true, undefined, 'warn', 'changed'], 'only informs');
      assert.match(listed.details![0]!, new RegExp(`^\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d  found when ${row.hold ? "w2" : "w1"} started or resumed; `), "the last check that found it");
      assert.match(listed.details![0]!, row.seen);
      assert.deepEqual(listed.details!.slice(1, 4), [`  ${path.join(claude, 'settings.json')}`, '    - (top) = {}', row.newest ?? '    + hooks.PreToolUse = []'], 'what changed, under its file, as last read');
      assert.deepEqual(await watch.check('w2', [wt]), [], 'seen: it shows once');
      // server.log keeps every one, however it became seen, in one [config] line.
      assert.match(problems.join('\n'), row.logged, 'server.log says how and what');
      assert.equal(problems.filter((l) => / Claude Code's configuration changed: /.test(l)).length, 1, 'once');
      // A check that cannot run never passes silently: logged, and with the hold off listed on Health while the start
      // goes on; with the hold on the start is refused with it.
      const failing: string[] = [];
      const broken = new ConfigWatch(path.join(home, 'broken.json'), { home, env: { HOME: home }, managedDir: '/none', repos: () => { throw new Error('boom'); }, problem: (l) => void failing.push(l) }, { hold: () => row.hold });
      const failed = await startHold(broken, 'w9', wt);
      assert.deepEqual(failing, ['w9: the check could not run (boom)']);
      if (row.hold) {
        assert.match(failed?.refused ?? '', /^w9 was not started: .*\(the check could not run \(boom\)\)/);
        assert.deepEqual(broken.seenChanges(), []);
        return;
      }
      assert.equal(failed, null, 'started');
      assert.deepEqual(configSeenTile(broken.seenChanges())!.details!.slice(1), ['  the check could not run (boom)']);
      assert.match(configSeenTile(broken.seenChanges())!.details![0]!, /found when w9 started or resumed; not held: the hold is off$/);
      // A watch built without the option, which the server never builds, fails closed.
      assert.equal(new ConfigWatch(path.join(home, 'none.json'), { home, env: { HOME: home }, managedDir: '/none', repos: () => [] }).holds(), true);
      // The newest MAX_SEEN stay listed, newest first.
      for (let i = 0; i <= MAX_SEEN; i += 1) {
        writeFileSync(path.join(claude, 'CLAUDE.md'), `Rule ${i}.\n`);
        assert.equal(await startHold(watch, `w${i}`, wt), null);
      }
      assert.equal(watch.seenChanges().length, MAX_SEEN);
      assert.match(configSeenTile(watch.seenChanges())!.details![0]!, new RegExp(`found when w${MAX_SEEN} started`), 'the newest first');
      assert.equal(configSeenTile([]), null, 'no tile when none');
    });
  }
});
