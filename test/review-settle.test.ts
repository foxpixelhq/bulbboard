// A finished review stops its own session (src/reviewSettle.ts), so it does not hold a background slot.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SessionControl } from '../src/control.ts';
import type { Session } from '../src/parsers/agents.ts';
import { type ReviewRecord, readReviews, reviewView, writeRecord } from '../src/review.ts';
import { settleReviews } from '../src/reviewSettle.ts';
import { background, fakePtys, result, scratch } from './helpers.ts';

const ID = '2026-11-14-demo';
const RESULT = JSON.stringify({ verdict: 'accept-with-changes', summary: 'ok', must: 0, should: 1, consider: 0, findings: [] });

function record(extra: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    id: ID,
    title: 'demo',
    createdAt: 1,
    target: { kind: 'path', path: '/x', label: 'x', files: 1 },
    preset: null,
    seats: [{ role: 'general', name: 'seat', model: 'sonnet' }],
    depth: 'medium',
    context: 'none',
    lang: 'en',
    focus: [],
    coordinatorModel: 'sonnet',
    backend: 'session',
    session: { name: 'review-demo', id: 'rrrrrrrr' },
    status: 'started',
    error: null,
    seenAt: null,
    ...extra,
  } as ReviewRecord;
}

/** A reviews folder with one review: its record, and the files it has written so far. */
async function folder(files: Record<string, string>, extra: Partial<ReviewRecord> = {}): Promise<string> {
  const dir = scratch(null, 'review-settle');
  mkdirSync(path.join(dir, ID), { recursive: true });
  await writeRecord(dir, record(extra));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, ID, name)), { recursive: true });
    writeFileSync(path.join(dir, ID, name), text);
  }
  return dir;
}

const reviewSession = (dir: string, extra: Partial<Session> = {}) => background({ id: 'rrrrrrrr', name: 'review-demo', cwd: path.join(dir, ID), ...extra });

function deps(dir: string, sessions: Session[], stopped: string[], ok = true) {
  return {
    reviewsDir: dir,
    roots: [dir],
    read: () => readReviews(dir),
    sessions: () => sessions,
    stop: async (id: string) => {
      stopped.push(id);
      return { ok };
    },
    write: (r: ReviewRecord) => writeRecord(dir, r),
  };
}

describe('settleReviews', () => {
  it('stops the idle session of a review that wrote report.md and result.json, and marks it once', async () => {
    const dir = await folder({ 'report.md': '# R\n', 'result.json': RESULT });
    const stopped: string[] = [];
    const sessions = [reviewSession(dir)];
    assert.deepEqual(await settleReviews(deps(dir, sessions, stopped)), [ID]);
    assert.deepEqual(stopped, ['rrrrrrrr']);
    // Woken later by a person who wants to ask something: the same review is not stopped again.
    const woken = [reviewSession(dir, { id: 'wwwwwwww', sessionId: 'wwwwwwww-0000-4000-8000-000000000000', startedAt: 9 })];
    assert.deepEqual(await settleReviews(deps(dir, woken, stopped)), []);
    assert.deepEqual(stopped, ['rrrrrrrr']);
    assert.equal((await readReviews(dir))[0]!.record.settledAt != null, true);
  });

  it('leaves a review that has no result alone: a failed or unfinished one stays as it is', async () => {
    const unfinished: Array<Record<string, string>> = [{}, { 'report.md': '# R\n' }, { 'report.md': '# R\n', 'result.json': '{not json' }, { 'result.json': RESULT }];
    for (const files of unfinished) {
      const dir = await folder(files);
      const stopped: string[] = [];
      assert.deepEqual(await settleReviews(deps(dir, [reviewSession(dir)], stopped)), [], JSON.stringify(Object.keys(files)));
      assert.deepEqual(stopped, []);
    }
    const dir = await folder({ 'report.md': '# R\n', 'result.json': RESULT }, { status: 'failed', error: 'x' });
    const stopped: string[] = [];
    await settleReviews(deps(dir, [reviewSession(dir)], stopped));
    assert.deepEqual(stopped, [], 'a failed record is not stopped');
  });

  it('stops a council with a challenge round only after the final report and result', async () => {
    const midway = { 'reports/a.md': 'seat', 'reports/b.md': 'seat', 'challenge/a.md': 'why', 'challenge/a.reply.md': 'UPHOLD' };
    const dir = await folder(midway, { challenge: true });
    const stopped: string[] = [];
    const sessions = [reviewSession(dir)];
    assert.deepEqual(await settleReviews(deps(dir, sessions, stopped)), []);
    writeFileSync(path.join(dir, ID, 'report.md'), '# Final\n');
    assert.deepEqual(await settleReviews(deps(dir, sessions, stopped)), [], 'the report alone is not the end: result.json comes last');
    writeFileSync(path.join(dir, ID, 'result.json'), RESULT);
    assert.deepEqual(await settleReviews(deps(dir, sessions, stopped)), [ID]);
    assert.deepEqual(stopped, ['rrrrrrrr']);
  });

  it("counts a result only when the review's own session wrote it: else the review fails with the reason and keeps its session", async () => {
    const write = (file: string, sidechain: boolean) =>
      JSON.stringify({ type: 'assistant', isSidechain: sidechain, message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${file}`, name: 'Write', input: { file_path: file, content: 'x' } }] } });
    const task = (role: string, dir: string) => JSON.stringify({ type: 'user', isSidechain: true, message: { role: 'user', content: `You are the ${role} seat. Read ${dir}/roles/${role}.md.` } });
    const rows: Array<[name: string, main: Array<[string, boolean]>, seat: Array<[string, boolean]>, done: boolean]> = [
      ['the coordinator wrote both, the seat its report', [['report.md', false], ['result.json', false]], [['reports/security.md', true]], true],
      ['a seat wrote result.json', [['report.md', false]], [['result.json', true]], false],
      ['a seat wrote report.md over it', [['report.md', false], ['result.json', false]], [['report.md', true]], false],
      ['no transcript has the write', [], [], false],
    ];
    for (const [name, main, seat, done] of rows) {
      const dir = await folder({ 'report.md': '# R\n', 'result.json': RESULT });
      const review = realpathSync(path.join(dir, ID));
      const projects = path.join(dir, 'projects');
      const transcripts = path.join(projects, review.replace(/[^A-Za-z0-9]/g, '-'));
      mkdirSync(path.join(transcripts, 'conv-1', 'subagents'), { recursive: true });
      writeFileSync(path.join(transcripts, 'conv-1.jsonl'), main.map(([f, s]) => write(path.join(review, f), s)).join('\n'));
      writeFileSync(path.join(transcripts, 'conv-1', 'subagents', 'agent-1.jsonl'), [task('security', review), ...seat.map(([f, s]) => write(path.join(review, f), s))].join('\n'));
      const read = () => readReviews(dir, 100, { projectsDir: projects });
      const stopped: string[] = [];
      assert.deepEqual(await settleReviews({ ...deps(dir, [reviewSession(dir)], stopped), read }), done ? [ID] : [], name);
      const view = reviewView((await read())[0]!, [reviewSession(dir, { live: !done, activity: done ? 'stopped' : 'idle' })], dir, Date.now(), [dir]);
      assert.equal(view.status, done ? 'done' : 'failed', name);
      if (!done) {
        assert.equal(view.result, null, name);
        assert.match(view.error ?? '', /^result\.json: \S+ (was written by a seat \(security\), not by|was not written by) the review's own session, so its verdict does not count$/, name);
        assert.deepEqual(stopped, [], `${name}: nothing waits, and nothing is settled`);
      }
    }
  });

  it('waits while the session still works, and tries again when the stop failed', async () => {
    const dir = await folder({ 'report.md': '# R\n', 'result.json': RESULT });
    const stopped: string[] = [];
    assert.deepEqual(await settleReviews(deps(dir, [reviewSession(dir, { activity: 'busy' })], stopped)), []);
    assert.deepEqual(stopped, []);
    assert.deepEqual(await settleReviews(deps(dir, [reviewSession(dir)], stopped, false)), []);
    assert.deepEqual(stopped, ['rrrrrrrr']);
    assert.equal((await readReviews(dir))[0]!.record.settledAt, undefined, 'not marked, so the next pass tries again');
  });

  it('keeps showing the review as done, with its verdict and report, once its session is stopped', async () => {
    const dir = await folder({ 'report.md': '# R\n', 'result.json': RESULT });
    await settleReviews(deps(dir, [reviewSession(dir)], []));
    const [file] = await readReviews(dir);
    const view = reviewView(file!, [reviewSession(dir, { live: false, activity: 'stopped' })], dir, Date.now(), [dir]);
    assert.equal(view.status, 'done');
    assert.equal(view.result?.verdict, 'accept-with-changes');
    assert.equal(view.report, path.join(dir, ID, 'report.md'));
    assert.equal(view.session?.live, false);
  });

  it('gives the slot back: with a limit of 1 a second job starts once the review is settled', async () => {
    const dir = await folder({ 'report.md': '# R\n', 'result.json': RESULT });
    const sessions = [reviewSession(dir)];
    const control = new SessionControl({
      run: async (_c, args) => {
        if (args[0] === 'stop') for (const s of sessions) s.live = false;
        return result({ stdout: args[0] === '--bg' ? 'backgrounded · 0cc8dae3 · next\n' : '' });
      },
      spawnPty: fakePtys().spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 1,
      sessions: () => sessions,
      isReserved: () => false,
      afterChange: () => {},
    });
    const blocked = await control.start({ cwd: '/code/app', name: 'next', prompt: 'go' });
    assert.equal(!blocked.ok && blocked.code, 'limit', 'the finished review still holds the only slot');
    await settleReviews({ ...deps(dir, sessions, []), stop: async (id) => control.stop(id) });
    const started = await control.start({ cwd: '/code/app', name: 'next', prompt: 'go' });
    assert.equal(started.ok, true);
  });
});
