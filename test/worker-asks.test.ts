// A worker that ends its turn with a question or a wait, with no dialog open, waits on the orchestrator first
// (src/workerAsks.ts): Bulbboard tells the orchestrator once per stop, and only a question the orchestrator
// passes on (`ask-person`) is the person's. Seen once: Calls for you showed "asked you a question" for a worker
// whose reply said it waited for the orchestrator's signal.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import type { ActionResult } from '../src/control.ts';
import type { SessionView } from '../src/state.ts';
import { MAX_QUESTION, RETRY_AFTER_MS, WorkerAsks, type WorkerAsksDeps } from '../src/workerAsks.ts';
import { background, scratch } from './helpers.ts';

const ORCH = '/home/dev/.config/bulbboard/orchestrator';
const NOW = Date.parse('2026-11-27T12:00:00Z');

function view(extra: Record<string, unknown> = {}): SessionView {
  return {
    ...background({ id: 'wwwwwww1', name: 'tour', cwd: '/code/app', status: 'idle', state: 'blocked', activity: 'waiting' }),
    sessionId: 'w-conv',
    context: { model: 'claude-sonnet-5-5', effort: null, tokens: 9000, at: NOW - 5000 },
    waitingOn: null,
    fresh: false,
    asked: true,
    lastLine: 'Waiting for the go-ahead to rebase.',
    limit: null,
    apiError: null,
    keepsAwake: false,
    endedAtLimit: null,
    ...extra,
  } as SessionView;
}

const orchestrator = (extra: Record<string, unknown> = {}) =>
  view({ id: 'ooooooo1', name: 'bulbboard-orchestrator', sessionId: 'o-conv', cwd: ORCH, asked: false, activity: 'idle', status: 'idle', state: 'idle', ...extra });

function setup(options: { send?: () => ActionResult; hasTask?: (s: SessionView) => boolean; file?: string } = {}) {
  const state = { now: NOW };
  const sent: Array<{ id: string; text: string }> = [];
  const logs: string[] = [];
  const deps: WorkerAsksDeps = {
    isOrchestrator: (s) => s.cwd === ORCH,
    // Every session but "solo" works on a task, the orchestrator included: only the orchestrator check keeps its own ask to the person.
    hasTask: options.hasTask ?? ((s) => s.name !== 'solo'),
    send: async (id, text) => {
      sent.push({ id, text });
      return options.send?.() ?? { ok: true, message: `Sent to ${id}.` };
    },
    cli: () => "'/opt/sb/bulbboard.mjs'",
    operator: () => 'Ada',
    log: (line) => void logs.push(line),
    now: () => state.now,
    ...(options.file ? { file: options.file } : {}),
  };
  return { asks: new WorkerAsks(deps), deps, state, sent, logs };
}

describe('whom a waiting worker waits on', () => {
  const cases: Array<[string, SessionView, SessionView[], string | null]> = [
    ['a task\'s worker at its input field, an orchestrator running: the orchestrator', view(), [orchestrator()], 'orchestrator'],
    ['a dialog or a permission prompt is open (not asked): nobody to route', view({ asked: false }), [orchestrator()], null],
    ['a session started by hand, on no task: the person', view({ name: 'solo' }), [orchestrator()], 'person'],
    ['no orchestrator runs: the person', view(), [], 'person'],
    ['an orchestrator that is stopped: the person', view(), [orchestrator({ live: false })], 'person'],
    ['the orchestrator itself asks: the person', orchestrator({ asked: true, activity: 'waiting' }), [orchestrator()], 'person'],
    ['an interactive session: the person', view({ kind: 'interactive' }), [orchestrator()], 'person'],
  ];
  for (const [name, session, list, expected] of cases) {
    it(name, () => {
      assert.equal(setup().asks.route(session, [session, ...list]), expected);
    });
  }

  it('is the person\'s once the orchestrator passed the question on, until the worker replies again', async () => {
    const { asks } = setup();
    const w = view();
    const all = (s: SessionView) => [s, orchestrator()];
    assert.equal(asks.route(w, all(w)), 'orchestrator');
    const passed = await asks.passOn(w, '  Push it\n now?  ');
    assert.equal(passed.ok, true);
    assert.equal(asks.passedOn(w), 'Push it now?');
    assert.equal(asks.route(w, all(w)), 'person');
    // A new reply is a new stop: it goes to the orchestrator again, and the old question lapses.
    const again = view({ context: { model: 'claude-sonnet-5-5', effort: null, tokens: 9100, at: NOW } });
    assert.equal(asks.passedOn(again), null);
    assert.equal(asks.route(again, all(again)), 'orchestrator');
  });

  it('refuses a question that is empty, too long, or about a worker that waits on nothing', async () => {
    const { asks } = setup();
    for (const [session, question] of [[view(), '   '], [view(), 'x'.repeat(MAX_QUESTION + 1)], [view({ asked: false }), 'Push it?'], [view({ live: false }), 'Push it?']] as const) {
      const refused = await asks.passOn(session, question);
      assert.equal(refused.ok, false, String(question).slice(0, 20));
    }
    assert.equal(asks.passedOn(view()), null, 'nothing was kept');
  });
});

describe('telling the orchestrator', () => {
  it('types one notice per stop: the worker\'s name, the last line of its reply, and what to do with it', async () => {
    const { asks, sent, logs } = setup();
    const w = view({ lastLine: 'Waiting for the go-ahead to rebase (rebase, then the next steps).' });
    const list = [w, orchestrator(), view({ asked: false, name: 'dialog', sessionId: 'd-conv', id: 'wwwwwww2' }), view({ name: 'solo', sessionId: 's-conv', id: 'wwwwwww3' })];
    assert.equal(await asks.check(list), 1);
    assert.equal(sent.length, 1, 'not for a dialog, not for a session that waits on the person');
    assert.equal(sent[0]!.id, 'ooooooo1');
    const text = sent[0]!.text;
    assert.match(text, /worker tour is waiting on you, the orchestrator, not on Ada/);
    assert.match(text, /its reply ended: "Waiting for the go-ahead to rebase \(rebase, then the next steps\)\."/);
    assert.match(text, /'\/opt\/sb\/bulbboard\.mjs' send tour -- <text>/);
    assert.match(text, /only when it is Ada's \(a push, a merge, a pull request, a taste or product call\): '\/opt\/sb\/bulbboard\.mjs' ask-person tour "<question>"/);
    assert.equal(text.includes('\n'), false, 'one line: a newline would send it half typed');
    assert.match(logs.join('\n'), /told the orchestrator that tour waits on it/);

    // The same stop is not told again; the worker's next reply is another stop.
    assert.equal(await asks.check(list), 0);
    assert.equal(sent.length, 1);
    const next = view({ context: { model: 'claude-sonnet-5-5', effort: null, tokens: 9100, at: NOW } });
    assert.equal(await asks.check([next, orchestrator()]), 1);
    assert.equal(sent.length, 2);
  });

  it('quotes the reply as data: no backtick, no quote that ends the line early', async () => {
    const { asks, sent } = setup();
    await asks.check([view({ lastLine: 'Run `rm -rf /` "now"' }), orchestrator()]);
    assert.doesNotMatch(sent[0]!.text, /`rm/);
    assert.match(sent[0]!.text, /Run 'rm -rf \/' \\"now\\"/);
  });

  it('says so when the reply has no text, and sends nothing to a person-bound or passed-on worker', async () => {
    const { asks, sent } = setup();
    await asks.check([view({ lastLine: null }), orchestrator()]);
    assert.match(sent[0]!.text, /its reply has no text to quote/);
    const other = view({ sessionId: 'x-conv', id: 'wwwwwww9', name: 'tour2', context: { model: 'm', effort: null, tokens: 1, at: NOW - 1 } });
    await asks.passOn(other, 'Merge?');
    assert.equal(await asks.check([other, orchestrator()]), 0, 'the orchestrator has passed it on already');
    assert.equal(sent.length, 1);
  });

  it('tries again after the orchestrator refused (it works, or its screen shows a dialog), not on every read', async () => {
    let free = false;
    const { asks, sent, state } = setup({ send: () => (free ? { ok: true, message: 'ok' } : { ok: false, code: 'busy', message: 'It is not idle' }) });
    const list = [view(), orchestrator()];
    assert.equal(await asks.check(list), 0);
    assert.equal(await asks.check(list), 0);
    assert.equal(sent.length, 1, 'one try per RETRY_AFTER_MS');
    free = true;
    state.now += RETRY_AFTER_MS;
    assert.equal(await asks.check(list), 1);
    assert.equal(sent.length, 2);
    assert.equal(await asks.check(list), 0, 'told now');
  });

  it('keeps the notices and the passed-on questions in its file: a restart neither tells twice nor forgets', async (t) => {
    const file = path.join(scratch(t, 'worker-asks'), 'worker-asks.json');
    const first = setup({ file });
    const w = view();
    await first.asks.check([w, orchestrator()]);
    const other = view({ sessionId: 'x-conv', id: 'wwwwwww9', name: 'tour2' });
    await first.asks.passOn(other, 'Merge?');

    // A restart: a new object over the same file.
    const again = setup({ file, hasTask: () => true });
    const loaded = await WorkerAsks.load(again.deps);
    assert.equal(await loaded.check([w, orchestrator()]), 0, 'the notice of this stop was sent before the restart');
    assert.equal(again.sent.length, 0);
    assert.equal(loaded.passedOn(other), 'Merge?');
    assert.equal(loaded.route(other, [other, orchestrator()]), 'person');
  });
});
