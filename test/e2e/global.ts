// What every page of the app shares, for the specs of any page: opening the page, the rail, the Settings
// dialog, the status screen, the address bar and the requests the page sends. Actions first, then assertions.
// Assertions are never hidden in an action: an action does what a person does and waits for the page to
// take it, a spec says what must be true after.
import type { Locator } from '@playwright/test';
import { type App, expect } from './fixtures.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { EMPTY } from '../../public/empty.js';
import { type Face, type LampFacts, type Rgba, barContrast, lampFactsScript, outlineOf, parseColor, parseLayers, parseShadows, ratio, shapeOf } from '../lamp-contrast.ts';

/** One request the page sent: what, where, and the headers the server judges it by. */
export interface Sent {
  method: string;
  path: string;
  auth: string | undefined;
  origin: string | undefined;
}

// ---------------------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------------------

/** Opens the page at `view` (repos, team, inbox …) and waits until its starting screen has closed. */
export async function openPage(app: App, view = 'repos', query: Record<string, string> = {}): Promise<void> {
  await app.page.goto(app.url(view, query));
  await expect(app.page.locator('#status-screen'), 'the page signed in and drew its first state').toBeHidden({ timeout: FIRST_DRAW_MS });
}

/**
 * How long the first draw of a loaded page may take: the wait ends the moment the status screen closes, so a
 * quiet Mac never waits for it. The 10 s of an ordinary expectation was exceeded when three suites ran at once
 * (the page's scripts load and the first state is drawn late); a test that loads the page several times has
 * to raise its own timeout (test.setTimeout) to match.
 */
const FIRST_DRAW_MS = 30_000;

/**
 * Loads the page again at the same view and waits until its starting screen has closed: the demo answers from the
 * state the test has set since; the real server's page is opened with its link again, as `bulbboard open` does,
 * since the token left the address bar and a reload would ask for it.
 */
export async function reloadPage(app: App): Promise<void> {
  if (app.harness !== 'demo') {
    const view = /^#\/([\w-]+)/.exec(new URL(app.page.url()).hash)?.[1] ?? 'repos';
    await app.page.goto('about:blank');
    await app.page.goto(app.url(view));
  } else await app.page.reload();
  await expect(app.page.locator('#status-screen'), 'the page signed in and drew its first state').toBeHidden({ timeout: FIRST_DRAW_MS });
}

/**
 * The page asks for the state now, as when it is shown again, on either harness; resolves once what it got is drawn.
 * On the real server it waits for the answer to that request; the demo answers in the page (app.demo.pollNow).
 */
export async function pollNow(app: App): Promise<void> {
  if (app.harness === 'demo') return app.demo.pollNow();
  const answered = app.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/state');
  await app.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await answered;
  await app.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

/** Clicks the rail's entry `name` (Team, Inbox …). */
export async function goTo(app: App, name: string): Promise<void> {
  // The link's name says what it counts too ("Inbox, 3 need you"): the view's name, then a comma or the end.
  await app.page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: new RegExp(`^${name}(,|$)`) }).click();
}

/** Opens Settings from the top bar, unless it is open already, and waits for its form. */
export async function openSettings(app: App): Promise<void> {
  const dialog = app.page.getByRole('dialog', { name: 'Settings' });
  if (!(await dialog.isVisible())) await app.page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(dialog.locator('form.settings-form')).toBeVisible();
}

/**
 * Opens the section `key` of the open Settings (limits, you, repos, sessions, orchestrator, review, cleanup, updates, app,
 * server, modules, token, help, theme) unless it is open, so its fields and buttons can be reached: only Limits is open at
 * the start, the others are folded. Resolves with the section.
 */
export async function openSettingsSection(app: App, key: string) {
  const section = app.page.locator(`#settings-dialog [data-section="${key}"]`);
  const button = section.locator(':scope > .disclosure-head > .disclosure-button');
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
  await expect(button, `${key} is open`).toHaveAttribute('aria-expanded', 'true');
  return section;
}

/**
 * In the open Settings, picks `value` of the choice labelled `label` in the section `section` and saves; waits for the
 * answer to show. On the real server, resolves with the status the server answered the save with; on the demo (saved in
 * the browser, no request) with null.
 */
export async function saveSetting(app: App, section: string, label: string, value: string): Promise<number | null> {
  const dialog = app.page.getByRole('dialog', { name: 'Settings' });
  await openSettingsSection(app, section);
  await dialog.getByLabel(label, { exact: true }).selectOption(value);
  const save = () => dialog.getByRole('button', { name: 'Save', exact: true }).click();
  let status: number | null = null;
  if (app.harness !== 'demo') {
    const [answer] = await Promise.all([app.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/actions/settings.update'), save()]);
    status = answer.status();
  } else await save();
  await expect(dialog.locator('.settings-form > .settings-actions [role="status"]')).not.toHaveText(/^(Saving…)?$/);
  return status;
}

/** The requests a page sent, in order: what and where at once, the headers once they are known. */
export interface RequestLog {
  /** How many requests were sent so far: an index to look from. */
  count(): number;
  /** The requests sent from index `from` on, with their headers. */
  sent(from?: number): Promise<Sent[]>;
  /** Waits until `path` was asked for `times` times after index `after`; resolves with the index of the last of them. */
  waitFor(path: string, after?: number, times?: number, timeout?: number): Promise<number>;
}

/** Starts writing down every request the page sends from now on, with the headers that went with it. */
export function recordRequests(app: App): RequestLog {
  const seen: Array<{ path: string; sent: Promise<Sent> }> = [];
  app.page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    const sent = (headers: Record<string, string>): Sent => ({ method: r.method(), path, auth: headers.authorization, origin: headers.origin });
    seen.push({ path, sent: r.allHeaders().then(sent, () => sent(r.headers())) });
  });
  const matches = (path: string, after: number) => seen.flatMap((s, i) => (i >= after && s.path === path ? [i] : []));
  return {
    count: () => seen.length,
    sent: (from = 0) => Promise.all(seen.slice(from).map((s) => s.sent)),
    async waitFor(path, after = 0, times = 1, timeout = 30_000) {
      await expect.poll(() => matches(path, after).length, { message: `${times} × ${path} after request ${after}`, timeout }).toBeGreaterThanOrEqual(times);
      return matches(path, after)[times - 1]!;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------------------------------------

/** The rail's entries, by view, in order. */
const railViews = (app: App) => app.page.locator('#views a').evaluateAll((links) => links.map((a) => (a as HTMLElement).dataset.view));

/** The rail's entry `view` comes right after `before`. */
export async function assertRailOrder(app: App, before: string, view: string): Promise<void> {
  await expect.poll(async () => {
    const views = await railViews(app);
    return views.slice(views.indexOf(before), views.indexOf(before) + 2);
  }, `${view} right after ${before} in the rail`).toEqual([before, view]);
}

/** Neither the rail nor the phone's tab bar has an entry for `view`. */
export async function assertNoRailEntry(app: App, view: string): Promise<void> {
  await expect(app.page.locator(`#views a[data-view="${view}"], #tabbar a[data-view="${view}"]`)).toHaveCount(0);
}

/** The open Settings shows `value` for the choice labelled `label` in the section `section`. */
export async function assertSetting(app: App, section: string, label: string, value: string): Promise<void> {
  await openSettingsSection(app, section);
  await expect(app.page.locator('#settings-dialog').getByLabel(label, { exact: true })).toHaveValue(value);
}

/**
 * `scope` shows the empty view `name` (public/empty.js) and nothing in its place: its drawing (an SVG, the one lit
 * lamp over it, hidden from assistive technology) and its line, the one empty.js gives that view.
 */
export async function assertEmptyView(scope: Locator, name: string): Promise<void> {
  const empty = scope.locator('.empty-view');
  await expect(empty, `one empty view, ${name}'s`).toHaveCount(1);
  await expect(empty).toHaveAttribute('data-empty', name);
  await expect(empty).toBeVisible();
  const art = empty.locator('.empty-art');
  await expect(art).toHaveAttribute('aria-hidden', 'true');
  await expect(art.locator('svg')).toHaveCount(1);
  await expect(art.locator('.lamp[data-state="busy"]'), 'Bulbboard, running').toHaveCount(1);
  await expect(empty.locator('.empty-line')).toHaveText(EMPTY[name].line);
}

/**
 * How far, in px, an empty view's drawing and its line stand off the middle of the block it is in (its content box):
 * the ink as drawn (every ring, line and lamp, a lamp by its face) and the line's text as set.
 */
export function emptyOffCentre(empty: Locator): Promise<{ ink: number; line: number }> {
  return empty.evaluate((ev) => {
    const box = ev.parentElement!.getBoundingClientRect();
    const pad = getComputedStyle(ev.parentElement!);
    const middle = (box.left + parseFloat(pad.paddingLeft) + box.right - parseFloat(pad.paddingRight)) / 2;
    const midOf = (rects: DOMRect[]) => (Math.min(...rects.map((r) => r.left)) + Math.max(...rects.map((r) => r.right))) / 2;
    const ink = [...ev.querySelectorAll('.empty-art svg :is(path, circle, rect), .empty-art .lamp')].map((e) => e.getBoundingClientRect());
    const text = document.createRange();
    text.selectNodeContents(ev.querySelector('.empty-line')!);
    const off = (rects: DOMRect[]) => Math.round(Math.abs(midOf(rects) - middle) * 10) / 10;
    return { ink: off(ink), line: off([...text.getClientRects()]) };
  });
}

/** `scope` shows no empty view: it has something in it. */
export async function assertNoEmptyView(scope: Locator): Promise<void> {
  await expect(scope.locator('.empty-view')).toHaveCount(0);
}

/** The page shows `view` at #/<view>. */
export async function assertShowsView(app: App, view: string): Promise<void> {
  await expect(app.page).toHaveURL(new RegExp(`#/${view}$`));
  await expect(app.page.locator(`#view-${view}`)).toBeVisible();
}

/** The address bar holds exactly `rest` after the origin's path: the query and the view, never the token. */
export async function assertAddress(app: App, rest: string): Promise<void> {
  await expect.poll(() => app.page.evaluate(() => location.search + location.hash), 'a copied or shared address carries no token').toBe(rest);
}

/** The Now strip's counts, one per look, read as a person reads them. */
export async function assertNowLamps(app: App, expected: string[]): Promise<void> {
  await expect(counts(app)).toHaveText(expected);
}

/** The starting screen is up again and says `title`, with `detail` in its text. */
export async function assertStatusScreen(app: App, title: string, detail: RegExp): Promise<void> {
  await expect(app.page.locator('#status-title')).toHaveText(title);
  await expect(app.page.locator('#status-detail')).toContainText(detail);
}

// ---------------------------------------------------------------------------------------------------------
// The Now strip on top of every section (renderCall, renderOrchestrator, renderLamps in public/app.js)
// ---------------------------------------------------------------------------------------------------------

const now = (app: App) => app.page.locator('#now');
/** The strip's counts: a list named Sessions by state, one item per look. */
const counts = (app: App) => app.page.getByRole('list', { name: 'Sessions by state' }).getByRole('listitem');
const nowCall = (app: App) => app.page.locator('#now-call');
const normalized = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

/** Goes to the view `view` from the rail, and waits for the page to show it. */
export async function showView(app: App, view: string): Promise<void> {
  await clickRailLink(app, view);
  await expect(app.page.locator('body')).toHaveAttribute('data-view', view);
}

/** Presses the call's own button (Answer) in the strip. */
export const pressCallButton = (app: App, name: string): Promise<void> => nowCall(app).getByRole('button', { name, exact: true }).click();

/** Presses the strip's "+N more" link to the Inbox. */
export const pressMoreCalls = (app: App): Promise<void> => nowCall(app).getByRole('link', { name: /^\+\d+ more/ }).click();

/** What the strip's three parts of the page's layout measure now: the strip, its call, and the board's distance below the strip's top. */
export async function measureNow(app: App): Promise<{ strip: number; call: number; board: number }> {
  return app.page.evaluate(() => ({
    strip: document.querySelector('#now')!.getBoundingClientRect().height,
    call: document.querySelector('#now-call')!.getBoundingClientRect().height,
    board: document.querySelector('#board')!.getBoundingClientRect().top - document.querySelector('#now')!.getBoundingClientRect().top,
  }));
}

/** The strip's text, whole. */
export const nowText = (app: App): Promise<string> => now(app).evaluate((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim());

/** The strip is a section named Now with the call, the orchestrator, the counts, the module line and the status in it, in this order. */
export async function assertNowLandmark(app: App): Promise<void> {
  await expect(now(app)).toHaveJSProperty('tagName', 'SECTION');
  await expect(now(app)).toHaveAttribute('aria-label', 'Now');
  await expect.poll(() => now(app).locator('.now-call, #orchestrator, #now-lamps, #now-module, #now-status').evaluateAll((els) => els.map((e) => e.id)), 'the parts of the strip').toEqual(['now-call', 'orchestrator', 'now-lamps', 'now-module', 'now-status']);
  await expect(app.page.locator('#now-module'), 'room for one module line; no module yet').toBeHidden();
}

/** The strip is on the page shown now. */
export const assertNowShown = (app: App): Promise<void> => expect(now(app)).toBeVisible();

/** The call in the strip: its lamp's look, its title, how long it waited, where it is from, and the rest as one link to the Inbox. */
export async function assertCall(app: App, expected: { title: string; when: string; meta: string; more: string; answer: string }): Promise<void> {
  const call = nowCall(app);
  await expect(call).toHaveAttribute('data-state', 'call');
  await expect(call.locator('.lamp').first()).toHaveAttribute('data-state', 'waiting');
  await expect(call.locator('.now-call-title')).toHaveText(expected.title);
  await expect(call.locator('.now-call-when')).toHaveText(expected.when);
  await expect(call.locator('.now-call-meta').first()).toHaveText(expected.meta);
  await expect(call.getByRole('link', { name: expected.more, exact: true })).toHaveAttribute('href', '#/inbox');
  await expect(call.getByRole('button', { name: expected.answer, exact: true })).toHaveText('Answer');
}

/** No call: the strip says so in words, and in plain words for a screen reader. */
export async function assertNoCall(app: App): Promise<void> {
  await expect(nowCall(app)).toHaveAttribute('data-state', 'calm');
  await expect(nowCall(app)).toHaveText('No calls for you');
  await expect(nowCall(app).getByRole('group', { name: 'Nothing needs you right now' })).toBeVisible();
}

/** A failed Answer's error: the whole message, wrapped to whole lines in the card, next to the call's repo and task, with the message in its title. */
export async function assertCallFailure(app: App, message: string, meta: string): Promise<void> {
  const call = nowCall(app);
  const fail = call.locator('.now-fail');
  await expect(fail).toHaveText(message);
  await expect(call.locator('.now-call-meta:not(.now-fail)')).toHaveText(meta);
  await expect(fail).toHaveAttribute('title', message);
  const box = await fail.evaluate((e) => {
    const cs = getComputedStyle(e);
    const card = document.querySelector('#now-call')!;
    return {
      lines: Math.round(e.getBoundingClientRect().height / parseFloat(cs.lineHeight)),
      wide: e.scrollWidth > e.clientWidth,
      whole: e.scrollHeight <= e.clientHeight + 1,
      fits: card.scrollHeight <= card.clientHeight + 1,
    };
  });
  expect(box.lines, 'two to four whole lines').toBeGreaterThanOrEqual(2);
  expect(box.lines).toBeLessThanOrEqual(4);
  expect(box.whole, 'the whole error shows, nothing clamped').toBe(true);
  expect(box.wide, 'not cut at its side').toBe(false);
  expect(box.fits, 'the call card holds it').toBe(true);
}

/** The strip's counts, one per look: the look and the words, as a person reads them. */
export async function assertNowCounts(app: App, expected: Array<{ lamp: string; text: string }>): Promise<void> {
  await expect
    .poll(() => counts(app).evaluateAll((lis) => lis.map((li) => ({ lamp: li.querySelector('.lamp')?.getAttribute('data-state') ?? '', text: li.textContent!.trim() }))), 'the strip’s counts')
    .toEqual(expected);
}

/** The strip says nothing of what is not a call for you (findings, merges, reviews, guardrails, a pause …). */
export async function assertNowLeavesOut(app: App, words: RegExp): Promise<void> {
  expect(await nowText(app)).not.toMatch(words);
}

/** The legend of the looks: each with its plain meaning, drawn with the lamp itself. */
export async function assertLegend(app: App, expected: string[], looks: string[]): Promise<void> {
  await expect(app.page.locator('.lamp-legend li')).toHaveText(expected);
  await expect.poll(() => app.page.locator('.lamp-legend .lamp').evaluateAll((lamps) => lamps.map((l) => (l as HTMLElement).dataset.state)), 'the lamps of the legend').toEqual(looks);
}

/** The strip's counts fit their row and the page does not scroll sideways; a quiet count cut with an ellipsis has its whole text in its title. */
export async function assertNowFits(app: App, width: number): Promise<void> {
  const fit = await app.page.evaluate(() => {
    const c = document.querySelector('#now-lamps')!;
    const quiet = document.querySelector('#now-lamps [data-tone="quiet"] > span:last-child') as HTMLElement | null;
    return { counts: [c.scrollWidth, c.clientWidth], page: [document.documentElement.scrollWidth, document.documentElement.clientWidth], quiet: quiet && { title: quiet.title, text: quiet.textContent!.trim() } };
  });
  expect(fit.counts[0], `at ${width} px the counts fit their row: ${JSON.stringify(fit)}`).toBeLessThanOrEqual(fit.counts[1]!);
  expect(fit.page[0], `at ${width} px the page does not scroll sideways: ${JSON.stringify(fit)}`).toBeLessThanOrEqual(fit.page[1]!);
  expect(fit.quiet, 'the strip has a quiet count').not.toBeNull();
  if (fit.quiet!.text.includes('·')) expect(fit.quiet!.title, `at ${width} px the quiet count's title says all of it`).toBe(fit.quiet!.text);
}

/** The strip's status line is a polite live region. */
export async function assertNowIsLiveRegion(app: App): Promise<void> {
  await expect(now(app).getByRole('status')).toHaveAttribute('aria-live', 'polite');
}

/** What the live region has said. */
export const assertSaid = (app: App, text: string): Promise<void> => expect(now(app).getByRole('status')).toHaveText(text);

/** How many animations of the call's lamp run now, and which properties they animate. */
export const runningPulses = (app: App): Promise<number> => app.page.locator('#now-call .lamp').first().evaluate((l) => l.getAnimations().filter((a) => a.playState === 'running').length);

/** Only opacity is animated on the call's lamp. */
export async function assertPulseIsOpacity(app: App): Promise<void> {
  const props = await app.page.locator('#now-call .lamp').first().evaluate((l) =>
    [...new Set(l.getAnimations().flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k))))].filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)),
  );
  expect(props, 'opacity alone animates').toEqual(['opacity']);
}

/** The strip sticks under the toolbar after a scroll, is compact, and its buttons are tall enough for a finger. */
export async function assertNowStickyCard(app: App): Promise<void> {
  await expect(now(app)).toHaveCSS('position', 'sticky');
  await app.page.evaluate(() => scrollTo(0, 1200));
  await app.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const where = await app.page.evaluate(() => ({ now: Math.round(document.querySelector('#now')!.getBoundingClientRect().top), toolbar: Math.round(document.querySelector('.toolbar')!.getBoundingClientRect().bottom) }));
  expect(Math.abs(where.now - where.toolbar), `under the toolbar after a scroll: ${JSON.stringify(where)}`).toBeLessThanOrEqual(1);
  // Compact: the call wraps whole (WCAG 1.4.10) and the card grows with it, so its height depends on the font (250 px of a
  // 640 px screen here, 286 px with a wide font such as the Linux container's), but it leaves half the screen to the page.
  const screen = await app.page.evaluate(() => innerHeight);
  expect((await measureNow(app)).strip, `compact: at most half of a ${screen} px tall screen`).toBeLessThanOrEqual(0.5 * screen);
  const targets = await now(app).getByRole('button').evaluateAll((bs) => bs.filter((b) => b.checkVisibility()).map((b) => b.getBoundingClientRect().height));
  expect(targets.length > 0 && targets.every((h) => h >= 44), `buttons 44 px tall or more for a finger: ${targets.join(', ') || 'no button'}`).toBe(true);
}

// ---------------------------------------------------------------------------------------------------------
// Lamps: every mark drawn as a lamp has one of three looks and its word (docs/lamps.md)
// ---------------------------------------------------------------------------------------------------------

/** The look each state is drawn in, as docs/lamps.md has it: what the person must do. Written out here, never read from the page. */
export const LAMP_LOOK: Record<string, 'busy' | 'waiting' | 'failed' | 'quiet'> = {
  busy: 'busy',
  waiting: 'waiting',
  warn: 'waiting',
  bad: 'failed',
  idle: 'quiet',
  others: 'quiet',
  limited: 'quiet',
  interrupted: 'quiet',
  stopped: 'quiet',
  unknown: 'quiet',
  off: 'quiet',
  ok: 'quiet',
  quiet: 'quiet',
};

interface Mark {
  state: string;
  activity: string;
  text: string;
}

/** The visible lamp marks inside `root`, each with the text of the row it stands in. */
const lampMarks = (app: App, root: string): Promise<Mark[]> =>
  app.page.locator(`${root} .lamp[data-activity]`).evaluateAll((lamps) =>
    lamps
      .filter((l) => l.checkVisibility())
      .map((l) => ({
        state: (l as HTMLElement).dataset.state!,
        activity: (l as HTMLElement).dataset.activity!,
        text: ((l.closest('li, tr, article, summary, .chip, .jack, p, button') ?? l.parentElement) as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
      })),
  );

/** Opens the view at the rail, from a page already open, and waits until it is drawn with lamps. */
export async function showViewWithLamps(app: App, view: string): Promise<void> {
  await showView(app, view);
  await expect(app.page.locator(`#view-${view} .lamp`).first()).toBeVisible();
}

/** The marks of `root` whose row says `needle` are drawn in the look their state maps to, with their word beside the lamp. */
export async function assertMark(app: App, root: string, needle: RegExp, activity: string, word: RegExp, why: string): Promise<void> {
  await expect
    .poll(async () => {
      const all = await lampMarks(app, root);
      const found = all.filter((m) => needle.test(m.text));
      if (!found.length) return `${why}: no mark with ${needle} in ${root}; saw ${all.map((m) => m.text.slice(0, 40)).join(' | ')}`;
      for (const m of found) {
        if (m.activity !== activity) return `${why}: its state is ${m.activity}, not ${activity}`;
        if (m.state !== LAMP_LOOK[activity]) return `${why}: ${activity} is drawn as ${m.state}, not ${LAMP_LOOK[activity]}`;
        if (!word.test(m.text)) return `${why}: its word ${word} is not beside the lamp, in: ${m.text}`;
      }
      return 'ok';
    }, why)
    .toBe('ok');
}

/** Every mark of `root` is in the one look its state maps to, none is a fifth (the four looks: docs/design-system.md), and no lamp is drawn outside lamp() in dom.js. */
export async function assertThreeLooks(app: App, root: string): Promise<void> {
  const all = await lampMarks(app, root);
  expect(all.length, `marks in ${root}`).toBeGreaterThan(0);
  for (const m of all) {
    expect(LAMP_LOOK[m.activity], `${root}: "${m.text.slice(0, 50)}": ${m.activity} is a state the four looks know`).toBeDefined();
    expect(m.state, `${root}: "${m.text.slice(0, 50)}": ${m.activity} is drawn as ${LAMP_LOOK[m.activity]}, not ${m.state}`).toBe(LAMP_LOOK[m.activity]);
  }
  const bare = await app.page.locator(`${root} .lamp`).evaluateAll((lamps) => lamps.filter((l) => l.checkVisibility() && !(l as HTMLElement).dataset.activity).map((l) => l.parentElement!.innerText.slice(0, 40)));
  expect(bare, `${root}: no lamp is drawn outside lamp() in dom.js`).toEqual([]);
}

/** The Now strip's lamps on Repos: one count per look, each in its look. */
export async function assertNowLooks(app: App, expected: string[]): Promise<void> {
  await expect
    .poll(() => counts(app).evaluateAll((lis) => lis.map((li) => `${(li as HTMLElement).dataset.tone}:${li.querySelector('.lamp')!.getAttribute('data-state')}`)), 'one count per look, each drawn in its look')
    .toEqual(expected);
}

/** The steps of the setup guide: the look and state of each, and its word. */
export async function assertGuideSteps(app: App, activities: string[]): Promise<void> {
  await expect.poll(async () => (await lampMarks(app, '#guide-steps')).map((m) => m.activity), 'the state of each step of the guide').toEqual(activities);
  const steps = await lampMarks(app, '#guide-steps');
  for (const m of steps) expect(m.text, `its word: ${m.text}`).toMatch(({ busy: /done/, warn: /needs you/, off: /to do/ } as Record<string, RegExp>)[m.activity]!);
  expect(steps.find((m) => m.activity === 'warn')?.state, 'a step that needs you is Calling').toBe('waiting');
  await expect(app.page.locator('#guide-steps button[aria-current="step"]'), 'one step is the one you are on').toHaveCount(1);
}

/** The dots on the rail's entries are tiny lamps: shown while their view has something to say, Working or Calling, and not drawn when it has nothing. */
export async function assertNavDots(app: App): Promise<void> {
  const dots = await app.page.locator('#views .view-dot').evaluateAll((els) =>
    els.map((d) => ({
      dot: (d as HTMLElement).dataset.dot,
      state: (d as HTMLElement).dataset.state ?? null,
      tone: (d as HTMLElement).dataset.tone ?? null,
      // From lamp() (tiny): decoration (aria-hidden), or while lit a picture with its name (role img and aria-label, app.js renderNav).
      lamp: d.matches('.lamp.tiny') && (d.getAttribute('aria-hidden') === 'true' || (d.getAttribute('role') === 'img' && !!d.getAttribute('aria-label'))),
      hidden: getComputedStyle(d).display === 'none',
      width: d.getBoundingClientRect().width,
    })),
  );
  expect(dots.length > 0 && dots.every((d) => d.lamp), `every dot is a tiny lamp from lamp(): ${JSON.stringify(dots)}`).toBe(true);
  expect(dots.some((d) => d.dot === 'activity' && d.state === 'busy' && !d.hidden), `Activity's dot is Working: ${JSON.stringify(dots)}`).toBe(true);
  for (const d of dots) {
    expect(d.hidden, `a dot shows when its view has something to say: ${JSON.stringify(d)}`).toBe(!d.tone);
    if (d.tone) expect(['busy', 'waiting'], `a shown dot is Working or Calling: ${JSON.stringify(d)}`).toContain(d.state);
    else expect(d.width, `a dot with nothing to say is not drawn: ${JSON.stringify(d)}`).toBe(0);
  }
  // A view with nothing to say (no tone) has no dot, as renderNav leaves it.
  const gone = await app.page.locator('#views .view-dot[data-tone]:not([data-tone=""])').first().evaluate((d) => {
    const el = d as HTMLElement;
    const tone = el.dataset.tone!;
    el.dataset.tone = '';
    const result = { width: el.getBoundingClientRect().width, display: getComputedStyle(el).display };
    el.dataset.tone = tone;
    return result;
  });
  expect(gone, 'a dot whose view has nothing to say is not drawn').toEqual({ width: 0, display: 'none' });
}

// ---------------------------------------------------------------------------------------------------------
// The section registry (public/sections.js): the page's own sections, and one another script registers
// ---------------------------------------------------------------------------------------------------------

const SECTIONS_MODULE = '/sections.js';

/** Registers the Extras section as another script would (a key, a count, a body drawn from the state); removeExtras takes it out. */
export async function registerExtras(app: App): Promise<void> {
  await app.page.evaluate(
    (url) =>
      import(url).then((m) => {
        (window as any).removeExtras = m.sections.register({
          id: 'extras',
          name: 'Extras',
          key: 'x',
          badge: 'count',
          module: 'extras-matrix',
          count: (state: any) => ({ n: state.repos.length, tone: null, label: `${state.repos.length} repos` }),
          render: (el: HTMLElement, state: any) => {
            el.textContent = `Extras for ${state.repos.length} repos`;
          },
        });
      }),
    SECTIONS_MODULE,
  );
}

/** Takes the Extras section out again. */
export const removeExtras = (app: App): Promise<void> => app.page.evaluate(() => (window as any).removeExtras());

/** Registers a section whose draw throws. */
export async function registerBroken(app: App): Promise<void> {
  await app.page.evaluate(
    (url) =>
      import(url).then((m) =>
        m.sections.register({
          id: 'broken',
          name: 'Broken',
          render: () => {
            throw new Error('no data');
          },
        }),
      ),
    SECTIONS_MODULE,
  );
}

/** Presses `key` with nothing focused, as a person does to jump to a section. */
export const pressSectionKey = (app: App, key: string): Promise<void> => app.page.keyboard.press(key);

/** Clicks the rail's link to `view`. */
export const clickRailLink = (app: App, view: string): Promise<void> => app.page.locator(`#views a[data-view="${view}"]`).click();

/** The registry's sections, as `id:key`, in order. */
export async function assertRegistry(app: App, expected: string[]): Promise<void> {
  expect(await app.page.evaluate((url) => import(url).then((m) => m.sections.list().map((s: any) => `${s.id}:${s.key}`)), SECTIONS_MODULE)).toEqual(expected);
}

/** The links of `bar` (views: the rail, tabbar: the phone's), by view, in order. */
export async function assertBarLinks(app: App, bar: 'views' | 'tabbar', expected: string[]): Promise<void> {
  await expect.poll(() => app.page.locator(`#${bar} a`).evaluateAll((links) => links.map((a) => (a as HTMLElement).dataset.view)), `the links of #${bar}`).toEqual(expected);
}

/** Exactly the views `ids` (view-inbox …) are shown. */
export async function assertShownViews(app: App, ids: string[]): Promise<void> {
  await expect.poll(() => app.page.locator('.views-area > .view').evaluateAll((views) => views.filter((v) => !(v as HTMLElement).hidden).map((v) => v.id)), 'the views that are shown').toEqual(ids);
}

/** The rail marks `view` as the page you are on. */
export async function assertCurrentInRail(app: App, view: string): Promise<void> {
  await expect(app.page.locator('#views a[aria-current="page"]')).toHaveAttribute('data-view', view);
}

// ---------------------------------------------------------------------------------------------------------
// How the demo page loads (scripts/build-demo.ts: bulbboard.com/demo/): the loading screen, the script that
// starts after the first paint, and a page that does not move while the state is on its way. Chromium only: a
// layout-shift entry and the first-contentful-paint are Chromium's.
// ---------------------------------------------------------------------------------------------------------

/** Loads the page and returns at once, with the state still on its way (a demo that answers slowly): the loading screen is up. */
export async function openWhileLoading(app: App, view = 'repos'): Promise<void> {
  await app.page.goto(app.url(view));
}

/** Waits until the repos are drawn: the state arrived. */
export const waitForFirstState = (app: App): Promise<void> => expect(app.page.locator('#repo-list > li').first()).toBeVisible({ timeout: 20_000 });

/** The page's files by the time each was asked for, and how often, from the browser's resource timing, with the time of the first paint. */
export async function loadTimings(app: App): Promise<{ paint: number; app: number; counts: Record<string, number> }> {
  return app.page.evaluate(() => {
    const resources = performance.getEntriesByType('resource');
    const counts: Record<string, number> = {};
    for (const r of resources) counts[new URL(r.name).pathname] = (counts[new URL(r.name).pathname] ?? 0) + 1;
    const appJs = resources.find((r) => new URL(r.name).pathname === '/app.js')!;
    return { paint: performance.getEntriesByName('first-contentful-paint')[0]!.startTime, app: appJs.startTime, counts };
  });
}

/** Puts the starting screen up again as status.js does for an update (the screen with its kind; the page's dialogs go on above it), and says what is still visible under it. */
export async function showUpdateScreen(app: App): Promise<string> {
  return app.page.evaluate(() => {
    const screen = document.getElementById('status-screen') as HTMLDialogElement;
    screen.dataset.kind = 'update';
    if (!screen.open) screen.show();
    return `${getComputedStyle(document.getElementById('update-dialog')!).visibility} ${getComputedStyle(document.getElementById('now')!).visibility}`;
  });
}

/** Starts counting layout shifts (the ones no input caused), from the ones the browser buffered already. */
export async function startCountingShifts(app: App): Promise<void> {
  await app.page.evaluate(() => {
    const w = window as unknown as { shifted: number };
    w.shifted = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as Array<PerformanceEntry & { hadRecentInput: boolean; value: number }>) if (!e.hadRecentInput) w.shifted += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
}

/** The layout shift the page has had since it was told to count, once it has settled (the fonts in, two frames drawn). */
export async function layoutShift(app: App): Promise<number> {
  return app.page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    await new Promise((done) => setTimeout(done, 0));
    return (window as unknown as { shifted: number }).shifted;
  });
}

/** The loading screen is up and the page under it is not painted. */
export async function assertLoadingScreen(app: App): Promise<void> {
  await expect(app.page.locator('#status-screen')).toHaveJSProperty('open', true);
  await expect(app.page.locator('#now'), 'nothing under the loading screen paints, so nothing there can shift').toHaveCSS('visibility', 'hidden');
}

/** The state is drawn: the page is there to see. */
export const assertPageShown = (app: App): Promise<void> => expect(app.page.locator('#now')).toHaveCSS('visibility', 'visible');

/** The files of the build are asked for once each, and the script that starts the page only after the loading screen painted. */
export function assertLoadsOnce(timing: { paint: number; app: number; counts: Record<string, number> }, files: string[]): void {
  expect(timing.app, `app.js was asked for at ${timing.app.toFixed(0)} ms, the first paint was at ${timing.paint.toFixed(0)} ms`).toBeGreaterThanOrEqual(timing.paint);
  // A hint the page does not use is fetched twice: once for the hint, once for the real request.
  for (const file of files) expect(timing.counts[file], `${file} asked for once`).toBe(1);
}

// ---------------------------------------------------------------------------------------------------------
// What moves on the page, what it costs, and what the lamps say without moving (docs/lamps.md). The lamps speak as on
// an old telephone exchange: lit and steady is a line at work, pulsing is a call for you, an empty ring is a line that
// is open but quiet, dark is no line. Only the call moves. A lamp that animates box-shadow or filter is repainted on
// every frame (up to 120 a second on a ProMotion display; in the Mac app that work lands in WebKit's "Graphics and
// Media" process), so a lamp pulses with opacity alone and decorations stop while nobody looks. Each state also has a
// shape of its own, so it reads the same still and without colour. Chromium only: the trace is Chromium's (CDP).
// ---------------------------------------------------------------------------------------------------------

/** Paint events allowed in the 2 s trace: the clock text and a poll may repaint a few small boxes. */
export const MAX_PAINTS = 20;
/** CSS properties the compositor animates without painting. */
const COMPOSITED = ['opacity', 'transform', 'translate', 'scale', 'rotate'];

/**
 * The animations running on something a person can see. Full Google Chrome keeps a lamp's CSSAnimation "running" in
 * getAnimations() when the lamp sits in a closed <details> and reduced motion or calm has stopped it: the closed part
 * is skipped, so its style is not looked at again until it is shown or read. Nothing of it is drawn meanwhile.
 */
const RUNNING = `document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.target?.checkVisibility())`;

/** Visible lamps by state: how many of the working ones move (on themselves or their ::before and ::after), how many of the ones waiting for you pulse, and with what timing. */
const LAMP_REPORT = `(() => {
  const lamps = [...document.querySelectorAll('.lamp')].filter((l) => l.checkVisibility());
  const busy = lamps.filter((l) => l.dataset.state === 'busy');
  const waiting = lamps.filter((l) => l.dataset.state === 'waiting');
  const moving = new Set(${RUNNING}.map((a) => a.effect?.target));
  return {
    busy: busy.length,
    busyMoving: busy.filter((l) => moving.has(l)).length,
    waiting: waiting.length,
    pulsing: waiting.filter((l) => moving.has(l)).length,
    waitingTiming: [...new Set(waiting.map((l) => getComputedStyle(l).animationTimingFunction))],
    states: lamps.map((l) => l.dataset.state).join(','),
    running: ${RUNNING}.length,
    calm: 'calm' in document.documentElement.dataset,
  };
})()`;

export interface LampReport {
  busy: number;
  busyMoving: number;
  waiting: number;
  pulsing: number;
  waitingTiming: string[];
  states: string;
  running: number;
  calm: boolean;
}

const visibleLamp = (selector: string) => `[...document.querySelectorAll('${selector}')].find((l) => l.checkVisibility())`;
/** The lamps of one size and state (`small`, `busy`); an empty state is a lamp with none. */
const lampSelector = (size: string, state: string) => `.lamp${size === 'small' ? '.small' : size === 'tiny' ? '.tiny' : ':not(.small):not(.tiny)'}${state ? `[data-state="${state}"]` : ':not([data-state])'}`;

/** The page at rest: its first transitions are over and two frames are drawn, so what follows reads a page that stands still. */
export async function settle(app: App): Promise<void> {
  await expect.poll(() => app.page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === 'running').length), 'the page’s transitions to end').toBe(0);
  await app.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

/** Opens Repos with every repo open, so each working session has its row and lamp on the screen, and waits for the page to be at rest. */
export async function openEveryRepo(app: App): Promise<void> {
  await openPage(app, 'repos');
  await expect(app.page.locator('.lamp[data-state="busy"]').first()).toBeVisible();
  // Each summary is clicked once: with the polls in the test's hands nothing redraws the list under the clicks.
  await app.page.locator('.repo > details:not([open]) > summary').evaluateAll((summaries) => summaries.forEach((s) => (s as HTMLElement).click()));
  await expect.poll(() => app.page.evaluate(() => document.querySelectorAll('.repo > details[open] .repo-body').length === document.querySelectorAll('.repo').length && document.querySelectorAll('.repo').length > 0), 'every repo open').toBe(true);
  await settle(app);
}

/** What the lamps on the screen do now. */
export const lampReport = (app: App): Promise<LampReport> => app.page.evaluate<LampReport>(LAMP_REPORT);

/** Records a performance trace of the page for `ms` and returns the names of its events (Paint, Layout and the rest). The measuring window is the wait: what the page paints in it is the result. */
export async function traceNames(app: App, ms: number): Promise<string[]> {
  const cdp = await app.page.context().newCDPSession(app.page);
  const names: string[] = [];
  cdp.on('Tracing.dataCollected', (params) => {
    for (const e of params.value) names.push(e.name!);
  });
  const complete = new Promise<void>((resolve) => cdp.once('Tracing.tracingComplete', () => resolve()));
  await cdp.send('Tracing.start', { traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] }, transferMode: 'ReportEvents' });
  await app.page.evaluate((window) => new Promise((done) => setTimeout(done, window)), ms);
  await cdp.send('Tracing.end');
  await complete;
  await cdp.detach();
  return names;
}

/** The properties the running animations change, other than the ones the compositor animates without painting. */
export const paintedProperties = (app: App): Promise<string[]> =>
  app.page.evaluate(
    (composited) =>
      [
        ...new Set(
          document
            .getAnimations()
            .filter((a) => a.playState === 'running')
            .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k)))
            .filter((p) => !['offset', 'computedOffset', 'easing', 'composite', ...composited].includes(p)),
        ),
      ],
    COMPOSITED,
  );

/** Pretends the page is hidden (minimized, another Space, ⌘H) or shown again, as WebKit and Chrome tell it. */
export const setHidden = (app: App, hidden: boolean): Promise<void> =>
  app.page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

/** Pretends the window lost or got back the focus: the person works in another app. */
export const setFocused = (app: App, focused: boolean): Promise<void> =>
  app.page.evaluate((f) => {
    document.hasFocus = () => f;
    window.dispatchEvent(new Event(f ? 'focus' : 'blur'));
  }, focused);

/** What calm.js sets once the wait without focus is over (the wait itself is test/calm.test.ts's, on a mock clock). */
export const setCalm = (app: App): Promise<void> => app.page.evaluate(() => void (document.documentElement.dataset.calm = ''));

/** How many times the page asked for the state, of the demo's own count. */
export const pollCount = (app: App): Promise<number> => app.demo.polls();

/** Runs `body` with the page still (reduced motion), in each theme, and puts the page back. */
export async function inEachTheme(app: App, body: (theme: string) => Promise<void>): Promise<void> {
  await app.page.emulateMedia({ reducedMotion: 'reduce' });
  // Nothing moves, so no lamp is read in the dim half of a pulse (a lamp that pulses counts in its full phase).
  await expect.poll(() => app.page.evaluate(`${RUNNING}.length`), 'the animations to stop under reduced motion').toBe(0);
  for (const name of ['dark', 'light']) {
    await app.page.evaluate((n) => void (document.documentElement.dataset.theme = n), name);
    await body(name);
  }
}

/** What the browser computed for the first visible lamp matching `selector`. */
const factsOf = async (app: App, selector: string): Promise<LampFacts> => JSON.parse(await app.page.evaluate<string>(lampFactsScript(visibleLamp(selector)))) as LampFacts;

/** A lamp of `state` drawn for the occasion in a socket on the board, its facts read, and taken away again. */
const factsOfNew = async (app: App, state: string, size: 'large' | 'small'): Promise<LampFacts> =>
  JSON.parse(
    await app.page.evaluate<string>(`(() => {
      const socket = Object.assign(document.createElement('span'), { className: 'jack-socket', id: 'probe' });
      socket.append(Object.assign(document.createElement('span'), { className: '${size === 'small' ? 'lamp small' : 'lamp'}' }));
      socket.firstChild.dataset.state = '${state}';
      document.getElementById('board').append(socket);
      try { return ${lampFactsScript(`document.querySelector('#probe .lamp')`)}; } finally { socket.remove(); }
    })()`),
  ) as LampFacts;

/** The two colours of the unlit socket face, as Chrome computes them: what a quiet lamp is drawn in. */
const unlitFace = async (app: App): Promise<string[]> =>
  (await app.page.evaluate<string[]>(`['--lamp-off-hi', '--lamp-off-lo'].map((v) => { const e = document.createElement('i'); e.style.color = 'var(' + v + ')'; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; })`)).map((c) => parseColor(c).join());

/** A colour token of the page as Chrome computes it, as the `r,g,b,a` of parseColor. */
const token = async (app: App, name: string): Promise<Rgba> =>
  parseColor(await app.page.evaluate<string>(`(() => { const e = document.createElement('i'); e.style.color = 'var(${name})'; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; })()`));

/** The hue of a colour, in degrees. */
function hue([r, g, b]: Rgba): number {
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  if (max === min) return 0;
  const h = max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min);
  return (h * 60 + 360) % 360;
}

/** The colours of a lamp's face that show, as rgb strings. */
const faceColours = (facts: LampFacts) => parseLayers(facts.backgroundImage).flatMap((l) => l.stops.map((s) => s.color)).filter((c) => c[3] > 0).map((c) => c.join());

/** The first stop of the lit face of a lamp: its colour. */
const litColour = (facts: LampFacts): Rgba => parseLayers(facts.backgroundImage)[0]!.stops[1]!.color;

/** Whether a lamp matching `selector` is on the screen. */
const shown = (app: App, selector: string): Promise<boolean> => app.page.evaluate<boolean>(`Boolean(${visibleLamp(selector)})`);

/**
 * Each look a session lamp has, and its shape: what tells it without colour and without motion (reduced motion, calm).
 * Three looks and no more: working is lit all over, steady; calling is lit with a ring apart from it; quiet is an unlit
 * face in a ring that stands 3:1 from what is behind it, and the word beside the lamp says why.
 */
const SHAPES: Array<[state: string, what: string, face: Face, ring: boolean | null, halo: boolean]> = [
  ['busy', 'working: lit all over, steady', 'full', null, false],
  ['waiting', 'calling: lit, with a ring apart from it', 'full', null, true],
  ['quiet', 'quiet: an unlit face in a ring', 'full', true, false],
];

/** The lamps on the screen by size and state, as `size:state`. */
const lampKinds = (app: App): Promise<string[]> =>
  app.page.evaluate<string[]>(`[...new Set([...document.querySelectorAll('.lamp')]
    .filter((l) => l.checkVisibility())
    .map((l) => (l.classList.contains('small') ? 'small' : l.classList.contains('tiny') ? 'tiny' : 'large') + ':' + (l.dataset.state ?? '')))]`);

/** Working lamps are lit and steady, a lamp waiting for you pulses (it does not blink), and a terminal is open beside them. */
export async function assertSteadyAndPulsing(app: App, lamps: LampReport): Promise<void> {
  expect(lamps.busy, `twenty or more working lamps on the screen, saw ${lamps.busy}`).toBeGreaterThanOrEqual(20);
  expect(lamps.busyMoving, 'a working lamp is lit and steady: it does not breathe').toBe(0);
  expect(lamps.waiting, `a lamp waiting for you on the screen, saw ${lamps.waiting}`).toBeGreaterThanOrEqual(1);
  expect(lamps.pulsing, 'every lamp waiting for you pulses').toBe(lamps.waiting);
  expect(lamps.waitingTiming.some((f) => f.startsWith('steps')), `it pulses, it does not blink: ${lamps.waitingTiming.join(', ')}`).toBe(false);
  expect(await app.page.evaluate(() => [...document.querySelectorAll('.term')].some((t) => t.checkVisibility())), 'a terminal is open').toBe(true);
}

/** The page repaints little with lamps pulsing, and what runs changes only what the compositor animates without painting. */
export function assertPaintBudget(names: string[], lamps: LampReport): void {
  const paints = names.filter((n) => n === 'Paint').length;
  expect(paints, `at most ${MAX_PAINTS} paints in 2 s with ${lamps.busy} working lamps and ${lamps.waiting} pulsing, saw ${paints}`).toBeLessThanOrEqual(MAX_PAINTS);
}

export async function assertAnimatesOnlyComposited(app: App): Promise<void> {
  expect(await paintedProperties(app), 'animations change only what the compositor animates without painting').toEqual([]);
}

/** Each state of a session lamp by its shape alone: no motion, no colour, both themes; a quiet lamp has only the unlit face's colours and its ring stands 3:1 from what is behind it. */
export async function assertShapes(app: App, theme: string): Promise<void> {
  for (const [state, what, face, ring, halo] of SHAPES) {
    const sizes: string[] = [];
    for (const size of ['large', 'small']) if (await shown(app, lampSelector(size, state))) sizes.push(size);
    expect(sizes.length, `${theme}: a ${state} lamp on the screen`).toBeGreaterThan(0);
    for (const size of sizes) {
      const facts = await factsOf(app, lampSelector(size, state));
      const shape = shapeOf(facts);
      expect(shape.problem, `${theme}: ${size} ${state}`).toBeNull();
      expect(shape.face, `${theme}: ${size}, ${what}`).toBe(face);
      if (ring !== null) expect(shape.ring, `${theme}: ${size}, ${what}`).toBe(ring);
      expect(shape.halo, `${theme}: ${size}, ${what}`).toBe(halo);
      if (state === 'quiet') {
        // Clearly unlit: its face is the socket's own, no lit colour in it, and its ring stands out 3:1 (WCAG 1.4.11).
        const unlit = await unlitFace(app);
        expect(faceColours(facts).filter((c) => !unlit.includes(c)), `${theme}: ${size} a quiet lamp has only the unlit face colours`).toEqual([]);
        const ringRatio = outlineOf(facts);
        expect(ringRatio, `${theme}: ${size} a quiet lamp’s ring stands 3:1 from what is behind it, saw ${ringRatio.toFixed(2)}:1`).toBeGreaterThanOrEqual(3);
      }
    }
  }
}

/** The ring apart from the face is the call's alone: every lamp waiting for you has it and no other lamp. */
export async function assertHaloIsTheCalls(app: App, theme: string): Promise<void> {
  const kinds = await lampKinds(app);
  const halos: string[] = [];
  for (const kind of kinds) {
    const [size, state] = kind.split(':');
    if (shapeOf(await factsOf(app, lampSelector(size!, state!))).halo) halos.push(kind);
  }
  expect(kinds.some((k) => k.endsWith(':waiting')), `${theme}: a lamp waiting for you to look at, of ${kinds.join(', ')}`).toBe(true);
  expect(halos.sort(), `${theme}: of ${kinds.join(', ')}`).toEqual(kinds.filter((k) => k.endsWith(':waiting')).sort());
}

/** The three looks in the board's own colours: working gold, a call rose, quiet an unlit face in a ring. */
export async function assertLookColours(app: App, theme: string): Promise<void> {
  for (const size of ['large', 'small'] as const) {
    const [busy, waiting, quiet] = [await factsOfNew(app, 'busy', size), await factsOfNew(app, 'waiting', size), await factsOfNew(app, 'quiet', size)];
    expect(Math.abs(hue(litColour(busy)) - hue(await token(app, '--gold'))), `${theme}: ${size}: working is lit as the board’s gold`).toBeLessThanOrEqual(4);
    expect(Math.abs(hue(litColour(waiting)) - hue(await token(app, '--rose'))), `${theme}: ${size}: a call is lit as the board’s rose`).toBeLessThanOrEqual(4);
    const unlit = await unlitFace(app);
    expect(faceColours(quiet).filter((c) => !unlit.includes(c)), `${theme}: ${size}: quiet is the unlit socket face, no lit colour in it`).toEqual([]);
    expect(parseShadows(quiet.boxShadow).some((r) => r.blur === 0 && r.spread > 0), `${theme}: ${size}: quiet has its ring`).toBe(true);
  }
}

/** The words that say "working" are in the colour of the working lamp, and the dot of Activity is the working lamp at its smallest; "waiting on others" reads 4.5:1 against its row. */
export async function assertWorkingColours(app: App, theme: string): Promise<void> {
  const text = parseColor(await app.page.evaluate<string>(`getComputedStyle(document.querySelector('#now-lamps [data-tone="busy"]')).color`));
  const gold = litColour(await factsOf(app, lampSelector('large', 'busy')));
  expect(Math.abs(hue(text) - hue(gold)), `${theme}: "N working" at hue ${hue(text).toFixed(0)}°, the lamp at ${hue(gold).toFixed(0)}°`).toBeLessThanOrEqual(8);
  const seen = await app.page.evaluate<{ text: string; behind: string; backgroundImage: string }>(`(() => {
    const text = document.querySelector('.chip[data-tone="others"] em');
    let behind = 'rgb(255, 255, 255)';
    for (let e = text; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (!/, 0\\)$/.test(c)) { behind = c; break; } }
    return { text: getComputedStyle(text).color, behind, backgroundImage: getComputedStyle(document.querySelector('#views [data-dot="activity"]')).backgroundImage };
  })()`);
  const readable = ratio(parseColor(seen.text), parseColor(seen.behind));
  expect(readable, `${theme}: "waiting on others" 4.5:1 or more against ${seen.behind}, saw ${readable.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
  const dot = parseLayers(seen.backgroundImage)[0]!.stops[1]!.color;
  expect(Math.abs(hue(dot) - hue(gold)), `${theme}: the Activity dot at hue ${hue(dot).toFixed(0)}°, the working lamp at ${hue(gold).toFixed(0)}°`).toBeLessThanOrEqual(8);
}

/** Every lamp, of each size and state the page shows, is set off from what is behind it 3:1 or more (WCAG 1.4.11). */
export async function assertLampsStandOff(app: App, theme: string): Promise<void> {
  const kinds = await lampKinds(app);
  expect(kinds.length, `${theme}: the demo shows lamps in several states, saw ${kinds.join(', ')}`).toBeGreaterThanOrEqual(6);
  for (const [state] of SHAPES) expect(kinds.some((k) => k.endsWith(`:${state}`)), `${theme}: a ${state} lamp among ${kinds.join(', ')}`).toBe(true);
  const weak: string[] = [];
  for (const kind of kinds) {
    const [size, state] = kind.split(':');
    const r = outlineOf(await factsOf(app, lampSelector(size!, state!)));
    if (r < 3) weak.push(`${theme} ${kind} ${r.toFixed(2)}:1`);
  }
  expect(weak, 'each lamp, a quiet one by its ring, 3:1 or more against what is behind it (WCAG 1.4.11)').toEqual([]);
}

/** What the words beside a session lamp say of each state it can show (the words are the page's, in app.js and dom.js). */
const WORDS: Record<string, RegExp> = {
  busy: /\bworking\b|\bawake\b|reconnecting|updating/i,
  waiting: /\bcalling\b|calls for you/i,
  quiet: /\bquiet\b/i,
  warn: /needs you|update|to do|set up|\bnew\b|\bcalls?\b/i,
  bad: /failed|error|needs you|security/i,
  ok: /\bok\b|up to date|connected|trusted|done/i,
  idle: /\bidle\b|ready for a task|up to date/i,
  others: /\bon hold\b|waiting on others/i,
  limited: /plan limit/i,
  stopped: /\bstopped\b/i,
  off: /no session|not started|not read|\boff\b/i,
};

/** Every session lamp on the page is in one of three looks, with the word for its state beside it, and no fourth look. */
export async function assertThreeLooksWithWords(app: App): Promise<void> {
  const seen = await app.page.evaluate<Array<{ state: string; activity: string; text: string; html: string }>>(`[...document.querySelectorAll('.lamp[data-activity]:not(.view-dot)')]
    .filter((l) => l.checkVisibility())
    .map((l) => ({ state: l.dataset.state, activity: l.dataset.activity, text: (l.closest('.chip, .jack, .session-row, summary, tr, .orch-state, .now-orch-line, .rail-orch-button, #now-call, li') ?? l.parentElement).innerText, html: l.parentElement.outerHTML.slice(0, 200) }))`);
  // A view's dot in the rail is the one lamp with no word beside it of its own: its view's name stands there, and the link says how many.
  expect(seen.length, `the page draws session lamps: ${seen.length}`).toBeGreaterThan(10);
  const activities = new Set(seen.map((l) => l.activity));
  for (const activity of ['busy', 'waiting', 'idle', 'limited', 'stopped', 'off']) expect(activities.has(activity), `a ${activity} lamp is on the page, saw ${[...activities].join(', ')}`).toBe(true);
  const look = (activity: string) => (activity === 'busy' ? 'busy' : ['waiting', 'warn'].includes(activity) ? 'waiting' : activity === 'bad' ? 'failed' : 'quiet');
  for (const l of seen) {
    expect(l.state, `${l.activity} is drawn in the look ${look(l.activity)}, not ${l.state}`).toBe(look(l.activity));
    expect(WORDS[l.activity], `a word is known for ${l.activity}: ${l.html}`).toBeDefined();
    expect(l.text, `the word for ${l.activity} beside its lamp, in: ${l.text.replace(/\s+/g, ' ')} (${l.html})`).toMatch(WORDS[l.activity]!);
  }
  // A session is never failed, so its board shows three of the four; Fails is Health's (assertFailsLook).
  expect([...new Set(seen.map((l) => l.state))].sort(), 'the session looks, never Fails or a fifth').toEqual(['busy', 'quiet', 'waiting']);
}

/** A Fails lamp of `size` drawn for the occasion on `surface` (a colour token of the page), its facts read, and taken away again. */
const factsOfFailed = async (app: App, size: string, surface: string): Promise<LampFacts> =>
  JSON.parse(
    await app.page.evaluate<string>(`(() => {
      const ground = Object.assign(document.createElement('div'), { id: 'probe' });
      ground.style.cssText = 'position: fixed; left: 0; top: 0; padding: 8px; z-index: 99; background: var(${surface})';
      const lamp = Object.assign(document.createElement('span'), { className: '${size === 'normal' ? 'lamp' : `lamp ${size}`}' });
      lamp.dataset.state = 'failed';
      ground.append(lamp);
      document.body.append(ground);
      try { return ${lampFactsScript(`document.querySelector('#probe .lamp')`)}; } finally { ground.remove(); }
    })()`),
  ) as LampFacts;

/**
 * Fails (docs/design-system.md, Lamps) as the page draws it, at every size, on the page and on a panel: a full rose
 * disc cut by a bar through its middle and no ring apart from it, so it reads apart from the other three without
 * colour and without motion; the disc 3:1 or more against what is behind it and the bar 3:1 against the disc; rose,
 * as a call is; and still.
 */
export async function assertFailsLook(app: App, theme: string): Promise<void> {
  const rose = hue(await token(app, '--rose'));
  for (const size of ['normal', 'medium', 'small', 'tiny']) {
    for (const surface of ['--night', '--panel']) {
      const facts = await factsOfFailed(app, size, surface);
      const where = `${theme}: a ${size} Fails lamp on ${surface}`;
      expect(shapeOf(facts), `${where}: a disc cut by a bar, no ring apart from it`).toEqual({ problem: null, face: 'barred', ring: true, halo: false });
      expect(outlineOf(facts), `${where} stands 3:1 or more from what is behind it, saw ${outlineOf(facts).toFixed(2)}:1`).toBeGreaterThanOrEqual(3);
      expect(barContrast(facts), `${where}: its bar 3:1 or more against its face, saw ${barContrast(facts).toFixed(2)}:1`).toBeGreaterThanOrEqual(3);
      const disc = parseLayers(facts.backgroundImage)[1]!.stops[0]!.color;
      expect(Math.abs(hue(disc) - rose), `${where}: rose, at hue ${hue(disc).toFixed(0)}°`).toBeLessThanOrEqual(8);
    }
  }
  // Still where a call moves: read with motion allowed, then back to the still page the other checks read.
  await app.page.emulateMedia({ reducedMotion: 'no-preference' });
  const moving = await app.page.evaluate(() =>
    (['failed', 'waiting'] as const).map((state) => {
      const lamp = Object.assign(document.createElement('span'), { className: 'lamp' });
      lamp.dataset.state = state;
      document.body.append(lamp);
      const name = getComputedStyle(lamp).animationName;
      lamp.remove();
      return name;
    }),
  );
  await app.page.emulateMedia({ reducedMotion: 'reduce' });
  expect(moving[1], `${theme}: a call moves, so the reading can see motion`).not.toBe('none');
  expect(moving[0], `${theme}: Fails is still`).toBe('none');
}

/** Marks the lamps the page drew, so a later check can tell whether one of them was drawn again. */
export const markDrawnLamps = (app: App): Promise<number> =>
  app.page.evaluate(() => {
    (window as unknown as { drawn: Element[] }).drawn = [...document.querySelectorAll('.lamp')].filter((l) => !l.closest('#needs, #notices'));
    return (window as unknown as { drawn: Element[] }).drawn.length;
  });

/** How many of the marked lamps are no longer on the page. */
export const lampsDrawnAgain = (app: App): Promise<number> => app.page.evaluate(() => (window as unknown as { drawn: Element[] }).drawn.filter((l) => !l.isConnected).length);

/** The terminal tabs are drawn, each with its lamp: the page has settled what it draws on a poll. */
export const waitForTerminalTabs = (app: App): Promise<void> => expect(app.page.locator('#console-tabs .lamp').first()).toBeVisible();

// ---------------------------------------------------------------------------------------------------------
// The navigation by width: the rail from 1200 px (the brand, the Jump field that opens the palette, the orchestrator,
// the sections as links, the plan, the workers, Keep awake and Settings), the toolbar's tabs from 760 to 1199 px, the
// phone's bottom bar (Now, Tasks, Inbox, Terminal, More); the keys in the rail's order; the terminal dock folded to a
// strip of its tabs' lamps (⌘J) and widened until the middle panel gives way.
// ---------------------------------------------------------------------------------------------------------

/** The sections in the order the rail lists them, and the key each opens with (1 to 6 as they were before Decisions took 7 and Roadmap 8, so no key moves). */
export const SECTION_KEYS: Array<{ view: string; key: string | null; title: string }> = [
  { view: 'repos', key: '1', title: 'Repos (1)' },
  { view: 'tasks', key: '2', title: 'Tasks (2)' },
  { view: 'roadmap', key: '8', title: 'Roadmap (8)' },
  { view: 'decisions', key: '7', title: 'Decisions (7)' },
  { view: 'inbox', key: '3', title: 'Inbox (3)' },
  { view: 'notes', key: '9', title: 'Agent notes (9)' },
  { view: 'activity', key: '4', title: 'Activity (4)' },
  { view: 'health', key: '5', title: 'Health (5)' },
  { view: 'team', key: null, title: '' },
  { view: 'agents', key: '6', title: 'Agents (6)' },
];

/** The rail's width on a desktop, and the room the dock and the middle panel share at 1440 px (the window less the rail, the page's scrollbar included). */
export const RAIL = 216;
export const SHELL = 1224;

const toolbar = (app: App) => app.page.locator('#toolbar');
const jumpButton = (app: App) => app.page.getByRole('button', { name: /^Jump, ask or run… ⌘K$/ });
const palette = (app: App) => app.page.getByRole('dialog', { name: 'Jump, ask or run' });
const railLink = (app: App, view: string) => app.page.locator(`#views a[data-view="${view}"]`);
const boxOf = async (app: App, selector: string) => (await app.page.locator(selector).boundingBox())!;
const shell = (app: App) => app.page.locator('#shell');
const dockHandle = (app: App) => app.page.getByRole('separator', { name: 'Terminal width' });

/** Opens the page at `view` with this in the browser's storage first (the dock remembers itself there), then loads it again to read it. */
export async function openWithStorage(app: App, view: string, storage: Record<string, string>): Promise<void> {
  await openPage(app, view);
  await app.page.evaluate((items) => {
    localStorage.clear();
    for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v);
  }, storage);
  await reloadPage(app);
}

/** What the browser keeps of the dock: its width, whether it is folded, whether the middle panel is hidden. */
export const savedDock = (app: App): Promise<{ width: number; folded: boolean; full: boolean }> => app.page.evaluate(() => JSON.parse(localStorage.getItem('bulbboard-dock')!));

/** The dock as the browser remembers it, as storage: `full` hides the middle panel. */
export const dockStored = (full: boolean, width = 800): Record<string, string> => ({ 'bulbboard-dock': JSON.stringify({ width, folded: false, full }) });

/** Presses the Jump field in the rail (a button with ⌘K beside it) and waits for the palette. */
export async function pressJump(app: App): Promise<void> {
  await jumpButton(app).click();
  await expect(palette(app)).toBeVisible();
}

/** Escape in the open palette: its own cancel. */
export async function closePalette(app: App): Promise<void> {
  await app.page.keyboard.press('Escape');
  await expect(palette(app)).toBeHidden();
}

/** Presses the orchestrator's button in the rail. */
export const pressRailOrchestrator = (app: App): Promise<void> => app.page.locator('#rail-orch').getByRole('button').click();

/** Clicks the rail's link to `view`, and waits for the page to show it. */
export async function clickRailView(app: App, view: string): Promise<void> {
  await railLink(app, view).click();
  await expect(app.page.locator('body')).toHaveAttribute('data-view', view);
}

/** Presses ⌘J: the dock folds to its strip, or opens again. */
export const pressFoldKey = (app: App): Promise<void> => app.page.keyboard.press('Meta+j');

/** Presses a lamp of the folded dock's strip: its tab opens. */
export const pressDockLamp = (app: App, tab: string): Promise<void> => app.page.locator(`#dock-rail [data-tab="${tab}"]`).click();

/** Drags the dock's handle from its place, holding the button down, to each of the window's x positions in turn, and does not let go. */
export async function dragDock(app: App, ...to: number[]): Promise<void> {
  const handle = await dockHandle(app).boundingBox();
  await app.page.mouse.move(handle!.x + handle!.width / 2, 450);
  await app.page.mouse.down();
  for (const x of to) await app.page.mouse.move(x, 450);
}

/** Moves the held button to window x and lets go. */
export async function releaseDock(app: App, x: number): Promise<void> {
  await app.page.mouse.move(x, 450);
  await app.page.mouse.up();
}

/** The x the pointer is at when it wishes the dock `width` wide (the dock's width is the window's right edge minus it), at 1440 px. */
export const edge = (width: number): number => 1440 - width;

/** A click on the handle itself, no drag. */
export async function clickDockHandle(app: App): Promise<void> {
  const handle = await dockHandle(app).boundingBox();
  await app.page.mouse.click(handle!.x + handle!.width / 2, 450);
}

/** Focuses the handle and presses `key` `times` times. */
export async function pressOnDockHandle(app: App, key: string, times = 1): Promise<void> {
  await dockHandle(app).focus();
  for (let i = 0; i < times; i++) await app.page.keyboard.press(key);
}

/** Presses the keys of the handle without moving focus again. */
export const pressMore = (app: App, key: string): Promise<void> => app.page.keyboard.press(key);

/** Opens the Keep awake dialog from the rail, and follows its link to Health. */
export async function openAwakeThenHealth(app: App): Promise<void> {
  await app.page.locator('#awake .awake-button').click();
  await expect(app.page.locator('#awake-dialog')).toBeVisible();
}
export const followAwakeToHealth = (app: App): Promise<void> => app.page.locator('#awake-dialog .awake-more').click();

/** Asks the page for the state once the demo has been told what the next one says: the calls are gone. */
export async function takeCallsAway(app: App): Promise<void> {
  await app.demo.tweakState((state) => {
    for (const s of [...state.repos.flatMap((r: any) => r.sessions), ...state.outsideSessions]) if (s.activity === 'waiting') Object.assign(s, { status: 'idle', state: 'done', activity: 'idle', waitingFor: null });
    state.needsYou = state.needsYou.filter((n: any) => n.kind !== 'waiting');
  });
  await app.demo.pollNow();
}

/** The rail stands down the left: fixed, 216 px wide and the window's height, with the brand on top, the Now strip and the sections right of it and no bottom bar. */
export async function assertRailStandsDownTheLeft(app: App, height: number): Promise<void> {
  await expect(toolbar(app)).toHaveCSS('position', 'fixed');
  const { x, y, width, height: h } = await boxOf(app, '#toolbar');
  expect({ x, y, width, height: h }).toEqual({ x: 0, y: 0, width: RAIL, height });
  await expect(app.page.getByRole('heading', { level: 1, name: 'Bulbboard' })).toBeVisible();
  expect((await boxOf(app, '#now')).x, 'Now and the section stand right of the rail').toBeGreaterThanOrEqual(RAIL);
  await expect(app.page.locator('#tabbar'), 'no bottom bar').toBeHidden();
}

/** The Jump field is a real button with ⌘K beside it, that tells a screen reader it opens a dialog. */
export async function assertJumpIsAButton(app: App): Promise<void> {
  await expect(jumpButton(app)).toBeVisible();
  await expect(jumpButton(app)).toHaveJSProperty('tagName', 'BUTTON');
  await expect(jumpButton(app)).toHaveAttribute('aria-keyshortcuts', 'Meta+K');
  await expect(jumpButton(app)).toHaveAttribute('aria-haspopup', 'dialog');
}

/** The orchestrator in the rail: its lamp's look, its state in words (whole, on a line of its own, never cut) and its model and effort below. */
export async function assertRailOrchestrator(app: App, expected: { lamp: string; state: string | RegExp; facts: string }): Promise<void> {
  const orch = app.page.locator('#rail-orch');
  await expect(orch.locator('button .lamp')).toHaveAttribute('data-state', expected.lamp);
  await expect(orch.locator('.rail-orch-state')).toHaveText(expected.state);
  await expect(orch.locator('.rail-orch-facts'), 'model and effort on a line of their own').toHaveText(expected.facts);
  await expect(orch.getByRole('button')).toContainText(/Orchestrator/);
}

/** The state of the orchestrator in the rail is not cut, and its title says it whole. */
export async function assertRailStateWhole(app: App): Promise<void> {
  const state = app.page.locator('#rail-orch .rail-orch-state');
  const cut = await state.evaluate((e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight + 1);
  expect(cut, 'the state is not cut').toBe(false);
  await expect(state).toHaveAttribute('title', (await state.textContent())!);
}

/** The rail lists the sections in the registry's order as links, one under the other, the Inbox with its count, and marks the page you are on. */
export async function assertRailLinks(app: App, current: string): Promise<void> {
  const links = await app.page.locator('#views [data-view]').evaluateAll((as) =>
    as.map((a) => ({ tag: a.tagName, href: a.getAttribute('href'), current: a.getAttribute('aria-current'), shown: a.checkVisibility(), top: a.getBoundingClientRect().top })),
  );
  expect(links.map(({ top: _top, ...rest }) => rest)).toEqual(SECTION_KEYS.map(({ view }) => ({ tag: 'A', href: `#/${view}`, current: view === current ? 'page' : null, shown: true })));
  const tops = links.map((l) => l.top);
  expect([...tops].sort((a, b) => a - b), 'one under the other').toEqual(tops);
  expect(new Set(tops).size).toBe(SECTION_KEYS.length);
  await expect(app.page.locator('#views [data-view="inbox"] [data-count="inbox"]'), 'the Inbox with its count').toHaveCount(1);
}

/** Only `view` is marked as the page you are on in the rail. */
export async function assertRailCurrent(app: App, view: string): Promise<void> {
  await expect.poll(() => app.page.locator('#views [aria-current="page"]').evaluateAll((as) => as.map((a) => (a as HTMLElement).dataset.view))).toEqual([view]);
}

/** The foot of the rail, below the last section and inside the rail: the plan meters (the five-hour and the weekly one), Workers "N of 6" as a link to Activity, Keep awake and Settings. */
export async function assertRailFoot(app: App): Promise<void> {
  const last = await boxOf(app, '#views [data-view="agents"]');
  const parts = [app.page.locator('#usage .meter').first(), app.page.locator('#rail-workers'), app.page.locator('#awake'), app.page.locator('#open-settings')];
  for (const part of parts) {
    await expect(part).toBeVisible();
    const r = (await part.boundingBox())!;
    expect(r.y, 'in the rail’s foot').toBeGreaterThan(last.y + last.height);
    expect(r.x + r.width).toBeLessThanOrEqual(RAIL);
  }
  await expect(app.page.locator('#usage .meter'), 'the five-hour and the weekly meter').toHaveCount(2);
  await expect(app.page.getByRole('link', { name: /^Workers \d+ of 6$/ })).toHaveAttribute('href', '#/activity');
  await expect(app.page.locator('#awake')).toContainText(/Awake/);
  await expect(app.page.getByRole('button', { name: 'Settings', exact: true })).toContainText(/Settings/);
}

/** Each link says its key, and the keys 1 to 9 open their sections (Team has none). A title is compared by its first part ("Tasks (2)"): a lit dot adds what it means after " · " (assertDotsSayWhatTheyMean). */
export async function assertSectionKeys(app: App): Promise<void> {
  const keys = await app.page.locator('#views [data-view]').evaluateAll((as) => as.map((a) => [a.getAttribute('data-view'), a.getAttribute('aria-keyshortcuts'), (a as HTMLElement).title.split(' · ')[0]]));
  expect(keys).toEqual(SECTION_KEYS.map(({ view, key, title }) => [view, key, title]));
  for (const { view, key } of [...SECTION_KEYS].filter((s) => s.key).reverse()) {
    await pressSectionKey(app, key!);
    await expect(app.page.locator('body'), `key ${key} opens ${view}`).toHaveAttribute('data-view', view);
  }
}

/** At 1000 px: today's tabs from the same registry side by side in one row, without what only the rail has, and no bottom bar. */
export async function assertToolbarTabs(app: App): Promise<void> {
  expect(await toolbar(app).evaluate((e) => getComputedStyle(e).position), 'not the rail').not.toBe('fixed');
  expect(await app.page.locator('.rail-only').evaluateAll((es) => es.map((e) => e.checkVisibility()))).toEqual([false, false, false]);
  expect(await app.page.locator('#views [data-view]').evaluateAll((as) => as.filter((a) => a.checkVisibility()).map((a) => (a as HTMLElement).dataset.view))).toEqual(SECTION_KEYS.map((s) => s.view));
  const tops = await app.page.locator('#views [data-view]').evaluateAll((as) => as.map((a) => Math.round(a.getBoundingClientRect().top)));
  expect(new Set(tops).size, 'side by side, in one row').toBe(1);
  await expect(app.page.locator('#tabbar')).toBeHidden();
}

/** At 390 px: no tabs on top, the bottom bar is Now, Tasks, Inbox, Terminal and More, each at least 44 px, Now is the home, and the bar is at the bottom of the screen. */
export async function assertBottomBar(app: App, height: number): Promise<void> {
  await expect(app.page.locator('#views'), 'no tabs on top').toBeHidden();
  const items = await app.page.locator('#tabbar > a, #tabbar > .more > button').evaluateAll((es) =>
    es.map((e) => ({ name: e.querySelector('.view-name')!.textContent!.trim(), width: e.getBoundingClientRect().width, height: e.getBoundingClientRect().height })),
  );
  expect(items.map((i) => i.name)).toEqual(['Now', 'Tasks', 'Inbox', 'Terminal', 'More']);
  for (const i of items) expect(i.width >= 44 && i.height >= 44, `${i.name} is ${i.width}×${i.height}`).toBe(true);
  await expect(app.page.locator('#tabbar [data-view="repos"]'), 'Now is the home: Repos under the Now card').toHaveAttribute('aria-current', 'page');
  const bar = await boxOf(app, '#tabbar');
  expect(Math.abs(bar.y + bar.height - height), 'at the bottom of the screen').toBeLessThanOrEqual(1);
}

/** More opens the other sections, each at least 44 px high, with focus on the first; Escape closes it back on More; a choice closes it too. */
export async function assertMoreMenu(app: App): Promise<void> {
  const more = app.page.getByRole('button', { name: 'More', exact: true });
  const menu = app.page.locator('#more-menu');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  await expect(menu).toBeVisible();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  expect(await menu.getByRole('link').evaluateAll((as) => as.map((a) => (a as HTMLElement).dataset.view))).toEqual(['roadmap', 'decisions', 'notes', 'activity', 'health', 'team', 'agents']);
  for (const h of await menu.getByRole('link').evaluateAll((as) => as.map((a) => a.getBoundingClientRect().height))) expect(h, `a menu item is ${h} px high`).toBeGreaterThanOrEqual(44);
  await expect(menu.getByRole('link').first(), 'focus on its first item').toBeFocused();
  await app.page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(more, 'focus back on More').toBeFocused();
  await more.click();
  await menu.locator('[data-view="health"]').click();
  await expect(app.page.locator('body')).toHaveAttribute('data-view', 'health');
  await expect(menu).toBeHidden();
}

/** #/board still opens Repos, with #/repos in the address, in the rail and the bar only as the page you are on, and nothing in the navigation is called Board. */
export async function assertRepos(app: App): Promise<void> {
  await expect(app.page).toHaveURL(/#\/repos$/);
  await expect(app.page.locator('body')).toHaveAttribute('data-view', 'repos');
  await expect(app.page.locator('#view-repos')).toBeVisible();
  await expect(app.page.locator('#repos-title')).toHaveText('Repos');
  await assertRailCurrent(app, 'repos');
  expect(await app.page.locator('[aria-current="page"]').evaluateAll((es) => es.map((e) => e.tagName)), 'the Repos links only (rail and bottom bar), never the page itself').toEqual(['A', 'A']);
  await expect(app.page.locator('body')).not.toHaveAttribute('aria-label', /./);
  expect(await app.page.locator('#views a, #tabbar a').evaluateAll((as) => as.some((a) => /Board/.test(a.textContent ?? ''))), 'no Board left in the navigation').toBe(false);
}

/** The note that came with 0.18 is gone, and nothing is stored for it. */
export async function assertNoRenameNote(app: App): Promise<void> {
  await expect(app.page.locator('#rename-note')).toHaveCount(0);
  expect(await app.page.evaluate(() => document.body.textContent!.includes('Board is now Repos'))).toBe(false);
  expect(await app.page.evaluate(() => localStorage.getItem('bulbboard-board-renamed')), 'nothing is remembered for it').toBeNull();
}

/** Calls for you shows on the Inbox only: Now shows the call, the toolbar has no waiting pill, and Repos has no list of calls. */
export async function assertCallsOnlyInInbox(app: App): Promise<void> {
  await expect(app.page.locator('#now-call')).toHaveAttribute('data-state', 'call');
  await expect(app.page.locator('.waiting-pill, #waiting-pill')).toHaveCount(0);
  await expect(app.page.locator('#view-repos #needs, #view-repos .needs')).toHaveCount(0);
  await expect(app.page.locator('#view-inbox #needs')).toHaveCount(1);
}

/** The dock is open or folded, as the shell says. */
export const assertDock = (app: App, state: 'open' | 'folded'): Promise<void> => expect(shell(app)).toHaveAttribute('data-dock', state);

/** The middle panel is shown or hidden by the dock, as the shell says. */
export const assertMiddle = (app: App, state: 'shown' | 'hidden'): Promise<void> => expect(shell(app)).toHaveAttribute('data-middle', state);

/** The dock folded to a strip 56 px wide with no terminal drawn, named so, its strip a lamp per tab (Show terminals, the orchestrator's, the working session's) with the tab's name and what its session does. */
export async function assertFoldedStrip(app: App): Promise<void> {
  expect(Math.abs((await boxOf(app, '#dock')).width - 56), 'a strip 56 px wide').toBeLessThanOrEqual(1);
  expect(await app.page.locator('#dock .xterm, #dock .console').evaluateAll((es) => es.some((e) => e.checkVisibility())), 'no terminal drawn').toBe(false);
  await expect(app.page.locator('#dock')).toHaveAttribute('aria-label', 'Terminals, folded');
  const strip = app.page.locator('#dock-rail button');
  await expect(strip).toHaveCount(3);
  for (const b of await strip.all()) await expect(b).toBeVisible();
  await expect(strip.nth(0)).toHaveAttribute('aria-label', 'Show terminals');
  await expect(strip.nth(1)).toHaveAttribute('aria-label', /^Orchestrator, /);
  await expect(strip.nth(2), 'the tab’s name and what its session does').toHaveAttribute('aria-label', 'storefront-checkout, working');
  await expect(strip.nth(2).locator('.lamp')).toHaveAttribute('data-state', 'busy');
}

/** The lamp pressed in the strip opened the dock on that tab. */
export const assertTabSelected = (app: App, tab: string): Promise<void> => expect(app.page.locator(`[data-key="tab:${tab}"]`)).toHaveAttribute('aria-selected', 'true');

/** A terminal is on screen in the dock. */
export const assertTerminalShown = (app: App): Promise<void> => expect(app.page.locator('.term:not([hidden]) .xterm').first()).toBeVisible();

/** The dock is `width` px wide, give or take `by`. */
export async function assertDockWidth(app: App, width: number, by = 1): Promise<void> {
  expect(Math.abs((await boxOf(app, '#dock')).width - width), `the dock is ${width} px wide`).toBeLessThanOrEqual(by);
}

/** The middle panel is `width` px wide, give or take 16. */
export async function assertMiddleWidth(app: App, width: number): Promise<void> {
  expect(Math.abs((await boxOf(app, '.views-area')).width - width), `the middle panel is about ${width} px`).toBeLessThanOrEqual(16);
}

/** The Tasks board has its phone layout (one list at a time, the Now strip a compact card) when the dock leaves the middle panel narrow, whatever the window; no word is cut in two to fit and the page does not scroll sideways. */
export async function assertTasksLayout(app: App, columns: number, sticky: boolean): Promise<void> {
  await expect.poll(() => app.page.locator('#task-board .task-columns').evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length), `${columns} lists`).toBe(columns);
  if (sticky) await expect(app.page.locator('#now'), 'the Now strip as a compact card').toHaveCSS('position', 'sticky');
  else await expect(app.page.locator('#now'), 'the Now strip as on a desktop').not.toHaveCSS('position', 'sticky');
}

/** No word of the task board is cut across two lines, and the page does not scroll sideways. */
export async function assertTasksNothingCut(app: App): Promise<void> {
  const cut = await app.page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(document.getElementById('task-board')!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const word of node.textContent!.matchAll(/\S{4,}/g)) {
        const range = document.createRange();
        range.setStart(node, word.index!);
        range.setEnd(node, word.index! + word[0].length);
        if (range.getClientRects().length > 1) out.push(word[0]);
      }
    }
    return out;
  });
  expect(cut, 'words cut across lines').toEqual([]);
  expect(await app.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page does not scroll sideways').toBe(true);
}

/** While the button is down past the threshold: the middle panel is not drawn at all (hidden, not 0 px wide), the dock reaches from the rail to the window's edge, and the edge says what a release does. */
export async function assertHiddenByDrag(app: App): Promise<void> {
  await assertMiddle(app, 'hidden');
  await expect(app.page.locator('.views-area'), 'hidden, not 0 px wide').toBeHidden();
  const wide = await boxOf(app, '#dock');
  expect(wide.width >= SHELL - 16 && Math.abs(wide.x - RAIL) <= 1, 'the dock from the rail to the window’s edge').toBe(true);
  await expect(app.page.locator('#dock-hint')).toBeVisible();
  await expect(app.page.locator('#dock-hint')).toHaveText('Release to hide the middle panel');
}

/** No hint while the middle panel stays open. */
export const assertNoDockHint = (app: App): Promise<void> => expect(app.page.locator('#dock-hint')).toBeHidden();

/** The handle says where the dock stands: its width in pixels, and when the middle panel is hidden, so. */
export async function assertHandle(app: App, now: number, text?: string): Promise<void> {
  await expect(dockHandle(app)).toHaveAttribute('aria-valuenow', String(now));
  await expect(dockHandle(app)).toHaveAttribute('aria-valuemax', String(SHELL));
  if (text) await expect(dockHandle(app)).toHaveAttribute('aria-valuetext', text);
}

/** The Inbox's count is on the rail while the middle panel is hidden: its number, the red tone for a session that waits for you, and a name that says it. */
export async function assertInboxCountOnRail(app: App): Promise<number> {
  const count = app.page.locator('#views a[data-view="inbox"] .view-count');
  await expect(count, 'the number is on the rail').toBeVisible();
  const n = Number(await count.textContent());
  expect(n, 'something waits for you').toBeGreaterThan(0);
  await expect(count).toHaveAttribute('data-tone', 'bad');
  await expect(app.page.getByRole('link', { name: /^Inbox, \d+ needs? you$/ })).toBeVisible();
  return n;
}

/** The count follows the new state with the middle panel still hidden, and the red tone goes with the call. */
export async function assertInboxCountBelow(app: App, before: number): Promise<void> {
  const count = app.page.locator('#views a[data-view="inbox"] .view-count');
  await expect.poll(async () => Number((await count.textContent()) || 0), 'the count follows the new state').toBeLessThan(before);
  await expect(count).not.toHaveAttribute('data-tone', 'bad');
}

/** The phone keeps its middle panel as a view, whatever the dock remembered, and leaves what it remembered alone. */
export async function assertPhoneIgnoresDock(app: App): Promise<void> {
  await assertMiddle(app, 'shown');
  await expect(app.page.locator('.views-area')).toBeVisible();
  expect((await savedDock(app)).full, 'what the dock remembered is left alone').toBe(true);
}

/** Claude Code cannot be started: Now says so where the call goes, as a call (a calling lamp with a warning behind it), and the error on wrapped lines whole, never cut with an ellipsis. */
export async function assertCannotStart(app: App, words: string): Promise<void> {
  const call = app.page.locator('#now-call');
  await expect(call).toHaveAttribute('data-state', 'problem');
  await expect(call).toHaveText(words);
  await expect(call.locator('.lamp'), 'Claude Code cannot start: it calls').toHaveAttribute('data-state', 'waiting');
  await expect(call.locator('.lamp')).toHaveAttribute('data-activity', 'warn');
}

/** The long error wraps on two or three lines, is not one cut line, carries the whole message in its title, and the card holds it. */
export async function assertCannotStartWraps(app: App, width: number): Promise<void> {
  const m = await app.page.locator('#now-call .now-problem').evaluate((e) => {
    const cs = getComputedStyle(e);
    const card = document.querySelector('#now-call')!;
    return { lines: Math.round(e.getBoundingClientRect().height / parseFloat(cs.lineHeight)), cut: e.scrollWidth > e.clientWidth || cs.whiteSpace === 'nowrap', title: (e as HTMLElement).title, ok: card.scrollHeight <= card.clientHeight + 1 };
  });
  expect(m.lines >= 2 && m.lines <= 3, `${width} px: two or three lines, got ${m.lines}`).toBe(true);
  expect(m.cut, `${width} px: the error is not one cut line`).toBe(false);
  expect(m.title).toMatch(/ENOENT, retrying$/);
  expect(m.ok, `${width} px: the card holds it`).toBe(true);
}

/** Now says what it says of calls: a call first, and "No calls for you" once Claude Code starts. */
export const assertCallState = (app: App, state: 'call' | 'problem' | 'calm'): Promise<void> => expect(app.page.locator('#now-call')).toHaveAttribute('data-state', state);

// ---------------------------------------------------------------------------------------------------------
// The ⌘K palette (palette.js for its rules, openPalette in app.js): one field to jump, ask or run, a combobox over a
// listbox of groups in a fixed order (Calls for you, Go to, Actions, then one per module). Enter runs the selected
// line; Stop and the like ask for a second Enter. Esc closes it and focus goes back where it came from.
// ---------------------------------------------------------------------------------------------------------

const paletteBox = (app: App) => app.page.getByRole('dialog', { name: 'Jump, ask or run' });
const paletteField = (app: App) => paletteBox(app).getByRole('combobox', { name: 'Jump, ask or run' });
const paletteOptions = (app: App) => paletteBox(app).getByRole('option');

export interface PaletteLine {
  id: string;
  label: string;
  selected: boolean;
  dom: string;
}

/** ⌘K, with the page where it is. */
export const pressPaletteKey = (app: App): Promise<void> => app.page.keyboard.press('Meta+k');

/** ⌘K unless the palette is open, then a query typed into its field (an empty one clears it). */
export async function searchPalette(app: App, query: string): Promise<void> {
  if (!(await paletteBox(app).isVisible())) await pressPaletteKey(app);
  await expect(paletteBox(app)).toBeVisible();
  await paletteField(app).fill(query);
}

/** The lines the palette lists now, in order. */
export const paletteLines = (app: App): Promise<PaletteLine[]> =>
  paletteOptions(app).evaluateAll((os) =>
    os.map((o) => ({ id: (o as HTMLElement).dataset.id!, label: o.querySelector('.palette-label')!.textContent!, selected: o.getAttribute('aria-selected') === 'true', dom: o.id })),
  );

/** The ids of the lines, in order; waits for them to settle on what the query gives. */
export const paletteIds = async (app: App): Promise<string[]> => (await paletteLines(app)).map((l) => l.id);

/** The group labels of the list, in order. */
export const paletteGroups = (app: App): Promise<string[]> => app.page.locator('#palette-list .palette-group-label').evaluateAll((es) => es.map((e) => e.firstChild!.textContent!));

/** Presses `key` in the palette. */
export const pressInPalette = (app: App, key: string): Promise<void> => app.page.keyboard.press(key);

/** Clicks the line with this id. */
export const clickPaletteLine = (app: App, id: string): Promise<void> => app.page.locator(`#palette-list [data-id="${id}"]`).click();

/** Pressed Escape in the open palette. */
export const closePaletteWithEscape = (app: App): Promise<void> => closePalette(app);

/** Registers a module's group of lines as another script would (one line, `Open note: payments-api cleanup`, that sets window.ranNotes). */
export const registerNotesModule = (app: App): Promise<void> =>
  app.page.evaluate(() =>
    import('./palette.js' as string).then((m: any) => {
      (window as any).offNotes = m.paletteModules.register({ module: 'notes', name: 'Notes', items: () => [{ id: 'notes:open', label: 'Open note: payments-api cleanup', run: () => void ((window as any).ranNotes = true) }] });
    }),
  );

/** Takes the module's group out again. */
export const unregisterNotesModule = (app: App): Promise<void> => app.page.evaluate(() => (window as any).offNotes());

/** What ⌘K opens: a combobox in a modal dialog named for what it does, focus in the field, the field answering like an operator, a listbox in two labelled groups with the first line selected. */
export async function assertPaletteIsACombobox(app: App): Promise<void> {
  await expect(paletteBox(app)).toBeVisible();
  await expect(app.page.locator('dialog:modal')).toHaveAttribute('id', 'palette');
  await expect(paletteField(app)).toBeFocused();
  await expect(paletteField(app)).toHaveAttribute('placeholder', 'Number, please?'); // the field answers like an operator
  await expect(app.page.locator('label[for="palette-q"]'), 'and its label stays plain: a placeholder is not a label').toHaveText('Jump, ask or run');
  await expect(paletteField(app)).toHaveAttribute('aria-expanded', 'true');
  await expect(paletteField(app)).toHaveAttribute('aria-controls', 'palette-list');
  await expect(paletteBox(app).getByRole('listbox', { name: 'Results' })).toBeVisible();
  await expect(app.page.locator('#palette-list > [role="group"][aria-labelledby]'), 'its lines in labelled groups').toHaveCount(2);
  const first = (await paletteLines(app))[0]!;
  expect(first.selected, 'the first line is selected').toBe(true);
  await expect(paletteField(app)).toHaveAttribute('aria-activedescendant', first.dom);
}

/** Focus is on the element with this id (the field it came from, the button that opened the palette). */
export const assertFocusOn = (app: App, id: string): Promise<void> => expect(app.page.locator(`#${id}`)).toBeFocused();

/** Nothing was typed into the filter the palette was opened from. */
export const assertFilterEmpty = (app: App): Promise<void> => expect(app.page.locator('#filter')).toHaveValue('');

export const assertPaletteOpen = (app: App, open: boolean): Promise<void> => (open ? expect(paletteBox(app)).toBeVisible() : expect(paletteBox(app)).toBeHidden());

/** A terminal that has focus keeps ⌘K: the palette does not open over it. */
export async function focusTerminal(app: App): Promise<void> {
  const textarea = app.page.locator('.xterm textarea').first();
  await expect(textarea, 'the orchestrator’s terminal in the dock').toBeAttached();
  await textarea.focus();
  expect(await app.page.evaluate(() => Boolean(document.activeElement?.closest('.xterm')))).toBe(true);
}

/** Takes the focus off whatever has it. */
export const blurFocus = (app: App): Promise<void> => app.page.evaluate(() => (document.activeElement as HTMLElement).blur());

/** Which line is selected, by id, and the field's aria-activedescendant follows it. */
export async function assertSelected(app: App, id: string): Promise<void> {
  await expect.poll(async () => (await paletteLines(app)).find((l) => l.selected)?.id ?? null).toBe(id);
  const line = (await paletteLines(app)).find((l) => l.selected)!;
  await expect(paletteField(app), 'aria-activedescendant follows').toHaveAttribute('aria-activedescendant', line.dom);
}

/** The lines of the list, by id, are exactly these. */
export const assertPaletteIds = (app: App, ids: string[]): Promise<void> => expect.poll(() => paletteIds(app)).toEqual(ids);

/** The lines by label are exactly these. */
export const assertPaletteLabels = (app: App, labels: string[]): Promise<void> => expect.poll(async () => (await paletteLines(app)).map((l) => l.label)).toEqual(labels);

export const assertPaletteGroups = (app: App, groups: string[], why?: string): Promise<void> => expect.poll(() => paletteGroups(app), why).toEqual(groups);

/** The palette's note (what a second Enter would do). */
export const assertPaletteNote = (app: App, note: string | RegExp): Promise<void> => expect(paletteBox(app).getByRole('status')).toHaveText(note);

/** The line with this id says this in its own hint. */
export const assertLineHint = (app: App, id: string, hint: string | RegExp): Promise<void> => expect(app.page.locator(`#palette-list [data-id="${id}"] .palette-hint`)).toHaveText(hint);

/** The first line is a call: its id and its label. */
export async function assertFirstLineIsACall(app: App, id: string, label: string): Promise<void> {
  const lines = await paletteLines(app);
  expect(lines[0]!.id).toBe(id);
  expect(lines[0]!.selected).toBe(true);
  expect(lines[0]!.label).toBe(label);
}

/** A module's group comes after Actions with its mark; its line runs. */
export async function assertModuleGroup(app: App): Promise<void> {
  await expect(app.page.locator('#palette-list .palette-group-label[data-group="module:notes"] .palette-module')).toHaveText('module');
}

export const assertModuleLineRan = async (app: App): Promise<void> => expect(await app.page.evaluate(() => (window as any).ranNotes), 'its line runs').toBe(true);

/** Every session line of the palette, found by the queries, is drawn in one of three looks with a small lamp and the state in words in its line. */
export async function collectSessionLines(app: App, queries: string[]): Promise<Map<string, { look: string; activity: string; hint: string; small: boolean }>> {
  const rows = new Map<string, { look: string; activity: string; hint: string; small: boolean }>();
  for (const query of queries) {
    await searchPalette(app, query);
    const found = await app.page.evaluate<Array<{ id: string; look: string; activity: string; hint: string; small: boolean }>>(
      `[...document.querySelectorAll('#palette-list [data-id^="session:"], #palette-list [data-id="orchestrator"]')].map((o) => { const l = o.querySelector('.palette-lead .lamp'); return { id: o.dataset.id, look: l?.dataset.state ?? '', activity: l?.dataset.activity ?? '', hint: o.querySelector('.palette-hint').textContent, small: l?.classList.contains('small') ?? false }; })`,
    );
    for (const row of found) rows.set(row.id, row);
  }
  return rows;
}

/** The lines the page draws for sessions: three looks (Working, Calling, Quiet), small lamps, the state in words in the line, and an idle session is Quiet (no gold ring). */
export function assertSessionLines(rows: Map<string, { look: string; activity: string; hint: string; small: boolean }>, labelOf: (activity: string) => string | undefined): void {
  const all = [...rows.values()];
  expect(all.length, `session lines in the palette: ${JSON.stringify([...rows])}`).toBeGreaterThanOrEqual(3);
  const LOOK: Record<string, string> = { busy: 'busy', waiting: 'waiting' };
  for (const [id, row] of rows) {
    expect(row.look, `${id}: the lamp is one of the three looks, saw ${JSON.stringify(row)}`).toBe(LOOK[row.activity] ?? 'quiet');
    expect(row.small, `${id}: a small lamp`).toBe(true);
    const label = labelOf(row.activity)?.toLowerCase();
    expect(label && row.hint.toLowerCase().includes(label), `${id}: the line says ${label}, saw ${row.hint}`).toBeTruthy();
  }
  for (const look of ['busy', 'waiting', 'quiet']) expect(all.some((r) => r.look === look), `a ${look} session among ${JSON.stringify(all)}`).toBe(true);
  expect(all.every((r) => r.activity !== 'idle' || r.look === 'quiet'), 'an idle session is Quiet: no gold ring').toBe(true);
}

/** A name is shown as text and the match lit, never markup from the name. */
export async function assertNameIsText(app: App, id: string, name: string, lit: string): Promise<void> {
  expect((await paletteLines(app)).find((l) => l.id === id)?.label).toBe(name);
  await expect(app.page.locator('#palette-list img')).toHaveCount(0);
  await expect(app.page.locator('#palette-list [data-id^="repo:"] mark').first()).toHaveText(lit);
}

export const assertNothingRanFromAName = async (app: App): Promise<void> => expect(await app.page.evaluate(() => typeof (window as any).pwned)).toBe('undefined');

/** On a phone the palette opens full width from the toolbar's search button, and Esc gives focus back to it. */
export async function assertPaletteFullWidth(app: App, width: number): Promise<void> {
  const box = (await paletteBox(app).boundingBox())!;
  expect({ x: box.x, y: box.y, width: box.width }).toEqual({ x: 0, y: 0, width });
}

/** The toolbar's search button, on a phone (the rail's field is not there). */
export const pressSmallJump = async (app: App): Promise<void> => {
  await expect(app.page.locator('#jump'), 'no rail field').toBeHidden();
  await app.page.locator('#jump-small').click();
  await expect(paletteBox(app)).toBeVisible();
};

// The orchestrator's line (renderOrchestrator): its ⋯ menu has Stop, behind a question that Cancel and Escape leave.

const orchestratorLine = (app: App) => app.page.locator('#orchestrator-line');
const lineMore = (app: App) => orchestratorLine(app).getByRole('button', { name: /^More actions for / });

/** Presses the button `name` of the orchestrator's line (its first action, Open or Restart, named for the orchestrator). */
export const pressLineButton = (app: App, name: string): Promise<void> => orchestratorLine(app).locator('.now-orch-actions').getByRole('button', { name, exact: true }).click();

/** Presses `name` in the question under the orchestrator's line (Restart orchestrator, Cancel). */
export const answerLineQuestion = (app: App, name: string): Promise<void> => orchestratorLine(app).locator('.confirm').getByRole('button', { name, exact: true }).click();

/** The few words the orchestrator's line says of it (Needs a restart, Working …). */
export const assertLineWord = (app: App, word: string): Promise<void> => expect(orchestratorLine(app).locator('.now-orch-word')).toHaveText(word);

/** The first action of the orchestrator's line: its words, and the name a screen reader gets. */
export async function assertLinePrimary(app: App, text: string, name: string): Promise<void> {
  const primary = orchestratorLine(app).locator('.now-orch-actions .quiet-button');
  await expect(primary).toHaveText(text);
  await expect(primary).toHaveAccessibleName(name);
}

/** The items of the orchestrator line's ⋯ menu, once it is open. */
export const assertLineMenu = (app: App, items: string[]): Promise<void> => expect(app.page.getByRole('menu').getByRole('menuitem')).toHaveText(items);

/** The question under the orchestrator's line (null: none is asked). */
export const assertLineQuestion = (app: App, says: RegExp | null): Promise<void> => (says ? expect(orchestratorLine(app).locator('.confirm p')).toHaveText(says) : expect(orchestratorLine(app).locator('.confirm')).toHaveCount(0));

/** Opens the ⋯ menu of the orchestrator's line. */
export async function openLineMenu(app: App): Promise<void> {
  await lineMore(app).click();
  await expect(lineMore(app)).toHaveAttribute('aria-expanded', 'true');
}

/** Presses Stop orchestrator in the line's menu: the question comes up under the line. */
export async function askStopFromLine(app: App): Promise<void> {
  await app.page.getByRole('menuitem', { name: 'Stop orchestrator', exact: true }).click();
  await expect(orchestratorLine(app).locator('.confirm')).toBeVisible();
}

/** Answers the question under the line: Cancel (a button), Escape, or the confirming button. */
export async function answerStopFromLine(app: App, how: 'cancel' | 'escape' | 'confirm'): Promise<void> {
  const box = orchestratorLine(app).locator('.confirm');
  if (how === 'escape') await app.page.keyboard.press('Escape');
  else if (how === 'cancel') await box.getByRole('button', { name: 'Cancel' }).click();
  else await box.getByRole('button', { name: 'Stop orchestrator' }).click();
}

/** The menu of the line lists only Stop orchestrator. */
export async function assertLineMenuIsStop(app: App): Promise<void> {
  await expect(lineMore(app)).toHaveCount(1);
  expect(await app.page.getByRole('menuitem').allTextContents()).toEqual(['Stop orchestrator']);
}

/** The question under the line says what Stop does: the conversation is kept, Wake brings it back, and the workers keep running without it. */
export const assertStopQuestion = (app: App): Promise<void> => expect(orchestratorLine(app).locator('.confirm')).toHaveText(/^Stop the orchestrator\? The conversation is kept; Wake orchestrator brings it back\..*keep running without it\./);

/** No question under the line. */
export const assertNoStopQuestion = (app: App): Promise<void> => expect(orchestratorLine(app).locator('.confirm')).toHaveCount(0);

// ---------------------------------------------------------------------------------------------------------
// The exchange lamp (public/exchange-lamp.js, updates.js, toast.js): Bulbboard's own state in one lamp with a count and a
// word; it opens a non-modal panel with the buttons (focus, Esc, a sheet on a phone); what is about Bulbboard itself stays
// out of Calls for you; results are toasts, a page error is a rose lamp with a toast that stays, a release marked security
// lights the lamp rose. The pure rules are in test/exchange-lamp.test.ts.
// ---------------------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------------------
// The orchestrator's line in the Now strip (#orchestrator): its lamp, its state, the tasks and Open / Wake / Start.
// ---------------------------------------------------------------------------------------------------------

const orchestratorSection = (app: App) => app.page.locator('section#orchestrator');

/** Says what the orchestrator's line holds: the lamp (look and state behind it), the words as read, the state's title, and where it stands on the page. */
export async function assertOrchestratorLine(app: App, expected: { lamp: [look: string, activity: string]; says: string | RegExp; title?: RegExp; buttons?: string[] }): Promise<void> {
  const section = orchestratorSection(app);
  const lamps = section.locator('.lamp');
  await expect(lamps, 'one full-size lamp').toHaveCount(1);
  await expect(lamps).toHaveAttribute('data-state', expected.lamp[0]);
  await expect(lamps).toHaveAttribute('data-activity', expected.lamp[1]);
  await assertSays(section, expected.says);
  if (expected.title) await expect(section.locator('.now-orch-state')).toHaveAttribute('title', expected.title);
  if (expected.buttons) expect(await section.getByRole('button').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).innerText.trim()))).toEqual(expected.buttons);
}

/** The line is a section named by its heading, in the Now strip: after the call, before the lamps, above the repo board and not among the repos; the terminal's header carries the same lamp and word. */
export async function assertOrchestratorPlace(app: App, state: string): Promise<void> {
  const section = orchestratorSection(app);
  await expect(section).toHaveAttribute('aria-labelledby', 'orchestrator-title');
  await expect(section.getByRole('heading', { name: 'Orchestrator', level: 2 })).toBeVisible();
  const order = await app.page.evaluate(() => {
    const at = (id: string) => document.getElementById(id)!.compareDocumentPosition(document.getElementById('orchestrator')!);
    return { afterNow: !!(at('now') & Node.DOCUMENT_POSITION_FOLLOWING), afterCall: !!(at('now-call') & Node.DOCUMENT_POSITION_FOLLOWING), beforeLamps: !!(at('now-lamps') & Node.DOCUMENT_POSITION_PRECEDING), beforeBoard: !!(at('board') & Node.DOCUMENT_POSITION_PRECEDING), board: document.getElementById('board')!.innerText };
  });
  expect(order, 'in the Now strip, after the call, before the lamps, above the repo board').toMatchObject({ afterNow: true, afterCall: true, beforeLamps: true, beforeBoard: true });
  expect(order.board, 'not among the repos').not.toMatch(/Orchestrator/i);
  const header = app.page.locator('#console-actions [data-tone="busy"]');
  await expect(header.locator('.lamp')).toHaveAttribute('data-state', 'busy');
  await expect(header).toContainText(`Orchestrator: ${state}`);
}

/** Only the workers are counted: the Now strip's lamps, the Activity tab and the Activity lede say workers alone, never the orchestrator. */
export async function assertOnlyWorkersCounted(app: App, workers: number): Promise<void> {
  const counts = app.page.locator('#now-lamps');
  await assertSays(counts, `${workers} quiet · ${workers} idle`);
  await expect(counts.locator('.lamp'), 'one lamp per count: a working orchestrator is not a working session').toHaveCount(1);
  await expect(counts.locator('.lamp')).toHaveAttribute('data-activity', 'quiet');
  await expect(app.page.locator('#views a[data-view="activity"]')).not.toHaveText(/1 working/);
  expect(await app.page.locator('#activity-lede').evaluate((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()), 'the Activity view counts as the strip does').toMatch(new RegExp(`^${workers} live sessions: 0 working`));
}

/** The Now strip's call slot says this (the strip's own words); the tab's title carries the number of calls. */
export const assertCallSays = (app: App, says: string | RegExp): Promise<void> => assertSays(app.page.locator('#now-call'), says);
export const assertTabTitle = (app: App, title: RegExp): Promise<void> => expect(app.page).toHaveTitle(title);
export const assertNowCountsSay = (app: App, says: string | RegExp): Promise<void> => assertSays(app.page.locator('#now-lamps'), says);
export const assertNoWaitingPill = (app: App): Promise<void> => expect(app.page.locator('.waiting-pill')).toHaveCount(0);

const chip = (app: App) => app.page.locator('#version-chip');
const exchangePanel = (app: App) => app.page.locator('#exchange-panel');
const exchangeRow = (app: App, id: string) => app.page.locator(`#exchange-panel [data-row="${id}"]`);
const toastBox = (app: App) => app.page.locator('#palette-toast');
/** What a person reads in the box, its lines run together: the lines of a row are blocks in the page, so the words are as the old tests read them. */
const said = (box: Locator) => () => box.evaluate((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim());
const assertSays = (box: Locator, text: string | RegExp): Promise<void> => (typeof text === 'string' ? expect.poll(said(box), { message: text }).toBe(text) : expect.poll(said(box), { message: String(text) }).toMatch(text));

/** Loads the page again from nothing (a fresh document, whatever its address was) at `view`, with the lamp drawn. */
export async function openFresh(app: App, view = 'repos', query: Record<string, string> = {}): Promise<void> {
  await app.page.goto('about:blank');
  await app.page.goto(app.url(view, query));
  await expect(chip(app)).toBeVisible();
}

/** What the chip shows: its kind, the state behind its lamp and the look the lamp is drawn in (one of three), the text beside it and its word. */
export interface ChipFacts {
  kind: string;
  state: string;
  look: string;
  word: string | null;
  tail: string | null;
  count: string | null;
}
export const chipFacts = (app: App): Promise<ChipFacts> =>
  chip(app).evaluate((c) => ({
    kind: (c as HTMLElement).dataset.kind!,
    state: (c as HTMLElement).dataset.state!,
    look: (c.querySelector('.lamp') as HTMLElement).dataset.state!,
    word: c.querySelector('.chip-text')?.textContent ?? null,
    tail: c.querySelector('.chip-word')?.textContent ?? null,
    count: c.querySelector('.chip-count')?.textContent ?? null,
  }));

/** The lamp says this; waits for it (a page error takes a poll). */
export const assertChip = (app: App, facts: ChipFacts, why?: string): Promise<void> => expect.poll(() => chipFacts(app), why).toEqual(facts);

/** The lamp's kind alone (update, todo, quiet, failed …). */
export const assertChipKind = (app: App, kind: string): Promise<void> => expect(chip(app)).toHaveAttribute('data-kind', kind);

/** Opens the exchange panel from the lamp and waits for it. */
export async function openExchange(app: App): Promise<void> {
  await chip(app).click();
  await expect(exchangePanel(app)).toBeVisible();
}
export const pressChip = (app: App): Promise<void> => chip(app).click();
export const pressPanelButton = (app: App, name: string): Promise<void> => exchangePanel(app).getByRole('button', { name, exact: true }).click();
export const pressRowButton = (app: App, id: string, name: string): Promise<void> => exchangeRow(app, id).getByRole('button', { name, exact: true }).click();
export const pressPanelLink = (app: App, name: string): Promise<void> => exchangePanel(app).getByRole('button', { name, exact: true }).or(exchangePanel(app).getByRole('link', { name, exact: true })).click();

/** Opens a modal dialog over the page (Settings): Esc then belongs to it. */
export const openSettingsModal = (app: App): Promise<void> => app.page.evaluate(() => (document.getElementById('settings-dialog') as HTMLDialogElement).showModal());

/** Presses the wordmark: a press elsewhere on the page. */
export const pressElsewhere = (app: App): Promise<void> => app.page.locator('.wordmark').click();

/** Opens the update window from the panel's row and closes it again. */
export const closeUpdateWindow = (app: App): Promise<void> => app.page.locator('#update-dialog').getByRole('button', { name: 'Close', exact: true }).click();

/** The chip's name starts with what it shows: its word, and all of its visible text (the count too), as the axe label-content-name-mismatch rule wants. */
export async function assertChipName(app: App, label: string): Promise<void> {
  await expect(chip(app)).toHaveJSProperty('tagName', 'BUTTON');
  await expect(chip(app)).toHaveAttribute('aria-haspopup', 'dialog');
  await expect(chip(app)).toHaveAttribute('aria-expanded', 'false');
  await expect(chip(app)).toHaveAttribute('aria-controls', 'exchange-panel');
  await expect(chip(app).locator('.lamp'), 'the lamp is for the eye; the words are for everyone').toHaveAttribute('aria-hidden', 'true');
  await expect(chip(app)).toHaveAttribute('aria-label', label);
  const { name, visible, word } = await chip(app).evaluate((c) => ({ name: c.getAttribute('aria-label')!, visible: c.textContent!.trim(), word: c.querySelector('.chip-text')?.textContent ?? '' }));
  expect(name.startsWith(word)).toBe(true);
  expect(name.startsWith(visible), 'all of the visible text, the count too, opens the name').toBe(true);
}

/** The chip is at least 24 × 24 CSS px at each width, in the state the page is in (WCAG 2.5.8). */
export async function assertChipTargets(app: App, widths: Array<{ width: number; height: number }>): Promise<void> {
  for (const size of widths) {
    await app.page.setViewportSize(size);
    const box = (await chip(app).boundingBox())!;
    expect(box.width >= 24 && box.height >= 24, `${size.width} px: the chip is ${box.width} x ${box.height}`).toBe(true);
  }
}

/** On a phone the chip is on the screen even with nothing new; narrow it shows the lamp and its count and no version or word (they stay in its name); a state keeps its word at any width. */
export async function assertChipOnAPhone(app: App, shown: { count: string | null; word: string; named: string }): Promise<void> {
  const box = (await chip(app).boundingBox())!;
  expect(box.width, 'visible at phone width').toBeGreaterThan(20);
  expect(box.x + box.width, 'inside the screen').toBeLessThanOrEqual((await app.page.viewportSize())!.width);
  if (shown.count) {
    await expect(chip(app).locator('.chip-text')).toHaveCSS('display', 'none');
    await expect(chip(app).locator('.chip-word')).toHaveCSS('display', 'none');
    await expect(chip(app)).toHaveText(shown.count, { useInnerText: true });
    await expect(chip(app)).toHaveAttribute('aria-label', new RegExp(`^${shown.named.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  }
}

/** A state keeps its word at any width. */
export const assertChipText = (app: App, text: string): Promise<void> => assertSays(chip(app), text);
export const assertChipTextDisplay = (app: App, display: string): Promise<void> => expect(chip(app).locator('.chip-text')).toHaveCSS('display', display);

/** Nothing full-width is left: the bars are gone, the Now strip comes first in its column, and between the toolbar and the shell nothing is drawn but dialogs and the hidden toast and panel. */
export async function assertNoBars(app: App, route: string): Promise<void> {
  for (const id of ['stale-bar', 'app-bar', 'notice', 'rename-note']) await expect(app.page.locator(`#${id}`), `#${id} is gone (${route})`).toHaveCount(0);
  await expect(app.page.locator('.views-area').locator(':scope > *').first(), `Now comes first in its column (${route})`).toHaveAttribute('id', 'now');
  const drawn = await app.page.evaluate(() => {
    const out: string[] = [];
    for (let el = document.querySelector('.toolbar')?.nextElementSibling; el && el.id !== 'shell'; el = el.nextElementSibling) {
      if (el.tagName !== 'DIALOG' && !(el as HTMLElement).hidden && el.getBoundingClientRect().height > 0) out.push(el.id || el.className);
    }
    return out;
  });
  expect(drawn, `nothing drawn between the toolbar and the shell (${route})`).toEqual([]);
}

/** Where the Now strip's top is: it does not move when the lamp has news. */
export const nowTop = (app: App): Promise<number> => app.page.locator('#now').evaluate((e) => e.getBoundingClientRect().top);

/** Newer files and a setting to apply are not calls: not in the Inbox's list, its count, or the browser tab's (N) calls. */
export async function inboxFacts(app: App): Promise<{ count: string; title: string; stale: number }> {
  return {
    count: (await app.page.locator('a[data-view="inbox"] .view-count').textContent().catch(() => '')) ?? '',
    title: await app.page.title(),
    stale: await app.page.locator('#needs-list [data-kind="stale"], #needs-list [data-kind="restart"]').count(),
  };
}

/** The panel's rows, by id, in order. */
export const assertRows = (app: App, ids: string[]): Promise<void> => expect.poll(() => app.page.locator('#exchange-panel [data-row]').evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.row))).toEqual(ids);

/** A row says this (its text as read, whitespace squeezed). */
export const assertRowText = (app: App, id: string, text: string | RegExp): Promise<void> => assertSays(exchangeRow(app, id), text);

export const assertRowTone = (app: App, id: string, tone: string | null): Promise<void> => (tone ? expect(exchangeRow(app, id)).toHaveAttribute('data-tone', tone) : expect(exchangeRow(app, id)).not.toHaveAttribute('data-tone', /./));

/** The row has a link to this address (opened without a referrer), or none. */
export async function assertRowLink(app: App, id: string, href: string | null): Promise<void> {
  const link = exchangeRow(app, id).getByRole('link');
  if (href === null) return expect(link).toHaveCount(0);
  await expect(link).toHaveAttribute('href', href);
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
}

/** The release notes link of the update row is drawn in the palette's ink, not the browser's link colour. */
export async function assertLinkInPaletteInk(app: App): Promise<void> {
  const colours = await app.page.evaluate(() => {
    const probe = (css: string) => {
      const s = document.createElement('span');
      s.style.cssText = css;
      document.body.append(s);
      const c = getComputedStyle(s).color;
      s.remove();
      return c;
    };
    return { link: getComputedStyle(document.querySelector('#exchange-panel [data-row="update"] a')!).color, ink: probe('color: var(--ink)'), browser: probe('color: LinkText') };
  });
  expect(colours.link, 'the palette token').toBe(colours.ink);
  expect(colours.link, 'not the default link colour').not.toBe(colours.browser);
}

/** The panel: Nothing to do, or its words as a whole. */
export const assertPanelText = (app: App, text: string | RegExp): Promise<void> => assertSays(exchangePanel(app), text);
export const assertPanelNotText = (app: App, text: RegExp): Promise<void> => expect.poll(said(exchangePanel(app))).not.toMatch(text);
export const assertLinksLine = (app: App, text: string): Promise<void> => assertSays(exchangePanel(app).locator('.exchange-links'), text);
export const assertRowHasNoButton = (app: App, id: string): Promise<void> => expect(exchangeRow(app, id).getByRole('button')).toHaveCount(0);
export const assertRowButton = (app: App, id: string, name: string, present = true): Promise<void> => expect(exchangeRow(app, id).getByRole('button', { name, exact: true })).toHaveCount(present ? 1 : 0);

/** Check now is off while a check runs, as it is in the Update window: a second click would start a second check. */
export async function assertCheckNow(app: App, state: 'checking' | 'ready'): Promise<void> {
  const check = exchangePanel(app).getByRole('button', { name: /^(Check now|Checking…)$/ });
  if (state === 'checking') {
    await expect(check).toHaveText('Checking…');
    await expect(check).toBeDisabled();
  } else await expect(check).toBeEnabled();
}

/** The panel opens non-modal: a dialog the page stays usable under, focus on its heading named for it, drawn beside the lamp. */
export async function assertPanelOpensNonModal(app: App): Promise<void> {
  await expect(chip(app)).toHaveAttribute('aria-expanded', 'true');
  await expect(exchangePanel(app)).toHaveAttribute('role', 'dialog');
  await expect(exchangePanel(app)).not.toHaveAttribute('aria-modal', /./);
  expect(await app.page.evaluate(() => document.querySelector('dialog:modal') !== null || document.getElementById('exchange-panel')!.matches(':modal')), 'nothing is modal: the page stays usable').toBe(false);
  await expect(app.page.locator('#shell')).not.toHaveJSProperty('inert', true);
  await expect(app.page.locator('#exchange-title'), 'focus goes to its heading').toBeFocused();
  await expect(app.page.locator('#exchange-title')).toHaveText('Bulbboard itself');
  expect((await exchangePanel(app).boundingBox())!.width, 'drawn, beside the lamp').toBeGreaterThan(300);
}

/** The panel is shut, the lamp says so, and focus is on the lamp (or, after a press elsewhere, not on it). */
export async function assertPanelShut(app: App, focusOnLamp: boolean | null = true): Promise<void> {
  await expect(exchangePanel(app)).toBeHidden();
  await expect(chip(app)).toHaveAttribute('aria-expanded', 'false');
  if (focusOnLamp === true) await expect(chip(app), 'focus back on the lamp').toBeFocused();
  if (focusOnLamp === false) await expect(chip(app), 'focus is not pulled back').not.toBeFocused();
}

/** The panel stays open: Esc belonged to the modal dialog that has it. */
export const assertPanelStillOpen = (app: App): Promise<void> => expect(exchangePanel(app)).toBeVisible();

/** The panel gave way to the update window. */
export async function assertUpdateWindowOpen(app: App): Promise<void> {
  await expect(app.page.locator('#update-dialog')).toBeVisible();
  await expect(exchangePanel(app)).toBeHidden();
  await expect(chip(app)).toHaveAttribute('aria-expanded', 'false');
}
export const assertUpdateWindowClosedFocusOnLamp = async (app: App): Promise<void> => {
  await expect(app.page.locator('#update-dialog')).toBeHidden();
  await expect(chip(app), 'focus came back to the lamp, not lost on the button that is gone').toBeFocused();
};

/** Beside the lamp on a desktop (fixed, inside the screen); a sheet over the bottom bar on a phone, above it, whole width and down to the edge, with its heading focused. */
export async function assertPanelPlace(app: App, size: { width: number; height: number }, sheet: boolean): Promise<void> {
  const at = await exchangePanel(app).evaluate((p) => {
    const r = p.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, wide: p.scrollWidth <= p.clientWidth, position: getComputedStyle(p).position };
  });
  if (!sheet) {
    expect(at.left >= 0 && at.top >= 0 && at.right <= size.width && at.bottom <= size.height, 'inside the screen').toBe(true);
    expect(at.position).toBe('fixed');
    return;
  }
  expect(at.left).toBe(0);
  expect(at.right, 'the whole width').toBe(size.width);
  expect(at.bottom, 'down to the screen’s edge, over the bottom bar').toBe(size.height);
  expect(await exchangePanel(app).evaluate((p, [x, y]) => p.contains(document.elementFromPoint(x!, y!)), [size.width / 2, size.height - 20]), 'what is at the bar’s place is the sheet').toBe(true);
  await expect(app.page.locator('#exchange-title')).toBeFocused();
  expect(at.wide, 'nothing wider than the screen').toBe(true);
}

/** The panel's answer to a press, said under its row. */
export const assertRowSays = (app: App, id: string, words: string): Promise<void> => expect.poll(said(exchangeRow(app, id))).toContain(words);

/** The Health view and the Settings dialog keep the same buttons the panel has, for good. */
export async function assertHealthSays(app: App, words: RegExp): Promise<void> {
  await expect.poll(said(app.page.locator('#view-health'))).toMatch(words);
}
export async function assertSettingsUpdateButtons(app: App, names: string[]): Promise<void> {
  const section = await openSettingsSection(app, 'updates');
  expect(await section.locator('.disclosure-body').getByRole('button').allTextContents()).toEqual(names);
}

/** A toast: its words (a failure with its ×), its place (the palette's), its role (status, or alert for a failure), its tone, fixed. */
export async function assertToast(app: App, words: string | RegExp, tone: 'bad' | 'good' | null, role: 'status' | 'alert'): Promise<void> {
  await assertSays(toastBox(app), words);
  await expect(toastBox(app), 'the one toast the palette has').toHaveAttribute('id', 'palette-toast');
  if (tone) await expect(toastBox(app)).toHaveAttribute('data-tone', tone);
  await expect(toastBox(app)).toHaveCSS('position', 'fixed');
  await expect(toastBox(app)).toHaveAttribute('role', role);
}
export const assertNoToast = (app: App): Promise<void> => expect(toastBox(app)).toBeHidden();
export const assertToastShown = async (app: App): Promise<void> => {
  await expect(toastBox(app)).toBeVisible();
  await expect(toastBox(app)).toHaveText(/./);
};
export const pressToastClose = (app: App): Promise<void> => toastBox(app).getByRole('button', { name: 'Dismiss', exact: true }).click();
export const pressToastButton = (app: App, name: string): Promise<void> => toastBox(app).getByRole('button', { name, exact: true }).click();
export const assertToastText = (app: App, words: string | RegExp): Promise<void> => assertSays(toastBox(app), words);

/** Presses the Refresh button of Health's first source. */
export const pressRefresh = (app: App): Promise<void> => app.page.locator('#view-health [data-key^="refresh:"]').first().click();

/** Asks the toast module for a toast as the page itself does; resolves with what the box held at once and after two frames (a live region is not born full). */
export const showToastAsPage = (app: App, result: { ok: boolean; message: string }): Promise<{ first: { words: string; hidden: boolean }; then: string }> =>
  app.page.evaluate(async (r) => {
    const m = await import('./toast.js' as string);
    const box = document.getElementById('palette-toast')!;
    m.toast(r);
    const first = { words: box.textContent ?? '', hidden: box.hidden === true };
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return { first, then: box.textContent ?? '' };
  }, result);

/** The actions the page sent to the demo, in order, without the reads (sessions.read, reviews.read …) the page makes by itself when a card opens. */
// What the person did: not what the page read by itself (a session's screen, the setup items the chip counts at the start).
export const sentActions = (app: App): Promise<Array<{ action: string; body: Record<string, unknown> }>> => app.demo.sent().then((all) => all.filter((s) => !s.action.endsWith('.read') && s.action !== 'setup.plan'));

/** A toast with no button of its own: shown without waiting for a frame. */
export const toastNow = (app: App, result: { ok: boolean; message: string }): Promise<void> =>
  app.page.evaluate(async (r) => {
    const m = await import('./toast.js' as string);
    m.toast(r);
  }, result);

/** The toast is as wide as a phone's screen allows, not the half left of its centre, and inside it. */
export async function assertToastWidth(app: App, screen: number): Promise<void> {
  const box = await toastBox(app).evaluate((t) => {
    const r = t.getBoundingClientRect();
    return { w: r.width, l: r.left, r: r.right };
  });
  expect(box.w, `the toast is ${box.w} px wide at ${screen}`).toBeGreaterThanOrEqual(320);
  expect(box.l >= 0 && box.r <= screen, 'inside the screen').toBe(true);
}

/** This page came from `pageVersion` files, and the server answers /api/version with `serverVersion` (the demo has neither); counts the questions the page asks. */
export const skew = (app: App, pageVersion: string, serverVersion: string, { pageCommit = '', serverCommit = null }: { pageCommit?: string; serverCommit?: string | null } = {}): Promise<void> =>
  app.page.evaluate(
    ([built, version, commit]) => {
      document.querySelector('meta[name="bulbboard-build"]')!.setAttribute('content', built!);
      const real = window.fetch;
      (window as any).versionCalls = 0;
      window.fetch = (url: any, init?: any) =>
        String(url).endsWith('/api/version')
          ? ((window as any).versionCalls++, Promise.resolve(new Response(JSON.stringify({ version, commit }), { status: 200, headers: { 'content-type': 'application/json' } })))
          : real(url, init);
    },
    [`${pageVersion} ${pageCommit}`.trim(), serverVersion, serverCommit] as [string, string, string | null],
  );
export const versionCalls = (app: App): Promise<number> => app.page.evaluate(() => (window as any).versionCalls);

/** A page that could not draw what the server sent: the next state has no repos. */
export async function makePageUnableToDraw(app: App): Promise<void> {
  await app.demo.tweakState((state: any) => void (state.repos = null));
  await app.demo.pollNow();
}

/** The server restarted under the page (a new start time): the page asks which build it is now. */
export async function restartServerUnderPage(app: App, times = 1): Promise<void> {
  await app.demo.untweak();
  await app.demo.tweakState((state: any, n: number) => void (state.updates.startedAt += n), times);
  await app.demo.pollNow();
}

/**
 * Runs `press` and resolves with the status the real server answered the action `action` with (sessions.stop, guide.tour …).
 * On the real server only: the demo answers in the browser and sends no request.
 */
export async function answeredWith(app: App, action: string, press: () => Promise<void>): Promise<number> {
  const [answer] = await Promise.all([app.page.waitForResponse((r) => new URL(r.url()).pathname === `/api/actions/${action}`), press()]);
  return answer.status();
}

/** The line of an orchestrator that is stopped or not started has no ⋯ menu, and offers Wake (or Start). */
export async function assertLineWithoutStop(app: App, button: string): Promise<void> {
  await expect(lineMore(app)).toHaveCount(0);
  await expect(orchestratorLine(app).getByRole('button', { name: new RegExp(`^${button}`) })).toHaveCount(1);
}

// ---------------------------------------------------------------------------------------------------------
// Keep awake (public/awake.js): its button at the foot of the rail, its dialog of three choices and its panel in Health.
// ---------------------------------------------------------------------------------------------------------

/** The Keep awake button: its name changes with what it says, so it is found in its own place. */
const awakeButton = (app: App): Locator => app.page.locator('#awake').getByRole('button');
const awakeDialog = (app: App): Locator => app.page.locator('#awake-dialog');

/** Opens the Keep awake dialog from its button, with Enter (as from the keyboard) or a click. */
export async function openAwake(app: App, how: 'enter' | 'click' = 'click'): Promise<void> {
  if (how === 'enter') {
    await awakeButton(app).focus();
    await app.page.keyboard.press('Enter');
  } else await awakeButton(app).click();
  await expect(awakeDialog(app)).toBeVisible();
}
/** Opens the same dialog from Change… in Health's Keep awake panel. */
export async function openAwakeFromHealth(app: App): Promise<void> {
  await app.page.locator('#awake-health').getByRole('button').click();
  await expect(awakeDialog(app)).toBeVisible();
}
export const pressAwakeKey = (app: App, key: string): Promise<void> => app.page.keyboard.press(key);
export const followAwakeLink = (app: App): Promise<void> => awakeDialog(app).locator('.awake-more').click();

/** The button: the word beside its lamp, the lamp's look and activity, and what it says it does now (its title). */
export async function assertAwakeButton(app: App, expected: { label?: string; state?: string; activity?: string; now?: string | RegExp; text?: RegExp }): Promise<void> {
  const button = awakeButton(app);
  if (expected.label !== undefined) await expect(button.locator('.awake-label')).toHaveText(expected.label);
  if (expected.state !== undefined) await expect(button.locator('.lamp')).toHaveAttribute('data-state', expected.state);
  if (expected.activity !== undefined) await expect(button.locator('.lamp')).toHaveAttribute('data-activity', expected.activity);
  if (expected.now !== undefined) await expect(button).toHaveAttribute('title', expected.now);
  if (expected.text !== undefined) await expect(button).toHaveText(expected.text);
}
/** The button opens a dialog, and says so. */
export const assertAwakeOpensDialog = (app: App): Promise<void> => expect(awakeButton(app)).toHaveAttribute('aria-haspopup', 'dialog');
/** The dialog's choices: value, words, picked. */
export const assertAwakeChoices = (app: App, choices: Array<[value: string, words: string, checked: boolean]>): Promise<void> =>
  expect.poll(() => awakeDialog(app).getByRole('radio').evaluateAll((rs) => rs.map((r) => [(r as HTMLInputElement).value, r.closest('label')?.textContent, (r as HTMLInputElement).checked]))).toEqual(choices);
export const assertAwakePicked = (app: App, value: string): Promise<void> => expect(awakeDialog(app).locator('input:checked')).toHaveValue(value);
export const assertAwakeFocusOnPicked = (app: App): Promise<void> => expect(awakeDialog(app).locator('input:checked')).toBeFocused();
/** The one sentence the dialog is described by. */
export async function assertAwakeExplained(app: App): Promise<void> {
  const id = await awakeDialog(app).getAttribute('aria-describedby');
  await expect(app.page.locator(`#${id}`)).toHaveText(/^[^.]+\.$/);
}
/** What the dialog says caffeinate does now. */
export const assertAwakeLive = (app: App, says: string | RegExp): Promise<void> => expect(awakeDialog(app).locator('.awake-live')).toHaveText(says);
export const assertAwakeSaveStatus = (app: App, says: string | RegExp): Promise<void> => expect(awakeDialog(app).locator('.settings-status')).toHaveText(says);
/**
 * Starts writing down every text the dialog's save status (a role="status" live region) is given, also one replaced in
 * the same task, which a screen reader may still be handed; `awakeSaveStatusSaid` reads them.
 */
export const recordAwakeSaveStatus = (app: App): Promise<void> =>
  awakeDialog(app)
    .locator('.settings-status')
    .evaluate((el) => {
      const said: string[] = [];
      (window as unknown as { awakeSaid: string[] }).awakeSaid = said;
      new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes) said.push(n.textContent ?? '');
      }).observe(el, { childList: true, characterData: true, subtree: true });
    });
export const awakeSaveStatusSaid = (app: App): Promise<string[]> => app.page.evaluate(() => [...(window as unknown as { awakeSaid: string[] }).awakeSaid]);
export const assertAwakeOpen = (app: App, open: boolean): Promise<void> => (open ? expect(awakeDialog(app)).toBeVisible() : expect(awakeDialog(app)).toBeHidden());
export const assertAwakeLinkToHealth = (app: App, shown: boolean): Promise<void> => expect(awakeDialog(app).locator('.awake-more')).toHaveCount(shown ? 1 : 0);
export const assertFocusOnAwakeButton = (app: App): Promise<void> => expect(awakeButton(app)).toBeFocused();
export const assertFocusOnAwakeChange = (app: App): Promise<void> => expect(app.page.locator('#awake-health').getByRole('button')).toBeFocused();
/** Health's Keep awake panel says this. */
export const assertAwakeHealth = (app: App, says: RegExp): Promise<void> => expect(app.page.locator('#awake-health')).toContainText(says);

// ---------------------------------------------------------------------------------------------------------
// The Mac app (public/macapp.js): the page reaches it through the script message handler "bulbboardApp"
// (mac/Bulbboard.swift), and the app asks the page for things with window.bulbboardIntent.
// ---------------------------------------------------------------------------------------------------------

/**
 * Puts a stand-in for the Mac app's bridge in the page before it loads: it answers as mac/Bulbboard.swift does (the
 * Quit answer `stop`, the app's login item `loginItem`, `approve` once it is asked to open at login) and keeps every
 * message in window.appMessages.
 */
export async function installAppBridge(app: App, { loginItem = 'enabled', approve = 'requiresApproval' } = {}): Promise<void> {
  await app.page.addInitScript(
    ([loginItem, approve]) => {
      const messages: Array<Record<string, unknown>> = [];
      (window as any).appMessages = messages;
      (window as any).webkit = {
        messageHandlers: {
          bulbboardApp: {
            postMessage: async (m: Record<string, unknown>) => {
              messages.push(m);
              if (m.kind === 'prefs') return { quit: 'stop', loginItem };
              if (m.kind === 'loginItem') return { ok: true, status: m.on ? approve : 'notRegistered' };
              return { ok: true };
            },
          },
        },
      };
    },
    [loginItem, approve] as const,
  );
}
/** What the page sent the app, of one kind. */
export const appMessages = (app: App, kind: string): Promise<Array<Record<string, unknown>>> =>
  app.page.evaluate((k) => ((window as any).appMessages as Array<Record<string, unknown>>).filter((m) => m.kind === k), kind);
/** The app asks the page for something, as the menu bar and a click on a notification do. */
export async function sendIntent(app: App, intent: Record<string, unknown>): Promise<void> {
  await expect.poll(() => app.page.evaluate(() => typeof (window as any).bulbboardIntent)).toBe('function');
  await app.page.evaluate((i) => (window as any).bulbboardIntent(i), intent);
}
