import { forModule, type Mutation } from './mutation-types.ts';

// The exchange lamp (public/exchange-lamp.js, toast.js, the panel in updates.js, the reconnect in status.js):
// the pure rules in test/exchange-lamp.test.ts, the page in test/e2e/exchange.spec.ts and test/e2e/status-screen.spec.ts.
export const EXCHANGE: Mutation[] = [
  ...forModule('public/exchange-lamp.js', ['test/exchange-lamp.test.ts'], [
    ['security-only-yes', 'a release the server marks unknown lights the lamp as security', "return securityWord(latest) === 'yes';", "return securityWord(latest) !== 'no';"],
    ['security-odd-is-unknown', 'a word the page does not understand reads as no, not as unknown', "security === 'yes' || security === 'no' ? security : 'unknown';", "security === 'yes' || security === 'no' ? security : 'no';"],
    ['failed-first', 'an update at work outranks a failure', "if (i.failed) return { kind: 'failed', state: 'bad', text: i.failed, word: '', count: 0 };\n  if (i.step)", "if (i.step)"],
    ['reconnect-calls', 'a reconnect is working and steady, it does not call', "{ kind: 'reconnecting', state: 'busy',", "{ kind: 'reconnecting', state: 'bad',"],
    ['security-rose', 'a security release calls, it is not quiet', "{ kind: 'security', state: 'bad'", "{ kind: 'security', state: 'idle'"],
    ['count-word', 'the name leaves out the count in words', "const things = lamp.count ? ` ${plural(lamp.count, 'thing')} to look at.` : '';", "const things = '';"],
  ]),
  ...forModule('public/exchange-lamp.js', ['test/e2e/exchange.spec.ts'], [
    ['one-update', 'one thing that is not the update reads as an update', "count === 1 && i.rows[0] === 'update' ? 'update' : 'todo'", "count === 1 ? 'update' : 'todo'"],
  ]),
  ...forModule('public/toast.js', ['test/e2e/exchange.spec.ts'], [
    ['away-stays', 'a toast put away with x comes back with the next poll', "  if (local.away.get(key) === note.message) return;\n", ''],
    ['close-button', 'the toast has no x to put it away', "dismiss ? h('button', { type: 'button', class: 'quiet-button toast-close'", "false ? h('button', { type: 'button', class: 'quiet-button toast-close'"],
    ['failed-timeout', 'a failed result goes after 8 s like a good one', '  if (result.ok) {\n    local.timer = setTimeout', '  if (true) {\n    local.timer = setTimeout'],
    ['appear-filled', 'the toast box is born full, not filled with the next frame', '  if (appearing) {', '  if (false) {'],
    ['alert-role', 'a failure is said politely, not at once', "note.assertive ? 'alert' : 'status'", "'status'"],
  ]),
  // Which of the page and its server is older, and what the page says when its server is (a restart mends it, a reload does not).
  ...forModule('public/build-order.js', ['test/page-version.test.ts'], [
    ['older-by-version', 'a server with a higher version counts as older than the page', '  if (byVersion !== 0) return byVersion < 0;', '  if (byVersion !== 0) return byVersion > 0;'],
    ['older-needs-newer', 'a server on another branch of the same version counts as older', 'build?.staleSince != null && build.newer === true &&', 'build?.staleSince != null &&'],
    ['older-needs-stale', 'a server whose disk is what runs counts as older', 'build?.staleSince != null && build.newer === true &&', 'build?.newer === true &&'],
    ['older-page-is-disk', 'a page that is not the build on disk counts as the newer one', ' build.disk?.commit === page.commit &&', ''],
    ['older-server-runs', 'a server that is not the build that runs counts as the older one', ' && build.running?.commit === server.commit;', ';'],
  ]),
  ...forModule('public/updates.js', ['test/e2e/exchange.spec.ts'], [
    ['skew-line-none', 'a page newer than its server never says so', '  const server = local.newerThan;\n  const page = pageBuild();\n  if (!server || !page) return null;\n  const byHand', '  return null;\n  const server = local.newerThan;\n  const page = pageBuild();\n  const byHand'],
    ['skew-detect-none', 'a server older than the page is taken for one a reload mends', '  if (serverOlderThanPage(page, server, local.view?.build)) {', '  if (false) {'],
    ['skew-check-each-poll', 'the same page error asks the server for its build on every poll', '  else if (local.pageError !== local.ageCheckedFor) {', '  else {'],
    ['skew-check-shared', 'two looks at the server\'s build run at once and race', '  local.ageCheck ??= lookAtPageAge().finally(() => {\n    local.ageCheck = null;\n  });\n  return local.ageCheck;', '  return lookAtPageAge();'],
    ['skew-restart-blocked', 'a refused restart does not turn the button into Restart anyway', "  local.restartAsked = result.code === 'blocked';", '  local.restartAsked = false;'],
    ['newest-over-disk', 'the panel says this is the newest above a row that says the disk is newer', '  const newerOnDisk = v.build?.staleSince != null || local.newerThan !== null;', '  const newerOnDisk = false;'],
    ['newest-over-skew', 'the panel says this is the newest above a page newer than its server', '  const newerOnDisk = v.build?.staleSince != null || local.newerThan !== null;', '  const newerOnDisk = v.build?.staleSince != null;'],
    ['law-row-none', 'the panel never lists that law research is off', "  if (local.lawOff) {\n    const off", "  if (false) {\n    const off"],
    ['law-row-wrong-action', 'Check again runs another action', 'await send(local.lawOff.action.name, {})', "await send('updates.check', {})"],
    ['law-row-no-button', 'the law-research row has no Check again', 'button: off.action ? { label: local.pending', 'button: false ? { label: local.pending'],
    ['panel-expanded', 'the lamp does not say the panel is open', "$('version-chip').setAttribute('aria-expanded', String(open));", ''],
    ['panel-focus', 'the panel opens without moving focus to its heading', "$('exchange-title').focus({ preventScroll: true });", ''],
    ['panel-focus-back', 'closing the panel from the keyboard leaves focus nowhere', "  } else if (focus) {\n    $('version-chip').focus();", "  } else if (focus) {\n    void 0;"],
    ['panel-esc-modal', 'Esc closes the panel under a modal dialog', " || document.querySelector('dialog:modal')) return;", ') return;'],
    ['panel-check-disabled', 'Check now in the lamp panel stays enabled during a check', 'disabled: local.pending !== null || v.checking, onclick: check }, local.pending', 'disabled: local.pending !== null, onclick: check }, local.pending'],
    ['panel-dialog-focus', 'closing the Update window loses focus', "requestAnimationFrame(() => $('version-chip').focus())", 'void 0'],
    ['panel-unknown-words', 'a release that is not unknown says it is not known whether it fixes a security problem', "securityWord(v.latest) === 'unknown' ? 'Whether", "securityWord(v.latest) !== 'yes' ? 'Whether"],
    ['panel-registry-words', 'a registry release says its changelog lists the fix (it carries none)', "security ? (registry ? 'It includes a security fix.' : 'Its changelog lists a security fix.')", "security ? (registry ? 'Its changelog lists a security fix.' : 'It includes a security fix.')"],
    ['panel-link-palette', 'the release notes link in the panel row is the browser\'s default blue', "h('a', { class: 'link-button', href: r.link.href,", "h('a', { href: r.link.href,"],
    ['panel-link-only-marked', 'a registry release that is not marked still links its notes in the row', 'const link = security && registry ?', 'const link = registry ?'],
    ['panel-link-github-only', 'the row links any address the server sent, not only GitHub\'s', "typeof latest.url === 'string' && latest.url.startsWith('https://github.com/') ? latest.url : null;\n}", "typeof latest.url === 'string' ? latest.url : null;\n}"],  ]),
  // The security mark of an update (Release.security): the rule for a Security group, the clone's mark, the
  // registry's mark and the carrying of the field through the cache and the release script.
  ...forModule('src/updates.ts', ['test/updates.test.ts', 'test/release.test.ts'], [
    ['security-needs-items', 'an empty Security group counts as a security fix', "group.name.toLowerCase() === 'security' && group.items.length > 0", "group.name.toLowerCase() === 'security'"],
    ['security-case', 'Security is matched only in this exact case', "group.name.toLowerCase() === 'security' && group.items.length > 0", "group.name === 'Security' && group.items.length > 0"],
  ]),
  ...forModule('src/updates.ts', ['test/updates.test.ts'], [
    ['security-clone-mark', 'a clone\'s release is never marked security', "security: hasSecurityGroup(notes) ? 'yes' : 'no',", "security: 'no',"],
  ]),
  // The restart onto a newer build on disk by itself (docs/updates.md, "When Bulbboard restarts by itself").
  ...forModule('src/updates.ts', ['test/updates.test.ts'], [
    ['auto-quiet', 'the restart does not wait for the files to stay unchanged', 'export const QUIET_MS = 60_000;', 'export const QUIET_MS = 0;'],
    ['auto-newer', 'a disk that is later is not restarted onto, and one that is not later is', 'build.newer !== true) return false;', 'build.newer === true) return false;'],
    ['auto-setting', 'the setting is ignored: it restarts with the setting off', 'if (!on || loginItem !== true ||', 'if (loginItem !== true ||'],
    ['auto-failed-memory', 'a build that did not start is restarted onto again', 'return !(failed && sameTried(failed, build.disk));', 'return true;'],
    ['auto-wiring', 'BuildWatch’s look at the disk calls nothing', '() =>\n    void updater().restartOntoNewer();', '() =>\n    void 0;'],
  ]),
  ...forModule('src/updates.ts', ['test/updates-package.test.ts'], [
    ['security-offer', 'the registry\'s offer drops what the manifest says about security', 'security: judged.security,', "security: 'unknown',"],
    ['security-cache', 'the cache is read without the security field', 'registry: manifestFrom(saved.registry),', 'registry: manifestFrom(isRecord(saved.registry) ? { ...saved.registry, lastSecurityFix: null } : null),'],
  ]),
  ...forModule('src/registry.ts', ['test/registry.test.ts'], [
    ['security-field-name', 'the field is read under another name', 'lastSecurityFix: own?.lastSecurityFix', 'lastSecurityFix: own?.securityFix'],
    ['security-equal-latest', 'a fix equal to latest is refused', 'compareVersions(fix, parseVersion(version)!) <= 0', 'compareVersions(fix, parseVersion(version)!) < 0'],
    ['security-above-latest', 'a fix above latest is believed', 'fix && compareVersions(fix, parseVersion(version)!) <= 0 ?', 'fix ?'],
    ['security-equal-running', 'a fix equal to the running version is a security update', 'compareVersions(fix, running) > 0 ?', 'compareVersions(fix, running) >= 0 ?'],
    ['security-absent-is-no', 'an absent field means there is no security fix', "if (!fix || !running) return 'unknown';", "if (!fix || !running) return 'no';"],
    ['security-cache-dropped', 'the cache and the live answer lose the field', 'return { version, node, claudeCode: claude, lastSecurityFix };', 'return { version, node, claudeCode: claude, lastSecurityFix: null };'],
  ]),
  ...forModule('scripts/release.ts', ['test/release.test.ts'], [
    ['security-carry-over', 'a release without a Security group forgets the older fix', 'carried === null ? null : parseVersion(carried)', 'null'],
    ['security-in-version-branch', 'the field is written only when the version changes', 'if (current !== version || fixChanged) {', 'if (current !== version) {'],
    ['security-own-version', 'the release\'s own Security group does not count', 'compareVersions(v, upto) <= 0', 'compareVersions(v, upto) < 0'],
    ['security-newest', 'the oldest security version is written, not the newest', '.sort((a, b) => compareVersions(b, a))', '.sort((a, b) => compareVersions(a, b))'],
    ['security-field-name', 'the field is written under another name', 'lastSecurityFix: fix }', 'securityFix: fix }'],
    ['security-above-released', 'a fix above the version released stays in package.json', "pkg.bulbboard = fix === null ? rest : { ...rest, lastSecurityFix: fix };", "pkg.bulbboard = fix === null ? fields : { ...rest, lastSecurityFix: fix };"],
    ['security-above-candidate', 'a carried fix above the version released is a candidate', 'compareVersions(v, upto) <= 0).sort', 'true).sort'],
  ]),
  // What the criteria say is gone must stay gone: each of these puts it back, and a test must notice.
  ...forModule('src/state.ts', ['test/build.test.ts'], [
    ['stale-need', 'the disk newer than what runs is a call for you again', "  if (inputs.tabRecovery) needsYou.push({ kind: 'tabs-unreadable'", "  const lateBuild = staleBuild(inputs.updates);\n  if (lateBuild) needsYou.push({ kind: 'stale', since: lateBuild.staleSince!, running: lateBuild.running, disk: lateBuild.disk, newer: lateBuild.newer } as never);\n  if (inputs.tabRecovery) needsYou.push({ kind: 'tabs-unreadable'"],
    ['restart-need', 'a setting waiting for a restart is a call for you again', "  if (inputs.tabRecovery) needsYou.push({ kind: 'tabs-unreadable'", "  if (inputs.settings.restartNeeded.length) needsYou.push({ kind: 'restart', labels: inputs.settings.restartNeeded } as never);\n  if (inputs.tabRecovery) needsYou.push({ kind: 'tabs-unreadable'"],
  ]),
  ...forModule('public/app.js', ['test/e2e/exchange.spec.ts'], [
    ['law-row-while-checking', 'the panel lists law research as off while its check runs', "tile && tile.tone === 'bad' ?", 'tile ?'],
    ['law-row-reason-dropped', 'the law-research row does not say why', "detail: [tile.cause, tile.fix].filter(Boolean).join(' ')", 'detail: tile.fix'],
    ['law-row-unsynced', 'the panel is not told that law research is off', 'restartLabels: restartLabels(state), lawOff: lawOff(state) });\n  statusConnected', 'restartLabels: restartLabels(state) });\n  statusConnected'],
  ]),
  ...forModule('public/needs.js', ['test/e2e/exchange.spec.ts'], [
    ['stale-blocks', 'stale counts as work that blocks again', "=> needs.filter((n) => n.weight === 'blocking');", "=> needs.filter((n) => n.weight !== 'informational');"],
  ]),
  ...forModule('public/index.html', ['test/e2e/exchange.spec.ts'], [
    ['stale-bar', 'the stale bar is back over the page', '<div class="exchange-panel" id="exchange-panel"', '<div class="stale-bar" id="stale-bar" role="status"></div><div class="exchange-panel" id="exchange-panel"'],
    ['app-bar', 'the Mac app bar is back over the page', '<div class="exchange-panel" id="exchange-panel"', '<div class="stale-bar" id="app-bar" role="status"></div><div class="exchange-panel" id="exchange-panel"'],
    ['notice-bar', 'the notice bar is back over the page', '<div class="exchange-panel" id="exchange-panel"', '<p class="notice" id="notice" role="alert" hidden></p><div class="exchange-panel" id="exchange-panel"'],
    ['rename-note', 'the Board-is-now-Repos note is back', '<div class="exchange-panel" id="exchange-panel"', '<p class="rename-note" id="rename-note" hidden></p><div class="exchange-panel" id="exchange-panel"'],
  ]),
  ...forModule('public/status.js', ['test/e2e/status-screen.spec.ts'], [
    ['reconnect-cleared', 'the lamp goes on saying Reconnecting… after the server answered', "  conn.nextAt = null;\n  conn.reconnecting = false;", "  conn.nextAt = null;"],
    ['reconnect-offline', 'the lamp goes on blinking behind the offline screen', "function failed(err, why) {\n  local.conn.reconnecting = false;", "function failed(err, why) {"],
    ['reconnect-flag', 'a short miss shows nothing on the lamp', '  } else if (conn.answered) {\n    conn.reconnecting = true;', '  } else if (conn.answered) {\n    void 0;'],
  ]),
];
