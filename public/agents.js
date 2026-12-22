// @ts-check
// The Agents section: the agents (or skills) Claude Code can use, one tile each, grouped by where they
// come from, with how often each was used in the last 30 days and where. The server builds it
// (src/agentMatrix.ts, the action agents.matrix); this module asks for it when the section opens, not on
// every poll. A tile flips to show its description, its file and its uses per column; on the back, one of
// yours can be moved into Bulbboard's archive (agents.remove) after an in-page confirmation, with an Undo
// while the page is open. A skill Bulbboard ships is "Built in", not deletable: it can be turned off (its folder
// moves into the archive and the setting turnedOffSkills keeps it off, agents.turnOff) and on again
// (agents.turnOn); a review role cannot, and says why. Names from the transcripts that no file defines are a folded list, not tiles:
// there is nothing to delete, so each can be hidden (agents.hide) and shown again (agents.unhide), kept by
// the server. What the tiles say comes from files in repos, so it all goes in as text.

import { clock, fill, fullTime, h, plural } from './dom.js';
import { emptyView } from './empty.js';

/** @import { AgentMatrixResult, Cell, Matrix, MatrixRow } from '../src/agentMatrix.ts' */
/** @import { OriginGroup, Source } from '../src/agentOrigin.ts' */

const TABS = /** @type {const} */ ([
  { id: 'agents', label: 'Agents', one: 'agent' },
  { id: 'skills', label: 'Skills', one: 'skill' },
]);

/** The origins, in the order their groups are shown. What a chip says is sourceChip's. */
export const ORIGINS = /** @type {ReadonlyArray<{ id: OriginGroup, label: string, tip: string }>} */ ([
  { id: 'yours', label: 'Yours', tip: 'Your own files: in ~/.claude or in a repo’s .claude folder.' },
  { id: 'web', label: 'From the web', tip: 'From a plugin, installed from a marketplace.' },
  { id: 'bulbboard', label: 'Bulbboard', tip: 'Built in: the skills Bulbboard ships and installs. Each can be turned off here.' },
  { id: 'review-role', label: 'Review roles', tip: 'A role a Bulbboard review gives its seats: Bulbboard’s own (built in) or one of yours. Not agents Claude Code runs by themselves.' },
  { id: 'claude-code', label: 'Claude Code', tip: 'Built in: part of Claude Code itself.' },
  { id: 'unknown', label: 'Unknown', tip: 'Bulbboard cannot tell where it comes from; the tile says why.' },
]);
/** Said of a name that was used but has no definition file here: it does not guess which of the two it is. */
export const NO_DEFINITION_TIP = 'No definition file was found on this Mac for this name. It may be built into Claude Code, or it was removed.';
const WINDOW = 'Used in the last 30 days';
const ARCHIVE = '~/.config/bulbboard/archive/agents-and-skills';
/** Said once under the heading of the names that no file defines. */
export const UNKNOWN_NOTE = 'Names from your session history. Nothing is defined on this Mac for them, so there is nothing to delete; hide the ones you do not need.';

/**
 * What the text filter looks at: the name and the responsibility, and the whole description. Case does
 * not matter; a blank filter lets everything through.
 * @param {Pick<MatrixRow, 'name' | 'description' | 'fullDescription'>} row
 * @param {string} query
 */
export function matchesQuery(row, query) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = `${row.name}\n${row.description}\n${row.fullDescription}`.toLowerCase();
  return words.every((w) => text.includes(w));
}

/**
 * The chip for one source: where it comes from in two parts. "Built in" is what Bulbboard and Claude Code
 * ship ("Built in · Bulbboard", "Built in · Claude Code"); "Yours" is a file of your own, with where it
 * lies ("Yours · repo payments-api", "Yours · ~/.claude"); a plugin's is "From the web · <plugin>".
 * @param {Pick<Source, 'group' | 'label' | 'plugin'>} source
 * @returns {{ group: OriginGroup, label: string, detail: string }}
 */
export function sourceChip(source) {
  switch (source.group) {
    case 'yours': {
      const repo = source.label.startsWith('project') ? source.label.replace(/^project\s*/, '') : '';
      return { group: 'yours', label: 'Yours', detail: source.label === 'user' ? '~/.claude' : repo ? `repo ${repo}` : 'repo' };
    }
    case 'web':
      return { group: 'web', label: 'From the web', detail: source.plugin?.name ?? source.label };
    case 'bulbboard':
      return { group: 'bulbboard', label: 'Built in', detail: 'Bulbboard' };
    case 'claude-code':
      return { group: 'claude-code', label: 'Built in', detail: 'Claude Code' };
    case 'review-role':
      return source.label === 'your review role' ? { group: 'review-role', label: 'Yours', detail: 'review role' } : { group: 'review-role', label: 'Built in', detail: 'Bulbboard' };
    default:
      return { group: 'unknown', label: 'Unknown', detail: '' };
  }
}

/**
 * The chip on a tile: its first source's, or Unknown for a name no file defines.
 * @param {Pick<MatrixRow, 'group' | 'sources'>} row
 * @returns {{ group: OriginGroup, label: string, detail: string }}
 */
export function originChip(row) {
  const first = row.sources[0];
  return first ? sourceChip(first) : { group: 'unknown', label: 'Unknown', detail: '' };
}

/**
 * Whether every definition behind a row is a built-in skill that is turned off: sessions do not see it.
 * @param {Pick<MatrixRow, 'sources'>} row
 */
export const isTurnedOff = (row) => row.sources.length > 0 && row.sources.every((s) => s.builtin?.state === 'off');

/**
 * A name from history the person hid: a row with no definition, whose name is on the hidden list. A row with
 * a definition is never hidden, whatever the list says.
 * @param {Pick<MatrixRow, 'name' | 'sources'>} row
 * @param {string[] | undefined} hidden
 */
const isHidden = (row, hidden) => row.sources.length === 0 && Boolean(hidden?.includes(row.name));

/**
 * @param {MatrixRow} row
 * @param {{ usedOnly: boolean, query: string, hidden?: string[] }} filters
 */
const passes = (row, { usedOnly, query, hidden }) => !(usedOnly && row.total === 0) && !isHidden(row, hidden) && matchesQuery(row, query);

/**
 * The rows the person hid, with no other filter: for the list that shows them again.
 * @param {MatrixRow[]} rows
 * @param {string[]} hidden
 */
export const hiddenRows = (rows, hidden) => rows.filter((r) => isHidden(r, hidden));

/**
 * What the All / Used in 30 days switch counts: the rows that pass the text filter and are not hidden, and
 * of them the ones used in the last 30 days.
 * @param {MatrixRow[]} rows
 * @param {{ query: string, hidden?: string[] }} filters
 */
export function scopeCounts(rows, { query, hidden }) {
  const shown = rows.filter((r) => !isHidden(r, hidden) && matchesQuery(r, query));
  return { all: shown.length, used: shown.filter((r) => r.total > 0).length };
}

/**
 * The rows that pass the filters, in groups by origin, in the order of ORIGINS. A group with no row left
 * is left out; the rows keep the order the server gave them (most used first).
 * @param {MatrixRow[]} rows
 * @param {{ usedOnly: boolean, query: string, origin: 'all' | OriginGroup, hidden?: string[] }} filters
 * @returns {Array<{ key: OriginGroup, label: string, rows: MatrixRow[] }>}
 */
export function groupRows(rows, filters) {
  return ORIGINS.filter((o) => filters.origin === 'all' || filters.origin === o.id)
    .map((o) => ({ key: /** @type {OriginGroup} */ (o.id), label: o.label, rows: rows.filter((r) => r.group === o.id && passes(r, filters)) }))
    .filter((g) => g.rows.length > 0);
}

/**
 * How many tiles each origin has after the used and text filters, for the origin filter's buttons.
 * @param {MatrixRow[]} rows
 * @param {{ usedOnly: boolean, query: string, hidden?: string[] }} filters
 * @returns {Record<'all' | OriginGroup, number>}
 */
export function originCounts(rows, filters) {
  const shown = rows.filter((r) => passes(r, filters));
  /** @type {Record<string, number>} */
  const counts = { all: shown.length };
  for (const o of ORIGINS) counts[o.id] = shown.filter((r) => r.group === o.id).length;
  return /** @type {Record<'all' | OriginGroup, number>} */ (counts);
}

/**
 * The front's usage line: the uses in 30 days, the three columns with the most, and how many more.
 * @param {Pick<MatrixRow, 'total' | 'cells' | 'elsewhere'>} row
 * @param {Array<{ label: string }>} columns
 */
export function usageLine(row, columns) {
  if (row.total === 0) return 'Not used in the last 30 days';
  const used = row.cells.map((c, i) => ({ label: columns[i]?.label ?? '', uses: c.uses })).filter((c) => c.uses > 0);
  if (row.elsewhere > 0) used.push({ label: 'elsewhere', uses: row.elsewhere });
  used.sort((a, b) => b.uses - a.uses);
  const top = used.slice(0, 3).map((c) => `${c.label} ${c.uses}`);
  const more = used.length - top.length;
  return `${plural(row.total, 'use')}: ${top.join(', ')}${more > 0 ? `, +${more} more` : ''}`;
}

/**
 * Where it is defined: everywhere, the columns, or nowhere here.
 * @param {Pick<MatrixRow, 'cells'>} row
 * @param {Array<{ label: string }>} columns
 */
export function availability(row, columns) {
  const at = row.cells.map((c, i) => (c.available ? columns[i]?.label : null)).filter(Boolean);
  if (at.length === 0) return 'Defined nowhere here';
  if (at.length === row.cells.length) return 'Available everywhere';
  return `Available in ${at.join(', ')}`;
}

/**
 * The back's list: every column it was used in or is available in (what the rows' cells said), and the
 * uses in folders that are no column.
 * @param {Pick<MatrixRow, 'cells' | 'elsewhere'>} row
 * @param {Array<{ label: string }>} columns
 * @returns {Array<{ label: string, uses: number, available: boolean }>}
 */
export function whereList(row, columns) {
  const list = row.cells.map((c, i) => ({ label: columns[i]?.label ?? '', uses: c.uses, available: c.available })).filter((c) => c.uses > 0 || c.available);
  if (row.elsewhere > 0) list.push({ label: 'Elsewhere', uses: row.elsewhere, available: false });
  return list;
}

/**
 * What a column shows: the number of uses, "available" where it is defined but unused, nothing otherwise.
 * @param {Cell} cell
 * @returns {{ state: 'used' | 'available' | 'none', text: string }}
 */
export function cellView(cell) {
  if (cell.uses > 0) return { state: 'used', text: String(cell.uses) };
  return cell.available ? { state: 'available', text: 'available' } : { state: 'none', text: '' };
}

/** @typedef {(path: string, init?: object) => Promise<{ ok: boolean, body: any }>} Api */
/** @type {{ api: Api } | null} */
let deps = null;

/**
 * Gives the section what it needs from the page: how to call the server.
 * @param {{ api: Api }} given
 */
export function initAgents(given) {
  deps = given;
}

/**
 * @typedef {{ phase: 'confirm' | 'busy' } | { phase: 'deleted', from: string, archived: string, undo: string, undoing?: boolean, error?: string } | { phase: 'error', message: string }} Removing
 */

/**
 * The section for sections.register. `ask` is how it reads the matrix and `act` how it takes an action;
 * the page's api by default.
 * @param {{ ask?: () => Promise<AgentMatrixResult>, act?: (name: string, body: object) => Promise<any>, now?: () => number }} [options]
 */
export function agentsSection(options = {}) {
  const now = options.now ?? (() => Date.now());
  /** @type {() => Promise<AgentMatrixResult>} */
  const ask =
    options.ask ??
    (async () => {
      if (!deps) throw new Error('The page did not give the Agents section a way to ask the server.');
      const { ok, body } = await deps.api('/api/actions/agents.matrix', { method: 'POST', body: '{}' });
      if (!ok || body.ok === false) throw new Error(body.message ?? body.error ?? 'Bulbboard could not read agents and skills.');
      return body;
    });
  /** @type {(name: string, body: object) => Promise<any>} */
  const act =
    options.act ??
    (async (name, body) => {
      if (!deps) throw new Error('The page did not give the Agents section a way to ask the server.');
      const answer = await deps.api(`/api/actions/${name}`, { method: 'POST', body: JSON.stringify(body) });
      return answer.body ?? { ok: false, message: 'Bulbboard did not answer.' };
    });

  /** What the section shows and what the person chose. */
  const model = {
    tab: /** @type {'agents' | 'skills'} */ ('agents'),
    /** All by default: a filter that leaves out the unused hides agents and skills that exist. */
    usedOnly: false,
    query: '',
    origin: /** @type {'all' | OriginGroup} */ ('all'),
    /** @type {AgentMatrixResult | null} */
    result: null,
    /** @type {number | null} */
    at: null,
    /** @type {string | null} */
    error: null,
    loading: false,
    /** Names from history the person hid, as the server keeps them. */
    hidden: /** @type {{ agents: string[], skills: string[] }} */ ({ agents: [], skills: [] }),
    /** The folded list of names without a definition, open or not, per tab. */
    namesOpen: { agents: false, skills: false },
    /** Why the last hide or show was refused, per tab; null otherwise. */
    hideError: /** @type {{ agents: string | null, skills: string | null }} */ ({ agents: null, skills: null }),
    /** A hide or show is under way: its buttons wait. */
    hiding: false,
    /** Tiles turned to their back, by tab and name and source. */
    open: new Set(),
    /** Deletes under way or done while the page is open, by source id. */
    removing: /** @type {Map<string, Removing>} */ (new Map()),
    /** Rows deleted while the page is open, kept on screen (with Undo) after a refresh no longer lists them. */
    gone: /** @type {Map<string, { tab: 'agents' | 'skills', row: MatrixRow }>} */ (new Map()),
  };
  /** @type {null | { tabs: HTMLButtonElement[], panel: HTMLElement, scope: HTMLElement, note: HTMLElement, query: HTMLInputElement, origins: HTMLElement, asof: HTMLElement, refresh: HTMLButtonElement, status: HTMLElement }} */
  let parts = null;
  let nextId = 0;

  /** Reads the matrix from the server, keeping what is shown until the answer comes. */
  async function load() {
    if (model.loading) return;
    model.loading = true;
    paintBar();
    try {
      model.result = await ask();
      model.hidden = { agents: model.result.hidden?.agents ?? [], skills: model.result.hidden?.skills ?? [] };
      model.at = now();
      model.error = null;
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      model.error = message === 'token' ? 'The token was refused. Open the link from the terminal again.' : message || 'Bulbboard did not answer.';
    } finally {
      model.loading = false;
      paintBar();
      paintTiles();
    }
  }

  /** @param {'agents' | 'skills'} tab @param {boolean} [focus] */
  function selectTab(tab, focus = false) {
    model.tab = tab;
    paintBar();
    paintTiles();
    if (focus) parts?.tabs[TABS.findIndex((t) => t.id === tab)]?.focus();
  }

  /** @param {KeyboardEvent} event */
  function tabKey(event) {
    const at = TABS.findIndex((t) => t.id === model.tab);
    const to = { ArrowRight: (at + 1) % TABS.length, ArrowLeft: (at + TABS.length - 1) % TABS.length, Home: 0, End: TABS.length - 1 }[/** @type {'ArrowRight'} */ (event.key)];
    if (to === undefined) return;
    event.preventDefault();
    selectTab(/** @type {'agents' | 'skills'} */ (TABS[to]?.id), true);
  }

  /** @param {HTMLElement} el the section's body */
  function build(el) {
    const tabs = TABS.map((t) =>
      h(
        'button',
        { type: 'button', role: 'tab', id: `agents-tab-${t.id}`, class: 'matrix-tab', dataset: { tab: t.id }, 'aria-controls': 'agents-panel', onclick: () => selectTab(t.id), onkeydown: tabKey },
        t.label,
      ),
    );
    const scope = h('div', { class: 'matrix-tabs matrix-scope', role: 'group' });
    const note = h('p', { class: 'matrix-note' });
    const query = h('input', { type: 'search', value: model.query, 'aria-label': 'Filter by name or description', placeholder: 'Filter by name or description', autocomplete: 'off', spellcheck: 'false', oninput: () => {
      model.query = query.value;
      paintBar();
      paintTiles();
    } });
    const asof = h('span', { class: 'matrix-asof' });
    const refresh = h('button', { type: 'button', class: 'quiet-button', onclick: () => void load() }, 'Refresh');
    const status = h('p', { class: 'matrix-status', role: 'status' });
    const origins = h('div', { class: 'origin-filter', role: 'group', 'aria-label': 'Show by origin' });
    const panel = h('div', { id: 'agents-panel', role: 'tabpanel', class: 'agent-panel empty-holder', tabindex: '-1' });
    parts = { tabs, panel, scope, note, query, origins, asof, refresh, status };
    fill(
      el,
      h('p', { class: 'view-lede' }, 'What each agent and skill is responsible for, where it comes from, and where it was used. Turn a tile over for its description and file.'),
      h(
        'div',
        { class: 'matrix-bar' },
        h('div', { role: 'tablist', 'aria-label': 'Agents or skills', class: 'matrix-tabs' }, tabs),
        scope,
        query,
        h('span', { class: 'matrix-fresh' }, asof, refresh),
      ),
      note,
      origins,
      status,
      panel,
    );
    paintBar();
    paintTiles();
  }

  /** The tabs, the origin filter, the time and the Refresh button. */
  function paintBar() {
    if (!parts) return;
    TABS.forEach((t, i) => {
      const tab = parts?.tabs[i];
      if (!tab) return;
      const selected = t.id === model.tab;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    parts.panel.setAttribute('aria-labelledby', `agents-tab-${model.tab}`);
    parts.panel.setAttribute('aria-busy', String(model.loading));
    parts.asof.textContent = model.at === null ? (model.loading ? 'Reading transcripts…' : '') : `as of ${clock(model.at)}`;
    parts.refresh.disabled = model.loading;
    parts.refresh.textContent = model.loading ? 'Refreshing…' : 'Refresh';
    parts.status.textContent = model.error ? `${model.error} ${model.result ? 'What is shown is from the last time it was read.' : ''}`.trim() : '';
    parts.status.dataset.tone = model.error ? 'bad' : '';
    // A tab with nothing in it yet has nothing to count or filter: its tabs stay, the counts and the filters go.
    const bare = bareTab();
    parts.scope.hidden = bare;
    parts.query.hidden = bare;
    parts.origins.hidden = bare;
    paintScope();
    paintOrigins();
  }

  /** Whether the tab shown was read and has no agent or skill at all: its empty view (public/empty.js). */
  function bareTab() {
    return Boolean(model.result?.[model.tab]) && rowsOf(model.tab).length === 0;
  }

  /** @param {boolean} usedOnly */
  function setScope(usedOnly) {
    model.usedOnly = usedOnly;
    paintBar();
    paintTiles();
  }

  /** The All / Used in 30 days switch, each with the number it would show, and the note on what is left out. */
  function paintScope() {
    if (!parts) return;
    const tab = TABS.find((t) => t.id === model.tab) ?? TABS[0];
    const counts = scopeCounts(rowsOf(model.tab), { query: model.query, hidden: model.hidden[model.tab] });
    const focused = parts.scope.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.scope : null;
    parts.scope.setAttribute('aria-label', `Show ${tab.id}`);
    const choices = /** @type {const} */ ([
      { id: 'all', label: 'All', count: counts.all, usedOnly: false },
      { id: 'used', label: 'Used in 30 days', count: counts.used, usedOnly: true },
    ]);
    fill(
      parts.scope,
      choices.map((c) =>
        h('button', { type: 'button', class: 'matrix-tab', dataset: { scope: c.id }, 'aria-pressed': String(model.usedOnly === c.usedOnly), title: c.usedOnly ? WINDOW : `Every ${tab.one} that is defined or was used`, onclick: () => setScope(c.usedOnly) }, c.label, ' ', h('span', { class: 'origin-count' }, String(c.count))),
      ),
    );
    if (focused) /** @type {HTMLElement | null} */ (parts.scope.querySelector(`[data-scope="${focused}"]`))?.focus();
    const left = model.usedOnly ? counts.all - counts.used : 0;
    fill(parts.note, left > 0 ? [`${left} not used in the last 30 days ${left === 1 ? 'is' : 'are'} not shown. `, h('button', { type: 'button', class: 'quiet-button', onclick: () => setScope(false) }, 'Show all')] : []);
  }

  /** The filters as groupRows and originCounts read them: the tab's own hidden names with them. */
  const filters = () => ({ usedOnly: model.usedOnly, query: model.query, origin: model.origin, hidden: model.hidden[model.tab] });

  /** One button per origin with its count; the one picked is pressed. A focused button keeps its focus. */
  function paintOrigins() {
    if (!parts) return;
    const counts = originCounts(rowsOf(model.tab), filters());
    const focused = parts.origins.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.origin : null;
    const choices = [{ id: 'all', label: 'All', tip: 'Every origin' }, ...ORIGINS];
    fill(
      parts.origins,
      choices.map((o) =>
        h(
          'button',
          {
            type: 'button',
            class: 'origin-choice',
            dataset: { origin: o.id },
            'aria-pressed': String(model.origin === o.id),
            title: o.tip,
            onclick: () => {
              model.origin = /** @type {'all' | OriginGroup} */ (o.id);
              paintOrigins();
              paintTiles();
            },
          },
          o.id === 'all' ? null : h('span', { class: 'origin-dot', dataset: { group: o.id }, 'aria-hidden': 'true' }),
          o.label,
          ' ',
          h('span', { class: 'origin-count' }, String(counts[/** @type {'all'} */ (o.id)] ?? 0)),
        ),
      ),
    );
    if (focused) /** @type {HTMLElement | null} */ (parts.origins.querySelector(`[data-origin="${focused}"]`))?.focus();
  }

  /**
   * The tab's rows, with the ones deleted while the page is open put back where a refresh dropped them.
   * @param {'agents' | 'skills'} tab
   */
  function rowsOf(tab) {
    const rows = model.result?.[tab]?.rows ?? [];
    const gone = [...model.gone.values()].filter((g) => g.tab === tab && !rows.some((r) => keyOf(r, tab) === keyOf(g.row, tab))).map((g) => g.row);
    return [...rows, ...gone];
  }

  /** The tiles for the tab and filters, or the sentence that says why there are none. */
  function paintTiles() {
    if (!parts) return;
    const matrix = model.result?.[model.tab];
    const tab = TABS.find((t) => t.id === model.tab) ?? TABS[0];
    if (!matrix) {
      fill(parts.panel, h('p', { class: 'quiet matrix-empty' }, model.error ? 'Nothing to show yet.' : 'Reading transcripts…'));
      return;
    }
    const rows = rowsOf(model.tab);
    const all = groupRows(rows, filters());
    // The names without a definition are a list of their own, drawn even when every one is hidden (to show them again).
    const names = all.find((g) => g.key === 'unknown')?.rows ?? [];
    const hiddenList = model.origin === 'all' || model.origin === 'unknown' ? hiddenRows(rows, model.hidden[model.tab]) : [];
    const groups = all.filter((g) => g.key !== 'unknown');
    const showNames = names.length > 0 || hiddenList.length > 0;
    if (bareTab()) {
      fill(parts.panel, emptyView(model.tab));
      return;
    }
    if (groups.length === 0 && !showNames) {
      const noun = model.tab;
      const origin = ORIGINS.find((o) => o.id === model.origin);
      fill(
        parts.panel,
        h(
          'p',
          { class: 'quiet matrix-empty' },
          model.query.trim()
              ? `No ${noun} match “${model.query.trim()}”${model.usedOnly ? ' among those used in the last 30 days' : ''}${origin ? ` from ${origin.label}` : ''}.`
              : origin
                ? `No ${noun} from ${origin.label}${model.usedOnly ? ' were used in the last 30 days' : ''}.`
                : `No ${noun} were used in the last 30 days. Untick “${WINDOW}” to see the ones that are defined.`,
        ),
      );
      return;
    }
    const sections = groups.map((group) =>
        h(
          'section',
          { class: 'agent-group', dataset: { group: group.key }, 'aria-labelledby': `agents-group-${model.tab}-${group.key}` },
          h(
            'h3',
            { class: 'agent-group-title', id: `agents-group-${model.tab}-${group.key}` },
            h('span', { class: 'origin-dot', dataset: { group: group.key }, 'aria-hidden': 'true' }),
            group.label,
            ' ',
            h('span', { class: 'matrix-count' }, plural(group.rows.length, tab.one)),
          ),
          h('ul', { class: 'agent-grid' }, group.rows.map((row) => tileFor(row, matrix))),
        ),
    );
    if (showNames) sections.push(namesSection(names, hiddenList, matrix));
    fill(parts.panel, sections);
  }

  /**
   * The names transcripts used and no file defines: one heading, one sentence on what they are, and a folded
   * list with Hide per name and Hide all. The hidden ones are counted below, with a way back.
   * @param {MatrixRow[]} names the ones shown
   * @param {MatrixRow[]} hiddenList the ones hidden
   * @param {Matrix} matrix
   */
  function namesSection(names, hiddenList, matrix) {
    const tab = model.tab;
    const one = TABS.find((t) => t.id === tab)?.one ?? 'agent';
    // An origin filter that asks for Unknown opens the list by itself.
    const open = names.length > 0 && (model.namesOpen[tab] || model.origin === 'unknown');
    const listId = `agents-names-${tab}`;
    const error = model.hideError[tab];
    const toggle =
      names.length === 0
        ? null
        : h('button', { type: 'button', class: 'quiet-button agent-group-toggle', 'aria-expanded': String(open), 'aria-controls': listId, onclick: () => {
            model.namesOpen[tab] = !model.namesOpen[tab];
            paintTiles();
            /** @type {HTMLElement | null | undefined} */ (parts?.panel.querySelector('.agent-group-toggle'))?.focus();
          } }, open ? 'Fold the list' : `Show ${plural(names.length, 'name')}`);
    const hideAll = open ? h('span', { class: 'agent-group-actions' }, h('button', { type: 'button', class: 'quiet-button', disabled: model.hiding, onclick: () => void hide(names.map((r) => r.name)) }, `Hide all ${names.length}`)) : null;
    const list = open
      ? h(
          'ul',
          { class: 'agent-names', id: listId },
          names.map((row, at) =>
            h(
              'li',
              { dataset: { name: row.name } },
              h('span', { class: 'agent-name' }, row.name),
              h('span', { class: 'agent-names-uses' }, `${usageLine(row, matrix.columns)}${row.lastUsed === null ? '' : `, last used ${clock(row.lastUsed)}`}`),
              h('button', { type: 'button', class: 'quiet-button', disabled: model.hiding, 'aria-label': `Hide ${row.name}`, dataset: { at: String(at) }, onclick: () => void hide([row.name], at) }, 'Hide'),
            ),
          ),
        )
      : null;
    const showList = open || names.length === 0;
    const back = hiddenList.length
      ? h(
          'div',
          { class: 'agent-hidden' },
          h('p', {}, `${hiddenList.length} hidden. `, h('button', { type: 'button', class: 'quiet-button', disabled: model.hiding, onclick: () => void unhide(null) }, 'Show all hidden')),
          showList
            ? h(
                'ul',
                { class: 'agent-hidden-names', 'aria-label': `Hidden ${tab}` },
                hiddenList.map((row) => h('li', { dataset: { name: row.name } }, h('span', { class: 'agent-name' }, row.name), h('button', { type: 'button', class: 'quiet-button', disabled: model.hiding, 'aria-label': `Show ${row.name} again`, onclick: () => void unhide(row.name) }, 'Show'))),
              )
            : null,
        )
      : null;
    return h(
      'section',
      { class: 'agent-group', dataset: { group: 'unknown' }, 'aria-labelledby': `agents-group-${tab}-unknown` },
      h(
        'h3',
        { class: 'agent-group-title', id: `agents-group-${tab}-unknown` },
        h('span', { class: 'origin-dot', dataset: { group: 'unknown' }, 'aria-hidden': 'true' }),
        'Unknown',
        ' ',
        h('span', { class: 'matrix-count' }, plural(names.length, 'name')),
      ),
      h('p', { class: 'agent-group-note', title: NO_DEFINITION_TIP }, UNKNOWN_NOTE),
      error ? h('p', { class: 'agent-group-error', dataset: { tone: 'bad' }, role: 'alert' }, error) : null,
      toggle || hideAll ? h('div', { class: 'agent-group-bar' }, toggle, hideAll) : null,
      list,
      back,
    );

    /**
     * Hides names: the server keeps them, decides which may be hidden, and answers with the whole list.
     * @param {string[]} these @param {number} [at] where the focus goes after (the row that took its place)
     */
    async function hide(these, at) {
      await change('agents.hide', these.length === 1 && at !== undefined ? { kind: tab, name: these[0] } : { kind: tab, names: these }, () => {
        const buttons = /** @type {NodeListOf<HTMLElement>} */ (parts?.panel.querySelectorAll('.agent-names > li button') ?? []);
        (buttons[Math.min(at ?? 0, buttons.length - 1)] ?? parts?.panel.querySelector('.agent-hidden button'))?.focus();
      });
    }
    /** @param {string | null} name one name, or every hidden name of the tab */
    async function unhide(name) {
      await change('agents.unhide', name === null ? { kind: tab } : { kind: tab, name }, () => {
        /** @type {HTMLElement | null | undefined} */ (parts?.panel.querySelector('.agent-group-toggle'))?.focus();
      });
    }
    /** @param {string} action @param {object} body @param {() => void} focus */
    async function change(action, body, focus) {
      model.hiding = true;
      model.hideError[tab] = null;
      paintTiles();
      try {
        const answer = await act(action, body);
        if (answer?.ok) model.hidden = { agents: answer.hidden?.agents ?? model.hidden.agents, skills: answer.hidden?.skills ?? model.hidden.skills };
        else model.hideError[tab] = answer?.message ?? answer?.error ?? `Bulbboard did not ${action === 'agents.hide' ? 'hide' : 'show'} the ${one}.`;
      } catch (err) {
        model.hideError[tab] = err instanceof Error && err.message ? err.message : 'Bulbboard did not answer.';
      } finally {
        model.hiding = false;
        paintBar();
        paintTiles();
        focus();
      }
    }
  }

  /** The key a tile's side is remembered by. */
  const keyOf = (/** @type {MatrixRow} */ row, tab = model.tab) => `${tab}\u0000${row.name}\u0000${row.origin}`;

  /**
   * One tile: a button for its front, and its back, of which one is shown. The button says
   * aria-expanded; the back has a button of its own to turn it over again.
   * @param {MatrixRow} row
   * @param {Matrix} matrix
   */
  function tileFor(row, matrix) {
    const key = keyOf(row);
    const id = `agents-tile-${++nextId}`;
    const chip = originChip(row);
    const deleted = row.sources.some((s) => model.removing.get(s.id)?.phase === 'deleted');
    const off = isTurnedOff(row);
    const li = h('li', { class: 'agent-tile', dataset: { name: row.name, group: chip.group, deleted: deleted ? 'true' : null, off: off ? 'true' : null } });
    const inner = h('div', { class: 'agent-tile-inner' });
    const front = h(
      'button',
      { type: 'button', class: 'agent-face agent-front', 'aria-expanded': 'false', 'aria-controls': `${id}-back`, onclick: () => turn(true) },
      h(
        'span',
        { class: 'agent-head' },
        h('span', { class: 'agent-name' }, row.name),
        h('span', { class: 'origin-chip', dataset: { group: chip.group }, title: row.groupWhy ?? ORIGINS.find((o) => o.id === chip.group)?.tip ?? null }, chip.label, chip.detail ? h('span', { class: 'origin-detail' }, ` · ${chip.detail}`) : null),
      ),
      deleted ? h('span', { class: 'agent-deleted' }, 'Moved to the archive') : null,
      off ? h('span', { class: 'agent-off' }, 'Turned off') : null,
      h('span', { class: 'agent-usage' }, usageLine(row, matrix.columns)),
      h('span', { class: 'agent-avail' }, off ? 'Sessions do not see it' : availability(row, matrix.columns), row.lastUsed === null ? '' : `, last used ${clock(row.lastUsed)}`),
      h('span', { class: 'agent-turn', 'aria-hidden': 'true' }, turnLabel(row)),
    );
    const back = h('div', { class: 'agent-face agent-back', id: `${id}-back`, role: 'group', 'aria-label': `${row.name}: details` });
    const backHead = h(
      'button',
      { type: 'button', class: 'agent-back-head', 'aria-expanded': 'true', 'aria-controls': `${id}-back`, onclick: () => turn(false) },
      h('span', { class: 'agent-name' }, row.name),
      h('span', { class: 'agent-turn' }, 'Front ↺'),
    );
    // A click on the back's empty space turns it over too, but not one on a control or while text is selected.
    back.addEventListener('click', (event) => {
      const target = /** @type {Element} */ (event.target);
      if (target.closest('button, a, input, code, .confirm')) return;
      if (String(window.getSelection?.() ?? '') !== '') return;
      turn(false);
    });
    fill(inner, front, back);
    li.append(inner);

    /** @param {boolean} toBack @param {boolean} [focus] */
    function turn(toBack, focus = true) {
      li.dataset.flipped = String(toBack);
      front.setAttribute('aria-expanded', String(toBack));
      front.inert = toBack;
      back.inert = !toBack;
      if (toBack) {
        model.open.add(key);
        fill(back, backHead, backOf(row, matrix, () => paintBack()));
        if (focus) backHead.focus();
      } else {
        model.open.delete(key);
        if (focus) front.focus();
      }
    }
    function paintBack() {
      const had = back.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.focus : null;
      fill(back, backHead, backOf(row, matrix, () => paintBack()));
      const again = had ? /** @type {HTMLElement | null} */ (back.querySelector(`[data-focus="${had}"]`)) : null;
      (again ?? /** @type {HTMLElement | null} */ (back.querySelector('[data-focus]')))?.focus();
      // The front says it is deleted: it is drawn again with the next paint, so say it there now.
      const isDeleted = row.sources.some((s) => model.removing.get(s.id)?.phase === 'deleted');
      li.dataset.deleted = isDeleted ? 'true' : '';
      const mark = front.querySelector('.agent-deleted');
      if (isDeleted && !mark) front.querySelector('.agent-head')?.after(h('span', { class: 'agent-deleted' }, 'Moved to the archive'));
      if (!isDeleted) mark?.remove();
    }
    turn(model.open.has(key), false);
    return li;
  }

  /**
   * What the front's turn button says it leads to: delete for yours, turn off or on for a built-in skill.
   * @param {MatrixRow} row
   */
  function turnLabel(row) {
    if (row.sources.some((s) => s.removal.allowed)) return 'Details and delete ↻';
    if (row.sources.some((s) => s.builtin?.state === 'off')) return 'Details and turn on ↻';
    if (row.sources.some((s) => s.builtin?.turnOff.allowed)) return 'Details and turn off ↻';
    return 'Details ↻';
  }

  /**
   * The back: the whole description, where it comes from and where it lives, model and tools when set,
   * the uses per column, and per source whether and how it can be deleted.
   * @param {MatrixRow} row
   * @param {Matrix} matrix
   * @param {() => void} repaint
   */
  function backOf(row, matrix, repaint) {
    /** @type {Array<[string, import('./dom.js').Child]>} */
    const facts = [['Description', row.fullDescription || (row.sources.length ? 'This definition has no description.' : 'No definition, so no description.')]];
    if (row.sources.length === 0) facts.push(['Comes from', ['Unknown. ', row.groupWhy ?? NO_DEFINITION_TIP]]);
    for (const source of row.sources) facts.push([row.sources.length > 1 ? 'One source' : 'Comes from', originText(source)]);
    if (row.model) facts.push(['Model', row.model]);
    if (row.tools) facts.push(['Tools', row.tools]);
    const where = whereList(row, matrix.columns);
    facts.push([
      'Where',
      where.length === 0
        ? 'Defined nowhere here, and not used.'
        : h(
            'ul',
            { class: 'agent-where' },
            where.filter((w) => w.uses > 0).map((w) => h('li', { dataset: { state: 'used' } }, h('span', {}, w.label), ' ', h('strong', {}, plural(w.uses, 'use')))),
            // The columns where it is defined and unused, the rows' "available" cells, on one line.
            where.some((w) => w.uses === 0) ? h('li', { dataset: { state: 'available' } }, h('span', { class: 'quiet' }, 'Available, not used: '), where.filter((w) => w.uses === 0).map((w) => w.label).join(', ')) : null,
          ),
    ]);
    facts.push(['Last used', row.lastUsed === null ? 'Not used in the last 30 days' : `${fullTime(row.lastUsed)}, ${plural(row.total, 'use')} in the last 30 days`]);
    return [h('dl', { class: 'agent-facts' }, facts.map(([name, value]) => [h('dt', {}, name), h('dd', {}, value)])), row.sources.map((s) => removalOf(row, s, repaint))];
  }

  /**
   * Where a source comes from, in words, and where its file lives.
   * @param {Source} source
   */
  function originText(source) {
    const chip = sourceChip(source);
    /** @type {import('./dom.js').Child[]} */
    const words = [h('span', { class: 'origin-chip', dataset: { group: source.group } }, chip.label), ' '];
    if (source.group === 'web' && source.plugin) {
      words.push(`plugin ${source.plugin.name}`, source.plugin.marketplace ? `, from marketplace ${source.plugin.marketplace}` : '', source.plugin.source ? [' (', h('code', {}, source.plugin.source), ')'] : '');
    } else if (source.group === 'unknown') words.push(source.why ?? '');
    else if (source.group === 'claude-code') words.push('Claude Code itself, so it has no file here');
    else if (source.group === 'bulbboard') words.push(source.builtin?.state === 'off' ? 'Bulbboard, turned off' : source.label === 'built in' ? 'Bulbboard, installed by its setup' : source.label);
    else if (source.group === 'review-role') words.push(source.label === 'your review role' ? 'your own review role' : 'Bulbboard review role');
    else words.push(chip.detail);
    if (source.file) words.push(h('span', { class: 'agent-file' }, h('code', {}, source.file)));
    if (source.linkTo) words.push(h('span', { class: 'agent-file' }, 'a link to ', h('code', {}, source.linkTo)));
    return words;
  }

  /**
   * Per built-in source: a skill that is on can be turned off (a confirmation names what moves and where);
   * one that is off can be turned on again; a review role says why it cannot be turned off. Nothing here
   * deletes: the archive keeps what a turn-off moved.
   * @param {MatrixRow} row
   * @param {Source} source
   * @param {import('../src/agentOrigin.ts').BuiltIn} builtin
   * @param {() => void} repaint
   */
  function builtinOf(row, source, builtin, repaint) {
    const state = model.removing.get(source.id);
    const set = (/** @type {Removing | null} */ next) => {
      if (next) model.removing.set(source.id, next);
      else model.removing.delete(source.id);
      repaint();
    };
    const archive = model.result?.archive ?? ARCHIVE;
    const error = state?.phase === 'error' ? h('p', { dataset: { tone: 'bad' }, role: 'alert' }, state.message) : null;
    const busy = state?.phase === 'busy';

    if (builtin.state === 'off') {
      return h(
        'div',
        { class: 'agent-remove', dataset: { state: 'off' } },
        h('p', {}, h('strong', {}, 'Turned off.'), ' Sessions do not see it, and setup, updates and Health leave it out. Turning it on copies it from Bulbboard into ', h('code', {}, '~/.claude/skills'), ' again.'),
        error,
        h('button', { type: 'button', class: 'quiet-button', dataset: { focus: 'turn-on' }, disabled: busy, onclick: () => void change('agents.turnOn', 'Bulbboard did not turn it on.') }, busy ? 'Turning on…' : 'Turn on'),
      );
    }
    if (!builtin.turnOff.allowed) {
      return h(
        'div',
        { class: 'agent-remove', dataset: { state: 'refused' } },
        h('p', { class: 'quiet' }, h('strong', {}, 'Cannot be turned off.'), ' ', builtin.turnOff.reason),
      );
    }
    const { target, note } = builtin.turnOff;
    if (state?.phase === 'confirm' || busy) {
      return h(
        'div',
        { class: 'confirm agent-remove', dataset: { state: 'confirm' }, role: 'group', 'aria-label': `Turn off ${row.name}?` },
        h('p', {}, h('strong', {}, `Turn off ${row.name}?`), ' This moves the folder ', h('code', {}, target), ' into ', h('code', {}, `${archive}/`), '. No session will see it any more.'),
        note ? h('p', { class: 'quiet' }, note) : null,
        h('p', { class: 'quiet' }, 'Nothing is erased, and Turn on brings it back from Bulbboard’s own copy.'),
        h(
          'div',
          { class: 'confirm-actions' },
          h('button', { type: 'button', class: 'quiet-button', dataset: { kind: 'danger', focus: 'go' }, disabled: busy, onclick: () => void change('agents.turnOff', 'Bulbboard did not turn it off.') }, busy ? 'Turning off…' : 'Turn off'),
          h('button', { type: 'button', class: 'quiet-button', dataset: { focus: 'cancel' }, disabled: busy, onclick: () => set(null) }, 'Cancel'),
        ),
      );
    }
    return h(
      'div',
      { class: 'agent-remove', dataset: { state: 'idle' } },
      h('p', { class: 'quiet' }, 'Built in: Bulbboard ships and installs this one, so it is turned off rather than deleted.'),
      error,
      h('button', { type: 'button', class: 'quiet-button', dataset: { kind: 'danger', focus: 'turn-off' }, onclick: () => set({ phase: 'confirm' }) }, 'Turn off…'),
    );

    /** @param {'agents.turnOff' | 'agents.turnOn'} action @param {string} failed */
    async function change(action, failed) {
      set({ phase: 'busy' });
      try {
        const answer = await act(action, { id: source.id });
        if (!answer?.ok) {
          set({ phase: 'error', message: answer?.message ?? answer?.error ?? failed });
          return;
        }
        model.removing.delete(source.id);
        // The row changes (or appears) with the next read: the tile is drawn again, on the side it shows.
        await load();
        const tile = parts?.panel.querySelector(`.agent-tile[data-name="${CSS.escape(row.name)}"]`);
        /** @type {HTMLElement | null | undefined} */ (tile?.querySelector(tile instanceof HTMLElement && tile.dataset.flipped === 'true' ? '.agent-back-head' : '.agent-front'))?.focus();
      } catch (err) {
        set({ phase: 'error', message: err instanceof Error && err.message ? err.message : 'Bulbboard did not answer.' });
      }
    }
  }

  /**
   * Per source: nothing for Claude Code's own; the reason (and the plugin's command) when it may not be
   * deleted; else Delete, its confirmation that names what moves and where, and once moved, where it went
   * with an Undo.
   * @param {MatrixRow} row
   * @param {Source} source
   * @param {() => void} repaint
   */
  function removalOf(row, source, repaint) {
    const { removal } = source;
    if (source.group === 'claude-code') return null;
    if (source.builtin) return builtinOf(row, source, source.builtin, repaint);
    if (!removal.allowed) {
      return h(
        'div',
        { class: 'agent-remove', dataset: { state: 'refused' } },
        h('p', { class: 'quiet' }, h('strong', {}, 'Cannot be deleted from here.'), ' ', removal.reason),
        removal.commands.length ? h('ul', { class: 'agent-commands', 'aria-label': 'Commands to run yourself' }, removal.commands.map((c) => h('li', {}, h('code', {}, c)))) : null,
      );
    }
    const state = model.removing.get(source.id);
    const what = removal.what === 'folder' ? 'the folder' : removal.command ? 'the command file' : 'the file';
    const archive = model.result?.archive ?? ARCHIVE;
    const set = (/** @type {Removing | null} */ next) => {
      if (next) model.removing.set(source.id, next);
      else model.removing.delete(source.id);
      repaint();
    };

    if (state?.phase === 'deleted') {
      return h(
        'div',
        { class: 'agent-remove', dataset: { state: 'deleted' }, role: 'status' },
        h('p', {}, 'Moved ', h('code', {}, state.from), ' to ', h('code', {}, state.archived), '. Sessions no longer see it.'),
        state.error ? h('p', { dataset: { tone: 'bad' } }, state.error) : null,
        h('button', { type: 'button', class: 'quiet-button', dataset: { focus: 'undo' }, disabled: state.undoing ?? false, onclick: () => void undo(state) }, state.undoing ? 'Undoing…' : 'Undo'),
      );
    }
    if (state?.phase === 'confirm' || state?.phase === 'busy') {
      const busy = state.phase === 'busy';
      const scope = row.cells.every((c) => c.available) ? 'No session will see it any more.' : `Sessions in ${availability(row, model.result?.[model.tab]?.columns ?? []).replace(/^Available in /, '')} will not see it any more.`;
      return h(
        'div',
        { class: 'confirm agent-remove', dataset: { state: 'confirm' }, role: 'group', 'aria-label': `Delete ${row.name}?` },
        h('p', {}, h('strong', {}, `Delete ${row.name}?`), ' This moves ', what, ' ', h('code', {}, removal.target), ' into ', h('code', {}, `${archive}/`), '. ', scope),
        removal.note ? h('p', { class: 'quiet' }, removal.note) : null,
        h('p', { class: 'quiet' }, 'Nothing is erased: Undo moves it back while this page is open, and the archive keeps it after that.'),
        h(
          'div',
          { class: 'confirm-actions' },
          h('button', { type: 'button', class: 'quiet-button', dataset: { kind: 'danger', focus: 'go' }, disabled: busy, onclick: () => void go() }, busy ? 'Moving…' : 'Move to archive'),
          h('button', { type: 'button', class: 'quiet-button', dataset: { focus: 'cancel' }, disabled: busy, onclick: () => set(null) }, 'Cancel'),
        ),
      );
    }
    return h(
      'div',
      { class: 'agent-remove', dataset: { state: 'idle' } },
      source.group === 'bulbboard' ? h('p', { class: 'quiet' }, 'This one is Bulbboard’s. ', removal.note ?? '') : null,
      state?.phase === 'error' ? h('p', { dataset: { tone: 'bad' }, role: 'alert' }, state.message) : null,
      h('button', { type: 'button', class: 'quiet-button', dataset: { kind: 'danger', focus: 'delete' }, onclick: () => set({ phase: 'confirm' }) }, row.sources.length > 1 ? `Delete ${source.file ?? 'this one'}…` : 'Delete…'),
    );

    async function go() {
      set({ phase: 'busy' });
      try {
        const answer = await act('agents.remove', { id: source.id });
        if (!answer?.ok) {
          set({ phase: 'error', message: answer?.message ?? answer?.error ?? 'Bulbboard did not delete it.' });
          return;
        }
        model.gone.set(source.id, { tab: model.tab, row });
        set({ phase: 'deleted', from: answer.from, archived: answer.archived, undo: answer.undo });
      } catch (err) {
        set({ phase: 'error', message: err instanceof Error && err.message ? err.message : 'Bulbboard did not answer.' });
      }
    }

    /** @param {Extract<Removing, { phase: 'deleted' }>} done */
    async function undo(done) {
      set({ ...done, undoing: true, error: undefined });
      try {
        const answer = await act('agents.restore', { undo: done.undo });
        if (!answer?.ok) {
          set({ ...done, undoing: false, error: answer?.message ?? answer?.error ?? 'Bulbboard did not move it back.' });
          return;
        }
        model.removing.delete(source.id);
        model.gone.delete(source.id);
        repaint();
        await load();
        // The tiles were drawn again: focus goes back to this tile, on the side it shows.
        const tile = parts?.panel.querySelector(`.agent-tile[data-name="${CSS.escape(row.name)}"]`);
        /** @type {HTMLElement | null | undefined} */ (tile?.querySelector(tile instanceof HTMLElement && tile.dataset.flipped === 'true' ? '.agent-back-head' : '.agent-front'))?.focus();
      } catch (err) {
        set({ ...done, undoing: false, error: err instanceof Error && err.message ? err.message : 'Bulbboard did not answer.' });
      }
    }
  }

  /** Watches the section's view: whenever it is shown, the matrix is read again. */
  function watch(/** @type {HTMLElement} */ el) {
    const view = el.closest('.view');
    if (!(view instanceof HTMLElement)) return;
    let shown = !view.hidden;
    if (shown) void load();
    new MutationObserver(() => {
      const now = !view.hidden;
      if (now && !shown) void load();
      shown = now;
    }).observe(view, { attributes: true, attributeFilter: ['hidden'] });
  }

  return {
    id: 'agents',
    name: 'Agents',
    /** @param {HTMLElement} el */
    render(el) {
      if (parts) return;
      build(el);
      watch(el);
    },
    /**
     * For the ⌘K palette: every agent and skill read so far, by name, or null before the first read.
     * @returns {Array<{ tab: 'agents' | 'skills', name: string }> | null}
     */
    paletteRows() {
      if (!model.result) return null;
      return TABS.flatMap((t) =>
        (model.result?.[t.id]?.rows ?? []).filter((row) => !isHidden(row, model.hidden[t.id])).map((row) => ({ tab: t.id, name: row.name })),
      );
    },
    /** Reads the matrix when it has not been read yet; the palette asks once, as opening the section does. */
    async ensureRead() {
      if (!model.result && !model.loading) await load();
    },
    /**
     * Shows one agent or skill: its tab, the filter set to its name, used or not, any origin. The page
     * opens the section; this sets what it shows.
     * @param {'agents' | 'skills'} tab
     * @param {string} name
     */
    reveal(tab, name) {
      model.tab = tab;
      model.query = name;
      model.usedOnly = false;
      model.origin = 'all';
      model.namesOpen[tab] = true;
      if (parts) parts.query.value = name;
      paintBar();
      paintTiles();
    },
  };
}
