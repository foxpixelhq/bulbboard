// The Mac app's menu bar lamp and its Quit question come from the server (GET /api/menubar), so the
// app only draws them. These tests pin what the lamp shows and what the question says.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { lampLook } from '../public/dom.js';
import { currentBlock } from '../scripts/lamp-tokens.ts';
import { SWIFTC, compileHarness, drawAll } from '../scripts/lamp-render.ts';
import { type MenuBarInput, MAX_LISTED, menuBarView, quitQuestion } from '../src/menubar.ts';
import type { SessionView } from '../src/state.ts';
import { background, scratch } from './helpers.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

const session = (extra: Partial<SessionView>): SessionView => ({
  ...background(extra.id ? { id: extra.id } : {}),
  context: null,
  waitingOn: null,
  fresh: false,
  asked: false,
  limit: null,
  apiError: null,
  keepsAwake: false,
  ...extra,
});

const input = (sessions: SessionView[] | null, extra: Partial<MenuBarInput> = {}): MenuBarInput => ({
  sessions,
  isOrchestrator: (s) => s.cwd === '/home/.config/bulbboard/orchestrator',
  repoOf: (s) => (s.cwd.startsWith('/code/') ? s.cwd.slice('/code/'.length) : null),
  stale: null,
  loginItem: true,
  startsAtLogin: true,
  endingTabs: 0,
  ...extra,
});

describe('menuBarView', () => {
  it('is quiet before the first session list and with no live session', () => {
    for (const sessions of [null, [], [session({ live: false, activity: 'stopped' })]]) {
      const view = menuBarView(input(sessions));
      assert.equal(view.lamp, 'quiet');
      assert.equal(view.badge, '');
      assert.equal(view.working, 0);
      assert.deepEqual(view.waiting, []);
    }
    assert.equal(menuBarView(input(null)).summary, 'Bulbboard: reading sessions');
    assert.equal(menuBarView(input([])).summary, 'Bulbboard: quiet: no sessions running');
  });

  it('is quiet while sessions run and none works or waits, and says so; the badge stays empty', () => {
    const view = menuBarView(input([session({ activity: 'idle' }), session({ id: 'b', activity: 'limited' })]));
    assert.equal(view.lamp, 'quiet');
    assert.equal(view.badge, '');
    assert.equal(view.summary, 'Bulbboard: quiet: 2 sessions, none working');
  });

  it('counts working sessions, the orchestrator included; one waiting on another session is on hold, as on the page', () => {
    const view = menuBarView(
      input([
        session({ id: 'a', activity: 'busy' }),
        session({ id: 'b', activity: 'busy', waitingOn: { sessionId: 'b', what: 'a review', since: 1, until: 2 } }),
        session({ id: 'o', activity: 'busy', cwd: '/home/.config/bulbboard/orchestrator' }),
        session({ id: 'c', activity: 'idle' }),
      ]),
    );
    assert.equal(view.lamp, 'busy');
    // Three are in a turn (what quitting leaves running); two show Working, the third "on hold" (the page's others).
    assert.equal(view.working, 3);
    assert.equal(view.badge, '2');
    assert.equal(view.summary, 'Bulbboard: 2 sessions working');
    const onHold = menuBarView(input([session({ activity: 'busy', waitingOn: { sessionId: 'b', what: 'a review', since: 1, until: 2 } })]));
    assert.equal(onHold.lamp, 'quiet');
    assert.equal(onHold.badge, '');
    assert.equal(onHold.summary, 'Bulbboard: quiet: 1 session, none working');
  });

  // The page's own rule is the page's own code: shownActivity of public/app.js, taken out of the file and run here, then
  // lampLook of public/dom.js. A change to that rule changes the expected look and fails this test until the menu bar
  // follows. Each row is only one live session as Claude Code reports it.
  const appSource = read('public/app.js');
  const shownActivitySource = /\nfunction shownActivity\(session\) \{[\s\S]*?\n\}\n/.exec(appSource)?.[0];
  assert.ok(shownActivitySource, 'public/app.js has function shownActivity(session)');
  const pageShows = new Function(`${shownActivitySource}\nreturn shownActivity;`)() as (s: SessionView) => string;
  const onHoldBy = { sessionId: 'b', what: 'a review', since: 1, until: 2 };
  const PAGE_SESSIONS: [string, Partial<SessionView>][] = [
    ['working', { activity: 'busy' }],
    ['working, waiting on another session', { activity: 'busy', waitingOn: onHoldBy }],
    ['waiting for you', { activity: 'waiting' }],
    ['waiting for you and on another session', { activity: 'waiting', waitingOn: onHoldBy }],
    ['waiting, never had a task', { activity: 'waiting', fresh: true }],
    ['asked in its reply, waiting on the orchestrator', { activity: 'waiting', asked: true, askedTo: 'orchestrator' }],
    ['asked in its reply, passed on to you', { activity: 'waiting', asked: true, askedTo: 'person' }],
    ['idle', { activity: 'idle' }],
    ['at the plan limit', { activity: 'limited' }],
    ['stopped on an API error', { activity: 'interrupted' }],
    ['idle, its turn ended at the plan limit', { activity: 'idle', endedAtLimit: { window: 'fiveHour', usedPercent: 100, resetsAt: 1, endedAt: 1 } }],
    ['not running', { live: false, activity: 'stopped' }],
  ];

  it('gives each session the look the page gives it: Working, Calling or Quiet, never a fourth', () => {
    const looks = new Set<string>();
    for (const [name, extra] of PAGE_SESSIONS) {
      const one = session({ id: 'x', ...extra });
      const look = lampLook(pageShows(one));
      looks.add(look);
      const view = menuBarView(input([one]));
      assert.equal(view.lamp, look, name);
      assert.equal(view.waitingCount, view.lamp === 'waiting' ? 1 : 0, name);
    }
    assert.deepEqual(looks, new Set(['busy', 'waiting', 'quiet']));
  });

  it('lists who waits for you, as the page does: the first task and a stopped session do not count', () => {
    const view = menuBarView(
      input([
        session({ id: 'a1', name: 'api-fix', cwd: '/code/api', activity: 'waiting' }),
        session({ id: 'f', name: 'new-one', activity: 'waiting', fresh: true }),
        session({ id: 's', activity: 'waiting', live: false }),
        // Asked in its reply and waits on the orchestrator: not for you, so not listed.
        session({ id: 'q', name: 'asker', activity: 'waiting', asked: true, askedTo: 'orchestrator' }),
        session({ id: 'o', name: null, activity: 'waiting', cwd: '/home/.config/bulbboard/orchestrator' }),
        session({ id: 'i', kind: 'interactive', name: null, sessionId: '12345678-aaaa', cwd: '/tmp/x', activity: 'waiting' }),
        session({ id: 'b', activity: 'busy' }),
      ]),
    );
    assert.equal(view.lamp, 'waiting');
    assert.equal(view.waitingCount, 3);
    assert.deepEqual(view.waiting, [
      { name: 'api-fix', where: 'api', id: 'a1', sessionId: 'a1-0000-4000-8000-000000000000', orchestrator: false },
      { name: 'Orchestrator', where: 'orchestrator', id: 'o', sessionId: 'o-0000-4000-8000-000000000000', orchestrator: true },
      // Started in another terminal: no background id, so the page cannot open it; the app shows it without a link.
      { name: '12345678', where: '/tmp/x', id: null, sessionId: '12345678-aaaa', orchestrator: false },
    ]);
    // Waiting outranks working, on the lamp and in the badge.
    assert.equal(view.badge, '3');
    assert.equal(view.summary, 'Bulbboard: 3 sessions calling (waiting for you), 1 working');
  });

  it(`lists at most ${MAX_LISTED} waiting sessions but counts them all`, () => {
    const many = Array.from({ length: MAX_LISTED + 3 }, (_, i) => session({ id: `w${i}`, name: `w${i}`, activity: 'waiting' }));
    const view = menuBarView(input(many));
    assert.equal(view.waiting.length, MAX_LISTED);
    assert.equal(view.waitingCount, MAX_LISTED + 3);
    assert.equal(view.badge, String(MAX_LISTED + 3));
  });

  it('says one session in the singular', () => {
    assert.equal(menuBarView(input([session({ activity: 'busy' })])).summary, 'Bulbboard: 1 session working');
    assert.equal(menuBarView(input([session({ activity: 'waiting' })])).summary, 'Bulbboard: 1 session calling (waiting for you)');
  });

  it('offers Restart to update when the files on disk are newer, and says when the server cannot restart itself', () => {
    const stale = { running: '0.3.2', disk: '0.3.2 + 3 commits', newer: true, restartsItself: false };
    assert.deepEqual(menuBarView(input([], { stale })).update, {
      label: 'Restart to update',
      detail: 'Running 0.3.2, on disk 0.3.2 + 3 commits.',
      canRestart: true,
    });
    assert.equal(
      menuBarView(input([], { stale: { ...stale, restartsItself: true } })).update?.detail,
      'Running 0.3.2, on disk 0.3.2 + 3 commits. Bulbboard restarts onto it by itself once nothing would be cut off.',
      'the menu says the restart comes by itself, as the page does',
    );
    assert.deepEqual(menuBarView(input([], { stale: { ...stale, newer: false } })).update?.label, 'Restart to run the files on disk');
    const byHand = menuBarView(input([], { stale, loginItem: false })).update;
    assert.equal(byHand?.canRestart, false);
    assert.match(byHand!.detail, /not as the login item/);
    assert.equal(menuBarView(input([])).update, null);
  });
});

describe('quitQuestion', () => {
  it('names the working sessions, says they keep working, and offers both answers', () => {
    const q = quitQuestion(menuBarView(input([session({ id: 'a', activity: 'busy' }), session({ id: 'b', activity: 'busy' })])));
    assert.equal(q.title, '2 sessions are working in the background and will keep working');
    assert.match(q.detail, /Stop the Bulbboard server too\?/);
    assert.match(q.detail, /belong to Claude Code/);
    assert.equal(q.stop, 'Stop everything');
    assert.equal(q.keep, 'Keep running in background');
  });

  it('is short without working sessions', () => {
    const q = quitQuestion(menuBarView(input([session({ activity: 'idle' })])));
    assert.equal(q.title, 'Quit Bulbboard?');
    assert.doesNotMatch(q.detail, /keep working|belong to Claude Code/);
    assert.ok(q.detail.length < 200, q.detail);
  });

  it('says one session in the singular', () => {
    assert.equal(quitQuestion(menuBarView(input([session({ activity: 'busy' })]))).title, '1 session is working in the background and will keep working');
  });

  it('warns that sessions started in its own terminal tabs end with the server', () => {
    const q = quitQuestion(menuBarView(input([], { endingTabs: 2 })));
    assert.match(q.detail, /2 terminal tabs/);
    assert.doesNotMatch(quitQuestion(menuBarView(input([]))).detail, /terminal tab/);
  });

  it('says whether the server comes back at the next login', () => {
    assert.match(quitQuestion(menuBarView(input([], { startsAtLogin: true }))).detail, /starts again at your next login/);
    assert.doesNotMatch(quitQuestion(menuBarView(input([], { startsAtLogin: false }))).detail, /next login/);
  });
});

// The menu bar lamp is drawn by mac/Bulbboard.swift from the page's lamp tokens (docs/lamps.md): one generated block
// holds the numbers (scripts/lamp-tokens.ts), and the drawing reads nothing else.
describe('the menu bar lamp in the Mac app', () => {
  const swift = read('mac/Bulbboard.swift');

  it('has the numbers of the page\'s tokens: the block is what scripts/lamp-tokens.ts makes, the small size of docs/lamps.md', () => {
    const block = currentBlock();
    assert.ok(swift.includes(block), 'mac/Bulbboard.swift has a "Lamp tokens" block that differs from the page\'s tokens: run node scripts/lamp-tokens.ts --write');
    const small = /^\| small \| `--lamp-size-small` \| (\d+) px \| (\d+) px \| (\d+) px \|/m.exec(read('docs/lamps.md'));
    assert.ok(small, 'docs/lamps.md has the small row of the size table');
    for (const [name, value] of [['face', small[1]], ['ring', small[2]], ['outer', small[3]]]) assert.match(block, new RegExp(`static let ${name}: CGFloat = ${value}\\n`), name);
  });

  it('draws only from those tokens, and has three looks: no fourth, not even for a server that does not answer', () => {
    const drawing = swift.slice(swift.indexOf('// Lamp: begin.'), swift.indexOf('// Lamp: end.'));
    assert.ok(drawing.includes('enum Lamp: String {\n  case waiting, busy, quiet\n'), 'three looks');
    assert.ok(!/insetBy\(dx: \d|dx: \d+\.?\d*, dy|lineWidth = \d|setLineDash/.test(drawing), 'a size, a gap or a dash written in the drawing instead of read from LampToken');
    assert.ok(!/\.down\b/.test(swift.slice(swift.indexOf('func showReading()'), swift.indexOf('func menuNeedsUpdate'))) || /lamp = \.quiet/.test(swift), 'no server is Quiet');
    assert.ok(!/lamp = \.down/.test(swift));
  });

  it('is drawn in whole points and centred, at 1x and 2x, on a light and a dark bar', { skip: process.platform === 'darwin' && SWIFTC ? false : 'needs macOS and swiftc' }, async (t) => {
    const drawn = await drawAll(await compileHarness(scratch(t, 'menubar-lamp')));
    assert.equal(drawn.length, 3 * 2 * 2);
    const block = currentBlock();
    // Every number of the lamp comes from the generated block, so a token that changes moves the test with it.
    const token = (name: string) => Number(new RegExp(`static let ${name}: CGFloat = ([\\d.]+)`).exec(block)![1]);
    const [face, outer, gap, unlit] = [token('face') / 2, token('outer'), token('callGap'), token('unlitFace')];
    const ringRed = (dark: boolean) => Number.parseInt(new RegExp(`callRing${dark ? 'Dark' : 'Light'}: UInt32 = 0x([0-9A-F]{2})`).exec(block)![1]!, 16) / 255;
    for (const { look, scale, dark, width, height, alpha, red } of drawn) {
      const name = `${look} at ${scale}x, ${dark ? 'dark' : 'light'}`;
      // The image is the outer size of the small lamp in points, so that many whole pixels at each scale.
      assert.equal(width, outer * scale, name);
      assert.equal(height, outer * scale, name);
      // Concentric: the same on every side (mirrored left to right, top to bottom, and across the diagonal).
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const a = alpha[y]![x]!;
          for (const other of [alpha[y]![width - 1 - x]!, alpha[height - 1 - y]![x]!, alpha[x]![y]!]) assert.ok(Math.abs(a - other) < 0.02, `${name}: pixel ${x},${y} is not mirrored (${a} against ${other})`);
        }
      }
      // From the centre outwards along the middle row, by the distance of the pixel's centre in points: the face to its
      // edge, the band of the ring beyond it, and the gap of Calling between its face and its ring.
      const row = alpha[height / 2]!;
      for (let x = width / 2; x < width; x++) {
        const d = (x + 0.5 - width / 2) / scale;
        const a = row[x]!;
        if (d > face) assert.ok(a > 0.9, `${name}: the ring is solid at ${d} points (${a})`);
        else if (look === 'waiting' && d > face - gap) assert.ok(a < 0.1, `${name}: there is a gap at ${d} points (${a})`);
        else if (look === 'quiet') assert.ok(Math.abs(a - unlit) < 0.06, `${name}: the unlit face at ${d} points (${a})`);
        else assert.ok(a > 0.9, `${name}: lit at ${d} points (${a})`);
      }
      // Only Calling has colour; its ring is the page's, for the bar it is on.
      if (look === 'waiting') assert.ok(Math.abs(red[height / 2]![width - 1]! - ringRed(dark)) < 0.02, `${name}: ring colour`);
      else assert.ok(red[height / 2]![width / 2]! < 0.01, `${name}: a template is black`);
    }
  });
});
