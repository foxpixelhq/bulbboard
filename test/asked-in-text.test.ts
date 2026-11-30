import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SessionControl } from '../src/control.ts';
import { type JobState, parseJobState, readJob } from '../src/macAccess.ts';
import { menuBarView } from '../src/menubar.ts';
import { dialogOpen, parseAgents, waitingForText } from '../src/parsers/agents.ts';
import type { Runner } from '../src/run.ts';
import { promptState } from '../src/screen.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { type SessionView, type StateInputs, apiSession, buildState, jobFileMatters, sessionView } from '../src/state.ts';
import { type ApiErrorStop, type ContextReading, type LimitHit, NO_READING, TranscriptReader, projectFolder } from '../src/transcripts.ts';
import { type FakePty, fakePtys, result, scratch } from './helpers.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

// Recorded from Claude Code 2.1.322: two background sessions, one whose reply ended on a question in
// its text (the input field free below it), one with a permission prompt open. `claude agents --json`
// reports both as state "blocked"; only the dialog has status "waiting" and `waitingFor`.
const [asking, dialog] = parseAgents(fixture('claude-agents.waiting.recorded.json')).sessions as [SessionView, SessionView];
const CONTEXT: ContextReading = { model: 'claude-haiku-5-5', effort: null, tokens: 9000, at: 1 };
const LIMIT: LimitHit = { text: "You've hit your 5-hour limit", window: 'five_hour', resetsAt: null, at: 1 };
const SLEPT: ApiErrorStop = { text: 'API Error: Your computer went to sleep mid-response.', error: 'server_error', at: 1 };
const replied = (s: SessionView) => sessionView(s, { context: CONTEXT, limit: null, apiError: null }, null);

const ESC = '\x1b';
/** The input field of claude-logs.hint.synthetic.txt: the grey suggestion, its first letter under the cursor. */
const HINT_FIELD = `${ESC}[2m❯${ESC}[22m ${ESC}[7md${ESC}[27m${ESC}[2mure, merge the changes and close the task${ESC}[22m`;
const hintScreen = (field: string) => fixture('claude-logs.hint.synthetic.txt').replace(HINT_FIELD, field);
/** The field after a long paste: Claude Code folds it into a chip and the text waits for Enter. */
const FOLDED = '❯ [Pasted text #1 +13 lines]';
/** The free field, the cursor in it. */
const EMPTY = `${ESC}[2m❯${ESC}[22m ${ESC}[7m ${ESC}[27m`;

describe('claude agents --json after a reply that asks, and with a dialog open', () => {
  it('reads both as waiting, and keeps waitingFor, which only the dialog has', () => {
    assert.deepEqual(
      [asking, dialog].map((s) => [s.name, s.status, s.state, s.waitingFor, s.activity]),
      [
        ['fixture-ada-ask', 'idle', 'blocked', null, 'waiting'],
        ['fixture-ada-perm', 'waiting', 'blocked', 'permission prompt', 'waiting'],
      ],
    );
  });

  it('marks only the session that asked in its reply as asked; it still waits for you', () => {
    assert.deepEqual([replied(asking).activity, replied(asking).asked], ['waiting', true]);
    assert.deepEqual([replied(dialog).activity, replied(dialog).asked], ['waiting', false]);
    const never = sessionView(asking, { context: null, limit: null, apiError: null }, null);
    assert.deepEqual([never.fresh, never.asked], [true, false], 'one that never replied waits for its first task');
    assert.equal(sessionView(asking, { context: CONTEXT, limit: LIMIT, apiError: null }, null).asked, false, 'stopped at the plan limit');
    assert.equal(sessionView(asking, { context: CONTEXT, limit: null, apiError: SLEPT }, null).asked, false, 'stopped on an API error');
  });

  // Claude Code calls a session "blocked" also after "Waiting for step 2." while a shell it started still runs;
  // bulbboard wait exited 3 "asked a question" on it, and Calls for you listed it, with nothing to answer.
  it('is not asked after a reply that asks nothing while a command it started still runs, and is when the reply asks', () => {
    const shell = (fields: Record<string, unknown> = {}) => parseJobState('f4a2e6b8', JSON.stringify({ state: 'blocked', tempo: 'idle', inFlight: { tasks: 1, kinds: ['local_bash'] }, ...fields }));
    const cases: Array<[string, boolean | undefined, JobState | null, { activity: string; asked: boolean; inBackground: string | null }]> = [
      ['no question, a shell runs', false, shell(), { activity: 'idle', asked: false, inBackground: 'a shell command' }],
      ['a question, a shell runs', true, shell(), { activity: 'waiting', asked: true, inBackground: null }],
      ['no question, nothing runs', false, shell({ inFlight: { tasks: 0, kinds: [] } }), { activity: 'waiting', asked: true, inBackground: null }],
      ['no question, the model answers again', false, shell({ tempo: 'active' }), { activity: 'waiting', asked: true, inBackground: null }],
      ['no question, no job file', false, null, { activity: 'waiting', asked: true, inBackground: null }],
    ];
    for (const [name, openQuestion, job, expected] of cases) {
      const view = sessionView(asking, { context: CONTEXT, limit: null, apiError: null, openQuestion }, null, job);
      assert.deepEqual({ activity: view.activity, asked: view.asked, inBackground: view.inBackground }, expected, name);
      // What bulbboard wait reads (apiSession), and Calls for you with the menu bar's count of what blocks.
      const api = apiSession(view, { name: view.name, repo: null });
      assert.deepEqual([api.activity, api.asked], [expected.activity, expected.asked], `${name}: the API`);
      const need = buildState(inputs([view])).needsYou.filter((n) => n.weight === 'blocking');
      assert.equal(need.length, expected.asked ? 1 : 0, `${name}: Calls for you`);
      const bar = menuBarView({ sessions: [view], isOrchestrator: () => false, repoOf: () => null, stale: null, loginItem: null, startsAtLogin: false, endingTabs: 0 });
      assert.equal(bar.waiting.length, expected.asked ? 1 : 0, `${name}: the menu bar`);
    }
  });

  it('reads the last line of the reply it stopped on from the transcript, for the notice to the orchestrator', async (t) => {
    const projects = scratch(t, 'last-line');
    mkdirSync(path.join(projects, projectFolder(asking.cwd)), { recursive: true });
    const reply = { type: 'assistant', timestamp: '2026-11-27T12:00:00Z', message: { role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Rebase is next.\nWaiting for the go-ahead to rebase.' }], usage: { input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 0 } } };
    writeFileSync(path.join(projects, projectFolder(asking.cwd), `${asking.sessionId}.jsonl`), `${JSON.stringify(reply)}\n`);
    const read = await new TranscriptReader(projects).read(asking.sessionId, asking.cwd);
    assert.equal(read.lastLine, 'Waiting for the go-ahead to rebase.');
    assert.equal(sessionView(asking, read, null).lastLine, 'Waiting for the go-ahead to rebase.');
  });

  it('lists both in Calls for you, the one that asked marked apart from the dialog', () => {
    const state = buildState(inputs([replied(asking), replied(dialog)]));
    assert.deepEqual(
      state.needsYou.map((n) => n.kind === 'waiting' && [n.name, n.asked]),
      [
        ['fixture-ada-ask', true],
        ['fixture-ada-perm', false],
      ],
    );
  });
});

describe('promptState', () => {
  it('reads the free input field below a reply that asks a question (recorded)', async () => {
    assert.equal(await promptState(fixture('claude-logs.asked.recorded.txt')), 'input');
  });

  it('reads an open permission prompt as a question (recorded)', async () => {
    assert.equal(await promptState(fixture('claude-logs.permission.recorded.txt')), 'question');
  });

  it('takes the grey suggestion in the field for neither typed text nor a question, and a question in the reply for no dialog', async () => {
    assert.equal(await promptState(fixture('claude-logs.hint.synthetic.txt')), 'input');
    const choiceLike = hintScreen(`${ESC}[2m❯${ESC}[22m ${ESC}[7m1${ESC}[27m${ESC}[2m. Do you want to proceed? (y/n)${ESC}[22m`);
    assert.equal(await promptState(choiceLike), 'input', 'a suggestion that reads like a choice');
    assert.equal(await promptState(hintScreen(`${ESC}[2m❯${ESC}[22m ${ESC}[7m ${ESC}[27m`)), 'input', 'an empty field, cursor shown');
    const grey = `❯ ${ESC}[38;2;153;153;153msure, merge${ESC}[39m`;
    assert.equal(await promptState(hintScreen(grey)), 'input', 'a suggestion drawn in grey instead of dim');
    assert.equal(await promptState(hintScreen(`❯ ${ESC}[90msure, merge${ESC}[39m`)), 'input', 'a suggestion in the palette grey');
    const twoLines = `${HINT_FIELD}\r\n  ${ESC}[2mand say what is left to do${ESC}[22m`;
    assert.equal(await promptState(hintScreen(twoLines)), 'input', 'a suggestion long enough to take two lines');
  });

  // After the session published an Artifact, Claude Code draws "· ⧉ <title>" right-aligned on the field's
  // first line ("❯", spaces, the chip). It is not typed text.
  it('takes the artifact chip on the field line for nothing typed, and typed text before it for a draft', async () => {
    const chip = `${' '.repeat(60)}· ⧉ proposals`;
    assert.equal(await promptState(hintScreen(`${ESC}[2m❯${ESC}[22m ${ESC}[7m ${ESC}[27m${chip}`)), 'input', 'an empty field with the chip');
    assert.equal(await promptState(hintScreen(`❯${chip}`)), 'input', 'the chip, no cursor cell');
    assert.equal(await promptState(fixture('claude-logs.artifact-chip.synthetic.txt')), 'input', 'the synthetic screen of an idle session with only the chip');
    assert.equal(await promptState(hintScreen(`${HINT_FIELD}${chip}`)), 'input', 'a suggestion with the chip');
    assert.equal(await promptState(hintScreen(`❯ sure, merge${chip}`)), 'draft', 'typed text with the chip');
    assert.equal(await promptState(hintScreen('❯ · ⧉ proposals')), 'draft', 'the same characters typed after one space');
  });

  // As Claude Code 2.1.322 draws it with prompt suggestions on: the suggestion is the whole text faint
  // (SGR 2) after "❯ ", no letter inverted; the terminal's own cursor rests on its first letter.
  it('reads a real prompt suggestion in the field as nothing typed (recorded)', async () => {
    assert.equal(await promptState(fixture('claude-logs.suggestion.recorded.txt')), 'input');
  });

  // `claude logs` replays only the tail of the session's output, and Claude Code redraws only the cells
  // that change: after a long turn the tail starts after the field's top rule was last drawn. The same
  // probe after a 90-second turn: no rule above "❯", the status lines below the field missing, the
  // suggestion "yes, run it again" faint.
  const TAIL = fixture('claude-logs.suggestion-tail.recorded.txt');
  const SUGGESTED = `${ESC}[2myes, run it again${ESC}[22m`;

  it('finds the field when the replay starts after its top rule was drawn (recorded)', async () => {
    assert.ok(TAIL.endsWith(`${SUGGESTED}${ESC}[40;1H${ESC}[37;3H`), 'the fixture ends on the suggestion, the cursor parked in the field');
    assert.equal(await promptState(TAIL), 'input');
    assert.equal(await promptState(TAIL.replace(SUGGESTED, 'yes, run it again')), 'draft', 'the same text typed');
  });

  it('does not take a "❯" line with no rule above for the field unless the cursor rests in it', async () => {
    assert.equal(await promptState(`${TAIL}${ESC}[5;3H`), 'unknown', 'the cursor parked elsewhere');
    // An earlier prompt in the conversation, a blank line above it, the field's rules not drawn at all.
    const history = `${ESC}[2J${ESC}[H⏺ Ready.\r\n\r\n❯ fix the login form\r\n\r\n⏺ Done. Push it?\r\n\r\n────────────\r\n  Opus 5.5${ESC}[3;3H`;
    assert.equal(await promptState(history), 'unknown', 'an old prompt with a reply between it and the rule');
  });

  // A screen as Claude Code 2.1.322 draws it after a two-minute turn ending on two questions in the text.
  // The session's terminal has 50 rows; Claude Code drew the field's two rules and the status line before
  // the replay starts, and redraws only cells that change, so the replay has no rule above "❯", none below
  // it and none of the status line. The cursor parks on the last row and then in the field (row 47, column 3) after every redraw.
  const ASKED_TAIL = fixture('claude-logs.asked-tail.recorded.txt');
  const SUGGESTION_DRAWN = `${ESC}[H\r${ESC}[2C${ESC}[46B${ESC}[2mrun it again${ESC}[22m${ESC}[50;1H${ESC}[47;3H`;

  it('finds the field when the replay has neither of its rules, the cursor resting in it (recorded)', async () => {
    assert.ok(ASKED_TAIL.includes(SUGGESTION_DRAWN), 'the recorded faint suggestion');
    assert.ok(ASKED_TAIL.endsWith(`${ESC}[50;1H${ESC}[47;3H`), 'the cursor parked in the field');
    assert.equal(await promptState(ASKED_TAIL), 'input', 'a suggestion in the field');
    assert.equal(await promptState(ASKED_TAIL.replace(SUGGESTION_DRAWN, '')), 'input', 'the field empty');
    const typed = SUGGESTION_DRAWN.replace(`${ESC}[2mrun it again${ESC}[22m`, 'run it again');
    assert.equal(await promptState(ASKED_TAIL.replace(SUGGESTION_DRAWN, typed)), 'draft', 'the same text typed');
  });

  it('without the rules, takes the "❯" line for the field only with the cursor in it, and not under a dialog', async () => {
    assert.equal(await promptState(`${ASKED_TAIL}${ESC}[20;3H`), 'unknown', 'the cursor parked elsewhere');
    const dialog = `${ESC}[49;1HDo you want to proceed?${ESC}[47;3H`;
    assert.equal(await promptState(`${ASKED_TAIL}${dialog}`), 'question', 'a dialog drawn below the field');
  });

  it('reads text typed into the field as a draft', async () => {
    assert.equal(await promptState(hintScreen(`❯ yes, push it${ESC}[7m ${ESC}[27m`)), 'draft');
    assert.equal(await promptState(hintScreen(`❯ ${ESC}[7my${ESC}[27mes, push it`)), 'draft', 'the cursor moved to its start');
    assert.equal(await promptState(hintScreen(`❯ yes, push it\r\n  and open the PR`)), 'draft', 'a draft of two lines');
    assert.equal(await promptState(hintScreen(FOLDED)), 'draft', 'a long paste Claude Code folded into a chip');
  });

  it('reads the earlier screens as before', async () => {
    const expected = {
      'claude-logs.recorded.txt': 'input',
      'claude-logs.limit-hit.synthetic.txt': 'input',
      'claude-logs.api-error.synthetic.txt': 'input',
      'claude-logs.permission.synthetic.txt': 'question',
      'claude-logs.question.synthetic.txt': 'question',
    };
    for (const [name, state] of Object.entries(expected)) assert.equal(await promptState(fixture(name)), state, name);
    assert.equal(await promptState('plain text, no prompt'), 'unknown');
  });
});

describe('send to a session that asked a question in its reply', () => {
  /** `screen` is what `claude logs` prints, or null when it fails. */
  function control(session: SessionView, screen: string | null, attach: (pty: FakePty) => void = (pty) => pty.emit('❯ ')) {
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      return screen === null ? result({ code: 1, stderr: 'no such session' }) : result({ stdout: screen });
    };
    const ptys = fakePtys(attach);
    const c = new SessionControl({
      run,
      spawnPty: ptys.spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => [session],
      isReserved: () => false,
      afterChange: () => {},
      typingTiming: { settleMs: 20, attachLimitMs: 500, finishLimitMs: 300 },
      atFirstPrompt: (s) => (s as SessionView).fresh === true,
      asked: (s) => (s as SessionView).asked === true,
    });
    return { control: c, calls, spawned: ptys.spawned };
  }

  /**
   * An attached session that shows the free field, folds the paste into a chip (FOLDED) and takes the
   * `enters`th Enter as the one that submits it (earlier ones are let pass, as Claude Code does behind a
   * paste); `screens` collects what it drew, the last one is what the field shows at the end.
   */
  function folding(enters: number, screens: string[]) {
    return (pty: FakePty) => {
      const draw = (screen: string) => {
        screens.push(screen);
        pty.emit(screen);
      };
      draw(hintScreen(EMPTY));
      const original = pty.write;
      let pressed = 0;
      pty.write = (d) => {
        original(d);
        if (d.startsWith(`${ESC}[200~`)) draw(hintScreen(FOLDED));
        else if (d === '\r' && ++pressed === enters) draw(hintScreen(EMPTY));
      };
    };
  }

  // A 17-line message to a worker stayed in the field as "[Pasted text #1 +13 lines]", unsent, while send said "Sent".
  it('presses Enter again while the text is folded in the field, and says not sent when it never leaves', async () => {
    const cases: Array<[number, number, boolean]> = [
      // the Enter that submits, Enters pressed, sent
      [1, 1, true],
      [2, 2, true],
      [4, 4, true],
      [Number.POSITIVE_INFINITY, 4, false],
    ];
    for (const [submitsAt, pressed, ok] of cases) {
      const screens: string[] = [];
      const { control: c, spawned } = control(replied(asking), fixture('claude-logs.asked.recorded.txt'), folding(submitsAt, screens));
      const outcome = await c.send('e5f6a7b8', 'a long\ntext');
      const label = `submitted by Enter ${submitsAt}`;
      assert.equal(outcome.ok, ok, label);
      assert.equal(spawned[0]?.writes.filter((w) => w === '\r').length, pressed, label);
      // The effect: a sent text is gone from the field; a not sent one says so and is still in it.
      assert.equal(await promptState(screens.at(-1)!), ok ? 'input' : 'draft', label);
      if (ok) assert.deepEqual(outcome, { ok: true, message: 'Sent to fixture-ada-ask.', id: 'e5f6a7b8' });
      else assert.match(!outcome.ok ? outcome.message : '', /^Not sent: the text is still in the input field of fixture-ada-ask after Enter was pressed 4 times\./);
    }
  });

  it('sends once its screen shows the free input field, a grey suggestion in it or not', async () => {
    const screens = [
      'claude-logs.asked.recorded.txt',
      'claude-logs.hint.synthetic.txt',
      'claude-logs.suggestion.recorded.txt',
      'claude-logs.suggestion-tail.recorded.txt',
      'claude-logs.asked-tail.recorded.txt',
    ];
    for (const screen of screens) {
      const { control: c, calls, spawned } = control(replied(asking), fixture(screen));
      assert.deepEqual(await c.send('e5f6a7b8', 'push it'), { ok: true, message: 'Sent to fixture-ada-ask.', id: 'e5f6a7b8' }, screen);
      assert.deepEqual(calls[0], ['claude', 'logs', 'e5f6a7b8'], 'the screen is read first');
      assert.deepEqual(spawned[0]?.writes, ['\x1b[200~push it\x1b[201~', '\r'], screen);
    }
  });

  it('refuses when the screen shows a question after all, text typed in the field, or nothing it knows', async () => {
    const cases: Array<[string | null, RegExp]> = [
      [fixture('claude-logs.permission.recorded.txt'), /^fixture-ada-ask shows a question or a permission prompt\. Answer it in its terminal\.$/],
      [hintScreen(`❯ yes, push it${ESC}[7m ${ESC}[27m`), /^fixture-ada-ask has unsent text in its input field\. Send or clear it in its terminal\.$/],
      [null, /^fixture-ada-ask asked a question in its reply, but its input field is not on the screen\. Open it to see what it shows\.$/],
    ];
    for (const [screen, message] of cases) {
      const { control: c, spawned } = control(replied(asking), screen);
      const refused = await c.send('e5f6a7b8', 'push it');
      assert.equal(!refused.ok && refused.code, 'busy');
      assert.match(!refused.ok ? refused.message : '', message);
      assert.equal(spawned.length, 0, 'nothing is typed');
    }
  });

  it('still refuses a session with a dialog open, without reading its screen', async () => {
    const { control: c, calls, spawned } = control(replied(dialog), fixture('claude-logs.asked.recorded.txt'));
    const refused = await c.send('f9a0b1c2', 'yes');
    assert.equal(!refused.ok && refused.code, 'busy');
    assert.match(!refused.ok ? refused.message : '', /^fixture-ada-perm is waiting for an answer from you: permission prompt on its screen\. Answer it in its terminal\.$/);
    assert.deepEqual(calls, []);
    assert.equal(spawned.length, 0);
  });
});

describe('switch the model of a session that asked a question in its reply', () => {
  /** `screen` is what `claude logs` prints; `claude --bg` prints a new id, a stopped process has ended. */
  function control(session: SessionView, screen: string) {
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      if (args[0] === 'logs') return result({ stdout: screen });
      if (args[0] === '--bg') return result({ stdout: 'backgrounded · 9f9f9f9f · fixture-ada-ask\n' });
      return result({});
    };
    const c = new SessionControl({
      run,
      spawnPty: fakePtys().spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => [session],
      isReserved: () => false,
      afterChange: () => {},
      atFirstPrompt: (s) => (s as SessionView).fresh === true,
      asked: (s) => (s as SessionView).asked === true,
      processes: { alive: () => false, terminate: () => {} },
    });
    return { control: c, calls };
  }

  it('stops it and resumes it on the new model once its screen shows the free input field, as send does', async () => {
    const { control: c, calls } = control(replied(asking), fixture('claude-logs.asked.recorded.txt'));
    const moved = await c.switchModel('e5f6a7b8', 'opus');
    assert.equal(moved.ok, true, moved.ok ? '' : moved.message);
    assert.deepEqual(
      calls.map((call) => call.slice(0, 3)),
      [
        ['claude', 'logs', 'e5f6a7b8'],
        ['claude', 'stop', 'e5f6a7b8'],
        ['claude', '--bg', '--resume'],
      ],
    );
  });

  it('refuses, stopping nothing, when its screen shows a question after all or text typed in the field', async () => {
    const cases: Array<[string, RegExp]> = [
      [fixture('claude-logs.permission.recorded.txt'), /^fixture-ada-ask shows a question or a permission prompt\. Answer it in its terminal\.$/],
      [hintScreen(`❯ yes, push it${ESC}[7m ${ESC}[27m`), /^fixture-ada-ask has unsent text in its input field\. Send or clear it in its terminal\.$/],
    ];
    for (const [screen, message] of cases) {
      const { control: c, calls } = control(replied(asking), screen);
      const refused = await c.switchModel('e5f6a7b8', 'opus');
      assert.equal(!refused.ok && refused.code, 'busy');
      assert.match(!refused.ok ? refused.message : '', message);
      assert.deepEqual(calls.map((call) => call[1]), ['logs'], 'nothing stopped, nothing started');
    }
  });

  it('still refuses a session with a dialog open', async () => {
    const { control: c, calls } = control(replied(dialog), fixture('claude-logs.asked.recorded.txt'));
    const refused = await c.switchModel('f9a0b1c2', 'opus');
    assert.equal(!refused.ok && refused.code, 'busy');
    assert.ok(!calls.some((call) => call[1] === 'stop' || call[1] === '--bg'), 'nothing stopped, nothing started');
  });
});
// A live test (Claude Code 2.1.326, auto mode): a worker started with a task whose first
// reply runs `git push`, which Bulbboard's ask rule (src/workerSettings.ts, OUTWARD) holds for a person.
// `claude agents --json` reports the open prompt as status "waiting", `waitingFor` "permission prompt",
// state "blocked" (seen again on a probe with an ask rule on a harmless echo). The transcript has the
// task and no reply: Claude Code writes the reply that calls the tool only once the tool has run, so
// while its permission prompt is open the session looks as if it never replied. The screen is the one
// captured then, paths made up; the transcript keeps the shape of that session's, its values made up.
describe('a permission prompt from an ask rule in the first reply', () => {
  const [pushing] = parseAgents(fixture('claude-agents.ask-rule.synthetic.json')).sessions as [SessionView];
  const SCREEN = fixture('claude-logs.ask-rule.synthetic.txt');
  /** The screen with the ask rule on another of OUTWARD's commands. */
  const askedFor = (rule: string, command: string) =>
    SCREEN.replace('Bash(git push:*)', `Bash(${rule}:*)`).replaceAll('git push /Users/ada/code/push-test.git HEAD:refs/heads/push-gate-test', command);
  const OTHER_RULES: Array<[string, string]> = [
    ['git merge', 'git merge worktree-fix'],
    ['gh pr create', 'gh pr create --fill'],
    ['gh pr merge', 'gh pr merge 12 --squash'],
  ];

  async function reading(t: { after(fn: () => void): void }) {
    const projects = scratch(t, 'ask-rule');
    const folder = path.join(projects, projectFolder(pushing.cwd));
    mkdirSync(folder);
    copyFileSync(new URL('./fixtures/transcript.ask-rule.synthetic.jsonl', import.meta.url), path.join(folder, `${pushing.sessionId}.jsonl`));
    return new TranscriptReader(projects).read(pushing.sessionId, pushing.cwd);
  }

  it('reads the transcript as one with its task and no reply yet', async (t) => {
    const read = await reading(t);
    assert.equal(read.context, null);
    assert.match(read.firstPrompt ?? '', /^Run exactly this one command: git push /);
  });

  it('counts it as waiting on you for a permission prompt, not as ready for a task', async (t) => {
    const view = sessionView(pushing, await reading(t), null);
    assert.deepEqual([view.activity, view.fresh, view.asked, view.waitingFor], ['waiting', false, false, 'permission prompt']);
    const row = apiSession(view, { name: view.name, repo: 'app' });
    assert.deepEqual([row.activity, row.fresh, row.asked, row.waitingFor], ['waiting', false, false, 'permission prompt'], 'what sessions and wait read');
    // The same for the ordinary permission prompt recorded on 2.1.322, opened by a first reply.
    const ordinary = sessionView(dialog, { context: null, limit: null, apiError: null }, null);
    assert.deepEqual([ordinary.fresh, ordinary.asked], [false, false], 'an ordinary permission prompt in the first reply');
    // A session at its input field that never replied (no dialog reported) still waits for its first task.
    assert.equal(sessionView(asking, { context: null, limit: null, apiError: null }, null).fresh, true);
  });

  it('lists it in Calls for you', async (t) => {
    const state = buildState(inputs([sessionView(pushing, await reading(t), null)]));
    assert.deepEqual(
      state.needsYou.map((n) => n.kind === 'waiting' && [n.name, n.fresh, n.asked]),
      [['fixture-ada-push-gate', false, false]],
    );
  });

  it('reads the captured screen, and the same prompt for the other ask rules, as a question', async () => {
    assert.equal(await promptState(SCREEN), 'question', 'git push');
    for (const [rule, command] of OTHER_RULES) {
      const screen = askedFor(rule, command);
      assert.ok(screen.includes(`Ask rule Bash(${rule}:*) overrides auto mode`) && screen.includes(command), rule);
      assert.equal(await promptState(screen), 'question', rule);
    }
  });

  /** A SessionControl over `view` whose `claude logs` prints `screen`; the calls it runs and the terminals it opens. */
  function control(view: SessionView, screen: string) {
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      return result({ stdout: screen });
    };
    const ptys = fakePtys((pty) => pty.emit('❯ '));
    const c = new SessionControl({
      run,
      spawnPty: ptys.spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => [view],
      isReserved: () => false,
      afterChange: () => {},
      typingTiming: { settleMs: 20, attachLimitMs: 500, finishLimitMs: 300 },
      atFirstPrompt: (s) => (s as SessionView).fresh === true,
      asked: (s) => (s as SessionView).asked === true,
    });
    return { c, calls, spawned: ptys.spawned };
  }
  const MISREAD = fixture('claude-logs.asked.recorded.txt');

  it('refuses text sent to it, without reading its screen, so a screen misread as free changes nothing', async (t) => {
    const view = sessionView(pushing, await reading(t), null);
    const screens = [SCREEN, ...OTHER_RULES.map(([rule, command]) => askedFor(rule, command)), MISREAD];
    for (const screen of screens) {
      const { c, calls, spawned } = control(view, screen);
      const refused = await c.send('7b38e2a1', '1');
      assert.equal(!refused.ok && refused.code, 'busy');
      assert.match(!refused.ok ? refused.message : '', /^fixture-ada-push-gate is waiting for an answer from you: permission prompt on its screen\. Answer it in its terminal\.$/);
      assert.deepEqual(calls, [], 'claude agents already says a dialog is open');
      assert.equal(spawned.length, 0, 'nothing is typed');
    }
  });

  // Health's Try again after macOS blocked a folder (src/actions/health.ts) sends with atPrompt, which lets
  // a waiting session through at its free input field; never with a dialog reported open.
  it('refuses it with atPrompt too, even when its screen reads as the free input field', async (t) => {
    const view = sessionView(pushing, await reading(t), null);
    assert.equal(await promptState(MISREAD), 'input', 'the screen a misreading would give');
    const { c, calls, spawned } = control(view, MISREAD);
    const refused = await c.send('7b38e2a1', 'try again', { atPrompt: true });
    assert.equal(!refused.ok && refused.code, 'busy');
    assert.match(!refused.ok ? refused.message : '', /permission prompt on its screen/);
    assert.deepEqual(calls, [], 'the screen is not read');
    assert.equal(spawned.length, 0, 'nothing is typed');
    // A session at its input field with no dialog still gets it there (mac-access.test.ts covers more).
    const atField = sessionView(asking, { context: null, limit: null, apiError: null }, null);
    const sent = control(atField, MISREAD);
    assert.equal((await sent.c.send('e5f6a7b8', 'try again', { atPrompt: true })).ok, true);
    assert.equal(sent.spawned.length, 1);
  });

  // Every way `claude agents --json` can say a dialog is open, as the parser reads it. Live on 2.1.322 and
  // 2.1.326 only status "waiting" with waitingFor was seen; the others are kept as a dialog in case.
  it('keeps a session out of ready for a task and out of asked for any dialog claude agents reports', () => {
    const shapes: Array<Record<string, unknown>> = [
      { status: 'waiting', waitingFor: 'permission prompt', state: 'blocked' },
      { status: 'Waiting', state: 'blocked' },
      { status: 'idle', waitingFor: 'dialog open', state: 'blocked' },
      // The other values the docs list for waitingFor (https://code.claude.com/docs/en/agent-view#list-sessions-as-json).
      { status: 'waiting', waitingFor: 'input needed', state: 'blocked' },
      { status: 'waiting', waitingFor: 'sandbox request', state: 'blocked' },
      { status: 'waiting', waitingFor: 'worker request', state: 'blocked' },
      { state: 'awaiting_permission' },
      { state: 'needs_input' },
      { status: 'idle', state: 'AWAITING_PERMISSION' },
      { status: 'needs_input', state: 'blocked' },
    ];
    for (const shape of shapes) {
      const [s] = parseAgents(JSON.stringify([{ pid: 1, id: 'aaaa1111', cwd: '/code/app', kind: 'background', sessionId: 'aaaa1111-0000-4000-8000-000000000000', ...shape }])).sessions;
      const label = JSON.stringify(shape);
      assert.equal(s!.activity, 'waiting', label);
      assert.equal(dialogOpen(s!), true, label);
      for (const context of [null, CONTEXT]) {
        const view = sessionView(s as SessionView, { context, limit: null, apiError: null }, null);
        assert.deepEqual([view.activity, view.fresh, view.asked], ['waiting', false, false], `${label}, ${context ? 'after a reply' : 'no reply'}`);
      }
    }
    assert.equal(dialogOpen(asking), false, 'blocked at its input field: no dialog');
  });

  // What the refusal of `send` names for each value of waitingFor the docs list; a newer value shows as printed.
  it('names what a dialog asks for in words, for each waitingFor value the docs list', async () => {
    const cases: Array<[string | null, string]> = [
      ['permission prompt', 'permission prompt'],
      ['input needed', 'a question or an input request from an MCP server'],
      ['sandbox request', 'a sandbox decision'],
      ['worker request', 'worker request'],
      ['dialog open', 'a dialog'],
      [null, 'a dialog'],
      ['something newer', 'something newer'],
    ];
    for (const [waitingFor, words] of cases) {
      assert.equal(waitingForText(waitingFor), words, String(waitingFor));
      const { c } = control(replied({ ...dialog, waitingFor }), MISREAD);
      const refused = await c.send('f9a0b1c2', 'yes');
      assert.equal(!refused.ok ? refused.message : '', `fixture-ada-perm is waiting for an answer from you: ${words} on its screen. Answer it in its terminal.`);
    }
  });

  // An interactive session has a status and no state (claude-agents.recorded.json). Waiting with no
  // dialog named (status "blocked", never seen) it waits in a terminal of its own: not ready for a task,
  // since Bulbboard sends only to background sessions.
  it('never counts an interactive session as ready for a task', () => {
    const [s] = parseAgents(JSON.stringify([{ pid: 1, cwd: '/code/app', kind: 'interactive', sessionId: 'bbbb2222-0000-4000-8000-000000000000', status: 'blocked' }])).sessions;
    assert.deepEqual([s!.activity, dialogOpen(s!)], ['waiting', false]);
    const view = sessionView(s as SessionView, { context: null, limit: null, apiError: null }, null);
    assert.deepEqual([view.activity, view.fresh, view.asked], ['waiting', false, false]);
  });
});

// Seen once: five workers sat on Claude Code's startup dialog ("New MCP server found in this project",
// the repo has a .mcp.json). `claude agents` listed them without a process id, so Bulbboard showed them
// stopped and Calls for you showed nothing; only their job file said what they waited for.
describe('a session stuck on a startup dialog, as its job file says', () => {
  const JOBS = new URL('./fixtures/jobs', import.meta.url).pathname;
  const [stuck] = parseAgents(fixture('claude-agents.startup-dialog.synthetic.json')).sessions as [SessionView];
  const job = async () => (await readJob(JOBS, 'a4b8c2d6'))!;
  const jobWith = (over: Record<string, unknown>): JobState => parseJobState('a4b8c2d6', JSON.stringify({ ...JSON.parse(fixture('jobs/a4b8c2d6/state.json')), ...over }))!;

  it('is waiting for you, not stopped, with the reason and its id', async () => {
    assert.deepEqual([stuck.activity, stuck.live], ['stopped', false], 'claude agents alone says stopped');
    assert.equal(jobFileMatters(stuck), true, 'a listing without a process is read against its job file');
    const view = sessionView(stuck, NO_READING, null, await job());
    assert.deepEqual([view.activity, view.live, view.waitingFor, view.needs, view.fresh, view.asked], ['waiting', true, 'startup dialog', 'open this session to continue setup', false, false]);
    assert.equal(dialogOpen(view), true, 'so send and wait treat it as a dialog');
    assert.equal(apiSession(view, { name: 'fixture-ada-mcp', repo: 'bulbboard' }).needs, 'open this session to continue setup', 'the CLI reads it from the API');
  });

  it('is in Calls for you with its reason and the id of its terminal', async () => {
    const state = buildState(inputs([sessionView(stuck, NO_READING, null, await job())]));
    assert.deepEqual(
      state.needsYou.map((n) => n.kind === 'waiting' && [n.name, n.id, n.needs, n.fresh, n.asked]),
      [['fixture-ada-mcp', 'a4b8c2d6', 'open this session to continue setup', false, false]],
    );
  });

  it('stays as claude agents lists it when the job file does not say it waits on a person', async () => {
    const cases: Array<[string, JobState | null]> = [
      ['no job file', null],
      ['no needs', jobWith({ needs: undefined })],
      ['a needs that is not the startup one', jobWith({ needs: 'sign in' })],
      ['the job ended', jobWith({ state: 'stopped' })],
    ];
    for (const [why, j] of cases) {
      const view = sessionView(stuck, NO_READING, null, j);
      assert.deepEqual([view.activity, view.live, view.needs ?? null], ['stopped', false, null], why);
    }
    const other = sessionView({ ...stuck, kind: 'interactive' }, NO_READING, null, await job());
    assert.equal(other.activity, 'stopped', 'a session in another terminal has no job file of this kind');
  });

  it('is refused by send with the dialog message, and nothing is typed', async () => {
    const view = sessionView(stuck, NO_READING, null, await job());
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      return result({ stdout: fixture('claude-logs.asked.recorded.txt') });
    };
    const ptys = fakePtys((pty) => pty.emit('❯ '));
    const spawned = ptys.spawned;
    const c = new SessionControl({
      run,
      spawnPty: ptys.spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => [view],
      isReserved: () => false,
      afterChange: () => {},
      typingTiming: { settleMs: 20, attachLimitMs: 500, finishLimitMs: 300 },
    });
    const refused = await c.send('a4b8c2d6', 'yes');
    assert.equal(!refused.ok && refused.code, 'busy');
    assert.match(!refused.ok ? refused.message : '', /^fixture-ada-mcp is waiting for an answer from you: a startup dialog \(for example an MCP server to approve\) on its screen\. Answer it in its terminal\.$/);
    assert.deepEqual(calls, [], 'its screen is not read');
    assert.equal(spawned.length, 0);
    assert.equal(waitingForText('startup dialog'), 'a startup dialog (for example an MCP server to approve)');
  });
});

function inputs(sessions: SessionView[]): StateInputs {
  const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
  return {
    roots: [],
    repos: snap([]),
    hiddenRepos: [],
    sessions: snap({ sessions, skipped: 0 }),
    mcp: snap({ servers: [], unparsed: [] }),
    findings: snap(null),
    tokensSource: snap(null),
    packages: {} as PackageChecker,
    orchestratorDir: '/home/dev/.config/bulbboard/orchestrator',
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
  } as StateInputs;
}
