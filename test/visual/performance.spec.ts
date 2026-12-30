// The CPU budget (after the Mac app took 65-80% CPU): the page with ten working sessions, a terminal
// printing a line every 50 ms and every kind of "Calls for you", measured for three seconds while shown
// and while hidden. Hidden, nothing decorative may move and no lamp may be painted again. Shown, the
// working lamps hold steady, the ones waiting for you pulse on the compositor (opacity, no paint), and
// the whole page stays within the budget below,
// set from what the page measured after the CPU work on main (lamps on the compositor, calm.js) with
// room to spare. Chromium is traced (paints, the main thread); WebKit, which draws the Mac app, has no
// trace here, so both engines also count from inside the page: frames the page asked for, time in its
// own callbacks, and what its animations change.

import { type Browser, type Page, expect, test } from '@playwright/test';
import { NOW, busy } from './fixtures.ts';
import { WIDTHS, openPage } from './harness.ts';

/** How long each measurement runs. */
const WINDOW_MS = 3000;
/** A line of terminal output this often, as a busy build prints. */
const STREAM_MS = 50;

/**
 * The budget for three seconds shown. Measured on 2026-11-12 on an Apple silicon Mac, a terminal
 * printing 20 lines a second, Chromium traced: 144-195 paints (xterm's rows and scrollbar, the page
 * under them), 600-670 ms on the main thread, 460-490 ms in the page's own callbacks (the trace slows
 * them), 208-224 animation-frame callbacks; WebKit, untraced: 60 ms in callbacks, 118 frame callbacks.
 * About twice that, for slower CI machines.
 */
const BUDGET = {
  paints: 400,
  mainMs: 1500,
  scriptMs: 1200,
  /** Animation-frame callbacks the page ran: xterm draws on a frame while output arrives. */
  frames: 450,
};

/** CSS properties the compositor animates without painting. */
const COMPOSITED = ['opacity', 'transform', 'translate', 'scale', 'rotate'];

/**
 * Counts, from inside the page, frames it asks for and time spent in its own timers, frames and socket
 * messages. Installed before the page's scripts run; counting starts when `probe.on` is set.
 */
function installProbe(): void {
  const probe = { on: false, frames: 0, scriptMs: 0 };
  Object.assign(window, { __probe: probe });
  const timed =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    function (this: unknown, ...args: A): R {
      if (!probe.on) return fn.apply(this, args);
      const start = performance.now();
      try {
        return fn.apply(this, args);
      } finally {
        probe.scriptMs += performance.now() - start;
      }
    };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) =>
    raf((t) => {
      if (probe.on) probe.frames += 1;
      timed(cb)(t);
    });
  const setTimeoutOriginal = window.setTimeout.bind(window);
  window.setTimeout = ((cb: TimerHandler, ms?: number, ...rest: unknown[]) => setTimeoutOriginal(typeof cb === 'function' ? timed(cb as (...a: unknown[]) => unknown) : cb, ms, ...rest)) as typeof window.setTimeout;
  const setIntervalOriginal = window.setInterval.bind(window);
  window.setInterval = ((cb: TimerHandler, ms?: number, ...rest: unknown[]) => setIntervalOriginal(typeof cb === 'function' ? timed(cb as (...a: unknown[]) => unknown) : cb, ms, ...rest)) as typeof window.setInterval;
  const message = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage')!;
  Object.defineProperty(WebSocket.prototype, 'onmessage', {
    configurable: true,
    get() {
      return message.get!.call(this);
    },
    set(fn) {
      message.set!.call(this, typeof fn === 'function' ? timed(fn) : fn);
    },
  });
}

/**
 * Tells the page it is hidden (minimized, another Space, ⌘H), as WebKit and Chrome do, and resolves once the page has
 * drawn it: the lamps' one paint into their still look belongs to hiding, not to the window measured after it (on a busy
 * Mac that frame came after the trace had started, and counted as "8 lamp paints while hidden").
 */
function hide(): Promise<void> {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
}

interface TraceEvent {
  name: string;
  ph: string;
  tid: number;
  dur?: number;
  args?: { name?: string; data?: { nodeName?: string; reason?: string; extraData?: string } };
}

export interface Measure {
  /** Animations running at the end of the window. */
  running: number;
  /** Lamp animations that change something the compositor cannot animate alone (so they paint). */
  paintedLampAnimations: string[];
  frames: number;
  scriptMs: number;
  /** Chromium only, from the trace. */
  paints?: number;
  lampPaints?: number;
  lampInvalidations?: number;
  /** Style invalidations a :has() rule caused: each one is a node re-checked because something far from it changed. */
  hasInvalidations?: number;
  mainMs?: number;
}

async function measure(page: Page, browser: Browser, chromium: boolean): Promise<Measure> {
  await page.evaluate(() => {
    const probe = (window as unknown as { __probe: { on: boolean; frames: number; scriptMs: number } }).__probe;
    Object.assign(probe, { on: true, frames: 0, scriptMs: 0 });
  });
  if (chromium) await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.invalidationTracking'] });
  // The measurement window itself, not a wait for the page to settle.
  await page.waitForTimeout(WINDOW_MS);
  const trace = chromium ? (JSON.parse((await browser.stopTracing()).toString()) as { traceEvents: TraceEvent[] }).traceEvents : null;
  const inPage = await page.evaluate((composited) => {
    const probe = (window as unknown as { __probe: { on: boolean; frames: number; scriptMs: number } }).__probe;
    probe.on = false;
    const running = document.getAnimations().filter((a) => a.playState === 'running' && !(a instanceof CSSTransition));
    const painted = running
      .filter((a) => ((a.effect as KeyframeEffect | null)?.target as Element | null)?.closest?.('.lamp'))
      .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k)))
      .filter((p) => !['offset', 'computedOffset', 'easing', 'composite', ...composited].includes(p));
    return { running: running.length, paintedLampAnimations: [...new Set(painted)], frames: probe.frames, scriptMs: Math.round(probe.scriptMs) };
  }, COMPOSITED);
  if (!trace) return inPage;
  const main = trace.find((e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain')?.tid;
  const lamp = (e: TraceEvent) => /lamp/.test(e.args?.data?.nodeName ?? '');
  return {
    ...inPage,
    paints: trace.filter((e) => e.name === 'Paint').length,
    lampPaints: trace.filter((e) => e.name === 'Paint' && lamp(e)).length,
    // A lamp's ::before and ::after are its breathing face; an animation there is a lamp's too.
    lampInvalidations: trace.filter((e) => e.name.endsWith('InvalidationTracking') && (lamp(e) || /^::(before|after)$/.test(e.args?.data?.nodeName ?? ''))).length,
    hasInvalidations: trace.filter((e) => e.name.endsWith('InvalidationTracking') && /:has\(\)/.test(`${e.args?.data?.reason ?? ''} ${e.args?.data?.extraData ?? ''}`)).length,
    mainMs: Math.round(trace.filter((e) => e.name === 'RunTask' && e.tid === main).reduce((t, e) => t + (e.dur ?? 0), 0) / 1000),
  };
}

/** What a measurement breaks of the budget, in words; empty when it keeps it. */
export function overBudget(m: Measure, hidden: boolean): string[] {
  const over: string[] = [];
  if (m.paintedLampAnimations.length) over.push(`lamps animate ${m.paintedLampAnimations.join(', ')}, which is painted on every frame`);
  if (m.lampPaints) over.push(`${m.lampPaints} lamp paints`);
  // The page's own rules never look into a subtree: <html> and the console are not re-checked for every line a terminal prints.
  if (m.hasInvalidations) over.push(`${m.hasInvalidations} style invalidations from :has() rules`);
  if (hidden) {
    if (m.running) over.push(`${m.running} animations running while hidden`);
    if (m.lampInvalidations) over.push(`${m.lampInvalidations} lamp style changes while hidden`);
    return over;
  }
  if (m.paints !== undefined && m.paints > BUDGET.paints) over.push(`${m.paints} paints, budget ${BUDGET.paints}`);
  if (m.mainMs !== undefined && m.mainMs > BUDGET.mainMs) over.push(`${m.mainMs} ms on the main thread, budget ${BUDGET.mainMs}`);
  if (m.scriptMs > BUDGET.scriptMs) over.push(`${m.scriptMs} ms in the page's scripts, budget ${BUDGET.scriptMs}`);
  if (m.frames > BUDGET.frames) over.push(`${m.frames} animation-frame callbacks, budget ${BUDGET.frames}`);
  return over;
}

/**
 * The old way the lamps breathed, a glow on box-shadow, with enough weight to win over calm.js's rule
 * that stops animations while hidden: what the budget is there to catch.
 */
const OLD_GLOW = `:root .lamp.lamp[data-state='busy'] { animation: old-glow 1.6s ease-in-out infinite !important; }
@keyframes old-glow { 50% { box-shadow: 0 0 14px 4px #f2a67b; } }`;

test.describe('CPU budget: ten working sessions, a terminal printing, every kind of Calls for you', () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize(WIDTHS.desktop);
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    // The frozen clock first: it brings its own requestAnimationFrame, which the probe then wraps.
    await page.clock.setFixedTime(NOW);
    await page.addInitScript(installProbe);
    // Polls answered as usual: the budget counts what a page left open does.
    await openPage(page, { fixture: busy(), terminal: { streamMs: STREAM_MS }, polls: true, ready: false });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /Orchestrator/ })).toBeVisible();
    const lamps = await page.evaluate(() => document.querySelectorAll('.lamp[data-state="busy"]').length);
    expect(lamps, 'working lamps on the page').toBeGreaterThanOrEqual(10);
  });

  for (const hidden of [false, true]) {
    test(hidden ? 'hidden: nothing decorative moves, no lamp is painted' : 'shown: lamps on the compositor, the page within its budget', async ({ page, browser, browserName }, info) => {
      if (hidden) await page.evaluate(hide);
      const m = await measure(page, browser, browserName === 'chromium');
      info.annotations.push({ type: 'measured', description: JSON.stringify(m) });
      expect(overBudget(m, hidden), JSON.stringify(m)).toEqual([]);
    });

    test(`${hidden ? 'hidden' : 'shown'}: the old box-shadow glow breaks the budget`, async ({ page, browser, browserName }, info) => {
      await page.addStyleTag({ content: OLD_GLOW });
      if (hidden) await page.evaluate(hide);
      const m = await measure(page, browser, browserName === 'chromium');
      info.annotations.push({ type: 'measured', description: JSON.stringify(m) });
      const over = overBudget(m, hidden);
      expect(over.join('; ')).toMatch(/boxShadow/);
      if (hidden) expect(over.join('; ')).toMatch(/animations running while hidden/);
      if (browserName === 'chromium') expect(over.join('; ')).toMatch(/lamp paints/);
    });
  }
});

/**
 * The budget for three seconds of the status screen's exchange (public/exchange.js): a call patched
 * through it every 3.6 s (two in flight at most), each a few attribute changes and nine Web Animations of
 * opacity and transform, one of them the light running along the lines (measured below for the six-lamp
 * exchange and then the metro map before it was drawn as the site draws it; the budget holds for all).
 * Measured on 2026-11-13 on an Apple silicon Mac under load (other jobs running), Chromium traced: 52
 * paints, 326 ms on the main thread, 25 ms in the page's callbacks, no frame callbacks; WebKit,
 * untraced: 98 ms in callbacks (its poll for Bulbboard included), no frame callbacks. About twice
 * that, for slower CI machines.
 */
const STATUS_BUDGET = { paints: 120, mainMs: 700, scriptMs: 250, frames: 10 };

test.describe('CPU budget: the status screen while Bulbboard starts', () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize(WIDTHS.desktop);
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    await page.clock.setFixedTime(NOW);
    await page.addInitScript(installProbe);
    await openPage(page, { hello: 'down', ready: false });
    await expect(page.getByRole('heading', { name: 'One moment, please…' })).toBeVisible();
    await expect(page.locator('#status-exchange [data-from]').first()).toBeAttached();
  });

  for (const hidden of [false, true]) {
    test(hidden ? 'hidden: no call, nothing moves' : 'shown: the calls move transform and opacity alone, within the budget', async ({ page, browser, browserName }, info) => {
      if (hidden) await page.evaluate(hide);
      const m = await measure(page, browser, browserName === 'chromium');
      const moved = await page.evaluate((composited) => {
        const running = document.getAnimations().filter((a) => a.playState === 'running' && ((a.effect as KeyframeEffect | null)?.target as Element | null)?.closest?.('#status-exchange'));
        const props = running.flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k)));
        const inCall = document.querySelectorAll('#status-exchange [data-from]').length;
        return { running: running.length, inCall, painted: [...new Set(props)].filter((p) => !['offset', 'computedOffset', 'easing', 'composite', ...composited].includes(p)) };
      }, COMPOSITED);
      info.annotations.push({ type: 'measured', description: JSON.stringify({ ...m, exchange: moved }) });
      expect(moved.painted, 'what the exchange animates besides transform and opacity').toEqual([]);
      if (hidden) {
        expect(m.running, 'animations running while hidden').toBe(0);
        expect(moved.inCall, 'lines in a call while hidden').toBe(0);
        expect(m.frames).toBe(0);
        return;
      }
      expect(moved.running, 'a call moves').toBeGreaterThan(0);
      expect(m.frames, 'no script on every frame: CSS runs the calls').toBeLessThanOrEqual(STATUS_BUDGET.frames);
      expect(m.scriptMs).toBeLessThanOrEqual(STATUS_BUDGET.scriptMs);
      if (m.paints !== undefined) expect(m.paints).toBeLessThanOrEqual(STATUS_BUDGET.paints);
      if (m.mainMs !== undefined) expect(m.mainMs).toBeLessThanOrEqual(STATUS_BUDGET.mainMs);
    });
  }
});
