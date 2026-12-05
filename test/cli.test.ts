// The CLI tests: module verbs, the agent and skill matrix, sessions, starting and sending.
// bin/bulbboard.mjs runs as a real process against the fake server of test/cli-fake.ts. The cli*.test.ts files
// run side by side, each against a fake server of its own; none depends on another.
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { accepting, cli, fake, posted, resetFake, session, startFake, stopFake } from './cli-fake.ts';
import { scratch } from './helpers.ts';

before(startFake);
after(stopFake);

/** Every field of the fake as it is at the start, before any test has set one. */
const INITIAL = structuredClone(fake);

describe('bulbboard CLI', () => {
  // One fake server for every test of this file: resetFake puts back what a test set, so none depends on
  // another's order or leftovers, and a failed test does not leave its state behind.
  beforeEach(resetFake);

  it('resetFake puts back every field of the fake, and empties what the server recorded', () => {
    // The address is the server's own, not a test's: it stays.
    for (const key of Object.keys(fake)) if (key !== 'url') (fake as Record<string, unknown>)[key] = 'left by a test';
    accepting.add('worker');
    posted.push({ path: '/x', body: {}, headers: {} });
    resetFake();
    assert.deepEqual({ ...fake, url: '' }, { ...INITIAL, url: '' });
    assert.equal(accepting.size, 0);
    assert.equal(posted.length, 0);
  });

  it('runs a module’s verb with its words and options, lists its verbs, and calls an unknown name unknown', async () => {
    const added = await cli(['tally', 'add', 'oat', 'milk', '--count', '2', '--urgent', '--note=two words', '--', '--literal']);
    assert.equal(added.code, 0, added.stderr);
    assert.equal(added.stdout, 'Counted.]52;c;cGF3bmVk\nmilk[2J\neggs\n', 'no escape, bell, carriage return or direction mark reaches the terminal');
    assert.deepEqual(posted.at(-1)?.path, '/api/actions/tally.add');
    assert.deepEqual(posted.at(-1)?.body, { args: ['oat', 'milk', '--literal'], options: { count: '2', urgent: true, note: 'two words' } });
    const help = await cli(['tally']);
    assert.equal(help.code, 0);
    assert.equal(help.stdout, 'The module tally:\n\n  tally add  <text>  count one more item[8m\n  tally clear  (on the page only)\n');
    const wrong = await cli(['tally', 'nope']);
    assert.equal(wrong.code, 2);
    assert.match(wrong.stderr, /The module tally has no verb "nope"\./);
    const unknown = await cli(['nothing']);
    assert.equal(unknown.code, 2);
    assert.match(unknown.stderr, /^Unknown command "nothing"\./);
    const odd = await cli(['Not-A-Module']);
    assert.equal(odd.code, 2);
    assert.match(odd.stderr, /^Unknown command "Not-A-Module"\./);
  });

  it('prints the agent matrix as text: a row per agent, a column per repo, a dash where it is not available', async () => {
    posted.length = 0;
    const { code, stdout } = await cli(['agents']);
    assert.equal(code, 0);
    assert.equal(posted.at(-1)?.path, '/api/actions/agents.matrix');
    const lines = stdout.split('\n');
    assert.match(lines[0]!, /^Agents used in the last 30 days/);
    assert.match(lines.find((l) => l.startsWith('AGENT'))!, /^AGENT\s+FROM\s+Orchestrator\s+app\s+USES\s+LAST USED\s+RESPONSIBLE FOR$/);
    assert.match(lines.find((l) => l.startsWith('Explore'))!, /^Explore\s+built in\s+3\s+0\s+3\s+2d ago\s+Explore does things\.$/);
    assert.match(lines.find((l) => l.startsWith('council'))!, /^council\s+project app\s+—\s+0\s+0\s+never\s+council does things\.$/);
    assert.match(stdout, /4 transcripts, 1 read \(2\.0 MB\) in 12 ms\./);
  });

  it('prints the skill matrix, only the used rows with --used, and model and tools with --details', async () => {
    const skills = await cli(['skills']);
    assert.match(skills.stdout, /^Skills used in the last 30 days/);
    assert.match(skills.stdout, /bulbboard-park-finding\s+user\s+0\s+5\s+5/);
    const used = await cli(['agents', '--used']);
    assert.ok(used.stdout.includes('Explore') && !used.stdout.includes('council'));
    const details = await cli(['agents', '--details']);
    assert.match(details.stdout, /Explore\s+built in\s+haiku\s+Read\s+3/);
  });

  it('refuses an unknown option and a stray word', async () => {
    assert.equal((await cli(['agents', '--bogus'])).code, 2);
    const stray = await cli(['skills', 'extra']);
    assert.equal(stray.code, 2);
    assert.match(stray.stderr, /takes no argument/);
  });

  it('lists agents and skills in its usage', async () => {
    const { stdout } = await cli(['help']);
    assert.match(stdout, /^  agents\b/m);
    assert.match(stdout, /^  skills\b/m);
  });

  it('says in its usage that a review takes any language tag, not only en or pl, and the docs say the same', async () => {
    const { stdout } = await cli(['help']);
    assert.match(stdout, /--lang <tag, e\.g\. pl or pt-BR>/);
    assert.doesNotMatch(stdout, /--lang en\|pl/);
    const docs = (await import('node:fs')).readFileSync(new URL('../docs/review.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
    assert.match(docs, /\| `--lang TAG` \| \| your Preferred language \| a BCP 47 tag such as `pl` or `pt-BR`/);
    assert.doesNotMatch(docs, /report language|pl or en/i, 'no second language setting in the review docs');
  });

  it('lists sessions as a table, names with spaces kept whole', async () => {
    fake.script = [[session({ name: 'bg resume' }), session({ name: 'other', id: 'bbbb2222', activity: 'busy', contextTokens: null })]];
    const { code, stdout } = await cli(['sessions']);
    assert.equal(code, 0);
    const lines = stdout.trim().split('\n');
    assert.match(lines[0]!, /^NAME\s+ID\s+ACTIVITY\s+KIND\s+REPO\s+CONTEXT\s+AGENTS\s+TOKENS$/);
    assert.match(lines[1]!, /^bg resume\s+aaaa1111\s+idle\s+background\s+app\s+120k\s+-$/);
    assert.match(lines[2]!, /^other\s+bbbb2222\s+working\s+background\s+app\s+-\s+-$/);
  });

  it('shows the subagents and background shells a session runs in an AGENTS column, a dash for none', async () => {
    fake.script = [[
      session({ name: 'busy', activity: 'busy', agents: 2, shells: 1, workWords: '2 agents · 1 shell' }),
      session({ name: 'shelly', id: 'bbbb2222', activity: 'busy', agents: 0, shells: 2, workWords: '2 shells' }),
      session({ name: 'quiet', id: 'cccc3333', agents: 0, shells: 0, workWords: '' }),
    ]];
    const lines = (await cli(['sessions'])).stdout.trim().split('\n');
    assert.match(lines[1]!, /^busy\s+aaaa1111\s+working\s+background\s+app\s+120k\s+2 agents · 1 shell$/);
    assert.match(lines[2]!, /^shelly\s+bbbb2222\s+working\s+background\s+app\s+120k\s+2 shells$/);
    assert.match(lines[3]!, /^quiet\s+cccc3333\s+idle\s+background\s+app\s+120k\s+-$/);
  });

  it('shows the new tokens of a session, its model and its signs, and says unknown where no transcript was read', async () => {
    const usage = (newTokens: number, signals: string[]) => ({ newTokens, model: 'opus-5-5', context: 120_400, today: newTokens, signals });
    fake.script = [[
      session({ name: 'hog', usage: usage(1_240_000, ['above-average', 'large-context']) }),
      session({ name: 'calm', id: 'bbbb2222', usage: usage(8_400, []) }),
      session({ name: 'long', id: 'cccc3333', usage: usage(950, ['long-output']) }),
      session({ name: 'fresh', id: 'dddd4444', usage: null }),
    ]];
    const { stdout } = await cli(['sessions']);
    const lines = stdout.trim().split('\n');
    assert.match(lines[1]!, /\s1\.2M new · opus · above 3× average, large context$/);
    assert.match(lines[2]!, /\s8\.4k new · opus$/);
    assert.match(lines[3]!, /\s950 new · opus · long output$/);
    assert.match(lines[4]!, /\sunknown$/);
  });

  it('says first why the list is empty when Claude Code cannot be started', async () => {
    fake.script = [[]];
    fake.problem = 'Claude Code cannot be started: spawn claude ENOENT. It may be updating itself; Bulbboard tries again by itself.';
    try {
      const { code, stdout } = await cli(['sessions']);
      assert.equal(code, 0);
      assert.equal(stdout.trim().split('\n')[0], fake.problem);
      assert.match(stdout, /No sessions\./);
    } finally {
      fake.problem = null;
    }
  });

  it('lists a queued start with why it waits, and ends with the room there is now', async () => {
    const why = 'The Mac is busy: load 11.0 on 12 cores.';
    fake.script = [[session({}), session({ name: 'app-fix', id: null as unknown as string, live: false, activity: 'queued', startedAt: null, contextTokens: null, queued: { since: 1, why, kind: 'start' } })]];
    fake.room = { used: 1, max: 6, free: 0, full: why, mac: 'load 11.0 on 12 cores, 40% of memory free' };
    try {
      const { code, stdout } = await cli(['sessions']);
      assert.equal(code, 0);
      const lines = stdout.trim().split('\n');
      assert.match(lines[2]!, /^app-fix\s+-\s+queued: The Mac is busy: load 11\.0 on 12 cores\.\s+background\s+app\s+-\s+-$/);
      assert.equal(lines.at(-1), 'Room: none now, 1 of 6 background sessions in use. The Mac is busy: load 11.0 on 12 cores. Starts wait in the queue.');
      fake.room = { used: 2, max: 6, free: 3, full: null, mac: 'load 2.0 on 12 cores, 63% of memory free' };
      const roomy = await cli(['sessions']);
      assert.equal(roomy.stdout.trim().split('\n').at(-1), 'Room: 3 more may start now, 2 of 6 background sessions in use. The Mac: load 2.0 on 12 cores, 63% of memory free.');
    } finally {
      fake.room = undefined;
    }
  });

  it('waits through the start queue: a queued name is not settled, and wins over a stopped run of the same name', async () => {
    const queued = session({ live: false, activity: 'queued', startedAt: null, id: null as unknown as string, queued: { since: 1, why: 'The Mac is busy.', kind: 'wake' } });
    const stopped = session({ live: false, activity: 'stopped', startedAt: 5 });
    fake.script = [[stopped, queued], [stopped, queued], [stopped, queued], [session({ activity: 'busy', startedAt: 9 })], [session({ startedAt: 9 })], [session({ startedAt: 9 })]];
    const { code, stdout } = await cli(['wait', 'worker']);
    assert.equal(code, 0);
    assert.equal(stdout.trim(), 'worker: idle');
  });

  it('waits for a finished review whose session was stopped: settled, exit 0, by session name or review id', async () => {
    const review = { id: '2026-11-14-demo', status: 'done', session: { name: 'review-demo', id: 'rrrr1111', live: false }, result: { verdict: 'accept' }, report: '/r/2026-11-14-demo/report.md' };
    fake.state = { reviews: { dir: '/r', items: [review] } };
    // Gone from the session list altogether, and listed as stopped.
    for (const list of [[], [session({ name: 'review-demo', live: false, activity: 'stopped' })]]) {
      fake.script = [list];
      for (const word of ['review-demo', '2026-11-14-demo']) {
        const { code, stdout } = await cli(['wait', word]);
        assert.equal(code, 0, `${word}: ${stdout}`);
        assert.match(stdout, /review finished, accept; report: \/r\/2026-11-14-demo\/report\.md|stopped/);
      }
    }
    // A review that is not done is no finished one: still an unknown name.
    fake.state = { reviews: { dir: '/r', items: [{ ...review, status: 'failed' }] } };
    fake.script = [[]];
    assert.equal((await cli(['wait', 'review-demo'])).code, 2);
  });

  it('says so when a queued start could not start, instead of calling the name unknown', async () => {
    fake.script = [[]];
    fake.queueFailed = [{ name: 'app-fix', ok: false, message: 'Error: workspace not trusted.', at: 1 }];
    try {
      const { code, stderr } = await cli(['wait', 'app-fix']);
      assert.equal(code, 2);
      assert.equal(stderr.trim(), 'app-fix was queued but could not start: Error: workspace not trusted.');
    } finally {
      fake.queueFailed = [];
    }
  });

  it('times out naming queued sessions apart from working ones', async () => {
    fake.script = [[session({ name: 'a', activity: 'busy' }), session({ name: 'b', id: null as unknown as string, live: false, activity: 'queued', startedAt: null, queued: { since: 1, why: 'x', kind: 'start' } })]];
    const { code, stderr } = await cli(['wait', 'a', 'b', '--timeout', '1'], { BULBBOARD_POLL_SECONDS: '1' });
    assert.equal(code, 1);
    assert.equal(stderr.trim(), 'Still working after 1 s: a; still queued: b');
  });

  it('sends --model and --effort of a start as given, so the Bulbboard settings can only fill what is missing', async () => {
    posted.length = 0;
    const { code } = await cli(['start', 'app', '--model', 'sonnet', '--effort', 'medium', '--', 'add', 'a', 'test']);
    assert.equal(code, 0);
    assert.deepEqual(posted[0]?.body, { repo: 'app', model: 'sonnet', effort: 'medium', prompt: 'add a test' });
    // --role goes to the action as it is; the server checks it and picks the Design agent model and effort.
    posted.length = 0;
    assert.equal((await cli(['start', 'app', '--role', 'design-principal', '--', 'redesign', 'Health'])).code, 0);
    assert.deepEqual(posted[0]?.body, { repo: 'app', role: 'design-principal', prompt: 'redesign Health' });
  });

  it('starts a session with the task after --, and names the calling session', async () => {
    posted.length = 0;
    const { code, stdout } = await cli(['start', 'app', '--model', 'opus', '--', '--fix', 'the', 'login'], { CLAUDE_CODE_SESSION_ID: 'sess-1' });
    assert.equal(code, 0);
    assert.match(stdout, /name: app-1\nid: abcd1234/);
    assert.equal(posted[0]?.path, '/api/actions/sessions.start');
    assert.deepEqual(posted[0]?.body, { repo: 'app', model: 'opus', prompt: '--fix the login' });
    assert.equal(posted[0]?.headers['x-bulbboard-session'], 'sess-1');
    assert.equal(posted[0]?.headers.origin, undefined);
  });

  it('prints the server refusal and exits 1', async () => {
    const { code, stderr } = await cli(['send', 'worker', 'hello']);
    assert.equal(code, 1);
    assert.equal(stderr.trim(), 'worker is working. Send it when it is idle.');
  });

  it('waits for two idle readings in a row, a newer run of a name winning over the stopped one', async () => {
    const old = session({ live: false, activity: 'stopped', startedAt: 1 });
    fake.script = [
      [old, session({ activity: 'busy', startedAt: 2 })],
      [old, session({ activity: 'idle', startedAt: 2 })],
      [old, session({ activity: 'busy', startedAt: 2 })],
      [old, session({ activity: 'idle', startedAt: 2 })],
      [old, session({ activity: 'idle', startedAt: 2 })],
    ];
    const { code, stdout } = await cli(['wait', 'worker']);
    assert.equal(code, 0);
    assert.equal(stdout.trim(), 'worker: idle');
    assert.equal(fake.script.length, 1, 'it read through the single idle reading between two busy ones');
  });

  it('sends and waits in one call: a refusal is named, the others still get the text and are waited for', async () => {
    posted.length = 0;
    accepting.clear();
    accepting.add('worker');
    fake.script = [[session({ activity: 'idle' }), session({ name: 'busy-one', id: 'bbbb2222', activity: 'busy' })]];
    const { code, stdout, stderr } = await cli(['send', 'worker', 'busy-one', '--wait', '--', 'run', 'the', 'tests']);
    accepting.clear();
    assert.equal(code, 4, 'a refusal exits 4, apart from the timeout (1)');
    assert.deepEqual(
      posted.map((p) => [p.path, p.body]),
      [
        ['/api/actions/sessions.send', { session: 'worker', text: 'run the tests' }],
        ['/api/actions/sessions.send', { session: 'busy-one', text: 'run the tests' }],
      ],
    );
    assert.equal(stdout.trim(), 'worker: sent\nbusy-one: not sent: worker is working. Send it when it is idle.\nworker: idle');
    assert.match(stderr, /Not sent to: busy-one/);
  });

  it('ask-person passes a worker\'s question on, as one action; without a worker and a question it says how', async () => {
    posted.length = 0;
    const sent = await cli(['ask-person', 'worker', 'Push', 'it', 'now?']);
    assert.equal(sent.code, 0, sent.stderr);
    assert.deepEqual(posted.map((p) => [p.path, p.body]), [['/api/actions/sessions.askPerson', { session: 'worker', question: 'Push it now?' }]]);
    for (const args of [['ask-person'], ['ask-person', 'worker']]) {
      const usage = await cli(args);
      assert.equal(usage.code, 2);
      assert.match(usage.stderr, /^Usage: bulbboard ask-person <worker> "<question for the user>"/);
    }
  });

  it('send --wait exits 3 naming a session whose screen asks something, before 4 for other refusals', async () => {
    accepting.clear();
    accepting.add('worker');
    fake.script = [[session({ activity: 'idle' }), session({ name: 'asker', id: 'cccc3333', activity: 'waiting' }), session({ name: 'busy-one', id: 'bbbb2222', activity: 'busy' })]];
    const both = await cli(['send', 'asker', 'busy-one', 'worker', '--wait', '--', 'go']);
    assert.equal(both.code, 3);
    assert.match(both.stderr, /Waiting on the user .*: asker/);
    assert.match(both.stdout, /^asker: not sent: /m);
    assert.match(both.stdout, /^worker: sent$/m, 'the others still get the text');

    const alone = await cli(['send', 'asker', '--wait', '--', 'go']);
    assert.equal(alone.code, 3);
    assert.match(alone.stderr, /Waiting on the user .*: asker/);

    const other = await cli(['send', 'busy-one', '--wait', '--', 'go']);
    accepting.clear();
    assert.equal(other.code, 4);
    assert.match(other.stderr, /Not sent to: busy-one/);
  });

  it('send --wait exits 0 when all took the text and settled, 3 when one waits on you, 2 for an unknown name', async () => {
    posted.length = 0;
    accepting.add('worker');
    fake.script = [[session({ activity: 'idle' })]];
    const ok = await cli(['send', 'worker', '--wait', '--', 'go']);
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal(ok.stdout.trim(), 'worker: sent\nworker: idle');

    fake.script = [[session({ activity: 'waiting' })]];
    const asked = await cli(['send', 'worker', '--wait', '--', 'go']);
    assert.equal(asked.code, 3);
    assert.match(asked.stderr, /Waiting on the user .*: worker/);

    posted.length = 0;
    const ghost = await cli(['send', 'worker', 'ghost', '--wait', '--', 'go']);
    accepting.clear();
    assert.equal(ghost.code, 2);
    assert.deepEqual(posted, [], 'nothing is sent when a name is unknown');
    assert.equal((await cli(['send', 'worker', '--wait'])).code, 2, 'no text');
    assert.equal((await cli(['send', 'worker', '--wait', '--timeout', 'soon', '--', 'go'])).code, 2);
  });

  // A message of many lines goes through a file: no shell quoting, the text as it is (a "$(cat file)" of 17 lines was typed as a folded paste).
  it('send --file sends the text of a file as it is, with and without --wait, and refuses a missing or empty file or two texts', async () => {
    const dir = scratch(null, 'send-file');
    const message = path.join(dir, 'message.txt');
    const text = 'Fix 1: the guard.\n\n  - keep the indent\n"quotes" and $HOME stay\n';
    writeFileSync(message, text);
    writeFileSync(path.join(dir, 'empty.txt'), ' \n');
    accepting.add('worker');
    fake.script = [[session({ activity: 'idle' })]];
    posted.length = 0;
    const plain = await cli(['send', 'worker', '--file', message]);
    assert.equal(plain.code, 0, plain.stderr);
    const waited = await cli(['send', 'worker', '--wait', '--file', message]);
    assert.equal(waited.code, 0, waited.stderr);
    assert.equal(waited.stdout.trim(), 'worker: sent\nworker: idle');
    assert.deepEqual(posted.map((p) => [p.path, p.body]), [['/api/actions/sessions.send', { session: 'worker', text }], ['/api/actions/sessions.send', { session: 'worker', text }]]);

    posted.length = 0;
    const refused: Array<[string[], RegExp]> = [
      [['send', 'worker', '--file', path.join(dir, 'missing.txt')], /Cannot read .*missing\.txt/],
      [['send', 'worker', '--file', path.join(dir, 'empty.txt')], /empty\.txt is empty/],
      [['send', 'worker', '--wait', '--file', path.join(dir, 'empty.txt')], /empty\.txt is empty/],
      [['send', 'worker', '--wait', '--file', message, '--', 'and this'], /^Usage: bulbboard send <session>\.\.\. --wait/],
      [['send', 'worker', 'extra', '--file', message], /^Usage: bulbboard send <session> --file <path>/],
    ];
    for (const [args, message] of refused) {
      const answer = await cli(args);
      assert.equal(answer.code, 2, args.join(' '));
      assert.match(answer.stderr, message, args.join(' '));
    }
    accepting.clear();
    assert.deepEqual(posted, [], 'nothing was sent');
  });

  it('exits 3 when a session waits on you, 2 for an unknown name, 1 on timeout', async () => {
    fake.script = [[session({ activity: 'waiting' })]];
    const waiting = await cli(['wait', 'worker']);
    assert.equal(waiting.code, 3);
    assert.match(waiting.stderr, /Waiting on the user .*: worker/);

    assert.equal((await cli(['wait', 'ghost'])).code, 2);
    assert.equal((await cli(['wait', 'worker', '--timeout', 'soon'])).code, 2);

    fake.script = [[session({ activity: 'busy' })]];
    const timeout = await cli(['wait', 'worker', '--timeout', '1'], { BULBBOARD_POLL_SECONDS: '0.2' });
    assert.equal(timeout.code, 1);
    assert.match(timeout.stderr, /Still working after 1 s: worker/);
  });

  // 2026-11-13 ~23:30: two waits ended at once with "No session called …" for sessions that were working.
  // Right after a restart the server answers before its first read of the session list.
});
