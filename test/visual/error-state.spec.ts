// Errors and states that carry information are read in full: a failed Answer in the
// Now call slot (the error under the call's repo and task, wrapped), "Claude Code cannot be started: …"
// in the same slot (wrapped, not one cut line), and the rail's orchestrator at the plan limit (its state
// on a line of its own). Each at the three widths in both themes, held to the layout rules and axe; Chromium
// keeps a picture of each at 320 and 1440 px. The behaviour is in now.spec.ts and rail.spec.ts (test/e2e).

import { type Page, expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, type Width, openPage, settle } from './harness.ts';
import { checkRules } from './check.ts';

const ANSWER_ERROR =
  'Could not open the terminal: Terminal.app did not answer within 20 s (osascript exited with 1: execution error: Not authorized to send Apple events to Terminal. (-1743))';
const CANNOT_START = 'Claude Code cannot be started: spawn /Users/ada/.local/share/claude/versions/2.1.0/claude ENOENT. It may be updating itself; Bulbboard tries again by itself.';

/** The typical state, its oldest call's Answer made to fail. */
function failedAnswer() {
  return { fixture: fixture('typical'), fails: { 'terminals.open': ANSWER_ERROR } };
}

/** The typical state with no call and Claude Code missing. */
function cannotStart() {
  const data = fixture('typical');
  data.state.needsYou = data.state.needsYou.filter((n) => n.kind !== 'waiting');
  for (const s of [...data.state.repos.flatMap((r) => r.sessions), ...data.state.outsideSessions]) {
    if (s.activity === 'waiting') Object.assign(s, { status: 'idle', state: 'done', activity: 'idle', waitingFor: null });
  }
  data.state.sources.sessions.error = CANNOT_START;
  return { fixture: data };
}

/** The typical state with the orchestrator stopped at the plan limit. */
function orchestratorLimited() {
  const data = fixture('typical');
  const orch = data.state.orchestrator.session!;
  const now = data.state.generatedAt;
  data.state.orchestrator.session = { ...orch, live: true, status: 'limited', state: 'blocked', activity: 'limited', limit: { text: "You've hit your 5-hour limit", window: 'five_hour', resetsAt: now + 2 * 3_600_000, at: now - 60_000 } };
  return { fixture: data };
}

const kept = (project: string, width: Width) => project === 'chromium' && width !== 'tablet';

for (const width of Object.keys(WIDTHS) as Width[]) {
  for (const scheme of ['light', 'dark'] as const) {
    const prepare = async (page: Page, backend: Parameters<typeof openPage>[1]) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await openPage(page, backend);
    };

    test(`${width} (${WIDTHS[width].width} px), ${scheme}: a failed Answer in the Now call`, async ({ page }, info) => {
      await prepare(page, failedAnswer());
      await page.locator('#now-call .now-answer').click();
      await expect(page.locator('#now-call .now-fail')).toBeVisible();
      await settle(page);
      await expect(page.locator('#now-call .now-fail')).toHaveText(ANSWER_ERROR);
      // The end of the real error ("Not authorized to send Apple events") is on the screen, not clamped away.
      expect(await page.locator('#now-call .now-fail').evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true);
      await checkRules(page, { state: 'typical', view: 'Now call, Answer failed', width });
      if (kept(info.project.name, width)) await expect.soft(page.locator('#now-call')).toHaveScreenshot(`now-call-answer-failed-${width}-${scheme}.png`);
    });

    test(`${width} (${WIDTHS[width].width} px), ${scheme}: Claude Code cannot be started`, async ({ page }, info) => {
      await prepare(page, cannotStart());
      await expect(page.locator('#now-call .now-problem')).toBeVisible();
      await settle(page);
      await checkRules(page, { state: 'typical', view: 'Now call, Claude Code cannot be started', width });
      if (kept(info.project.name, width)) await expect.soft(page.locator('#now-call')).toHaveScreenshot(`now-call-cannot-start-${width}-${scheme}.png`);
    });

    // The rail shows from 1200 px; narrower, the orchestrator has its band in Now (the orch-board spec).
    if (width === 'desktop') {
      test(`${width} (${WIDTHS[width].width} px), ${scheme}: the rail's orchestrator at the plan limit`, async ({ page }, info) => {
        await prepare(page, orchestratorLimited());
        await expect(page.locator('#rail-orch .rail-orch-state')).toContainText('At the plan limit, resets');
        await settle(page);
        await checkRules(page, { state: 'typical', view: 'rail orchestrator at the plan limit', width });
        if (kept(info.project.name, width)) await expect.soft(page.locator('#rail-orch')).toHaveScreenshot(`rail-orch-limited-${width}-${scheme}.png`);
      });
    }
  }
}
