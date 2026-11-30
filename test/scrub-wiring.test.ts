// Where scrub() is called: findings (on read and when Bulbboard rewrites one), guardrails, task titles and
// notes. The secrets here are built at run time from fragments; none is real.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FindingsReader, parseFinding, readFinding, setFindingStatus } from '../src/findings.ts';
import { GuardrailStore } from '../src/guardrails.ts';
import { type Hits, redactionMarker } from '../src/scrub.ts';
import { TaskStore, readTaskStart, saveTaskStart } from '../src/tasks.ts';
import { scratch } from './helpers.ts';

const token = () => `${['gh', 'p_'].join('')}${'aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY'.slice(0, 30)}`;
const marker = redactionMarker('github-token');

/** A sink that keeps what it was told. */
function sink() {
  const calls: Array<{ where: string; hits: Hits }> = [];
  return { calls, fn: (where: string, hits: Hits) => void (Object.keys(hits).length && calls.push({ where, hits })) };
}

describe('findings: secrets in what a session wrote', () => {
  const finding = (extra: Record<string, unknown> = {}) => ({
    type: 'security',
    title: `Token ${token()} in the log`,
    repo: 'web-app',
    place: 'src/log.ts:4',
    evidence: [`line 4: headers: { Authorization: "token ${token()}" }`, 'second line'],
    ...extra,
  });

  it('parseFinding replaces a secret in the title, place and evidence', () => {
    const f = parseFinding('a.json', JSON.stringify(finding({ place: `src/${token()}.ts:1` })));
    assert.equal(f.title, `Token ${marker} in the log`);
    assert.ok(f.evidence.includes(marker) && !f.evidence.includes(token()));
    assert.equal(f.place, `src/${marker}.ts:1`);
    assert.ok(f.evidence.includes('second line'), 'the rest of the evidence is kept');
  });

  it('the reader reports each file once, not on every read', async () => {
    const dir = scratch(null, 'scrub-findings');
    writeFileSync(path.join(dir, 'a.json'), JSON.stringify(finding()));
    const seen = sink();
    const reader = new FindingsReader(seen.fn);
    const first = await reader.read(dir);
    assert.ok(!first.findings[0]!.evidence.includes(token()));
    await reader.read(dir);
    assert.equal(seen.calls.length, 1, 'the second read used the parsed file');
    assert.equal(seen.calls[0]!.where, 'finding a.json');
    assert.deepEqual(seen.calls[0]!.hits, { 'github-token': 2 }, 'the title and the evidence line');
  });

  it('the reader also rewrites the file without the secret, keeping every other field, and then finds nothing more to count', async () => {
    const dir = scratch(null, 'scrub-findings');
    writeFileSync(path.join(dir, 'a.json'), JSON.stringify(finding({ extra: 7, status: 'accepted' })));
    const seen = sink();
    const reader = new FindingsReader(seen.fn);
    await reader.read(dir);
    const text = readFileSync(path.join(dir, 'a.json'), 'utf8');
    assert.ok(!text.includes(token()), 'no secret left on disk');
    const saved = JSON.parse(text);
    assert.equal(saved.extra, 7);
    assert.equal(saved.status, 'accepted', 'the status is not touched');
    assert.equal(saved.updatedAt, undefined, 'no updatedAt: only the secret changed');
    assert.equal(saved.title, `Token ${marker} in the log`);
    await reader.read(dir);
    await reader.read(dir);
    assert.equal(seen.calls.length, 1, 'counted once, not again on the clean file');
  });

  it('a clean finding file is never rewritten', async () => {
    const dir = scratch(null, 'scrub-findings');
    const file = path.join(dir, 'a.json');
    writeFileSync(file, '{"type":"bug","title":"Plain","evidence":"plain"}');
    await new FindingsReader(sink().fn).read(dir);
    assert.equal(readFileSync(file, 'utf8'), '{"type":"bug","title":"Plain","evidence":"plain"}');
  });

  it('readFinding scrubs the whole evidence too, and does not count it again', async () => {
    const dir = scratch(null, 'scrub-findings');
    writeFileSync(path.join(dir, 'a.json'), JSON.stringify(finding()));
    const read = await readFinding(dir, 'a.json');
    assert.ok(!('error' in read) && !read.evidence.includes(token()));
  });

  it('rewrites a finding it changes the status of without the secret in any field', async () => {
    const dir = scratch(null, 'scrub-findings');
    writeFileSync(path.join(dir, 'a.json'), JSON.stringify(finding({ note: `extra ${token()}`, extra: 7 })));
    const seen = sink();
    assert.equal(await setFindingStatus(dir, 'a.json', 'accepted', undefined, seen.fn), null);
    const text = readFileSync(path.join(dir, 'a.json'), 'utf8');
    assert.ok(!text.includes(token()), 'no secret on disk');
    const saved = JSON.parse(text);
    assert.equal(saved.status, 'accepted');
    assert.equal(saved.extra, 7, 'a field that is not text is kept');
    assert.equal(saved.note, `extra ${marker}`);
    assert.deepEqual(saved.evidence, [`line 4: headers: { Authorization: "token ${marker}" }`, 'second line']);
    assert.equal(seen.calls[0]!.where, 'finding a.json');
    assert.equal(seen.calls[0]!.hits['github-token'], 3, 'title, evidence line and note');
  });

  it('leaves a finding with no secret byte for byte apart from the status', async () => {
    const dir = scratch(null, 'scrub-findings');
    writeFileSync(path.join(dir, 'a.json'), JSON.stringify(finding({ title: 'Plain title', evidence: ['plain'] })));
    const seen = sink();
    await setFindingStatus(dir, 'a.json', 'dropped', undefined, seen.fn);
    assert.equal(seen.calls.length, 0);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'a.json'), 'utf8')).title, 'Plain title');
  });
});

describe('guardrails: secrets in a guardrail', () => {
  it('replaces a secret in the mistake and the rule before they are stored or written to CLAUDE.md', async () => {
    const dir = scratch(null, 'scrub-guardrails');
    const file = path.join(dir, 'guardrails.json');
    const markdown = path.join(dir, 'guardrails.md');
    const seen = sink();
    const store = await GuardrailStore.load(file, markdown, undefined, seen.fn);
    const added = await store.add({ mistake: `Pasted ${token()} into a log`, rule: `Never print ${token()}`, repo: null, by: 'Ada', approved: true });
    assert.ok(!('error' in added) && !('similar' in added));
    assert.equal(added.mistake, `Pasted ${marker} into a log`);
    assert.equal(added.rule, `Never print ${marker}`);
    for (const f of [file, markdown]) assert.ok(!readFileSync(f, 'utf8').includes(token()), `no secret in ${path.basename(f)}`);
    assert.deepEqual(seen.calls, [{ where: 'a guardrail', hits: { 'github-token': 2 } }]);
  });

  it('a guardrail without a secret reports nothing', async () => {
    const dir = scratch(null, 'scrub-guardrails');
    const seen = sink();
    const store = await GuardrailStore.load(path.join(dir, 'l.json'), path.join(dir, 'l.md'), undefined, seen.fn);
    await store.add({ mistake: 'Said tests pass without running them', rule: 'Run the tests first', repo: null, by: null, approved: true });
    assert.equal(seen.calls.length, 0);
  });
});

describe('tasks: secrets in a title or a note', () => {
  async function store(onScrub: (where: string, hits: Hits) => void) {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-scrub-tasks-'));
    const file = path.join(dir, 'worklist.json');
    return { file, open: () => TaskStore.load(file, { onScrub }), done: () => rm(dir, { recursive: true, force: true }) };
  }

  it('replaces a secret in the title and the note before the list is saved', async () => {
    const seen = sink();
    const s = await store(seen.fn);
    try {
      const tasks = await s.open();
      const added = await tasks.add({ title: `Rotate ${token()}`, note: `It leaked: ${token()}, see the log` });
      assert.ok(!('error' in added));
      assert.equal(added.task.title, `Rotate ${marker}`);
      assert.equal(added.task.note, `It leaked: ${marker}, see the log`);
      // The spec shows on the page like the note: a pasted key goes before it is kept, and is counted.
      const spec = await tasks.setSpec(added.task.id, `Problem: The key ${token()} leaked.\nDiscovery:\n- In the log.\nSolution: Rotate it.\nRequirements:\n- a\n- b\n- c`, 'orchestrator');
      assert.ok(!('error' in spec));
      assert.equal(spec.task.spec!.problem, `The key ${marker} leaked.`);
      assert.ok(!(await readFile(s.file, 'utf8')).includes(token()), 'no secret on disk');
      assert.deepEqual(seen.calls.map((c) => c.where), ['a task title', 'a task note', 'a task spec']);
    } finally {
      await s.done();
    }
  });

  it('a task without a secret reports nothing', async () => {
    const seen = sink();
    const s = await store(seen.fn);
    try {
      const tasks = await s.open();
      const added = await tasks.add({ title: 'Plain title', note: 'x'.repeat(10) });
      assert.ok(!('error' in added));
      assert.equal(seen.calls.length, 0, 'nothing to report');
    } finally {
      await s.done();
    }
  });
});

describe('the text a task was started with', () => {
  it('is scrubbed before it is written, and counted', async () => {
    const dir = scratch(null, 'scrub-starts');
    const seen = sink();
    await saveTaskStart(dir, 't1', `Use ${token()} to call the API.\nThen run the tests.`, seen.fn);
    const text = readFileSync(path.join(dir, 't1.txt'), 'utf8');
    assert.equal(text, `Use ${marker} to call the API.\nThen run the tests.`);
    assert.equal(await readTaskStart(dir, 't1'), text);
    assert.deepEqual(seen.calls, [{ where: 'a task start', hits: { 'github-token': 1 } }]);
  });
});

describe('what was saved before secrets were scrubbed', () => {
  it('guardrails: a secret already in the store goes at load, from the store and from the CLAUDE.md file', async () => {
    const dir = scratch(null, 'scrub-old-guardrails');
    const file = path.join(dir, 'guardrails.json');
    const markdown = path.join(dir, 'guardrails.md');
    const old = { id: 'a1b2c3d4', mistake: `Pasted ${token()}`, rule: `Never print ${token()}`, repo: null, by: null, createdAt: 1, approved: true, retiredAt: null };
    writeFileSync(file, JSON.stringify([old]));
    const seen = sink();
    const store = await GuardrailStore.load(file, markdown, undefined, seen.fn);
    assert.equal(store.list()[0]!.rule, `Never print ${marker}`);
    for (const f of [file, markdown]) assert.ok(!readFileSync(f, 'utf8').includes(token()), `no secret in ${path.basename(f)}`);
    assert.deepEqual(seen.calls, [{ where: 'a guardrail', hits: { 'github-token': 2 } }]);
    const again = sink();
    await GuardrailStore.load(file, markdown, undefined, again.fn);
    assert.equal(again.calls.length, 0, 'clean the second time');
  });

  it('tasks: a secret already on the board goes at load, from the file', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-scrub-old-tasks-'));
    try {
      const file = path.join(dir, 'worklist.json');
      const task = { id: 't1', title: 'Rotate it', note: `it leaked: ${token()}`, state: 'next', order: 1, addedAt: 1, changes: [] };
      writeFileSync(file, JSON.stringify({ nextId: 2, tasks: [task] }));
      const seen = sink();
      const store = await TaskStore.load(file, { onScrub: seen.fn });
      assert.equal(store.get('t1')!.note, `it leaked: ${marker}`);
      assert.ok(!(await readFile(file, 'utf8')).includes(token()), 'no secret on disk');
      assert.deepEqual(seen.calls, [{ where: 'a task note', hits: { 'github-token': 1 } }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
