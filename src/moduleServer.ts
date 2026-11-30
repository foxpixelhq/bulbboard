import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { refuse } from './actions/respond.ts';
import type { Hooks } from './hooks.ts';
import type { ModuleStore } from './modules.ts';
import type { ProxyAnswer, ProxyRequest } from './moduleProxy.ts';
import type { Action, Caller } from './server.ts';
import { writeAtomically } from './store.ts';

/**
 * The server parts of the person's modules (docs/modules.md, server.js). A server part is one ES module
 * file a module names in module.json ("server"); it runs only once you approved the module as it is now,
 * and is imported from the exact text that was checked and hashed (a data: URL), never from the folder,
 * so a file swapped after the check is not what runs. Its default export gets one object to plug into
 * the places of src/hooks.ts, under the module's id. One that throws while it sets up, or takes longer
 * than SETUP_MS, is taken out with all it added. BULBBOARD_MODULES=off loads none (the store gives
 * none).
 *
 * A running server part is checked again (`check`, on each listing of the modules and every minute) and
 * taken out once it is no longer approved as it is now or its folder is gone.
 *
 * A server part runs in this process with Node's full rights; approval is what it is trusted on. The
 * `fetch` it is given goes through the relay (allowed addresses only, logged); while a verb a session or
 * the CLI called runs (and whatever it starts, timers included), both `call.fetch` and the module-wide
 * `bulbboard.fetch` refuse, as the page's relay refuses them.
 */

export const SETUP_MS = 5000;
/** A module's poller runs at most this often, and at least once a day. */
export const POLL_LIMITS = { minSeconds: 15, maxSeconds: 86_400 };
const MAX_STORAGE = 256 * 1024;
const MAX_LINES = 200;

/**
 * `stopped`: it ran, then its files changed, its approval went or its folder was deleted, and `check`
 * took out all it had added. An ES module cannot be unloaded, so timers of its own may run on in this
 * process until Bulbboard restarts.
 */
export type ServerStatus = { status: 'loaded'; hash: string } | { status: 'failed'; reason: string } | { status: 'stopped'; reason: string };

type Relay = (id: string, ask: ProxyRequest) => Promise<ProxyAnswer>;

export interface ModuleServerOptions {
  store: Pick<ModuleStore, 'list' | 'serverPart'>;
  hooks: Hooks;
  relay: Relay;
  /** Where each module's storage file is kept (<dir>/<id>.json), outside the modules folder. */
  dataDir: string;
  /** How the code is imported; tests hand in their own. */
  importer?: (url: string) => Promise<unknown>;
  setupMs?: number;
  /** Who refusals name. */
  operator?: () => string;
}

/** What a module's action gives back: a message and lines the CLI prints, or `{ ok: false, message }` to refuse. */
interface ActionOutcome {
  ok?: boolean;
  message?: unknown;
  lines?: unknown;
  data?: unknown;
}

/** Who called the verb now running: a fetch with no caller of its own asks this. */
const verbCaller = new AsyncLocalStorage<Caller>();

/** A module's own words, with no control characters (a terminal's escape sequences), carriage returns or marks that turn text around. */
const clean = (value: string): string => value.replace(/[\x00-\x1f\x7f-\x9f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '');
const text = (value: unknown, max = 500): string | null => {
  const shown = typeof value === 'string' ? clean(value).trim() : '';
  return shown === '' ? null : shown.slice(0, max);
};

export function createModuleServer({ store, hooks, relay, dataDir, importer = (url) => import(url), setupMs = SETUP_MS, operator = () => 'you' }: ModuleServerOptions) {
  const statuses = new Map<string, ServerStatus>();
  /** Loads run one at a time: a module approved twice in a row is set up once after the other. */
  let loading: Promise<unknown> = Promise.resolve();

  /** The object a server part plugs in with; everything it adds goes under its id. */
  function api(id: string, name: string, version: string, reg: ReturnType<Hooks['register']>, phase: { settingUp: boolean }) {
    const refused = (message: string): ProxyAnswer => ({ ok: false, code: 'page-only', message });
    const fetchFor = (own: Caller | null) => (url: unknown, init: Omit<ProxyRequest, 'url'> = {}) => {
      // The module-wide fetch (no caller of its own) takes the one of the verb it runs in, if any.
      const caller = own ?? verbCaller.getStore() ?? null;
      return caller && !caller.fromPage ? Promise.resolve(refused(`Only ${operator()} at the Bulbboard page reaches the module's server; a session cannot.`)) : relay(id, { ...init, url });
    };
    const file = path.join(dataDir, `${id}.json`);
    return Object.freeze({
      module: Object.freeze({ id, name, version }),
      /**
       * A verb: the action `<id>.<verb>`, and `bulbboard <id> <verb> [words] [--option value]` from the
       * CLI, which sends `{ args, options }`. `run(input, call)` gives `{ message, lines?, data? }`, or
       * `{ ok: false, message }` to refuse; `call` says who asked and has a `fetch` that refuses a session.
       */
      addAction(verb: string, spec: { run: (input: Record<string, unknown>, call: { fromPage: boolean; sessionId: string | null; fetch: ReturnType<typeof fetchFor> }) => unknown; usage?: string; pageOnly?: string }) {
        if (typeof spec?.run !== 'function') throw new TypeError(`The verb ${verb} needs a run function.`);
        const action: Action & { usage?: string } = {
          ...(text(spec.pageOnly, 120) ? { pageOnly: text(spec.pageOnly, 120)! } : {}),
          usage: text(spec.usage, 200) ?? undefined,
          run: async (body, caller) => {
            let out: ActionOutcome | undefined;
            try {
              out = (await verbCaller.run(caller, () => spec.run(body, { fromPage: caller.fromPage, sessionId: caller.sessionId, fetch: fetchFor(caller) }))) as ActionOutcome | undefined;
            } catch (err) {
              return refuse('failed', `${name} failed: ${err instanceof Error ? err.message : String(err)}`);
            }
            if (out?.ok === false) return refuse('invalid', text(out.message) ?? `${name} refused.`);
            const lines = Array.isArray(out?.lines) ? out.lines.slice(0, MAX_LINES).map((l) => clean(String(l)).slice(0, 500)) : undefined;
            return { status: 200, body: { ok: true, message: text(out?.message) ?? 'Done.', ...(lines ? { lines } : {}), ...(out?.data !== undefined ? { data: out.data } : {}) } };
          },
        };
        reg.addActions({ [verb]: action });
      },
      /** A poller, every `everySeconds` (15 s to a day); `data()` is its last good result. */
      addPoller(pollerName: string, spec: { everySeconds: number; run: () => unknown }) {
        if (typeof spec?.run !== 'function') throw new TypeError(`The poller ${pollerName} needs a run function.`);
        const seconds = spec.everySeconds;
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < POLL_LIMITS.minSeconds || seconds > POLL_LIMITS.maxSeconds) {
          throw new TypeError(`The poller ${pollerName} runs every ${POLL_LIMITS.minSeconds} to ${POLL_LIMITS.maxSeconds} seconds.`);
        }
        const run = spec.run;
        // No one's, even when a verb refreshes it: its next runs (timers set from this one) must not carry that verb's caller.
        const poller = reg.addPoller(pollerName, async () => verbCaller.exit(() => run()), { intervalMs: seconds * 1000, demand: true });
        return Object.freeze({ data: () => poller.snapshot.data, refresh: () => poller.refresh() });
      },
      /** Its part of the state, `state.modules.<id>.state`: a function read on each state, JSON of up to 64 KB. */
      setState(read: () => unknown) {
        if (typeof read !== 'function') throw new TypeError('setState takes a function of nothing that gives the state.');
        reg.setState(read);
      },
      /** Needs-you items: a function that gives `[{ key, title, detail?, link? }]`, five at most. */
      addNeeds(read: () => unknown) {
        if (typeof read !== 'function') throw new TypeError('addNeeds takes a function that gives the items.');
        reg.addNeeds(read);
      },
      /**
       * Its section in the orchestrator's brief, given while it sets up: `text`, fixed instructions (its
       * `{cli}` and `{operator}` are filled in), and `data()`, read on each brief, which shows what came
       * from anywhere else (its own server, other people) and goes in a fence() as data.
       */
      addBriefSection(section: string | { text: string; data?: () => unknown }) {
        if (!phase.settingUp) throw new Error(`${name} may add its brief section only while it sets up.`);
        const spec = typeof section === 'string' ? { text: section } : section;
        if (!spec || typeof spec !== 'object' || typeof spec.text !== 'string') {
          throw new TypeError('addBriefSection takes fixed text, or { text, data }: the text is instructions, the same each time ({cli} and {operator} are filled in); what changes goes in data().');
        }
        if (spec.data !== undefined && typeof spec.data !== 'function') throw new TypeError('In addBriefSection, data is a function that gives the text to show as data.');
        const fixed = spec.text;
        const data = spec.data;
        reg.addBriefSection(({ operator: who, cli }) => {
          const shown = data?.();
          return {
            text: fixed.replaceAll('{cli}', cli).replaceAll('{operator}', who),
            data: typeof shown === 'string' ? shown : shown === undefined || shown === null ? null : JSON.stringify(shown, null, 2),
          };
        });
      },
      /** A call to the module's own server through the relay: only to an address you allowed; refused within a verb a session or the CLI called. */
      fetch: fetchFor(null),
      /** A small JSON store of its own (256 KB), kept outside the modules folder. */
      storage: Object.freeze({
        async read(): Promise<unknown> {
          try {
            return JSON.parse(await readFile(file, 'utf8'));
          } catch {
            return null;
          }
        },
        async write(value: unknown): Promise<void> {
          const json = JSON.stringify(value ?? null);
          if (json.length > MAX_STORAGE) throw new Error(`The storage of ${name} holds at most ${MAX_STORAGE / 1024} KB.`);
          await mkdir(dataDir, { recursive: true, mode: 0o700 });
          await writeAtomically(file, `${json}\n`);
        },
      }),
    });
  }

  async function loadOne(id: string): Promise<ServerStatus | null> {
    hooks.remove(id);
    statuses.delete(id);
    const part = await store.serverPart(id);
    if (!part) return null;
    const fail = (reason: string): ServerStatus => {
      hooks.remove(id);
      const status: ServerStatus = { status: 'failed', reason };
      statuses.set(id, status);
      console.error(`Bulbboard: the server part of the module ${id} failed: ${reason}`);
      return status;
    };
    let reg: ReturnType<Hooks['register']>;
    try {
      reg = hooks.register({ id, name: part.name });
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    try {
      // The exact text that was checked and hashed; a module of its own, with no files beside it.
      const loaded = (await importer(`data:text/javascript;base64,${Buffer.from(part.text).toString('base64')}`)) as { default?: unknown } | null;
      const setup = loaded?.default;
      /** What may be given only while it sets up (its brief section) is refused after. */
      const phase = { settingUp: true };
      if (typeof setup !== 'function') return fail('Its server file has no default export function (export default function setup(bulbboard) { … }).');
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Its setup did not finish within ${setupMs / 1000} seconds.`)), setupMs);
      });
      try {
        await Promise.race([Promise.resolve().then(() => setup(api(id, part.name, part.version, reg, phase))), late]);
      } finally {
        clearTimeout(timer);
        phase.settingUp = false;
      }
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    const status: ServerStatus = { status: 'loaded', hash: part.hash };
    statuses.set(id, status);
    return status;
  }

  const queued = <T>(work: () => Promise<T>): Promise<T> => {
    const result = loading.then(work);
    loading = result.catch(() => undefined);
    return result;
  };

  return {
    /** Every approved module's server part, at start. */
    loadAll(): Promise<void> {
      return queued(async () => {
        const { modules } = await store.list();
        for (const m of modules) if (m.ok && m.approved && m.server !== null) await loadOne(m.id);
      });
    },
    /** Module `id`'s server part as it is now (after an approval): the old one is taken out first. Null when it has none or may not run. */
    load(id: string): Promise<ServerStatus | null> {
      return queued(() => loadOne(id));
    },
    /**
     * Takes out each running server part that may no longer run: its folder is gone, it is no longer
     * approved as it is now (any of its files changed, or the approval went), or it lost its server part.
     */
    check(): Promise<void> {
      return queued(async () => {
        const running = [...statuses].flatMap(([id, s]) => (s.status === 'loaded' ? [{ id, hash: s.hash }] : []));
        if (running.length === 0) return;
        const { modules } = await store.list();
        for (const { id, hash } of running) {
          const m = modules.find((x) => x.id === id);
          const reason = !m
            ? 'Its folder is gone.'
            : !m.ok
              ? m.reason
              : !m.approved
                ? 'It is no longer approved as it is now.'
                : m.serverHash !== hash
                  ? 'Its server part changed since it started; approve it again to run the new one.'
                  : null;
          if (reason === null) continue;
          hooks.remove(id);
          statuses.set(id, { status: 'stopped', reason });
          console.error(`Bulbboard: took out the server part of the module ${id}: ${reason}`);
        }
      });
    },
    status(id: string): ServerStatus | null {
      return statuses.get(id) ?? null;
    },
  };
}

export type ModuleServer = ReturnType<typeof createModuleServer>;
