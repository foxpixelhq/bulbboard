// @ts-check
// The demo build only (npm run demo, the GitHub Pages site): answers the page's API calls from
// demo-state.json, made-up data written by src/demo.ts. Its times are moved to now, and a few
// actions change the data so the page can be tried. Nothing runs and nothing leaves the browser.

import { newestFirst } from './decision-order.js';

/** @import { DemoState } from '../src/demo.ts' */

const DAY = 86_400_000;

// ?lang=en-US formats dates in that language instead of the browser's (the README screenshots).
const lang = new URLSearchParams(location.search).get('lang');
if (lang && /^[a-z]{2}(-[A-Z]{2})?$/.test(lang)) {
  for (const method of /** @type {const} */ (['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'])) {
    const original = Date.prototype[method];
    Date.prototype[method] = /** @this {Date} @param {Intl.LocalesArgument} [locales] @param {Intl.DateTimeFormatOptions} [options] */ function (locales, options) {
      return original.call(this, locales === undefined || (Array.isArray(locales) && locales.length === 0) ? lang : locales, options);
    };
  }
}
const NOTHING = 'This is the demo with made-up data, so nothing ran. Install Bulbboard to drive your own sessions.';
/**
 * The demo's data, read on the first call (answer); the actions below take it as `state`.
 * @type {DemoState | null}
 */
let loaded = null;
/**
 * Findings marked done or dropped here: the state only counts them, like the server's.
 * @type {NonNullable<DemoState['findings']>['items']}
 */
const closedFindings = [];
/** @param {{ status: string }} f */
const openFinding = (f) => ['new', 'proposed', 'accepted'].includes(f.status);

/**
 * Every epoch timestamp moves by `delta`, every day label by whole days, so "2 min ago" stays true.
 * @param {unknown} value
 * @param {number} delta
 * @param {string} [key]
 * @returns {unknown}
 */
function moveToNow(value, delta, key = '') {
  if (Array.isArray(value)) return value.map((v) => moveToNow(v, delta));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, moveToNow(v, delta, k)]));
  }
  if (typeof value === 'number' && value > 1.5e12 && value < 4e12) return value + delta;
  if (typeof value === 'string' && key === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y = 0, m = 1, d = 1] = value.split('-').map(Number);
    const moved = new Date(y, m - 1, d + Math.round(delta / DAY));
    return `${moved.getFullYear()}-${String(moved.getMonth() + 1).padStart(2, '0')}-${String(moved.getDate()).padStart(2, '0')}`;
  }
  if (typeof value === 'string' && key === 'createdAt' && !Number.isNaN(Date.parse(value))) {
    return new Date(Date.parse(value) + delta).toISOString();
  }
  return value;
}

/** @returns {Promise<DemoState>} */
async function load() {
  const data = await (await fetch('demo-state.json')).json();
  return /** @type {DemoState} */ (moveToNow(data, Date.now() - data.generatedAt));
}

/**
 * What the server would answer to a call of the page.
 * @param {string} path
 * @param {{ body?: string }} [init]
 */
export async function answer(path, init = {}) {
  loaded ??= await load();
  const state = loaded;
  if (path === '/api/state') {
    const now = Date.now();
    state.generatedAt = now;
    for (const source of Object.values(state.sources)) if (source.updatedAt) source.updatedAt = now - 4000;
    return { ok: true, body: structuredClone(state) };
  }
  if (path.startsWith('/api/actions/')) {
    const result = act(state, path.slice('/api/actions/'.length), init.body ? JSON.parse(init.body) : {});
    recount(state);
    return { ok: result.ok, body: result };
  }
  return { ok: true, body: { ok: true } };
}

/**
 * One action of the page, done on the demo's data.
 * @param {DemoState} state
 * @param {string} name
 * @param {Record<string, any>} body
 */
function act(state, name, body) {
  // The demo's state always has its findings (src/demo.ts).
  const findings = /** @type {NonNullable<DemoState['findings']>} */ (state.findings);
  const guardrail = state.guardrails.items.find((l) => l.id === body.id);
  switch (name) {
    case 'guardrails.approve':
      // A list (Approve 2 in Guardrails, and a tile's Approve) hands back its inverse, as the server does; `approved: false` is Undo.
      if (Array.isArray(body.ids)) {
        const unapprove = body.approved === false;
        const chosen = state.guardrails.items.filter((l) => body.ids.includes(l.id) && (unapprove ? l.approved && l.retiredAt === null : !l.approved && !l.autoActive && l.retiredAt === null));
        for (const l of chosen) l.approved = !unapprove;
        const ids = chosen.map((l) => l.id);
        return { ok: true, message: `${ids.length} ${ids.length === 1 ? 'guardrail' : 'guardrails'} ${unapprove ? 'back to waiting for approval' : 'approved'}.`, ids, undo: !unapprove && ids.length ? { action: 'guardrails.approve', body: { ids, approved: false } } : null };
      }
      if (guardrail) guardrail.approved = true;
      return { ok: true, message: 'Approved. New sessions start with it.' };
    case 'guardrails.promote':
      if (guardrail?.repo) {
        guardrail.promoted = true;
        guardrail.proposedGlobal = false;
      }
      return { ok: true, message: 'Global now: every new session gets it once it is approved.' };
    case 'guardrails.demote':
      if (guardrail) guardrail.promoted = false;
      return { ok: true, message: `Back in ${guardrail?.repo}: only its workers get it.` };
    case 'guardrails.retire':
      if (guardrail) guardrail.retiredAt = body.retired === false ? null : Date.now();
      return { ok: true, message: body.retired === false ? 'Restored.' : 'Retired. New sessions no longer get it.' };
    case 'guardrails.add': {
      if (!String(body.rule ?? '').trim() || !String(body.mistake ?? '').trim()) return { ok: false, message: 'Write the rule and what went wrong.' };
      const id = Math.random().toString(16).slice(2, 10).padEnd(8, '0');
      state.guardrails.items.push({ id, rule: body.rule.trim(), mistake: body.mistake.trim(), repo: null, by: state.operator, createdAt: Date.now(), approved: true, retiredAt: null, recurred: 0, promoted: false, proposedGlobal: false });
      return { ok: true, message: `Guardrail ${id} saved. New sessions start with it.` };
    }
    case 'decisions.confirm':
    case 'decisions.edit':
    case 'decisions.retire': {
      const decision = state.decisions.items.find((d) => d.id === body.id);
      if (!decision) return { ok: false, message: `No decision ${body.id}.` };
      if (name === 'decisions.confirm') { if (decision.confirmedAt === null) Object.assign(decision, { confirmedAt: Date.now(), confirmedBy: 'page', quoteAt: null, confirmedBatch: null }); }
      else if (name === 'decisions.edit') Object.assign(decision, { text: String(body.text ?? '').trim() || decision.text, quote: String(body.quote ?? '').trim() || null, editedAt: Date.now(), confirmedAt: decision.confirmedAt ?? Date.now(), confirmedBy: 'page', quoteAt: null, confirmedBatch: null });
      else Object.assign(decision, body.retired === false ? { retiredAt: null, retiredReason: null, retiredBatch: null } : { retiredAt: Date.now(), retiredReason: 'manual', retiredBatch: null });
      return { ok: true, message: 'Saved.' };
    }
    case 'decisions.pin': {
      const decision = state.decisions.items.find((d) => d.id === body.id);
      if (!decision) return { ok: false, message: `No decision ${body.id}.` };
      decision.pinned = body.pinned !== false;
      if (decision.pinned && decision.retiredAt !== null) Object.assign(decision, { retiredAt: null, retiredReason: null, retiredBatch: null, restoredAt: Date.now() });
      return { ok: true, message: decision.pinned ? `${decision.id} is pinned: it never ages out, and Clear unpinned leaves it.` : `${decision.id} is not pinned any more.` };
    }
    case 'decisions.clear': {
      const shown = new Set(Array.isArray(body.ids) ? body.ids : []);
      const batch = `b${Date.now()}`;
      const cleared = state.decisions.items.filter((d) => shown.has(d.id) && d.retiredAt === null && !d.pinned && d.confirmedAt !== null);
      for (const d of cleared) Object.assign(d, { retiredAt: Date.now(), retiredReason: 'cleared', retiredBatch: batch });
      return { ok: true, message: `${cleared.length} ${cleared.length === 1 ? 'decision' : 'decisions'} retired. They stay under Retired.`, batch: cleared.length ? batch : null, ids: cleared.map((d) => d.id) };
    }
    case 'decisions.confirmAll': {
      // As the server: only the waiting ones among the ids shown, in one batch.
      const shown = new Set(Array.isArray(body.ids) ? body.ids : []);
      const batch = `b${Date.now()}`;
      const confirmed = state.decisions.items.filter((d) => shown.has(d.id) && d.retiredAt === null && d.confirmedAt === null);
      for (const d of confirmed) Object.assign(d, { confirmedAt: Date.now(), confirmedBy: 'page', quoteAt: null, confirmedBatch: batch });
      return { ok: true, message: confirmed.length ? `${confirmed.length} ${confirmed.length === 1 ? 'decision' : 'decisions'} confirmed.` : 'Nothing to confirm: what was shown is confirmed or retired already.', batch: confirmed.length ? batch : null, ids: confirmed.map((d) => d.id) };
    }
    case 'decisions.undoConfirmAll': {
      const members = state.decisions.items.filter((d) => body.batch && d.confirmedBatch === body.batch);
      if (members.length === 0) return { ok: false, code: 'not-found', message: 'Nothing is left to undo: those decisions were confirmed or corrected one by one since.' };
      for (const d of members) Object.assign(d, { confirmedAt: null, confirmedBy: null, confirmedBatch: null });
      return { ok: true, message: `${members.length} ${members.length === 1 ? 'decision waits' : 'decisions wait'} for your Confirm again.`, ids: members.map((d) => d.id) };
    }
    case 'decisions.undoClear': {
      const members = state.decisions.items.filter((d) => d.retiredBatch === body.batch && (d.retiredReason === 'cleared' || d.retiredReason === 'aged') && d.retiredAt !== null);
      if (members.length === 0) return { ok: false, code: 'not-found', message: 'Nothing is left to undo: those decisions are in force again or gone.' };
      // As the server: as many as fit under the newest unpinned ones, newest first; the rest stay retired in their batch.
      const kept = state.decisions.recentKept;
      const recent = state.decisions.items.filter((d) => d.retiredAt === null && !d.pinned).length;
      const room = Math.max(0, kept - recent);
      if (room === 0) return { ok: false, code: 'invalid', message: `Undo does not fit: ${recent} newer decisions are in force now, and ${kept} is the most. Retire some and press Undo again, or Restore the ones you need one by one.` };
      const back = members.sort(newestFirst).slice(0, room);
      for (const d of back) Object.assign(d, { retiredAt: null, retiredReason: null, retiredBatch: null });
      const left = members.length - back.length;
      return { ok: true, message: `${back.length} ${back.length === 1 ? 'decision' : 'decisions'} in force again.${left ? ` ${left} stay retired: ${kept} unpinned ones are in force.` : ''}`, ids: back.map((d) => d.id), left };
    }
    case 'findings.setStatus': {
      const finding = [...findings.items, ...closedFindings].find((f) => f.file === body.file);
      if (!finding) return { ok: false, message: 'That finding no longer exists or is not valid JSON.' };
      finding.status = body.status;
      findings.items = [...findings.items, ...closedFindings].filter(openFinding);
      const closed = [...closedFindings, finding].filter((f, i, all) => !openFinding(f) && all.indexOf(f) === i);
      closedFindings.splice(0, closedFindings.length, ...closed);
      findings.closed = closedFindings.length;
      return { ok: true, message: 'Saved.' };
    }
    case 'findings.read': {
      // As the server: with a repo, the findings of a local type (security) of that repo, whole; the state only counts them.
      if (typeof body.repo === 'string') {
        const known = state.repos.find((r) => r.path === body.repo || r.name === body.repo);
        const refs = known ? [known.path, known.name] : [body.repo];
        const mine = (state.demo.localFindings ?? []).filter((f) => (body.repo === 'none' ? f.repo === null : f.repo !== null && refs.includes(f.repo)));
        return { ok: true, message: 'Read.', findings: structuredClone(mine) };
      }
      const finding = [...findings.items, ...closedFindings].find((f) => f.file === body.file);
      return finding ? { ok: true, message: 'Read.', finding } : { ok: false, message: 'That finding no longer exists.' };
    }
    case 'findings.closed':
      return { ok: true, message: 'Read.', items: structuredClone(closedFindings) };
    case 'reviews.read': {
      const text = state.demo.reports?.[body.id];
      return text ? { ok: true, message: 'Read.', text } : { ok: false, message: 'No report yet. No seat has reported yet.' };
    }
    case 'reviews.seen': {
      if (Array.isArray(body.ids)) {
        const unread = body.seen === false;
        const chosen = state.reviews.items.filter((r) => body.ids.includes(r.id) && (unread ? r.seenAt !== null : r.seenAt === null && ['done', 'failed', 'stopped'].includes(r.status)));
        for (const r of chosen) r.seenAt = unread ? null : Date.now();
        const ids = chosen.map((r) => r.id);
        return { ok: true, message: `${chosen.length} ${chosen.length === 1 ? 'review' : 'reviews'} marked as ${unread ? 'unread' : 'read'}.`, ids, undo: !unread && ids.length ? { action: 'reviews.seen', body: { ids, seen: false } } : null };
      }
      const review = state.reviews.items.find((r) => r.id === body.id);
      if (!review) return { ok: false, message: 'No review has that id.' };
      review.seenAt = body.seen === false ? null : Date.now();
      return { ok: true, message: body.seen === false ? 'Marked as unread.' : 'Marked as read.' };
    }
    case 'reviews.start':
      return { ok: true, message: 'This is the demo with made-up data, so no review started. Install Bulbboard to review your own work.' };
    case 'sessions.read': {
      const text = state.demo.reads?.[body.id ?? body.session];
      return text ? { ok: true, message: 'Read.', text } : { ok: true, message: NOTHING };
    }
    case 'guide.tour':
      state.guide = { ...state.guide, tour: 'seen' };
      return { ok: true, message: 'Tour seen. Start it again from Settings.' };
    case 'agents.matrix':
      return state.demo.agents ? { ok: true, message: 'Read.', ...structuredClone(state.demo.agents) } : { ok: false, message: 'This demo has no agents to show.' };
    case 'agents.remove': {
      // As src/agentRemoval.ts answers, by the id alone; nothing moves on a demo page.
      const rows = state.demo.agents ? [...state.demo.agents.agents.rows, ...state.demo.agents.skills.rows] : [];
      const row = rows.find((r) => r.sources.some((s) => s.id === body.id));
      const source = row?.sources.find((s) => s.id === body.id);
      if (!row || !source) return { ok: false, code: 'not-found', message: 'No agent or skill has that id now. Refresh the page and look again.' };
      if (!source.removal.allowed) return { ok: false, code: 'forbidden', message: source.removal.reason };
      const target = source.removal.target;
      const archived = `${state.demo.agents?.archive}/20261114-102030-${row.name.replace(/[^\w.-]+/g, '-')}-d3m0aa/${target.split('/').pop()}`;
      return { ok: true, message: `Moved ${target} to ${archived}. (A demo: nothing moved.)`, from: target, archived, undo: `demo-${body.id}`, name: row.name };
    }
    case 'agents.hide':
    case 'agents.unhide': {
      // As the server's: only names with no definition are hidden; kept for this page load.
      if (!state.demo.agents) return { ok: false, message: 'This demo has no agents to show.' };
      const hidden = (state.demo.agents.hidden ??= { agents: [], skills: [] });
      const kind = body.kind === 'skills' ? 'skills' : 'agents';
      const rows = state.demo.agents[kind].rows;
      const asked = Array.isArray(body.names) ? body.names : typeof body.name === 'string' ? [body.name] : name === 'agents.unhide' ? hidden[kind] : [];
      if (name === 'agents.hide') {
        const bad = asked.find((n) => !rows.some((r) => r.name === n && r.sources.length === 0));
        if (asked.length === 0 || bad !== undefined) return { ok: false, code: 'not-found', message: 'No agent or skill with no definition is called that now.' };
        hidden[kind] = [...new Set([...hidden[kind], ...asked])].sort();
      } else {
        hidden[kind] = hidden[kind].filter((n) => !asked.includes(n));
      }
      return { ok: true, message: name === 'agents.hide' ? 'Hidden.' : 'Shown again.', hidden: structuredClone(hidden) };
    }
    case 'agents.restore':
      return typeof body.undo === 'string' && body.undo.startsWith('demo-') ? { ok: true, message: 'Moved it back.', restored: '' } : { ok: false, code: 'not-found', message: 'Nothing to undo.' };
    case 'orchestrator.open':
      return { ok: true, message: 'Opened Orchestrator.', terminal: state.terminals[0] };
    case 'settings.pace': {
      // A Work pace level sets its five values on the page, so the control can be tried; nothing is kept. The
      // answer is what the server's is: its message and the level the values read as.
      const pace = state.settings.workPace;
      const level = pace.levels.find((l) => l.id === body.level);
      if (body.level === 'custom') {
        const label = pace.levels.find((l) => l.id === pace.level)?.label;
        const message = label ? `The values below are ${label}, so that is what it reads as. Change one of them and it reads as Custom.` : 'Custom: the values below are your own. Change them there.';
        return { ok: true, message, level: pace.level };
      }
      if (!level) return { ok: false, code: 'invalid', message: `There is no Work pace called "${body.level}".` };
      Object.assign(state.settings.values, level.values);
      pace.level = level.id;
      return { ok: true, message: `Work pace: ${level.label}. Saved on this demo page until you reload it. Nothing ran.`, level: level.id };
    }
    case 'settings.update': {
      // Hide Team offers changes on the page too, so the Team section can be seen going and coming back.
      // (The Settings dialog sends every field, so this one is read among them.)
      if (body.hideTeamOffers === 'on' || body.hideTeamOffers === 'off') {
        state.settings.values.hideTeamOffers = body.hideTeamOffers;
        return { ok: true, message: 'Saved on this demo page until you reload it. Nothing ran.' };
      }
      // Keep awake changes on the page, so its button and dialog can be tried; nothing else is kept.
      const mode = body.keepAwake;
      const spec = /** @type {Extract<DemoState['settings']['specs'][number], { kind: 'choice' }>} */ (state.settings.specs.find((s) => s.key === 'keepAwake'));
      const modes = spec.options.map((o) => o.value);
      if (!modes.includes(mode) || Object.keys(body).length !== 1) {
        return { ok: true, message: 'The demo keeps nothing, so this was not saved.' };
      }
      const running = mode === 'always' || (mode === 'while-working' && state.keepAwake.working > 0);
      state.settings.values.keepAwake = mode;
      state.keepAwake = { ...state.keepAwake, mode, running, since: running ? (state.keepAwake.since ?? Date.now()) : null, stopsAt: null };
      return { ok: true, message: 'Saved on this demo page until you reload it. Nothing ran.' };
    }
    case 'repos.hide':
    case 'repos.show': {
      const repo = state.repos.find((r) => r.path === body.repo);
      if (!repo) return { ok: false, message: 'No such repo.' };
      repo.hidden = name === 'repos.hide';
      return { ok: true, message: repo.hidden ? `${repo.name} is hidden until you reload the demo.` : 'Shown again.' };
    }
    case 'sessions.remove': {
      const session = state.repos.flatMap((r) => r.sessions).find((s) => s.id === body.id);
      if (!session) return { ok: false, message: 'No background session has that name or id.' };
      for (const repo of state.repos) repo.sessions = repo.sessions.filter((s) => s !== session);
      state.needsYou = state.needsYou.filter((n) => !('sessionId' in n && n.sessionId === session.sessionId));
      if (session.live) state.fleet.liveBackground -= 1;
      return { ok: true, message: `Removed ${session.name} from this demo page. Nothing ran, and it is back when you reload.` };
    }
    case 'tasks.new':
      return newTask(state, body);
    case 'tasks.edit':
      return editTask(state, body);
    default:
      return { ok: true, message: NOTHING };
  }
}

/**
 * New task, kept on the page until it reloads, as the server's tasks.new would keep it.
 * @param {DemoState} state
 * @param {Record<string, any>} body
 */
function newTask(state, body) {
  const title = String(body.title ?? '').replace(/\s+/g, ' ').trim();
  if (!title) return { ok: false, message: 'Give the task a title.' };
  const items = state.tasks.items;
  const repo = state.repos.find((r) => r.path === body.repo);
  const now = Date.now();
  const id = `t${Math.max(0, ...items.map((t) => Number(t.id.slice(1)))) + 1}`;
  const task = /** @type {DemoState['tasks']['items'][number]} */ ({
    id,
    title,
    note: String(body.note ?? '').replace(/\s+/g, ' ').trim(),
    state: 'next',
    order: 0,
    worker: null,
    sessionId: null,
    repo: repo ? { name: repo.name, path: repo.path } : null,
    model: null,
    effort: null,
    branch: null,
    release: null,
    addedAt: now,
    startedAt: null,
    finishedAt: null,
    addedBy: { kind: 'page' },
    changes: [],
    session: null,
    steps: null,
  });
  const firstNext = items.findIndex((t) => t.state === 'next');
  const at = body.next === true ? (firstNext === -1 ? items.length : firstNext) : items.length;
  items.splice(at, 0, task);
  items.forEach((t, i) => (t.order = i + 1));
  return { ok: true, message: `Added ${id}: ${title}. The demo keeps it until you reload.` };
}

/**
 * A task's title and note, kept on the page until it reloads, with the server's limits and words (src/tasks.ts).
 * @param {DemoState} state
 * @param {Record<string, any>} body
 */
function editTask(state, body) {
  const task = state.tasks.items.find((t) => t.id === body.id);
  if (!task) return { ok: false, code: 'not-found', message: `No task ${body.id}.` };
  const oneLine = (/** @type {unknown} */ v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const title = body.title === undefined ? task.title : oneLine(body.title);
  if (title === '') return { ok: false, code: 'invalid', message: 'Give the task a title.' };
  if (title.length > 120) return { ok: false, code: 'invalid', message: 'A title is at most 120 characters; put the rest in --note.' };
  const note = body.note === undefined ? task.note : oneLine(body.note);
  if (note.length > 240) return { ok: false, code: 'invalid', message: `A note is at most 240 characters (${note.length} given): two short sentences. Put the rest in --details, which only the orchestrator reads.` };
  task.title = title;
  task.note = note;
  return { ok: true, message: `${task.id} is changed: ${title}. The demo keeps it until you reload.` };
}

/**
 * Keeps "Calls for you" in step with the demo actions above, the way the server computes it.
 * @param {DemoState} state
 */
function recount(state) {
  const keep = state.needsYou.filter((n) => !['findings', 'guardrails', 'review-rejected'].includes(n.kind));
  const fresh = (state.findings?.items ?? []).filter((f) => f.status === 'new').length;
  // As the server's guardrails need: a global proposal only (src/state.ts).
  const proposed = state.guardrails.items.filter((l) => !l.approved && l.retiredAt === null && (!l.repo || l.promoted)).length;
  // At the cap the weakest global guardrail is proposed for retiring, as the server's retireCandidate: the fewest recurrences, then the oldest.
  const globals = state.guardrails.items.filter((l) => l.approved && l.retiredAt === null && (!l.repo || l.promoted));
  state.guardrails.suggestRetire = globals.length >= state.guardrails.max ? [...globals].sort((a, b) => a.recurred - b.recurred || a.createdAt - b.createdAt)[0]?.id ?? null : null;
  // A finished review not yet marked as read that rejects something, as the server's rejectedReview.
  const rejected = (state.reviews?.items ?? [])
    .filter((r) => r.seenAt === null && r.status === 'done' && r.result && (r.result.verdict === 'changes-required' || r.result.verdict === 'blocked' || r.result.must > 0))
    .sort((a, b) => b.createdAt - a.createdAt);
  const newest = rejected[0];
  const newestResult = newest?.result;
  state.needsYou = /** @type {DemoState['needsYou']} */ ([
    ...keep.filter((n) => n.kind === 'waiting' || n.kind === 'duplicate' || n.kind === 'paused'),
    ...(fresh ? [{ kind: 'findings', count: fresh, weight: 'informational' }] : []),
    ...(proposed ? [{ kind: 'guardrails', count: proposed, weight: 'informational' }] : []),
    ...(newest && newestResult ? [{ kind: 'review-rejected', count: rejected.length, weight: 'informational', newest: { id: newest.id, title: newest.title, verdict: newestResult.verdict, must: newestResult.must } }] : []),
    ...keep.filter((n) => !['waiting', 'duplicate', 'paused'].includes(n.kind)),
  ]);
}
