import { forModule, type Mutation } from './mutation-types.ts';

// The rows that break each assertion of the specs of batch 4 of the page tests' move to Playwright
// (test/e2e/INVENTORY.md): every row changes the product code one assertion checks, and names the one spec that
// must notice it by itself (node scripts/mutation-check.ts --test test/e2e/<spec>.spec.ts). The rows of the old page
// tests that now name a batch-4 spec stay where they were (mutations-exchange.ts, mutations-page.ts,
// mutations-more.ts). Ids end in b4-… so `--only b4-` picks this batch's own.
const STATUS = ['test/e2e/status-screen.spec.ts'];
const HAND = ['test/e2e/handshake.spec.ts'];

export const E2E_BATCH_4: Mutation[] = [
  // ---- status-screen.spec.ts: the status screen (public/status.js) ---------------------------------------------
  ...forModule('public/status.js', STATUS, [
    ['b4-wait-title', 'the screen says another title while Bulbboard works', "const WAIT_TITLE = 'One moment, please…';", "const WAIT_TITLE = 'One moment…';"],
    ['b4-starting-detail', 'the starting screen does not say Bulbboard is starting', "detail: 'Starting Bulbboard…' });", "detail: 'Starting…' });"],
    ['b4-reading-shown', 'the first read of the sessions shows no screen', '  if (readingSince !== null && Date.now() - readingSince < READING_MAX_MS) {', '  if (false) {'],
    ['b4-reading-detail', 'the reading screen does not say it reads the sessions', "detail: 'Reading your sessions…' });", "detail: 'Reading…' });"],
    ['b4-modal', 'the screen is not modal: the page under it takes focus', '    screen.showModal();', '    screen.show();'],
    ['b4-mood-live', 'the exchange does not run while Bulbboard works', "const mood = MOOD[spec.kind] ?? 'live';", "const mood = MOOD[spec.kind] ?? 'quiet';"],
    ['b4-stop-closed', 'the calls go on after the screen closes', '  if (!spec) {\n    local.exchange?.stop();\n', '  if (!spec) {\n'],
    ['b4-connected-starting', 'the starting screen stays over the page once the state came', "for (const kind of /** @type {Kind[]} */ (['starting', 'offline', 'link'])) local.requests.delete(kind);", "for (const kind of /** @type {Kind[]} */ (['offline', 'link'])) local.requests.delete(kind);"],
    ['b4-connected-offline', 'not running stays on the screen after the server is back', "for (const kind of /** @type {Kind[]} */ (['starting', 'offline', 'link'])) local.requests.delete(kind);", "for (const kind of /** @type {Kind[]} */ (['starting', 'link'])) local.requests.delete(kind);"],
    ['b4-offline-at-once', 'a short miss covers the page with not running', 'const OFFLINE_AFTER_MS = 5_000;', 'const OFFLINE_AFTER_MS = 0;'],
    ['b4-offline-title', 'not running is said in other words', "title: 'Bulbboard isn’t running',", "title: 'Bulbboard has stopped',"],
    ['b4-offline-detail', 'not running does not say the login item starts it again', "open the Bulbboard app; as the login item it starts again by itself.',", "open the Bulbboard app.',"],
    ['b4-retry-words', 'not running does not say when it checks again', "el.textContent = left > 0 ? `Checking again in ${left} s` : 'Checking…';", "el.textContent = 'Waiting';"],
    ['b4-check-now', 'not running offers no Check now', "spec.retry ? button({ label: 'Check now', onClick: checkNow }) : null,", 'null,'],
    ['b4-update-kept', 'a missed poll takes down the screen a module put up', "  conn.failedSince ??= Date.now();\n  local.requests.delete('reading');", "  conn.failedSince ??= Date.now();\n  local.requests.delete('reading');\n  local.requests.delete('update');"],
    ['b4-mood-off', 'not running shows the exchange live, calling', "const MOOD = { offline: 'off',", "const MOOD = { offline: 'live',"],
    ['b4-mood-quiet', 'the page without its link shows a Calling board', "link: 'quiet', error: 'alert' };", "link: 'alert', error: 'alert' };"],
    ['b4-board-calling', 'an error\'s board is not Calling', "const BOARD_STATE = { quiet: 'quiet', alert: 'waiting' };", "const BOARD_STATE = { quiet: 'quiet', alert: 'busy' };"],
    ['b4-board-size', 'the board has fewer columns', 'const COLUMNS = 24;', 'const COLUMNS = 20;'],
    ['b4-kinds-order', 'the link screen covers an error', "const KINDS = ['error', 'link',", "const KINDS = ['link', 'error',"],
    ['b4-hide', 'hideStatus does not take the screen down', '  if (local.requests.delete(kind)) draw();', '  local.requests.delete(kind);'],
    ['b4-dots', 'the title has no … of its own to blink', "  if (title.endsWith('…')) fill(el, title.slice(0, -1), h('span', { class: 'status-dots' }, '…'));", '  if (false) fill(el, title);'],
    ['b4-step-word', 'the step word counts from 0', '`Step ${Math.min(plan.at + 1, plan.count)} of ${plan.count}`', '`Step ${plan.at} of ${plan.count}`'],
    ['b4-step-lamp', 'the step under way is not Working', "return lamp(i === at ? 'busy' : i < at ? 'idle' : 'off', 'small');", "return lamp(i < at ? 'idle' : 'off', 'small');"],
    ['b4-help-tab', 'the link to help opens in the same tab', "href: spec.help.href, target: '_blank',", "href: spec.help.href, target: '_self',"],
    ['b4-link-words', 'the page without its link does not say why', "'This page keeps its key only while it is open, so after a reload it needs the link again. Any of these opens it:'", "'Open the link again:'"],
  ]),
  ...forModule('public/app.js', STATUS, [
    ['b4-now-reading', 'the Now strip does not say the sessions are being read', ": 'Reading your sessions…'));", ": 'Reading…'));"],
    ['b4-page-error-offline', 'a page that cannot draw is told as a server that does not answer', '      statusConnected(state);\n      // The lamp reads the updates', '      statusFailed(err);\n      // The lamp reads the updates'],
  ]),
  ...forModule('public/updates.js', STATUS, [
    ['b4-later', 'Later does not put the restart away', "  if (!w || local.later === w.phase) return hideStatus('update');", "  if (!w) return hideStatus('update');"],
    ['b4-later-button', 'a restart left to you offers no Later', "        ? [{ label: 'Later', onClick: putAway(false) }]", '        ? []'],
    ['b4-screen-steps', 'the update screen lights the next step', '    steps: { at, count: steps.length },\n    actions:', '    steps: { at: at + 1, count: steps.length },\n    actions:'],
  ]),
  // ---- status-screen.spec.ts: the exchange (public/exchange.js) -------------------------------------------------
  ...forModule('public/exchange.js', STATUS, [
    ['b4-seed', 'the seed does not pick the calls', 'const turns = calls(cities.length, mulberry32(seed));', 'const turns = calls(cities.length, mulberry32(7));'],
    ['b4-every', 'a call starts as often as one lasts', '    later(tick, timing.everyMs);', '    later(tick, timing.ms);'],
    ['b4-call-length', 'a call is over when the next starts', '    slot.timer = later(() => free(slot), timing.ms);', '    slot.timer = later(() => free(slot), timing.everyMs);'],
    ['b4-slots', 'three calls can be in flight at once', 'const slots = Array.from({ length: timing.slots }, () => {', 'const slots = Array.from({ length: timing.slots + 1 }, () => {'],
    ['b4-hidden', 'the calls go on while the page is hidden', '    if (!local.running || document.hidden) return;', '    if (!local.running) return;'],
    ['b4-stop-timers', 'stop leaves the next call waiting', '    for (const timer of local.timers) clearTimeout(timer);\n', ''],
    ['b4-stop-lights', 'a call cut short leaves its lights running', '    slot.anims.forEach((a) => a.cancel());\n', ''],
    ['b4-still', 'reduced motion shows no still call', "    if (reducedMotion()) stage.dataset.still = '';", '    if (false) stage.dataset.still = \'\';'],
    ['b4-still-gone', 'the still call stays after the exchange stops', '    delete stage.dataset.still;\n', ''],
    ['b4-still-hub', 'the exchange of the still call is as large as a station', '    dot(hub.at, LOOK.still.hub),', '    dot(hub.at, LOOK.still.dot),'],
    ['b4-rings', 'an interchange is drawn as a station', 'const r = capital.city === HUB ? ring.hub : on.length > 1 ? ring.interchange : ring.station;', 'const r = capital.city === HUB ? ring.hub : ring.station;'],
    ['b4-nine', 'a call has a light less', '      fade(dots.a, st.gold),\n      fade(dots.b, st.gold),\n', '      fade(dots.a, st.gold),\n'],
    ['b4-spark-way', 'the light runs from the callee to the caller', 'const spark = callFrames(at(caller), at(callee))', 'const spark = callFrames(at(callee), at(caller))'],
    ['b4-composited', 'a call animates a colour, which the compositor cannot run alone', 'keys.map(([offset, opacity]) => ({ offset, opacity })),', "keys.map(([offset, opacity]) => ({ offset, opacity, color: 'red' })),"],
  ]),
  ...forModule('public/styles.css', STATUS, [
    ['b4-off-dim', 'not running shows the map at full strength', ".status-screen[data-mood='off'] .exchange-stage {\n  opacity: 0.6;", ".status-screen[data-mood='off'] .exchange-stage {\n  opacity: 1;"],
    ['b4-off-dashed', 'not running draws the lines whole', '  stroke-dasharray: 3px 5px;\n  stroke-linecap: butt;', '  stroke-linecap: butt;'],
    ['b4-dots-blink', 'the … of the title does not blink', '  animation: status-dots 1.4s steps(1, end) infinite;', '  animation: none;'],
    ['b4-dots-still', 'the … blinks under reduced motion', '@media (prefers-reduced-motion: reduce) {\n  .status-dots {\n    animation: none;\n  }\n', '@media (prefers-reduced-motion: reduce) {\n'],
    ['b4-rose', 'a call is gold, not rose', '.exchange-rose {\n  background: var(--rose);', '.exchange-rose {\n  background: var(--gold-mark);'],
    ['b4-core', 'the exchange a call goes through has no colour', '.exchange-core,\n.exchange-gold {', '.exchange-gold {'],
    ['b4-ring', 'a call\'s ring is the colour of its face', '  border: var(--map-ring-width) solid var(--lamp-call-ring);', '  border: var(--map-ring-width) solid var(--rose);'],
    ['b4-route-out', 'the route out lights gold', '.route-out {\n  stroke: var(--lamp-call-ring);\n  stroke-opacity', '.route-out {\n  stroke: var(--gold-mark);\n  stroke-opacity'],
    ['b4-route-back', 'the route back lights rose', '.route-back {\n  stroke: var(--gold-mark);\n  stroke-opacity', '.route-back {\n  stroke: var(--rose);\n  stroke-opacity'],
    ['b4-lines-tone', 'the lines are drawn in the ink of text', '.metro-base {\n  fill: none;\n  stroke: var(--ink-faint);', '.metro-base {\n  fill: none;\n  stroke: var(--ink);'],
    ['b4-still-full', 'the still call shows faintly', '.exchange-stage[data-still] .metro-still {\n  opacity: 1;', '.exchange-stage[data-still] .metro-still {\n  opacity: 0.5;'],
  ]),
  // The map writes no city name, nor has the style a place for one: test/exchange.test.ts reads styles.css.
  ...forModule('public/styles.css', ['test/exchange.test.ts'], [
    ['b4-name-rule', 'the style has a rule for a city\'s name', '.exchange-core,\n.exchange-gold {', '.exchange-name {\n  display: none;\n}\n\n.exchange-core,\n.exchange-gold {'],
  ]),

  // ---- handshake.spec.ts: the proof before the token (public/handshake.js, public/app.js) ---------------------
  ...forModule('public/handshake.js', HAND, [
    ['b4-late-proof', 'a proof that came back late clears the token', '        if (since(proof) > PROOF_FRESH_MS) {', '        if (false) {'],
    ['b4-cut-reads', 'a failed poll leaves the reads on their way', "      cut.abort(new Error('cut off'));\n", ''],
    ['b4-cut-writes', 'a failed poll cuts off a write on its way too', 'return await use(token, abortable ? cut.signal : new AbortController().signal);', 'return await use(token, cut.signal);'],
    ['b4-distrust', 'a failure leaves the last proof standing', '    epoch += 1;\n    last = null;\n  };', '    epoch += 1;\n  };'],
  ]),
  ...forModule('public/app.js', HAND, [
    ['b4-in-touch', 'a redraw reads while the server is unproven', '  return demo || ui.justPolled || gate.age() <= IN_TOUCH_MS;', '  return true;'],
    ['b4-poll-cut', 'a failed poll leaves the reads on their way', '  // Whatever is still on its way with the token stops, and nothing carries it until a new proof.\n  gate.cutOff();', '  // Whatever is still on its way with the token stops, and nothing carries it until a new proof.\n  gate.distrust();'],
    ['b4-unsure', 'a write whose connection failed is told as any failure', '        throw read ? err : new Error(\'unsure\', { cause: err });', '        throw err;'],
    ['b4-socket-error', 'a socket that failed leaves the proof standing', '    ws.onerror = () => gate.distrust();', '    ws.onerror = () => {};'],
    ['b4-socket-cut', 'a failed poll leaves a socket opening', "    signal.addEventListener('abort', stop, { once: true });\n", ''],
    ['b4-socket-ungated', 'a terminal socket opens without a proof', '    gate.send(connect).catch((err) =>', '    Promise.resolve(connect(ui.token, new AbortController().signal)).catch((err) =>'],
    ['b4-rotated-socket', 'a terminal closed by a rotation says it was disconnected', '      if (event.code === 4401) {', '      if (event.code === 4400) {'],
    ['b4-reload-token', 'the update\'s reload leaves the token behind', "${route ? `${route}&` : '#'}token=${token}`);", '${route}`);'],
    ['b4-modules-toast', 'a link that cannot reload signed in says nothing', '  reloadSignedIn(search).catch((err) => toast({ ok: false, message: err.message }));', '  reloadSignedIn(search).catch(() => {});'],
    ['b4-impostor-words', 'the page does not say the server could not prove itself', 'The server on this port could not prove it is your Bulbboard, so the page sent it no token.', 'The server on this port is not answering as your Bulbboard.'],
    ['b4-poll-tokenless', 'a page without its token asks the server anyway', 'if (ui.token) poll();\nelse showStatus(NEEDS_LINK);', 'poll();\nif (!ui.token) showStatus(NEEDS_LINK);'],
    ['b4-older-explained', 'an older Bulbboard is called a stranger', "  if (err.message === 'impostor' && (await explainOtherBuild())) return;\n", ''],
  ]),
  ...forModule('public/status.js', HAND, [
    ['b4-unproven-title', 'a server that did not prove itself is named otherwise', "  impostor: 'Bulbboard did not prove it is yours',", "  impostor: 'Bulbboard is not answering',"],
    ['b4-link-how', 'the page without its link does not say bulbboard open in a terminal', "opens it:'),\n    h(\n      'ul',\n      {},\n      h('li', {}, h('code', {}, 'bulbboard open'), ' in a terminal'),", "opens it:'),\n    h(\n      'ul',\n      {},\n      h('li', {}, h('code', {}, 'bulbboard open'), ' in the app'),"],
  ]),
  ...forModule('public/version.js', HAND, [
    ['b4-no-build-older', 'a Bulbboard from before builds were told is a stranger', '  if (!page) return server ? null : { page: null, server: null, older: true };', '  if (!page) return null;'],
    ['b4-same-build', 'a server of the same build that cannot prove itself is another version', '  if (!server || (server.version === page.version && server.commit === page.commit)) return null;', '  if (!server) return null;'],
    ['b4-older', 'an older Bulbboard is called another version', '  return { page, server, older: compare(server.version, page.version) <= 0 };', '  return { page, server, older: false };'],
    ['b4-label', 'a build is named with a longer commit', '`${b.version} (${b.commit.slice(0, 7)})`', '`${b.version} (${b.commit.slice(0, 8)})`'],
    ['b4-no-token-said', 'the older Bulbboard\'s screen does not say the page sends it no token', ' Until it proves itself, the page sends it no token.', ''],
  ]),
  ...forModule('public/updates.js', HAND, [
    ['b4-reload-problem', 'a reload the server did not prove is not said', '            w.reloadProblem = err.message;', '            w.reloadProblem = null;'],
    ['b4-stale-no-build', 'an older Bulbboard that sends no build leaves the newer files unsaid', "  if (!('build' in v) && !pageBuild()) {", '  if (false) {'],
    ['b4-stale-restart', 'an older Bulbboard is offered a restart it cannot do', '      canRestart: false,\n    };\n  }\n  return null;', '      canRestart: true,\n    };\n  }\n  return null;'],
  ]),
  ...forModule('src/launch.ts', HAND, [
    ['b4-redirect-token', 'the redirect page leads to the page without its token', 'redirectPage(fragment.length > 0 ? `${marked}#${fragment.join(\'#\')}` : marked)', 'redirectPage(marked)'],
    ['b4-redirect-mark', 'the mark the page lands with is half as long', 'const mark = `open=${randomBytes(16).toString(\'hex\')}`;', 'const mark = `open=${randomBytes(8).toString(\'hex\')}`;'],
    ['b4-redirect-wait', 'the redirect page waits before it goes', '`<meta http-equiv="refresh" content="0; url=${href}">`', '`<meta http-equiv="refresh" content="600; url=${href}">`'],
  ]),
];
