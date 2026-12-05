// Health (public/health.js, docs/health.md): every item is one short sentence and at most one action, the
// lamp of a passing check is Working and of a problem Calling, and what needs more words is in docs/health.md
// behind a link to a heading that exists. Pure functions on made-up states, tested without a browser; the page
// draws them (test/e2e/health.spec.ts, test/visual/trust.spec.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { HEALTH_ANCHORS, HEALTH_TEXT_MAX, awakeLine, claudeChecks, claudeLine, claudeNeeds, claudeSetupText, groupOpen, healthCount, healthLamp, healthTiles, mcpGroups, mcpText, setupFix, setupView, tileLamp, tileWord, setupItemState, setupItems, setupSwitch, skillsItem, stepFromItems, usageState, terminalEnded, trustAsk, trustErrorText, trustText } from '../public/health.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { lampLook } from '../public/dom.js';
import { OUTLIVED_CHECK, outlivedCheck } from '../src/checkup.ts';
import { demoState } from '../src/demo.ts';
import { lawSandboxTile } from '../src/healthTile.ts';
import { MAX_SEEN, configPassedTile, configSeenTile, configTile } from '../src/configWatch.ts';
import { GH_INSTALL, GH_LOGIN, ghTile } from '../src/ghReady.ts';
import { PersonGate } from '../src/personOnly.ts';

type Any = any;
const tilde = (p: string) => p.replace('/Users/ada', '~');
const product = (agent: string) => agent;
const NOW = Date.UTC(2026, 10, 26, 10, 0);
const LONG = 'a'.repeat(300);

/** The demo's state with every problem Health can name at once, and the same with none. */
function troubled(): Any {
  const s: Any = demoState(NOW);
  s.mcp = [
    { name: 'claude.ai Gmail', health: 'needs-auth', statusText: '! Needs authentication' },
    { name: 'playwright', health: 'failed', statusText: '✗ Failed to connect' },
    { name: 'filesystem', health: 'connected', statusText: '✓ Connected' },
  ];
  const outlived = outlivedCheck({ sessions: [{ name: 'the orchestrator', why: 'daemon-before-login' }, { name: 'pixel-tasks-board', why: 'orphaned' }], daemon: { pid: 6788, stopAny: true } });
  s.checkup = {
    ...s.checkup,
    checks: [...s.checkup.checks, outlived, outlivedCheck({ sessions: [{ name: 'w1', why: 'before-login' }] }), { surface: 'Flags: --bg, --resume, --name, --model, --effort', ok: false, detail: LONG }],
    folders: [{ path: '/Users/ada/Documents/app', protectedBy: 'Documents', icloud: true }],
    wsl: { idle: LONG, files: LONG },
    mods: { mods: ['m'], managed: false, text: LONG, advice: LONG },
  };
  for (const name of Object.keys(s.sources)) s.sources[name] = { ...s.sources[name], error: LONG, updatedAt: NOW };
  s.cleanup = { ...s.cleanup, error: LONG };
  s.leftovers = { ...s.leftovers, error: LONG };
  s.settings = { ...s.settings, restartNeeded: ['port'] };
  s.warnings = [LONG];
  s.setup = { ...s.setup, claudeVersion: null, statusLine: 'none', skills: { stale: ['a', 'b', 'c', 'd', 'e'], missing: ['f', 'g', 'h'] }, skill: false, claudeMd: false };
  s.startAtLogin = null;
  s.limits = { ...s.limits, pauseAt: { fiveHour: 90, sevenDay: 90 } };
  return s;
}

/** Health's tile after `times` requests from inside a session were refused (src/personOnly.ts), the last a page-only action. */
async function refusedTile(times: number): Promise<Any> {
  // A clock a second on per call: each refusal is a line, so each sender is named.
  let t = 0;
  const gate = new PersonGate({ origin: async () => ({ from: 'session', sender: 202, sessionId: 'worker' }), processName: async () => 'curl', log: () => {}, now: () => (t += 1_000) });
  for (let i = 0; i < times; i++) await gate.check('settings.update', { remoteAddress: '127.0.0.1', remotePort: 50000 + i, localPort: 4747 });
  return gate.tile();
}

/** Every sentence Health says for `state`, by where it says it. */
function sentences(state: Any, extra: Any = {}): Array<[string, string]> {
  const setup = setupItems(state, product) as Any[];
  const out: Array<[string, string]> = [];
  for (const t of healthTiles(state, { tilde, setup, untrusted: extra.untrusted ?? [] })) out.push([`tile ${t.title}`, t.text]);
  for (const i of setup) out.push([`setup ${i.label}`, i.text]);
  // A server's status is Claude Code's own word with its glyph ("! Needs authentication"): the glyph is no sentence end.
  for (const m of state.mcp ?? []) out.push([`mcp ${m.name}`, mcpText(m).replace(/^[^\p{L}\p{N}]+\s*/u, '')]);
  for (const f of state.trust?.folders ?? []) out.push([`trust ${f.name}`, trustText(f, tilde)]);
  out.push(['claude', claudeLine(state.checkup)]);
  return out;
}

/** `state` with claude not on the server's PATH (src/agentChoice.ts agentCards), as the LaunchAgent saw it before setup recorded one. */
const offPath = (state: Any): Any => ({ ...state, setup: { ...state.setup, claudeVersion: null, agents: state.setup.agents.map((a: Any) => (a.id === 'claude' ? { ...a, onPath: false } : a)) } });

describe('why Claude Code does not start, on the page', () => {
  it('Health says claude is not on the server’s PATH and names setup, where it would say it does not answer; a terminal shows a non-zero exit code and where to look', () => {
    const line = (state: Any) => (setupItems(state, product) as Any[])[0];
    assert.deepEqual(line(offPath(demoState(NOW))), { ok: false, label: 'claude', text: "Not on the server's PATH: run bulbboard setup in a terminal where it works." });
    assert.equal(line({ ...demoState(NOW), setup: { ...demoState(NOW).setup, claudeVersion: null } }).text, 'Does not answer: install it and sign in.', 'on the PATH, but no answer');
    // The setup guide's Sign in step shows claudeSetupText too (public/app.js): one text for both.
    for (const state of [demoState(NOW), offPath(demoState(NOW)), { ...demoState(NOW), setup: { ...demoState(NOW).setup, claudeVersion: null } }] as Any[]) {
      assert.equal(line(state).text, claudeSetupText(state.setup), 'Health and the guide say the same');
    }
    for (const [code, shown] of [[127, /^This terminal ended with exit code 127\. If it ended at once, Health and the server log/], [0, /^This terminal ended\. Close the tab/], [null, /^This terminal ended\. Close the tab/]] as const) {
      assert.match(terminalEnded(code), shown, String(code));
    }
  });
});

describe('Health › Claude Code says one line first, then only what needs you', () => {
  it('works with the version, or how many surfaces changed; a check that could not be told is no problem and never a "?"', () => {
    const ok = { surface: 'a', ok: true, detail: 'fine' };
    const unknown = { surface: 'Flags', ok: null, detail: 'Claude Code 2.1.999 is newer than 2.1.332.' };
    const bad = { surface: 'Job files (~/.claude/jobs/<id>/state.json)', ok: false, detail: 'long', short: 'Job files changed.', docs: 'changed-surface' };
    const rows: Array<[Array<unknown>, RegExp, string[]]> = [
      [[ok, unknown], /^Works with Claude Code 2\.1\.999$/, []],
      [[ok, bad, { ...bad, surface: 'Transcripts', short: undefined, docs: undefined }], /^Claude Code 2\.1\.999: 2 surfaces changed\.$/, ['Job files changed.', 'Claude Code changed something Bulbboard reads.']],
    ];
    for (const [checks, line, needs] of rows) {
      const report: Any = { agent: 'claude', version: '2.1.999', checks };
      assert.match(claudeLine(report), line);
      assert.deepEqual((claudeNeeds(report) as Any[]).map((n) => n.text), needs);
      // The tiles of Health say the same, from the same function: no second filter or fallback text to drift.
      const state: Any = { ...demoState(NOW), mcp: [], checkup: report };
      const tiles = (healthTiles(state, { tilde, setup: [], untrusted: [] }) as Any[]).filter((t) => (claudeNeeds(report) as Any[]).some((n) => n.name === t.title));
      // Named without the path in brackets; the whole surface is in its tooltip.
      assert.deepEqual(tiles.map((t) => t.title), needs.map((n) => (n === 'Job files changed.' ? 'Job files' : 'Transcripts')));
      assert.deepEqual(tiles.map((t) => [t.text, t.docs]), (claudeNeeds(report) as Any[]).map((n) => [n.text, n.docs]));
      const words = (claudeChecks(report) as Any[]).map((c) => c.word);
      assert.equal(words.length, checks.length, 'the details list every check');
      assert.ok(words.every((w: string) => ['ok', 'changed', 'not checked'].includes(w)), words.join());
    }
    assert.equal((claudeChecks({ checks: [unknown] } as Any) as Any[])[0].word, 'not checked');
  });
});

describe('Plan usage says one true thing', () => {
  it('is set up, waiting, kept by your own status line or not set up, from the status line and whether a reading came: one state for the guide, the Setup chip, the sidebar and Health', () => {
    const rows: Array<[string, number | null, string, RegExp, boolean]> = [
      ['bulbboard', null, 'done', /^Waiting for the first reading: it arrives with the next reply of any Claude Code session\.$/, true],
      ['bulbboard', NOW, 'done', /^Read from the status line\.$/, true],
      ['wrapped', null, 'done', /^Waiting for the first reading: it arrives with the next reply of any Claude Code session\.$/, true],
      ['wrapped', NOW, 'done', /^Read through the status line, yours kept\.$/, true],
      // Its script is gone (a Cellar a brew upgrade removed): no reading can arrive, whatever came before.
      ['stale', null, 'needs-you', /^Its status line runs a Bulbboard or a node that is gone, so no readings arrive\.$/, false],
      ['stale', NOW, 'needs-you', /^Its status line runs a Bulbboard or a node that is gone, so no readings arrive\.$/, false],
      ['other', null, 'needs-you', /^Your own status line does not feed it\.$/, false],
      ['other', NOW, 'done', /^Readings arrive through your own status line\.$/, true],
      ['none', null, 'todo', /^No status line, so usage is unknown/, false],
      // Readings stay for days after the status line was removed or replaced: old, so not "unknown", and not done.
      ['none', NOW, 'todo', /^No status line now: the last reading is old and gets no newer\.$/, false],
    ];
    for (const [statusLine, readAt, state, text, ok] of rows) {
      const s: Any = demoState(NOW);
      s.setup = { ...s.setup, statusLine };
      s.limits = { ...s.limits, readAt };
      const got = usageState(s.setup, s.limits);
      assert.equal(got.state, state, `${statusLine}, reading ${readAt}`);
      assert.match(got.text, text, `${statusLine}, reading ${readAt}`);
      // Health's Setup list says the same sentence and the same truth.
      const health = (setupItems(s, product) as Any[]).find((i) => i.label === 'Plan usage');
      assert.deepEqual([health.ok, health.text], [ok, got.text], `Health, ${statusLine}, reading ${readAt}`);
    }
  });
});

describe('the states of the guide’s items and steps have one owner', () => {
  it('an item is to do when it can be made, not available where it cannot, and done otherwise; plan usage by what is set up and read, a status line that cannot be written needs you', () => {
    const item = (id: string, canApply: boolean, unavailable: string | null = null) => ({ id, canApply, unavailable });
    const rows: Array<[string, Any, string | null, number | null, string]> = [
      ['a change that can be made', item('guardrails', true), null, null, 'todo'],
      ['not available here', item('login', false, 'Not on this system.'), null, null, 'unavailable'],
      ['nothing left to make', item('cli', false), null, null, 'done'],
      ['plan usage to set up', item('statusline', true), 'none', null, 'todo'],
      ['plan usage: your own status line, kept, no reading (it can be wrapped: needs you, with its button)', item('statusline', true), 'other', null, 'needs-you'],
      ['plan usage: your own status line, readings arrive (nothing to press)', item('statusline', true), 'other', NOW, 'done'],
      ['plan usage: your own status line that cannot be wrapped, no reading', item('statusline', false), 'other', null, 'needs-you'],
      ['plan usage: your own status line, readings arrive', item('statusline', false), 'other', NOW, 'done'],
      ['plan usage: Bulbboard’s script is gone, and it can be pointed at this install', item('statusline', true), 'stale', null, 'needs-you'],
      ['plan usage: Bulbboard’s script is gone, a reading from before does not hide it', item('statusline', true), 'stale', NOW, 'needs-you'],
      ['plan usage: Bulbboard’s script is gone and cannot be repointed here (a run from npx)', item('statusline', false), 'stale', null, 'needs-you'],
      // A line that works is done though the server could point it at this install: the sidebar shows its readings too.
      ['plan usage: Bulbboard’s, an older form that could be rewritten, readings arrive', item('statusline', true), 'bulbboard', NOW, 'done'],
      ['plan usage: around your own, pointing at another install that is still there, readings arrive', item('statusline', true), 'wrapped', NOW, 'done'],
      ['plan usage: around your own, pointing at another install, no reading yet', item('statusline', true), 'wrapped', null, 'done'],
      ['plan usage: no status line now, an old reading left', item('statusline', true), 'none', NOW, 'todo'],
      ['plan usage: around your own, set', item('statusline', false), 'wrapped', null, 'done'],
      ['plan usage: Bulbboard’s, no reading yet', item('statusline', false), 'bulbboard', null, 'done'],
      ['plan usage: nothing to write and no status line (settings.json unreadable, a run from npx)', item('statusline', false), 'none', null, 'needs-you'],
    ];
    for (const [what, it, statusLine, readAt, state] of rows) {
      assert.equal(setupItemState(it, statusLine ? { statusLine } : null, { readAt }), state, what);
    }
    // A change that fixes something wrong (an old command that hides the installed one) needs you; it is not a power to switch on.
    assert.equal(setupItemState({ ...item('cli', true), fix: 'Remove the old command' } as Any, null, { readAt: null }), 'needs-you');
  });

  it('a power’s switch is on when it is set up and flips to take the change back, off when it is not and flips to make it; where there is nothing to do it cannot be flipped', () => {
    const power = (canApply: boolean, canUndo: boolean) => ({ canApply, canUndo, unavailable: null });
    const rows: Array<[string, Any, string, { on: boolean; flip: string | null }]> = [
      ['set up, can be taken back', power(false, true), 'done', { on: true, flip: 'undo' }],
      ['done with nothing of Bulbboard’s to take back (your own status line that feeds plan usage)', power(true, false), 'done', { on: true, flip: null }],
      ['to do', power(true, false), 'todo', { on: false, flip: 'apply' }],
      ['to do, part of it set already', power(true, true), 'todo', { on: false, flip: 'apply' }],
      ['needs you, and can be made (your own status line, a script that is gone)', power(true, true), 'needs-you', { on: false, flip: 'apply' }],
      ['needs you, and nothing can be made here (settings.json unreadable)', power(false, false), 'needs-you', { on: false, flip: null }],
      ['not available here', { canApply: true, canUndo: false, unavailable: 'Not on this system.' }, 'unavailable', { on: false, flip: null }],
    ];
    for (const [what, it, state, want] of rows) assert.deepEqual(setupSwitch(it, state as Any), want, what);
  });

  it('what needs you and can be cleared by one change gets a button named by what it does; everything else keeps its switch', () => {
    const it_ = (id: string, canApply: boolean, more: Record<string, unknown> = {}) => ({ id, canApply, unavailable: null, ...more });
    const rows: Array<[string, Any, string | null, string, string | null]> = [
      ['your own status line that does not feed it', it_('statusline', true), 'other', 'needs-you', 'Add the reading to my status line'],
      ['a status line whose Bulbboard or node is gone', it_('statusline', true), 'stale', 'needs-you', 'Point it at this install'],
      ['needs you, nothing can be written (settings.json unreadable)', it_('statusline', false), 'other', 'needs-you', null],
      ['plan usage to do: a switch', it_('statusline', true), 'none', 'todo', null],
      ['plan usage done, around your own: its switch takes it back', it_('statusline', false), 'wrapped', 'done', null],
      ['an old command that hides the installed one: the server names the fix', it_('cli', true, { fix: 'Remove the old command' }), null, 'needs-you', 'Remove the old command'],
      ['not available here', it_('statusline', true, { unavailable: 'Not on this system.' }), 'other', 'needs-you', null],
      ['a power to switch on', it_('council', true), null, 'todo', null],
    ];
    for (const [what, item, statusLine, state, want] of rows) assert.equal(setupFix(item, statusLine ? { statusLine } : null, state as Any), want, what);
  });

  it('a step is what its items say, so its lamp and theirs never differ: needs you first, then to do, else done; none left to go by is no answer', () => {
    const rows: Array<[string[], string | null]> = [
      [['done', 'done'], 'done'],
      [['done', 'todo', 'needs-you'], 'needs-you'],
      [['done', 'todo'], 'todo'],
      [['done', 'unavailable'], 'done'],
      [['unavailable'], null],
      [[], null],
    ];
    for (const [states, step] of rows) assert.equal(stepFromItems(states as Any), step, states.join());
  });
});

/** The limit as the task set it: one short sentence is at most 100 characters (public/health.js HEALTH_TEXT_MAX may be lower, never higher). */
const LIMIT = 100;

describe('Health says one short sentence per item', () => {
  it(`no sentence is longer than ${LIMIT} characters or runs on into a second one, in the quiet state and in the troubled one`, async () => {
    const quiet: Any = demoState(NOW);
    const trust = troubled().trust;
    const refused = { ...trust, folders: trust.folders.map((f: Any, i: number) => (i === 0 ? { ...f, trusted: false, refused: LONG } : i === 1 ? { ...f, trusted: true, by: 'repo', from: '/Users/ada/work/a-repo-with-a-rather-long-folder-name-main' } : { ...f, trusted: true, by: 'parent', from: '/Users/ada/work' })) };
    const all = [
      ...sentences(quiet),
      ...sentences(troubled(), { untrusted: [{ kind: 'reviews', folder: '/Users/ada/.config/bulbboard/reviews' }, { kind: 'orchestrator', folder: '/Users/ada/.config/bulbboard/orchestrator' }] }),
      ...sentences({ ...troubled(), trust: refused, lawResearch: lawSandboxTile({ state: 'blocked', claude: '2.1.400', why: LONG }) }),
      ...sentences({ ...troubled(), lawResearch: lawSandboxTile({ state: 'checking', claude: '2.1.400' }) }),
      ...sentences({ ...troubled(), personOnly: await refusedTile(1) }),
      ...sentences({ ...troubled(), personOnly: await refusedTile(1234) }),
      ...sentences({ ...troubled(), configChange: configTile({ who: 'fix-the-login-redirect-of-the-settings-page', at: 1, lines: ['/Users/ada/.claude/settings.json changed'] }) }),
      ...[1, MAX_SEEN].flatMap((n) => sentences({ ...troubled(), configSeen: configSeenTile(Array.from({ length: n }, () => ({ who: 'w1', at: 1, lines: ['/Users/ada/.claude/settings.json changed'], seen: { how: 'not-held' as const }, seenAt: 1 }))) })),
      ...sentences({ ...troubled(), ghReady: ghTile(`The GitHub CLI (gh) is not installed or not on Bulbboard's PATH. ${GH_INSTALL}`) }),
      ...(['bulbboard', 'wrapped', 'stale', 'other', 'none'] as const).flatMap((statusLine) => sentences({ ...quiet, setup: { ...quiet.setup, statusLine, skills: { stale: [], missing: ['x', 'y', 'z'] } } })),
      ...sentences(offPath(troubled())),
    ];
    assert.ok(all.length > 40, `the states exercise every item (${all.length})`);
    assert.ok(HEALTH_TEXT_MAX <= LIMIT, `the page's own limit (${HEALTH_TEXT_MAX}) is not above ${LIMIT}`);
    const tooLong = all.filter(([, text]) => text.length > LIMIT).map(([where, text]) => `${where} (${text.length}): ${text}`);
    const runOn = all.filter(([, text]) => /[.!?]\s+\S/.test(text)).map(([where, text]) => `${where}: ${text}`);
    assert.deepEqual(tooLong, [], 'sentences over the limit');
    assert.deepEqual(runOn, [], 'items of more than one sentence');
  });

  it('the Keep awake line, the trust confirmation and the other fixed sentences are short too', () => {
    const lines = [
      ...(['off', 'while-working', 'always'] as const).flatMap((mode) => [
        awakeLine({ mode, running: false }, 0),
        awakeLine({ mode, running: true, since: NOW, stopsAt: mode === 'always' ? null : NOW + 120_000 }, 0),
        awakeLine({ mode, running: true, since: NOW }, 2),
        awakeLine({ mode, running: true, tool: 'systemd-inhibit', problem: LONG }, 1),
      ]).map((l: Any) => l.text),
      trustAsk(['~/work/some-long-folder-name']),
      trustAsk(['a', 'b', 'c']),
      trustErrorText('/Users/ada/.claude.json', tilde),
      skillsItem({ stale: ['a', 'b', 'c', 'd'], missing: [] }).text,
    ];
    for (const text of lines) assert.ok(text.length <= LIMIT && !/[.!?]\s+\S/.test(text), text);
    assert.match(awakeLine({ mode: 'while-working', running: true, since: NOW, stopsAt: NOW + 120_000 }, 0).text, /^Awake until .+ unless a session starts\.$/, 'says when it stops');
    assert.equal(awakeLine({ mode: 'always', running: true, since: NOW, stopsAt: NOW + 120_000 }, 0).text, 'Awake.', 'always has no stop');
  });
});

describe('the lamps of Health', () => {
  it('what works is lit gold, what needs you calls, what failed fails, what is off or unknown is Quiet: one rule in every list of Health', () => {
    const rows: Array<[string, string]> = [
      ['ok', 'busy'],
      ['warn', 'waiting'],
      ['bad', 'failed'],
      ['off', 'quiet'],
      ['unknown', 'quiet'],
    ];
    for (const [state, look] of rows) assert.equal(lampLook(healthLamp(state)), look, state);
    // Keep awake: held off works (gold), allowed is off, a problem calls; the word beside it says which.
    const awake = (k: string) => awakeLine(k === 'on' ? { mode: 'always', running: true } : k === 'running' ? { mode: 'while-working', running: true, stopsAt: NOW + 1 } : k === 'off' ? { mode: 'off', running: false } : k === 'idle' ? { mode: 'while-working', running: false } : { mode: 'always', running: true, problem: 'x' }, 0);
    assert.deepEqual(
      ['on', 'running', 'off', 'idle', 'problem'].map((k) => [lampLook(healthLamp(awake(k).lamp)), awake(k).word]),
      [['busy', 'held off'], ['busy', 'held off'], ['quiet', 'allowed'], ['quiet', 'allowed'], ['waiting', 'needs you']],
    );
    // MCP: connected gold with no word (its group says it), not signed in and unknown Quiet, failed Fails.
    const { notConnected, connected } = mcpGroups([
      { name: 'claude.ai Gmail', health: 'connected' },
      { name: 'claude.ai Asana', health: 'needs-auth' },
      { name: 'plugin:github:github', health: 'failed' },
      { name: 'odd', health: 'unknown' },
    ]) as Any;
    assert.deepEqual(
      [...connected.tiles, ...notConnected.lead, ...notConnected.tiles].map((t: Any) => [t.name, lampLook(t.lamp), t.word, t.tone]),
      [['Gmail', 'busy', null, 'ok'], ['plugin:github:github', 'failed', 'failed', 'bad'], ['Asana', 'quiet', 'not signed in', 'off'], ['odd', 'quiet', 'unknown', 'off']],
    );
    // Setup: what is done is lit gold, through the same rule (the page draws healthLamp('ok') with the word done).
    assert.deepEqual((setupView(setupItems(demoState(NOW), product)) as Any).tiles.map((t: Any) => t.title), (setupItems(demoState(NOW), product) as Any[]).filter((i) => i.ok).map((i) => i.label));
  });

  it('a top tile calls when it asks you to act and fails when something failed, unless its own word says it needs you', () => {
    // The tile, its look, and the word beside its lamp (null: the look's own word); a lamp never stands without one.
    const rows: Array<[Any, string, string | null]> = [
      [{ tone: 'warn' }, 'waiting', null],
      [{ tone: 'bad' }, 'failed', null],
      [{ tone: 'bad', word: 'needs you' }, 'waiting', 'needs you'],
      [{ tone: 'warn', word: 'needs you' }, 'waiting', 'needs you'],
      // Only informs (a folder in iCloud, a warning) or passes by itself: unlit, as the Health lamp does not count it.
      [{ tone: 'warn', informational: true }, 'quiet', 'worth a look'],
      [{ tone: 'bad', passing: true }, 'quiet', 'checking'],
    ];
    for (const [t, look, word] of rows) assert.deepEqual([lampLook(tileLamp(t)), tileWord(t)], [look, word], JSON.stringify(t));
  });

  it('every problem tile calls (warn or bad) and carries one action: a link to docs/health.md or the server\'s button, never both', async () => {
    const state = { ...troubled(), lawResearch: lawSandboxTile({ state: 'blocked', claude: '2.1.400', why: 'x' }), personOnly: await refusedTile(2) };
    const tiles = healthTiles(state, { tilde, setup: setupItems(state, product), untrusted: [{ kind: 'reviews', folder: '/Users/ada/r' }] }) as Any[];
    assert.ok(tiles.length >= 15);
    // A session that tried a person-only route: the server's words, the link to docs/health.md and the details as the tip.
    const refused = tiles.find((t) => t.title === 'A session tried to act as you');
    assert.deepEqual([refused?.tone, refused?.text, refused?.docs, /^The last: settings\.update, sent by curl/.test(refused?.tip ?? '')], ['bad', 'It sent a request as you 2 times; Bulbboard gave it none of your rights.', 'refused-requests', true]);
    assert.equal(healthTiles({ ...state, personOnly: null }, { tilde, setup: setupItems(state, product), untrusted: [] }).some((t: Any) => t.docs === 'refused-requests'), false);
    // Claude Code's configuration changed: the server's words, the changes as the tip, and the button that acknowledges it.
    const changed = healthTiles({ ...state, configChange: configTile({ who: 'w1', at: 1, lines: ['/Users/ada/.claude/settings.json changed'] }) }, { tilde, setup: [], untrusted: [] }).find((t: Any) => t.action?.name === 'config.acknowledge') as Any;
    assert.deepEqual([changed?.tone, changed?.title, changed?.text, changed?.action.label, changed?.tip.startsWith('/Users/ada/.claude/settings.json changed (found when w1 started or resumed). ')], ['bad', "Claude Code's configuration changed", 'Workers are not started or resumed until you look at it.', 'I have seen it', true]);
    assert.equal(changed?.word, 'needs you', 'the mark says what the person does, not that something failed');
    // gh not ready for push-branch: the server's words, the fix as the tip, and the link to its section of docs/health.md.
    const gh = healthTiles({ ...state, ghReady: ghTile(`The GitHub CLI (gh) is not logged in to github.com. ${GH_LOGIN}`) }, { tilde, setup: [], untrusted: [] }).find((t: Any) => t.docs === 'github-cli') as Any;
    assert.deepEqual([gh?.tone, gh?.title, gh?.text, gh?.tip], ['warn', 'GitHub CLI not ready for push-branch', 'Workers cannot push or open pull requests without asking.', `The GitHub CLI (gh) is not logged in to github.com. ${GH_LOGIN}`]);
    assert.equal(healthTiles({ ...state, ghReady: null }, { tilde, setup: [], untrusted: [] }).some((t: Any) => t.docs === 'github-cli'), false);
    // A change Claude Code made by itself passed: a quiet tile with what changed folded, which calls nobody and counts nowhere.
    const pass = { who: 'w1', at: 1, file: '/Users/ada/.claude/settings.json', lines: ['+ model = "b"'] };
    const passed = healthTiles({ ...state, configPassed: configPassedTile([pass]) }, { tilde, setup: [], untrusted: [] }).find((t: Any) => t.title === 'Claude Code changed its own configuration') as Any;
    assert.deepEqual([passed?.informational, passed?.action, passed?.details?.slice(1), healthCount([passed]).n], [true, undefined, ['  + model = "b"'], 0]);
    // Any other change that holds no worker now (the hold off, or acknowledged): the same quiet tile, with no button.
    const change = { who: 'w1', at: 1, lines: ['/Users/ada/.claude/settings.json changed'], details: { '/Users/ada/.claude/settings.json': ['+ hooks.Stop = []'] }, seen: { how: 'not-held' as const }, seenAt: 1 };
    const seen = healthTiles({ ...state, configSeen: configSeenTile([change]) }, { tilde, setup: [], untrusted: [] }).find((t: Any) => t.title === "Changes to Claude Code's configuration") as Any;
    assert.deepEqual([seen?.informational, seen?.action, seen?.details?.slice(1), healthCount([seen]).n], [true, undefined, ['  /Users/ada/.claude/settings.json', '    + hooks.Stop = []'], 0]);
    for (const t of [...tiles, changed, gh]) {
      assert.ok(['warn', 'bad'].includes(t.tone), t.title);
      assert.ok(!(t.action && t.docs), `${t.title}: one action`);
      assert.ok(!(t.action && t.fix), `${t.title}: one button`);
      assert.equal(lampLook(tileLamp(t)) !== 'quiet', healthCount([t]).n === 1, `${t.title}: lit exactly when counted`);
      // No path and no command on the page (docs/design-system.md, no walls of text).
      assert.doesNotMatch(`${t.title} ${t.text}`, /\/Users\/|~\/|\brun (?:bulbboard|npm|claude)\b/, t.title);
    }
  });

  it('at the top only what you can act on, once: no MCP server (they have their section), and what a Bulbboard power fixes names it as its button', () => {
    const state = troubled();
    const tiles = healthTiles(state, { setup: setupItems(state, product), untrusted: [{ kind: 'reviews', folder: '/Users/ada/.config/bulbboard/reviews' }, { kind: 'orchestrator', folder: '/Users/ada/.config/bulbboard/orchestrator' }] }) as Any[];
    assert.deepEqual(tiles.filter((t) => /gmail|playwright|filesystem/i.test(t.title)), [], 'no server is a tile at the top');
    const fixes = tiles.filter((t) => t.fix).map((t) => [t.title, t.fix.id, t.fix.label]);
    assert.deepEqual(fixes, [
      ['Plan usage', 'statusline', 'Set up plan usage'],
      ['Findings', 'skill', 'Set up findings'],
      ['Reviews folder', 'trust', 'Trust the reviews folder'],
      ['Orchestrator folder', 'trust', 'Trust the orchestrator folder'],
    ]);
    assert.equal(tiles.find((t) => t.title === 'Reviews folder')?.text, 'Reviews cannot start until you trust it.');
    // A repo folder is named by its last part, not its path.
    assert.ok(tiles.some((t) => t.title === 'Repo folder app'), tiles.map((t) => t.title).join(' | '));
    // Start at login off is a power too; on, or not on this system, it is no tile.
    const login = (startAtLogin: Any) => (setupItems({ ...demoState(NOW), startAtLogin }, product) as Any[]).find((i) => i.label === 'Start at login');
    assert.deepEqual(login({ file: '/Users/ada/Library/LaunchAgents/b.plist', on: false }).fix, { id: 'login', label: 'Start it at login' });
    assert.equal(login({ file: '/Users/ada/Library/LaunchAgents/b.plist', on: true }).fix, undefined);
  });
});

describe('Health’s MCP servers', () => {
  const server = (name: string, health: string) => ({ name, health });
  const failedIn = (servers: Any[]) => servers.some((s) => s.health === 'failed');
  it('over 12 are two groups, Not connected (failed first, leading the group) and Connected, each with its count; fewer are plain tiles; the lede and the summary say each state by its word, and only a failure fails', () => {
    const rows: Array<[string, Any[], string, number, string, boolean, number, boolean]> = [
      ['a crowded Mac', [...Array.from({ length: 22 }, (_, i) => server(`c${i}`, 'connected')), ...Array.from({ length: 13 }, (_, i) => server(`n${i}`, 'needs-auth')), server('plugin:github:github', 'failed')], '36 servers: 22 connected, 1 failed and 13 not signed in.', 14, '13 not signed in and 1 failed; sign in from Claude Code when you need one.', true, 22, true],
      ['all connected', [server('a', 'connected'), server('b', 'connected')], 'All 2 connected.', 0, '', false, 2, false],
      ['only not signed in: calm, closed by default', [server('a', 'needs-auth'), server('b', 'connected')], '2 servers: 1 connected and 1 not signed in.', 1, '1 not signed in; sign in from Claude Code when you need one.', false, 1, false],
      ['failed and unknown', [server('a', 'failed'), server('b', 'unknown'), server('c', 'failed')], '3 servers: 2 failed and 1 unknown.', 3, '2 failed and 1 unknown.', true, 0, false],
      ['12 servers: no groups yet', Array.from({ length: 12 }, (_, i) => server(`c${i}`, 'connected')), 'All 12 connected.', 0, '', false, 12, false],
      ['13 servers: groups', Array.from({ length: 13 }, (_, i) => server(`c${i}`, i ? 'connected' : 'needs-auth')), '13 servers: 12 connected and 1 not signed in.', 1, '1 not signed in; sign in from Claude Code when you need one.', false, 12, true],
    ];
    for (const [what, servers, lede, down, summary, needsYou, up, grouped] of rows) {
      const g = mcpGroups(servers) as Any;
      assert.equal(g.lede, lede, what);
      assert.equal(g.grouped, grouped, `${what}: groups only over 12 servers`);
      if (!failedIn(servers)) assert.doesNotMatch(g.lede, /fail|not work/, `${what}: nothing failed, so the lede says nothing fails`);
      assert.deepEqual([g.notConnected.count, g.notConnected.summary, g.notConnected.needsYou, g.connected.count], [down, summary, needsYou, up], what);
      assert.equal(g.notConnected.lead.length + g.notConnected.tiles.length, down, `${what}: every server that does not work is a tile`);
      assert.equal(lampLook(g.notConnected.lamp), needsYou ? 'failed' : 'quiet', `${what}: the group's summary lamp is its worst`);
      for (const text of [g.lede, g.notConnected.summary]) assert.ok(text.length <= 100 && !/[.!?]\s+\S/.test(text), `${what}: one short sentence: ${text}`);
    }
    // The one that failed says one short sentence, never Claude Code's raw error.
    const failed = (mcpGroups([{ name: 'x', health: 'failed', statusText: '✗ Failed to connect — HTTP 400: Authorization header is badly formatted' }]) as Any).notConnected.lead[0];
    assert.equal(failed.text, 'Claude Code could not connect to it.');
    // Names without "claude.ai ", in order.
    assert.deepEqual((mcpGroups([server('claude.ai Slack', 'connected'), server('claude.ai Asana', 'connected')]) as Any).connected.tiles.map((t: Any) => t.name), ['Asana', 'Slack']);
  });

  it('a group opens as you left it, else open when it holds a failure and closed when it is all calm', () => {
    const rows: Array<[boolean | undefined, boolean, boolean]> = [
      [undefined, true, true],
      [undefined, false, false],
      [false, true, false],
      [true, false, true],
    ];
    for (const [saved, needsYou, open] of rows) assert.equal(groupOpen(saved, needsYou), open, `${saved} ${needsYou}`);
  });
});

describe('Health’s Setup section', () => {
  it('shows only what is done; the lede counts what is left at the top, an item this system does not have counts for nothing', () => {
    const item = (ok: boolean, unavailable = false) => ({ ok, label: `${ok}-${unavailable}`, text: 't', ...(unavailable ? { unavailable } : {}) });
    const rows: Array<[Any[], string, number]> = [
      [[item(true), item(true)], 'Everything is set up.', 2],
      [[item(true), item(false), item(false), item(true), item(false, true)], '2 of 4 done; the other 2 are at the top.', 2],
      [[item(true), item(false)], '1 of 2 done; the other 1 is at the top.', 1],
    ];
    for (const [items, lede, done] of rows) {
      const view = setupView(items) as Any;
      assert.equal(view.lede, lede);
      assert.equal(view.tiles.length, done);
    }
  });
});

describe('what Health leaves to docs/health.md', () => {
  const docs = readFileSync(new URL('../docs/health.md', import.meta.url), 'utf8');
  const headings = new Set([...docs.matchAll(/^## (.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/\s/g, '-')));

  it('every heading Health links to exists there', () => {
    for (const anchor of HEALTH_ANCHORS as string[]) assert.ok(headings.has(anchor), `docs/health.md has "## ${anchor}"`);
  });

  it('every docs anchor a tile or a check names is one of them', () => {
    const state = troubled();
    const used = new Set<string>();
    for (const t of healthTiles(state, { tilde, setup: setupItems(state, product), untrusted: [{ kind: 'reviews', folder: '/r' }] }) as Any[]) if (t.docs) used.add(t.docs);
    for (const c of [outlivedCheck({ sessions: [{ name: 'w', why: 'orphaned' }] }), outlivedCheck({ sessions: [{ name: 'w', why: 'daemon-before-login' }] })]) used.add(c.docs!);
    assert.ok(used.size >= 8, [...used].join(', '));
    for (const anchor of used) assert.ok((HEALTH_ANCHORS as string[]).includes(anchor), `${anchor} is a listed heading`);
  });

  it('the outlived-login check says its short sentence and where the long one is', () => {
    const check = outlivedCheck({ sessions: [{ name: 'w1', why: 'before-login' }] });
    assert.equal(check.surface, OUTLIVED_CHECK);
    assert.equal(check.short, 'A session started before you logged in again.');
    assert.equal(check.docs, 'old-login');
    // Health shows that sentence, and the check's own long words as the tooltip, not the changed-surface one.
    const state = troubled();
    const tiles = healthTiles(state, { tilde, setup: [], untrusted: [] }) as Any[];
    const tile = tiles.find((t) => t.title === OUTLIVED_CHECK && t.docs === 'old-login');
    assert.equal(tile?.text, 'The background service started before you logged in again.');
    assert.match(tile?.tip, /^Claude Code's background service \(process 6788\) started before you logged in again/);
    assert.equal(tiles.find((t) => t.title.startsWith('Flags:'))?.text, 'Claude Code changed something Bulbboard reads.');
  });
});
