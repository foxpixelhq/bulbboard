import { forModule, type Mutation } from './mutation-types.ts';

// public/app.js, the page's main module: what the lamps and counts show, the plan meters, the token.
// The page tests drive it in Playwright (test/e2e), against the demo data or a real server. The rows of the
// Playwright pages (Team, the page token) break each assertion of their spec once: a page that moved from the
// old Chrome driver was done only when every row here was killed by its spec (test/e2e/INVENTORY.md).
export const PAGE: Mutation[] = [
  // The token is read only when the page talks to a real server (the demo has a made-up one), so these two are
  // tested on a real one: test/e2e/handshake.spec.ts (the stores), test/e2e/token.spec.ts (the address bar).
  ...forModule('public/app.js', ['test/e2e/handshake.spec.ts'], [
    ['token-forget', 'a token an earlier version stored stays in the browser', '  forgetStoredToken();\n  const match', '  const match'],
  ]),
  // Apart from the stores' test: with the token left in the address bar its other page tests wait a minute each for it to leave.
  // awake.spec.ts kills this one by itself (node scripts/mutation-check.ts --test test/e2e/awake.spec.ts, the row naming it alone).
  ...forModule('public/app.js', ['test/e2e/awake.spec.ts', 'test/e2e/token.spec.ts'], [
    ['token-from-link', 'the page does not take the token from its link', '  const match = /token=([^&]+)/.exec(location.hash);', '  const match = /token=([^&]+)/.exec(location.search);'],
  ]),
  ...forModule('public/app.js', ['test/e2e/token.spec.ts'], [
    ['token-hash', 'the token stays in the address bar', "  history.replaceState(null, '', `${location.pathname}${location.search}${/^#\\/[\\w/-]*/.exec(location.hash)?.[0] ?? ''}`);\n", ''],
    ['rotated-settings', 'Settings stays open over the status screen after a rotation', "  $('settings-dialog').close();\n  showStatus(ROTATED_HERE);", '  showStatus(ROTATED_HERE);'],
    ['rotated-says', 'after a rotation the next poll says the server could not prove itself', "  if (tokenRotated && (err.message === 'impostor' || err.message === 'token')) return showStatus(ROTATED_HERE);\n", ''],
    ['out-of-date-how', 'a page on an old link does not say how to open it again', '(bulbboard open in a terminal)', '(start it again)'],
    ['link-out-of-date', 'a page on an old link does not say its link is out of date', 'or this page’s link is out of date (rotating', 'or this page’s link is old (rotating'],
  ]),
  // What keeps the old token in after a rotation is the proof the page asks first (tokenGate); cutting off the
  // requests on their way (gate.cutOff in tokenRotatedHere) is not seen here, as none is on its way then: that
  // one is tested in test/handshake.test.ts ("cuts off the requests on their way") and test/e2e/handshake.spec.ts.
  ...forModule('public/handshake.js', ['test/e2e/token.spec.ts', 'test/e2e/handshake.spec.ts'], [
    ['unproven-send', 'the token goes out on a proof that failed', '        const proof = await prove();\n', '        const proof = await prove().catch(() => ({ wall: wall(), mono: mono(), epoch }));\n'],
  ]),
  ...forModule('public/app.js', ['test/e2e/team.spec.ts'], [
    ['team-route', 'the rail\'s Team entry opens another page', "{ href: `#/${id}`, dataset: { view: id, name },", "{ href: id === 'team' ? '#/repos' : `#/${id}`, dataset: { view: id, name },"],
    ['team-hide', 'Hide Team offers does not take the Team page away', "teamSlot(ui.state.settings?.values?.hideTeamOffers === 'on');", 'teamSlot(false);'],
  ]),
  ...forModule('public/team.js', ['test/e2e/team.spec.ts'], [
    ['order', 'Team stands before Health in the rail', 'order: 60,', 'order: 45,'],
    ['name', 'the rail calls Team something else', "name: 'Team',", "name: 'Teams',"],
    ['badge', 'Team gets a count in the rail', 'badge: /** @type {null} */ (null),', "badge: /** @type {any} */ ('count'),"],
    ['line', 'the line says something else', 'tasks on one board.', 'tasks in one place.'],
    ['href', 'the link goes elsewhere', 'href: TEAM_URL,', "href: 'https://bulbboard.com/team',"],
    ['target', 'the link opens in the same tab', "target: '_blank',", "target: '_self',"],
    ['rel', 'the link opens without rel=noopener', "rel: 'noopener' }", "rel: '' }"],
    ['link-text', 'the link says something else', "'Learn more at bulbboard.com'),", "'Learn more'),"],
    ['one-link', 'the offer has a second link', "'Learn more at bulbboard.com'),\n      ),", "'Learn more at bulbboard.com'),\n        h('a', { href: '#/repos' }, 'Repos'),\n      ),"],
    ['aria-hidden', 'the preview reaches assistive technology', "{ class: 'team-preview', 'aria-hidden': 'true', inert: true }", "{ class: 'team-preview', inert: true }"],
    ['inert', 'the preview takes the keyboard and the mouse', "'aria-hidden': 'true', inert: true }", "'aria-hidden': 'true', inert: false }"],
    ['focusable', 'a person in the preview can be focused', "{ class: 'team-person' },", "{ class: 'team-person', tabindex: '0' },"],
    ['names', 'the preview shows another name', "{ name: 'Marek',", "{ name: 'Mark',"],
    ['comes-back', 'Team stays away after Hide Team offers is turned off', '      remove();\n      remove = null;', '      remove();'],
  ]),
  ...forModule('public/styles.css', ['test/e2e/team.spec.ts', 'test/e2e/token.spec.ts'], [
    ['team-blur', 'the Team preview is not blurred', '  filter: blur(7px);\n  pointer-events: none;', '  pointer-events: none;'],
    ['team-pointer', 'the Team preview takes the mouse', '  filter: blur(7px);\n  pointer-events: none;', '  filter: blur(7px);'],
    ['token-confirm-hidden', 'the rotation confirmation shows before it is asked for', '.settings-token .token-rotate[hidden],\n.settings-token .token-confirm[hidden] {', '.settings-token .token-rotate[hidden] {'],
  ]),
  ...forModule('public/rotate.js', ['test/e2e/token.spec.ts'], [
    ['no-confirmation', 'Rotate the page token… shows no confirmation', '    start.hidden = true;\n    confirm.hidden = false;', '    start.hidden = true;'],
    ['rotate-at-once', 'the first click rotates before the confirmation', "    const answer = await send('/api/token/rotate/ticket', {});\n", "    const answer = await send('/api/token/rotate/ticket', {});\n    if (answer?.ticket) await send('/api/token/rotate', { ticket: answer.ticket });\n"],
    ['cancel-stays', 'Cancel leaves the confirmation up', "cancel.addEventListener('click', () => {\n    close();", "cancel.addEventListener('click', () => {\n    "],
    ['cancel-rotates', 'Cancel rotates the token', "cancel.addEventListener('click', () => {\n    close();", "cancel.addEventListener('click', () => {\n    if (ticket) void send('/api/token/rotate', { ticket });\n    close();"],
    ['signed-in', 'the page stays signed in after it rotated the token', "    say('Rotated.', 'ok');\n    onRotated();", "    say('Rotated.', 'ok');"],
    ['explains', 'the group does not say what a rotation disconnects', "'Rotate the token if the page’s link leaked; every open page and terminal is disconnected.'", "'Rotate the token if the page’s link leaked.'"],
    ['this-one-too', 'the confirmation does not say this page goes too', "'Every open page and terminal is disconnected, this one too, and earlier links stop working.'", "'Every open page and terminal is disconnected, and earlier links stop working.'"],
    ['links-stop', 'the confirmation does not say earlier links stop working', "'Every open page and terminal is disconnected, this one too, and earlier links stop working.'", "'Every open page and terminal is disconnected, this one too.'"],
  ]),
  ...forModule('src/actions/settings.ts', ['test/e2e/team.spec.ts'], [
    ['update-refused', 'a setting saved from the page is answered as refused', '        if (!result.ok) return refuse(result.code', '        if (result.ok) return refuse(result.code'],
    ['update-unsaved', 'a setting from the page is answered as saved and never written', '        const result = await settings.update(body);', "        const result = { ok: true as const, code: undefined, message: '' };"],
  ]),
  ...forModule('public/status.js', ['test/e2e/token.spec.ts'], [
    ['rotated-how', 'the page that rotated its token does not say how to open it again', "open Bulbboard again with the new one.'),\n    h(\n      'ul',\n      {},\n      h('li', {}, h('code', {}, 'bulbboard open'), ' in a terminal'),", "open Bulbboard again with the new one.'),\n    h(\n      'ul',\n      {},\n      h('li', {}, 'a new link'),"],
  ]),
  ...forModule('src/settings.ts', ['test/e2e/team.spec.ts'], [
    ['team-default', 'Hide Team offers is on before anyone turns it on', "    default: 'off',\n    options: [\n      { value: 'off', label: 'Off: show the Team section' },", "    default: 'on',\n    options: [\n      { value: 'off', label: 'Off: show the Team section' },"],
    ['default-kept', 'a setting put back to its default keeps the old value in the file', '      if (JSON.stringify(clean) === JSON.stringify(spec.default)) delete next[key];', '      if (JSON.stringify(clean) === JSON.stringify(spec.default)) {}'],
  ]),
  ...forModule('src/server.ts', ['test/e2e/token.spec.ts'], [
    ['rotate-keeps-old', 'the old token still opens Bulbboard after a rotation', '    current = next;\n    expected = Buffer.from(next);', '    current = next;'],
  ]),
  ...forModule('public/app.js', ['test/e2e/repos.spec.ts'], [
    ['shown-stopped', 'a stopped session shows as live', '  if (!session.live) return session.activity;\n', ''],
    ['shown-fresh', 'a fresh session that waits shows as waiting for you', "return session.fresh ? 'idle' : session.asked === true && session.askedTo === 'orchestrator' ? 'others' : 'waiting';", "return 'waiting';"],
    ['shown-limited', 'a session at the plan limit shows as working', "  if (session.activity === 'limited') return 'limited';\n", ''],
    ['shown-interrupted', 'a session stopped on an API error shows as interrupted', "  if (session.activity === 'interrupted') return 'idle';\n", ''],
  ]),
  // awake.spec.ts kills this one by itself (node scripts/mutation-check.ts --test test/e2e/awake.spec.ts, the row naming it alone).
  ...forModule('public/app.js', ['test/e2e/awake.spec.ts', 'test/e2e/repos.spec.ts'], [
    ['shown-others', 'a session that waits on others shows as working', "return session.waitingOn ? 'others' : session.activity;", 'return session.activity;'],
  ]),
  ...forModule('public/app.js', ['test/e2e/repos.spec.ts'], [
    ['lamp-urgency', 'the lamp shows the least urgent session', 'URGENCY[shownActivity(s)] > URGENCY[best]', 'URGENCY[shownActivity(s)] < URGENCY[best]'],
    ['text-fresh', 'a fresh session is not "Ready for a task"', "  if (session.live && session.activity === 'waiting' && session.fresh) return 'Ready for a task';\n", ''],
  ]),
  ...forModule('public/app.js', ['test/e2e/repos.spec.ts'], [
    ['limit-window','the 5-hour limit is shown with the weekly reset', "limit.window === 'five_hour' ? 'fiveHour' : 'sevenDay'", "limit.window === 'five_hour' ? 'sevenDay' : 'fiveHour'"],
  ]),
  ...forModule('public/app.js', ['test/e2e/repos.spec.ts'], [
    ['all-reviews','review sessions are left out of the lookups', '...(ui.state.reviewSessions ?? [])', '...[]'],
  ]),
  ...forModule('public/app.js', ['test/e2e/activity.spec.ts'], [
    ['live-workers','stopped sessions count as live workers', 'return workerSessions().filter((s) => s.live);', 'return workerSessions();'],
  ]),
  ...forModule('public/app.js', ['test/e2e/now.spec.ts'], [
    ['waiting-fresh', 'a session that has not had a task counts as waiting for you', "n.kind === 'waiting' && n.weight === 'blocking');\n}", "n.kind === 'waiting');\n}"],
  ]),
  ...forModule('public/app.js', ['test/e2e/activity.spec.ts'], [
    ['summary-working','the Activity lede counts everything but working as working', "shownActivity(s) === 'busy').length;\n  const others", "shownActivity(s) !== 'busy').length;\n  const others"],
    ['summary-others', 'the Activity lede hides sessions waiting on others', "${others ? `, ${others} waiting on others` : ''}", ''],
    ['meter-line', 'a usage at the pause line is not marked', "const tone = line > 0 && pct >= line ? 'bad'", "const tone = line > 0 && pct > line ? 'bad'"],
    ['meter-warm', 'usage turns warm only at 90 percent', "const tone = line > 0 && pct >= line ? 'bad' : pct >= 60 ?", "const tone = line > 0 && pct >= line ? 'bad' : pct >= 90 ?"],
    ['weekly-only-meters', 'a plan with no 5-hour limit still shows a 5h meter', "fill(el, limits.weeklyOnly ? null : meter('fiveHour', limits.fiveHour),", "fill(el, meter('fiveHour', limits.fiveHour),"],
    ['weekly-only-detail', 'a plan with no 5-hour limit shows a 5-hour window and no word why', '    limits.weeklyOnly\n      ? h(', '    false\n      ? h('],
    ['meter-round', 'usage is rounded down', 'const pct = Math.round(window.usedPercent);', 'const pct = Math.floor(window.usedPercent);'],
    ['meter-cap', 'a meter over 100 percent overflows its track', 'width: ${Math.min(100, pct)}%` }),\n        line > 0 ?', 'width: ${pct}%` }),\n        line > 0 ?'],
    ['meter-window-line', 'the weekly meter reads the 5-hour window’s pause line', 'const line = limits.pauseAt[name];\n    const tone', 'const line = limits.pauseAt.fiveHour;\n    const tone'],
    ['detail-window-line', 'the weekly row of the usage list reads the 5-hour window’s pause line', 'const line = limits.pauseAt[name];\n    const reset', 'const line = limits.pauseAt.fiveHour;\n    const reset'],
    ['meter-pause-line', 'the pause line shows when pausing is off', "\n        line > 0 ? h('span', { class: 'meter-line'", "\n        true ? h('span', { class: 'meter-line'"],
  ]),
  ...forModule('public/app.js', ['test/e2e/notes.spec.ts'], [
    ['notes-lede-retired', 'a withdrawn proposal counts as asking for a tap in the lede of Agent notes', 'const tap = s.guardrails.items.filter(proposedGuardrail).length;', 'const tap = s.guardrails.items.filter((l) => !l.approved).length;'],
  ]),
  ...forModule('public/app.js', ['test/e2e/repos.spec.ts'], [
    ['name-length','a default session name may be longer than 40 characters', '.slice(0, 40) || \'session\'', " || 'session'"],
    ['name-fallback', 'a repo with no usable letters gets an empty name', ".slice(0, 40) || 'session'", '.slice(0, 40)'],
  ]),
];
