// The status screen (public/status.js) and the exchange it shows while Bulbboard works (public/exchange.js): what a
// test reads of them, and what it does to them. Actions first, then this screen's reads. The specs say what must be true.
import { type App, expect } from '../fixtures.ts';

/** What the screen is showing now, in the page. */
export interface ScreenFacts {
  /** The kind of screen open (starting, reading, offline, update, link, error), or null when it is closed. */
  shown: string | null;
  /** The calls in flight, caller > callee. */
  inCall: string[];
  /** The exchange's and the board's animations that run now. */
  running: number;
  /** Whether the board of lamps shows, and the exchange. */
  board: boolean;
  exchange: boolean;
  /** How many stations the map draws: one open ring each, in one path. */
  stations: number;
}

export const statusActions = (app: App) => {
  const page = app.page;
  const screen = page.locator('#status-screen');
  return {
    screen,
    title: page.locator('#status-title'),
    detail: page.locator('#status-detail'),
    retry: page.locator('#status-retry'),
    actions: page.locator('#status-actions'),
    exchange: page.locator('#status-exchange'),
    lamps: page.locator('#status-lights .lamp'),
    steps: page.locator('#status-steps .lamp'),
    chip: page.locator('#version-chip'),
    chipText: page.locator('#version-chip .chip-text'),

    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Loads the page from `url` and returns at once: the screen is up, whatever it says. */
    async load(url: string) {
      await page.goto(url);
      await expect(screen).toBeAttached();
    },

    /** The page asks the server again now, as when it is shown again, without waiting for an answer (there may be none). */
    askNow: () => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange'))),

    /** Puts a screen up as a module does (public/status.js showStatus). */
    show: (spec: Record<string, unknown>) => page.evaluate(([url, s]) => import(url).then((m) => m.showStatus(s)), ['/status.js', spec] as const),

    /** Takes down the screen of `kind` (public/status.js hideStatus). */
    hide: (kind: string) => page.evaluate(([url, k]) => import(url).then((m) => m.hideStatus(k)), ['/status.js', kind] as const),

    /** Focuses the page's filter field, under the screen; resolves with whether focus went there. */
    focusFilter: () =>
      page.evaluate(() => {
        document.getElementById('filter')!.focus();
        return document.activeElement?.id === 'filter';
      }),

    /** Starts noting whether the screen ever opens from now on (`screenOpened`). */
    watchScreen: () =>
      page.evaluate(() => {
        const w = window as unknown as { screenSeen: boolean };
        w.screenSeen = false;
        const s = document.getElementById('status-screen')!;
        new MutationObserver(() => void (s.hasAttribute('open') && (w.screenSeen = true))).observe(s, { attributes: true });
      }),

    /** Lights every part of the exchange at full strength, so each colour is read as it is, not where its call happens to be. */
    lightAll: () =>
      page.evaluate(() => {
        const style = Object.assign(document.createElement('style'), { id: 'lit', textContent: '#status-exchange i, #status-exchange .exchange-route { animation: none !important; opacity: 1 !important; }' });
        document.head.append(style);
      }),
    unlight: () => page.evaluate(() => document.getElementById('lit')?.remove()),

    // -------------------------------------------------------------------------------------------------------
    // Reads
    // -------------------------------------------------------------------------------------------------------

    /** The screen, the exchange and the board as they are now. */
    facts: (): Promise<ScreenFacts> =>
      page.evaluate(() => {
        const s = document.getElementById('status-screen') as HTMLDialogElement;
        const stops = document.querySelector('#status-exchange .metro-stops')?.getAttribute('d') ?? '';
        return {
          shown: s.open ? (s.dataset.kind ?? '') : null,
          inCall: [...document.querySelectorAll<HTMLElement>('#status-exchange .exchange-slot[data-from]')].map((slot) => `${slot.dataset.from} > ${slot.dataset.to}`),
          running: document.getAnimations().filter((a) => a.playState === 'running' && ((a.effect as KeyframeEffect | null)?.target as Element | null)?.closest?.('#status-lights, #status-exchange')).length,
          board: document.getElementById('status-lights')!.checkVisibility(),
          exchange: document.getElementById('status-exchange')!.checkVisibility(),
          stations: (stops.match(/M/g) ?? []).length,
        };
      }),

    /** The kind of screen open, or null. */
    shown: () => page.evaluate(() => ((s) => (s.open ? (s.dataset.kind ?? '') : null))(document.getElementById('status-screen') as HTMLDialogElement)),

    /** Whether the screen opened since `watchScreen`. */
    screenOpened: () => page.evaluate(() => (window as unknown as { screenSeen: boolean }).screenSeen),

    /** Whether focus is on the screen (the page under it takes none while it is modal). */
    focusOnScreen: () => page.evaluate(() => document.getElementById('status-screen')!.contains(document.activeElement)),

    /** The id of the element that has the focus. */
    focused: () => page.evaluate(() => document.activeElement?.id ?? ''),

    /** A palette token (`--rose`) as the colour it is now. */
    tone: (token: string) =>
      page.evaluate((t) => {
        const probe = document.createElement('i');
        probe.style.color = `var(${t})`;
        document.body.append(probe);
        const colour = getComputedStyle(probe).color;
        probe.remove();
        return colour;
      }, token),

    /** A computed style property of the first element `selector` finds in the exchange. */
    paint: (selector: string, property: string) => page.evaluate(([sel, prop]) => getComputedStyle(document.querySelector(`#status-exchange ${sel}`)!).getPropertyValue(prop!), [selector, property] as const),

    /** The radius of each station's ring on the map, with how many rings have it. */
    ringSizes: () =>
      page.evaluate(() => {
        const counts: Record<string, number> = {};
        for (const m of document.querySelector('#status-exchange .metro-stops')!.getAttribute('d')!.matchAll(/a([\d.]+) /g)) counts[m[1]!] = (counts[m[1]!] ?? 0) + 0.5;
        return counts;
      }),

    /**
     * Words on the map: its text, what names a capital in an attribute, the elements a name could be written in, and the
     * visible elements with text of their own.
     */
    writingOnMap: (names: string[]) =>
      page.evaluate((cities) => {
        const world = document.getElementById('status-exchange')!.parentElement!;
        const all = [...world.querySelectorAll<HTMLElement>('*')];
        return {
          text: (world.textContent ?? '').trim(),
          labelled: all.filter((el) => cities.some((n) => [el.getAttribute('aria-label'), el.getAttribute('title'), el.dataset?.city, el.textContent].includes(n))).length,
          writing: world.querySelectorAll('text, tspan, .exchange-plate, .exchange-name, [data-side], [data-narrow]').length,
          visible: all.filter((el) => el.checkVisibility() && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())).length,
        };
      }, names),

    /** The exchange's animations now: how long each lasts, which properties they move, and their play states. */
    animations: () =>
      page.evaluate(() => {
        const ours = document.getAnimations().filter((a) => ((a.effect as KeyframeEffect | null)?.target as Element | null)?.closest?.('#status-exchange'));
        return {
          count: ours.length,
          durations: [...new Set(ours.map((a) => (a.effect as KeyframeEffect).getTiming().duration))],
          moved: [...new Set(ours.flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k))))],
          states: [...new Set(ours.map((a) => a.playState))],
        };
      }),

    /**
     * The light of the one call in flight, stopped along its run at the start, the middle and the end of each half: how
     * far it is from where it should be (the caller's station, the exchange, the callee's), and whether it is on the lit route.
     */
    lightAlongItsRun: (runOut: readonly [number, number], runIn: readonly [number, number], callMs: number) =>
      page.evaluate(
        ([out, back, ms]) => {
          const stage = document.getElementById('status-exchange')!;
          const box = stage.getBoundingClientRect();
          const centre = (el: Element) => {
            const r = el.getBoundingClientRect();
            return [r.left + r.width / 2, r.top + r.height / 2] as const;
          };
          const slot = stage.querySelector('.exchange-slot[data-from]')!;
          const hub = centre(slot.querySelector('.exchange-core')!);
          const caller = centre(slot.querySelector('.exchange-rose')!);
          const callee = centre(slot.querySelectorAll('.exchange-gold')[1]!);
          const [routeOut, routeBack] = [...slot.querySelectorAll<SVGPathElement>('.exchange-route path')];
          const spark = slot.querySelector('.exchange-spark')!;
          const run = spark.getAnimations().find((a) => (a.effect as KeyframeEffect).getKeyframes().some((k) => k.transform && k.transform !== 'none'))!;
          run.pause();
          const where: Array<{ run: string; at: string; off: number; onRoute: boolean }> = [];
          const unit = 1000 / box.width;
          const halves = [
            ['out', out, routeOut!, caller, hub],
            ['in', back, routeBack!, hub, callee],
          ] as const;
          for (const [name, [from, to], route, start, end] of halves) {
            for (const [at, share] of [['start', 0], ['middle', 0.5], ['end', 1]] as const) {
              run.currentTime = (from + (to - from) * share) * ms;
              const p = centre(spark);
              const want = at === 'start' ? start : at === 'end' ? end : null;
              const onRoute = route.isPointInStroke(new DOMPoint((p[0] - box.left) * unit, (p[1] - box.top) * unit));
              where.push({ run: name, at, off: want ? Math.hypot(p[0] - want[0], p[1] - want[1]) : 0, onRoute });
            }
          }
          run.play();
          return where;
        },
        [runOut, runIn, callMs] as const,
      ),

    /** The still call reduced motion shows: its routes, and its dots as [cx, cy, r]. */
    stillCall: () =>
      page.evaluate(() => ({
        still: document.getElementById('status-exchange')!.hasAttribute('data-still'),
        opacity: getComputedStyle(document.querySelector('#status-exchange .metro-still')!).opacity,
        routes: document.querySelectorAll('#status-exchange .metro-still path').length,
        dots: [...document.querySelectorAll('#status-exchange .metro-still circle')].map((c) => ['cx', 'cy', 'r'].map((a) => Number(c.getAttribute(a)))),
        lines: (document.querySelector('#status-exchange .metro-lines')!.getAttribute('d')!.match(/M/g) ?? []).length,
        lightShows: [...document.querySelectorAll('#status-exchange .exchange-slot i')].some((l) => getComputedStyle(l).opacity !== '0'),
      })),

    /** The board of lamps: how many, whether each is a small lamp in `look`, hidden from screen readers, and their animations. */
    board: (look: string) =>
      page.evaluate((state) => {
        const lamps = [...document.querySelectorAll('#status-lights .lamp')];
        return {
          count: lamps.length,
          allInLook: lamps.every((l) => l.matches(`.lamp.small[data-state="${state}"][aria-hidden="true"]`)),
          animations: [...new Set(lamps.map((l) => getComputedStyle(l).animationName))],
          allShow: lamps.every((l) => Number(getComputedStyle(l).opacity) === 1),
          shown: document.getElementById('status-lights')!.checkVisibility(),
        };
      }, look),
  };
};

/** An exchange of the test's own in a stage of its own (`#own`), built from public/exchange.js with `seed`; `motion` false is reduced motion. */
export const ownExchange = (app: App) => {
  const page = app.page;
  type Ex = { start(): void; stop(): void; running: boolean; pending: number; calls: number; cities: string[] };
  return {
    /** Builds a fresh exchange (stopping the one before); resolves with its cities. */
    make: (seed: number, motion = true) =>
      page.evaluate(
        ([url, s, m]) =>
          import(url).then(({ createExchange }) => {
            const w = window as unknown as { ex?: Ex };
            w.ex?.stop();
            document.getElementById('own')?.remove();
            const stage = Object.assign(document.createElement('div'), { id: 'own', className: 'exchange-stage' });
            document.body.append(stage);
            w.ex = createExchange(stage, { seed: s, reducedMotion: () => !m });
            return w.ex!.cities;
          }),
        ['/exchange.js', seed, motion] as const,
      ),
    start: () => page.evaluate(() => (window as unknown as { ex: Ex }).ex.start()),
    stop: () => page.evaluate(() => (window as unknown as { ex: Ex }).ex.stop()),
    /** Whether it runs, its timers, its calls so far, the calls in flight, its animations and whether it shows the still call. */
    facts: () =>
      page.evaluate(() => {
        const e = (window as unknown as { ex: Ex }).ex;
        const own = document.getElementById('own')!;
        return {
          running: e.running,
          pending: e.pending,
          calls: e.calls,
          inCall: [...own.querySelectorAll<HTMLElement>('.exchange-slot[data-from]')].map((s) => `${s.dataset.from} > ${s.dataset.to}`),
          routes: own.querySelectorAll('.exchange-route').length,
          animations: own.getAnimations({ subtree: true }).length,
          still: own.hasAttribute('data-still'),
        };
      }),
  };
};

/** The calls an exchange made since `watchCalls`: when each started and ended on the page's clock, who called whom, the most in flight at once. */
export interface CallLog {
  starts: number[];
  ends: number[];
  pairs: string[];
  most: number;
}

/** Starts noting every call the exchange in `stage` (#own, #status-exchange) makes from now on, as it is marked in flight: a record, not a poll. */
export const watchCalls = (app: App, stage: string): Promise<void> =>
  app.page.evaluate((selector) => {
    const log: CallLog = { starts: [], ends: [], pairs: [], most: 0 };
    (window as unknown as { calls: CallLog }).calls = log;
    const root = document.querySelector(selector)!;
    new MutationObserver((records) => {
      const now = performance.now();
      for (const r of records) {
        const slot = r.target as HTMLElement;
        if (slot.dataset.from) {
          log.starts.push(now);
          log.pairs.push(`${slot.dataset.from} > ${slot.dataset.to}`);
        } else log.ends.push(now);
      }
      log.most = Math.max(log.most, root.querySelectorAll('.exchange-slot[data-from]').length);
    }).observe(root, { subtree: true, attributes: true, attributeFilter: ['data-from'] });
  }, stage);

/** What `watchCalls` noted so far. */
export const callLog = (app: App): Promise<CallLog> => app.page.evaluate(() => structuredClone((window as unknown as { calls: CallLog }).calls));

/** Stops the page's clock where it is (Playwright's clock, installed before the page loaded): from now on only the test moves it. */
export async function pauseClock(app: App): Promise<void> {
  // A moment ahead of the page's clock, which flows on meanwhile; again if that moment passed before the pause got there.
  for (let tries = 0; ; tries++) {
    const now = await app.page.evaluate(() => Date.now());
    try {
      return await app.page.clock.pauseAt(now + 50);
    } catch (err) {
      if (!/to the past/.test(String(err)) || tries === 5) throw err;
    }
  }
}
