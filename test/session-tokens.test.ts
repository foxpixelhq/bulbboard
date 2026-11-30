// Tokens per session and per task: the ledger's per-session sums from transcript fixtures (each reply once,
// subagents counted with their session, no transcript = unknown, a small bounded memory), the three signals at
// the edge of their limits, and a task's total over the sessions that worked on it. Only numbers, never text.
// The fixtures are written to a scratch folder; nothing here reads the real ~/.claude.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TokenLedger, type SessionTokens, localDate, newTokens } from '../src/tokens.ts';
import { TOKEN_SIGNALS, attachUsage, signalsOf, taskUsages } from '../src/tokenUse.ts';
import { demoMachine } from '../src/demo.ts';
import { apiSession, buildState } from '../src/state.ts';
import { scratch } from './helpers.ts';

const NOW = Date.parse('2026-11-11T12:00:00');
const DAY = 86_400_000;
const at = (hours: number, daysAgo = 0) => new Date(NOW - daysAgo * DAY - (12 - hours) * 3_600_000).toISOString();

type Usage = { input_tokens?: number; cache_creation_input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
const reply = (id: string, usage: Usage, extra: { model?: string; at?: string; cwd?: string } = {}) =>
  `${JSON.stringify({ type: 'assistant', timestamp: extra.at ?? at(9), ...(extra.cwd ? { cwd: extra.cwd } : {}), message: { id, model: extra.model ?? 'claude-opus-5-5-20251101', usage } })}\n`;

/** Transcript files as Claude Code lays them out: <project>/<sessionId>.jsonl and <project>/<sessionId>/subagents/*.jsonl. */
function projects(files: Record<string, string>): string {
  const dir = scratch(null, 'session-tokens');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
async function read(dir: string, sessionDays?: number): Promise<{ ledger: TokenLedger; sessions: ReadonlyMap<string, SessionTokens> }> {
  const ledger = new TokenLedger(dir, 14, sessionDays);
  await ledger.update(NOW);
  return { ledger, sessions: ledger.sessions() };
}

describe('TokenLedger per session', () => {
  it('sums input, output, cache writes and cache reads of a session, each reply once by message id', async () => {
    const dir = projects({
      '-code-app/s1.jsonl':
        reply('m1', { input_tokens: 10, cache_creation_input_tokens: 90, output_tokens: 5, cache_read_input_tokens: 1000 }) +
        // The same reply written again for its next content block: its latest usage counts, once.
        reply('m1', { input_tokens: 10, cache_creation_input_tokens: 90, output_tokens: 8, cache_read_input_tokens: 1000 }) +
        reply('m2', { input_tokens: 1, cache_creation_input_tokens: 2, output_tokens: 3, cache_read_input_tokens: 4 }) +
        reply('m0', { input_tokens: 999, output_tokens: 999 }, { model: '<synthetic>' }) +
        '{"type":"user","message":{"content":"hi"}}\n',
    });
    const { sessions } = await read(dir);
    const s = sessions.get('s1')!;
    assert.deepEqual(
      { input: s.input, cacheCreation: s.cacheCreation, output: s.output, cacheRead: s.cacheRead, replies: s.replies },
      { input: 11, cacheCreation: 92, output: 11, cacheRead: 1004, replies: 2 },
    );
    assert.equal(newTokens(s), 11 + 92 + 11, 'new tokens: input, cache writes and output; cache reads are not new');
    assert.equal(s.model, 'opus-5-5');
    assert.deepEqual(s.byDay, { [localDate(NOW)]: 114 });
  });

  it('adds the subagent transcripts of the session to it, and keeps other sessions apart', async () => {
    const dir = projects({
      '-code-app/s1.jsonl': reply('m1', { input_tokens: 10, output_tokens: 5 }),
      '-code-app/s1/subagents/agent-a.jsonl': reply('a1', { input_tokens: 20, output_tokens: 7 }, { model: 'claude-haiku-5-5' }),
      '-code-app/s1/subagents/agent-b.jsonl': reply('b1', { input_tokens: 30, output_tokens: 1 }, { model: 'claude-haiku-5-5' }),
      '-code-app/s2.jsonl': reply('x1', { input_tokens: 100, output_tokens: 100 }),
    });
    const { sessions } = await read(dir);
    assert.equal(newTokens(sessions.get('s1')!), 15 + 27 + 31);
    assert.equal(sessions.get('s1')!.replies, 3);
    assert.equal(newTokens(sessions.get('s2')!), 200);
    assert.equal(sessions.get('s1')!.model, 'haiku-5-5', 'the model that took most of the new tokens');
  });

  it('reads each session\'s working folder from its own transcript: the first line that names one, never a subagent\'s, escapes decoded', async () => {
    const dir = projects({
      '-code-app/s1.jsonl': '{"type":"summary","summary":"x"}\n' + reply('m1', { output_tokens: 5 }, { cwd: '/code/app/.claude/worktrees/t1' }) + reply('m2', { output_tokens: 5 }, { cwd: '/code/app' }),
      '-code-app/s1/subagents/a.jsonl': reply('a1', { output_tokens: 5 }, { cwd: '/elsewhere' }),
      '-code-app/s2.jsonl': `{"type":"assistant","timestamp":"${at(9)}","cwd":"/code/qu\\"ote","message":{"id":"q","model":"claude-opus-5-5","usage":{"output_tokens":1}}}\n`,
      '-code-app/s3.jsonl': reply('m3', { output_tokens: 5 }),
    });
    const { ledger } = await read(dir);
    assert.deepEqual([...ledger.folders()].sort(), [['s1', '/code/app/.claude/worktrees/t1'], ['s2', '/code/qu"ote']]);
  });

  it('knows nothing about a session without a transcript or without a counted reply: unknown, not zero', async () => {
    const dir = projects({
      '-code-app/empty.jsonl': '{"type":"user","message":{"content":"hi"}}\n' + reply('m0', { output_tokens: 5 }, { model: '<synthetic>' }),
      '-code-app/real.jsonl': reply('m1', { output_tokens: 5 }),
    });
    const { sessions } = await read(dir);
    assert.equal(sessions.has('empty'), false);
    assert.equal(sessions.has('never-started'), false);
    assert.equal(sessions.size, 1);
  });

  it('reads only what was appended, counts a half-written line when it is whole, and starts a shrunk file over', async () => {
    const dir = projects({ 'p/s1.jsonl': reply('m1', { output_tokens: 10 }) });
    const file = path.join(dir, 'p/s1.jsonl');
    const ledger = new TokenLedger(dir, 14);
    await ledger.update(NOW);
    assert.equal(ledger.sessions().get('s1')!.output, 10);
    const half = reply('m2', { output_tokens: 20 });
    appendFileSync(file, half.slice(0, 15));
    await ledger.update(NOW);
    assert.equal(ledger.sessions().get('s1')!.output, 10, 'a half line waits');
    appendFileSync(file, half.slice(15));
    await ledger.update(NOW);
    assert.equal(ledger.sessions().get('s1')!.output, 30);
    // The same reply seen again (a rewrite that kept its size or a repeated read) is not added twice.
    writeFileSync(file, reply('m3', { output_tokens: 4 }));
    await ledger.update(NOW);
    assert.equal(ledger.sessions().get('s1')!.output, 4, 'a shorter file replaces what was read from it, it does not add to it');
  });

  it('forgets a session whose transcripts were last written before the session window, and reads no old file', async () => {
    const dir = projects({ 'p/old.jsonl': reply('o1', { output_tokens: 10 }, { at: at(9, 40) }), 'p/new.jsonl': reply('n1', { output_tokens: 5 }) });
    const old = new Date(NOW - 40 * DAY);
    utimesSync(path.join(dir, 'p/old.jsonl'), old, old);
    utimesSync(path.join(dir, 'p/new.jsonl'), new Date(NOW), new Date(NOW));
    const { ledger, sessions } = await read(dir);
    assert.deepEqual([...sessions.keys()], ['new']);
    // The window moves on: the session ages out of the map.
    await ledger.update(NOW + 31 * DAY);
    assert.equal(ledger.sessions().size, 0);
  });

  it('counts a long transcript correctly with only its last replies held for the repeat check', async () => {
    let text = '';
    for (let i = 0; i < 2000; i++) text += reply(`m${i}`, { output_tokens: 1 });
    // The repeat of the reply just before is told apart; the sums do not need every id of the file.
    text += reply('m1999', { output_tokens: 1 });
    const dir = projects({ 'p/s1.jsonl': text });
    const { sessions } = await read(dir);
    assert.equal(sessions.get('s1')!.replies, 2000);
    assert.equal(sessions.get('s1')!.output, 2000);
  });

  it('takes the context from the latest reply of the main transcript and the longest single answer from any', async () => {
    const dir = projects({
      'p/s1.jsonl':
        reply('m1', { input_tokens: 5, cache_read_input_tokens: 70_000, output_tokens: 300 }, { at: at(9) }) +
        reply('m2', { input_tokens: 5, cache_creation_input_tokens: 1000, cache_read_input_tokens: 99_000, output_tokens: 100 }, { at: at(10) }),
      'p/s1/subagents/a.jsonl': reply('a1', { input_tokens: 500_000, output_tokens: 25_000 }, { at: at(11) }),
    });
    const s = (await read(dir)).sessions.get('s1')!;
    assert.equal(s.context, 100_005, 'input + cache writes + cache reads of the latest reply; a subagent is not the session');
    assert.equal(s.maxOutput, 25_000);
  });

  it('has no context for a session of which only a subagent wrote: the subagent\'s context is not the session\'s', async () => {
    const dir = projects({ 'p/s9/subagents/a.jsonl': reply('a1', { input_tokens: 500_000, output_tokens: 10 }) });
    const s = (await read(dir)).sessions.get('s9')!;
    assert.equal(s.context, null);
    assert.equal(newTokens(s), 500_010);
  });

  it('splits the new tokens by local day', async () => {
    const dir = projects({ 'p/s1.jsonl': reply('m1', { output_tokens: 10 }, { at: at(9, 2) }) + reply('m2', { output_tokens: 7 }, { at: at(9, 0) }) });
    const s = (await read(dir)).sessions.get('s1')!;
    assert.deepEqual(s.byDay, { [localDate(NOW - 2 * DAY)]: 10, [localDate(NOW)]: 7 });
  });

  it('does not change the daily chart', async () => {
    const dir = projects({ 'p/s1.jsonl': reply('m1', { input_tokens: 10, cache_creation_input_tokens: 90, output_tokens: 5, cache_read_input_tokens: 1000 }) });
    const day = (await new TokenLedger(dir, 3).update(NOW)).at(-1)!;
    assert.deepEqual({ input: day.input, output: day.output, cacheRead: day.cacheRead, replies: day.replies }, { input: 100, output: 5, cacheRead: 1000, replies: 1 });
  });
});

describe('the signals of a runaway worker', () => {
  const { aboveAverageFactor, minPool, largeContext, longOutput } = TOKEN_SIGNALS;
  const calm = { newTokens: 100, context: 1000, maxOutput: 10 };
  const pool = (n: number, each = 100) => Array.from({ length: n }, () => each);

  it('keeps the limits in one place', () => {
    assert.deepEqual(TOKEN_SIGNALS, { aboveAverageFactor: 3, minPool: 5, largeContext: 100_000, longOutput: 20_000 });
  });

  it('says Above 3× average only strictly above three times the average of the others, and from five of them', () => {
    assert.deepEqual(signalsOf({ ...calm, newTokens: 300 }, pool(minPool)), [], 'exactly 3× is not above');
    assert.deepEqual(signalsOf({ ...calm, newTokens: 301 }, pool(minPool)), ['above-average']);
    assert.deepEqual(signalsOf({ ...calm, newTokens: 10_000 }, pool(minPool - 1)), [], 'four others are too few to compare with');
    assert.equal(aboveAverageFactor, 3);
  });

  it('compares with the average, not with each one: a pool of 4×100 and 1×1000 averages 280', () => {
    assert.deepEqual(signalsOf({ ...calm, newTokens: 841 }, [100, 100, 100, 100, 1000]), ['above-average']);
    assert.deepEqual(signalsOf({ ...calm, newTokens: 840 }, [100, 100, 100, 100, 1000]), []);
  });

  it('says Large context from 100k tokens, and nothing when the context is not known', () => {
    assert.deepEqual(signalsOf({ ...calm, context: largeContext - 1 }, []), []);
    assert.deepEqual(signalsOf({ ...calm, context: largeContext }, []), ['large-context']);
    assert.deepEqual(signalsOf({ ...calm, context: null }, []), []);
  });

  it('says Long output from 20k tokens in one answer', () => {
    assert.deepEqual(signalsOf({ ...calm, maxOutput: longOutput - 1 }, []), []);
    assert.deepEqual(signalsOf({ ...calm, maxOutput: longOutput }, []), ['long-output']);
  });

  it('lists the signals in the order above average, large context, long output', () => {
    assert.deepEqual(signalsOf({ newTokens: 1_000_000, context: 200_000, maxOutput: 30_000 }, pool(minPool)), ['above-average', 'large-context', 'long-output']);
  });
});

describe('usage on sessions', () => {
  const tokens = (over: Partial<SessionTokens> = {}): SessionTokens => ({
    input: 100, cacheCreation: 0, output: 50, cacheRead: 5000, replies: 3, model: 'opus-5-5', context: 5000, maxOutput: 50, byDay: { [localDate(NOW)]: 150 }, ...over,
  });
  const session = (sessionId: string) => ({ sessionId, name: sessionId, startedAt: NOW - 3_600_000 });

  it('gives a session its sums, and null where the ledger has none', () => {
    const [a, b] = attachUsage([session('a'), session('b')], new Map([['a', tokens()]]), NOW);
    assert.deepEqual(a!.usage, { newTokens: 150, input: 100, cacheCreation: 0, output: 50, cacheRead: 5000, model: 'opus-5-5', context: 5000, maxOutput: 50, today: 150, signals: [] });
    assert.equal(b!.usage, null, 'unknown');
  });

  it('flags a session above 3× the average of the other sessions in the ledger', () => {
    const map = new Map<string, SessionTokens>();
    for (let i = 0; i < 5; i++) map.set(`calm${i}`, tokens({ input: 100, output: 0 }));
    map.set('hog', tokens({ input: 1000, output: 0 }));
    const [hog, calm] = attachUsage([session('hog'), session('calm0')], map, NOW);
    assert.deepEqual(hog!.usage!.signals, ['above-average']);
    assert.deepEqual(calm!.usage!.signals, []);
  });
});

describe('usage on tasks', () => {
  const tokens = (n: number, over: Partial<SessionTokens> = {}): SessionTokens => ({
    input: n, cacheCreation: 0, output: 0, cacheRead: 1, replies: 1, model: 'opus-5-5', context: 10, maxOutput: 0, byDay: { [localDate(NOW)]: n }, ...over,
  });
  const task = (id: string, extra: Partial<{ worker: string | null; sessionId: string | null; startedAt: number | null; finishedAt: number | null }> = {}) => ({
    id, worker: null, sessionId: null, startedAt: NOW - DAY, finishedAt: null, ...extra,
  });

  it('adds up the sessions that worked on a task: the one joined by id and those that carry its worker name', () => {
    const sessions = [
      { sessionId: 's1', name: 'w5', startedAt: NOW - DAY },
      { sessionId: 's2', name: 'w5', startedAt: NOW - 3_600_000 },
      { sessionId: 's3', name: 'other', startedAt: NOW - 3_600_000 },
    ];
    const map = new Map([['s1', tokens(100)], ['s2', tokens(200, { cacheRead: 10 })], ['s3', tokens(5000)]]);
    const usage = taskUsages([task('t1', { worker: 'w5' })], sessions, map, NOW).get('t1')!;
    assert.equal(usage.newTokens, 300);
    assert.equal(usage.cacheRead, 11);
    assert.equal(usage.today, 300);
    assert.deepEqual(usage.sessions, { known: 2, of: 2 });
  });

  it('counts a session by the task\'s own session id even when it is no longer listed', () => {
    const usage = taskUsages([task('t1', { sessionId: 'gone' })], [], new Map([['gone', tokens(70)]]), NOW).get('t1')!;
    assert.equal(usage.newTokens, 70);
    assert.deepEqual(usage.sessions, { known: 1, of: 1 });
  });

  it('shows the coverage when one of the sessions has no transcript, and null when none has: unknown, not zero', () => {
    const sessions = [{ sessionId: 's1', name: 'w5', startedAt: NOW - 3_600_000 }, { sessionId: 's2', name: 'w5', startedAt: NOW - 3_000_000 }];
    const partial = taskUsages([task('t1', { worker: 'w5' })], sessions, new Map([['s1', tokens(100)]]), NOW).get('t1')!;
    assert.deepEqual(partial.sessions, { known: 1, of: 2 });
    assert.equal(partial.newTokens, 100);
    assert.equal(taskUsages([task('t1', { worker: 'w5' })], sessions, new Map(), NOW).get('t1'), null);
    assert.equal(taskUsages([task('t2')], sessions, new Map([['s1', tokens(100)]]), NOW).get('t2'), null, 'a task nobody works on has no usage');
  });

  it('does not charge a task for a session of the same name that started after it finished', () => {
    const sessions = [{ sessionId: 'late', name: 'w5', startedAt: NOW - 3_600_000 }];
    const finished = task('t1', { worker: 'w5', startedAt: NOW - 3 * DAY, finishedAt: NOW - 2 * DAY });
    assert.equal(taskUsages([finished], sessions, new Map([['late', tokens(100)]]), NOW).get('t1'), null);
  });

  it('flags the task, not its sessions, as above average, and carries the biggest context and answer of its sessions', () => {
    const tasks = [...Array.from({ length: 5 }, (_, i) => task(`c${i}`, { sessionId: `c${i}` })), task('big', { sessionId: 'b1' })];
    const map = new Map<string, SessionTokens>(tasks.slice(0, 5).map((t) => [t.sessionId!, tokens(100)]));
    map.set('b1', tokens(1000, { context: 150_000, maxOutput: 21_000 }));
    const usage = taskUsages(tasks, [], map, NOW);
    assert.deepEqual(usage.get('big')!.signals, ['above-average', 'large-context', 'long-output']);
    assert.deepEqual(usage.get('c0')!.signals, []);
  });
});

describe('in the state and the session list', () => {
  const tokens = (n: number, over: Partial<SessionTokens> = {}): SessionTokens => ({
    input: n, cacheCreation: 0, output: 0, cacheRead: 1, replies: 1, model: 'opus-5-5', context: 10, maxOutput: 0, byDay: { [localDate(Date.now())]: n }, ...over,
  });

  it('leaves usage out where nothing reads transcripts, and null on what the ledger does not know', () => {
    const { inputs } = demoMachine(Date.now());
    const bare = buildState(inputs);
    assert.equal('usage' in bare.tasks.items[0]!, false);
    const state = buildState({ ...inputs, sessionTokens: new Map() });
    assert.ok(state.tasks.items.every((t) => t.usage === null), 'no transcripts: every task unknown, none zero');
    assert.equal(state.repos[0]!.sessions[0]!.usage, null);
  });

  it('gives each session and each task its sums, a task over its worker\'s sessions', () => {
    const now = Date.now();
    const { inputs } = demoMachine(now);
    const checkout = inputs.sessions.data!.sessions.find((s) => s.name === 'storefront-checkout')!;
    const state = buildState({ ...inputs, now, sessionTokens: new Map([[checkout.sessionId, tokens(1_200_000, { context: 120_000 })]]) });
    const row = state.repos.flatMap((r) => r.sessions).find((s) => s.name === 'storefront-checkout')!;
    assert.equal(row.usage!.newTokens, 1_200_000);
    assert.deepEqual(row.usage!.signals, ['large-context']);
    const card = state.tasks.items.find((t) => t.worker === 'storefront-checkout')!;
    assert.equal(card.usage!.newTokens, 1_200_000);
    assert.equal(card.usage!.today, 1_200_000);
    assert.deepEqual(card.usage!.sessions, { known: 1, of: 1 });
    assert.equal(state.tasks.items.find((t) => t.id === 't8')!.usage, null);
  });

  it('splits the days of the chart by repo: each repo\'s sessions on those days only, the biggest first, the rest outside them, nothing where no days or no sums are known', () => {
    const now = Date.now();
    const { inputs } = demoMachine(now);
    const chart = inputs.tokens!;
    const total = chart.reduce((n, d) => n + d.input + d.output, 0);
    const sessionId = (name: string) => inputs.sessions.data!.sessions.find((s) => s.name === name)!.sessionId;
    const [yesterday, today] = [chart.at(-2)!.day, chart.at(-1)!.day];
    const sums = new Map([
      [sessionId('storefront-checkout'), tokens(0, { byDay: { [today]: 1000, [yesterday]: 500, '2020-01-01': 99_999 } })],
      [sessionId('payments-idempotency'), tokens(0, { byDay: { [today]: 300 } })],
    ]);
    // Without the demo's own split, which a caller with no per-session sums brings.
    const state = buildState({ ...inputs, now, tokensByRepo: undefined, sessionTokens: sums });
    assert.deepEqual(state.tokensByRepo, {
      repos: [{ name: 'storefront', path: state.repos.find((r) => r.name === 'storefront')!.path, newTokens: 1500 }, { name: 'payments-api', path: state.repos.find((r) => r.name === 'payments-api')!.path, newTokens: 300 }],
      outside: { orchestrator: 0, reviews: 0, finished: total - 1800 },
    });
    assert.equal(state.tokensByRepo!.repos.reduce((n, r) => n + r.newTokens, Object.values(state.tokensByRepo!.outside).reduce((n, v) => n + v, 0)), total, 'the repos and the rows outside them add up to the chart');
    assert.equal(buildState({ ...inputs, now, tokensByRepo: undefined }).tokensByRepo, null, 'no per-session sums: unknown, not zero');
    assert.equal(buildState({ ...inputs, now, tokens: [], tokensByRepo: undefined, sessionTokens: sums }).tokensByRepo, null, 'no days');
    assert.deepEqual(buildState({ ...inputs, now }).tokensByRepo, inputs.tokensByRepo, 'a caller\'s own split is served as it is');
  });

  it('splits what no repo holds into Orchestrator, Reviews and Finished sessions, and counts a session Claude Code no longer lists under the repo its folder is inside', () => {
    const now = Date.now();
    const { inputs } = demoMachine(now);
    const chart = inputs.tokens!;
    const total = chart.reduce((n, d) => n + d.input + d.output, 0);
    const today = chart.at(-1)!.day;
    const day = (n: number) => tokens(0, { byDay: { [today]: n } });
    const store = inputs.repos.data!.find((r) => r.name === 'storefront')!.path;
    const orchestratorDir = inputs.orchestratorDir;
    const reviewsDir = inputs.reviews!.dir;
    const listed = inputs.sessions.data!.sessions.find((s) => s.name === 'storefront-checkout')!.sessionId;
    // Rows: [session id, tokens, folder its transcript names (null: none)] for sessions Claude Code does not list.
    const unlisted: [string, number, string | null][] = [
      ['gone-in-repo', 100, store],
      ['gone-in-removed-worktree', 20, `${store}/.claude/worktrees/t9-removed`],
      ['gone-orchestrator', 7, orchestratorDir],
      ['gone-review', 3, `${reviewsDir}/council-1`],
      ['gone-elsewhere', 50, '/somewhere/else'],
      ['gone-no-folder', 11, null],
    ];
    const sums = new Map([[listed, day(1000)], ...unlisted.map(([id, n]): [string, SessionTokens] => [id, day(n)])]);
    const folders = new Map(unlisted.flatMap(([id, , folder]): [string, string][] => (folder ? [[id, folder]] : [])));
    const by = buildState({ ...inputs, now, tokensByRepo: undefined, sessionTokens: sums, sessionFolders: folders }).tokensByRepo!;
    assert.equal(by.repos.find((r) => r.path === store)!.newTokens, 1000 + 100 + 20, 'listed and removed sessions of the repo, a removed worktree included');
    assert.deepEqual(by.outside, { orchestrator: 7, reviews: 3, finished: total - 1000 - 100 - 20 - 7 - 3 });
    assert.equal(by.repos.reduce((n, r) => n + r.newTokens, by.outside.orchestrator + by.outside.reviews + by.outside.finished), total, 'rows and chart add up');
    // Without folders (an older server read) the unlisted ones all stay under Finished sessions.
    const bare = buildState({ ...inputs, now, tokensByRepo: undefined, sessionTokens: sums }).tokensByRepo!;
    assert.deepEqual(bare.outside, { orchestrator: 0, reviews: 0, finished: total - 1000 });
  });

  it('puts only numbers and signs on the sessions of the CLI list', () => {
    const now = Date.now();
    const { inputs } = demoMachine(now);
    const first = inputs.sessions.data!.sessions[0]!;
    const s = attachUsage([first], new Map([[first.sessionId, tokens(5)]]), now)[0]!;
    const row = apiSession(s, { name: s.name, repo: 'x' }, now);
    assert.deepEqual(row.usage, { newTokens: 5, model: 'opus-5-5', context: 10, signals: [], today: 5 });
    assert.equal(apiSession({ ...first, usage: null }, { name: first.name, repo: 'x' }, now).usage, null);
  });
});
