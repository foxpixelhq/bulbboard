// The Team page (was test/team-page.test.ts): on the demo build, in the rail after Health, one line and one link,
// a preview that is decoration only; on the real server, since it saves a setting, "Hide Team offers" taking all
// of it away and back.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { teamActions } from './actions/team.ts';
import { demoTest as test, expect, ownServerTest } from './fixtures.ts';
import { assertRailOrder, assertSetting, assertShowsView, openPage, openSettings } from './global.ts';

test.describe('the Team page', () => {
  test('is in the rail after Health, with no count and no dot, opens at #/team, says what Team is in one line with one link to bulbboard.com in a new tab, and keeps its blurred preview away from assistive technology, the keyboard and the mouse, with made-up names only', async ({ app }) => {
    // Three tests' journeys in one (merged within this spec): three tests' time.
    test.setTimeout(test.info().timeout * 3);
    const team = teamActions(app);
    await openPage(app, 'repos');
    await assertRailOrder(app, 'health', 'team');
    await team.assertRailEntry();
    await team.openFromRail();
    await assertShowsView(app, 'team');
    await team.assertOffer();
    await team.assertPreviewIsDecoration();
  });
});

// A server of its own: the setting it saves would hide Team from the other tests of a shared one.
ownServerTest('Team goes completely when Hide Team offers is saved, and comes back when it is turned off', async ({ app, server }) => {
  const team = teamActions(app);
  const saved = () => JSON.parse(readFileSync(path.join(server.appDir, 'settings.json'), 'utf8')).hideTeamOffers;
  await openPage(app, 'repos');
  await openSettings(app);
  await assertSetting(app, 'you', 'Hide Team offers', 'off');
  expect(await team.hideTeamOffers(true), 'the server saved it').toBe(200);
  expect(saved(), 'in the settings file').toBe('on');
  await team.assertGone();
  expect(await team.hideTeamOffers(false)).toBe(200);
  expect(saved(), 'the settings file no longer hides it').not.toBe('on');
  await team.assertBack();
});
