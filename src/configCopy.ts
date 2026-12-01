// What the config guard (src/configWatch.ts) keeps of each watched file besides its hash, so Health can show what
// changed and not only that something did, and which changes Claude Code makes by itself, which hold no worker.
//
// A copy is the file's JSON with every secret replaced by a short hash of it (env and headers, a key that names a token,
// a password or a credential, a URL's user and query), or its lines (CLAUDE.md, the git config keys the guard counts).
// It lives in config-seen.json in Bulbboard's data folder (mode 0600) and is only ever shown on the page.
//
// Claude Code's own changes, the only ones that pass without the person (docs/security-model.md): `model` and each model's `effortLevel` in `modelSettings` of its
// own settings.json (switching the model writes them), the `lastUpdated` of a marketplace in plugins/known_marketplaces.json, an update of a plugin already
// installed from Anthropic's official marketplace in plugins/installed_plugins.json (its version, commit, times, and
// an install path in that marketplace's own cache folder for that plugin), and the plain files the account's skill sync
// writes under skills/synced/ for a skill it already had. Anything else, next to them or alone, still holds.
import { createHash } from 'node:crypto';
import path from 'node:path';

/** A kept copy of a watched file: its JSON with secrets hidden, or its lines. */
export type Copy = { json: unknown } | { lines: string[] };

/** The largest file a copy is kept of; a larger one counts by its hash alone. */
export const MAX_COPY = 256 * 1024;

/** The most lines Health shows of one file's change. */
export const MAX_DIFF = 40;

/** Anthropic's marketplace of plugins, the one whose updates pass by themselves. */
export const OFFICIAL_MARKETPLACE = 'claude-plugins-official';

/** A key whose value is a secret wherever it is; and the objects all of whose values are (env, headers). */
const SECRET_KEY = /token|secret|passw|credential|cookie|bearer|authorization|api[-_]?key$/i;
const SECRET_PARENT = new Set(['env', 'headers']);

/**
 * A secret as the copy keeps it: its whole SHA-256, so two secrets compare as different whenever they are (a prefix
 * could match by chance). Health and server.log show it shortened (shortHidden).
 */
const hidden = (value: string) => `‹hidden ${createHash('sha256').update(value).digest('hex')}›`;

/** A line as Health and server.log show it: each hidden secret's hash cut to 12 characters. */
const shortHidden = (line: string) => line.replace(/‹hidden ([0-9a-f]{12})[0-9a-f]{52}›/g, '‹hidden $1›');

/** A URL with its user and query hidden; any other string as it is. */
function hideInUrl(value: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (!url.username && !url.password && !url.search && !url.hash) return value;
  const user = url.username || url.password ? `${hidden(`${url.username}:${url.password}`)}@` : '';
  const rest = url.search || url.hash ? `?${hidden(`${url.search}${url.hash}`)}` : '';
  return `${url.protocol}//${user}${url.host}${url.pathname}${rest}`;
}

/** A command-line flag that names a secret: `--api-key`, `--token=…`, `-password`. */
const SECRET_FLAG = /^--?[\w.-]*(token|secret|passw|credential|cookie|bearer|auth|api[-_]?key)[\w.-]*(=|$)/i;

/**
 * A program's arguments (an MCP server's `args`) with the value of each flag that names a secret hidden, whether it is
 * written `--token=x` or `--token x`, and any `Bearer x`.
 */
function redactArgs(args: unknown[], secret: boolean): unknown[] {
  return args.map((arg, i) => {
    if (secret || typeof arg !== 'string') return redact(arg, secret);
    const flag = SECRET_FLAG.exec(arg);
    if (flag && flag[2] === '=') return `${arg.slice(0, flag.index + flag[0].length)}${hidden(arg.slice(flag[0].length))}`;
    const before = args[i - 1];
    if (typeof before === 'string' && SECRET_FLAG.test(before) && !before.includes('=') && !arg.startsWith('-')) return hidden(arg);
    return redact(arg.replace(/\b(bearer)\s+\S+/gi, (_m, word: string) => `${word} ${hidden(_m)}`), false);
  });
}

/** `value` with every secret in it replaced by a short hash of it: a change of a secret shows, the secret does not. */
export function redact(value: unknown, secret = false, key: string | null = null): unknown {
  if (Array.isArray(value)) return key === 'args' ? redactArgs(value, secret) : value.map((v) => redact(v, secret));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redact(v, secret || SECRET_KEY.test(k) || SECRET_PARENT.has(k), k);
    return out;
  }
  if (secret && value !== null) return hidden(String(value));
  return typeof value === 'string' ? hideInUrl(value) : value;
}

/**
 * The copy of a watched file read as `bytes`: JSON (a `.json` file) with its secrets hidden, or its lines. None for a
 * file larger than MAX_COPY, or a `.json` one that is not JSON (it may hold anything, a secret included).
 */
export function copyOf(file: string, bytes: Buffer): Copy | null {
  if (bytes.length > MAX_COPY) return null;
  const text = bytes.toString('utf8');
  if (!file.endsWith('.json')) return { lines: text.split('\n') };
  try {
    return { json: redact(JSON.parse(text)) };
  } catch {
    return null;
  }
}

/** The copy of the git config keys the guard counts (`key\nvalue` as git lists them), secrets hidden. */
export function gitCopy(entries: readonly string[]): { lines: string[] } {
  return {
    lines: entries.map((entry) => {
      const cut = entry.indexOf('\n');
      const [key, value] = cut < 0 ? [entry, null] : [entry.slice(0, cut), entry.slice(cut + 1)];
      return value === null ? key : `${key} = ${SECRET_KEY.test(key) ? hidden(value) : hideInUrl(value)}`;
    }),
  };
}

/** A JSON value as one line per value, `path = value`, keys sorted: what Health shows of it, and how two are compared. */
export function flatten(value: unknown, at = ''): string[] {
  const here = at || '(top)';
  if (Array.isArray(value)) return value.length === 0 ? [`${here} = []`] : value.flatMap((v, i) => flatten(v, `${at}[${i}]`));
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return entries.length === 0 ? [`${here} = {}`] : entries.flatMap(([k, v]) => flatten(v, at ? `${at}.${k}` : k));
  }
  return [`${here} = ${JSON.stringify(value)}`];
}

const linesOf = (copy: Copy): string[] => ('json' in copy ? flatten(copy.json) : copy.lines);

/** The lines gone from `before` (`- `) and new in `after` (`+ `), counted with their repeats; JSON in path order. */
export function copyDiff(before: Copy, after: Copy): string[] {
  const [a, b] = [linesOf(before), linesOf(after)];
  const left = new Map<string, number>();
  for (const line of b) left.set(line, (left.get(line) ?? 0) + 1);
  const gone: string[] = [];
  for (const line of a) {
    const n = left.get(line) ?? 0;
    if (n > 0) left.set(line, n - 1);
    else gone.push(line);
  }
  const back = new Map<string, number>();
  for (const line of a) back.set(line, (back.get(line) ?? 0) + 1);
  const added: string[] = [];
  for (const line of b) {
    const n = back.get(line) ?? 0;
    if (n > 0) back.set(line, n - 1);
    else added.push(line);
  }
  const marked = [...gone.map((l) => ({ l, mark: '-' })), ...added.map((l) => ({ l, mark: '+' }))];
  // JSON lines read best side by side by path; a text's gone lines, then its new ones.
  if ('json' in before && 'json' in after) marked.sort((x, y) => (x.l < y.l ? -1 : x.l > y.l ? 1 : x.mark === '-' ? -1 : 1));
  return marked.map(({ l, mark }) => shortHidden(`${mark} ${l}`));
}

/** The entries of a folder, by path below it: what the guard hashed of each (its content's hash, a link, unreadable). */
export type Entries = Record<string, string[]>;

/** The paths below a folder that were added (`+ `), removed (`- `) or changed (`~ `). */
export function entriesDiff(before: Entries, after: Entries): string[] {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const lines: string[] = [];
  for (const p of paths) {
    const [b, a] = [before[p], after[p]];
    if (b === undefined) lines.push(`+ ${p}`);
    else if (a === undefined) lines.push(`- ${p}`);
    else if (JSON.stringify(a) !== JSON.stringify(b)) lines.push(`~ ${p}`);
  }
  return lines;
}

/** At most MAX_DIFF lines, then how many more. */
export const capped = (lines: readonly string[]): string[] => (lines.length > MAX_DIFF ? [...lines.slice(0, MAX_DIFF), `… and ${lines.length - MAX_DIFF} more`] : [...lines]);

/**
 * `json` without what Claude Code writes by itself into the file `key` of its folder `config`; the same value for any
 * other file. An install path counts as Claude Code's own only in the official marketplace's cache folder of that plugin.
 */
function withoutOwn(key: string, config: string, json: unknown): unknown {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) return json;
  const copy = structuredClone(json) as Record<string, unknown>;
  if (key === path.join(config, 'settings.json')) {
    // A model switch: `model`, and each model's `effortLevel` in `modelSettings`; any other key there stays.
    delete copy.model;
    const per = copy.modelSettings;
    if (per !== null && typeof per === 'object' && !Array.isArray(per)) {
      for (const [model, settings] of Object.entries(per)) {
        if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) continue;
        delete (settings as Record<string, unknown>).effortLevel;
        if (Object.keys(settings).length === 0) delete (per as Record<string, unknown>)[model];
      }
      if (Object.keys(per).length === 0) delete copy.modelSettings;
    }
  } else if (key === path.join(config, 'plugins', 'known_marketplaces.json')) {
    for (const market of Object.values(copy)) if (market !== null && typeof market === 'object' && !Array.isArray(market)) delete (market as Record<string, unknown>).lastUpdated;
  } else if (key === path.join(config, 'plugins', 'installed_plugins.json')) {
    const plugins = copy.plugins;
    if (plugins === null || typeof plugins !== 'object' || Array.isArray(plugins)) return copy;
    for (const [id, installs] of Object.entries(plugins)) {
      const at = id.lastIndexOf('@');
      const [name, market] = [id.slice(0, at), id.slice(at + 1)];
      if (at <= 0 || market !== OFFICIAL_MARKETPLACE || !Array.isArray(installs)) continue;
      const cache = path.join(config, 'plugins', 'cache', market, name);
      for (const install of installs) {
        if (install === null || typeof install !== 'object' || Array.isArray(install)) continue;
        const i = install as Record<string, unknown>;
        for (const k of ['version', 'gitCommitSha', 'installedAt', 'lastUpdated']) delete i[k];
        const where = i.installPath;
        // The plugin's own version folder in that cache, nowhere else: a path elsewhere would load other code.
        if (typeof where === 'string' && path.dirname(where) === cache && !['.', '..', ''].includes(path.basename(where))) delete i.installPath;
      }
    }
  }
  return copy;
}

/**
 * Whether the change from `before` to `after` of the file `key` (whose hash changed) is Claude Code's own alone (see the
 * top of this file): the two copies are the same once what Claude Code writes by itself is taken out of both, so a change
 * of layout alone passes too. Lines (CLAUDE.md, a git config) are never Claude Code's own.
 */
export function ownFileChange(key: string, config: string, before: Copy, after: Copy): boolean {
  if (!('json' in before) || !('json' in after)) return false;
  const [b, a] = [flatten(withoutOwn(key, config, before.json)).join('\n'), flatten(withoutOwn(key, config, after.json)).join('\n')];
  return b === a;
}

/**
 * The synced skill a path below the skills folder belongs to: `synced/<id>/<skill>` for a file of a skill,
 * `synced/<id>` for a file of the sync's own folder (its manifest); null for anything else.
 */
function syncedUnit(p: string): string | null {
  const parts = p.split('/');
  if (parts[0] !== 'synced' || parts.length < 3) return null;
  return parts.slice(0, parts.length > 3 ? 3 : 2).join('/');
}

/**
 * Whether every path that changed below the folder `key` (as configPrint names it, with a trailing /) is the account's
 * skill sync's: under synced/, of a synced skill (or the sync's own folder) that was there before, and gone or a plain
 * file (its content's hash alone). So a skill updated by the sync passes, while a new skill or a new folder under synced/
 * holds until the person has seen it, as any other rare change does; and a link (which could load a folder from
 * anywhere), an entry that cannot be read or a loop there holds too.
 */
export function ownFolderChange(key: string, config: string, before: Entries, after: Entries): boolean {
  if (key !== `${path.join(config, 'skills')}/`) return false;
  const changed = entriesDiff(before, after).map((line) => line.slice(2));
  const plain = (what: string[] | undefined) => what === undefined || (what.length === 1 && /^[0-9a-f]{32}$/.test(what[0]!));
  const known = (p: string) => {
    if (after[p] === undefined) return true;
    const unit = syncedUnit(p);
    return unit !== null && Object.keys(before).some((b) => b.startsWith(`${unit}/`));
  };
  return changed.length > 0 && changed.every((p) => p.startsWith('synced/') && plain(after[p]) && known(p));
}
