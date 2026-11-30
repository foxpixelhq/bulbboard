// Processes of ended sessions (src/leftovers.ts): tracing a process to its session, choosing the trees
// to end and the guards that spare the rest, ending a stopped session's tree, and the log Health shows.
// The process tables are real `ps` rows from a Mac (paths and ids made up); fakes only: no real process
// is read or signalled here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type LeftoverEntry,
  LeftoverReaper,
  type LiveSessions,
  type ListedSession,
  type ReaperDeps,
  type Signal,
  envWanted,
  heavyRunOf,
  leftAfterStop,
  parseEnvTable,
  planSweep,
  readEnvs,
  recordTree,
  traceOf,
} from '../src/leftovers.ts';
import { type Proc, parseProcessTable } from '../src/outlived.ts';
import type { Runner } from '../src/run.ts';
import { result, scratch } from './helpers.ts';

const UID = 501;
const HOME = '/Users/dev';
const CLAUDE = `${HOME}/.claude`;
const SELF = 900;

const WRAP = (snapshot: string, command: string) =>
  `/bin/zsh -c source ${CLAUDE}/shell-snapshots/${snapshot} 2>/dev/null || true && \\builtin setopt NO_EXTENDED_GLOB NO_BARE_GLOB_QUAL NO_BRACE_CCL 2>/dev/null || true && eval '${command}' < /dev/null && pwd -P >| /tmp/claude-1a2b-cwd`;
const SNAP_LIVE = 'snapshot-zsh-1795000906413-uf54o0.sh';
const SNAP_DEAD = 'snapshot-zsh-1794990914135-0oxfxh.sh';

function row(pid: number, ppid: number, command: string, uid = UID, at = 'Wed Nov 18 12:22:05 2026'): string {
  return `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${String(uid).padStart(5)} ${at}     ${command}`;
}

/** A Mac with the orchestrator alive and the leftovers of four ended sessions, as `ps` printed them. */
const TABLE = [
  row(1, 0, '/sbin/launchd', 0),
  row(SELF, 1, `/opt/homebrew/opt/node/bin/node ${HOME}/code/bulbboard/bin/bulbboard.mjs serve`),
  row(70812, 1, '/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe daemon run --origin transient --spawned-by {"label":"claude"}'),
  row(70856, 70812, 'claude bg-pty-host --bg-pty-host /tmp/cc-daemon-501/33815975/spare/1d834df8.pty.sock 200 50 -- /opt/homebrew/bin/claude.exe'),
  // The live orchestrator and its usage watcher.
  row(70859, 70856, 'claude bg-spare --bg-spare /tmp/cc-daemon-501/33815975/spare/1d834df8.claim.sock'),
  row(54226, 70859, WRAP(SNAP_LIVE, `${HOME}/.config/bulbboard/orchestrator/tools/usage-watch.sh 95`)),
  row(54227, 54226, `/bin/zsh ${HOME}/.config/bulbboard/orchestrator/tools/usage-watch.sh 95`),
  // An ended orchestrator's usage watcher: its shell lost its claude process.
  row(41001, 1, WRAP(SNAP_DEAD, `${HOME}/.config/bulbboard/orchestrator/tools/usage-watch.sh 95`), UID, 'Wed Nov 18 09:35:14 2026'),
  row(41002, 41001, `/bin/zsh ${HOME}/.config/bulbboard/orchestrator/tools/usage-watch.sh 95`, UID, 'Wed Nov 18 09:35:14 2026'),
  row(41003, 41002, 'sleep 60'),
  // A wait loop of an ended worker, with its `bulbboard wait` child.
  row(42001, 1, `sh ${CLAUDE}/jobs/dead0002/tmp/wait-past-prompt.sh storefront-guardrails`),
  row(42002, 42001, `/opt/homebrew/opt/node/bin/node ${HOME}/code/bulbboard/bin/bulbboard.mjs wait storefront-guardrails --past-prompt`),
  // A sabotage test server an ended worker left running.
  row(43001, 1, `node ${CLAUDE}/jobs/dead0003/tmp/sab/src/main.ts`),
  // A heavy test run under the shared lock, with node and Chrome under it.
  row(44001, 1, `lockf -k ${HOME}/.cache/bulbboard-heavy.lock sh ${CLAUDE}/jobs/dead0004/tmp/diff33.sh`),
  row(44002, 44001, `sh ${CLAUDE}/jobs/dead0004/tmp/diff33.sh`),
  row(44003, 44002, '/opt/homebrew/Cellar/node/26.13.0_2/bin/node --test --test-timeout=120000 test/page.test.ts'),
  row(44004, 44003, `${HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1200/chrome-headless-shell-mac-arm64/chrome-headless-shell --headless --remote-debugging-pipe`),
  row(44005, 44004, `${HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1200/chrome-headless-shell-mac-arm64/chrome-headless-shell --type=renderer`),
  // A test-runner child that names its ended session only in its environment.
  row(45001, 1, '/opt/homebrew/Cellar/node/26.13.0_2/bin/node --test-isolation=process --test-timeout=60000 test/x.test.ts'),
  // Started from somewhere else: traced to nothing.
  row(46001, 1, `node ${HOME}/Developer/site/scripts/serve-dist.ts dist 4412`),
  row(46002, 1, '/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder'),
].join('\n');

/** What `ps -E` shows after the command of the processes whose environment macOS lets it read. */
const ENV = new Map<number, string>([
  [45001, ` PATH=/usr/bin CLAUDE_JOB_DIR=${CLAUDE}/jobs/dead0005 CLAUDE_CODE_SESSION_ID=dead00b1-aaaa-4bbb-8ccc-dddddddddddd HOME=${HOME}`],
  [43001, ` PATH=/usr/bin CLAUDE_JOB_DIR=${CLAUDE}/jobs/dead0003 HOME=${HOME}`],
  [42002, ` CLAUDE_JOB_DIR=${CLAUDE}/jobs/dead0002`],
]);

const LIVE: LiveSessions = { jobIds: new Set(['dead00a1']), sessionIds: new Set(['dead00a1-aaaa-4bbb-8ccc-dddddddddddd']) };
/** The session ids this Claude Code folder has (on the list, a session file or a transcript): the ones the fixtures trace to. */
const KNOWN = new Set(['dead00a1-aaaa-4bbb-8ccc-dddddddddddd', 'dead00b1-aaaa-4bbb-8ccc-dddddddddddd', 'dead0006-aaaa-4bbb-8ccc-dddddddddddd']);

const table = (text = TABLE) => parseProcessTable(text);

function plan(over: Partial<Parameters<typeof planSweep>[0]> = {}) {
  return planSweep({ procs: table(), env: ENV, live: LIVE, known: KNOWN, owners: new Map(), guard: { uid: UID, selfPid: SELF }, claudeDir: CLAUDE, ...over });
}

const rootsOf = (p: ReturnType<typeof plan>) => p.targets.map((t) => t.root).sort((a, b) => a - b);
const pidsOf = (p: ReturnType<typeof plan>, root: number) => p.targets.find((t) => t.root === root)?.procs.map((x) => x.pid);

describe('traceOf', () => {
  it('reads the job folder from the command line, only under the claude folder', () => {
    assert.deepEqual(traceOf(`node ${CLAUDE}/jobs/dead0003/tmp/sab/src/main.ts`, null, CLAUDE).jobIds, ['dead0003']);
    assert.deepEqual(traceOf(`lockf -k ${HOME}/.cache/x.lock sh ${CLAUDE}/jobs/dead0004/tmp/diff33.sh`, null, CLAUDE).jobIds, ['dead0004']);
    assert.deepEqual(traceOf(`node /tmp/other/.claude/jobs/dead0003/x.ts`, null, CLAUDE).jobIds, []);
    assert.deepEqual(traceOf(`node ${CLAUDE}/jobs/../x.ts`, null, CLAUDE).jobIds, []);
  });

  it('reads CLAUDE_JOB_DIR and CLAUDE_CODE_SESSION_ID from the environment', () => {
    const t = traceOf('node x.js', ENV.get(45001)!, CLAUDE);
    assert.deepEqual(t.jobIds, ['dead0005']);
    assert.deepEqual(t.sessionIds, ['dead00b1-aaaa-4bbb-8ccc-dddddddddddd']);
    assert.deepEqual(traceOf('node x.js', ` CLAUDE_JOB_DIR=/elsewhere/.claude/jobs/dead0005`, CLAUDE).jobIds, []);
  });

  it('reads the shell snapshot of a Bash tool shell, not of a command that only mentions one', () => {
    assert.equal(traceOf(WRAP(SNAP_DEAD, 'sleep 1'), null, CLAUDE).snapshot, SNAP_DEAD);
    assert.equal(traceOf(`cat ${CLAUDE}/shell-snapshots/${SNAP_DEAD}`, null, CLAUDE).snapshot, null);
    assert.equal(traceOf(`/bin/zsh -c source /tmp/shell-snapshots/${SNAP_DEAD} && x`, null, CLAUDE).snapshot, null);
  });
});

describe('a bulbboard heavy-run, known by both its marks', () => {
  const DEAD = 'dead0006-aaaa-4bbb-8ccc-dddddddddddd';
  const LIVE_ID = 'dead00a1-aaaa-4bbb-8ccc-dddddddddddd';
  const NODE = '/opt/homebrew/opt/node/bin/node';
  const HEAVY = (id: string) => `${NODE} ${HOME}/code/bulbboard/bin/bulbboard.mjs heavy-run --session=${id} -- npm test`;
  const MARK = (id: string) => ` PATH=/usr/bin BULBBOARD_HEAVY_RUN=${id} HOME=${HOME}`;
  const heavyTable = (id: string) =>
    [TABLE, row(47001, 1, HEAVY(id)), row(47002, 47001, 'npm test'), row(47003, 47002, `${NODE} --test test/x.test.ts`)].join('\n');

  it('needs the session in the arguments and the same one in BULBBOARD_HEAVY_RUN; neither alone, nor a mention', () => {
    assert.equal(heavyRunOf(HEAVY(DEAD), MARK(DEAD)), DEAD);
    assert.equal(heavyRunOf(HEAVY(DEAD), null), null, 'the command line alone');
    assert.equal(heavyRunOf(HEAVY(DEAD), ' PATH=/usr/bin'), null);
    assert.equal(heavyRunOf(`${NODE} x.js`, MARK(DEAD)), null, 'the environment alone');
    assert.equal(heavyRunOf(HEAVY(DEAD), MARK(LIVE_ID)), null, 'two different sessions');
    assert.equal(heavyRunOf(HEAVY(DEAD), ` BULBBOARD_HEAVY_RUN_HELD=1 X_BULBBOARD_HEAVY_RUN=${DEAD}`), null, 'the mark of the command it runs');
    assert.equal(heavyRunOf(`grep -r heavy-run --session=${DEAD} .`, MARK(DEAD)), null);
    assert.equal(heavyRunOf(`${NODE} ${HOME}/code/bulbboard/bin/bulbboard.mjs heavy-run -- npm test`, MARK(DEAD)), null, 'no session in its arguments');
    assert.equal(traceOf(HEAVY(DEAD), MARK(DEAD), CLAUDE).heavyRun, DEAD);
  });

  it("ends a heavy-run of an ended session with its command, and says it was a heavy-run", () => {
    const p = plan({ procs: table(heavyTable(DEAD)), env: new Map([...ENV, [47001, MARK(DEAD)]]) });
    assert.deepEqual(pidsOf(p, 47001), [47001, 47002, 47003]);
    const target = p.targets.find((x) => x.root === 47001)!;
    assert.equal(target.session.sessionId, DEAD);
    assert.match(target.why, /^a bulbboard heavy-run of ended session dead0006 \(its arguments and environment both name it\)$/);
  });

  it('spares a heavy-run of a live session, and never takes one by its command line alone', () => {
    const live = plan({ procs: table(heavyTable(LIVE_ID)), env: new Map([...ENV, [47001, MARK(LIVE_ID)]]) });
    assert.equal(pidsOf(live, 47001), undefined);
    assert.deepEqual(live.spared.find((s) => s.root === 47001), { root: 47001, why: 'the session of heavy-run dead00a1 is alive' });
    const noMark = plan({ procs: table(heavyTable(DEAD)), env: ENV });
    assert.equal(pidsOf(noMark, 47001), undefined);
    assert.equal(noMark.spared.find((s) => s.root === 47001), undefined, 'traced to nothing');
  });
});

describe('parseEnvTable and readEnvs', () => {
  it('keeps what ps -E prints after the command', () => {
    const procs = table();
    const env = parseEnvTable(`43001 node ${CLAUDE}/jobs/dead0003/tmp/sab/src/main.ts PATH=/usr/bin CLAUDE_JOB_DIR=${CLAUDE}/jobs/dead0003\n`, procs);
    assert.equal(env.get(43001), ` PATH=/usr/bin CLAUDE_JOB_DIR=${CLAUDE}/jobs/dead0003`);
  });

  it('asks ps for the environments of the pids only, in the C locale, and reads what it printed when one pid ended', async () => {
    const calls: Array<{ args: string[]; env: unknown }> = [];
    const run: Runner = async (_c, args, o) => {
      calls.push({ args, env: o?.env });
      return result({ code: 1, stdout: `45001 /opt/homebrew/Cellar/node/26.13.0_2/bin/node --test-isolation=process --test-timeout=60000 test/x.test.ts${ENV.get(45001)}\n` });
    };
    const env = await readEnvs(run, [45001, 99999], table(), 1000);
    assert.deepEqual(calls[0]!.args, ['-E', '-ww', '-o', 'pid=,command=', '-p', '45001,99999']);
    assert.deepEqual(calls[0]!.env, { LC_ALL: 'C' });
    assert.deepEqual(traceOf('x', env.get(45001)!, CLAUDE).jobIds, ['dead0005']);
    assert.equal((await readEnvs(run, [], table(), 1000)).size, 0);
  });

  it('reads the environments of the trees under pid 1 only, without apps and system programs', () => {
    const wanted = envWanted(table(), { uid: UID, selfPid: SELF });
    for (const pid of [41001, 41002, 41003, 42001, 42002, 43001, 44001, 44005, 45001, 46001, SELF]) assert.ok(wanted.includes(pid), `${pid}`);
    for (const pid of [1, 70812, 70856, 70859, 54226, 54227, 46002]) assert.ok(!wanted.includes(pid), `${pid}`);
  });
});

describe('planSweep', () => {
  it('ends each tree under pid 1 that traces to an ended session, whole, and nothing else', () => {
    const p = plan();
    assert.deepEqual(rootsOf(p), [41001, 42001, 43001, 44001, 45001]);
    assert.deepEqual(pidsOf(p, 41001), [41001, 41002, 41003]);
    assert.deepEqual(pidsOf(p, 42001), [42001, 42002]);
    assert.deepEqual(pidsOf(p, 44001), [44001, 44002, 44003, 44004, 44005]);
    assert.deepEqual(p.spared, []);
  });

  it('names the session and how it was traced', () => {
    const p = plan({ owners: new Map([[SNAP_DEAD, { jobId: 'orch0old', sessionId: 'aaaa1111-0000-0000-0000-000000000000' }]]) });
    const by = (root: number) => p.targets.find((t) => t.root === root)!;
    assert.equal(by(44001).session.jobId, 'dead0004');
    assert.match(by(44001).why, /command line names the job folder of ended session dead0004/);
    assert.equal(by(45001).session.jobId, 'dead0005');
    assert.match(by(45001).why, /environment names the job folder/);
    assert.deepEqual(by(41001).session, { jobId: 'orch0old', sessionId: 'aaaa1111-0000-0000-0000-000000000000', snapshot: SNAP_DEAD });
    assert.match(by(41001).why, /Bash tool shell whose session's claude process ended/);
  });

  it('a stopped session whose name now belongs to a newer live session counts as ended', () => {
    // worker-a was stopped as dead0003 and woken under a new id: dead0003's test server is a leftover.
    const live = { jobIds: new Set([...LIVE.jobIds, 'new00007']), sessionIds: LIVE.sessionIds };
    assert.ok(rootsOf(plan({ live })).includes(43001));
  });

  describe('guards', () => {
    it('never a process of a live session: by its job folder', () => {
      const live = { jobIds: new Set([...LIVE.jobIds, 'dead0003']), sessionIds: LIVE.sessionIds };
      const p = plan({ live });
      assert.ok(!rootsOf(p).includes(43001));
      assert.deepEqual(p.spared, [{ root: 43001, why: 'session dead0003 is alive' }]);
    });

    it('never a process of a live session: by the session id in its environment', () => {
      const live = { jobIds: LIVE.jobIds, sessionIds: new Set([...LIVE.sessionIds, 'dead00b1-aaaa-4bbb-8ccc-dddddddddddd']) };
      const p = plan({ live });
      assert.ok(!rootsOf(p).includes(45001));
      assert.match(p.spared.find((s) => s.root === 45001)!.why, /dead00b1 is alive/);
    });

    it('never a whole tree when one process in it belongs to a live session, the orchestrator included', () => {
      const env = new Map(ENV).set(44003, ` CLAUDE_JOB_DIR=${CLAUDE}/jobs/dead00a1`);
      const p = plan({ env });
      assert.ok(!rootsOf(p).includes(44001));
      assert.match(p.spared.find((s) => s.root === 44001)!.why, /process 44003 under it belongs to a live session: session dead00a1 is alive/);
    });

    it('never a Bash tool shell whose claude process still runs, nor one whose session lives on in another process', () => {
      // The orchestrator's watcher shell under pid 1 while another of its shells still runs under it.
      const shared = `${TABLE}\n${row(47001, 1, WRAP(SNAP_LIVE, 'sleep 100'))}`;
      const p = plan({ procs: table(shared) });
      assert.ok(!rootsOf(p).includes(47001));
      assert.match(p.spared.find((s) => s.root === 47001)!.why, /claude process of shell snapshot .* still runs/);
      const respawned = plan({ owners: new Map([[SNAP_DEAD, { jobId: 'dead00a1', sessionId: null }]]) });
      assert.ok(!rootsOf(respawned).includes(41001));
      assert.match(respawned.spared.find((s) => s.root === 41001)!.why, /session dead00a1 is alive/);
    });

    it('never Bulbboard, even when it was started from an ended session', () => {
      const env = new Map(ENV).set(SELF, ` CLAUDE_JOB_DIR=${CLAUDE}/jobs/dead0009`);
      const p = plan({ env });
      assert.ok(!rootsOf(p).includes(SELF));
      assert.match(p.spared.find((s) => s.root === SELF)!.why, /Bulbboard \(process 900\) runs in it/);
    });

    it('never a tree Bulbboard runs in, nor what runs under it', () => {
      const under = TABLE.replace(row(SELF, 1, `/opt/homebrew/opt/node/bin/node ${HOME}/code/bulbboard/bin/bulbboard.mjs serve`), row(SELF, 43001, 'node bin/bulbboard.mjs serve'));
      const procs = table(`${under}\n${row(48001, 1, `node ${CLAUDE}/jobs/dead0006/tmp/x.ts`)}\n${row(48002, 48001, 'node child.js')}`);
      const p = plan({ procs, guard: { uid: UID, selfPid: 48002 } });
      assert.ok(!rootsOf(p).includes(48001));
      assert.match(p.spared.find((s) => s.root === 48001)!.why, /Bulbboard \(process 48002\) runs in it/);
      const bySelf = plan({ procs, guard: { uid: UID, selfPid: SELF } });
      assert.ok(!rootsOf(bySelf).includes(43001));
      assert.match(bySelf.spared.find((s) => s.root === 43001)!.why, /Bulbboard/);
    });

    it("never another user's process, nor a tree with one in it", () => {
      const procs = table(`${TABLE}\n${row(49001, 1, `node ${CLAUDE}/jobs/dead0007/tmp/x.ts`, 502)}\n${row(49101, 1, `sh ${CLAUDE}/jobs/dead0008/tmp/x.sh`)}\n${row(49102, 49101, 'sudo-ed thing', 0)}`);
      const p = plan({ procs });
      assert.ok(!rootsOf(p).includes(49001));
      assert.ok(!p.spared.some((s) => s.root === 49001), 'not ours: not even listed');
      assert.ok(!rootsOf(p).includes(49101));
      assert.match(p.spared.find((s) => s.root === 49101)!.why, /belongs to another user/);
    });

    it('never claude, nor a tree with a claude process in it', () => {
      const procs = table(`${TABLE}\n${row(50001, 1, `sh ${CLAUDE}/jobs/dead0009/tmp/x.sh`)}\n${row(50002, 50001, 'claude -p hello')}\n${row(50101, 1, `claude --bg ${CLAUDE}/jobs/dead0009/x`)}`);
      const p = plan({ procs });
      assert.ok(!rootsOf(p).includes(50001));
      assert.match(p.spared.find((s) => s.root === 50001)!.why, /claude process 50002 runs under it/);
      assert.ok(!rootsOf(p).includes(50101));
      // The background service and its pty host are under pid 1 and claude: never even looked at.
      assert.ok(!p.spared.some((s) => s.root === 50101 || s.root === 70812));
    });

    it("never a process traced only by a session id this Claude Code folder does not have (another home's, a test server's)", () => {
      // A test's Bulbboard reads the real process table with a scratch ~/.claude: the session that ran the
      // tests is not on its list, so its id must not count as ended. Its CLAUDE_JOB_DIR is in another folder.
      const foreign = 'f0e1d2c3-0000-4000-8000-000000000000';
      const heavy = `/opt/homebrew/opt/node/bin/node ${HOME}/code/bulbboard/bin/bulbboard.mjs heavy-run --session=${foreign} -- npm test`;
      const procs = table([TABLE, row(48001, 1, "node -e setTimeout(() => console.log('late'), 300)"), row(48002, 1, heavy)].join('\n'));
      const env = new Map(ENV)
        .set(48001, ` CLAUDE_JOB_DIR=/Users/other/.claude/jobs/f0e1d2c3 CLAUDE_CODE_SESSION_ID=${foreign} HOME=/tmp/scratch/home`)
        .set(48002, ` BULBBOARD_HEAVY_RUN=${foreign} CLAUDE_CODE_SESSION_ID=${foreign}`);
      const p = plan({ procs, env });
      assert.ok(!rootsOf(p).includes(48001));
      assert.ok(!rootsOf(p).includes(48002));
      assert.equal(p.spared.find((s) => s.root === 48001 || s.root === 48002), undefined, 'traced to nothing');
      // The same processes once the folder has that session: ended, as any leftover.
      const ours = plan({ procs, env, known: new Set([...KNOWN, foreign]) });
      assert.deepEqual(rootsOf(ours).filter((r) => r > 48000), [48001, 48002]);
      assert.match(ours.targets.find((x) => x.root === 48001)!.why, /environment names ended session f0e1d2c3/);
    });

    it('never anything traced to no session, wherever it runs', () => {
      const p = plan();
      for (const pid of [46001, 46002, SELF, 70812]) assert.ok(!rootsOf(p).includes(pid), `${pid}`);
      // A process under a leftover's root names a dead session: that never makes an untraced root a target.
      const procs = table(`${TABLE}\n${row(51001, 1, 'tmux new-session -d')}\n${row(51002, 51001, `tail -f ${CLAUDE}/jobs/dead0009/tmp/log`)}`);
      assert.ok(!rootsOf(plan({ procs })).includes(51001));
    });
  });
});

describe('leftAfterStop', () => {
  const STOPPED = [
    row(1, 0, '/sbin/launchd', 0),
    row(SELF, 1, 'node bin/bulbboard.mjs serve'),
    row(60000, 1, 'claude bg-pty-host --bg-pty-host /tmp/s.pty.sock'),
    row(60001, 60000, 'claude bg-spare --bg-spare /tmp/s.claim.sock', UID, 'Wed Nov 18 10:00:00 2026'),
    row(60002, 60001, WRAP(SNAP_DEAD, 'node src/main.ts &')),
    row(60003, 60002, 'node src/main.ts'),
    row(60004, 60001, WRAP(SNAP_DEAD, 'npm run test:diff')),
    row(60005, 60004, 'npm run test:diff'),
  ].join('\n');
  const recorded = recordTree(60001, table(STOPPED))!;

  it('records the tree under the claude process', () => {
    assert.deepEqual(recorded.tree.map((p) => p.pid).sort(), [60002, 60003, 60004, 60005]);
  });

  it('ends nothing while the claude process still runs', () => {
    assert.deepEqual(leftAfterStop(recorded, table(STOPPED), { uid: UID, selfPid: SELF }), []);
  });

  it('once it ended: what still runs as the same process, with what runs under it now', () => {
    const after = [
      row(1, 0, '/sbin/launchd', 0),
      row(SELF, 1, 'node bin/bulbboard.mjs serve'),
      row(60003, 1, 'node src/main.ts'),
      row(60009, 60003, 'chrome-headless-shell --headless'),
      // A new process that took a recorded pid: not the same process.
      row(60005, 1, 'node unrelated.js', UID, 'Wed Nov 18 13:00:00 2026'),
    ].join('\n');
    assert.deepEqual(
      leftAfterStop(recorded, table(after), { uid: UID, selfPid: SELF }).map((p) => p.pid),
      [60003, 60009],
    );
  });

  it('never Bulbboard, claude, or another user, though they ran under the session', () => {
    const before = table(`${STOPPED}\n${row(60010, 60004, 'node bin/bulbboard.mjs serve')}\n${row(60011, 60004, 'claude -p x')}\n${row(60012, 60004, 'sudo x', 0)}`);
    const rec = recordTree(60001, before)!;
    const after = table([row(1, 0, '/sbin/launchd', 0), row(60010, 1, 'node bin/bulbboard.mjs serve'), row(60011, 1, 'claude -p x'), row(60012, 1, 'sudo x', 0), row(60003, 1, 'node src/main.ts')].join('\n'));
    assert.deepEqual(
      leftAfterStop(rec, after, { uid: UID, selfPid: 60010 }).map((p) => p.pid),
      [60003],
    );
  });

  it('never the shell Bulbboard runs under, though it ran under the session', () => {
    // A server started from the session's shell: the shell outlives the session with Bulbboard under it.
    const before = table(`${STOPPED}\n${row(60010, 60004, 'node bin/bulbboard.mjs serve')}`);
    const rec = recordTree(60001, before)!;
    const after = table([row(1, 0, '/sbin/launchd', 0), row(60004, 1, WRAP(SNAP_DEAD, 'npm run test:diff')), row(60010, 60004, 'node bin/bulbboard.mjs serve'), row(60003, 1, 'node src/main.ts')].join('\n'));
    assert.deepEqual(
      leftAfterStop(rec, after, { uid: UID, selfPid: 60010 }).map((p) => p.pid),
      [60003],
    );
  });

  it('ends nothing when the table could not be read', () => {
    assert.deepEqual(leftAfterStop(recorded, new Map(), { uid: UID, selfPid: SELF }), []);
  });
});

/** A fake Mac: a table that signals change, processes that end on SIGTERM unless stubborn. */
function fakeMac(text: string, stubborn: number[] = []) {
  let procs = table(text);
  const signals: Array<[number, Signal]> = [];
  return {
    signals,
    set: (t: string) => (procs = table(t)),
    procs: () => procs,
    deps: {
      snapshot: async () => ({ procs }),
      signal: (pid: number, sig: Signal) => {
        signals.push([pid, sig]);
        if (!procs.has(pid)) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
        if (sig === 'SIGKILL' || !stubborn.includes(pid)) {
          procs = new Map(procs);
          procs.delete(pid);
        }
      },
      alive: (pid: number) => procs.has(pid),
    },
  };
}

async function reaper(t: { after(fn: () => void): void }, mac: ReturnType<typeof fakeMac>, over: Partial<ReaperDeps> = {}) {
  const dir = scratch(t, 'leftovers');
  const claudeDir = path.join(dir, 'claude');
  await mkdir(path.join(claudeDir, 'sessions'), { recursive: true });
  const lines: string[] = [];
  const deps: ReaperDeps = {
    ...mac.deps,
    envOf: async (pids) => new Map([...ENV].filter(([pid]) => pids.includes(pid))),
    sessions: () => SESSIONS,
    uid: UID,
    selfPid: SELF,
    claudeDir: CLAUDE,
    home: HOME,
    stateFile: path.join(dir, 'leftovers.json'),
    sleep: async () => {},
    now: () => Date.parse('2026-11-18T13:00:00Z'),
    log: (line) => lines.push(line),
    ...over,
  };
  return { r: await LeftoverReaper.load(deps), lines, dir, claudeDir, deps };
}

const SESSIONS: ListedSession[] = [
  { id: 'dead00a1', sessionId: 'dead00a1-aaaa-4bbb-8ccc-dddddddddddd', name: 'bulbboard-orchestrator', live: true, pid: 70859 },
  { id: 'dead0003', sessionId: 'dead0003-0000-0000-0000-000000000000', name: 'worker-a', live: false, pid: null },
  { id: 'new00007', sessionId: 'new00007-0000-0000-0000-000000000000', name: 'worker-a', live: true, pid: null },
  { id: 'dead0004', sessionId: 'dead0004-0000-0000-0000-000000000000', name: 'storefront-diff', live: false, pid: null },
];

describe('LeftoverReaper', () => {
  it('a check ends every traced tree, SIGTERM parents first, and logs each with its session, pids and reason', async (t) => {
    const mac = fakeMac(TABLE);
    const { r, lines, deps } = await reaper(t, mac);
    const ended = await r.sweep('start');
    assert.deepEqual(ended.map((x) => x.root).sort(), [41001, 42001, 43001, 44001, 45001]);
    const terms = mac.signals.filter(([, s]) => s === 'SIGTERM').map(([p]) => p);
    assert.deepEqual(terms.slice(terms.indexOf(44001), terms.indexOf(44001) + 5), [44001, 44002, 44003, 44004, 44005]);
    for (const pid of [41001, 41002, 41003, 42001, 42002, 43001, 44001, 44002, 44003, 44004, 44005, 45001]) assert.ok(!mac.procs().has(pid), `${pid} ended`);
    for (const pid of [SELF, 70812, 70856, 70859, 54226, 54227, 46001, 46002]) assert.ok(mac.procs().has(pid), `${pid} untouched`);
    assert.ok(!mac.signals.some(([p]) => [SELF, 70859, 54226, 54227, 46001].includes(p)));
    // The log line, the stored file and the view Health shows.
    const line = lines.find((l) => l.includes('of worker-a'))!;
    assert.match(line, /\[leftovers\] ended 1 process of worker-a \(ended, start\): pids 43001; its command line names the job folder of ended session dead0003/);
    const saved = JSON.parse(await readFile(deps.stateFile, 'utf8')) as { entries: LeftoverEntry[]; lastCheck: { ended: number } };
    assert.equal(saved.entries.length, 5);
    assert.equal(saved.lastCheck.ended, 5);
    const view = r.view();
    const diff = view.entries.find((e) => e.session.jobId === 'dead0004')!;
    assert.equal(diff.session.name, 'storefront-diff');
    assert.equal(diff.reason, 'ended');
    assert.equal(diff.trigger, 'start');
    assert.deepEqual(diff.ended.map((e) => e.pid), [44001, 44002, 44003, 44004, 44005]);
    assert.equal(diff.ended[0]!.command, 'lockf -k ~/.cache/bulbboard-heavy.lock sh ~/.claude/jobs/dead0004/tmp/diff33.sh');
    assert.deepEqual(view.lastCheck, { at: Date.parse('2026-11-18T13:00:00Z'), ended: 5 });
    // A second check finds nothing more.
    assert.deepEqual(await r.sweep('check'), []);
    assert.equal(r.view().entries.length, 5);
  });

  it('SIGKILL after the grace to what ignored SIGTERM, still the same process', async (t) => {
    const mac = fakeMac(TABLE, [43001]);
    const { r } = await reaper(t, mac, { graceMs: 1000 });
    await r.sweep('check');
    assert.ok(mac.signals.some(([p, s]) => p === 43001 && s === 'SIGKILL'));
    assert.ok(!mac.signals.some(([p, s]) => p !== 43001 && s === 'SIGKILL'));
    const entry = r.view().entries.find((e) => e.session.jobId === 'dead0003')!;
    assert.deepEqual(entry.killed, [43001]);
    assert.deepEqual(entry.survived, []);
  });

  it('no SIGKILL to a pid a new process took during the grace', async (t) => {
    const mac = fakeMac(TABLE, [43001]);
    let swapped = false;
    const { r } = await reaper(t, mac, {
      graceMs: 1000,
      sleep: async () => {
        if (swapped) return;
        swapped = true;
        mac.set(TABLE.replace(row(43001, 1, `node ${CLAUDE}/jobs/dead0003/tmp/sab/src/main.ts`), row(43001, 1, 'node other.js', UID, 'Wed Nov 18 13:00:00 2026')));
      },
    });
    await r.sweep('check');
    assert.ok(!mac.signals.some(([, s]) => s === 'SIGKILL'));
  });

  it('checks nothing before the first session list', async (t) => {
    const mac = fakeMac(TABLE);
    const { r } = await reaper(t, mac, { sessions: () => null });
    assert.deepEqual(await r.sweep('start'), []);
    assert.deepEqual(mac.signals, []);
    assert.equal(r.view().lastCheck, null);
  });

  it('a session alive by its session file only (not on the list yet) is spared', async (t) => {
    const dir = scratch(t, 'leftovers-files');
    const claudeDir = path.join(dir, '.claude');
    await mkdir(path.join(claudeDir, 'sessions'), { recursive: true });
    const text = [row(1, 0, '/sbin/launchd', 0), row(52000, 1, 'claude bg-spare --bg-spare /tmp/x.claim.sock'), row(52001, 1, `node ${claudeDir}/jobs/just0001/tmp/srv.ts`)].join('\n');
    const mac = fakeMac(text);
    const { deps } = await reaper(t, mac);
    const check = async () => (await (await LeftoverReaper.load({ ...deps, claudeDir })).plan())!;
    assert.deepEqual((await check()).targets.map((x) => x.root), [52001], 'without the file it is a leftover');
    await writeFile(path.join(claudeDir, 'sessions', '52000.json'), JSON.stringify({ pid: 52000, sessionId: 'just0001-0000-0000-0000-000000000000', jobId: 'just0001' }));
    const p = await check();
    assert.deepEqual(p.targets, []);
    assert.deepEqual(p.spared, [{ root: 52001, why: 'session just0001 is alive' }]);
  });

  it("knows a session id by this folder's transcript or session list; ends nothing of another folder's session", async (t) => {
    // The release gate's test servers (scratch HOME) once ended a process the test run left under pid 1,
    // because its CLAUDE_CODE_SESSION_ID was not on their made-up session list.
    const dir = scratch(t, 'leftovers-known');
    const claudeDir = path.join(dir, '.claude');
    await mkdir(path.join(claudeDir, 'sessions'), { recursive: true });
    const foreign = 'f0e1d2c3-0000-4000-8000-000000000000';
    const text = [row(1, 0, '/sbin/launchd', 0), row(SELF, 1, 'node serve'), row(53001, 1, 'node -e setTimeout(() => {}, 300)'), row(53002, 53001, 'sleep 5')].join('\n');
    const mac = fakeMac(text);
    const env = new Map([[53001, ` CLAUDE_JOB_DIR=/Users/other/.claude/jobs/f0e1d2c3 CLAUDE_CODE_SESSION_ID=${foreign} HOME=${dir}/home`]]);
    const { r, deps } = await reaper(t, mac, { claudeDir, envOf: async (pids) => new Map([...env].filter(([pid]) => pids.includes(pid))) });
    assert.deepEqual(await r.sweep('start'), []);
    assert.deepEqual(mac.signals, [], 'nothing signalled');
    assert.deepEqual(r.view().entries, [], 'nothing logged');
    assert.ok(mac.procs().has(53001) && mac.procs().has(53002));
    // Its transcript in this folder makes it this folder's session, ended (not on the list as live).
    await mkdir(path.join(claudeDir, 'projects', '-Users-dev-code-app'), { recursive: true });
    await writeFile(path.join(claudeDir, 'projects', '-Users-dev-code-app', `${foreign}.jsonl`), '');
    const ended = await r.sweep('check');
    assert.deepEqual(ended.map((x) => x.root), [53001]);
    assert.ok(!mac.procs().has(53001) && !mac.procs().has(53002));
    assert.equal(r.view().entries[0]!.session.sessionId, foreign);
    // On the list as ended, without a transcript, it is this folder's session too.
    mac.set(text);
    await rm(path.join(claudeDir, 'projects'), { recursive: true });
    const listed = await LeftoverReaper.load({ ...deps, claudeDir, stateFile: path.join(dir, 'other.json'), sessions: () => [...SESSIONS, { id: 'f0e1d2c3', sessionId: foreign, name: 'gone', live: false, pid: null }] });
    assert.deepEqual((await listed.plan())!.targets.map((x) => x.root), [53001]);
  });

  it('a session id known by a session file counts: its process is spared as alive; a file whose claude process is gone counts for nothing', async (t) => {
    const dir = scratch(t, 'leftovers-known-file');
    const claudeDir = path.join(dir, '.claude');
    await mkdir(path.join(claudeDir, 'sessions'), { recursive: true });
    const id = 'f11e0001-0000-4000-8000-000000000000';
    await writeFile(path.join(claudeDir, 'sessions', '52000.json'), JSON.stringify({ pid: 52000, sessionId: id, jobId: null }));
    const helper = row(52101, 1, 'node -e setInterval(() => {}, 1000)');
    const mac = fakeMac([row(1, 0, '/sbin/launchd', 0), row(52000, 1, 'claude bg-spare --bg-spare /tmp/x.claim.sock'), helper].join('\n'));
    const env = new Map([[52101, ` CLAUDE_CODE_SESSION_ID=${id} HOME=${HOME}`]]);
    const { r } = await reaper(t, mac, { claudeDir, envOf: async (pids) => new Map([...env].filter(([pid]) => pids.includes(pid))) });
    // Traced only by its session id, which only the session file names: spared, and says why.
    const p = (await r.plan())!;
    assert.deepEqual(p.targets, []);
    assert.deepEqual(p.spared, [{ root: 52101, why: 'session f11e0001 is alive' }]);
    // The claude process is gone, its file left: sessionFiles reads files of running claude processes only,
    // so the id is no longer known (no list entry, no transcript) and the helper is traced to nothing.
    mac.set([row(1, 0, '/sbin/launchd', 0), helper].join('\n'));
    assert.deepEqual(await r.sweep('check'), []);
    assert.deepEqual(mac.signals, []);
  });

  it('a session id known by a shell snapshot seen while it ran counts: once ended, its process is ended', async (t) => {
    // The session ran a Bash tool shell (SNAP_LIVE) under claude 70859 and is then gone from the list
    // altogether, with no transcript and no session file: only the remembered snapshot owner knows its id.
    const id = 'f11e0002-0000-4000-8000-000000000000';
    const shell = row(54226, 70859, WRAP(SNAP_LIVE, 'sleep 100'));
    const first = [row(1, 0, '/sbin/launchd', 0), row(SELF, 1, 'node serve'), row(70859, 1, 'claude bg-spare --bg-spare /tmp/y.claim.sock'), shell].join('\n');
    const mac = fakeMac(first);
    let listed: ListedSession[] = [...SESSIONS, { id: null, sessionId: id, name: 'gone-later', live: true, pid: 70859 }];
    const env = new Map([[53201, ` CLAUDE_CODE_SESSION_ID=${id} HOME=${HOME}`]]);
    const { r } = await reaper(t, mac, { sessions: () => listed, envOf: async (pids) => new Map([...env].filter(([pid]) => pids.includes(pid))) });
    assert.deepEqual((await r.plan())!.targets, [], 'learns the owner while the session runs');
    listed = [...SESSIONS];
    mac.set([row(1, 0, '/sbin/launchd', 0), row(SELF, 1, 'node serve'), row(53201, 1, 'node -e setInterval(() => {}, 1000)'), row(53202, 53201, 'sleep 5')].join('\n'));
    const ended = await r.sweep('check');
    assert.deepEqual(ended.map((x) => x.root), [53201]);
    assert.ok(!mac.procs().has(53201) && !mac.procs().has(53202));
    const entry = r.view().entries[0]!;
    assert.equal(entry.session.sessionId, id);
    assert.match(entry.why, /environment names ended session f11e0002/);
  });

  it('learns which session a shell snapshot belongs to while it runs, and names it once it ended', async (t) => {
    const mac = fakeMac(TABLE);
    let listed: ListedSession[] = [...SESSIONS.slice(1), { id: 'orch0old', sessionId: 'orch0old-0000-0000-0000-000000000000', name: 'old-orchestrator', live: true, pid: 70859 }];
    const { r } = await reaper(t, mac, { sessions: () => listed });
    // While the old orchestrator ran (pid 70859), its shells used SNAP_LIVE.
    assert.ok(!(await r.plan())!.targets.some((x) => x.root === 54226));
    // It ended: its watcher's shell is under pid 1 now, and the list shows it stopped.
    const watcher = WRAP(SNAP_LIVE, `${HOME}/.config/bulbboard/orchestrator/tools/usage-watch.sh 95`);
    mac.set(TABLE.replace(row(54226, 70859, watcher), row(54226, 1, watcher)).replace(row(70859, 70856, 'claude bg-spare --bg-spare /tmp/cc-daemon-501/33815975/spare/1d834df8.claim.sock'), ''));
    listed = listed.map((x) => (x.id === 'orch0old' ? { ...x, live: false, pid: null } : x));
    const target = (await r.plan())!.targets.find((x) => x.root === 54226)!;
    assert.deepEqual(target.session, { jobId: 'orch0old', sessionId: 'orch0old-0000-0000-0000-000000000000', snapshot: SNAP_LIVE });
    assert.deepEqual(target.procs.map((x) => x.pid), [54226, 54227]);
  });

  it('after a stop: waits for the claude process to end, then ends what it left, logged as stopped', async (t) => {
    const before = [row(1, 0, '/sbin/launchd', 0), row(SELF, 1, 'node serve'), row(60001, 1, 'claude bg-spare x'), row(60002, 60001, WRAP(SNAP_DEAD, 'node srv.ts &')), row(60003, 60002, 'node srv.ts')].join('\n');
    const mac = fakeMac(before);
    let waits = 0;
    const { r } = await reaper(t, mac, {
      sleep: async () => {
        // Claude Code ends the claude process and its shell a moment after `claude stop`.
        if (++waits === 2) mac.set([row(1, 0, '/sbin/launchd', 0), row(SELF, 1, 'node serve'), row(60003, 1, 'node srv.ts')].join('\n'));
      },
    });
    const recorded = await r.record({ pid: 60001 });
    const entry = await r.afterStop(recorded, { id: 'dead0003', sessionId: 'dead0003-0000-0000-0000-000000000000', name: 'worker-a' }, 'stopped');
    assert.ok(waits >= 2);
    assert.deepEqual(mac.signals, [[60003, 'SIGTERM']]);
    assert.equal(entry!.reason, 'stopped');
    assert.equal(entry!.session.name, 'worker-a');
    assert.match(entry!.why, /ran under worker-a when it was stopped/);
    assert.equal(r.view().entries[0]!.ended[0]!.pid, 60003);
  });

  it('after a stop that did not end the claude process: nothing is signalled', async (t) => {
    const before = [row(1, 0, '/sbin/launchd', 0), row(60001, 1, 'claude bg-spare x'), row(60002, 60001, WRAP(SNAP_DEAD, 'node srv.ts'))].join('\n');
    const mac = fakeMac(before);
    const { r } = await reaper(t, mac, { stopWaitMs: 1000 });
    const entry = await r.afterStop(await r.record({ pid: 60001 }), { id: 'x1234', sessionId: 's', name: null }, 'replaced');
    assert.equal(entry, null);
    assert.deepEqual(mac.signals, []);
  });

  it('runs the check on start, then again after the interval', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const mac = fakeMac(TABLE);
    const { r } = await reaper(t, mac, { everyMs: 60_000 });
    const triggers: string[] = [];
    const runs: Array<Promise<unknown>> = [];
    const sweep = r.sweep.bind(r);
    r.sweep = (trigger) => {
      triggers.push(trigger);
      const run = sweep(trigger);
      runs.push(run);
      return run;
    };
    r.start();
    r.start();
    assert.deepEqual(triggers, ['start']);
    await runs[0];
    // The run's own continuation schedules the next one.
    await new Promise<void>((resolve) => setImmediate(resolve));
    t.mock.timers.tick(59_999);
    assert.deepEqual(triggers, ['start']);
    t.mock.timers.tick(1);
    assert.deepEqual(triggers, ['start', 'check']);
    await runs[1];
    r.stop();
  });
});

describe('LeftoverReaper after the first review', () => {
  it('no SIGTERM to a pid a new process took after the check read the table', async (t) => {
    const mac = fakeMac(TABLE);
    const reused = TABLE.replace(row(43001, 1, `node ${CLAUDE}/jobs/dead0003/tmp/sab/src/main.ts`), row(43001, 1, 'node other.js', UID, 'Wed Nov 18 13:00:00 2026'));
    let reads = 0;
    const { r } = await reaper(t, mac, {
      // The check's own reading; by the time the first tree is ended, pid 43001 is another process.
      snapshot: async () => {
        if (reads++ === 1) mac.set(reused);
        return { procs: mac.procs() };
      },
    });
    const ended = await r.sweep('check');
    assert.deepEqual(ended.map((x) => x.root).sort(), [41001, 42001, 44001, 45001]);
    assert.ok(!mac.signals.some(([pid]) => pid === 43001), JSON.stringify(mac.signals));
    assert.ok(mac.procs().has(43001), 'the new process runs on');
    assert.ok(!r.view().entries.some((e) => e.session.jobId === 'dead0003'));
    assert.equal(r.view().lastCheck!.ended, 4);
  });

  it('signals nothing when the table cannot be read right before', async (t) => {
    const mac = fakeMac(TABLE);
    let reads = 0;
    const { r } = await reaper(t, mac, { snapshot: async () => (reads++ === 0 ? { procs: mac.procs() } : null) });
    assert.deepEqual(await r.sweep('check'), []);
    assert.deepEqual(mac.signals, []);
  });

  it('a saved log with partial or broken entries still draws: missing fields filled, broken entries left out', async (t) => {
    const mac = fakeMac(TABLE);
    const { deps } = await reaper(t, mac);
    await writeFile(
      deps.stateFile,
      JSON.stringify({
        entries: [
          { at: 1, reason: 'ended', ended: [{ pid: 5, command: 'node x.js' }], session: { jobId: 'dead0003' } },
          { at: 2, reason: 'stopped', trigger: 'nonsense', ended: [{ pid: 6, command: 'sleep 1' }, { pid: 'x' }], killed: [6, 'y'] },
          { at: 3, reason: 'nonsense', ended: [{ pid: 7, command: 'x' }], session: {} },
          { at: 4, reason: 'ended', ended: [], session: {} },
          { reason: 'ended', ended: [{ pid: 8, command: 'x' }] },
          'junk',
        ],
        lastCheck: { at: 9 },
      }),
    );
    const view = (await LeftoverReaper.load(deps)).view();
    const none = { jobId: null, sessionId: null, snapshot: null, name: null };
    assert.deepEqual(view.entries, [
      { at: 1, reason: 'ended', trigger: null, session: { ...none, jobId: 'dead0003' }, why: '', ended: [{ pid: 5, command: 'node x.js' }], killed: [], survived: [] },
      { at: 2, reason: 'stopped', trigger: null, session: none, why: '', ended: [{ pid: 6, command: 'sleep 1' }], killed: [6], survived: [] },
    ]);
    assert.deepEqual(view.lastCheck, { at: 9, ended: 0 });
  });

  it('a clean-up after a stop that fails is logged, and Health shows the error', async (t) => {
    const mac = fakeMac(TABLE);
    const { r, lines } = await reaper(t, mac, {
      alive: () => {
        throw new Error('kill(0) refused');
      },
    });
    const recorded = recordTree(70859, table())!;
    assert.ok(recorded.tree.length > 0);
    assert.equal(await r.afterStop(recorded, { id: 'dead00a1', sessionId: 's', name: 'worker-a' }, 'stopped'), null);
    assert.ok(lines.some((l) => /\[leftovers\] clean-up after worker-a was stopped failed: kill\(0\) refused/.test(l)), lines.join('\n'));
    assert.equal(r.view().error, 'kill(0) refused');
    assert.deepEqual(mac.signals, []);
  });

  it('takes secrets out of the commands it keeps, before it cuts them, and counts what it took', async (t) => {
    const token = `ghp_${'a'.repeat(36)}`;
    const secret = row(53001, 1, `node ${CLAUDE}/jobs/dead0010/tmp/x.ts --token ${token} --header Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456`);
    const mac = fakeMac(`${TABLE}\n${secret}`);
    const hits: Array<[string, Record<string, number>]> = [];
    const { r, deps } = await reaper(t, mac, { onScrub: (where, h) => hits.push([where, h]) });
    await r.sweep('check');
    const command = r.view().entries.find((e) => e.session.jobId === 'dead0010')!.ended[0]!.command;
    assert.match(command, /\[redacted:github-token\]/);
    assert.doesNotMatch(command, /ghp_a|abcdefghijkl/);
    assert.doesNotMatch(await readFile(deps.stateFile, 'utf8'), /ghp_a|abcdefghijkl/);
    assert.ok(hits.some(([where, h]) => where === 'leftover processes (Health)' && h['github-token'] === 1), JSON.stringify(hits));
  });

  it('a wake ends at once what the woken session left running, and only that', async (t) => {
    const mac = fakeMac(TABLE);
    const { r } = await reaper(t, mac);
    const ended = await r.beforeWake({ id: 'dead0004', sessionId: 'dead0004-0000-0000-0000-000000000000', name: 'storefront-diff' });
    assert.deepEqual(ended.map((x) => x.root), [44001]);
    assert.deepEqual(
      mac.signals.filter(([, s]) => s === 'SIGTERM').map(([p]) => p),
      [44001, 44002, 44003, 44004, 44005],
    );
    const entry = r.view().entries[0]!;
    assert.equal(entry.trigger, 'wake');
    assert.equal(entry.reason, 'ended');
    assert.equal(entry.session.name, 'storefront-diff');
    // By the session id in an environment, when the short id is not known.
    const bySessionId = await r.beforeWake({ id: null, sessionId: 'dead00b1-aaaa-4bbb-8ccc-dddddddddddd', name: null });
    assert.deepEqual(bySessionId.map((x) => x.root), [45001]);
    for (const pid of [41001, 42001, 43001]) assert.ok(mac.procs().has(pid), `${pid} is left to the check`);
  });

  it('a wake whose clean-up fails logs it and ends nothing', async (t) => {
    const mac = fakeMac(TABLE);
    const { r, lines } = await reaper(t, mac, {
      snapshot: async () => {
        throw new Error('ps failed');
      },
    });
    assert.deepEqual(await r.beforeWake({ id: 'dead0004', sessionId: 's', name: 'storefront-diff' }), []);
    assert.ok(lines.some((l) => /clean-up before waking storefront-diff failed: ps failed/.test(l)));
    assert.deepEqual(mac.signals, []);
  });
});
