// Keep awake (was keep-awake-page, 9 tests): the button at the foot of the rail, its dialog and Health's panel. What
// the page says from a state (who holds the Mac awake, why caffeinate does not run, when it stops, the lamps of the
// sessions the server keeps it awake for, a phone) runs on the demo build. Changing the setting runs on the real
// server, which starts and stops the real caffeinate (-w on the server's pid, so it ends with the server): the status,
// settings.json, the state and the page, one save at a time while the server answers late.
import type { Route } from '@playwright/test';
import { MAC_USER_AGENT, demoTest, expect, ownServerTest } from './fixtures.ts';
import {
  assertAwakeButton, assertAwakeChoices, assertAwakeExplained, assertAwakeFocusOnPicked, assertAwakeHealth, assertAwakeLinkToHealth, assertAwakeLive, assertAwakeOpen,
  assertAwakeOpensDialog, assertAwakePicked, assertAwakeSaveStatus, awakeSaveStatusSaid, recordAwakeSaveStatus, assertFocusOnAwakeButton, assertFocusOnAwakeChange, assertShownViews, followAwakeLink, openAwake,
  openAwakeFromHealth, openPage, pollNow, pressAwakeKey,
} from './global.ts';
import { stateOf, storeOf } from './server.ts';
import { type DemoState, demoState } from '../../src/demo.ts';
import { sessionView } from '../../src/state.ts';
import type { LimitHit } from '../../src/transcripts.ts';
import { background } from '../helpers.ts';

const CHOICES = { off: 'Off: the Mac sleeps as usual', 'while-working': 'While sessions work, and 2 minutes after', always: 'Always, while Bulbboard runs' };
const choices = (picked: keyof typeof CHOICES) => (Object.entries(CHOICES) as Array<[string, string]>).map(([value, words]) => [value, words, value === picked] as [string, string, boolean]);

/** Every session the page lists, orchestrator last. */
const everySession = (state: DemoState) => [...state.repos.flatMap((r) => r.sessions), ...state.outsideSessions, ...(state.orchestrator.session ? [state.orchestrator.session] : [])];
/** The names the page gives for the sessions the server marked keepsAwake. */
const holdersOf = (state: DemoState) => everySession(state).filter((s) => s.live && s.keepsAwake).map((s) => (s === state.orchestrator.session ? 'the orchestrator' : (s.name ?? s.sessionId.slice(0, 8))));

/** The page's clock in the tests that make a state: the start of a minute, frozen, so a time the test computes is the time the page shows. */
const NOW = Math.floor(Date.now() / 60_000) * 60_000;
/** The demo machine with these sessions only, so who holds the Mac awake is what the test says. */
function machine(holders: Array<{ name: string; live?: boolean; keepsAwake?: boolean }>, orchestrator = false): DemoState {
  const state = demoState(NOW);
  const base = state.repos[0]!.sessions[0]!;
  const make = (name: string, extra: Record<string, unknown>) => ({ ...base, id: name, sessionId: `${name}-0000-4000-8000-000000000000`, name, ...extra }) as typeof base;
  for (const repo of state.repos) repo.sessions = [];
  state.repos[0]!.sessions = holders.map((h) => make(h.name, { live: h.live ?? true, keepsAwake: h.keepsAwake ?? true }));
  state.outsideSessions = [];
  state.orchestrator.session = make('bulbboard-orchestrator', { live: true, keepsAwake: orchestrator });
  return state;
}

demoTest.describe('Keep awake on the demo', () => {
  demoTest.use({ viewport: { width: 1700, height: 900 }, userAgent: MAC_USER_AGENT });

  demoTest('says on its button whether the Mac may sleep and who holds it awake, gives the honest limits in Health with the same choice behind Change…, links from the dialog to them, and fits a phone with one word', async ({ app }) => {
    const state = demoState(Date.now());
    app.demo.useState(state);
    await openPage(app, 'repos');
    await assertAwakeButton(app, { label: 'Awake: while working', text: /, caffeinate running$/, state: 'busy' }); // a lit lamp while caffeinate runs
    await assertAwakeOpensDialog(app);
    await openAwake(app, 'enter');
    await assertAwakeExplained(app);
    await assertAwakeChoices(app, choices('while-working'));
    await assertAwakeFocusOnPicked(app);
    const holders = holdersOf(state);
    expect(holders.length, `the demo has sessions that keep the Mac awake: ${holders}`).toBeGreaterThanOrEqual(2);
    await assertAwakeLive(app, new RegExp(`^caffeinate is running since .+ for ${new Intl.ListFormat('en', { type: 'conjunction' }).format(holders)}\\.$`));
    expect(await app.demo.sent('settings.update'), 'opening sends nothing').toEqual([]);

    // The dialog links to the limits in Health, in sight; Health's Change keep awake… opens it without that link.
    await followAwakeLink(app);
    await assertAwakeOpen(app, false);
    await assertShownViews(app, ['view-health']);
    await expect.poll(() => app.page.locator('#awake-panel').evaluate((p) => { const r = p.getBoundingClientRect(); return r.top > -1 && r.top < innerHeight; }), 'the Keep awake panel in sight').toBe(true);
    // One tile: Sleep held off, lit gold, one short sentence and Change keep awake…; what caffeinate cannot hold off is in its tooltip and in docs/health.md.
    await assertAwakeHealth(app, /^Sleep\s*held off\s*Awake while sessions work\.\s*Change keep awake…$/);
    await expect(app.page.locator('#awake-health .lamp'), 'held off works: lit gold').toHaveAttribute('data-state', 'busy');
    const line = app.page.locator('#awake-health [data-health-text]');
    await expect(line).toHaveAttribute('title', /on battery, -s does nothing/);
    await expect(line).toHaveAttribute('title', /sleeping when its lid closes, unless it is on power with an external display connected/);
    await openAwakeFromHealth(app);
    await assertAwakeLinkToHealth(app, false);
    await pressAwakeKey(app, 'Escape');
    await assertAwakeOpen(app, false);
    await assertFocusOnAwakeChange(app);

    // A 375 px phone, with someone waiting for you too (Now says who, no pill in the toolbar): one word beside the lamp.
    await app.page.setViewportSize({ width: 375, height: 812 });
    await openPage(app, 'repos', { load: 'phone' });
    await expect(app.page.locator('#now-call'), 'the demo has someone waiting for you').toHaveAttribute('data-state', 'call');
    await expect(app.page.locator('.waiting-pill')).toHaveCount(0);
    await expect(app.page.locator('#awake .awake-short')).toHaveText('Awake');
    await expect(app.page.locator('#awake .awake-short')).toBeVisible();
    expect(await app.page.evaluate(() => { const t = document.querySelector('.toolbar')!; return t.scrollWidth <= t.clientWidth && document.documentElement.scrollWidth <= innerWidth; }), 'nothing scrolls sideways').toBe(true);
    expect((await app.page.locator('#awake').getByRole('button').boundingBox())!.height, 'a target a finger can hit').toBeGreaterThanOrEqual(32);
  });


  // The server decides which sessions hold the Mac awake (keepsAwake, from sessionView); the page lights each session's
  // lamp by its own rule (shownActivity in app.js). This keeps the two in step.
  demoTest('lights the busy, others and limited lamps exactly for the sessions the server keeps the Mac awake for, and names the live sessions the server keeps the Mac awake for (the orchestrator as such, three and how many more), lights the lamp only while one works, and says why caffeinate does not run, when it stops, and that it runs as long as Bulbboard', async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    demoTest.setTimeout(demoTest.info().timeout * 2);
    const all = demoState(Date.now());
    const repo = all.repos[0]!;
    const context = { model: 'claude-opus-5-5', effort: null, tokens: 90_000, at: Date.now() };
    const limit: LimitHit = { text: "You've hit your 5-hour limit · resets 3:10pm (Europe/Warsaw)", window: 'five_hour', resetsAt: Date.now() + 3_600_000, at: Date.now() };
    const note = { sessionId: 'x', what: 'review of #7', since: Date.now(), until: Date.now() + 3_600_000 };
    const blocked = { status: 'idle', state: 'blocked', activity: 'waiting' as const };
    const add = (id: string, name: string, s: Parameters<typeof background>[0], transcript: Parameters<typeof sessionView>[1], waitingOn: typeof note | null = null) =>
      sessionView(background({ id, name, cwd: repo.path, ...s }), transcript, waitingOn && { ...waitingOn, sessionId: `${id}-0000-4000-8000-000000000000` });
    repo.sessions = [
      ...repo.sessions,
      add('limit001', 'at-the-limit', blocked, { context, limit, apiError: null }),
      add('fresh001', 'fresh-start', blocked, { context: null, limit: null, apiError: null }),
      add('asks0001', 'asks-with-a-note', blocked, { context, limit: null, apiError: null }, note),
      add('note0001', 'idle-with-a-note', {}, { context, limit: null, apiError: null }, note),
      add('idle0001', 'idle-plain', {}, { context, limit: null, apiError: null }),
    ];
    app.demo.useState(all);
    await openPage(app, 'repos', { open: repo.name });
    // The sessions of the repos (the orchestrator and the reviews are not rows of Repos); the other repos hold none.
    const live = repo.sessions.filter((s) => s.live);
    await expect(app.page.locator('li.session-row[data-live]'), 'a row per live session').toHaveCount(live.length);
    const lamps = await app.page.locator('li.session-row[data-live]').evaluateAll((rows) =>
      Object.fromEntries(rows.map((row) => [row.querySelector('.session-name')!.textContent, (row.querySelector(':scope > .lamp') as HTMLElement).dataset.activity])),
    );
    const seen = new Set<string>();
    for (const s of live) {
      const lamp = lamps[s.name ?? s.id ?? s.sessionId.slice(0, 8)];
      expect(lamp, `a row for ${s.name}`).toBeTruthy();
      seen.add(lamp!);
      expect(['busy', 'others', 'limited'].includes(lamp!), `${s.name}: lamp ${lamp}, keepsAwake ${s.keepsAwake}`).toBe(s.keepsAwake);
    }
    expect([...seen].sort(), 'the check saw every kind of lamp').toEqual(expect.arrayContaining(['busy', 'idle', 'limited', 'others', 'waiting']));

    // The button: the sessions it names, its lamp, and why caffeinate does not run, when it stops, or that it runs as
    // long as Bulbboard does; on the page's clock, fixed, so the times it says are known.
    await app.page.clock.setFixedTime(NOW);
    const open = async (state: DemoState, load: string) => {
      app.demo.useState(state);
      await openPage(app, 'repos', { load });
    };
    const clock = (ts: number) => app.page.evaluate((t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), ts);

    // A stopped session the server still flags is not named; the orchestrator is named by its role.
    await open(machine([{ name: 'alpha' }, { name: 'long-gone', live: false }, { name: 'quiet', keepsAwake: false }], true), 'one');
    await assertAwakeButton(app, { now: /^caffeinate is running since .+ for alpha and the orchestrator\.$/ });
    await open(machine(['a1', 'b2', 'c3', 'd4', 'e5'].map((name) => ({ name }))), 'five');
    await assertAwakeButton(app, { now: /^caffeinate is running since .+ for a1, b2, c3 and 2 more\.$/ });
    await open(machine(['a1', 'b2', 'c3'].map((name) => ({ name }))), 'three');
    await assertAwakeButton(app, { now: /^caffeinate is running since .+ for a1, b2, and c3\.$/ });

    // Working while a session works; held for one on hold, caffeinate runs and the lamp is Quiet.
    const working = machine([{ name: 'alpha' }]);
    working.repos[0]!.sessions[0]!.activity = 'busy';
    await open(working, 'working');
    await assertAwakeButton(app, { state: 'busy' });
    const onHold = machine([{ name: 'alpha' }]);
    Object.assign(onHold.repos[0]!.sessions[0]!, { activity: 'busy', waitingOn: 'a person' });
    onHold.orchestrator.session!.activity = 'idle';
    await open(onHold, 'hold');
    await assertAwakeButton(app, { now: /^caffeinate is running since .+ for alpha\.$/, state: 'quiet', activity: 'idle' });

    // Why it does not run (a problem calls), when it stops, and "for as long as Bulbboard runs" with no names.
    const state = machine([{ name: 'alpha' }]);
    const since = NOW - 3_600_000;
    state.keepAwake = { mode: 'while-working', tool: 'caffeinate', running: false, since: null, working: 1, stopsAt: null, problem: 'caffeinate could not start: spawn failed.' };
    await open(state, 'problem');
    await assertAwakeButton(app, { now: 'caffeinate could not start: spawn failed.', state: 'waiting' });
    const stopsAt = NOW + 120_000 - 1;
    state.keepAwake = { mode: 'while-working', tool: 'caffeinate', running: true, since, working: 0, stopsAt, problem: null };
    await open(state, 'stops');
    await assertAwakeButton(app, { now: `caffeinate is running since ${await clock(since)}. No session works now, so it stops at ${await clock(stopsAt)} unless one starts.` });
    state.keepAwake = { mode: 'always', tool: 'caffeinate', running: true, since, working: 1, stopsAt: null, problem: null };
    state.settings.values.keepAwake = 'always';
    await open(state, 'always');
    await assertAwakeButton(app, { now: `caffeinate is running since ${await clock(since)}, for as long as Bulbboard runs.` });
  });
});

ownServerTest.describe('Keep awake on the real server', () => {
  // The test waits for `tool: 'caffeinate'`, which is macOS only. On test/allowed-skips.json for linux.
  ownServerTest.skip(process.platform !== 'darwin', 'caffeinate is macOS only');
  ownServerTest.use({ viewport: { width: 1440, height: 900 } });

  ownServerTest('changes the setting in the dialog with keys alone, one save at a time while the server answers late and the last choice next, starts and stops caffeinate, and gives the focus back: the status, settings.json, the state and the button', async ({ app, server }) => {
    const saves: unknown[] = [];
    app.page.on('request', (r) => void (new URL(r.url()).pathname === '/api/actions/settings.update' && saves.push(r.postDataJSON())));
    const held: Route[] = [];
    const late: Array<() => Promise<void>> = [];
    let holding = true;
    // The server takes the save at once; its answer reaches the page only when the test lets it go.
    await app.page.route('**/api/actions/settings.update', async (route) => {
      if (!holding) return route.continue();
      const response = await route.fetch();
      held.push(route);
      late.push(() => route.fulfill({ response }));
    });
    const keepAwake = () => storeOf<{ keepAwake?: string }>(server, 'settings.json').keepAwake;

    await openPage(app, 'repos');
    await assertAwakeButton(app, { label: 'Sleep allowed', state: 'quiet', activity: 'off' });
    await openAwake(app, 'enter');
    await assertAwakeChoices(app, choices('off'));
    await assertAwakeFocusOnPicked(app);
    await assertAwakeLive(app, /^caffeinate is not running: the Mac sleeps as usual\.$/);
    expect(saves, 'opening sends nothing').toEqual([]);

    // Always: the server applies it and caffeinate runs; two choices more while its answer is late, neither sent yet.
    await pressAwakeKey(app, 'ArrowUp');
    await expect.poll(() => held.length, 'the first save reached the server').toBe(1);
    await expect.poll(keepAwake, 'in settings.json').toBe('always');
    await expect.poll(async () => (await stateOf(server)).keepAwake, 'caffeinate runs').toMatchObject({ mode: 'always', running: true, tool: 'caffeinate' });
    await pressAwakeKey(app, 'ArrowDown');
    await pressAwakeKey(app, 'ArrowDown');
    await assertAwakePicked(app, 'while-working');
    await assertAwakeSaveStatus(app, 'Saving…');
    expect(saves, 'one save at a time').toEqual([{ keepAwake: 'always' }]);
    await pollNow(app);
    await assertAwakeButton(app, { label: 'Awake: on', now: /^caffeinate is running since .+, for as long as Bulbboard runs\.$/ }); // the page learned what the server did
    await assertAwakePicked(app, 'while-working'); // the poll does not undo the choice made since

    // Its answer comes: only the last choice made meanwhile goes out next, and the dialog says Saving… until that one is
    // answered too, never Saved in between (not even for a moment: the status is a live region).
    await recordAwakeSaveStatus(app);
    await late.shift()!();
    await expect.poll(() => held.length, 'the next save reached the server').toBe(2);
    expect(saves, 'the choice in between is dropped').toEqual([{ keepAwake: 'always' }, { keepAwake: 'while-working' }]);
    await assertAwakeSaveStatus(app, 'Saving…');
    expect(await awakeSaveStatusSaid(app), 'the first answer is not announced while the last choice waits').toEqual(['Saving…']);
    holding = false;
    await late.shift()!();
    await assertAwakeSaveStatus(app, /^Saved/);
    await expect.poll(keepAwake).toBe('while-working');
    await assertAwakePicked(app, 'while-working');

    // Off: caffeinate stops, and the button says the Mac may sleep, Quiet and unlit.
    const [off] = await Promise.all([app.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/actions/settings.update'), pressAwakeKey(app, 'ArrowUp')]);
    expect([off.status(), off.request().postDataJSON()]).toEqual([200, { keepAwake: 'off' }]);
    expect(keepAwake(), 'off is the default: settings.json no longer names it').toBeUndefined();
    expect((await stateOf(server)).settings.values.keepAwake).toBe('off');
    await expect.poll(async () => (await stateOf(server)).keepAwake).toMatchObject({ mode: 'off', running: false });
    await pollNow(app);
    await assertAwakeButton(app, { label: 'Sleep allowed', state: 'quiet', activity: 'off' });
    await assertAwakeLive(app, /^caffeinate is not running: the Mac sleeps as usual\.$/);
    await pressAwakeKey(app, 'Escape');
    await assertAwakeOpen(app, false);
    await assertFocusOnAwakeButton(app); // drawn again meanwhile, found by its key
  });
});
