import { fence } from './fence.ts';
import type { Action } from './server.ts';
import { type Demand, Poller } from './sources/poller.ts';
import type { SourceView } from './state.ts';
import { CLI } from './brand.ts';

/**
 * The places in the server a module plugs into (docs/modules.md, "Design in short"), kept by owner, a
 * module of the person's (src/moduleServer.ts). What an owner adds carries its id:
 * - action groups: `<id>.<verb>`, which `bulbboard <id> <verb>` calls;
 * - pollers: `<id>.<name>`, which /api/refresh names, started and stopped with the server;
 * - its part of the state: `state.modules.<id>`;
 * - Needs-you items of one generic kind ('module');
 * - one section in the orchestrator's brief: a module's instructions, and what it shows of its own
 *   server or of other people only in a fence(), as data.
 * Owners are taken out whole (remove), pollers stopped. Nothing an owner gives is trusted to be well
 * formed: needs, state and brief text are checked and cut here, and one that throws counts as none.
 */

export interface Owner {
  id: string;
  name: string;
}

/** A Needs-you item an owner gives, as the state carries it (Need, kind 'module'). */
export interface ModuleNeed {
  kind: 'module';
  module: string;
  moduleName: string;
  key: string;
  title: string;
  detail: string | null;
  /** An https link the page opens in a new tab; nothing else is linked. */
  link: { label: string; url: string } | null;
}

export interface BriefSection {
  title: string;
  text: string;
}

/**
 * What an owner gives for its brief section: `text`, instructions its author wrote, and `data`, what it
 * shows of anything else (its own server, other people), which goes in a fence() as data.
 */
export interface BriefParts {
  text: string;
  data?: string | null;
}

/** What the orchestrator's brief is written for: who the person is and how the CLI is run. */
export interface BriefContext {
  operator: string;
  cli: string;
}

/** A verb of a module, for `bulbboard <module>` and its help. */
export interface ModuleCommand {
  module: string;
  verb: string;
  usage: string | null;
  pageOnly: boolean;
}

/** A module's part of the state: what it set, and how its pollers stand. */
export interface ModuleStateView {
  name: string;
  state: unknown;
  sources: Record<string, SourceView>;
  /** Why its state, needs or brief section could not be given last time; null when they could. */
  error: string | null;
}

export interface Registration {
  readonly owner: Owner;
  /** Adds verbs: each becomes the action `<id>.<verb>`. A verb used twice throws. */
  addActions(group: Record<string, Action & { usage?: string }>): void;
  /** A poller, started with the others (or at once when they run). Its source is `<id>.<name>`, a built-in's just `name`. */
  addPoller<T>(name: string, fetch: () => Promise<T>, options: { intervalMs: number | (() => number); demand?: boolean; onData?: (data: T) => void }): Poller<T>;
  /** Its part of the state, read on each state. One per owner: a second replaces the first. */
  setState(read: () => unknown): void;
  /** Its Needs-you items, read on each state. */
  addNeeds(read: () => unknown): void;
  /** Its section in the orchestrator's brief, written on each start of the orchestrator. */
  addBriefSection(read: (ctx: BriefContext) => string | BriefParts | null): void;
}

export const OWNER_ID = /^[a-z][a-z0-9-]{0,39}$/;
export const VERB = /^[a-z][a-z0-9-]{0,30}$/;
const POLLER_NAME = /^[a-z][a-z0-9-]{0,30}$/;
const NEED_KEY = /^[\w.:/#-]{1,200}$/;
export const LIMITS = { needs: 5, title: 120, detail: 300, label: 40, stateBytes: 64 * 1024, brief: 2000, briefData: 3000, actions: 20, pollers: 4 };

/**
 * The CLI's own commands (bin/bulbboard.mjs) and the prefixes of the core's actions: no module may
 * be called by one of these, so `bulbboard <module>` never shadows a command and no module action
 * stands beside a core one. test/module-hooks.test.ts holds it to the CLI's list.
 */
export const CORE_COMMANDS = [
  'sessions', 'start', 'stop', 'wake', 'send', 'ask-person', 'read', 'listen', 'model', 'waiting-on', 'hold', 'handoff', 'guardrail', 'guardrails', 'anchor', 'decision', 'decisions',
  'review', 'reviews', 'reviewers', 'council-review', 'council-analysis', 'legal', 'law-check', 'tasks', 'ideas', 'agents', 'skills', 'checkup', 'limits', 'url', 'token', 'help',
  'modules', 'module', CLI, 'state', 'refresh', 'hello', 'version', 'menubar', 'commands', 'api',
  'findings', 'folders', 'guide', 'setup', 'orchestrator', 'access', 'repos', 'queue', 'cleanup', 'fleet', 'notify', 'settings', 'login', 'terminals',
  'tabs', 'updates', 'health', 'agent', 'packages', 'awake', 'trust', 'config', 'auto-merge', 'automerge',
  // Last and with no comma after it: test/launch.test.ts takes the name followed by a comma for code that runs open(1).
  'open'
];

const oneLine = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();
  return text === '' ? null : text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const httpsLink = (raw: unknown): { label: string; url: string } | null => {
  if (!raw || typeof raw !== 'object') return null;
  const { label, url } = raw as Record<string, unknown>;
  if (typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    return { label: oneLine(label, LIMITS.label) ?? 'Open', url: parsed.href };
  } catch {
    return null;
  }
};

/** A module's brief text or data: no line opens a heading of its own, no control characters, cut at `max`. */
function briefText(raw: string, max = LIMITS.brief): string {
  const clean = raw.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]+/g, ' ');
  const cut = clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
  return cut
    .split('\n')
    .map((line) => (/^\s{0,3}#/.test(line) ? `  ${line.trimStart().replace(/^#+\s*/, '')}` : line))
    .join('\n')
    .trim();
}

interface Entry {
  owner: Owner;
  actions: Map<string, Action & { usage?: string }>;
  pollers: Map<string, Poller<unknown>>;
  state: (() => unknown) | null;
  needs: Array<() => unknown>;
  brief: ((ctx: BriefContext) => string | BriefParts | null) | null;
  error: string | null;
}

const sourceView = (p: Poller<unknown>): SourceView => {
  const s = p.snapshot;
  return { updatedAt: s.updatedAt, attemptedAt: s.attemptedAt, error: s.error, running: s.running };
};

export function createHooks({ reserved = [], demand, now = Date.now }: { reserved?: Iterable<string>; demand?: Demand; now?: () => number } = {}) {
  const owners = new Map<string, Entry>();
  const taken = new Set(reserved);
  let running = false;

  const sourceOf = (entry: Entry, name: string) => `${entry.owner.id}.${name}`;
  const failed = (entry: Entry, what: string, err: unknown) => {
    entry.error = `${what}: ${err instanceof Error ? err.message : String(err)}`;
  };

  return {
    /** Takes an owner in; throws when its id is not one, is a core command or is already taken. */
    register(owner: Owner): Registration {
      if (!OWNER_ID.test(owner.id)) throw new Error(`${owner.id} is not an id: lowercase letters, digits and dashes, starting with a letter.`);
      if (owners.has(owner.id)) throw new Error(`${owner.id} is already taken by ${owners.get(owner.id)!.owner.name}.`);
      if (taken.has(owner.id)) throw new Error(`${owner.id} is the name of a Bulbboard command; rename the module's folder.`);
      const entry: Entry = { owner: { ...owner }, actions: new Map(), pollers: new Map(), state: null, needs: [], brief: null, error: null };
      owners.set(owner.id, entry);
      const live = () => {
        if (owners.get(owner.id) !== entry) throw new Error(`${owner.id} was taken out.`);
      };
      return {
        owner: entry.owner,
        addActions(group) {
          live();
          for (const [verb, action] of Object.entries(group)) {
            if (!VERB.test(verb)) throw new Error(`${verb} is not a verb: lowercase letters, digits and dashes, starting with a letter.`);
            if (entry.actions.has(verb)) throw new Error(`${owner.id} already has the verb ${verb}.`);
            if (entry.actions.size >= LIMITS.actions) throw new Error(`${owner.id} has ${LIMITS.actions} verbs, the most an owner may have.`);
            if (typeof action?.run !== 'function') throw new Error(`The verb ${verb} needs a run function.`);
            entry.actions.set(verb, action);
          }
        },
        addPoller(name, fetch, options) {
          live();
          if (!POLLER_NAME.test(name)) throw new Error(`${name} is not a poller name: lowercase letters, digits and dashes.`);
          if (entry.pollers.has(name)) throw new Error(`${owner.id} already has the poller ${name}.`);
          if (entry.pollers.size >= LIMITS.pollers) throw new Error(`${owner.id} has ${LIMITS.pollers} pollers, the most an owner may have.`);
          const poller = new Poller(sourceOf(entry, name), fetch, { intervalMs: options.intervalMs, onData: options.onData, demand: options.demand ? demand : undefined });
          entry.pollers.set(name, poller as Poller<unknown>);
          if (running) poller.start();
          return poller;
        },
        setState(read) {
          live();
          entry.state = read;
        },
        addNeeds(read) {
          live();
          entry.needs.push(read);
        },
        addBriefSection(read) {
          live();
          entry.brief = read;
        },
      };
    },

    /** Takes an owner out with all it added; its pollers stop. */
    remove(id: string): void {
      const entry = owners.get(id);
      if (!entry) return;
      for (const poller of entry.pollers.values()) poller.stop();
      owners.delete(id);
    },

    has: (id: string) => owners.has(id),

    start(): void {
      running = true;
      for (const entry of owners.values()) for (const poller of entry.pollers.values()) poller.start();
    },
    stop(): void {
      running = false;
      for (const entry of owners.values()) for (const poller of entry.pollers.values()) poller.stop();
    },

    /** The action `<id>.<verb>`, or undefined. */
    action(name: string): Action | undefined {
      const dot = name.indexOf('.');
      if (dot < 1) return undefined;
      const entry = owners.get(name.slice(0, dot));
      if (!entry) return undefined;
      return entry.actions.get(name.slice(dot + 1));
    },

    /** Every module verb, for the CLI's help. */
    commands(): ModuleCommand[] {
      return [...owners.values()]
        .flatMap((e) => [...e.actions].map(([verb, a]) => ({ module: e.owner.id, verb, usage: oneLine(a.usage, 200), pageOnly: Boolean(a.pageOnly) })));
    },

    /** The poller a refresh names: a module's as `<id>.<name>`. */
    poller(source: string): Poller<unknown> | undefined {
      for (const entry of owners.values()) for (const [name, poller] of entry.pollers) if (sourceOf(entry, name) === source) return poller;
      return undefined;
    },
    sources(): string[] {
      return [...owners.values()].flatMap((e) => [...e.pollers.keys()].map((n) => sourceOf(e, n)));
    },

    /** Each module's part of the state, by id. */
    states(): Record<string, ModuleStateView> {
      const all: Record<string, ModuleStateView> = {};
      for (const entry of owners.values()) {
        let state: unknown = null;
        if (entry.state) {
          try {
            const value = entry.state();
            const text = JSON.stringify(value ?? null);
            if (text.length > LIMITS.stateBytes) throw new Error(`it is larger than ${LIMITS.stateBytes / 1024} KB`);
            state = JSON.parse(text);
          } catch (err) {
            failed(entry, 'Its state', err);
          }
        }
        all[entry.owner.id] = { name: entry.owner.name, state, sources: Object.fromEntries([...entry.pollers].map(([n, p]) => [n, sourceView(p)])), error: entry.error };
      }
      return all;
    },

    /** Every owner's Needs-you items, checked: at most LIMITS.needs each, one line of text, https links only. */
    needs(): ModuleNeed[] {
      const found: ModuleNeed[] = [];
      for (const entry of owners.values()) {
        const mine: ModuleNeed[] = [];
        for (const read of entry.needs) {
          let list: unknown;
          try {
            list = read();
          } catch (err) {
            failed(entry, 'Its Needs-you items', err);
            continue;
          }
          if (!Array.isArray(list)) continue;
          for (const raw of list) {
            if (mine.length >= LIMITS.needs || !raw || typeof raw !== 'object') continue;
            const item = raw as Record<string, unknown>;
            const title = oneLine(item.title, LIMITS.title);
            const key = typeof item.key === 'string' && NEED_KEY.test(item.key) ? item.key : null;
            if (!title || !key || mine.some((n) => n.key === key)) continue;
            mine.push({ kind: 'module', module: entry.owner.id, moduleName: entry.owner.name, key, title, detail: oneLine(item.detail, LIMITS.detail), link: httpsLink(item.link) });
          }
        }
        found.push(...mine);
      }
      return found;
    },

    /**
     * The brief's sections: a module's under its name, its text cut and with no heading of its own, and
     * its data after it in a fence().
     */
    briefSections(ctx: BriefContext): BriefSection[] {
      const sections: BriefSection[] = [];
      for (const entry of owners.values()) {
        if (!entry.brief) continue;
        let given: string | BriefParts | null;
        try {
          given = entry.brief(ctx);
        } catch (err) {
          failed(entry, 'Its brief section', err);
          continue;
        }
        const parts = typeof given === 'string' ? { text: given, data: null } : given && typeof given === 'object' ? given : null;
        if (!parts) continue;
        const name = oneLine(entry.owner.name, 40) ?? entry.owner.id;
        const text = typeof parts.text === 'string' ? briefText(parts.text) : '';
        const data =
          typeof parts.data === 'string' && parts.data.trim() !== ''
            ? fence(briefText(parts.data, LIMITS.briefData), {
                label: `data of the ${name} module`,
                writtenBy: `the ${name} module`,
                source: 'what its server part passed on (its own server or other people)',
                at: now(),
                budget: LIMITS.briefData,
              })
            : null;
        const whole = [text, data].filter((p) => p !== null && p !== '').join('\n\n');
        if (whole === '') continue;
        sections.push({ title: `${name} (module)`, text: whole });
      }
      return sections;
    },
  };
}

export type Hooks = ReturnType<typeof createHooks>;
