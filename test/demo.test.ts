import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findPrivate } from './private-words.ts';
import { demoState } from '../src/demo.ts';
import { parseSpec, specAccepted, specText } from '../src/taskSpec.ts';
import { inTimeZone } from './helpers.ts';

describe('demoState', () => {
  it('builds a made-up machine through buildState, with something in every part of the page', () => {
    const now = Date.UTC(2026, 9, 30, 15);
    const state = demoState(now);
    const copy = JSON.parse(JSON.stringify(state));
    assert.deepEqual(copy.needsYou.map((n: { kind: string }) => n.kind).sort(), ['findings', 'guardrails', 'review-rejected', 'waiting'], 'a server that is not signed in is calm: not among them');
    assert.equal(state.home, '/Users/ada');
    assert.ok(state.repos.some((r) => r.sessions.some((s) => s.waitingOn)), 'a session waits on others');
    assert.ok(state.repos.some((r) => r.cloud.git), 'a clone only in iCloud');
    assert.equal(state.orchestrator.session?.live, true);
    assert.equal(state.tokens?.length, 14);
    // The Roadmap is not empty (the site's animations are made from the demo): ideas in each column, repos the demo has, one planned as a task that is on the board.
    const ideas = state.ideas.items;
    assert.deepEqual(['ideas', 'later', 'next-up'].map((c) => ideas.filter((i) => i.column === c && !i.plannedAt).length), [2, 2, 1]);
    const planned = ideas.filter((i) => i.plannedAt);
    assert.equal(planned.length, 1, 'one idea is in the Plan');
    assert.ok(state.tasks.items.some((t) => t.id === planned[0]!.taskId), 'the planned idea’s task is on the board');
    for (const i of ideas) assert.ok(i.repo === null || state.repos.some((r) => r.name === i.repo!.name), `${i.id}: the repo is one the demo has`);
    assert.ok(state.demo.screens[state.terminals[0]!.id], 'the orchestrator tab has a recorded screen');
    assert.equal(findPrivate(JSON.stringify(state)), null, 'nothing from this machine');
    assert.ok(state.limits.fiveHour!.resetsAt > now && state.repos.every((r) => r.sessions.every((s) => (s.startedAt ?? 0) < now)));
    // Two specs, each its own: one waits for the accept, one accepted; both as the board would keep them.
    const specs = state.tasks.items.filter((t) => t.spec).map((t) => t.spec!);
    assert.deepEqual(specs.map((s) => specAccepted(s)), [false, true]);
    for (const s of specs) assert.deepEqual(parseSpec(specText(s)), { parts: { problem: s.problem, discovery: s.discovery, solution: s.solution, requirements: s.requirements } }, 'within the limits');
    for (const part of ['problem', 'discovery', 'solution', 'requirements'] as const) assert.notDeepEqual(specs[0]![part], specs[1]![part], `${part} differs`);
  });

  it('has a finished council to read, a review read yesterday and an analysis, each with a report, and the real catalog', () => {
    const state = demoState(Date.UTC(2026, 9, 30, 15));
    const [council, guide, analysis] = state.reviews.items;
    assert.equal(state.reviews.items.length, 3);
    // A council analysis, already read, with its recommendation, dissent and a challenge round (docs/council.md).
    assert.deepEqual([analysis!.kind, analysis!.status, analysis!.result?.verdict, analysis!.seenAt !== null], ['analysis', 'done', 'proceed-with-changes', true]);
    assert.ok(analysis!.result?.recommendation && analysis!.result.dissent);
    assert.match(state.demo.reports[analysis!.id] ?? '', /^# Council analysis: [\s\S]*\*\*Verdict: PROCEED WITH CHANGES\*\*[\s\S]*## Dissent[\s\S]*## Challenge round/);
    assert.deepEqual(council!.result?.challenges.map((c) => c.outcome), ['upheld', 'dropped']);
    assert.match(state.demo.reports[council!.id] ?? '', /## Challenge round/);
    assert.deepEqual([council!.status, council!.seenAt, council!.result?.verdict, council!.seats.length], ['done', null, 'changes-required', 3]);
    assert.deepEqual([guide!.status, guide!.seats.length, guide!.result?.verdict], ['done', 1, 'accept-with-changes']);
    assert.ok(guide!.seenAt !== null, 'already read');
    assert.deepEqual(state.needsYou.find((n) => n.kind === 'review-rejected'), { kind: 'review-rejected', count: 1, weight: 'informational', newest: { id: council!.id, title: council!.title, verdict: 'changes-required', must: 1 } });
    assert.equal(council!.task, 't5', 'the review is reached from its task');
    for (const review of [council!, guide!]) {
      const report = state.demo.reports[review.id] ?? '';
      assert.match(report, /^# Independent review: /);
      assert.match(report, /\*\*Verdict: [A-Z ]+\*\*/);
      assert.match(report, /Verified: /, 'the findings that stand say how they were verified');
    }
    assert.match(state.demo.reports[council!.id]!, /not verified:\s/, 'a finding whose evidence was not there is dropped');
    // The form offers the presets that ship with Bulbboard.
    assert.deepEqual(state.reviews.catalog?.presets.map((p) => p.id).sort(), ['ai', 'code', 'docs', 'full', 'game', 'kids', 'publish', 'security', 'text', 'ux']);
    assert.equal(state.reviews.catalog?.roles.length, readdirSync(fileURLToPath(new URL('../reviewers/roles', import.meta.url))).filter((f) => f.endsWith('.md')).length, 'the real catalog: one role per file');
    assert.equal(state.reviews.dir, '/Users/ada/.config/bulbboard/reviews');
  });

  it('gives the token chart fourteen calendar days ending today, also late on a day after the clocks went back', () =>
    inTimeZone('Europe/Warsaw', () => {
      // 23:30 on Saturday 31 Oct (CET); the clocks went back on Sunday 25 Oct.
      const days = demoState(Date.parse('2026-10-31T22:30:00Z')).tokens!.map((d) => d.day);
      assert.deepEqual(days, Array.from({ length: 14 }, (_, i) => `2026-10-${String(18 + i).padStart(2, '0')}`));
    }));
});
