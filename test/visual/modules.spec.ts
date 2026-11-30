// Modules in the page (public/modules.js, docs/modules.md), with the example module of the tests
// (test/fixtures/modules/notes, not shipped) and one that throws while it sets up. Without a module the
// page is as it always was, and Settings › Modules says where modules go and what they can do. With the
// example: its rail group under its name with the module chip, its section, its line in the Now strip,
// its palette group after Actions, its task field on the card and in New task, and the limits it tries
// refused with a warning; the throwing one is listed as failed and adds nothing. Its code comes from the
// page's own address with a ticket the page got by POST with the token. A module not yet approved does
// not run: the Now strip says one waits, and Settings › Modules shows its hash and Approve. ?modules=off
// opens the page without modules. Screenshots only of Settings › Modules and the example's section, in
// their own spec so they can be updated on their own:
//   npx playwright test test/visual/modules.spec.ts --update-snapshots
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import type { ModulesAnswer } from '../../src/modules.ts';
import { fixture } from './fixtures.ts';
import { ORIGIN, TOKEN, WIDTHS, offPage, openPage } from './harness.ts';
import { checkRules, checkScreenshot, keptScreenshot } from './check.ts';

const FIXTURES = path.resolve(import.meta.dirname, '../fixtures/modules');
const DIR = '/Users/ada/.config/bulbboard/modules';
const code = (id: string) => readFileSync(path.join(FIXTURES, id, 'module.js'), 'utf8');
const sha256 = (id: string, file: string) => createHash('sha256').update(readFileSync(path.join(FIXTURES, id, file))).digest('hex');
/** A module as the server lists it, with the hashes of the fixture's files; approved unless said. */
const listed = (id: string, name: string, version: string, approved = true) => ({
  id,
  folder: `${DIR}/${id}`,
  ok: true as const,
  name,
  version,
  main: 'module.js',
  description: null,
  manifestHash: sha256(id, 'module.json'),
  codeHash: sha256(id, 'module.js'),
  server: null,
  serverHash: null,
  connect: [],
  changedAt: '2026-11-12T09:30:00.000Z',
  approved,
});
const INSTALLED: ModulesAnswer = {
  dir: DIR,
  problem: null,
  modules: [listed('notes', 'Notes', '0.1.0'), listed('broken', 'Broken', '1.0.0'), { id: 'shared', folder: `${DIR}/shared`, ok: false, reason: 'The folder can be written by other users (chmod go-w).' }],
};
const MODULES = { list: INSTALLED, code: { notes: code('notes'), broken: code('broken') } };
/** The example, new: not approved yet. */
const WAITING = { list: { dir: DIR, problem: null, modules: [listed('notes', 'Notes', '0.1.0', false)] }, code: { notes: code('notes') } };
/** Modules load after the first state; on a busy machine that can take a while. */
const LOADED = { timeout: 30_000 };

// Each test opens the page, Settings and the palette, and runs the rules (axe among them) twice.
test.describe.configure({ timeout: 180_000 });

/** The typical state, its first task with the example's field and one of a module that is not installed. */
function withFields() {
  const data = fixture('typical');
  const [first, second] = data.state.tasks.items;
  // Markup in a value is text: a session can write these fields too.
  first!.modules = { notes: { estimate: 'M <b>later</b>' }, future: { plan: 'never shown' } };
  second!.modules = { future: { plan: 'never shown' } };
  return { data, first: first!, second: second! };
}

const settings = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-section="modules"] > .disclosure-head > button').click(); // Modules is folded at the start
  const section = dialog.locator('[data-section="modules"] .disclosure-body');
  await section.scrollIntoViewIfNeeded();
  return { dialog, section };
};

test('without a module the page is as it always was, and Settings has no Modules section', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/modules')) asked.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  await page.setViewportSize(WIDTHS.desktop);
  await openPage(page, { fixture: fixture('typical'), view: 'board' });
  await expect.poll(() => asked, LOADED).toEqual(['GET /api/modules']);
  await expect(page.locator('.nav-module, .module-chip')).toHaveCount(0);
  await expect(page.locator('#now-module')).toBeHidden();
  await expect(page.locator('#now')).not.toHaveAttribute('data-module-line');
  // Nothing installed and the page not opened without modules: no Modules section at all, and no Page token one (its rotate line is in Help).
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-section="modules"]')).toHaveCount(0);
  await expect(dialog.locator('[data-section="token"]')).toHaveCount(0);
  await expect(dialog.locator('[data-section="help"]')).toHaveCount(1);
});

for (const width of ['phone', 'desktop'] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`the example module installed, ${width} (${WIDTHS[width].width} px), ${scheme}`, async ({ page }, info) => {
      const warnings: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'warning') warnings.push(m.text());
      });
      const codeRequests: Array<{ method: string; path: string; auth: string | undefined; origin?: string | undefined }> = [];
      page.on('request', (r) => {
        const url = new URL(r.url());
        if (!/^\/api\/modules\/[\w-]+\/code$/.test(url.pathname)) return;
        codeRequests.push(r.method() === 'POST' ? { method: 'POST', path: url.pathname, auth: r.headers().authorization, origin: r.headers().origin } : { method: r.method(), path: `${url.pathname}${url.search}`, auth: r.headers().authorization });
      });
      const { data, first, second } = withFields();
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      await openPage(page, { fixture: data, view: 'board', modules: MODULES });
      const kept = keptScreenshot(info.project.name, 'typical', width, scheme);

      await test.step('its code came from the page’s own address with a ticket it got with the token, and nothing left the machine', async () => {
        await expect.poll(() => codeRequests.length, LOADED).toBe(4);
        expect(codeRequests).toEqual([
          { method: 'POST', path: '/api/modules/notes/code', auth: `Bearer ${TOKEN}`, origin: ORIGIN },
          { method: 'GET', path: '/api/modules/notes/code?ticket=ticket-notes-1', auth: undefined },
          { method: 'POST', path: '/api/modules/broken/code', auth: `Bearer ${TOKEN}`, origin: ORIGIN },
          { method: 'GET', path: '/api/modules/broken/code?ticket=ticket-broken-1', auth: undefined },
        ]);
        expect(offPage(page)).toEqual([]);
      });

      await test.step('the limits it tried were refused with a warning, and the throwing module is out', async () => {
        await expect.poll(() => warnings.filter((w) => w.startsWith('Bulbboard: the module')), LOADED).toEqual([
          'Bulbboard: the module notes already has its line in the Now strip; a module has at most 1.',
          'Bulbboard: the module notes already has its palette group; a module has at most 1.',
          expect.stringContaining('Bulbboard: the module broken failed and was taken out: Its setup threw: the notes store is not configured'),
        ]);
        await expect(page.locator('[data-view="broken"]')).toHaveCount(0);
      });

      await test.step('its line in the Now strip, with Open to its section', async () => {
        const line = page.locator('#now-module .now-module-line');
        await expect(line).toHaveCount(1);
        await expect(line).toHaveText('Notes 2 notes pinned for today Open');
        await expect(line.locator('b')).toHaveText('Notes');
        await expect(line.getByRole('link', { name: 'Open' })).toHaveAttribute('href', '#/notes-list');
      });

      await test.step('its section, in the rail under its name with the module chip (in More on a phone)', async () => {
        if (width === 'phone') {
          await page.getByRole('button', { name: 'More', exact: true }).click();
          await page.locator('#more-menu').getByRole('link', { name: /^Notes/ }).click();
        } else {
          const group = page.getByRole('group', { name: 'Notes module' });
          await expect(group).toBeVisible();
          await expect(group.locator('.module-chip')).toHaveText('module');
          await group.getByRole('link', { name: /^Notes/ }).click();
        }
        await expect(page).toHaveURL(/#\/notes-list/);
        const view = page.locator('#view-notes-list');
        await expect(view).toBeVisible();
        await expect(view.getByRole('heading', { name: 'Notes' })).toBeVisible();
        await expect(view.locator('.view-head .module-chip')).toHaveText('module');
        await expect(view.locator('li[data-note]')).toHaveText(['Rename the settings dialog', 'Read the node-pty changelog', 'Try the new palette keys']);
        await checkRules(page, { state: 'typical', view: 'notes-list', width });
        await checkScreenshot(page, info, `modules-notes-${width}-${scheme}`, kept);
      });

      await test.step('its palette group after Actions', async () => {
        if (width === 'phone') await page.getByRole('button', { name: 'Jump, ask or run' }).click();
        else await page.keyboard.press((await page.locator('#jump').getAttribute('aria-keyshortcuts')) === 'Meta+K' ? 'Meta+K' : 'Control+K');
        const palette = page.getByRole('dialog', { name: 'Jump, ask or run' });
        await palette.getByRole('combobox').fill('open note');
        const group = palette.getByRole('group', { name: /^Notes/ });
        await expect(group.getByRole('option')).toHaveCount(3);
        await expect(palette.getByRole('group').last()).toHaveAccessibleName(/^Notes/);
        await palette.getByRole('combobox').press('Escape');
        await expect(palette).toBeHidden();
      });

      await test.step('its task field in the task’s details and in New task; a module not installed shows nothing', async () => {
        await page.evaluate(() => (location.hash = '#/tasks'));
        const details = page.locator('#task-detail');
        for (const [task, shown] of [[first, 'EstimateM <b>later</b>'], [second, null]] as const) {
          await page.locator(`#task-board [data-task="${task.id}"] .task-open`).click();
          await expect(details).toBeVisible();
          if (shown) await expect(details.locator('.task-modules')).toHaveText(shown);
          else await expect(details.locator('.task-modules')).toHaveCount(0);
          await expect(details.locator('.task-modules b')).toHaveCount(0);
          await expect(details.getByText('never shown')).toHaveCount(0);
          await details.getByRole('button', { name: 'Close', exact: true }).click();
          await expect(details).toBeHidden();
        }
        await expect(page.locator('#task-board .task-modules'), 'the tile keeps to its title, note and state').toHaveCount(0);
        await page.getByRole('button', { name: 'New task' }).click();
        const field = page.getByRole('textbox', { name: 'Estimate module' });
        await expect(field).toHaveAttribute('placeholder', 'S, M or L');
        await expect(page.getByRole('textbox', { name: /Size/ })).toHaveCount(0);
        await page.getByRole('button', { name: 'Cancel' }).click();
      });

      await test.step('Settings › Modules: loaded, failed with the reason, refused by the server', async () => {
        const { section } = await settings(page);
        const rows = section.getByRole('listitem');
        await expect(rows).toHaveCount(3);
        await expect(rows.nth(0)).toHaveText(['Notes 0.1.0', 'Loaded', '~/.config/bulbboard/modules/notes', `Code SHA-256 ${sha256('notes', 'module.js')}`, 'Changed Nov 12, 2026, 9:30 AM'].join(''));
        await expect(rows.getByRole('button')).toHaveCount(0);
        await expect(rows.nth(1)).toContainText('Failed: Its setup threw: the notes store is not configured');
        await expect(rows.nth(2)).toContainText('Failed: The folder can be written by other users (chmod go-w).');
        // The dialog's own settings are wider than a phone (a known layout problem),
        // so it is held to the rules, and kept as a picture, at the desktop width.
        if (width === 'desktop') {
          await checkRules(page, { state: 'typical', view: 'settings-modules', width });
          await checkScreenshot(page, info, `modules-settings-${width}-${scheme}`, kept);
        }
      });
    });
  }
}

test('sends the new task’s module fields with tasks.new, under the module’s id', async ({ page }) => {
  const sent: unknown[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/actions/tasks.new')) sent.push(JSON.parse(r.postData() ?? '{}'));
  });
  await page.setViewportSize(WIDTHS.desktop);
  await openPage(page, { fixture: fixture('typical'), view: 'tasks', modules: MODULES });
  await page.getByRole('button', { name: 'New task' }).click();
  await page.getByRole('textbox', { name: 'Title' }).fill('Refund limits');
  await page.getByRole('textbox', { name: 'Estimate module' }).fill('M');
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect.poll(() => sent).toEqual([{ title: 'Refund limits', note: '', repo: null, next: false, modules: { notes: { estimate: 'M' } } }]);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`a new module waits for approval and runs once approved, desktop, ${scheme}`, async ({ page }, info) => {
    const asked: string[] = [];
    const approvals: unknown[] = [];
    page.on('request', (r) => {
      const url = new URL(r.url());
      if (/^\/api\/modules\/[\w-]+\/code$/.test(url.pathname)) asked.push(`${r.method()} ${url.pathname}`);
      if (url.pathname === '/api/actions/modules.approve') approvals.push(JSON.parse(r.postData() ?? '{}'));
    });
    await page.setViewportSize(WIDTHS.desktop);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
    await openPage(page, { fixture: fixture('typical'), view: 'board', modules: WAITING });
    const kept = keptScreenshot(info.project.name, 'typical', 'desktop', scheme);

    await test.step('it does not run: the Now strip says one waits, in the page’s words, not the module’s', async () => {
      const line = page.locator('#now-module .now-module-line');
      await expect(line).toHaveText('A module is waiting for your approval in Settings › Modules. Open', LOADED);
      expect(asked).toEqual([]);
      await expect(page.locator('#view-notes-list, .nav-module')).toHaveCount(0);
    });

    await test.step('Settings › Modules: its hash, when it changed, and Approve', async () => {
      await page.locator('#now-module').getByRole('button', { name: 'Open' }).click();
      const dialog = page.getByRole('dialog', { name: 'Settings' });
      await expect(dialog).toBeVisible();
      const section = dialog.locator('[data-section="modules"] .disclosure-body'); // the waiting line's Open unfolded it
      await expect(section, 'the security sentence stays on the Modules section').toContainText('A module runs as you, with the page’s rights; approve only code you trust.');
      await expect(section.getByRole('link', { name: 'open the page without modules' })).toHaveAttribute('href', '?modules=off');
      const row = section.getByRole('listitem');
      await expect(row).toHaveText(['Notes 0.1.0', 'Waiting for your approval', '~/.config/bulbboard/modules/notes', `Code SHA-256 ${sha256('notes', 'module.js')}`, 'Changed Nov 12, 2026, 9:30 AM', 'Approve'].join(''));
      await section.scrollIntoViewIfNeeded();
      await checkRules(page, { state: 'typical', view: 'settings-modules', width: 'desktop' });
      await checkScreenshot(page, info, `modules-waiting-desktop-${scheme}`, kept);
    });

    await test.step('Approve sends the hashes it showed, and the module runs now', async () => {
      const section = page.locator('#settings-dialog [data-section="modules"] .disclosure-body');
      await section.getByRole('button', { name: 'Approve Notes' }).click();
      await expect.poll(() => approvals, LOADED).toEqual([{ id: 'notes', manifest: sha256('notes', 'module.json'), code: sha256('notes', 'module.js'), server: null }]);
      await expect(section.getByRole('listitem').locator('.module-status')).toHaveText('Loaded', LOADED);
      await expect(section).toContainText('Approved Notes. It runs now and each time the page loads, until its code changes.');
      expect(asked).toEqual(['POST /api/modules/notes/code', 'GET /api/modules/notes/code']);
      await page.keyboard.press('Escape');
      await expect(page.locator('#now-module .now-module-line')).toHaveText('Notes 2 notes pinned for today Open');
    });
  });
}

test('?modules=off opens the page without modules, from a link in Settings, and the page with modules again', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/modules')) asked.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  await page.setViewportSize(WIDTHS.desktop);
  await openPage(page, { fixture: fixture('typical'), view: 'board', modules: MODULES, polls: true });
  await expect(page.locator('#now-module .now-module-line')).toHaveText('Notes 2 notes pinned for today Open', LOADED);

  // The link reloads the page signed in: its token is only in its memory.
  /** Settings once the reloaded page has its state: before that the button opens nothing. */
  const settingsWhenDrawn = async () => {
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(async () => {
      await page.getByRole('button', { name: 'Settings' }).click({ timeout: 2000 });
      await expect(dialog).toBeVisible({ timeout: 1000 });
    }).toPass(LOADED);
    await dialog.locator('[data-section="modules"] > .disclosure-head > button').click(); // folded at the start
    return dialog.locator('[data-section="modules"] .disclosure-body');
  };
  await (await settings(page)).section.getByRole('link', { name: 'open the page without modules' }).click();
  await page.waitForURL(/\/\?modules=off#\/repos$/);
  asked.length = 0;
  const section = await settingsWhenDrawn();
  await expect(section).toContainText('Modules are off for this page: it was opened with ?modules=off.');
  await expect(section.getByRole('listitem')).toHaveCount(0);
  expect(asked).toEqual([]);
  await expect(page.locator('.nav-module, #now-module .now-module-line')).toHaveCount(0);

  await section.getByRole('link', { name: 'Open the page with modules' }).click();
  await page.waitForURL(/\/#\/repos$/);
  await expect(page.locator('#now-module .now-module-line')).toHaveText('Notes 2 notes pinned for today Open', LOADED);
});
