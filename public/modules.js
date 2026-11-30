// @ts-check
// Modules: code of the person's own that plugs into the page (docs/modules.md). The server lists the
// folders in ~/.config/bulbboard/modules and gives only this page, with its token, a one-time ticket
// for the code of a module the person approved (src/modules.ts); here the code runs from this server's
// own address, and gets one object to plug in with:
//
//   export default function setup(bulbboard) {
//     bulbboard.addSection({ id: 'notes-list', name: 'Notes', render: (el, state) => { ... } });
//     bulbboard.addNowLine((state) => ({ text: '2 notes pinned for today', open: { section: 'notes-list' } }));
//     bulbboard.addPaletteGroup({ name: 'Notes', items: (state) => [{ label: 'Open note: Rename the dialog', run: () => { ... } }] });
//     bulbboard.addTaskField({ key: 'estimate', label: 'Estimate' });
//   }
//
// What a module may add has limits: sections of its own (under its name in the rail), one line in the
// Now strip, one palette group, a few task fields. Past a limit the call is refused with a warning in
// the console, and the module goes on. A module that throws, while it sets up or later when it draws,
// is taken out with everything it added and listed as failed with the reason; the page goes on. A
// module that is new or changed since the person approved it does not run: it waits in Settings ›
// Modules. No module installed, or the page opened with ?modules=off: nothing here runs and the page is
// as it always was.

import { fill, h } from './dom.js';

/** What one module may add, at most. Sections have no limit but need ids of its own. */
export const MODULE_LIMITS = Object.freeze({ nowLines: 1, paletteGroups: 1, taskFields: 4 });
/** How long a module's setup may take before it counts as failed. */
export const SETUP_MS = 5000;

/**
 * The line Settings › Modules shows for a module's server part (src/moduleServer.ts, ServerStatus).
 * One taken out (`stopped`) added nothing any more, but an ES module cannot be unloaded: timers of its
 * own end only when Bulbboard restarts.
 * @param {{ status: string, reason?: string } | null | undefined} status
 * @returns {{ problem: boolean, text: string } | null}
 */
export function serverStatusLine(status) {
  if (status?.status === 'failed') return { problem: true, text: `Its server part failed: ${status.reason}` };
  if (status?.status === 'stopped') return { problem: true, text: `Its server part was taken out: ${status.reason} Restart Bulbboard to unload its code completely.` };
  if (status?.status === 'loaded') return { problem: false, text: 'Its server part runs in Bulbboard, with your rights.' };
  return null;
}
const FIELD_KEY = /^[a-z][a-zA-Z0-9_-]{0,39}$/;
const MAX_LINE = 200;
const MAX_LABEL = 40;
const MAX_ITEMS = 50;

/**
 * A module as the server sent it: ready to load (approved, or waiting for approval), or refused with the
 * reason (src/modules.ts).
 * @typedef {{ id: string, folder: string, ok: boolean, name?: string, version?: string, reason?: string, approved?: boolean, codeHash?: string, manifestHash?: string, changedAt?: string, serverHash?: string | null, connect?: ModuleAddress[], serverStatus?: { status: string, reason?: string } | null, calls?: ModuleCall[] }} ModuleEntry
 */

/**
 * An address a module lists in "connect", and whether the person allowed it for the relay (src/moduleProxy.ts).
 * @typedef {{ origin: string, allowed: boolean }} ModuleAddress
 */

/**
 * A call the relay made for a module, without its query, headers or content.
 * @typedef {{ at: string, method: string, origin: string | null, path: string | null, status: number | null, bytes: number, ms: number, outcome: string }} ModuleCall
 */

/**
 * A module as Settings › Modules lists it.
 * @typedef {object} ModuleStatus
 * @property {string} id
 * @property {string} name
 * @property {string | null} version
 * @property {string} folder
 * @property {'waiting' | 'loading' | 'loaded' | 'failed'} status waiting: for the person to approve its code
 * @property {string | null} reason Why it failed.
 * @property {string | null} codeHash SHA-256 of its code file, as the server read it
 * @property {string | null} manifestHash SHA-256 of its module.json
 * @property {string | null} changedAt when its manifest or code last changed (ISO)
 * @property {string | null} serverHash SHA-256 of its server part; null without one
 * @property {{ status: string, reason?: string } | null} serverStatus how its server part stands in the server
 * @property {ModuleAddress[]} connect the addresses it lists, for the relay
 * @property {ModuleCall[]} calls its latest relayed calls, newest first
 */

/**
 * @param {ModuleEntry} entry
 * @param {ModuleStatus['status']} status
 * @param {string | null} reason
 * @returns {ModuleStatus}
 */
const statusOf = (entry, status, reason) => ({
  id: entry.id,
  name: entry.name ?? entry.id,
  version: entry.version ?? null,
  folder: entry.folder,
  status,
  reason,
  codeHash: entry.codeHash ?? null,
  manifestHash: entry.manifestHash ?? null,
  changedAt: entry.changedAt ?? null,
  serverHash: entry.serverHash ?? null,
  serverStatus: entry.serverStatus ?? null,
  connect: Array.isArray(entry.connect) ? entry.connect : [],
  calls: Array.isArray(entry.calls) ? entry.calls : [],
});

/**
 * A module's line in the Now strip, as the page draws it: its name in bold, the text, and Open.
 * @typedef {{ module: string, name: string, text: string, open: { section: string } | { label: string, run: () => void } | null }} NowLine
 */

/**
 * A field a module adds to tasks: on the task card and in the New task form, kept under its id.
 * @typedef {{ module: string, moduleName: string, key: string, label: string, placeholder: string | null }} TaskField
 */

/** @param {unknown} err */
const message = (err) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

/** @param {unknown} value @param {number} max */
const shortText = (value, max) => (typeof value === 'string' && value.trim() !== '' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : null);

/**
 * The page's modules: loads each, hands it its object to plug in with, keeps what it added, and takes a
 * failed one out again. Tests make their own with their own registries.
 * @param {object} deps
 * @param {{ register: (s: any) => () => void, get: (id: string) => any }} deps.sections the page's section registry (sections.js)
 * @param {{ register: (g: any) => () => void }} deps.palette the palette's module groups (palette.js)
 * @param {(...args: unknown[]) => void} [deps.warn] where refusals and failures are said
 * @param {(fn: () => void) => void} [deps.later] runs a failure's clean-up after the drawing that found it
 * @param {number} [deps.setupMs]
 * @param {(id: string, ask: Record<string, unknown>) => Promise<unknown>} [deps.relay] POST /api/modules/<id>/fetch: a module's call to its own server, through the server
 */
export function createModuleHost({
  sections,
  palette,
  warn = (...args) => console.warn(...args),
  later = (fn) => queueMicrotask(fn),
  setupMs = SETUP_MS,
  relay = async () => ({ ok: false, code: 'not-approved', message: 'No relay here.' }),
}) {
  /**
   * @typedef {object} Loaded
   * @property {ModuleStatus} status
   * @property {Array<() => void>} undo
   * @property {((state: any) => unknown) | null} now
   * @property {boolean} group
   * @property {TaskField[]} fields
   * @property {string[]} sectionIds
   */
  /** @type {Loaded[]} */
  const all = [];
  /** @type {Set<() => void>} */
  const listeners = new Set();
  /** @type {{ dir: string | null, problem: string | null, off: boolean }} */
  const folder = { dir: null, problem: null, off: false };
  let order = 1000;
  const changed = () => {
    for (const l of [...listeners]) l();
  };

  /**
   * Takes a module out: everything it added goes, and it is listed as failed with `reason`.
   * @param {Loaded} m @param {string} reason @param {unknown} [err]
   */
  function fail(m, reason, err) {
    if (m.status.status === 'failed') return;
    m.status.status = 'failed';
    m.status.reason = reason;
    for (const undo of m.undo.splice(0).reverse()) {
      try {
        undo();
      } catch {
        // Taking out what it added is the page's own code; nothing to do but go on.
      }
    }
    m.now = null;
    m.group = false;
    m.fields = [];
    m.sectionIds = [];
    warn(`Bulbboard: the module ${m.status.id} failed and was taken out: ${reason}`, ...(err === undefined ? [] : [err]));
    changed();
  }

  /**
   * `fn` such that when it throws, the module fails (after the drawing that called it) and `fallback` is
   * returned instead, so one module's mistake never stops the page.
   * @template {(...args: any[]) => any} F
   * @param {Loaded} m @param {string} where @param {F} fn @param {(...args: Parameters<F>) => ReturnType<F>} fallback
   * @returns {(...args: Parameters<F>) => ReturnType<F>}
   */
  function guard(m, where, fn, fallback) {
    return (...args) => {
      if (m.status.status === 'failed') return fallback(...args);
      try {
        return fn(...args);
      } catch (err) {
        later(() => fail(m, `${where} threw: ${message(err)}`, err));
        return fallback(...args);
      }
    };
  }

  /**
   * The object a module plugs in with. Wrong arguments throw (the module's mistake, so it fails); a call
   * past a limit is refused with a warning and returns false, and the module goes on.
   * @param {Loaded} m
   */
  function api(m) {
    const { id, name } = m.status;
    const refuse = (/** @type {string} */ why) => {
      warn(`Bulbboard: the module ${id} ${why}`);
      return false;
    };
    const live = () => {
      if (m.status.status === 'failed') throw new Error(`The module ${id} was taken out.`);
    };
    return Object.freeze({
      module: Object.freeze({ id, name, version: m.status.version }),
      h,
      fill,
      /**
       * A call to the module's own server, through the Bulbboard server: the page itself reaches only
       * its own server (connect-src 'self'). Only an address the module lists in module.json and you
       * allowed in Settings › Modules; gives `{ ok, status, type, body }` or `{ ok: false, code, message }`.
       * @param {string} url
       * @param {{ method?: string, headers?: Record<string, string>, body?: string }} [init]
       */
      fetch(url, init = {}) {
        live();
        return relay(id, { method: init.method, headers: init.headers, body: init.body, url });
      },
      /**
       * A section of its own, in the rail under the module's name. Its id is the module's id or starts
       * with it and a dash (notes-list). It has no key. Returns what takes it out.
       * @param {{ id: string, name: string, render: (el: HTMLElement, state: any) => void, count?: (state: any) => any, badge?: 'count' | 'dot' | null }} spec
       */
      addSection(spec) {
        live();
        if (typeof spec?.id !== 'string' || (spec.id !== id && !spec.id.startsWith(`${id}-`))) {
          throw new TypeError(`A section of the module ${id} has the id ${id} or one that starts with ${id}-.`);
        }
        if (typeof spec.render !== 'function') throw new TypeError(`The section ${spec.id} needs a render function.`);
        const render = spec.render;
        const count = spec.count;
        const sectionId = spec.id;
        const remove = sections.register({
          id: sectionId,
          name: spec.name,
          badge: spec.badge ?? null,
          key: null,
          order: order++,
          module: id,
          count: typeof count === 'function' ? guard(m, `The count of ${sectionId}`, count, () => null) : undefined,
          render: guard(m, `The section ${sectionId}`, render, (el) => fill(el, h('p', { class: 'quiet' }, `The module ${name} failed. Settings › Modules says why.`))),
        });
        m.undo.push(remove);
        m.sectionIds.push(sectionId);
        return () => {
          remove();
          m.sectionIds = m.sectionIds.filter((s) => s !== sectionId);
        };
      },
      /**
       * Its one line in the Now strip: a function of the state that gives `{ text, open }` or null for no
       * line now. `open` is `{ section }` (one of its own) or `{ label, run }`.
       * @param {(state: any) => unknown} line
       */
      addNowLine(line) {
        live();
        if (typeof line !== 'function') throw new TypeError(`The Now line of the module ${id} is a function of the state.`);
        if (m.now) return refuse(`already has its line in the Now strip; a module has at most ${MODULE_LIMITS.nowLines}.`);
        m.now = guard(m, 'Its Now line', line, () => null);
        m.undo.push(() => {
          m.now = null;
        });
        changed();
        return true;
      },
      /**
       * Its one group in the palette, after Actions: `items(state)` gives `{ label, hint?, run }` lines.
       * @param {{ name: string, items: (state: any) => Array<{ label: string, hint?: string, run: () => void }> }} group
       */
      addPaletteGroup(group) {
        live();
        if (typeof group?.items !== 'function') throw new TypeError(`The palette group of the module ${id} needs an items function.`);
        if (m.group) return refuse(`already has its palette group; a module has at most ${MODULE_LIMITS.paletteGroups}.`);
        const items = group.items;
        const lines = (/** @type {any} */ state) => {
          const list = items(state);
          if (!Array.isArray(list)) throw new TypeError('items must give a list');
          return list.slice(0, MAX_ITEMS).map((it, i) => {
            const label = shortText(it?.label, MAX_LINE);
            if (!label || typeof it.run !== 'function') throw new TypeError('each palette line needs a label and a run function');
            return {
              id: `module:${id}:${i}`,
              label,
              hint: shortText(it.hint, MAX_LINE) ?? undefined,
              icon: 'module',
              run: guard(m, `The palette line ${label}`, it.run, () => undefined),
            };
          });
        };
        m.undo.push(palette.register({ module: id, name: shortText(group.name, MAX_LABEL) ?? name, items: guard(m, 'Its palette group', lines, () => []) }));
        m.group = true;
        return true;
      },
      /**
       * A field on tasks: shown on the task card and in the New task form, kept with the task under the
       * module's id (bulbboard tasks only counts them).
       * @param {{ key: string, label: string, placeholder?: string }} field
       */
      addTaskField(field) {
        live();
        if (typeof field?.key !== 'string' || !FIELD_KEY.test(field.key)) throw new TypeError(`A task field of the module ${id} needs a key: letters, digits, _ and -, starting with a lowercase letter.`);
        const label = shortText(field.label, MAX_LABEL);
        if (!label) throw new TypeError(`The task field ${field.key} needs a label.`);
        if (m.fields.some((f) => f.key === field.key)) return refuse(`already has the task field ${field.key}.`);
        if (m.fields.length >= MODULE_LIMITS.taskFields) return refuse(`already has ${MODULE_LIMITS.taskFields} task fields, the most a module may add.`);
        /** @type {TaskField} */
        const added = { module: id, moduleName: name, key: field.key, label, placeholder: shortText(field.placeholder, MAX_LINE) };
        m.fields.push(added);
        m.undo.push(() => {
          m.fields = m.fields.filter((f) => f !== added);
        });
        changed();
        return true;
      },
    });
  }

  return {
    /** Where modules live and what is wrong with that folder, as the server said. */
    setFolder(/** @type {string | null} */ dir, /** @type {string | null} */ problem) {
      folder.dir = dir;
      folder.problem = problem;
      changed();
    },
    /**
     * A module the server refused, or whose code could not be loaded: listed as failed.
     * @param {ModuleEntry} entry
     */
    refused(entry) {
      all.push({
        status: statusOf(entry, 'failed', entry.reason ?? 'It may not run.'),
        undo: [],
        now: null,
        group: false,
        fields: [],
        sectionIds: [],
      });
      changed();
    },
    /**
     * A module that is new or changed since the person approved it: listed, with its hash, and not run.
     * @param {ModuleEntry} entry
     */
    waiting(entry) {
      all.push({ status: statusOf(entry, 'waiting', null), undo: [], now: null, group: false, fields: [], sectionIds: [] });
      changed();
    },
    /** The page was opened with ?modules=off: no module was asked for. */
    off() {
      folder.off = true;
      changed();
    },
    /** How many modules wait for the person to approve their code. */
    waitingCount() {
      return all.filter((m) => m.status.status === 'waiting').length;
    },
    /**
     * Runs a module's setup with its object to plug in with. Loaded, or failed with the reason (it threw,
     * gave no setup function, or took too long); what it added before it failed is taken out again.
     * @param {ModuleEntry} entry
     * @param {unknown} setup the module file's default export
     * @returns {Promise<ModuleStatus>}
     */
    async load(entry, setup) {
      // One that waited for approval takes its place in the list; any other is there once.
      const at = all.findIndex((x) => x.status.id === entry.id);
      if (at !== -1 && all[at]?.status.status !== 'waiting') throw new TypeError(`The module ${entry.id} is loaded already.`);
      /** @type {Loaded} */
      const m = { status: statusOf(entry, 'loading', null), undo: [], now: null, group: false, fields: [], sectionIds: [] };
      if (at === -1) all.push(m);
      else all[at] = m;
      changed();
      if (typeof setup !== 'function') {
        fail(m, 'Its file has no default export function (export default function setup(bulbboard) { … }).');
        return { ...m.status };
      }
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      try {
        await Promise.race([
          Promise.resolve().then(() => setup(api(m))),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`It did not finish setting up within ${Math.round(setupMs / 1000)} s.`)), setupMs);
          }),
        ]);
        if (m.status.status === 'loading') {
          m.status.status = 'loaded';
          changed();
        }
      } catch (err) {
        fail(m, `Its setup threw: ${message(err)}`, err);
      } finally {
        clearTimeout(timer);
      }
      return { ...m.status };
    },
    /** @returns {{ dir: string | null, problem: string | null, off: boolean, modules: ModuleStatus[] }} */
    overview() {
      return { ...folder, modules: all.map((m) => ({ ...m.status })) };
    },
    /**
     * You allowed an address of module `id` for the relay, or took it back (Settings › Modules): the
     * server keeps it; this is what the list shows until the page loads again.
     * @param {string} id @param {string} origin @param {boolean} allow
     */
    setAllowed(id, origin, allow) {
      const m = all.find((x) => x.status.id === id);
      if (!m) return;
      m.status.connect = m.status.connect.map((c) => (c.origin === origin ? { ...c, allowed: allow } : c));
      changed();
    },
    /** A module's name by its id, for the rail's heading; the id when it is not known. */
    name(/** @type {string} */ id) {
      return all.find((m) => m.status.id === id)?.status.name ?? id;
    },
    /**
     * The modules' Now lines for this state, one at most from each, in the order they loaded. A line that
     * is not what the contract says counts as the module's mistake.
     * @param {any} state
     * @returns {NowLine[]}
     */
    nowLines(state) {
      /** @type {NowLine[]} */
      const lines = [];
      for (const m of all) {
        if (!m.now || m.status.status === 'failed') continue;
        const given = m.now(state);
        if (given === null || given === undefined) continue;
        const raw = /** @type {any} */ (given);
        const text = shortText(raw?.text, MAX_LINE);
        const open = raw?.open ?? null;
        const toSection = open && typeof open.section === 'string' && m.sectionIds.includes(open.section);
        const toRun = open && typeof open.run === 'function';
        if (!text || (open !== null && !toSection && !toRun)) {
          later(() => fail(m, 'Its Now line is not { text, open }: open is { section } of its own or { label, run }.'));
          continue;
        }
        lines.push({
          module: m.status.id,
          name: m.status.name,
          text,
          open: toSection ? { section: open.section } : toRun ? { label: shortText(open.label, MAX_LABEL) ?? 'Open', run: guard(m, 'Its Now line’s Open', open.run, () => undefined) } : null,
        });
      }
      return lines;
    },
    /** Whether a module has a Now line, shown now or not: its place in the strip is kept while it has one. */
    hasNowLine() {
      return all.some((m) => m.now !== null && m.status.status !== 'failed');
    },
    /** @returns {TaskField[]} every module's task fields, in the order they came */
    taskFields() {
      return all.filter((m) => m.status.status !== 'failed').flatMap((m) => m.fields);
    },
    /** @param {() => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * Loads one approved module: a ticket for its code (POST /api/modules/<id>/code, with the token), then
 * the code from this server's own address with the ticket, which holds once and for a few seconds. No
 * blob: URL and no eval: the page runs scripts only from itself.
 * @param {ReturnType<typeof createModuleHost>} host
 * @param {ModuleEntry} entry
 * @param {object} io
 * @param {(id: string) => Promise<string>} io.ticket POST /api/modules/<id>/code, the ticket
 * @param {(url: string) => Promise<any>} [io.importer]
 */
export async function loadModule(host, entry, { ticket, importer = (url) => import(url) }) {
  let setup;
  try {
    const t = await ticket(entry.id);
    setup = (await importer(`/api/modules/${encodeURIComponent(entry.id)}/code?ticket=${encodeURIComponent(t)}`))?.default;
  } catch (err) {
    host.refused({ ...entry, ok: false, reason: `Its code could not be loaded: ${message(err)}` });
    return;
  }
  await host.load(entry, setup);
}

/**
 * Loads the person's modules: the list from the server, then each approved one (loadModule). One that
 * waits for approval is listed and not run; a refused one is listed as failed.
 * @param {ReturnType<typeof createModuleHost>} host
 * @param {object} io
 * @param {() => Promise<{ dir?: string | null, modules?: ModuleEntry[], problem?: string | null }>} io.list GET /api/modules
 * @param {(id: string) => Promise<string>} io.ticket POST /api/modules/<id>/code, the ticket
 * @param {(url: string) => Promise<any>} [io.importer]
 */
export async function loadModules(host, { list, ticket, importer }) {
  const answer = await list();
  const entries = Array.isArray(answer?.modules) ? answer.modules : [];
  if (entries.length === 0 && !answer?.problem) {
    // Nothing installed: the page stays as it is; Settings › Modules still says where modules go.
    host.setFolder(answer?.dir ?? null, null);
    return;
  }
  host.setFolder(answer.dir ?? null, answer.problem ?? null);
  for (const entry of entries) {
    if (!entry.ok) host.refused(entry);
    else if (entry.approved !== true) host.waiting(entry);
    else await loadModule(host, entry, { ticket, importer });
  }
}
