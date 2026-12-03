// @ts-check
// Health's words and lamps (docs/health.md). Every item of Health is one short sentence and at most one action;
// whatever needs more is in docs/health.md, behind a link. The sentences are built here, from plain data, so a
// test can read all of them (test/health.test.ts) without a browser. Working services and passing checks show
// the lamp's Working look, problems Calling, what is off Quiet (docs/lamps.md).

import { REPO_URL } from './brand.js';

/** @import { LampState } from './dom.js' */
/** @import { KeepAwakeStatus } from '../src/keepAwake.ts' */

/** The longest sentence an item of Health may say, in characters; test/health.test.ts fails on any longer one. */
export const HEALTH_TEXT_MAX = 100;

export const HEALTH_DOCS = `${REPO_URL}/blob/main/docs/health.md`;

/** The headings of docs/health.md that Health links to; test/health.test.ts holds each to a heading there. */
export const HEALTH_ANCHORS = ['old-login', 'changed-surface', 'protected-folders', 'wsl', 'mods', 'folder-trust', 'stopped-sessions', 'leftover-processes', 'data-sources', 'setup', 'law-research', 'refused-requests', 'warnings', 'github-cli'];

/** @param {string} anchor */
export const healthDocs = (anchor) => `${HEALTH_DOCS}#${anchor}`;

/**
 * The lamp state Health draws for a mark (the lamps' rule, as everywhere on the page): Working (busy) only for a session
 * running now, so a passing check or a connected service is Quiet, a problem Calls (warn, bad), and what is off or
 * unknown stays Quiet. Health has no session of its own, so the state is the mark's own.
 * @param {LampState} state ok, warn, bad, off, unknown or any other lamp state
 * @returns {LampState}
 */
export const healthLamp = (state) => state;

/** At most `max` names, then how many more. @param {string[]} list */
function someNames(list, max = 2) {
  return list.length > max ? `${list.slice(0, max).join(', ')} and ${list.length - max} more` : list.join(', ');
}

/** @type {Record<string, string>} */
const MCP_HINT = {
  'needs-auth': 'Run /mcp in any Claude Code session to sign in.',
  failed: 'Run claude mcp get with this name to see why.',
};

/**
 * Skills line of Setup: the skills in ~/.claude/skills against the ones this version ships (src/setup.ts, readSkills).
 * @param {{ stale?: string[], missing?: string[] } | null | undefined} skills
 * @param {string} [setupCommand]
 */
export function skillsItem(skills, setupCommand = 'bulbboard setup') {
  const stale = skills?.stale ?? [];
  const missing = skills?.missing ?? [];
  const label = 'Skills';
  if (!stale.length && !missing.length) return { ok: true, label, text: 'The skills are the ones this version ships.' };
  const parts = [...(stale.length ? [`out of date: ${someNames(stale)}`] : []), ...(missing.length ? [`missing: ${someNames(missing)}`] : [])];
  return { ok: false, label, text: `Skills ${parts.join('; ')}; run ${setupCommand}.` };
}

/** Whether the person turned the bulbboard-park-finding skill off on the Agents page: setup leaves it and its CLAUDE.md line out. */
export const parkFindingOff = (/** @type {{ skills?: { off?: string[] } }} */ setup) => Boolean(setup.skills?.off?.includes('bulbboard-park-finding'));

/**
 * The Start at login line, from what the server reports for this system (state.startAtLogin; src/platform/).
 * @param {{ startAtLogin?: { file: string, on: boolean } | null, noStartAtLogin?: string | null }} state
 */
function loginItem({ startAtLogin, noStartAtLogin }) {
  const label = 'Start at login';
  if (!startAtLogin) {
    // The platform's own reason when it is one short sentence.
    const short = noStartAtLogin && noStartAtLogin.length <= HEALTH_TEXT_MAX && !/[.!?]\s+\S/.test(noStartAtLogin);
    return { ok: false, label, text: short ? noStartAtLogin : 'Not available on this system.', unavailable: true };
  }
  const how = startAtLogin.file.endsWith('.service') ? 'systemd user unit' : 'LaunchAgent';
  return { ok: startAtLogin.on, label, text: startAtLogin.on ? `Bulbboard starts when you log in (${how}).` : `Runs only while npm start runs; setup adds a ${how}.` };
}

/**
 * The line a terminal tab shows when its program ended: with the exit code when it is not 0, and where to
 * look when it ended at once (the server logs such an end, src/terminals.ts EARLY_EXIT_MS).
 * @param {number | null | undefined} code
 */
export function terminalEnded(code) {
  if (code === 0 || code === null || code === undefined) return 'This terminal ended. Close the tab, or open the session again.';
  return `This terminal ended with exit code ${code}. If it ended at once, Health and the server log (server.log in Bulbboard's data folder) say why. Close the tab, or open the session again.`;
}

/**
 * The Claude Code line of setup: its version, or why there is none with the fix. One text for Health's tile and
 * the setup guide's Sign in step. The server looked claude up on its own PATH (src/agentChoice.ts agentCards):
 * the LaunchAgent's, not a terminal's, which only setup run in a terminal where claude works puts right.
 * @param {*} setup state.setup
 */
export function claudeSetupText(setup) {
  if (setup?.claudeVersion != null) return setup.claudeVersion;
  const command = setup?.setupCommand ?? 'bulbboard setup';
  const notOnPath = setup?.agents?.some((/** @type {{ id: string, onPath: boolean }} */ a) => a.id === setup.agent && !a.onPath);
  return notOnPath ? `Not on the server's PATH: run ${command} in a terminal where it works.` : 'Does not answer: install it and sign in.';
}

/**
 * Whether plan usage is set up, in one place: the guide's item and step 5, the Setup chip, the sidebar's Plan usage and
 * Health's Setup list all read this. `done` is Bulbboard's status line, alone or around the person's own (with or without a
 * first reading yet), or a status line of the person's own whose readings arrive; `needs-you` is their own status line that
 * does not feed it, or a Bulbboard status line whose script or node is gone (a brew upgrade removed it); `todo` is no status
 * line. Readings count only where the state is done: anywhere else they are left from before, and the sidebar shows none.
 * @param {{ statusLine: 'bulbboard' | 'wrapped' | 'stale' | 'other' | 'none' }} setup
 * @param {{ readAt: number | null, pauseAt?: { fiveHour: number, sevenDay: number } }} limits
 * @returns {{ state: 'done' | 'todo' | 'needs-you', text: string }}
 */
export function usageState(setup, limits) {
  const read = limits.readAt !== null;
  if (setup.statusLine === 'bulbboard' || setup.statusLine === 'wrapped') {
    const waiting = 'Waiting for the first reading: it arrives with the next reply of any Claude Code session.';
    return { state: 'done', text: read ? (setup.statusLine === 'wrapped' ? 'Read through the status line, yours kept.' : 'Read from the status line.') : waiting };
  }
  if (setup.statusLine === 'stale') {
    return { state: 'needs-you', text: 'Its status line runs a Bulbboard or a node that is gone, so no readings arrive.' };
  }
  if (setup.statusLine === 'other') {
    return read ? { state: 'done', text: 'Readings arrive through your own status line.' } : { state: 'needs-you', text: 'Your own status line does not feed it.' };
  }
  // Readings stay for days after the status line was removed (TIMING.limitsMaxAgeMs): they are old, and the page shows none of them.
  if (read) return { state: 'todo', text: 'No status line now: the last reading is old and gets no newer.' };
  const pauses = (limits.pauseAt?.fiveHour ?? 0) > 0 || (limits.pauseAt?.sevenDay ?? 0) > 0;
  return { state: 'todo', text: `No status line, so usage is unknown${pauses ? ' and nothing pauses' : ''}.` };
}

/**
 * The state of one item of a guide step's change list: the one place that decides it. The server says whether the
 * change can be made (canApply) or not here (unavailable); the rest is what is set up now. Plan usage is not "nothing left
 * to write": a status line of your own that does not feed it needs you, and switching Plan usage on keeps it and adds the
 * reading; so does a Bulbboard one whose script is gone (switching on points it at this install); one that cannot be
 * written (settings.json unreadable, a run from npx) needs you with nothing to switch; readings that arrive make it done
 * (usageState).
 * @param {{ id: string, canApply: boolean, unavailable: string | null, fix?: string | null }} item
 * @param {{ statusLine: 'bulbboard' | 'wrapped' | 'stale' | 'other' | 'none' } | null | undefined} setup
 * @param {{ readAt: number | null, pauseAt?: { fiveHour: number, sevenDay: number } }} limits
 * @returns {'done' | 'todo' | 'needs-you' | 'unavailable'}
 */
export function setupItemState(item, setup, limits) {
  if (item.unavailable) return 'unavailable';
  if (item.id === 'statusline' && setup) {
    const { state } = usageState(setup, limits);
    // What can be written changes nothing about where plan usage stands (the sidebar says the same): a line that works is
    // done, though the server could still point it at this install or wrap your own; where nothing can be written, a
    // missing status line needs you.
    if (item.canApply) return state;
    return state === 'todo' ? 'needs-you' : state;
  }
  // A change that fixes something wrong (an old command that hides the installed one) needs you; one that switches a power on is to do.
  return item.canApply ? (item.fix ? 'needs-you' : 'todo') : 'done';
}

/**
 * The switch of a power: on when it is set up (its lamp says done), off when it is not. Flipping it on makes the change,
 * flipping it off takes the change back (it replaces Undo). It cannot be flipped where there is nothing to make or to
 * take back (a status line of your own that feeds plan usage already, a power this system does not have).
 * @param {{ canApply: boolean, canUndo: boolean, unavailable: string | null }} item
 * @param {'done' | 'todo' | 'needs-you' | 'unavailable'} state setupItemState of the item
 * @returns {{ on: boolean, flip: 'apply' | 'undo' | null }}
 */
export function setupSwitch(item, state) {
  if (state === 'done') return { on: true, flip: item.canUndo ? 'undo' : null };
  return { on: false, flip: state !== 'unavailable' && item.canApply ? 'apply' : null };
}

/**
 * The button that clears what needs you, where one change does it, named by what it does: an old command that hides the
 * installed one (the server names it), a status line of your own that does not feed plan usage, one whose Bulbboard or node
 * is gone. Null elsewhere, where the item has its switch. Once the change is made the item is done, and its switch (on)
 * takes it back.
 * @param {{ id: string, canApply: boolean, unavailable: string | null, fix?: string | null }} item
 * @param {{ statusLine: 'bulbboard' | 'wrapped' | 'stale' | 'other' | 'none' } | null | undefined} setup
 * @param {'done' | 'todo' | 'needs-you' | 'unavailable'} state setupItemState of the item
 * @returns {string | null}
 */
export function setupFix(item, setup, state) {
  if (state !== 'needs-you' || !item.canApply || item.unavailable) return null;
  if (item.fix) return item.fix;
  if (item.id !== 'statusline' || !setup) return null;
  if (setup.statusLine === 'other') return 'Add the reading to my status line';
  return setup.statusLine === 'stale' ? 'Point it at this install' : null;
}

/**
 * A step's state from its items', so the step's lamp and its items' lamps never disagree: what needs you first, then
 * what is to do, else done. An item that is not available here counts for nothing; null when there is no item left to go by.
 * @param {Array<'done' | 'todo' | 'needs-you' | 'unavailable'>} states
 * @returns {'done' | 'todo' | 'needs-you' | null}
 */
export function stepFromItems(states) {
  const counted = states.filter((s) => s !== 'unavailable');
  if (counted.length === 0) return null;
  return counted.includes('needs-you') ? 'needs-you' : counted.includes('todo') ? 'todo' : 'done';
}

/**
 * The lamp and the word of a setup state, the board's lamp language: lit gold is set up or works, unlit is not set up
 * yet, rose is broken or needs you; the word says the same for a screen reader and for colour-blind eyes.
 * @param {'done' | 'todo' | 'needs-you' | 'unavailable'} state
 * @returns {{ lamp: import('./dom.js').LampState, word: string }}
 */
export function setupMark(state) {
  if (state === 'done') return { lamp: 'busy', word: 'done' };
  if (state === 'needs-you') return { lamp: 'warn', word: 'needs you' };
  return { lamp: 'off', word: state === 'unavailable' ? 'not available' : 'to do' };
}

/**
 * What setup has and has not done, one sentence each; also counted on the Health tab.
 * @param {*} state
 * @param {(agent: string) => string} product the agent's program as the page names it
 */
export function setupItems(state, product) {
  const { setup, limits } = state;
  if (!setup) return [];
  const command = setup.setupCommand ?? 'bulbboard setup';
  return [
    { ok: setup.claudeVersion !== null, label: product(setup.agent), text: claudeSetupText(setup) },
    (({ state, text }) => ({ ok: state === 'done', label: 'Plan usage', text }))(usageState(setup, limits)),
    skillsItem(setup.skills, command),
    parkFindingOff(setup)
      ? { ok: true, label: 'Findings', text: 'The bulbboard-park-finding skill is turned off.' }
      : { ok: setup.skill && setup.claudeMd, label: 'Findings', text: setup.skill && setup.claudeMd ? 'Sessions park findings with a skill.' : `Sessions lack the bulbboard-park-finding skill: run ${command}.` },
    loginItem(state),
  ];
}

/** A server's status as `claude mcp list` words it ("✓ Connected"); what to do about a failed one is its tile's sentence. @param {{ statusText: string }} server */
export const mcpText = (server) => server.statusText;

/** How a folder's trust stands, in one sentence. @param {*} f @param {(p: string) => string} tilde */
export function trustText(f, tilde) {
  if (f.trusted) {
    if (f.by === 'own') return 'Trusted.';
    if (f.by === 'repo') return `Trusted with its repo ${tilde(f.from)}.`;
    return `Trusted by ${tilde(f.from)}.`;
  }
  return f.refused ? 'Claude Code starts no session here.' : 'Not trusted.';
}

/** The sentence under Folder trust when ~/.claude.json cannot be read. @param {string} file @param {(p: string) => string} tilde */
export const trustErrorText = (file, tilde) => `Cannot read ${tilde(file)}.`;

/** The one sentence a trust confirmation asks, naming the folder or how many. @param {string[]} names */
export const trustAsk = (names) => (names.length === 1 ? `Trust ${names[0]} so Claude Code runs its hooks and MCP servers?` : `Trust these ${names.length} folders so Claude Code runs their hooks and MCP servers?`);

/**
 * The first line of Health › Claude Code, the one a person understands: it works with this version, or how many
 * surfaces changed. A check that could not be told (null: a version newer than the recorded --help, no reading yet) is
 * no problem and is not counted; the full list is behind Details (claudeChecks).
 * @param {{ version: string | null, checks: Array<{ ok: boolean | null }> }} report
 * @param {string} [product] the agent's name
 */
export function claudeLine(report, product = 'Claude Code') {
  const changed = report.checks.filter((c) => c.ok === false).length;
  const name = `${product}${report.version ? ` ${report.version}` : ''}`;
  return changed ? `${name}: ${changed} ${changed === 1 ? 'surface' : 'surfaces'} changed.` : `Works with ${name}`;
}

/**
 * What needs the person under the first line, each with what to do: the checks that failed, in one short sentence
 * with the heading of docs/health.md that says what to do.
 * @param {{ checks: Array<{ ok: boolean | null, surface: string, detail?: string, short?: string, docs?: string }> }} report
 * @returns {Array<{ surface: string, text: string, docs: string, detail?: string }>}
 */
export function claudeNeeds(report) {
  return report.checks
    .filter((c) => c.ok === false)
    .map((c) => ({ surface: c.surface, text: c.short ?? 'Claude Code changed something Bulbboard reads.', docs: c.docs ?? 'changed-surface', detail: c.detail }));
}

/**
 * The full checkup, for Details: every check with a plain word (a check that could not be told is "not checked", not a
 * question mark).
 * @param {{ checks: Array<{ ok: boolean | null, surface: string, detail: string }> }} report
 * @returns {Array<{ state: 'ok' | 'bad' | 'quiet', word: string, surface: string, detail: string }>}
 */
export function claudeChecks(report) {
  return report.checks.map((c) => ({ state: c.ok === false ? 'bad' : c.ok ? 'ok' : 'quiet', word: c.ok === false ? 'changed' : c.ok ? 'ok' : 'not checked', surface: c.surface, detail: c.detail }));
}

/**
 * The Keep awake panel's one line (the dialog keeps its longer words: awakeNow in awake.js).
 * @param {KeepAwakeStatus} status state.keepAwake
 * @param {number} working sessions at work now
 * @returns {{ lamp: LampState, text: string, detail?: string }}
 */
export function awakeLine(status, working = 0) {
  const tool = status.tool ?? 'caffeinate';
  const at = (/** @type {number} */ ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (status.problem) return { lamp: 'warn', text: `${tool} could not run.`, detail: status.problem };
  if (status.mode === 'off') return { lamp: 'off', text: 'Sleep is allowed.' };
  if (!status.running) return { lamp: 'off', text: 'Nothing holds it awake now.' };
  if (status.mode !== 'always' && status.stopsAt) return { lamp: 'ok', text: `Awake until ${at(status.stopsAt)} unless a session starts.` };
  return { lamp: 'ok', text: working > 0 ? 'Awake while sessions work.' : 'Awake.' };
}

/** @typedef {{ tone: 'bad' | 'warn', title: string, text: string, docs?: string, tip?: string, action?: { label: string, name: string } | null, passing?: boolean, informational?: boolean, word?: string, details?: string[] }} HealthTile */

/**
 * What the Health lamp counts: the tiles that ask the person to act (bad, or warn with something to do), not the ones
 * that pass by themselves (a check running) or only inform (a folder in iCloud, a WSL note, a listed mod, a warning).
 * One source with the tiles Health draws, so the lamp and the view cannot drift.
 * @param {HealthTile[]} tiles
 * @returns {{ n: number, bad: boolean }}
 */
export function healthCount(tiles) {
  const asking = tiles.filter((t) => !t.passing && !t.informational);
  return { n: asking.length, bad: asking.some((t) => t.tone === 'bad') };
}

/**
 * The problems Health shows as tiles, each one sentence and at most one action (a link to docs/health.md, or a
 * button the server names). `tone` is bad or warn; `tip` is the long text, kept as a tooltip.
 * @param {*} state
 * @param {{ tilde: (p: string) => string, setup: Array<{ ok: boolean, unavailable?: boolean, label: string, text: string }>, untrusted: Array<{ kind: string, folder: string }> }} ctx
 * @returns {HealthTile[]}
 */
export function healthTiles(state, { tilde, setup, untrusted }) {
  /** @type {HealthTile[]} */
  const tiles = [];
  for (const server of state.mcp ?? []) {
    if (server.health === 'failed' || server.health === 'needs-auth') {
      tiles.push({ tone: server.health === 'failed' ? 'bad' : 'warn', title: server.name.replace(/^claude\.ai /, ''), text: MCP_HINT[server.health] ?? '' });
    }
  }
  for (const need of state.checkup ? claudeNeeds(state.checkup) : []) {
    tiles.push({ tone: 'bad', title: need.surface, text: need.text, docs: need.docs, tip: need.detail });
  }
  for (const item of setup.filter((i) => !i.ok && !i.unavailable)) tiles.push({ tone: 'warn', title: item.label, text: item.text, docs: 'setup' });
  for (const [name, source] of Object.entries(state.sources)) {
    if (source.error) {
      tiles.push({ tone: 'bad', title: `${name.charAt(0).toUpperCase()}${name.slice(1)} could not be read`, text: source.updatedAt ? 'Older data is shown meanwhile.' : 'There is no data for it yet.', docs: 'data-sources', tip: source.error });
    }
  }
  if (state.cleanup?.error) tiles.push({ tone: 'bad', title: 'Removing stopped sessions failed', text: 'The latest cleanup run failed.', docs: 'stopped-sessions', tip: state.cleanup.error });
  if (state.leftovers?.error) tiles.push({ tone: 'bad', title: 'Ending leftover processes failed', text: 'The latest clean-up run failed.', docs: 'leftover-processes', tip: state.leftovers.error });
  if (state.settings.restartNeeded.length) tiles.push({ tone: 'warn', title: 'Restart Bulbboard', text: 'A setting applies after a restart.' });
  // Law research: the server words it (src/healthTile.ts lawSandboxTile).
  if (state.lawResearch) {
    const t = state.lawResearch;
    tiles.push({ tone: t.tone, title: t.title, text: t.cause, docs: t.action ? undefined : 'law-research', tip: t.fix ?? undefined, action: t.action, passing: t.passing });
  }
  // A session sent a person-only request as the page and was refused: the server words it (src/personOnly.ts).
  if (state.personOnly) tiles.push({ tone: state.personOnly.tone, title: state.personOnly.title, text: state.personOnly.cause, docs: 'refused-requests', tip: state.personOnly.fix ?? undefined });
  // Claude Code's configuration changed since the person last saw it and the hold is on: workers wait for the button
  // or the person's words in the chat (src/configWatch.ts), and what changed in each file is folded under the tile.
  if (state.configChange) tiles.push({ tone: state.configChange.tone, title: state.configChange.title, text: state.configChange.cause, tip: state.configChange.fix ?? undefined, action: state.configChange.action, word: state.configChange.word, details: state.configChange.details });
  // The changes Claude Code made by itself that held no worker: a quiet tile under it, counted nowhere.
  // The newest changes of any other kind that hold no worker now (not held, or acknowledged): the same quiet tile.
  for (const quiet of [state.configPassed, state.configSeen]) {
    if (quiet) tiles.push({ tone: quiet.tone, title: quiet.title, text: quiet.cause, tip: quiet.fix ?? undefined, word: quiet.word, details: quiet.details, informational: quiet.informational });
  }
  // The Bulbboard Mac app runs and macOS denied its notifications: the server words it (src/healthTile.ts appNotificationsTile).
  if (state.appNotifications) {
    const n = state.appNotifications;
    tiles.push({ tone: n.tone, title: n.title, text: n.cause, tip: n.fix ?? undefined, action: n.action });
  }
  // Push and open pull requests without asking is on and gh is not ready for it: the server words it (src/ghReady.ts).
  if (state.ghReady) tiles.push({ tone: state.ghReady.tone, title: state.ghReady.title, text: state.ghReady.cause, docs: 'github-cli', tip: state.ghReady.fix ?? undefined });
  for (const f of untrusted) {
    const what = f.kind === 'reviews' ? 'Reviews' : 'The orchestrator';
    tiles.push({ tone: 'warn', title: `Claude Code does not trust the ${f.kind === 'reviews' ? 'reviews' : 'orchestrator'} folder`, text: `${what} cannot start in ${tilde(f.folder)}.`, docs: 'folder-trust' });
  }
  const report = state.checkup;
  for (const f of report?.folders ?? []) tiles.push({ tone: 'warn', title: `Repo folder ${tilde(f.path)}`, text: 'macOS or iCloud may get in its way.', docs: 'protected-folders', informational: true });
  if (report?.wsl) tiles.push({ tone: 'warn', title: 'WSL: idle shutdown', text: 'WSL may stop while sessions run.', docs: 'wsl', informational: true, tip: [report.wsl.idle, report.wsl.files].filter(Boolean).join(' ') });
  if (report?.mods) tiles.push({ tone: 'warn', title: 'Worker guard: Claude Code mods', text: `${report.mods.mods.length === 1 ? 'A mod' : `${report.mods.mods.length} mods`} can switch off the worker guard.`, docs: 'mods', informational: true, tip: [report.mods.text, report.mods.advice].filter(Boolean).join(' ') });
  for (const w of state.warnings ?? []) tiles.push({ tone: 'warn', title: 'Bulbboard warns', text: 'One thing it read looked wrong.', docs: 'warnings', informational: true, tip: w });
  return tiles;
}
