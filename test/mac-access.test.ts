// macOS and repo folders (src/macAccess.ts): which folders macOS guards or iCloud syncs, starts macOS
// refused as Claude Code's job files record them, the check after a Claude Code update, take over
// that ends the original only once the background copy is up, and the one Calls for you entry.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { type ControlOptions, SessionControl } from '../src/control.ts';
import { type InstallContext, planInstall } from '../src/install.ts';
import { openNotificationsPane, openSettingsPane } from '../src/launch.ts';
import {
  ACCESS_HINT,
  AccessWatch,
  FOLDER_ADVICE,
  type JobState,
  JobFiles,
  NOTIFICATIONS_PANE,
  PRIVACY_PANES,
  type StartCheck,
  folderKind,
  folderRisk,
  parseJobState,
  proposeRoots,
  readFolderRisks,
  readJob,
  refusedStart,
  riskNote,
  standingRefusals,
  waitForStart,
} from '../src/macAccess.ts';
import type { Session } from '../src/parsers/agents.ts';
import type { Runner } from '../src/run.ts';
import type { Repo } from '../src/sources/repos.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { type SessionView, type StateInputs, buildState, sessionView } from '../src/state.ts';
import type { Write } from '../src/store.ts';
import { accessDeniedInTurn } from '../src/transcripts.ts';
import { background, fakePtys, lateWrite, result, scratch } from './helpers.ts';

const HOME = '/Users/dev';
const JOBS = fileURLToPath(new URL('./fixtures/jobs', import.meta.url));
const execFileAsync = promisify(execFile);

describe('repo folders macOS guards or iCloud syncs', () => {
  it('tells protected, iCloud and plain folders apart', () => {
    const documents = folderRisk(`${HOME}/Documents/GitHub/app`, HOME);
    assert.deepEqual(documents, { path: `${HOME}/Documents/GitHub/app`, protectedBy: '~/Documents', icloud: false });
    assert.equal(folderKind(documents), 'protected');
    assert.equal(folderKind(folderRisk(`${HOME}/Desktop`, HOME)), 'protected');
    assert.equal(folderKind(folderRisk(`${HOME}/Downloads/repo`, HOME)), 'protected');

    const drive = folderRisk(`${HOME}/Library/Mobile Documents/com~apple~CloudDocs/code`, HOME);
    assert.deepEqual([drive.protectedBy, drive.icloud, folderKind(drive)], [null, true, 'icloud']);

    for (const plain of [`${HOME}/Developer`, `${HOME}/code/app`, `${HOME}/Documentsfoo`, '/opt/src']) {
      assert.equal(folderKind(folderRisk(plain, HOME)), 'plain', plain);
      assert.equal(riskNote(folderRisk(plain, HOME)), null);
    }
  });

  it('counts Documents synced by iCloud as both, and a link into Documents as Documents', () => {
    const synced = folderRisk(`${HOME}/Documents/GitHub`, HOME, [`${HOME}/Documents`]);
    assert.deepEqual([synced.protectedBy, synced.icloud, folderKind(synced)], ['~/Documents', true, 'protected']);
    assert.match(riskNote(synced)!, /macOS asks each app for permission, and iCloud syncs it/);

    const linked = folderRisk(`${HOME}/code`, HOME, [], `${HOME}/Documents/code`);
    assert.equal(linked.path, `${HOME}/code`, 'shown as you named it');
    assert.equal(folderKind(linked), 'protected');
  });

  it('reads the iCloud mark of Documents once, only for folders inside it, and nothing off macOS', async () => {
    const calls: string[][] = [];
    const exec = async (command: string, args: string[]) => {
      calls.push([command, ...args]);
      return { code: 0, stdout: 'com.apple.CloudDocs.iCloudDriveFileProvider/B09C7B1C\n' };
    };
    const dirs = [`${HOME}/Documents/GitHub`, `${HOME}/Documents/work`, `${HOME}/Developer`];
    const risks = await readFolderRisks(dirs, HOME, exec, 'darwin');
    assert.deepEqual(calls, [['xattr', '-p', 'com.apple.file-provider-domain-id', `${HOME}/Documents`]]);
    assert.deepEqual(risks.map((r) => [r.icloud, folderKind(r)]), [[true, 'protected'], [true, 'protected'], [false, 'plain']]);

    const unsynced = await readFolderRisks([`${HOME}/Documents/GitHub`], HOME, async () => ({ code: 1, stdout: '' }), 'darwin');
    assert.equal(unsynced[0]!.icloud, false, 'no mark: protected only');

    calls.length = 0;
    for (const os of ['linux', 'win32', 'freebsd']) {
      const elsewhere = await readFolderRisks(dirs, HOME, exec, os);
      assert.deepEqual(calls, [], os);
      assert.ok(elsewhere.every((r) => folderKind(r) === 'plain'), os);
    }
  });

  it('proposes ~/Developer alone when it exists, else what was found before', () => {
    assert.deepEqual(proposeRoots(HOME, [`${HOME}/Documents/GitHub`, `${HOME}/Developer`], [`${HOME}/Documents/GitHub`, `${HOME}/Developer`]), [`${HOME}/Developer`]);
    assert.deepEqual(proposeRoots(HOME, [`${HOME}/Documents/GitHub`, `${HOME}/code`], [`${HOME}/Documents/GitHub`]), [`${HOME}/Documents/GitHub`]);
  });
});

/**
 * Runs one action of src/main.ts's real action table as the page would, from a scratch home, with
 * /usr/bin/open recorded instead of run (test/run-action.ts): what it answered and what it opened.
 */
async function pageAction(name: string, body: Record<string, unknown>): Promise<{ response: { status: number; body: { ok?: boolean; code?: string; message?: string } }; opened: string[][] }> {
  const home = scratch(null, 'access-action');
  const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));
  const loader = fileURLToPath(new URL('./run-action.ts', import.meta.url));
  try {
    const { stdout } = await execFileAsync(process.execPath, ['--import', loader, main], {
      env: {
        PATH: '/usr/bin:/bin',
        HOME: home,
        BULBBOARD_HOME: path.join(home, 'bulbboard'),
        BULBBOARD_TOKEN: 'test-token-0123456789',
        BULBBOARD_TEST_ACTION: name,
        BULBBOARD_TEST_BODY: JSON.stringify(body),
      },
      timeout: 60_000,
    });
    return JSON.parse(stdout);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const FILES_AND_FOLDERS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders';

describe('System Settings from Calls for you', () => {
  it('opens Files and Folders with /usr/bin/open, and says when it could not', async () => {
    const calls: string[][] = [];
    const runner: Runner = async (command, args) => {
      calls.push([command, ...args]);
      return result({ code: calls.length === 1 ? 0 : 1, stderr: 'LSOpenURLsWithRole() failed' });
    };
    assert.equal(await openSettingsPane('files', runner), null);
    assert.match((await openSettingsPane('files', runner)) ?? '', /LSOpenURLsWithRole/);
    assert.deepEqual(calls, [
      ['/usr/bin/open', FILES_AND_FOLDERS],
      ['/usr/bin/open', FILES_AND_FOLDERS],
    ]);
  });

  // Full Disk Access lets a program read every file on the Mac. Given to node it covers every Node
  // script you run, not one folder: Bulbboard never opens that pane, never advises it.
  it('never opens Full Disk Access, whatever pane a caller names', async () => {
    assert.deepEqual(Object.keys(PRIVACY_PANES), ['files'], 'the only pane it knows is Files and Folders');
    assert.ok(!Object.values(PRIVACY_PANES).some((url) => url.includes('AllFiles')));
    const calls: string[][] = [];
    const runner: Runner = async (command, args) => {
      calls.push([command, ...args]);
      return result({ code: 0 });
    };
    for (const pane of ['full-disk', 'AllFiles', '', undefined]) {
      assert.match((await openSettingsPane(pane as never, runner)) ?? '', /only opens Files and Folders/, String(pane));
    }
    assert.deepEqual(calls, [], 'nothing was opened');
  });

  it('refuses the page action for Full Disk Access, opens nothing and says why not', async () => {
    const { response, opened } = await pageAction('access.openSettings', { pane: 'full-disk' });
    assert.deepEqual(opened, [], 'System Settings was not opened');
    assert.equal(response.body.ok, false);
    assert.equal(response.body.code, 'invalid');
    assert.match(response.body.message ?? '', /never opens Full Disk Access/);
    assert.match(response.body.message ?? '', /every Node script/);
  });

  it('opens the Notifications pane from the page action (the button of Health’s tile) at its fixed address, whatever the body says', async () => {
    const { response, opened } = await pageAction('access.openNotifications', { pane: 'full-disk', url: 'https://evil.example/' });
    assert.deepEqual(opened, [[NOTIFICATIONS_PANE]]);
    assert.equal(NOTIFICATIONS_PANE, 'x-apple.systempreferences:com.apple.Notifications-Settings.extension');
    assert.equal(response.body.ok, true);
    const calls: string[][] = [];
    const runner: Runner = async (command, args) => {
      calls.push([command, ...args]);
      return result({ code: 1, stderr: 'LSOpenURLsWithRole() failed' });
    };
    assert.match((await openNotificationsPane(runner)) ?? '', /LSOpenURLsWithRole/, 'and says when it could not');
    assert.deepEqual(calls, [['/usr/bin/open', NOTIFICATIONS_PANE]]);
  });

  it('opens Files and Folders from the page action, and nothing else', async () => {
    const { response, opened } = await pageAction('access.openSettings', { pane: 'files' });
    assert.deepEqual(opened, [[FILES_AND_FOLDERS]]);
    assert.equal(response.body.ok, true);
    assert.match(response.body.message ?? '', /Files and Folders/);
  });
});

describe('npm run setup and repo folders', () => {
  function context(folders: string[]) {
    const home = scratch(null, 'access-install');
    for (const f of folders) mkdirSync(path.join(home, f), { recursive: true });
    const ctx: InstallContext = {
      home,
      projectRoot: fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, ''),
      env: { BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), PATH: '/usr/bin' },
      gitName: null,
      exec: async () => ({ code: 1, stdout: '', stderr: '' }),
      portBusy: async () => false,
      uid: 501,
      node: process.execPath,
      os: 'darwin',
    };
    return { ctx, home };
  }
  const NONE = { login: false, statusLine: false, skill: false, cli: false, guardrails: false };

  it('writes ~/Developer as the repo folder when it exists, without a warning', async () => {
    const { ctx, home } = context(['Documents/GitHub', 'Developer']);
    const [settings] = await planInstall(ctx, NONE);
    assert.doesNotMatch(settings!.detail, /Note:/);
    await settings!.apply!();
    assert.deepEqual(JSON.parse(readFileSync(path.join(home, '.config', 'bulbboard', 'settings.json'), 'utf8')), { roots: ['~/Developer'] });
  });

  it('warns, with the reason, when the repo folders lie in Documents, and moves nothing', async () => {
    const fresh = context(['Documents/GitHub']);
    const [create] = await planInstall(fresh.ctx, NONE);
    assert.match(create!.detail, /\{"roots":\["~\/Documents\/GitHub"\]\}/, 'the found folder is still proposed');
    assert.ok(create!.detail.includes(`Note: ~/Documents/GitHub is in ~/Documents: macOS asks each app for permission. ${FOLDER_ADVICE}`), create!.detail);

    const existing = context(['Documents/GitHub']);
    mkdirSync(path.join(existing.home, '.config', 'bulbboard'), { recursive: true });
    writeFileSync(path.join(existing.home, '.config', 'bulbboard', 'settings.json'), JSON.stringify({ roots: ['~/Documents/GitHub', '~/code'] }));
    const [kept] = await planInstall(existing.ctx, NONE);
    assert.match(kept!.detail, /exists, left as is\. Note: ~\/Documents\/GitHub is in ~\/Documents/);
    assert.doesNotMatch(kept!.detail, /~\/code is/, 'a plain folder is not named');
    assert.equal(kept!.apply, undefined);
  });

  it('names no macOS permission for a folder in Documents on Linux or an unknown system', async () => {
    for (const os of ['linux', 'win32', 'freebsd'] as const) {
      const fresh = context(['Documents/GitHub']);
      const [create] = await planInstall({ ...fresh.ctx, os }, NONE);
      assert.match(create!.detail, /\{"roots":\["~\/Documents\/GitHub"\]\}/, os);
      assert.doesNotMatch(create!.detail, /Note:|macOS/, os);
    }
  });
});

describe("Claude Code's job files: starts macOS refused", () => {
  const jobs = async () => (await Promise.all(['d0a1b2c3', '3b9d2f10', '5a6e8c21', '7c1e0a55', '1f2e3d4c'].map((id) => readJob(JOBS, id)))).filter((j): j is JobState => j !== null);

  it('reads state.json and tells a refused start from other failures', async () => {
    const takeOver = (await readJob(JOBS, 'd0a1b2c3'))!;
    assert.deepEqual(
      { state: takeOver.state, name: takeOver.name, cwd: takeOver.cwd, conversation: takeOver.conversation, cliVersion: takeOver.cliVersion },
      { state: 'failed', name: 'ada-labs-b7', cwd: '/Users/dev/Documents/ada-labs', conversation: 'd0a1b2c3-4e5f-4a6b-8c7d-9e0f1a2b3c4d', cliVersion: '2.1.322' },
    );
    assert.equal(refusedStart(takeOver), true);
    assert.equal(refusedStart((await readJob(JOBS, '3b9d2f10'))!), true, '"Operation not permitted" counts too');
    assert.equal(refusedStart((await readJob(JOBS, '7c1e0a55'))!), false, 'another failure');
    assert.equal(refusedStart((await readJob(JOBS, '1f2e3d4c'))!), false);
    assert.equal(await readJob(JOBS, '../jobs'), null, 'only job ids are read');
    assert.equal(parseJobState('aaaaaaaa', 'not json'), null);
  });

  it('keeps only refusals that still stand: a later start of the same conversation clears one', async () => {
    const standing = standingRefusals(await jobs(), Date.parse('2026-11-04T00:00:00Z'));
    assert.deepEqual(standing.map((j) => j.id), ['d0a1b2c3']);
    assert.deepEqual(standingRefusals(await jobs(), Date.parse('2026-11-12T00:00:00Z')), [], 'old ones drop off');
  });

  // The session list is read every few seconds, and a stopped session keeps its job file: a file is parsed
  // again only when its modification time or size moved. The test rewrites a file to other text of the
  // same size and gives it back the same time: only a cache can answer with the old text.
  it('JobFiles parses a job file again only when it changed, and forgets one that is gone', async () => {
    const dir = scratch(null, 'job-files');
    const file = path.join(dir, 'abcdef12', 'state.json');
    mkdirSync(path.dirname(file), { recursive: true });
    const write = (needs: string, seconds: number) => {
      writeFileSync(file, JSON.stringify({ state: 'working', needs }));
      utimesSync(file, seconds, seconds);
    };
    const files = new JobFiles(dir);
    write('aaaa', 1_700_000_000);
    assert.equal((await files.read('abcdef12'))?.needs, 'aaaa');
    write('bbbb', 1_700_000_000);
    assert.equal((await files.read('abcdef12'))?.needs, 'aaaa', 'same time and size: not read again');
    write('bbbb', 1_700_000_100);
    assert.equal((await files.read('abcdef12'))?.needs, 'bbbb', 'a newer time: read again');
    write('cccccc', 1_700_000_100);
    assert.equal((await files.read('abcdef12'))?.needs, 'cccccc', 'a new size: read again');
    assert.equal(await files.read('../jobs'), null, 'only job ids are read');
    assert.equal(await files.read('12345678'), null, 'no job file');
    files.keepOnly(new Set());
    write('dddddd', 1_700_000_100);
    assert.equal((await files.read('abcdef12'))?.needs, 'dddddd', 'a job that was gone is read afresh');
  });

  it('AccessWatch reads the jobs folder and shows the standing refusals', async () => {
    const watch = await AccessWatch.load({
      jobsDir: JOBS,
      file: path.join(scratch(null, 'access-watch'), 'claude-access.json'),
      home: '/Users/dev',
      folders: () => [],
      start: async () => ({ ok: false, message: 'not used' }),
      remove: async () => {},
      clock: { now: () => Date.parse('2026-11-11T16:00:00Z'), sleep: async () => {} },
    });
    await watch.refresh();
    assert.deepEqual(watch.view().refused.map((r) => [r.id, r.name, r.cwd]), [['d0a1b2c3', 'ada-labs-b7', '/Users/dev/Documents/ada-labs']]);
  });
});

describe('waitForStart', () => {
  const clock = () => {
    let now = 0;
    return { now: () => now, sleep: async (ms: number) => void (now += ms) };
  };
  const job = (state: string, detail = ''): JobState => parseJobState('aaaaaaaa', JSON.stringify({ state, detail }))!;
  const reads = (...list: Array<JobState | null>) => async () => (list.length > 1 ? list.shift()! : list[0]!);
  const timing = { limitMs: 3000, settleMs: 1000, intervalMs: 250 };

  it('says ok once the job has stayed up for the settle time', async () => {
    assert.deepEqual(await waitForStart(reads(null, null, job('blocked')), timing, clock()), { ok: true });
  });

  it('reports a start macOS refused, with the reason and the hint', async () => {
    const check = await waitForStart(reads(null, job('running'), job('failed', 'exit 1 before init: Error: EPERM: operation not permitted, uv_cwd')), timing, clock());
    assert.equal(check.ok, false);
    assert.ok(!check.ok && check.accessDenied && !check.unconfirmed);
    assert.ok(!check.ok && check.message.includes('exit 1 before init: Error: EPERM') && check.message.endsWith(ACCESS_HINT), !check.ok ? check.message : '');
  });

  it('is unconfirmed when the job never reports ready', async () => {
    const check = await waitForStart(reads(null), timing, clock());
    assert.deepEqual(check, { ok: false, message: 'It did not report ready within 3 seconds.', accessDenied: false, unconfirmed: true });
  });
});

describe('waitForStart in AccessWatch: the state from claude agents --json, the detail from the job file', () => {
  async function watchWith(file: Record<string, unknown>, listed: string | null) {
    const jobsDir = path.join(scratch(null, 'mac-access-wait-start'), 'jobs');
    mkdirSync(path.join(jobsDir, 'abcd1234'), { recursive: true });
    writeFileSync(path.join(jobsDir, 'abcd1234', 'state.json'), JSON.stringify(file));
    return AccessWatch.load({
      jobsDir,
      file: path.join(scratch(null, 'mac-access-wait-start-file'), 'claude-access.json'),
      home: '/Users/dev',
      folders: () => [],
      start: async () => ({ ok: false, message: 'not used' }),
      remove: async () => {},
      listedState: async (id) => (id === 'abcd1234' ? listed : null),
      timing: { limitMs: 500, settleMs: 0, intervalMs: 5 },
    });
  }

  it('confirms a start claude agents lists as up, though its job file no longer names a state', async () => {
    const watch = await watchWith({ phase: 'working', detail: '' }, 'blocked');
    assert.deepEqual(await watch.waitForStart('abcd1234'), { ok: true });
  });

  it('fails a start the job file says ended, with its detail, even while claude agents still lists it working', async () => {
    const watch = await watchWith({ state: 'failed', detail: 'exit 1 before init: Error: EPERM: operation not permitted, uv_cwd' }, 'working');
    const check = await watch.waitForStart('abcd1234');
    assert.ok(!check.ok && check.accessDenied, JSON.stringify(check));
  });
});

describe('the check after a Claude Code update', () => {
  async function watch(folders: string[] | null, write?: Write) {
    const dir = scratch(null, 'access-probe');
    const jobsDir = path.join(dir, 'jobs');
    const file = path.join(dir, 'claude-access.json');
    const started: Array<{ cwd: string; name: string }> = [];
    const removed: string[] = [];
    let next = 0;
    const outcome = { state: 'failed', detail: 'exit 1 before init: Error: EPERM: operation not permitted, uv_cwd' };
    const options = {
      jobsDir,
      file,
      home: '/Users/dev',
      folders: () => folders,
      start: async (cwd: string, name: string) => {
        started.push({ cwd, name });
        const id = `0000000${++next}`;
        mkdirSync(path.join(jobsDir, id), { recursive: true });
        writeFileSync(path.join(jobsDir, id, 'state.json'), JSON.stringify({ ...outcome, name, cwd }));
        return { ok: true, id, message: 'started' };
      },
      remove: async (id: string) => void removed.push(id),
      timing: { limitMs: 500, settleMs: 0, intervalMs: 5 },
      write,
    };
    return { w: await AccessWatch.load(options), started, removed, file, outcome, reload: () => AccessWatch.load(options) };
  }

  it('keeps the newer state on disk when two saves overlap', async () => {
    const { write, holdNext } = lateWrite();
    const { w, file, reload } = await watch(['/Users/dev/Developer/tools'], write);
    holdNext();
    // The first version is saved late (the poller's reading); the update seen right after saves its check.
    await Promise.all([w.versionSeen('2.1.321'), w.versionSeen('2.1.322')]);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, '2.1.322');
    assert.equal((await reload()).view().probe?.version, '2.1.322');
  });

  it('remembers the first version, checks once after a change, and keeps a refusal across a restart', async () => {
    const { w, started, removed, file, reload } = await watch(['/Users/dev/Developer/tools', '/Users/dev/Documents/ada-labs']);
    await w.versionSeen('2.1.321 (Claude Code)');
    assert.deepEqual(started, [], 'the first version seen is only remembered');

    await w.versionSeen('2.1.322 (Claude Code)');
    assert.deepEqual(started, [{ cwd: '/Users/dev/Documents/ada-labs', name: 'bulbboard-access-check' }], 'one session, without a task, in the protected folder');
    assert.deepEqual(removed, ['00000001'], 'and removed again');
    const probe = w.view().probe!;
    assert.deepEqual([probe.version, probe.ok, probe.folder], ['2.1.322', false, '/Users/dev/Documents/ada-labs']);
    assert.match(probe.detail, /EPERM/);

    await w.versionSeen('2.1.322 (Claude Code)');
    assert.equal(started.length, 1, 'once per version');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, '2.1.322');
    assert.equal((await reload()).view().probe?.ok, false, 'a restart keeps the warning');
  });

  it('checks again on Try again, and clears once a session starts', async () => {
    const { w, started, outcome } = await watch(['/Users/dev/Documents/ada-labs']);
    await w.versionSeen('2.1.321');
    await w.versionSeen('2.1.322');
    assert.equal(w.view().probe?.ok, false);
    Object.assign(outcome, { state: 'blocked', detail: '' });
    const again = await w.recheck();
    assert.equal(again?.ok, true);
    assert.equal(w.view().probe?.ok, true);
    assert.equal(started.length, 2);
    assert.equal(await w.recheck(), null, 'nothing to check once it passed');
  });

  it('starts nothing when no repo lies in a protected folder, and waits for the first repo scan', async () => {
    const plain = await watch(['/Users/dev/Developer/tools']);
    await plain.w.versionSeen('2.1.321');
    await plain.w.versionSeen('2.1.322');
    assert.deepEqual(plain.started, []);
    assert.equal(plain.w.view().probe?.ok, null);

    const unscanned = await watch(null);
    await unscanned.w.versionSeen('2.1.321');
    await unscanned.w.versionSeen('2.1.322');
    assert.equal(unscanned.w.view().version, '2.1.321', 'not marked as checked before the repos are known');
  });
});

describe('take over: the background copy first, the original only once it is up', () => {
  function setup(confirm: (id: string) => Promise<StartCheck>, run: Partial<Record<string, ReturnType<typeof result>>> = {}) {
    const events: string[] = [];
    const original = background({ kind: 'interactive', id: null, name: 'mine', pid: 777, cwd: '/Users/dev/Documents/ada-labs' });
    const sessions: Session[] = [original];
    const runner: Runner = async (command, args) => {
      events.push(`${command} ${args.join(' ')}`);
      if (command === 'ps') return result({ stdout: 'claude\n' });
      return run[args[0] === '--bg' ? 'start' : args[0]!] ?? result({ stdout: 'backgrounded · 9f9f9f9f · mine\n' });
    };
    const options: ControlOptions = {
      run: runner,
      spawnPty: fakePtys().spawn,
      home: '/Users/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => sessions,
      isReserved: () => false,
      afterChange: () => {},
      processes: { alive: () => false, terminate: (pid) => void events.push(`terminate ${pid}`) },
      confirmStart: async (id) => {
        events.push(`confirm ${id}`);
        return confirm(id);
      },
    };
    return { control: new SessionControl(options), events, original, sessions };
  }
  const resume = (s: Session) => `claude --bg --resume ${s.sessionId} -n mine`;

  it('ends the original only after the background session is up', async () => {
    const { control, events, original } = setup(async () => ({ ok: true }));
    const outcome = await control.takeOver(original.sessionId, 'mine');
    assert.deepEqual(outcome, { ok: true, id: '9f9f9f9f', name: 'mine', message: 'mine now runs in the background as mine, same conversation.' });
    assert.deepEqual(events, ['ps -p 777 -o comm=', resume(original), 'confirm 9f9f9f9f', 'terminate 777']);
  });

  it('keeps the original when macOS refuses the start, and says why', async () => {
    const refused: StartCheck = { ok: false, message: `It ended while starting (exit 1 before init: Error: EPERM: operation not permitted, uv_cwd). ${ACCESS_HINT}`, accessDenied: true, unconfirmed: false };
    const { control, events, original } = setup(async () => refused);
    const outcome = await control.takeOver(original.sessionId, 'mine');
    assert.equal(outcome.ok, false);
    assert.ok(!outcome.ok && outcome.message.includes('EPERM') && outcome.message.includes('Files and Folders') && outcome.message.endsWith('mine keeps running in its terminal; nothing was ended.'), !outcome.ok ? outcome.message : '');
    assert.ok(!events.some((e) => e.startsWith('terminate')), 'the original is never ended');
  });

  it('keeps the original when claude --bg itself fails with EPERM', async () => {
    const { control, events, original } = setup(async () => ({ ok: true }), { start: result({ code: 1, stderr: "Error: EPERM: operation not permitted, uv_cwd\n" }) });
    const outcome = await control.takeOver(original.sessionId, 'mine');
    assert.ok(!outcome.ok && outcome.message.includes(ACCESS_HINT));
    assert.ok(!events.some((e) => e.startsWith('terminate') || e.startsWith('confirm')));
  });

  it('stops a copy that never confirmed, so the conversation does not run twice', async () => {
    const { control, events, original } = setup(async () => ({ ok: false, message: 'It did not report ready within 30 seconds.', accessDenied: false, unconfirmed: true }));
    assert.equal((await control.takeOver(original.sessionId, 'mine')).ok, false);
    assert.deepEqual(events.slice(2), ['confirm 9f9f9f9f', 'claude stop 9f9f9f9f']);
  });

  it('stops the copy instead when the original started working meanwhile', async () => {
    const { control, events, original, sessions } = setup(async () => {
      sessions[0] = { ...original, activity: 'busy', status: 'busy' };
      return { ok: true };
    });
    const outcome = await control.takeOver(original.sessionId, 'mine');
    assert.equal(!outcome.ok && outcome.code, 'busy');
    assert.deepEqual(events.slice(2), ['confirm 9f9f9f9f', 'claude stop 9f9f9f9f']);
  });
});

describe('Try again types into a waiting worker only when asked to, and only at its input prompt', () => {
  const logs = readFileSync(new URL('./fixtures/claude-logs.recorded.txt', import.meta.url), 'utf8');
  function control(screen: string) {
    const worker = background({ id: 'aaaaaaaa', name: 'worker', state: 'blocked', status: 'idle', activity: 'waiting' });
    const { spawn, spawned } = fakePtys((pty) => pty.emit('ready'));
    const c = new SessionControl({
      run: async () => result({ stdout: screen }),
      spawnPty: spawn,
      home: '/Users/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => [worker],
      isReserved: () => false,
      afterChange: () => {},
      typingTiming: { settleMs: 20, attachLimitMs: 500, finishLimitMs: 300 },
      atFirstPrompt: () => false,
    });
    return { c, spawned };
  }

  it('refuses a waiting worker by default, even one whose transcript names EPERM', async () => {
    const { c, spawned } = control(logs);
    const refused = await c.send('aaaaaaaa', 'try again');
    assert.equal(!refused.ok && refused.code, 'busy');
    assert.equal(spawned.length, 0);
  });

  it('sends with atPrompt when the screen shows the empty prompt, never into a question', async () => {
    const atPrompt = control(logs);
    assert.equal((await atPrompt.c.send('aaaaaaaa', 'try again', { atPrompt: true })).ok, true);
    assert.equal(atPrompt.spawned.length, 1);
    const asking = control('\x1b[2J\x1b[HBash command\r\n  ls\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');
    const refused = await asking.c.send('aaaaaaaa', 'yes', { atPrompt: true });
    assert.equal(!refused.ok && refused.code, 'busy');
    assert.equal(asking.spawned.length, 0);
  });
});

describe('a worker stopped on "Operation not permitted"', () => {
  const line = (entry: Record<string, unknown>) => JSON.stringify(entry);
  const prompt = (text: string) => line({ type: 'user', message: { role: 'user', content: text } });
  const toolResult = (text: string, extra: Record<string, unknown> = {}) =>
    line({ type: 'user', ...extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: text }] } });
  const reply = (text: string) => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });

  it('is read from the tool results of the current turn only', () => {
    const turn = [prompt('run the tests'), toolResult('Exit code 1\nls: .: Operation not permitted'), reply('macOS blocks this folder. Please fix it.')].join('\n');
    assert.equal(accessDeniedInTurn(turn), 'ls: .: Operation not permitted');
    assert.equal(accessDeniedInTurn(`${turn}\n${prompt('try again')}`), null, 'a new prompt starts a new turn');
    assert.equal(accessDeniedInTurn([prompt('go'), toolResult('Operation not permitted', { isSidechain: true })].join('\n')), null, 'a subagent line is not the session');
    assert.equal(accessDeniedInTurn([prompt('go'), toolResult('all good')].join('\n')), null);
  });
});

describe('Calls for you: one entry for folders macOS blocked', () => {
  const repo = (p: string): Repo => ({ path: p, name: p.split('/').pop()!, root: path.dirname(p), cloud: { git: false, npm: false }, git: null, gitError: null, origin: null, hasPackageJson: false, hasNodeModules: false });
  const view = (extra: Partial<Session>, accessDenied: string | null): SessionView => sessionView(background(extra), { context: null, limit: null, apiError: null, accessDenied }, null);

  function state(sessions: SessionView[], access: StateInputs['access']) {
    const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
    return buildState({
      roots: [`${HOME}/Documents`],
      repos: snap([repo(`${HOME}/Documents/ada-labs`), repo(`${HOME}/Developer/tools`)]),
      hiddenRepos: [],
      sessions: snap({ sessions, skipped: 0 }),
      mcp: snap({ servers: [], unparsed: [] }),
      findings: snap(null),
      tokensSource: snap(null),
      packages: { status: () => null, queue: { running: 0, queued: 0 } } as unknown as PackageChecker,
      orchestratorDir: `${HOME}/.config/bulbboard/orchestrator`,
      terminals: [],
      fleet: { maxBackground: 4, busy: false },
      limits: { fiveHour: null, sevenDay: null, readAt: null },
      pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
      settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 90 }, restartNeeded: [], specs: [] } as unknown as StateInputs['settings'],
      setup: null,
      checkup: null,
      tokens: null,
      guardrails: { file: '', max: 40, items: [] },
      operator: 'Ada',
      access,
      home: HOME,
    } as StateInputs).needsYou.filter((n) => n.kind === 'folder-access');
  }
  const none = { refused: [], probe: null, version: '2.1.322', updatedAt: null };

  it('lists refused starts, workers stopped on EPERM in a protected folder, and a failed check, once', () => {
    const waiting = view({ id: 'bbbbbbbb', sessionId: 'sid-w', name: 'worker', cwd: `${HOME}/Documents/ada-labs`, state: 'blocked', activity: 'waiting' }, 'ls: .: Operation not permitted');
    const working = view({ id: 'cccccccc', sessionId: 'sid-b', name: 'busy', cwd: `${HOME}/Documents/ada-labs`, activity: 'busy' }, 'ls: .: Operation not permitted');
    const plain = view({ id: 'dddddddd', sessionId: 'sid-p', name: 'plain', cwd: `${HOME}/Developer/tools` }, 'kill: Operation not permitted');
    const probe = { version: '2.1.322', folder: `${HOME}/Documents/ada-labs`, at: 1, ok: false, detail: 'It ended while starting (EPERM).' };
    const refused = { id: 'd0a1b2c3', name: 'ada-labs-b7', cwd: `${HOME}/Documents/ada-labs`, sessionId: 'sid-gone', detail: 'exit 1 before init: EPERM', at: 1 };
    const needs = state([waiting, working, plain], { ...none, refused: [refused], probe });
    assert.equal(needs.length, 1, 'one entry');
    const need = needs[0]!;
    assert.ok(need.kind === 'folder-access');
    assert.deepEqual(need.folders, [`${HOME}/Documents/ada-labs`]);
    assert.deepEqual(
      need.sessions.map((s) => [s.name, s.id, s.refusedStart, s.running]),
      [['worker', 'bbbbbbbb', false, true], ['ada-labs-b7', 'd0a1b2c3', true, false]],
      'not the one still working, nor the one in a plain folder',
    );
    assert.equal(need.probe, probe);
    assert.equal(need.version, '2.1.322');
  });

  it('counts a worker whose turn after the EPERM ended on an API error (interrupted), and keeps that activity', () => {
    const apiError = { text: 'API Error: Your computer went to sleep mid-response.', error: 'server_error', at: 1 };
    const worker = sessionView(
      background({ id: 'eeeeeeee', sessionId: 'sid-i', name: 'slept', cwd: `${HOME}/Documents/ada-labs`, state: 'blocked', status: 'idle', activity: 'waiting' }),
      { context: null, limit: null, apiError, accessDenied: 'git status: Operation not permitted' },
      null,
    );
    assert.equal(worker.activity, 'interrupted');
    const [need] = state([worker], { refused: [], probe: null, version: null, updatedAt: null });
    assert.ok(need?.kind === 'folder-access');
    assert.deepEqual(need.sessions.map((s) => [s.name, s.detail]), [['slept', 'git status: Operation not permitted']]);
  });

  it('marks a refused take over whose conversation still runs in its terminal as running', () => {
    const mine = view({ kind: 'interactive', id: null, sessionId: 'sid-mine', name: 'mine', cwd: `${HOME}/Documents/ada-labs` }, null);
    const refused = { id: 'd0a1b2c3', name: 'mine', cwd: `${HOME}/Documents/ada-labs`, sessionId: 'sid-mine', detail: 'EPERM', at: 1 };
    const [need] = state([mine], { ...none, refused: [refused] });
    assert.ok(need?.kind === 'folder-access');
    assert.deepEqual([need.sessions[0]!.refusedStart, need.sessions[0]!.running], [true, true]);
  });

  it('shows nothing when nothing is blocked, or the check passed', () => {
    assert.deepEqual(state([], none), []);
    assert.deepEqual(state([], { ...none, probe: { version: '2.1.322', folder: `${HOME}/Documents/ada-labs`, at: 1, ok: true, detail: '' } }), []);
    assert.deepEqual(state([], null), []);
  });
});
