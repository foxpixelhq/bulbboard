// The orchestrator hands off to a fresh session before its context grows huge (src/handoff.ts):
// once it reached ~630k tokens, and the handoff was arranged by hand.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ActionResult } from '../src/control.ts';
import { ANSWER_WITHIN_MS, DEFAULT_HANDOFF_AT, Handoff, RETRY_AFTER_MS, STATE_BLOCK_LINES, type HandoffRecord, askText, takeOverPrompt } from '../src/handoff.ts';
import type { SessionView } from '../src/state.ts';
import { instructions } from '../src/orchestrator.ts';
import { background } from './helpers.ts';

const ORCH = '/home/dev/.config/bulbboard/orchestrator';
const NOW = Date.parse('2026-11-13T12:00:00Z');

function orch(extra: Partial<SessionView> & { tokens?: number | null } = {}): SessionView {
  const { tokens = 320_000, ...rest } = extra;
  return {
    ...background({ id: 'ooooooo1', name: 'bulbboard-orchestrator', cwd: ORCH, status: 'idle', state: 'idle', activity: 'idle' }),
    context: tokens === null ? null : { model: 'claude-opus-5-5', effort: 'high', tokens, at: NOW - 1000 },
    waitingOn: null,
    fresh: false,
    asked: false,
    limit: null,
    apiError: null,
    keepsAwake: false,
    endedAtLimit: null,
    ...rest,
  } as SessionView;
}

/**
 * A Handoff over a fake orchestrator. `events` records sends, starts and stops in order; `answers`
 * decides what a send, the start and the stop return.
 */
function setup(options: { limit?: number; send?: () => ActionResult; start?: () => ActionResult; stop?: () => ActionResult; file?: string; note?: () => Promise<string | null> } = {}) {
  const state = { o: orch() as SessionView | null, now: NOW, limit: options.limit ?? DEFAULT_HANDOFF_AT };
  const events: Array<{ kind: 'send' | 'start' | 'stop'; id?: string; text: string }> = [];
  const logs: string[] = [];
  const handedOff: HandoffRecord[] = [];
  const deps = {
    limit: () => state.limit,
    orchestrator: () => state.o,
    send: async (id: string, text: string) => {
      events.push({ kind: 'send' as const, id, text });
      return options.send?.() ?? { ok: true as const, message: `Sent to ${id}.` };
    },
    start: async (prompt: string) => {
      events.push({ kind: 'start' as const, text: prompt });
      return options.start?.() ?? { ok: true as const, message: 'Started.', id: 'nnnnnnn1' };
    },
    stop: async (id: string) => {
      events.push({ kind: 'stop' as const, id, text: '' });
      return options.stop?.() ?? { ok: true as const, message: `Stopped ${id}.`, id };
    },
    cli: () => "'/opt/sb/bin/bulbboard.mjs'",
    ...(options.note ? { note: options.note } : {}),
    operator: () => 'Ada',
    log: (line: string) => void logs.push(line),
    onHandedOff: (r: HandoffRecord) => void handedOff.push(r),
    now: () => state.now,
    file: options.file ?? null,
  };
  return { handoff: new Handoff(deps), deps, state, events, logs, handedOff };
}

const sends = (events: Array<{ kind: string }>) => events.filter((e) => e.kind === 'send').length;

describe('Handoff: when Bulbboard asks the orchestrator to hand off', () => {
  it('asks an idle orchestrator past the line, with the ready command and the safe-point rule', async () => {
    const { handoff, events } = setup();
    const ask = await handoff.check();
    assert.equal(ask?.by, 'limit');
    assert.equal(events.length, 1);
    assert.equal(events[0]!.id, 'ooooooo1');
    const text = events[0]!.text;
    assert.match(text, /320k tokens, past the handoff line of 300k/);
    assert.match(text, /never in the middle of a release, a merge, a ship script/);
    assert.match(text, /CURRENT STATE FOR THE NEXT ORCHESTRATOR/);
    assert.match(text, /'\/opt\/sb\/bin\/bulbboard\.mjs' handoff --ready "<one line summary>"/);
  });

  it('does not ask below the line', async () => {
    const { handoff, state, events } = setup();
    state.o = orch({ tokens: 299_999 });
    assert.equal(await handoff.check(), null);
    assert.equal(events.length, 0);
  });

  it('asks only once per session, however often the list is read', async () => {
    const { handoff, state, events } = setup();
    await handoff.check();
    state.now += ANSWER_WITHIN_MS * 3;
    await handoff.check();
    await handoff.check();
    assert.equal(sends(events), 1);
  });

  it('asks a new session of the orchestrator again', async () => {
    const { handoff, state, events } = setup();
    await handoff.check();
    state.o = orch({ id: 'ooooooo2', sessionId: 'other-session' });
    await handoff.check();
    assert.deepEqual(events.map((e) => e.id), ['ooooooo1', 'ooooooo2']);
  });

  it('waits while it works, waits on a dialog, or stands at the plan limit or on an API error', async () => {
    const { handoff, state, events } = setup();
    for (const extra of [
      { activity: 'busy' },
      { activity: 'waiting', status: 'waiting' },
      { activity: 'limited' },
      { activity: 'interrupted' },
      { activity: 'idle', endedAtLimit: { window: 'fiveHour', usedPercent: 100, resetsAt: NOW + 3_600_000, endedAt: NOW - 60_000 } },
    ] as Array<Partial<SessionView>>) {
      state.o = orch(extra);
      assert.equal(await handoff.check(), null, JSON.stringify(extra));
    }
    assert.equal(events.length, 0);
    state.o = orch();
    assert.ok(await handoff.check(), 'asked once it is idle again');
  });

  it('a send refused for a dialog or unsent text is not an ask: tried again a minute later, not on every read', async () => {
    let refuse = true;
    const { handoff, state, events } = setup({
      send: () => (refuse ? { ok: false, code: 'busy', message: 'bulbboard-orchestrator has unsent text in its input field.' } : { ok: true, message: 'Sent.' }),
    });
    assert.equal(await handoff.check(), null);
    assert.equal(await handoff.check(), null);
    assert.equal(sends(events), 1, 'no second try right away');
    refuse = false;
    state.now += RETRY_AFTER_MS;
    assert.ok(await handoff.check());
    assert.equal(sends(events), 2);
  });

  it('does nothing when the setting is off (0)', async () => {
    const { handoff, state, events } = setup({ limit: 0 });
    state.o = orch({ tokens: 900_000 });
    assert.equal(await handoff.check(), null);
    assert.equal(events.length, 0);
  });

  it('asks nothing of a stopped orchestrator, or one with no reading', async () => {
    const { handoff, state, events } = setup();
    state.o = orch({ live: false });
    assert.equal(await handoff.check(), null);
    state.o = orch({ tokens: null });
    assert.equal(await handoff.check(), null);
    assert.equal(events.length, 0);
  });

  it('shows an ask not answered in time on the page instead of asking again', async () => {
    const { handoff, state, events } = setup();
    await handoff.check();
    assert.equal(handoff.view().asked?.overdue, false);
    state.now += ANSWER_WITHIN_MS + 1;
    await handoff.check();
    assert.equal(handoff.view().asked?.overdue, true);
    assert.equal(sends(events), 1);
    // Compacted below the line in the meantime: no longer due.
    state.o = orch({ tokens: 120_000 });
    assert.equal(handoff.view().asked?.overdue, false);
  });

  it('keeps its asks across a restart', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'handoff-'));
    try {
      const file = path.join(dir, 'handoff.json');
      const first = setup({ file });
      await first.handoff.check();
      const again = await Handoff.load({ ...first.deps });
      assert.equal(await again.check(), null, 'not asked twice after a restart');
      assert.equal(sends(first.events), 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Handoff: Hand off the orchestrator, by hand', () => {
  it('asks now, below the line too, and says so', async () => {
    const { handoff, state, events } = setup();
    state.o = orch({ tokens: 150_000 });
    const result = await handoff.request();
    assert.equal(result.ok, true);
    assert.match(result.message, /Asked the orchestrator to hand off/);
    assert.match(events[0]!.text, /^\[Bulbboard\] Ada asks you to hand off to a fresh orchestrator \(your context is at 150k tokens\)/);
  });

  it('while it works, asks as soon as it is idle, and only once', async () => {
    const { handoff, state, events } = setup();
    state.o = orch({ activity: 'busy', tokens: 150_000 });
    const result = await handoff.request();
    assert.match(result.message, /as soon as it is idle/);
    assert.equal(handoff.view().waiting, true);
    assert.equal(events.length, 0);
    state.o = orch({ tokens: 150_000 });
    await handoff.check();
    await handoff.check();
    assert.equal(sends(events), 1);
    assert.equal(handoff.view().waiting, false);
  });

  it('says when no orchestrator runs', async () => {
    const { handoff, state } = setup();
    state.o = null;
    assert.equal((await handoff.request()).ok, false);
  });
});

describe('Handoff: bulbboard handoff --ready', () => {
  it('starts a fresh orchestrator with the take-over prompt, then stops the old one, in that order', async () => {
    const { handoff, events, handedOff, logs } = setup();
    await handoff.check();
    events.length = 0;
    const result = await handoff.ready('ooooooo1-0000-4000-8000-000000000000', 'v0.21.0 released; app-fix works on t26');
    assert.equal(result.ok, true);
    assert.deepEqual(events.map((e) => e.kind), ['start', 'stop']);
    assert.equal(events[1]!.id, 'ooooooo1');
    const prompt = events[0]!.text;
    assert.match(prompt, /CURRENT STATE FOR THE NEXT ORCHESTRATOR/);
    assert.match(prompt, /tasks and '\/opt\/sb\/bin\/bulbboard\.mjs' sessions/);
    assert.match(prompt, /wait <name> --timeout 7200 in the background/);
    assert.match(prompt, /tell Ada briefly, in the language you use with them/);
    assert.doesNotMatch(prompt, /app-fix works on t26/, 'the summary comes through the CLI, so it stays out of the prompt');
    assert.equal(handedOff[0]!.summary, 'v0.21.0 released; app-fix works on t26', 'it goes to Activity');
    assert.equal(handedOff.length, 1);
    assert.deepEqual([handedOff[0]!.oldId, handedOff[0]!.newId, handedOff[0]!.contextTokens, handedOff[0]!.stopped], ['ooooooo1', 'nnnnnnn1', 320_000, true]);
    assert.equal(handoff.view().recent.length, 1);
    assert.ok(logs.some((l) => /handed off at 320k: ooooooo1 -> nnnnnnn1/.test(l)));
  });

  it('writes the handoff file first and names it as step 0 of the take-over prompt; the model\'s note stays a supplement', async () => {
    const order: string[] = [];
    const { handoff, events } = setup({
      note: async () => {
        order.push('note');
        return '/home/ada/.config/bulbboard/handoff/20261114T100000Z.md';
      },
    });
    await handoff.check();
    events.length = 0;
    assert.equal((await handoff.ready('ooooooo1-0000-4000-8000-000000000000', 'state saved')).ok, true);
    const prompt = events[0]!.text;
    assert.deepEqual(order, ['note']);
    assert.match(prompt, /^\[Bulbboard\][^\n]*\nBefore anything else:\n0\. Read \/home\/ada\/\.config\/bulbboard\/handoff\/20261114T100000Z\.md\./);
    assert.match(prompt, /the memory note only adds to it/);
    assert.match(prompt, /\n1\. Read the CURRENT STATE FOR THE NEXT ORCHESTRATOR block/);
  });

  it('hands off without step 0 when the file could not be written, whether it answers null or throws', async () => {
    for (const note of [async () => null, async () => Promise.reject(new Error('disk full'))]) {
      const { handoff, events, handedOff } = setup({ note });
      await handoff.check();
      events.length = 0;
      assert.equal((await handoff.ready('ooooooo1-0000-4000-8000-000000000000', 'state saved')).ok, true);
      assert.doesNotMatch(events[0]!.text, /0\. Read/);
      assert.match(events[0]!.text, /1\. Read the CURRENT STATE/);
      assert.deepEqual(events.map((e) => e.kind), ['start', 'stop']);
      assert.equal(handedOff.length, 1);
    }
  });

  it('stops nothing when the new orchestrator could not start', async () => {
    const { handoff, events, handedOff } = setup({ start: () => ({ ok: false, code: 'failed', message: 'claude --bg failed' }) });
    await handoff.check();
    events.length = 0;
    const result = await handoff.ready('ooooooo1-0000-4000-8000-000000000000', 'state saved');
    assert.equal(result.ok, false);
    assert.match(result.message, /you stay the orchestrator/);
    assert.deepEqual(events.map((e) => e.kind), ['start']);
    assert.equal(handedOff.length, 0);
  });

  it('is refused before Bulbboard asked that orchestrator, so a session cannot set one off by itself', async () => {
    const { handoff, events } = setup();
    const result = await handoff.ready('ooooooo1-0000-4000-8000-000000000000', 'state saved');
    assert.equal(result.ok, false);
    assert.match(result.message, /has not asked this orchestrator to hand off\. Ada can ask with Hand off the orchestrator/);
    assert.equal(events.length, 0);
    await handoff.request();
    assert.equal((await handoff.ready('ooooooo1-0000-4000-8000-000000000000', 'state saved')).ok, true, 'an ask by hand counts');
  });

  it('is refused from any session but the running orchestrator', async () => {
    const { handoff, events } = setup();
    await handoff.check();
    events.length = 0;
    assert.equal((await handoff.ready('someone-else', 'x')).ok, false);
    assert.equal((await handoff.ready(null, 'x')).ok, false);
    assert.equal(events.length, 0);
  });

  it('needs a summary', async () => {
    const { handoff, events } = setup();
    await handoff.check();
    events.length = 0;
    const result = await handoff.ready('ooooooo1-0000-4000-8000-000000000000', '   ');
    assert.equal(result.ok, false);
    assert.equal(events.length, 0);
  });

  it('sends the old orchestrator nothing more once it handed off', async () => {
    const { handoff, state, events } = setup();
    await handoff.check();
    await handoff.ready('ooooooo1-0000-4000-8000-000000000000', 'state saved');
    // The list still shows the old one live for a moment after the stop.
    state.now += ANSWER_WITHIN_MS * 3;
    assert.equal(await handoff.check(), null);
    assert.equal(sends(events), 1, 'only the ask before the handoff');
  });

  it('says so when the old one could not be stopped', async () => {
    const { handoff, handedOff } = setup({ stop: () => ({ ok: false, code: 'failed', message: 'claude stop timed out.' }) });
    await handoff.check();
    const result = await handoff.ready('ooooooo1-0000-4000-8000-000000000000', 'state saved');
    assert.equal(result.ok, true);
    assert.match(result.message, /could not be stopped: claude stop timed out\. Do nothing more/);
    assert.equal(handedOff[0]!.stopped, false);
  });
});

describe('Handoff: its texts', () => {
  it('ask and take-over prompt name the operator, never a hard-coded person', () => {
    const ask = askText({ by: 'limit', contextTokens: 310_000, limit: 300_000, operator: 'the user', cli: 'sb' });
    assert.match(ask, /promises to the user/);
    const prompt = takeOverPrompt({ at: NOW, contextTokens: 310_000, operator: 'the user', cli: 'sb' });
    assert.match(prompt, /tell the user briefly/);
    assert.doesNotMatch(`${ask}${prompt}`, /Ada/);
    // Without a handoff file there is no step 0, and with one the operator is named by role, not by a person.
    assert.doesNotMatch(prompt, /0\. Read/);
    const withNote = takeOverPrompt({ at: NOW, contextTokens: 310_000, operator: 'the user', cli: 'sb', note: '/h/n.md' });
    assert.match(withNote, /0\. Read \/h\/n\.md\. Bulbboard wrote it from its own records, not a model: the user's decisions/);
  });
});

describe('the orchestrator template: Handoff', () => {
  it('says never mid-release, the last step, and that the steps come with the ask, in a short section', () => {
    const text = instructions({ operator: 'Ada', roots: ['/code'], findingsDir: '/f', maxBackground: 4, cli: 'sb', deliveryFlow: 'pull-request' });
    const start = text.indexOf('## Handoff');
    assert.ok(start >= 0, 'a Handoff section');
    const section = text.slice(start, text.indexOf('\n## ', start + 1));
    const flat = section.replace(/\s+/g, ' ');
    assert.match(flat, /never in the middle of a release, a merge, a ship script/);
    assert.match(flat, /types the steps with the ask/);
    assert.match(flat, /`bulbboard handoff --ready "<summary>"`/);
    assert.ok(section.trimEnd().split('\n').length <= 8, `the template is read on every reply: ${section.split('\n').length} lines`);
  });
});

describe('the handoff note is replaced, not piled up (B7)', () => {
  const ask = askText({ by: 'limit', contextTokens: 310_000, limit: 300_000, operator: 'Ada', cli: 'sb' }).replace(/\s+/g, ' ');

  it('asks for one CURRENT STATE block of at most 40 lines at the top of the note, and for the older ones to go', () => {
    assert.equal(STATE_BLOCK_LINES, 40);
    assert.match(ask, /replace the CURRENT STATE FOR THE NEXT ORCHESTRATOR block at the top of your handoff memory note with a new one of at most 40 lines/);
    assert.match(ask, /what you know that Bulbboard's records cannot: half-done steps, promises to Ada, why a worker runs on its model/);
    assert.match(ask, /delete the older blocks, because Bulbboard keeps its own record of each handoff/);
    assert.doesNotMatch(ask, /write a "CURRENT STATE/, 'no new block per handoff');
    assert.match(ask, /handoff --ready "<one line summary>"/, 'the last step is still the ready command');
  });

  it('has the fresh orchestrator read the one block at the top, and no older one', () => {
    const prompt = takeOverPrompt({ at: NOW, contextTokens: 310_000, operator: 'Ada', cli: 'sb' });
    assert.match(prompt, /1\. Read the CURRENT STATE FOR THE NEXT ORCHESTRATOR block at the top of your handoff memory note\. Read only that one: a block below it is older and out of date\./);
  });
});
