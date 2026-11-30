// Who wrote a review's files (src/reviewAuthor.ts): the coordinator on the main branch of its transcript, a seat in
// its own subagent transcript, and only what each may write counts; a write the sandbox refused changed nothing.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MAX_CACHED, type ReviewWrite, authorProblem, cachedTranscripts, reviewWrites, writesIn } from '../src/reviewAuthor.ts';
import { scratch } from './helpers.ts';

const DIR = '/home/ada/.config/bulbboard/reviews/2026-11-28-demo';
let uses = 0;
/** A transcript line: a Write or Edit by the assistant, on the main branch or a side chain. */
const wrote = (file: string, o: { sidechain?: boolean; tool?: string; id?: string } = {}) =>
  JSON.stringify({ type: 'assistant', isSidechain: o.sidechain ?? false, message: { role: 'assistant', content: [{ type: 'tool_use', id: o.id ?? `toolu_${++uses}`, name: o.tool ?? 'Write', input: { file_path: file, content: 'x' } }] } });
/** The tool's answer: an error for a write the sandbox refused. */
const answered =(id: string, error: boolean) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: error, content: error ? 'denied' : 'ok' }] } });
/** A seat's task, the first line of its transcript, naming its role file. */
const seatTask =(dir: string, role: string) => JSON.stringify({ type: 'user', isSidechain: true, message: { role: 'user', content: `You are the ${role} seat. Read ${dir}/PROTOCOL.md, then ${dir}/roles/${role}.md. Write your report to ${dir}/reports/${role}.md and nothing else.` } });

describe('the writes in a review transcript', () => {
  it("keeps the writes in the review's folder that did not fail, each with its branch and the seat's role", () => {
    const main = [wrote(`${DIR}/report.md`), wrote(`${DIR}/result.json`, { tool: 'Edit' }), wrote('/elsewhere/x.md'), wrote(`${DIR}/challenge/security.md`, { id: 'c1' }), answered('c1', false), 'not json'].join('\n');
    assert.deepEqual(writesIn(main, [DIR], false), [
      { file: 'report.md', sidechain: false, role: null },
      { file: 'result.json', sidechain: false, role: null },
      { file: 'challenge/security.md', sidechain: false, role: null },
    ]);
    const seat = [seatTask(DIR, 'security'), wrote(`${DIR}/reports/security.md`, { sidechain: true }), wrote(`${DIR}/result.json`, { sidechain: true, id: 'd1' }), answered('d1', true)].join('\n');
    assert.deepEqual(writesIn(seat, [DIR], true), [{ file: 'reports/security.md', sidechain: true, role: 'security' }], 'the refused write changed nothing');
    // A side-chain line in the main transcript counts as a seat's.
    assert.deepEqual(writesIn(wrote(`${DIR}/result.json`, { sidechain: true }), [DIR], false), [{ file: 'result.json', sidechain: true, role: null }]);
    // The folder in another case, or through `..`, is the same folder where the disk says so, and a seat's write there is not its own.
    const folds = process.platform === 'darwin' || process.platform === 'win32';
    const spelled = writesIn([seatTask(DIR, 'security'), wrote(`${DIR.toUpperCase()}/RESULT.JSON`, { sidechain: true }), wrote(`${DIR}/reports/../result.json`, { sidechain: true })].join('\n'), [DIR], true);
    assert.deepEqual(spelled.map((w) => w.file), [...(folds ? ['result.json'] : []), 'result.json']);
    assert.match(authorProblem([{ file: 'result.json', sidechain: false, role: null }, { file: 'report.md', sidechain: false, role: null }, ...spelled], { report: true }) ?? '', /written by a seat/);
  });
});

describe('whether a review result counts', () => {
  it("only when the coordinator wrote result.json and report.md, and each seat only its own report and reply", () => {
    const by = (file: string): ReviewWrite => ({ file, sidechain: false, role: null });
    const seat = (file: string, role: string | null = 'security'): ReviewWrite => ({ file, sidechain: true, role });
    const coordinator = [by('report.md'), by('result.json')];
    const rows: Array<[writes: ReviewWrite[], report: boolean, problem: RegExp | null]> = [
      [coordinator, true, null],
      [[...coordinator, by('reports/general.md'), by('challenge/security.md'), by('law-ask/1.md')], true, null],
      [[...coordinator, seat('reports/security.md'), seat('challenge/security.reply.md')], true, null],
      [[by('result.json')], false, null],
      [[seat('result.json'), by('report.md')], true, /^result\.json was written by a seat \(security\)/],
      [[...coordinator, seat('report.md')], true, /^report\.md was written by a seat/],
      [[...coordinator, seat('reports/other.md')], true, /^reports\/other\.md was written by a seat \(security\)/],
      [[...coordinator, seat('challenge/security.md')], true, /^challenge\/security\.md was written by a seat/],
      [[...coordinator, seat('reports/security.md', null)], true, /^reports\/security\.md was written by a seat, not/],
      [[by('report.md')], true, /^result\.json was not written by the review's own session/],
      [[by('result.json')], true, /^report\.md was not written by the review's own session/],
      [[], true, /^result\.json was not written/],
    ];
    for (const [writes, report, problem] of rows) {
      const got = authorProblem(writes, { report });
      if (problem === null) assert.equal(got, null, JSON.stringify(writes));
      else assert.match(got ?? '', problem, JSON.stringify(writes));
    }
  });

  it("reads the review's transcripts and their subagents from Claude Code's project folder", async (t) => {
    const projects = scratch(t, 'review-author');
    const dir = path.join(projects, 'reviews', '2026-11-28-demo');
    mkdirSync(dir, { recursive: true });
    const folder = path.join(projects, 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(path.join(folder, 'conv-1', 'subagents'), { recursive: true });
    writeFileSync(path.join(folder, 'conv-1.jsonl'), [wrote(path.join(dir, 'report.md')), wrote(path.join(dir, 'result.json'))].join('\n'));
    writeFileSync(path.join(folder, 'conv-1', 'subagents', 'agent-a1.jsonl'), [seatTask(dir, 'security'), wrote(path.join(dir, 'reports', 'security.md'), { sidechain: true })].join('\n'));
    writeFileSync(path.join(folder, 'other.jsonl'), wrote('/elsewhere/result.json'));
    assert.deepEqual(await reviewWrites(path.join(projects, 'projects'), dir), [
      { file: 'report.md', sidechain: false, role: null },
      { file: 'result.json', sidechain: false, role: null },
      { file: 'reports/security.md', sidechain: true, role: 'security' },
    ]);
    assert.deepEqual(await reviewWrites(path.join(projects, 'projects'), path.join(projects, 'reviews', 'none')), [], 'a folder with no transcript');
    // The transcripts read are kept in memory only as many as MAX_CACHED: older reviews' leave first, and a review read
    // again still finds its writes.
    const many = path.join(projects, 'reviews', '2026-11-28-many');
    const manyFolder = path.join(projects, 'projects', many.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(many, { recursive: true });
    mkdirSync(manyFolder, { recursive: true });
    for (let i = 0; i <= MAX_CACHED; i += 1) writeFileSync(path.join(manyFolder, `c${i}.jsonl`), wrote(path.join(many, 'result.json')));
    assert.equal((await reviewWrites(path.join(projects, 'projects'), many)).length, MAX_CACHED + 1);
    assert.equal(cachedTranscripts(), MAX_CACHED);
    assert.equal((await reviewWrites(path.join(projects, 'projects'), dir)).length, 3, 'read again once it left');
  });
});
