// The checkup's two checks on the orchestrator's anchor hook (src/checkup.ts): the hook is in place for every
// source and its script exists, and the anchor builds within the hook's time limit. A failure is said on
// Health, not as "Claude Code changed something" in Calls for you: it is Bulbboard's side. Scratch files only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { anchorHookSettings, HOOK_DEADLINE_MS } from '../src/anchorHook.ts';
import { ANCHOR_HOOK, ANCHOR_TIME, OUTWARD_TIME, runCheckup } from '../src/checkup.ts';
import type { Runner } from '../src/run.ts';
import { type StateInputs, buildState } from '../src/state.ts';
import { result } from './helpers.ts';

const run: Runner = async () => result({ stdout: '' });
const base = { run, timeoutMs: 1000, limits: null, transcripts: null } as const;

describe('checkup: the orchestrator’s anchor hook', () => {
  it('passes with the hook in place for every source, an existing script and a fast anchor', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-anchor-checkup-'));
    try {
      const script = path.join(dir, 'bulbboard.mjs');
      await writeFile(script, '');
      const report = await runCheckup({ ...base, anchor: { settings: anchorHookSettings(process.execPath, script), script, time: async () => 120, outward: async () => 95 } });
      const hook = report.checks.find((c) => c.surface === ANCHOR_HOOK);
      const speed = report.checks.find((c) => c.surface === ANCHOR_TIME);
      const outward = report.checks.find((c) => c.surface === OUTWARD_TIME);
      assert.equal(hook?.ok, true, hook?.detail);
      assert.equal(speed?.ok, true);
      assert.match(speed!.detail, /^Built in 120 ms/);
      assert.equal(outward?.ok, true);
      assert.match(outward!.detail, /^Answered in 95 ms; .*past 4\.5 s the command is refused back to the worker\)\.$/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('fails when a source has no hook, when the script is gone, and says what the orchestrator would lose', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-anchor-checkup-'));
    try {
      const script = path.join(dir, 'bulbboard.mjs');
      await writeFile(script, '');
      const full = anchorHookSettings(process.execPath, script);
      const without = { hooks: { SessionStart: full.hooks.SessionStart.filter((e) => e.matcher !== 'compact') } };
      const missing = await runCheckup({ ...base, anchor: { settings: without, script, time: async () => 5 } });
      const hook = missing.checks.find((c) => c.surface === ANCHOR_HOOK)!;
      assert.equal(hook.ok, false);
      assert.match(hook.detail, /without the hook for: compact\. It would then lose the user's decisions/);
      const none = await runCheckup({ ...base, anchor: { settings: {}, script, time: async () => 5 } });
      assert.match(none.checks.find((c) => c.surface === ANCHOR_HOOK)!.detail, /compact, startup, resume/);

      const gone = await runCheckup({ ...base, anchor: { settings: full, script: path.join(dir, 'nope.mjs'), time: async () => 5 } });
      const check = gone.checks.find((c) => c.surface === ANCHOR_HOOK)!;
      assert.equal(check.ok, false);
      assert.match(check.detail, /nope\.mjs is missing/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('fails an anchor that takes as long as the hook’s own limit, or cannot be built', async () => {
    const settings = anchorHookSettings('node', '/x');
    const slow = await runCheckup({ ...base, anchor: { settings, script: '/x', time: async () => HOOK_DEADLINE_MS } });
    const speed = slow.checks.find((c) => c.surface === ANCHOR_TIME)!;
    assert.equal(speed.ok, false);
    assert.match(speed.detail, /over the hook’s 4\.5 s/);
    for (const time of [async () => null, async () => Promise.reject(new Error('broke'))]) {
      const broken = await runCheckup({ ...base, anchor: { settings, script: '/x', time, outward: time } });
      const check = broken.checks.find((c) => c.surface === ANCHOR_TIME)!;
      assert.equal(check.ok, false);
      assert.match(check.detail, /could not be built/);
      const outward = broken.checks.find((c) => c.surface === OUTWARD_TIME)!;
      assert.equal(outward.ok, false);
      assert.match(outward.detail, /failed on git status: every shell command of a worker would be refused back to it, unchecked/);
    }
    // The outward check of every worker's shell command: as slow as the CLI's own limit, it refuses all of them back to the worker.
    const late = await runCheckup({ ...base, anchor: { settings, script: '/x', time: async () => 5, outward: async () => HOOK_DEADLINE_MS } });
    const outward = late.checks.find((c) => c.surface === OUTWARD_TIME)!;
    assert.equal(outward.ok, false);
    assert.match(outward.detail, /over 4\.5 s: every shell command of a worker would be refused back to it, unchecked/);
    const unchecked = await runCheckup({ ...base, anchor: { settings, script: '/x', time: async () => 5 } });
    assert.equal(unchecked.checks.some((c) => c.surface === OUTWARD_TIME), false, 'not passed, not checked');
  });

  it('is not checked when nothing is passed', async () => {
    const report = await runCheckup(base);
    assert.equal(report.checks.some((c) => c.surface === ANCHOR_HOOK || c.surface === ANCHOR_TIME), false);
  });

  it('says a failure on Health and leaves Calls for you alone', async () => {
    const report = await runCheckup({ ...base, anchor: { settings: {}, script: '/nope', time: async () => HOOK_DEADLINE_MS + 1, outward: async () => null } });
    const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
    const state = buildState({
      roots: [],
      repos: snap([]),
      hiddenRepos: [],
      sessions: snap({ sessions: [], skipped: 0 }),
      mcp: snap({ servers: [], unparsed: [] }),
      findings: snap(null),
      tokensSource: snap(null),
      packages: {} as never,
      orchestratorDir: '/home/dev/.config/bulbboard/orchestrator',
      terminals: [],
      fleet: { maxBackground: 4, busy: false },
      limits: { fiveHour: null, sevenDay: null, readAt: null },
      pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
      settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 90 }, restartNeeded: [], specs: [] } as unknown as StateInputs['settings'],
      setup: null,
      checkup: report,
      tokens: null,
      guardrails: { file: '', max: 40, items: [] },
      operator: 'Ada',
    } as StateInputs);
    assert.ok(state.warnings.some((w) => /without the hook for/.test(w)), state.warnings.join(' | '));
    assert.ok(state.warnings.some((w) => /over the hook’s/.test(w)));
    assert.ok(state.warnings.some((w) => /failed on git status/.test(w)));
    // The fake claude fails its own checks; the anchor's two are not among what Calls for you lists as changed.
    const changed = state.needsYou.find((n) => n.kind === 'checkup');
    assert.ok(changed && changed.kind === 'checkup' && changed.failed.length > 0);
    assert.deepEqual(changed.kind === 'checkup' ? changed.failed.filter((f) => f === ANCHOR_HOOK || f === ANCHOR_TIME || f === OUTWARD_TIME) : null, []);
  });
});
