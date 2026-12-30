// Which actions only the person at the page may take, read from the real action table in src/main.ts
// (test/capture-actions.ts stands in for the server, so nothing starts). Dropping pageOnly from one of
// them, or adding an action without deciding, fails here: an action is open to every session unless it
// says otherwise.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const CAPTURE = fileURLToPath(new URL('./capture-actions.ts', import.meta.url));

/** Refused to the CLI, and so to every session. */
const PAGE_ONLY = [
  'access.openNotifications',
  'access.openSettings',
  'access.retry',
  'agents.hide',
  'agents.remove',
  'agents.restore',
  'agents.turnOff',
  'agents.turnOn',
  'agents.unhide',
  'cleanup.confirm',
  'cleanup.confirmArchive',
  'decisions.clear',
  'decisions.confirm',
  'decisions.confirmAll',
  'decisions.edit',
  'decisions.pin',
  'decisions.undoClear',
  'decisions.undoConfirmAll',
  'fleet.reloadPlugins',
  'folders.choose',
  'guardrails.approve',
  'guardrails.promote',
  'guardrails.undo',
  'guide.count',
  'guide.findings',
  'guide.finish',
  'guide.folders',
  'guide.tour',
  'limits.continue',
  'limits.resume',
  'login.set',
  'modules.approve',
  'modules.connect',
  'notify.test',
  'orchestrator.handoff',
  'orchestrator.open',
  'queue.cancel',
  'queue.editBegin',
  'queue.editCancel',
  'queue.editSave',
  'repos.hide',
  'repos.show',
  'reviews.lawCheck',
  'reviews.seen',
  'sessions.remove',
  'sessions.restart',
  'sessions.stopAll',
  'sessions.takeOver',
  'settings.pace',
  'settings.update',
  'setup.apply',
  'setup.plan',
  'setup.undo',
  'tabs.dismissUnreadable',
  'tasks.clearFinished',
  'tasks.specAccept',
  'terminals.close',
  'terminals.open',
  'trust.grant',
  'updates.apply',
  'updates.noticeSeen',
  'updates.rebuildApp',
  'updates.restart',
];

/** Open to sessions through the CLI; each one limits callers itself where it has to (see README). */
const FOR_SESSIONS = [
  'agents.matrix',
  'anchor.get',
  // The orchestrator only (src/actions/autoMerge.ts): a worker and the CLI outside any session are refused.
  'automerge.enable',
  'automerge.list',
  'checkup.run',
  // The orchestrator with the person's words from the chat; a worker and the CLI outside any session are refused.
  'config.acknowledge',
  'decisions.add',
  'decisions.confirmReply',
  'decisions.retire',
  'findings.closed',
  'findings.read',
  'findings.setStatus',
  'guardrails.add',
  'guardrails.demote',
  'guardrails.retire',
  'ideas.add',
  'ideas.drop',
  'ideas.move',
  'ideas.plan',
  'orchestrator.ready',
  'reviews.read',
  'reviews.start',
  'sessions.askPerson',
  'sessions.model',
  'sessions.read',
  'sessions.send',
  'sessions.start',
  'sessions.stop',
  'sessions.waitingOn',
  'sessions.wake',
  'tasks.accept',
  'tasks.ack',
  'tasks.add',
  'tasks.details',
  'tasks.done',
  'tasks.drop',
  'tasks.edit',
  'tasks.move',
  'tasks.new',
  'tasks.spec',
  'tasks.specAcceptChat',
  'tasks.start',
  'updates.check',
];

/** src/main.ts's actions as name → pageOnly, from a scratch home so no file of yours is read. */
async function actionTable(): Promise<Record<string, string | null>> {
  const home = await mkdtemp(path.join(tmpdir(), 'bulbboard-actions-'));
  try {
    return await new Promise((resolve, reject) =>
      execFile(
        process.execPath,
        ['--import', CAPTURE, MAIN],
        {
          env: {
            PATH: '/usr/bin:/bin',
            HOME: home,
            BULBBOARD_HOME: path.join(home, 'bulbboard'),
            BULBBOARD_TOKEN: 'test-token-0123456789',
          },
          timeout: 60_000,
        },
        (err, stdout, stderr) => {
          if (err) return reject(new Error(`${err.message}\n${stderr}`));
          resolve(JSON.parse(stdout) as Record<string, string | null>);
        },
      ),
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

describe('page-only actions', () => {
  it('pins which actions only the page may take, and which sessions may', async () => {
    const table = await actionTable();
    const names = Object.keys(table);
    const pageOnly = names.filter((name) => table[name] !== null).sort();
    const forSessions = names.filter((name) => table[name] === null).sort();

    const unlisted = names.filter((name) => !PAGE_ONLY.includes(name) && !FOR_SESSIONS.includes(name));
    assert.deepEqual(unlisted, [], 'a new action: decide whether sessions may take it, then list it in PAGE_ONLY or FOR_SESSIONS');
    assert.deepEqual(pageOnly, PAGE_ONLY, 'an action lost or gained pageOnly');
    assert.deepEqual(forSessions, FOR_SESSIONS);
    for (const name of PAGE_ONLY) {
      assert.match(table[name]!, /^[a-z]/, `${name}: pageOnly ends "Only <you> can …", so it starts with a verb`);
    }
  });
});
