// The Team slot (public/team.js, docs/modules.md): with no Team module the page has a placeholder section
// "Team"; a module whose id is `team` and that adds a section `team` replaces it, and it comes back when the
// module's section is taken out; the setting "Hide Team offers" takes the placeholder out and back. In Node,
// over registries of their own: the drawing of the placeholder is in test/e2e/team.spec.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SETTINGS } from '../src/settings.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { createSections } from '../public/sections.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { createModuleHost } from '../public/modules.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { createPaletteModules } from '../public/palette.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { teamOffers, teamPlaceholder, TEAM_URL } from '../public/team.js';

const entry = (id: string) => ({ id, folder: `/home/me/.config/bulbboard/modules/${id}`, ok: true, approved: true, name: 'Team', version: '1.0.0' });
const ids = (sections: any) => sections.list().map((s: any) => s.id);

function page() {
  const sections = createSections();
  const host = createModuleHost({ sections, palette: createPaletteModules(), warn: () => {}, later: (fn: () => void) => fn() });
  const slot = teamOffers(sections);
  return { sections, host, slot };
}

describe('the Team placeholder section', () => {
  it('is one section, Team, after Health and before Agents, with no key, no badge and no module', () => {
    const { sections, slot } = page();
    sections.register({ id: 'health', name: 'Health', order: 50, render() {} });
    sections.register({ id: 'agents', name: 'Agents', render() {} });
    slot(false);
    assert.deepEqual(ids(sections), ['health', 'team', 'agents']);
    const team = sections.get('team');
    assert.deepEqual([team.name, team.key, team.badge, team.module, team.placeholder], ['Team', null, null, null, true]);
    assert.equal(team.count({}), null, 'nothing next to its name');
  });

  it('links only to https://bulbboard.com', () => {
    assert.equal(TEAM_URL, 'https://bulbboard.com');
    const source = readFileSync(new URL('../public/team.js', import.meta.url), 'utf8');
    const urls = source.match(/https?:\/\/[^\s'")]+/g)?.filter((u) => !u.includes('claude')) ?? [];
    assert.deepEqual([...new Set(urls)], ['https://bulbboard.com']);
  });

  it('can be offered twice over without a second section', () => {
    const { sections, slot } = page();
    slot(false);
    slot(false);
    assert.deepEqual(ids(sections), ['team']);
    assert.ok(teamPlaceholder().render, 'and draws itself');
  });
});

describe('a Team module', () => {
  it('replaces the placeholder with its own section, and the placeholder comes back when the module goes', async () => {
    const { sections, host, slot } = page();
    slot(false);
    let removeIt = () => {};
    await host.load(entry('team'), (sb: any) => {
      removeIt = sb.addSection({ id: 'team', name: 'Team', render() {} });
    });
    assert.deepEqual(ids(sections), ['team']);
    assert.equal(sections.get('team').module, 'team', 'the module’s section, not the placeholder');
    assert.equal(sections.get('team').placeholder, false);
    removeIt();
    assert.equal(sections.get('team').placeholder, true, 'the placeholder is back');
  });

  it('is not shadowed by the placeholder when the module comes first, and hiding offers leaves the module alone', async () => {
    const { sections, host, slot } = page();
    await host.load(entry('team'), (sb: any) => sb.addSection({ id: 'team', name: 'Team', render() {} }));
    slot(false);
    assert.equal(sections.get('team').module, 'team');
    slot(true);
    assert.equal(sections.get('team').module, 'team', 'Hide Team offers hides an offer, not a module you installed');
  });
});

describe('the setting Hide Team offers', () => {
  it('is off by default, a choice of off and on, applied now', () => {
    const spec = SETTINGS.hideTeamOffers;
    assert.equal(spec.default, 'off');
    assert.deepEqual(spec.kind === 'choice' && spec.options.map((o) => o.value), ['off', 'on']);
    assert.equal(spec.apply, 'now');
    assert.equal(spec.label, 'Hide Team offers');
  });

  it('takes the section away completely when on, and brings it back when off', () => {
    const { sections, slot } = page();
    let told = 0;
    sections.subscribe(() => told++);
    slot(false);
    assert.deepEqual(ids(sections), ['team']);
    slot(true);
    assert.deepEqual(ids(sections), [], 'no section, so no rail entry and no place');
    assert.equal(sections.get('team'), null);
    assert.equal(sections.route('#/team'), null, 'and its address leads nowhere');
    slot(true);
    slot(false);
    assert.deepEqual(ids(sections), ['team']);
    assert.equal(told, 3, 'the page was told once for each change, none for a repeat');
  });
});
