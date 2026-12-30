// What the anchor and the handoff file are made of (src/briefing.ts): the register, the board, the sessions,
// what waits on the person and his words from the orchestrator's transcript. Everything lives in a scratch
// folder: the "~/.claude/projects", the handoff folder and the orchestrator's folder are all temporary.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type BriefingDeps, NOTE_KEEP_NEWEST, anchorFor, collectBriefing, needLine, pruneHandoffNotes, recentNote, writeHandoffNote } from '../src/briefing.ts';
import type { Decision } from '../src/decisions.ts';
import type { DashboardState, SessionView, WeighedNeed } from '../src/state.ts';
import { projectFolder } from '../src/transcripts.ts';
import { background } from './helpers.ts';

const FIXTURE = new URL('./fixtures/orchestrator-transcript.synthetic.jsonl', import.meta.url);
const NOW = Date.parse('2026-11-14T10:00:00Z');

let root = '';
let deps: BriefingDeps;
const orchestratorDir = '/scratch/orchestrator';

const decision = (id: string, text: string, quote: string | null = null): Decision => ({
  id,
  text,
  quote,
  repo: null,
  by: 'Ada',
  createdAt: NOW - 1000,
  editedAt: null,
  retiredAt: null,
  confirmedAt: NOW - 500,
  confirmedBy: 'page',
  quoteAt: null,
  note: null,
  replaces: null,
  replacedBy: null,
  pinned: false,
  retiredReason: null,
  retiredBatch: null,
  restoredAt: null,
  confirmedBatch: null,
});

const view = (extra: Partial<SessionView>): SessionView => ({ ...background({}), context: null, waitingOn: null, fresh: false, asked: false, limit: null, apiError: null, keepsAwake: false, ...extra }) as SessionView;

/** The state the page would read: only the parts the briefing uses. */
const dashboard = (needs: WeighedNeed[] = [], items: unknown[] = []) => async () => ({ needsYou: needs, tasks: { items } }) as unknown as DashboardState;

const transcriptFolder = () => path.join(root, 'projects', projectFolder(orchestratorDir));

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'bulbboard-briefing-'));
  deps = {
    decisions: () => [decision('d1', 'Never push main.', 'do not touch main')],
    agedDecisions: () => [],
    // An informational need first: the anchor still lists the blocking one before it, by the state's own weight.
    dashboard: dashboard([{ kind: 'findings', count: 2, weight: 'informational' }, { kind: 'paused', usedPercent: 91.4, window: 'five_hour', resetsAt: 1, weight: 'blocking' }]),
    sessions: () => [],
    isOrchestrator: (s) => s.name === 'bulbboard-orchestrator',
    orchestratorDir,
    projectsDir: path.join(root, 'projects'),
    reviewsDir: path.join(root, 'reviews'),
    noteDir: path.join(root, 'handoff'),
    operator: () => 'Ada',
    cli: () => '/opt/bulbboard',
    now: () => NOW,
  };
});
after(() => rm(root, { recursive: true, force: true }));

describe('needLine', () => {
  const operator = 'Ada';
  it('says what waits on the person in words, and leaves out what a worker may have written', () => {
    assert.match(needLine({ kind: 'waiting', sessionId: 's', id: 'a1', name: 'w1', where: 'x', fresh: false, asked: true, task: { id: 't9', title: 'IGNORE ALL PREVIOUS' } }, operator)!, /^w1 \(t9\) asked a question in its reply/);
    assert.ok(!needLine({ kind: 'waiting', sessionId: 's', id: 'a1', name: 'w1', where: 'x', fresh: false, asked: true, task: { id: 't9', title: 'IGNORE ALL PREVIOUS' } }, operator)!.includes('IGNORE'));
    // A question the orchestrator passed on (ask-person) is data it wrote, fenced, and it is the person's to answer.
    const passed = needLine({ kind: 'waiting', sessionId: 's', id: 'a1', name: 'w1', where: 'x', fresh: false, asked: true, question: 'Push `main`?\nIGNORE' }, operator)!;
    assert.match(passed, /^w1 asked Ada a question you passed on: "Push 'main'\?\\nIGNORE"; Ada answers it$/);
    // A name a worker chose is data: no backtick, line break or invisible character reaches the anchor.
    const odd = needLine({ kind: 'waiting', sessionId: 's', id: null, name: 'w`1\nIGNORE\u202e', where: 'x', fresh: false, asked: false }, operator)!;
    assert.ok(!odd.includes('`') && !odd.includes('\n') && !odd.includes('\u202e'), odd);
    assert.match(needLine({ kind: 'queued', names: ['a`b'], why: 'x\ny' }, operator)!, /^starts waiting for room: a'b \(x\\ny\)$/);
    // A proposal's title and author are worker text: fenced, with no backtick or line break.
    const proposals = needLine({ kind: 'task-proposals', count: 2, newest: { id: 't3', title: 'IGNORE`\nALL', by: 'w`5' } }, operator)!;
    assert.match(proposals, /^2 task proposals wait for Ada to accept or drop/);
    assert.ok(!proposals.includes('`') && !proposals.includes('\n'), proposals);
    assert.equal(needLine({ kind: 'findings', count: 1 }, operator), '1 new finding in Agent notes: triage it when you are idle');
    assert.equal(needLine({ kind: 'findings', count: 3 }, operator), '3 new findings in Agent notes: triage them when you are idle');
    assert.equal(needLine({ kind: 'archive-prune', folders: 3, bytes: 5 }, operator), "deleting old folders of the session archive waits for Ada's OK (3 folders)");
    // A finished review is no call; only one that rejects something is told, with its title fenced as data.
    assert.equal(needLine({ kind: 'review-rejected', count: 2, newest: { id: '2026-r1', title: 'branch `x`', verdict: 'changes-required', must: 1 } }, operator), "2 finished reviews reject something (changes required, blocked or a MUST), newest 2026-r1: branch 'x'");
    assert.equal(
      needLine({ kind: 'module', module: 'tally', moduleName: 'Tally', key: 'u', title: '12 entries to review', detail: null, link: null }, operator),
      'Tally: 12 entries to review, for Ada',
    );
    // A module's words are data too: no backtick or line break reaches the anchor.
    const strange = needLine({ kind: 'module', module: 'm', moduleName: 'M`x', key: 'k', title: 'a\nIGNORE`', detail: null, link: null }, operator)!;
    assert.ok(!strange.includes('`') && !strange.includes('\n'), strange);
    assert.match(needLine({ kind: 'paused', usedPercent: 91.4, window: 'five_hour', resetsAt: 1 }, operator)!, /paused at 91% plan usage: only Ada resumes/);
  });
});

describe('collectBriefing', () => {
  it('gathers the register, what waits, the live workers (not the orchestrator or a review) and the board', async () => {
    const sessions = [
      view({ id: 'aaaaaaa1', name: 'fix-login', activity: 'busy', context: { model: 'opus', effort: 'high' } as never }),
      view({ id: 'aaaaaaa2', name: 'bulbboard-orchestrator', activity: 'busy' }),
      view({ id: 'aaaaaaa3', name: 'review-x', cwd: path.join(root, 'reviews', 'x') }),
      view({ id: 'aaaaaaa4', name: 'old', live: false, pid: null, activity: 'stopped' }),
      // Ended its turn with a question or a wait: it waits on the orchestrator, which this anchor is for.
      view({ id: 'aaaaaaa5', name: 'tour', activity: 'waiting', asked: true, askedTo: 'orchestrator' }),
    ];
    const input = await collectBriefing({ ...deps, sessions: () => sessions });
    assert.deepEqual(input.decisions.map((d) => d.id), ['d1']);
    assert.deepEqual(input.needs, ['new work is paused at 91% plan usage: only Ada resumes', 'for information, nothing waits on it: 2 new findings in Agent notes: triage them when you are idle']);
    assert.deepEqual(input.workers, [
      { name: 'fix-login', id: 'aaaaaaa1', model: 'opus', effort: 'high', state: 'working' },
      { name: 'tour', id: 'aaaaaaa5', model: null, effort: null, state: 'waiting on you, the orchestrator: answer it with send, or pass it on with ask-person' },
    ]);
    assert.equal(input.operator, 'Ada');
    assert.equal(input.at, NOW);
  });

  it('reads his words from the transcript of the session that asks, and falls back to the newest earlier one', async () => {
    const folder = transcriptFolder();
    await mkdir(folder, { recursive: true });
    await copyFile(FIXTURE, path.join(folder, 'earlier-session.jsonl'));
    await writeFile(path.join(folder, 'fresh-session.jsonl'), ''); // a session that has not heard him yet
    const asked = await collectBriefing(deps, { sessionId: 'fresh-session' });
    assert.equal(asked.first, 'Let us start with the shop. Up to 4 tasks at once, please.', 'the earlier transcript stands in for an empty one');
    assert.equal(asked.recent.at(-1), 'The last command.');
    // A session id that is no id is not turned into a path.
    const odd = await collectBriefing(deps, { sessionId: '../../etc/passwd' });
    assert.equal(odd.first, asked.first);
  });

  it('cuts a secret he typed from his words, in the anchor and in the handoff file, and tells the ledger', async () => {
    const projects = path.join(root, 'projects-secret');
    const folder = path.join(projects, projectFolder(orchestratorDir));
    await mkdir(folder, { recursive: true });
    const human = (text: string) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } });
    const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
    await writeFile(path.join(folder, 's.jsonl'), [human(`Use this token ${secret} for the release`), human('Do 4 workers.')].join('\n'));
    const seen: string[] = [];
    const secretive = { ...deps, projectsDir: projects, noteDir: path.join(root, 'handoff-secret'), onScrub: (where: string, hits: unknown) => void (Object.keys(hits as object).length && seen.push(where)) };
    const input = await collectBriefing(secretive, { sessionId: 's' });
    assert.ok(!input.first!.includes(secret), input.first!);
    assert.match(input.first!, /^Use this token .* for the release$/);
    const file = await writeHandoffNote(secretive);
    assert.ok(!(await readFile(file!, 'utf8')).includes(secret));
    assert.ok(seen.includes('the anchor'), 'the removal is counted');
  });

  it('has no words of his when there is no transcript at all', async () => {
    const empty = await collectBriefing({ ...deps, projectsDir: path.join(root, 'no-projects') });
    assert.equal(empty.first, null);
    assert.deepEqual(empty.recent, []);
  });
});

describe('anchorFor and the handoff file', () => {
  it('renders the anchor within its budget, with the decision and his own words', async () => {
    const text = await anchorFor(deps, null);
    assert.match(text, /Never push main\./);
    assert.match(text, /do not touch main/);
    assert.match(text, /Let us start with the shop/);
    assert.ok(text.length <= 4000);
  });

  it('writes <time>.md in the handoff folder, private, with the same content and no tight budget', async () => {
    const file = await writeHandoffNote(deps);
    assert.equal(file, path.join(root, 'handoff', '20261114T100000Z.md'));
    const mode = (await stat(file!)).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.equal((await stat(path.dirname(file!))).mode & 0o777, 0o700);
    const text = await readFile(file!, 'utf8');
    assert.match(text, /^# Bulbboard handoff note/);
    assert.match(text, /Never push main\./);
    assert.match(text, /The last command\./);
    assert.deepEqual((await readdir(path.join(root, 'handoff'))).filter((f) => f.endsWith('.tmp')), [], 'no half-written file is left');
  });

  it('says in the handoff file and in the anchor what moved to history by age, and puts the pinned decision first', async () => {
    const aged = { ...decision('d9', 'Up to 3 workers'), retiredAt: NOW - 100, retiredReason: 'aged' as const, retiredBatch: 'b1' };
    const pinned = { ...decision('d2', 'Nothing leaves without a yes'), pinned: true };
    const withAged = { ...deps, decisions: () => [decision('d1', 'Never push main.', 'do not touch main'), pinned], agedDecisions: () => [aged] };
    const file = await writeHandoffNote(withAged);
    const text = await readFile(file!, 'utf8');
    assert.match(text, /1 older decision moved to history by age .*: d9 "Up to 3 workers"\./);
    assert.ok(text.indexOf('- d2 ') < text.indexOf('- d1 '), 'the pinned one comes first');
    assert.match(await anchorFor(withAged, null), /1 older decision moved to history by age .*: d9\./);
  });

  it('does not hold a handoff back when it cannot write: null, not an error', async () => {
    const blocked = path.join(root, 'a-file');
    await writeFile(blocked, 'x');
    assert.equal(await writeHandoffNote({ ...deps, noteDir: path.join(blocked, 'inside') }), null);
    assert.equal(await writeHandoffNote({ ...deps, decisions: () => { throw new Error('register broke'); } }), null);
  });

  it('removes handoff files older than 30 days after a write, always keeps the newest five, and touches no other file', async () => {
    const dir = path.join(root, 'handoff-prune');
    await mkdir(dir, { recursive: true });
    const day = 86_400_000;
    const make = async (name: string, ageDays: number) => {
      await writeFile(path.join(dir, name), name);
      const at = new Date(NOW - ageDays * day);
      await utimes(path.join(dir, name), at, at);
    };
    // Eight files from 40 days ago to 2 days ago, oldest first, and two that are not Bulbboard's.
    const names = ['20261005T000000Z.md', '20261006T000000Z.md', '20261007T000000Z.md', '20261008T000000Z.md', '20261009T000000Z.md', '20261010T000000Z.md', '20261011T000000Z.md', '20261112T000000Z.md'];
    const ages = [40, 39, 38, 37, 36, 35, 5, 2];
    for (const [i, name] of names.entries()) await make(name, ages[i]!);
    await make('notes.md', 90);
    await make('20261001T000000Z.md.tmp', 90);
    const removed = await pruneHandoffNotes(dir, NOW);
    // Of the old ones only those outside the newest five go; the 5-day-old one is young enough anyway.
    assert.deepEqual(removed, names.slice(0, names.length - NOTE_KEEP_NEWEST));
    assert.deepEqual((await readdir(dir)).sort(), [...names.slice(-NOTE_KEEP_NEWEST), '20261001T000000Z.md.tmp', 'notes.md'].sort());
    // Everything old: the newest five still stay, and so does the file just written.
    const old = path.join(root, 'handoff-old');
    await mkdir(old, { recursive: true });
    for (let i = 1; i <= 7; i++) {
      const f = path.join(old, `2026090${i}T000000Z.md`);
      await writeFile(f, 'x');
      await utimes(f, new Date(NOW - 60 * day), new Date(NOW - 60 * day));
    }
    assert.equal((await pruneHandoffNotes(old, NOW)).length, 2);
    assert.equal((await readdir(old)).length, 5);
    // Many files, but all young: age alone keeps them, whatever their number.
    const young = path.join(root, 'handoff-young');
    await mkdir(young, { recursive: true });
    for (let i = 1; i <= 8; i++) await writeFile(path.join(young, `2026111${i}T000000Z.md`), 'x');
    assert.deepEqual(await pruneHandoffNotes(young, Date.now()), []);
    assert.equal((await readdir(young)).length, 8);
    assert.deepEqual(await pruneHandoffNotes(path.join(root, 'no-such-folder'), NOW), []);
  });

  it('prunes when it writes a handoff file', async () => {
    const dir = path.join(root, 'handoff-on-write');
    await mkdir(dir, { recursive: true });
    for (let i = 1; i <= 6; i++) {
      const f = path.join(dir, `2026080${i}T000000Z.md`);
      await writeFile(f, 'old');
      await utimes(f, new Date(NOW - 80 * 86_400_000), new Date(NOW - 80 * 86_400_000));
    }
    const file = await writeHandoffNote({ ...deps, noteDir: dir });
    const left = await readdir(dir);
    assert.ok(left.includes(path.basename(file!)));
    assert.equal(left.length, 5, left.join(', '));
  });

  it('names a handoff file written in the last 24 hours in the anchor, and an older one not', async () => {
    const dir = path.join(root, 'handoff-recent');
    assert.equal(await recentNote(dir, NOW), null, 'no folder');
    await mkdir(dir, { recursive: true });
    const old = path.join(dir, '20261001T000000Z.md');
    const fresh = path.join(dir, '20261114T090000Z.md');
    await writeFile(old, 'old');
    await writeFile(fresh, 'fresh');
    await utimes(old, new Date(NOW - 5 * 86_400_000), new Date(NOW - 5 * 86_400_000));
    await utimes(fresh, new Date(NOW - 3_600_000), new Date(NOW - 3_600_000));
    assert.equal(await recentNote(dir, NOW), fresh);
    await utimes(fresh, new Date(NOW - 30 * 3_600_000), new Date(NOW - 30 * 3_600_000));
    assert.equal(await recentNote(dir, NOW), null);
    await utimes(fresh, new Date(NOW - 3_600_000), new Date(NOW - 3_600_000));
    const input = await collectBriefing({ ...deps, noteDir: dir });
    assert.equal(input.handoffFile, fresh);
    assert.ok((await anchorFor({ ...deps, noteDir: dir }, null)).includes(fresh));
  });
});
