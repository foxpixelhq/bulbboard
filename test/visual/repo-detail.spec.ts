// An open repo in Repos, the expanded body (public/app.js repoBody): joined to its row by a rule down its left
// edge, one list of sessions grouped by folder with the stopped ones behind "N stopped", what a session runs in
// one clipped line, the repo's facts quiet and "Hide this repo" at the foot. Shown with no session, one, four
// (in worktrees), twelve (seven of them stopped) and with long names and unbroken strings, at the phone and
// desktop widths in both themes, each held to the layout rules and axe; Chromium keeps a picture of the
// states a person judges by. Its own spec:
//   npx playwright test test/visual/repo-detail.spec.ts

import { type Locator, type Page, expect, test } from '@playwright/test';
import { DEMO_HOME, demoSession } from '../../src/demo.ts';
import type { SessionView } from '../../src/state.ts';
import { type Fixture, NOW, fixture } from './fixtures.ts';
import { WIDTHS, type Width, openPage, settle } from './harness.ts';
import { checkRules } from './check.ts';

const MIN = 60_000;
const REPO_NAME = 'storefront';
const REPO = `${DEMO_HOME}/code/${REPO_NAME}`;
const TREES = `${REPO}/.claude/worktrees`;

const context = (tokens: number, model: string, effort: string | null) => ({ tokens, model: `claude-${model}`, effort, at: NOW - 2 * MIN });
const live = (name: string, extra: Partial<SessionView> = {}): SessionView =>
  demoSession(NOW, { name, cwd: REPO, status: 'busy', state: 'running', activity: 'busy', startedAt: NOW - 50 * MIN, context: context(150_000, 'opus-5-5', 'high'), ...extra });
const stopped = (name: string, extra: Partial<SessionView> = {}): SessionView =>
  demoSession(NOW, { name, cwd: REPO, status: 'done', live: false, activity: 'stopped', pid: null, startedAt: NOW - 30 * 60 * MIN, context: context(300_000, 'sonnet-5-5', null), ...extra });
const shell = (command: string, at = 5 * MIN) => ({ taskId: `sh-${command.length}`, toolUseId: `tu-${command.length}`, command, startedAt: NOW - at });
const agent = (type: string, description: string, tokens: number) => ({ id: `ag-${type}`, type, description, startedAt: NOW - 3 * MIN, tokens });

/** The sessions of storefront in each state this spec shows. */
const STATES = {
  none: (): SessionView[] => [],
  one: (): SessionView[] => [live('storefront-checkout')],
  four: (): SessionView[] => [
    live('storefront-review', { work: { agents: [agent('Plan', 'Plan the review', 800)], shells: [] } }),
    live('checkout-address', { cwd: `${TREES}/checkout-address`, branch: 'worktree-checkout-address', work: { agents: [], shells: [shell('npm run gate -- --base main > $CLAUDE_JOB_DIR/tmp/gate.log 2>&1; echo exit $?; tail -8 $CLAUDE_JOB_DIR/tmp/gate.log | cut -c1-200')] } }),
    live('checkout-payment', { cwd: `${TREES}/checkout-payment`, branch: 'checkout-v2-payment', activity: 'idle', status: 'idle', state: 'done' }),
    live('cart-rounding', { cwd: `${TREES}/cart-rounding`, branch: 'worktree-cart-rounding', context: null }),
  ],
  twelve: (): SessionView[] => [
    live('storefront-review'),
    live('checkout-address', { cwd: `${TREES}/checkout-address`, branch: 'worktree-checkout-address' }),
    live('checkout-payment', { cwd: `${TREES}/checkout-payment`, branch: 'checkout-v2-payment', activity: 'idle', status: 'idle', state: 'done' }),
    live('cart-rounding', { cwd: `${TREES}/cart-rounding`, branch: 'worktree-cart-rounding' }),
    live('cart-totals', { cwd: `${TREES}/cart-rounding`, branch: 'worktree-cart-rounding', activity: 'idle', status: 'idle', state: 'done' }),
    ...Array.from({ length: 7 }, (_, i) => stopped(`old-spike-${i + 1}`, { cwd: i % 2 ? `${TREES}/spike-${i}` : REPO })),
  ],
  long: (): SessionView[] => [
    live('a'.repeat(90), { work: { agents: [agent('general-purpose', 'Find every caller of the refund path across the checkout, cart and payments modules and list the ones that never check the result', 364_600)], shells: [shell(`J=${'/very/long/unbroken/path'.repeat(12)} && npm run gate ${'--flag-'.repeat(30)}`)] } }),
    live('checkout-address', { cwd: `${TREES}/${'w'.repeat(80)}`, branch: `feature/${'b'.repeat(70)}`, context: context(150_000, 'm'.repeat(60), 'high') }),
    stopped('s'.repeat(70), { cwd: `${TREES}/${'t'.repeat(60)}` }),
  ],
} as const;
type State = keyof typeof STATES;

function withSessions(name: State): Fixture {
  const f = fixture('typical');
  f.state.repos.find((r) => r.name === REPO_NAME)!.sessions = STATES[name]();
  return f;
}

async function openRepo(page: Page, name: State, width: Width, scheme: 'light' | 'dark'): Promise<Locator> {
  await page.setViewportSize(WIDTHS[width]);
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await openPage(page, { fixture: withSessions(name), view: 'board' });
  await page.locator('.repo summary', { hasText: REPO_NAME }).first().click();
  const repo = page.locator('.repo', { has: page.locator(`summary[data-key="repo:${REPO}"]`) });
  await expect(repo.locator('.repo-body')).toBeVisible();
  await settle(page);
  return repo;
}

/** WCAG's relative luminance and contrast of two `rgb(r, g, b)` colours. */
function contrast(a: string, b: string): number {
  const luminance = (css: string) => {
    const [r, g, bl] = (css.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).map((v) => {
      const c = v! / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

// The pictures are kept for the states a person judges the design by, in Chromium; every state is held to the rules.
const kept = (project: string, state: State) => project === 'chromium' && (state === 'four' || state === 'twelve' || state === 'long');

for (const width of ['desktop', 'phone'] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    for (const state of Object.keys(STATES) as State[]) {
      test(`${width} (${WIDTHS[width].width} px), ${scheme}: the open repo with ${state === 'none' ? 'no session' : `the ${state} state`}`, async ({ page }, info) => {
        const repo = await openRepo(page, state, width, scheme);
        // Joined to its row: the rule runs the height of the open repo, in the palette's own ring colour.
        const rule = await repo.locator(':scope > details').evaluate((el) => {
          const style = getComputedStyle(el, '::before');
          return { width: style.width, content: style.content, color: style.backgroundColor };
        });
        expect(rule.content).not.toBe('none');
        // WCAG 2.2 1.4.11: a graphic that tells what belongs together is 3:1 against both what it sits on and what is beside it.
        const surfaces = await repo.locator('.repo-body').evaluate((el) => ({ body: getComputedStyle(el).backgroundColor, page: getComputedStyle(document.body).backgroundColor }));
        expect(contrast(rule.color, surfaces.body), `the rule on the body, ${scheme}`).toBeGreaterThanOrEqual(3);
        expect(contrast(rule.color, surfaces.page), `the rule on the page, ${scheme}`).toBeGreaterThanOrEqual(3);
        expect(parseFloat(rule.width), 'a rule of 2 to 3 px').toBeGreaterThanOrEqual(2);
        expect(parseFloat(rule.width)).toBeLessThanOrEqual(3);
        await expect(repo.getByRole('group', { name: REPO_NAME, exact: true })).toBeVisible();
        // No page-wide sideways scroll, at 320 px included, however long the names.
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no horizontal page scroll').toBe(true);
        // Each live row's context column, "45k · Opus 5.5 · high effort" under a bar, stays inside its row, at 320 px too, and a session with no reply yet has a dash.
        const contexts = await repo.locator('li.session-row[data-live] .session-context').evaluateAll((els) =>
          els.map((el) => {
            // What spills out of a row makes its scrollWidth larger than its width, however the line is clipped.
            const row = el.closest('li')!;
            const line = el.querySelector('small')!;
            return { text: line.textContent ?? '', known: el.querySelector('.context-track') !== null, inside: row.scrollWidth <= row.clientWidth, clipped: line.scrollWidth > line.clientWidth };
          }),
        );
        for (const context of contexts) {
          expect(context.inside, `"${context.text}" inside its row`).toBe(true);
          // Only the made-up 60-character model of the long state may be cut: the usual line shows whole.
          if (state !== 'long') expect(context.clipped, `"${context.text}" not cut`).toBe(false);
          if (context.known) expect(context.text).toMatch(/^\d+k( · .+)?$/);
          else expect(context.text).toMatch(/^–/);
        }
        if (contexts.length) expect(contexts.filter((c) => c.known).length, 'the sessions that have replied show their context').toBeGreaterThan(0);
        await checkRules(page, { state, view: 'board, open repo', width });
        // A picture of an element taller than the window is taken in pieces, with the sticky bars in each: a window as tall as the element.
        if (kept(info.project.name, state)) {
          await page.setViewportSize({ width: WIDTHS[width].width, height: 3200 });
          await settle(page);
          await expect.soft(repo).toHaveScreenshot(`repo-detail-${state}-${width}-${scheme}.png`);
        }
      });
    }
  }
}

// Every disclosure open: "N stopped", and the detail of every session, so what is behind them is held to the rules too.
for (const width of ['desktop', 'phone'] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    for (const state of ['twelve', 'long'] as const) {
      test(`${width} (${WIDTHS[width].width} px), ${scheme}: the ${state} state with every disclosure open`, async ({ page }) => {
        const repo = await openRepo(page, state, width, scheme);
        for (const summary of await repo.locator('details.stopped-sessions > summary').all()) await summary.click();
        for (const toggle of await repo.getByRole('button', { name: /^Details for / }).all()) await toggle.click();
        await expect(repo.getByRole('button', { name: /^Details for /, expanded: false })).toHaveCount(0);
        await settle(page);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no horizontal page scroll').toBe(true);
        await checkRules(page, { state, view: 'board, open repo with every disclosure open', width });
      });
    }
  }
}
