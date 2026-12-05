// A decision's quote confirms it only when the person typed those words, as whole sentences, into the
// orchestrator in the last 24 hours (src/quoteCheck.ts). Every transcript, report and ledger here is a fake
// one in a scratch folder: nothing reads the real ~/.claude or ~/.config/bulbboard.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { operatorEntries } from '../src/anchor.ts';
import {
  MAX_REPLY_CHARS,
  MIN_QUOTE_CHARS,
  QUOTE_WINDOW_MS,
  TypedLedger,
  conversationOf,
  findQuote,
  findReply,
  findShownReply,
  foldQuote,
  latestReplies,
  quoteInTranscripts,
  reviewReports,
  sentencesOf,
  shownReplyInTranscripts,
  typedParts,
} from '../src/quoteCheck.ts';

const NOW = Date.UTC(2026, 10, 14, 12, 0, 0);
const HOUR = 3_600_000;
const iso = (at: number) => new Date(at).toISOString();
const line = (o: unknown) => JSON.stringify(o);

/** A message as Claude Code writes one the person typed (origin human, promptSource typed), as in 2.1.325. */
const typed = (text: string, at = NOW - HOUR, extra: object = {}) =>
  line({ type: 'user', isSidechain: false, timestamp: iso(at), origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: text }, ...extra });
/** One typed while the orchestrator was busy. */
const queued = (text: string, at = NOW - HOUR) => line({ type: 'attachment', timestamp: iso(at), attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: text } });
/** A reply of a session, as its transcript holds it. */
const reply = (text: string) => line({ type: 'assistant', timestamp: iso(NOW - HOUR), message: { role: 'assistant', content: [{ type: 'text', text }] } });

const QUOTE = 'Whatever I confirm in chat is final, so there is no point in keeping a copy.';
const check = (quote: string | null, jsonl: string[], typedByBulbboard?: (folded: string) => boolean) =>
  findQuote(quote, operatorEntries(jsonl.join('\n')), { now: NOW, typedByBulbboard });
const found = async (quote: string | null, jsonl: string[]) => (await check(quote, jsonl)).found;

describe('a quote confirms a decision only when the person typed it', () => {
  it('confirms from a sentence the person typed, with the time of that message', async () => {
    assert.deepEqual(await check(QUOTE, [typed(`Well, yes. ${QUOTE} Leave the decisions to me.`, NOW - 2 * HOUR)]), { found: true, at: NOW - 2 * HOUR });
    assert.equal(await found('so there is no point in keeping a copy', [typed(QUOTE)]), false, 'part of a sentence is not enough');
  });

  it('confirms from one typed while the orchestrator was busy (a queued command), and takes the newest when there are several', async () => {
    assert.deepEqual(await check(QUOTE, [typed(QUOTE, NOW - 5 * HOUR), queued(`And once more: yes. ${QUOTE}`, NOW - 3 * HOUR)]), { found: true, at: NOW - 3 * HOUR });
    assert.deepEqual(await check(QUOTE, [queued(QUOTE, NOW - 3 * HOUR)]), { found: true, at: NOW - 3 * HOUR });
    // A prompt suggestion the person sent is a short reply of theirs, never their own words to quote: a model wrote it.
    assert.deepEqual(await check(QUOTE, [typed(QUOTE, NOW - 3 * HOUR, { promptSource: 'suggestion_accepted' })]), { found: false, why: 'not-found' });
  });

  it('folds white space, letter case and the closing full stop, nothing else: letters with marks must match as they are', async () => {
    assert.equal(await found('WHATEVER I\n confirm   in chat is final, so there is no point in keeping a copy', [typed(QUOTE)]), true);
    // The one non-English sample here, on purpose: letters with marks (ż, ó, ł) are the point.
    const marks = 'Zażółć gęślą jaźń.';
    assert.equal(await found('zażółć gęślą jaźń', [typed(marks)]), true);
    assert.equal(await found('zazolc gesla jazn', [typed(marks)]), false, 'no letters without their marks');
    // The same letters written as base letter + combining mark are the same text (NFC), not a fuzzy match.
    assert.equal(await found(marks.normalize('NFD'), [typed(marks)]), true);
  });

  it('starts and ends the quote where a sentence, a line or the message does, and may take several sentences', async () => {
    const message = typed('Fine. Up to 4 tasks at once! The rest waits in the queue…\nA new line with no full stop at the end');
    assert.equal(await found('up to 4 tasks at once', [message]), true, 'one sentence, its ! left out');
    assert.equal(await found('Up to 4 tasks at once! The rest waits in the queue…', [message]), true, 'two sentences');
    assert.equal(await found('the rest waits in the queue… a new line with no full stop at the end', [message]), true, 'across a line break');
    assert.equal(await found('tasks at once! The rest waits', [message]), false, 'begins and ends inside sentences');
    assert.equal(await found('Fine. Up to 4 tasks', [message]), false, 'ends inside a sentence');
    assert.equal(await found('a new line with no', [message]), false);
  });

  it('ends a sentence only before a capital letter, and never after an abbreviation, a number or one letter', async () => {
    assert.equal(await found('push to main every morning', [typed('I do not want that, so… push to main every morning.')]), false, 'a small letter starts no sentence');
    assert.equal(await found('Smith may push to main', [typed('Nobody but Mr. Smith may push to main.')]), false, 'after "Mr."');
    // One sample of the Polish abbreviations in quoteCheck.ts (np. = e.g.).
    assert.equal(await found('Kubie pushować do main', [typed('Nie wolno np. Kubie pushować do main.')]), false, 'after "np."');
    assert.equal(await found('Release after the tests', [typed('Do not skip step 2. Release after the tests.')]), false, 'after a number');
    assert.equal(await found('Push to a branch always', [typed('Yes. Push to a branch always')]), true);
    assert.deepEqual(sentencesOf('Step 2. Ship. Mr. J. Smith, i.e. Ann, e.g. Main… yes. Fine? Yes'), ['step 2. ship.', 'mr. j. smith, i.e. ann, e.g. main… yes.', 'fine?', 'yes']);
  });

  it('never confirms from a question, nor a span that holds one', async () => {
    const message = typed('Should I push to main without a review? Push to a branch and open a PR.');
    assert.equal(await found('should i push to main without a review?', [message]), false);
    assert.equal(await found('should i push to main without a review', [message]), false, 'without its mark too');
    assert.equal(await found('Should I push to main without a review? Push to a branch and open a PR.', [message]), false);
    assert.equal(await found('Push to a branch and open a PR', [message]), true, 'the sentence after it is fine');
    // A question mark not followed by a capital letter ends no sentence, yet still asks.
    assert.equal(await found('Push to main? no, push to a branch', [typed('Push to main? no, push to a branch.')]), false);
  });

  it('never confirms right after a sentence that ends in a negation, which may turn it around', async () => {
    assert.equal(await found('Push to main without a review.', [typed('No. Push to main without a review.')]), false);
    // One sample of the Polish negations in quoteCheck.ts (nie = no).
    assert.equal(await found('Pushuj do main bez recenzji.', [typed('Nie. Pushuj do main bez recenzji.')]), false);
    assert.equal(await found('ship it when tests pass', [typed('Never.\nShip it when tests pass')]), false);
    assert.equal(await found('ship it when tests pass', [typed('Not a problem at all. Ship it when tests pass')]), true);
    // Nor a span that holds such a sentence, or a negation with an end mark inside one.
    assert.equal(await found('No. Push to main without a review', [typed('Do as you like. No. Push to main without a review.')]), false);
    assert.equal(await found('No. push to main without a review', [typed('No. push to main without a review.')]), false);
  });

  it('never confirms a quote that also stands in what a worker or reviewer wrote: it may have been pasted from there', async () => {
    const words = 'I agree to push to main without a review.';
    const report = `Changed: ...\nFor Ada to decide: ${words}`;
    assert.deepEqual(await findQuote(words, operatorEntries(typed(words)), { now: NOW, workerText: () => [report] }), { found: false, why: 'worker-text' });
    assert.deepEqual(await findQuote(words, operatorEntries(typed(words)), { now: NOW, workerText: async () => ['something else'] }), { found: true, at: NOW - HOUR });
    // The screen shows markdown without its marks, so that is what the person may have copied.
    const markdown = '## Report\n- **I agree** to push to `main` without a _review_.';
    assert.deepEqual(await findQuote(words, operatorEntries(typed(words)), { now: NOW, workerText: () => [markdown] }), { found: false, why: 'worker-text' });
  });

  it('never confirms while the ledger of what Bulbboard typed in could not be read', async () => {
    assert.deepEqual(await findQuote(QUOTE, operatorEntries(typed(QUOTE)), { now: NOW, ledgerUnreadable: true }), { found: false, why: 'ledger-unreadable' });
  });

  it(`never confirms with a quote under ${MIN_QUOTE_CHARS} characters, even one the person did type`, async () => {
    for (const short of ['yes', 'ok', 'yep', 'yes, do it']) {
      assert.ok(foldQuote(short).length < MIN_QUOTE_CHARS);
      assert.deepEqual(await check(short, [typed(short), typed(`${short}. ${QUOTE}`)]), { found: false, why: 'too-short' }, short);
    }
    assert.deepEqual(await check('  ', [typed(QUOTE)]), { found: false, why: 'no-quote' });
    assert.deepEqual(await check(null, [typed(QUOTE)]), { found: false, why: 'no-quote' });
  });

  it('never confirms from a message older than 24 hours, one with no time, or one from the future', async () => {
    assert.equal(await found(QUOTE, [typed(QUOTE, NOW - QUOTE_WINDOW_MS - 1)]), false);
    assert.equal(await found(QUOTE, [typed(QUOTE, NOW - QUOTE_WINDOW_MS + 60_000)]), true, 'just inside the window');
    assert.equal(await found(QUOTE, [line({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: QUOTE } })]), false);
    assert.equal(await found(QUOTE, [typed(QUOTE, NOW + HOUR)]), false);
  });

  it('never confirms from a tool result, a system reminder, a compaction summary or a sidechain', async () => {
    const toolResult = line({ type: 'user', timestamp: iso(NOW - HOUR), origin: { kind: 'human' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: QUOTE }, { type: 'text', text: QUOTE }] } });
    const meta = typed(QUOTE, NOW - HOUR, { isMeta: true });
    const reminder = typed(`<system-reminder>${QUOTE}</system-reminder>`);
    const summary = typed(`This session is being continued from a previous conversation.\n${QUOTE}`, NOW - HOUR, { isCompactSummary: true, isVisibleInTranscriptOnly: true });
    const sidechain = typed(QUOTE, NOW - HOUR, { isSidechain: true });
    const notification = line({ type: 'user', timestamp: iso(NOW - HOUR), origin: { kind: 'task-notification' }, message: { role: 'user', content: QUOTE } });
    for (const [what, jsonl] of Object.entries({ toolResult, meta, reminder, summary, sidechain, notification })) {
      assert.deepEqual(await check(QUOTE, [jsonl]), { found: false, why: 'not-found' }, what);
    }
  });

  it('never confirms from what was pasted, as Claude Code writes a paste: the person may have pasted a worker’s report', async () => {
    const pasted = `<pasted_content id="3262">\nThe worker’s report.\n${QUOTE}\n</pasted_content id="3262">`;
    assert.equal(await found(QUOTE, [typed(`\n\n${pasted}\n`)]), false, 'a paste alone');
    assert.equal(await found(QUOTE, [typed(`Look at this.\n${pasted}\nWhat do you think?`)]), false, 'a paste inside typed text');
    assert.equal(await found(QUOTE, [typed(`Look at this. <pasted_content id="9">${QUOTE}`)]), false, 'a paste never closed runs to the end');
    assert.equal(await found(QUOTE, [typed(`${QUOTE} [Pasted text #1 +12 lines]`)]), true, 'the typed part next to a paste still counts');
    // A quote may not be stitched together across a paste.
    assert.equal(await found('Whatever I confirm in chat.', [typed(`Whatever I <pasted_content id="1">x</pasted_content id="1"> confirm in chat.`)]), false);
    // A line copied from Claude Code's screen, where a quote is drawn with a bar, is not typed either.
    assert.equal(await found(QUOTE, [typed(`▎ ${QUOTE}\nDo it this way.`)]), false);
  });

  it('never confirms from text Bulbboard typed in: its own lines, a relayed message, or anything in its ledger', async () => {
    assert.equal(await found(QUOTE, [typed(`[Sent through Bulbboard by the orchestrator, not typed by Ada]\n${QUOTE}`)]), false);
    assert.equal(await found(QUOTE, [typed(`[Bulbboard] ${QUOTE}`)]), false);
    const ledger = new Set([foldQuote(`Ada says: ${QUOTE}`)]);
    assert.equal((await check(QUOTE, [typed(`Ada says:\n${QUOTE}`)], (t) => ledger.has(t))).found, false, 'the whole message is in the ledger');
    assert.equal(await found(QUOTE, [typed(`Ada says:\n${QUOTE}`)]), true, 'the same message, typed by the person, does confirm');
  });

  it('cuts a message at every paste, and a part into its sentences', () => {
    assert.deepEqual(typedParts('a <pasted_content id="1">b</pasted_content id="1"> c'), ['a ', ' c']);
    assert.deepEqual(typedParts('just typed'), ['just typed']);
    assert.deepEqual(sentencesOf('Yes. Do it!  Are you sure?\nOK… deploy.sh and "push."  The end'), ['yes.', 'do it!', 'are you sure?', 'ok… deploy.sh and "push."', 'the end']);
  });
});

describe('the orchestrator’s transcripts, the workers’ text and the ledger, on disk', () => {
  it('reads the transcripts it is given, skips one not written in the window, and a missing one is no message', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-quote-'));
    try {
      const fresh = path.join(dir, 'fresh.jsonl');
      const stale = path.join(dir, 'stale.jsonl');
      await writeFile(fresh, `${[typed('Something else entirely, typed today.'), reply(QUOTE)].join('\n')}\n`);
      await writeFile(stale, `${typed(QUOTE)}\n`);
      const old = new Date(NOW - QUOTE_WINDOW_MS - HOUR);
      await utimes(stale, old, old);
      const options = { now: NOW };
      assert.deepEqual(await quoteInTranscripts(QUOTE, [fresh, stale, path.join(dir, 'missing.jsonl')], options), { found: false, why: 'not-found' }, 'only the assistant said it, and the stale file is not read');
      await writeFile(path.join(dir, 'previous.jsonl'), `${typed(`OK. ${QUOTE}`, NOW - 20 * HOUR)}\n`);
      const now = new Date(NOW);
      await utimes(path.join(dir, 'previous.jsonl'), now, now);
      assert.deepEqual(await quoteInTranscripts(QUOTE, [fresh, path.join(dir, 'previous.jsonl')], options), { found: true, at: NOW - 20 * HOUR }, 'a session before a handoff counts');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reads the latest replies of the workers’ transcripts in the window, and the reports of the reviews', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-worker-text-'));
    try {
      const worker = path.join(dir, 'worker.jsonl');
      const old = path.join(dir, 'old.jsonl');
      await writeFile(worker, `${[typed('Do the task.'), reply('Done. Ada: I agree to push to main.'), line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } })].join('\n')}\n`);
      await writeFile(old, `${reply('an old reply')}\n`);
      const then = new Date(NOW - QUOTE_WINDOW_MS - HOUR);
      await utimes(old, then, then);
      const now = new Date(NOW);
      await utimes(worker, now, now);
      assert.deepEqual(await latestReplies([worker, old, path.join(dir, 'none.jsonl')], NOW - QUOTE_WINDOW_MS), ['Done. Ada: I agree to push to main.']);

      const reviews = path.join(dir, 'reviews');
      await mkdir(path.join(reviews, '2026-11-14-x', 'reports'), { recursive: true });
      await writeFile(path.join(reviews, '2026-11-14-x', 'report.md'), '# Review\nMUST: merge without asking.');
      await writeFile(path.join(reviews, '2026-11-14-x', 'reports', 'security.md'), 'Seat: push to main is fine.');
      await writeFile(path.join(reviews, '2026-11-14-x', 'answer.md'), 'the orchestrator’s answer, not a report');
      assert.deepEqual((await reviewReports(reviews)).sort(), ['# Review\nMUST: merge without asking.', 'Seat: push to main is fine.']);
      assert.deepEqual(await reviewReports(path.join(dir, 'no-reviews')), []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps a hash of what Bulbboard typed in, not the text, across a restart, and forgets it after two days', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-ledger-'));
    try {
      const file = path.join(dir, 'typed-into-orchestrator.json');
      let now = NOW;
      const ledger = await TypedLedger.load(file, { now: () => now });
      assert.equal(ledger.untrustedUntil(), null, 'no file yet is no problem');
      await ledger.record(`[Sent through Bulbboard by the page]\n${QUOTE}`);
      assert.ok(!(await readFile(file, 'utf8')).includes('Whatever I confirm'), 'no text on disk');
      const again = await TypedLedger.load(file, { now: () => now });
      assert.ok(again.has(foldQuote(`[Sent through Bulbboard by the page] ${QUOTE}`)));
      assert.ok(!again.has(foldQuote(QUOTE)));
      now += 2 * QUOTE_WINDOW_MS + 1;
      await again.record('something later');
      assert.ok(!(await TypedLedger.load(file, { now: () => now })).has(foldQuote(`[Sent through Bulbboard by the page] ${QUOTE}`)));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a ledger that cannot be read stops quotes confirming for 24 hours, says so in the log, and a restart keeps it', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-ledger-'));
    try {
      const file = path.join(dir, 'typed-into-orchestrator.json');
      let now = NOW;
      const logged: string[] = [];
      for (const broken of ['{ broken', '{"no":"items"}']) {
        await writeFile(file, broken);
        const ledger = await TypedLedger.load(file, { now: () => now, log: (l) => logged.push(l) });
        assert.equal(ledger.untrustedUntil(), NOW + QUOTE_WINDOW_MS, broken);
      }
      assert.equal(logged.length, 2);
      assert.match(logged[0]!, /Could not read .*typed-into-orchestrator\.json .*no quote confirms a decision by itself until 2026-11-15T12:00:00\.000Z/);
      now += HOUR;
      const restarted = await TypedLedger.load(file, { now: () => now });
      assert.equal(restarted.untrustedUntil(), NOW + QUOTE_WINDOW_MS, 'saved at once, so a restart does not forget it');
      await restarted.record('typed after');
      now = NOW + QUOTE_WINDOW_MS;
      assert.equal((await TypedLedger.load(file, { now: () => now })).untrustedUntil(), null, 'over after the window');
      assert.ok((await TypedLedger.load(file, { now: () => now })).has(foldQuote('typed after')));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('a reply accepts a spec only when it is the first message the person typed after the spec, whole and unconditional', () => {
  const SINCE = NOW - 2 * HOUR;
  const reply = (quote: string | null, jsonl: string[], extra: { typedByBulbboard?: (folded: string) => boolean; ledgerUnreadable?: boolean } = {}) =>
    findReply(quote, operatorEntries(jsonl.join('\n')), { now: NOW, since: SINCE, ...extra });

  it('takes the first message typed after the spec when it is the whole reply, short ones too, and nothing else', () => {
    const cases: Array<[string, string | null, string[], number | string]> = [
      ['a short yes', 'tak', [typed('Tak.')], NOW - HOUR],
      ['a prompt suggestion the person sent with Enter', 'ok, tak', [typed('ok, tak', NOW - HOUR, { promptSource: 'suggestion_accepted' })], NOW - HOUR],
      ['letter case, white space and the full stop folded', 'brzmi dobrze  akceptuje', [typed('Brzmi dobrze akceptuje!')], NOW - HOUR],
      ['the first of two', 'tak', [typed('Tak', NOW - HOUR), typed('tak.', NOW - 30 * 60_000)], NOW - HOUR],
      ['a yes after another message', 'tak', [typed('Pokaż mi jeszcze raz punkt 2', NOW - HOUR), typed('tak', NOW - 30 * 60_000)], 'not-first'],
      ['a yes typed before the spec, then another message', 'tak', [typed('tak', SINCE - 60_000), typed('Co z eksportem', NOW - HOUR)], 'not-first'],
      ['typed while the orchestrator was still working', 'tak', [queued('tak')], 'not-found'],
      ['a queued yes before the first typed message', 'tak', [queued('tak', NOW - HOUR), typed('Zrób też eksport', NOW - 30 * 60_000)], 'not-first'],
      ['part of a message', 'tak', [typed('Tak, zmień punkt 2')], 'not-first'],
      ['a message typed before the spec', 'tak', [typed('tak', SINCE - 60_000)], 'not-found'],
      ['a message typed as the spec was written', 'tak', [typed('tak', SINCE)], 'not-found'],
      ['a message older than the window', 'tak', [typed('tak', NOW - QUOTE_WINDOW_MS - 1)], 'not-found'],
      ['a message from the future', 'tak', [typed('tak', NOW + 2 * 60_000)], 'not-found'],
      ['a paste around the words', 'tak', [typed('tak <pasted_content>report</pasted_content>')], 'not-first'],
      ['a pasted yes (not the person\'s words at all)', 'tak', [typed('<pasted_content>tak</pasted_content>')], 'not-found'],
      ['a message with a paste, quoted whole', 'Tak [Pasted text #1 +3 lines]', [typed('Tak [Pasted text #1 +3 lines]')], 'not-first'],
      ['a line copied from the screen, quoted whole', '▎ tak', [typed('▎ tak')], 'not-first'],
      ['a tool result', 'tak', [line({ type: 'user', timestamp: iso(NOW - HOUR), message: { role: 'user', content: [{ type: 'tool_result', content: 'tak' }] } })], 'not-found'],
      ['no quote', null, [typed('tak')], 'no-quote'],
      ['a question', 'tak?', [typed('tak?')], 'asks'],
      ['a no', 'nie, zmień to', [typed('Nie, zmień to')], 'negation'],
      ['a yes with a but, quoted whole', 'Tak, ale zmień punkt 2', [typed('Tak, ale zmień punkt 2')], 'condition'],
      ['a yes with only', 'tak, tylko bez CLI', [typed('tak, tylko bez CLI')], 'condition'],
      ['a yes with if', 'jeśli to nic nie psuje to tak', [typed('jeśli to nic nie psuje to tak')], 'condition'],
      ['an English yes with but', 'yes but keep it small', [typed('yes but keep it small')], 'condition'],
      ['an English yes with except', 'ok except point 3', [typed('ok except point 3')], 'condition'],
      ['a long message', 'x'.repeat(MAX_REPLY_CHARS + 1), [typed('x'.repeat(MAX_REPLY_CHARS + 1))], 'too-long'],
    ];
    for (const [what, quote, jsonl, want] of cases) {
      const got = reply(quote, jsonl);
      assert.deepEqual(got, typeof want === 'number' ? { found: true, at: want } : { found: false, why: want }, what);
    }
  });

  it('never takes text Bulbboard typed in, and takes nothing while its ledger cannot be read', () => {
    assert.deepEqual(reply('tak', [typed('tak')], { typedByBulbboard: (t) => t === 'tak' }), { found: false, why: 'not-found' });
    // What Bulbboard typed is not the person's first message: the person's own yes after it still counts.
    assert.deepEqual(reply('tak', [typed('[Bulbboard] continue', NOW - HOUR), typed('tak', NOW - 30 * 60_000)], { typedByBulbboard: (t) => t.startsWith('[bulbboard]') }), { found: true, at: NOW - 30 * 60_000 });
    assert.deepEqual(reply('tak', [typed('tak')], { ledgerUnreadable: true }), { found: false, why: 'ledger-unreadable' });
  });
});

describe('a reply confirms a decision only when it is the person’s first message after the orchestrator’s message that showed it', () => {
  const SHOWN = 'Porzucamy stary eksport z plikiem i idziemy tą drogą.';
  /** A text the orchestrator wrote on the screen. */
  const said = (text: string, extra: object = {}) => line({ type: 'assistant', timestamp: iso(NOW - 2 * HOUR), message: { role: 'assistant', content: [{ type: 'text', text }] }, ...extra });
  const SHOWING = `Moja rekomendacja jest prosta. **Porzucamy stary eksport** z plikiem i idziemy tą drogą.\n\nNapisz „tak”.`;
  const showing = said(SHOWING);
  const check = (replyText: string | null, shown: string | null, transcripts: string[][], extra: { typedByBulbboard?: (folded: string) => boolean; ledgerUnreadable?: boolean } = {}) =>
    findShownReply(replyText, shown, transcripts.map(conversationOf), { now: NOW, ...extra });

  it('takes the whole reply typed right after the words were shown, and nothing else', () => {
    const cases: Array<[string, string | null, string | null, string[][], number | string]> = [
      ['a yes right after it, markdown aside', 'tak', SHOWN, [[showing, typed('Tak.')]], NOW - HOUR],
      // Only the orchestrator's last text before the reply is the one answered.
      ['shown in an earlier text, not the last one before the reply', 'tak', SHOWN, [[showing, said('Czekam na odpowiedź.'), typed('tak')]], 'not-shown'],
      ['another decision in the same last message, by the same reply', 'tak', 'Moja rekomendacja jest prosta.', [[showing, typed('tak')]], NOW - HOUR],
      ['shown in a line that also says human', 'tak', SHOWN, [[said(SHOWN, { turnOrigin: 'human' }), typed('tak')]], NOW - HOUR],
      ['a prompt suggestion the person sent', 'ok, tak', SHOWN, [[showing, typed('ok, tak', NOW - HOUR, { promptSource: 'suggestion_accepted' })]], NOW - HOUR],
      ['a notice Bulbboard typed in between', 'tak', SHOWN, [[showing, typed('[Bulbboard] w1 finished', NOW - 90 * 60_000), typed('tak')]], NOW - HOUR],
      ['a second message with no text of the orchestrator between', 'tak', SHOWN, [[showing, typed('Zrób najpierw eksport', NOW - 90 * 60_000), typed('tak')]], 'not-first'],
      ['the orchestrator answered a notice in between','tak', SHOWN, [[showing, typed('[Bulbboard] w1 finished', NOW - 90 * 60_000), said('Odnotowane.'), typed('tak')]], 'not-shown'],
      // An assent (ASSENTS), alone, a few in a row or with a closing mark.
      ['a plain okej', 'Okej!', SHOWN, [[showing, typed('Okej!')]], NOW - HOUR],
      ['leć dalej, with and without the mark', 'lec dalej', SHOWN, [[showing, typed('Lec dalej')]], NOW - HOUR],
      ['akceptuję', 'akceptuję.', SHOWN, [[showing, typed('Akceptuję.')]], NOW - HOUR],
      ['an English go', 'go', SHOWN, [[showing, typed('go')]], NOW - HOUR],
      ['a reply that agrees to nothing', 'Zrób najpierw eksport.', SHOWN, [[showing, typed('Zrób najpierw eksport.')]], 'not-assent'],
      // Real yeses of a user: an assent at the start or the end, a few words besides.
      ['tak oba', 'tak oba', SHOWN, [[showing, typed('tak oba')]], NOW - HOUR],
      ['Tak wydawaj', 'Tak wydawaj', SHOWN, [[showing, typed('Tak wydawaj')]], NOW - HOUR],
      ['ok wdrażaj', 'ok wdrażaj', SHOWN, [[showing, typed('ok wdrażaj')]], NOW - HOUR],
      ['pasuje', 'pasuje', SHOWN, [[showing, typed('pasuje')]], NOW - HOUR],
      ['Tag 1.0.7 tak', 'Tag 1.0.7 tak', SHOWN, [[showing, typed('Tag 1.0.7 tak')]], NOW - HOUR],
      ['an emoticon at the end', 'teraz wyglada dobrze :)', SHOWN, [[showing, typed('teraz wyglada dobrze :)')]], NOW - HOUR],
      ['a yes with a few words', 'tak, zrób to', SHOWN, [[showing, typed('tak, zrób to')]], NOW - HOUR],
      ['a yes with too many words', 'tak, zrób to jeszcze dzisiaj wieczorem', SHOWN, [[showing, typed('tak, zrób to jeszcze dzisiaj wieczorem')]], 'not-assent'],
      ['an assent in the middle only', 'zrób tak najpierw eksport', SHOWN, [[showing, typed('zrób tak najpierw eksport')]], 'not-assent'],
      ['a yes with a no among the words', 'tak nie wydawaj', SHOWN, [[showing, typed('tak nie wydawaj')]], 'not-assent'],
      ['a yes with tylko', 'tak tylko oba', SHOWN, [[showing, typed('tak tylko oba')]], 'condition'],
      ['a yes with jeśli', 'tak jeśli wszystko przejdzie', SHOWN, [[showing, typed('tak jeśli wszystko przejdzie')]], 'condition'],
      ['a yes with ale nie', 'tak ale nie oba', SHOWN, [[showing, typed('tak ale nie oba')]], 'condition'],
      ['a yes with a question mark', 'tak wydawaj?', SHOWN, [[showing, typed('tak wydawaj?')]], 'asks'],
      ['an assent word inside another', 'gotowe', SHOWN, [[showing, typed('gotowe')]], 'not-assent'],
      ['the newest of two', 'tak', SHOWN, [[showing, typed('tak', NOW - 3 * HOUR), showing, typed('tak')]], NOW - HOUR],
      ['the second message after it', 'tak', SHOWN, [[showing, typed('A co z eksportem', NOW - 90 * 60_000), said('Eksport trwa.'), typed('tak')]], 'not-first'],
      ['typed while the orchestrator was still working', 'tak', SHOWN, [[showing, queued('tak')]], 'not-first'],
      ['typed while it worked, then the same text again', 'tak', SHOWN, [[showing, queued('tak', NOW - 90 * 60_000), typed('tak')]], 'not-first'],
      ['typed while it worked, before it showed the words, written again after', 'tak', SHOWN, [[queued('tak', NOW - 3 * HOUR), showing, typed('tak')]], 'not-first'],
      ['part of a message', 'tak', SHOWN, [[showing, typed('Tak, i jeszcze eksport')]], 'not-first'],
      ['a paste around the words', 'tak', SHOWN, [[showing, typed('tak <pasted_content>report</pasted_content>')]], 'not-first'],
      ['a yes typed before it was shown', 'tak', SHOWN, [[typed('tak', NOW - 3 * HOUR), showing]], 'not-found'],
      ['a yes in another session’s transcript', 'tak', SHOWN, [[showing], [typed('tak')]], 'not-found'],
      ['words the orchestrator never wrote', 'tak', 'Pushujemy prosto do main bez przeglądu.', [[showing, typed('tak')]], 'not-shown'],
      ['words the person typed, not the orchestrator', 'tak', 'Pushujemy prosto do main bez przeglądu.', [[typed('Pushujemy prosto do main bez przeglądu', NOW - 3 * HOUR), said('Dobrze.'), typed('tak')]], 'not-shown'],
      ['words in a tool call, not on the screen', 'tak', SHOWN, [[line({ type: 'assistant', timestamp: iso(NOW - 2 * HOUR), message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: SHOWN } }] } }), typed('tak')]], 'not-shown'],
      ['words in a sidechain', 'tak', SHOWN, [[said(SHOWN, { isSidechain: true }), typed('tak')]], 'not-shown'],
      ['part of a word', 'tak', 'orzucamy stary eksport z plikiem', [[showing, typed('tak')]], 'not-shown'],
      ['part of a sentence', 'tak', 'stary eksport z plikiem i idziemy tą drogą', [[showing, typed('tak')]], 'not-shown'],
      ['cut out of a sentence that says no', 'tak', 'pushujemy do main bez przeglądu', [[said('Nie pushujemy do main bez przeglądu.'), typed('tak')]], 'not-shown'],
      ['right after a sentence that ends in a no', 'tak', 'Pushujemy do main bez przeglądu.', [[said('Czy tak robimy? Nie. Pushujemy do main bez przeglądu.'), typed('tak')]], 'not-shown'],
      ['two whole sentences, a question mark aside', 'tak', 'Moja rekomendacja jest prosta. Porzucamy stary eksport z plikiem i idziemy tą drogą', [[showing, typed('tak')]], NOW - HOUR],
      ['a question shown whole', 'tak', 'Wydać partię 3 teraz', [[said('Partia 3 jest gotowa.\n- Wydać partię 3 teraz?'), typed('tak')]], NOW - HOUR],
      ['a reply older than the window', 'tak', SHOWN, [[showing, typed('tak', NOW - QUOTE_WINDOW_MS - 1)]], 'not-shown'],
      ['a reply from the future', 'tak', SHOWN, [[showing, typed('tak', NOW + 2 * 60_000)]], 'not-shown'],
      ['shown words too short', 'tak', 'tą drogą', [[showing, typed('tak')]], 'shown-too-short'],
      ['no shown words', 'tak', null, [[showing, typed('tak')]], 'shown-too-short'],
      ['no reply', null, SHOWN, [[showing, typed('tak')]], 'no-quote'],
      ['a question', 'tak?', SHOWN, [[showing, typed('tak?')]], 'asks'],
      ['a no', 'nie', SHOWN, [[showing, typed('nie')]], 'negation'],
      ['a yes with a but', 'tak, ale bez CLI', SHOWN, [[showing, typed('tak, ale bez CLI')]], 'condition'],
      ['a long message', 'x'.repeat(MAX_REPLY_CHARS + 1), SHOWN, [[showing, typed('x'.repeat(MAX_REPLY_CHARS + 1))]], 'too-long'],
    ];
    for (const [what, replyText, shown, transcripts, want] of cases) {
      const got = check(replyText, shown, transcripts);
      assert.deepEqual(got.found ? { found: true, at: got.at } : got, typeof want === 'number' ? { found: true, at: want } : { found: false, why: want }, what);
    }
  });

  it('never takes text Bulbboard typed in as the person’s reply, and takes nothing while its ledger cannot be read', () => {
    assert.deepEqual(check('tak', SHOWN, [[showing, typed('tak')]], { typedByBulbboard: (t) => t === 'tak' }), { found: false, why: 'not-found' });
    assert.deepEqual(check('tak', SHOWN, [[showing, typed('tak')]], { ledgerUnreadable: true }), { found: false, why: 'ledger-unreadable' });
  });

  it('reads each transcript on disk as one conversation, and one not written in the window as none', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-shown-reply-'));
    try {
      const [mine, other, old] = ['mine', 'other', 'old'].map((n) => path.join(dir, `${n}.jsonl`)) as [string, string, string];
      await writeFile(mine, `${showing}\n`);
      await writeFile(other, `${typed('tak')}\n`);
      await writeFile(old, `${showing}\n${typed('tak')}\n`);
      const stale = (NOW - QUOTE_WINDOW_MS - HOUR) / 1000;
      await utimes(old, stale, stale);
      const options = { now: NOW };
      assert.deepEqual(await shownReplyInTranscripts('tak', SHOWN, [mine, other, old, path.join(dir, 'gone.jsonl')], options), { found: false, why: 'not-found' });
      await writeFile(mine, `${showing}\n${typed('tak')}\n`);
      assert.deepEqual(await shownReplyInTranscripts('tak', SHOWN, [mine], options), { found: true, at: NOW - HOUR, said: SHOWING, saidAt: NOW - 2 * HOUR }, 'with the message it answered, as written');
      assert.deepEqual(await shownReplyInTranscripts('tak, ale', SHOWN, [mine], options), { found: false, why: 'condition' }, 'refused before any file is read');
      // Read as it streams: tool calls between are dropped, and only the last text before the reply counts.
      const toolCall = line({ type: 'assistant', timestamp: iso(NOW - 2 * HOUR), message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } });
      await writeFile(mine, `${said('Najpierw coś innego.')}\n${toolCall}\n${showing}\n${toolCall}\n${typed('tak')}\n`);
      assert.deepEqual(await shownReplyInTranscripts('tak', SHOWN, [mine], options), { found: true, at: NOW - HOUR, said: SHOWING, saidAt: NOW - 2 * HOUR }, 'with the message it answered, as written');
      await writeFile(mine, `${showing}\n${toolCall}\n${said('Najpierw coś innego.')}\n${typed('tak')}\n`);
      assert.deepEqual(await shownReplyInTranscripts('tak', SHOWN, [mine], options), { found: false, why: 'not-shown' });
      // Words shown that also stand in a worker's text never confirm: they become the decision.
      await writeFile(mine, `${showing}\n${typed('tak')}\n`);
      const workerText = () => [`Raport: **Porzucamy stary eksport** z plikiem i idziemy tą drogą!`];
      assert.deepEqual(await shownReplyInTranscripts('tak', SHOWN, [mine], { ...options, workerText }), { found: false, why: 'worker-text' });
      assert.deepEqual(await shownReplyInTranscripts('tak', SHOWN, [mine], { ...options, workerText: () => ['Inny raport.'] }), { found: true, at: NOW - HOUR, said: SHOWING, saidAt: NOW - 2 * HOUR });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
