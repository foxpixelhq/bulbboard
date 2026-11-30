import type { Dirent } from 'node:fs';
import { open, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { packageSkillNames } from './builtinSkills.ts';
import { type OriginGroup, type Place, type Placed, type PluginInfo, type PluginInstall, type Source, NO_DEFINITION_WHY, placeSource, realPlaces } from './agentOrigin.ts';
import { isRecord } from './parsers/errors.ts';
import { scrub } from './scrub.ts';
import { type UsageEntry, type UsageScan, scanUsage } from './usage.ts';

/**
 * The agent and skill matrix: one row per agent (or skill), one column per repo plus the orchestrator.
 * What exists comes from definition files, read for their frontmatter only and never run; what was used
 * comes from the transcripts (src/usage.ts). Files in a repo are untrusted: their text is only ever kept
 * as plain, short text for the page to escape.
 */

export const WINDOW_DAYS = 30;
const HEADER_BYTES = 16 * 1024;
const MAX_ENTRIES = 300;
/** How many folders deep slash commands are looked for under .claude/commands. */
const MAX_COMMAND_DEPTH = 4;
const MAX_NAME = 100;
const MAX_DESCRIPTION = 200;
const MAX_FIELD = 300;
export const ORCHESTRATOR = 'orchestrator';
export const REVIEWS = 'reviews';

export type Kind = 'agents' | 'skills';

export interface MatrixColumn {
  /** "orchestrator", "reviews", or the repo's full path. */
  id: string;
  label: string;
  kind: 'orchestrator' | 'repo' | 'reviews';
}

/** Where a row comes from, as a kind: "none" when no definition was found on disk. */
export type OriginKind = 'built-in' | 'user' | 'plugin' | 'project' | 'review-role' | 'none';

/** One agent or skill in one column: how often it was used there, and whether it is defined there. */
export interface Cell {
  uses: number;
  available: boolean;
}

export interface MatrixRow {
  name: string;
  /** The first sentence of its description: what it is responsible for. */
  description: string;
  /** The whole description, as plain text on one line (at most 2000 characters). */
  fullDescription: string;
  /** Where it comes from: built in, user, plugin <name>, project <repo>, Bulbboard review role, or no definition on disk. */
  origin: string;
  origins: string[];
  /** The kind of the first source. */
  originKind: OriginKind;
  /** The origin group of the first source (src/agentOrigin.ts): what the tile's chip says; unknown without one. */
  group: OriginGroup;
  /** Why the group is unknown; null otherwise. */
  groupWhy: string | null;
  /** Each definition behind the row, with where it comes from and whether it may be deleted. */
  sources: Source[];
  /** The definition files, with ~ for the home folder; none for a built-in agent, and none when no definition was found. */
  files: string[];
  model: string | null;
  tools: string | null;
  /** Uses in the window, in every folder. */
  total: number;
  /** Of the total, the uses in folders that are no column (scratch folders and the like). */
  elsewhere: number;
  lastUsed: number | null;
  /** One per column, in the columns' order. */
  cells: Cell[];
}

export interface Matrix {
  kind: Kind;
  columns: MatrixColumn[];
  rows: MatrixRow[];
}

export interface AgentMatrixResult {
  agents: Matrix;
  skills: Matrix;
  /** Where a delete moves things to, with ~ (src/agentRemoval.ts); absent where nothing can be deleted. */
  archive?: string | null;
  /** Names from history the person hid (src/hiddenAgents.ts); added by the agents.matrix action, not by the scan. */
  hidden?: { agents: string[]; skills: string[] };
  scan: Pick<UsageScan, 'files' | 'filesRead' | 'bytesRead'> & { windowDays: number; ms: number };
}

type Origin = { type: 'built-in' | 'user' | 'review-role' } | { type: 'plugin'; plugin: string; info: PluginInfo } | { type: 'project'; repo: string };
/** Where a definition is available: in every column, only the orchestrator's, one repo's, or nowhere (a built-in skill turned off). */
type Available = 'all' | 'orchestrator' | 'none' | { repo: string };

interface Definition {
  kind: Kind;
  /** The key a transcript names it by (plugin agents and skills are "<plugin>:<name>"). */
  name: string;
  description: string;
  fullDescription: string;
  origin: Origin;
  /** The definition file, absolute; null for a built-in agent. */
  file: string | null;
  model: string | null;
  tools: string | null;
  available: Available;
  /** Where it comes from and whether it may be deleted, once placed (src/agentOrigin.ts). */
  placed?: Placed;
  /** A skill of the package that is turned off (src/builtinSkills.ts): `file` is the package's. */
  off?: boolean;
}

const originLabel = (origin: Origin): string => {
  switch (origin.type) {
    case 'built-in':
      return 'built in';
    case 'user':
      return 'user';
    case 'plugin':
      return `plugin ${origin.plugin}`;
    case 'project':
      return `project ${origin.repo}`;
    case 'review-role':
      return 'Bulbboard review role';
  }
};
/**
 * What a name used in a transcript is called when no definition of it is on this Mac. Not a guess at why:
 * it may be built into Claude Code (Claude Code's bundled skills cannot be listed), or removed since.
 */
export const NO_DEFINITION = 'no definition on disk';

/**
 * The subagents every Claude Code session has: the names of the installed Claude Code's built-in agents
 * (general-purpose, Explore, Plan, statusline-setup and claude) and of the agent list a session shows its
 * Agent tool (which adds claude-code-guide and web-fetch). The descriptions are our own short summaries,
 * not Claude Code's text. A newer Claude Code can add to the list, and an agent used but not listed shows
 * up as having no definition on disk.
 */
export const BUILT_IN_AGENTS: ReadonlyArray<{ name: string; description: string; model: string | null; tools: string | null }> = [
  { name: 'general-purpose', description: 'Open-ended work in several steps: looking things up in the code, answering a question, making a change.', model: null, tools: 'All tools' },
  { name: 'Explore', description: 'Looks through the code without changing it, for questions that span many files.', model: null, tools: 'All except Edit, Write, NotebookEdit' },
  { name: 'Plan', description: 'Works out how to build something before any code is written; makes no edits.', model: null, tools: 'All except Edit, Write, NotebookEdit' },
  { name: 'statusline-setup', description: 'Sets up the status line in your Claude Code settings.', model: 'sonnet', tools: 'Read, Edit' },
  { name: 'claude-code-guide', description: 'Explains how Claude Code, its Agent SDK and the Claude API work.', model: null, tools: 'Bash, Read, WebFetch, WebSearch' },
  { name: 'web-fetch', description: 'Reads a public web page and reports what the caller asked about it.', model: null, tools: 'WebFetch' },
  { name: 'claude', description: 'The default agent, for work no more specific agent covers.', model: null, tools: 'All tools' },
];

/** Text as plain, one line: no ANSI sequences, no control characters, whitespace collapsed. */
function plain(value: string, max = MAX_FIELD): string {
  const text = value
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The first sentence of a description, on one line and short. */
export function firstSentence(description: string): string {
  const text = plain(description, 2000);
  const end = /[.!?](?=\s|$)/.exec(text);
  const sentence = end ? text.slice(0, end.index + 1) : text;
  return sentence.length > MAX_DESCRIPTION ? `${sentence.slice(0, MAX_DESCRIPTION - 1).trimEnd()}…` : sentence;
}

export interface Header {
  name: string | null;
  description: string | null;
  model: string | null;
  tools: string | null;
}

/** A double-quoted YAML string's escapes, for the few that matter in a description. */
function unquote(value: string): string {
  const quoted = /^(["'])([\s\S]*)\1$/.exec(value);
  if (!quoted) return value;
  if (quoted[1] === "'") return quoted[2]!.replace(/''/g, "'");
  return quoted[2]!.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (_, esc: string) => {
    if (esc[0] === 'u' || esc[0] === 'x') return String.fromCharCode(Number.parseInt(esc.slice(1), 16));
    return esc === 'n' || esc === 't' || esc === 'r' ? ' ' : esc;
  });
}

/**
 * name, description, model and tools from a definition's frontmatter (the part between the first two
 * `---` lines); null when the text has none. Only the shapes definitions use are understood: plain and
 * quoted values, `|` and `>` blocks, continuation lines and `- item` lists. Nothing is evaluated.
 */
export function parseHeader(text: string): Header | null {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return null;
  const fields = new Map<string, string>();
  const lines = match[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const pair = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(lines[i]!);
    if (!pair) continue;
    const rest: string[] = [];
    while (i + 1 < lines.length && (/^[ \t]/.test(lines[i + 1]!) || (pair[2] === '' && /^-[ \t]/.test(lines[i + 1]!)))) rest.push(lines[++i]!);
    const items = rest.map((l) => l.trim()).filter(Boolean);
    const value = pair[2]!.trim();
    let result: string;
    if (/^[|>][+-]?$/.test(value)) result = items.join(' ');
    else if (value === '' && items.length > 0 && items.every((l) => l.startsWith('- '))) result = items.map((l) => unquote(l.slice(2).trim())).join(', ');
    else result = [unquote(value), ...items].filter(Boolean).join(' ');
    if (!fields.has(pair[1]!)) fields.set(pair[1]!, result);
  }
  const field = (...keys: string[]) => {
    for (const key of keys) {
      // A description is shown on the tiles and in agents.matrix: a secret in it goes first, as in findings.
      const value = key === 'description' ? plain(scrub(fields.get(key) ?? '').text, 2000) : plain(fields.get(key) ?? '', MAX_FIELD);
      if (value) return value;
    }
    return null;
  };
  return { name: field('name'), description: field('description'), model: field('model'), tools: field('tools', 'allowed-tools') };
}

/** The first bytes of a file as text; null when it cannot be read. Never the whole file. */
async function readStart(file: string): Promise<string | null> {
  let handle;
  try {
    handle = await open(file, 'r');
    const buffer = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** A name as short plain text without line breaks; null when it is not usable as a name. */
function usableName(value: string | null): string | null {
  if (!value || value.length > MAX_NAME || /[\s/\\]/.test(value)) return null;
  return value;
}

/** `dir/*.md`, as { fallback name, file }. */
async function markdownFiles(dir: string): Promise<Array<{ fallback: string; file: string }>> {
  try {
    const names = (await readdir(dir)).filter((n) => n.endsWith('.md') && !n.startsWith('.')).sort().slice(0, MAX_ENTRIES);
    return names.map((n) => ({ fallback: n.slice(0, -3), file: path.join(dir, n) }));
  } catch {
    return [];
  }
}

/**
 * The slash commands in `dir`: `*.md` there and in the folders below it (a few levels), named as a session
 * types them, `folder:name`. A folder that is a link is not entered (nothing outside is listed, so nothing
 * outside can be moved); a file that is a link is listed, and refused later by src/agentOrigin.ts.
 */
async function commandFiles(dir: string, prefix = '', depth = 0): Promise<Array<{ fallback: string; file: string }>> {
  let entries: Dirent[];
  try {
    entries = (await readdir(dir, { withFileTypes: true })).filter((e) => !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
  const found: Array<{ fallback: string; file: string }> = [];
  for (const e of entries) {
    if (found.length >= MAX_ENTRIES) break;
    if (e.name.endsWith('.md') && !e.isDirectory()) found.push({ fallback: `${prefix}${e.name.slice(0, -3)}`, file: path.join(dir, e.name) });
    else if (e.isDirectory() && depth < MAX_COMMAND_DEPTH) found.push(...(await commandFiles(path.join(dir, e.name), `${prefix}${e.name}:`, depth + 1)));
  }
  return found.slice(0, MAX_ENTRIES);
}

/** Each folder in `dir` that holds a SKILL.md, as { fallback name (the folder), file }. */
async function skillFiles(dir: string): Promise<Array<{ fallback: string; file: string }>> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => !n.startsWith('.')).sort().slice(0, MAX_ENTRIES);
  } catch {
    return [];
  }
  const found: Array<{ fallback: string; file: string }> = [];
  for (const name of names) {
    const file = path.join(dir, name, 'SKILL.md');
    try {
      if ((await stat(file)).isFile()) found.push({ fallback: name, file });
    } catch {
      // No SKILL.md in it.
    }
  }
  return found;
}

/** Definitions from a list of files; `prefix` is "<plugin>:" for a plugin's. */
async function definitions(kind: Kind, files: Array<{ fallback: string; file: string }>, origin: Origin, available: Available, prefix = ''): Promise<Definition[]> {
  const found: Definition[] = [];
  for (const { fallback, file } of files) {
    const text = await readStart(file);
    if (text === null) continue;
    const header = parseHeader(text);
    const name = usableName(header?.name ?? null) ?? usableName(plain(fallback, MAX_NAME));
    if (!name) continue;
    found.push({
      kind,
      name: `${prefix}${name}`,
      description: firstSentence(header?.description ?? ''),
      fullDescription: header?.description ?? '',
      origin,
      file,
      model: header?.model ?? null,
      tools: header?.tools ?? null,
      available,
    });
  }
  return found;
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

export interface RepoRef {
  path: string;
  name: string;
}

const under = (p: string, base: string) => p === base || p.startsWith(`${base}/`);

/**
 * Which column a working folder counts in: the orchestrator's folder, or the repo that holds it (a
 * worktree under .claude/worktrees is in its repo; the deepest repo wins). A folder under ~/Documents
 * that is no known repo is tried at the same place under ~/Developer, where repos moved from there.
 * The folders of reviews (Bulbboard's reviews folder and below) are their own column, "reviews".
 * null for any other folder.
 */
export function columnFor(cwd: string, where: { home: string; repos: RepoRef[]; orchestrator: string; reviews: string }): string | null {
  const clean = cwd.length > 1 ? cwd.replace(/\/+$/, '') : cwd;
  if (!clean.startsWith('/')) return null;
  const documents = `${where.home}/Documents`;
  const candidates = [clean];
  if (under(clean, documents)) candidates.push(`${where.home}/Developer${clean.slice(documents.length)}`);
  for (const candidate of candidates) {
    if (under(candidate, where.orchestrator)) return ORCHESTRATOR;
    if (under(candidate, where.reviews)) return REVIEWS;
    let best: RepoRef | null = null;
    for (const repo of where.repos) if (under(candidate, repo.path) && (!best || repo.path.length > best.path.length)) best = repo;
    if (best) return best.path;
  }
  return null;
}

export interface ReviewRoleRef {
  id: string;
  name: string;
  lane: string;
  defaultModel: string | null;
  /** The role's file. */
  file?: string;
}

interface Discovery {
  agents: Definition[];
  skills: Definition[];
}

/** Everything defined, by where it comes from: project, user, plugin, built in, review role (the order is the order of precedence). */
async function discover(home: string, repos: RepoRef[], reviewRoles: ReviewRoleRef[], projectRoot: string | null, turnedOff: readonly string[] = []): Promise<Discovery> {
  const agents: Definition[] = [];
  const skills: Definition[] = [];
  const claude = path.join(home, '.claude');

  for (const repo of repos) {
    const origin: Origin = { type: 'project', repo: repo.name };
    const available: Available = { repo: repo.path };
    agents.push(...(await definitions('agents', await markdownFiles(path.join(repo.path, '.claude', 'agents')), origin, available)));
    skills.push(...(await definitions('skills', await skillFiles(path.join(repo.path, '.claude', 'skills')), origin, available)));
    skills.push(...(await definitions('skills', await commandFiles(path.join(repo.path, '.claude', 'commands')), origin, available)));
  }

  const user: Origin = { type: 'user' };
  agents.push(...(await definitions('agents', await markdownFiles(path.join(claude, 'agents')), user, 'all')));
  skills.push(...(await definitions('skills', await skillFiles(path.join(claude, 'skills')), user, 'all')));
  skills.push(...(await definitions('skills', await commandFiles(path.join(claude, 'commands')), user, 'all')));

  // The package's skills that were turned off: not in ~/.claude/skills, so listed from the package, available nowhere.
  const builtinSkills = await packageSkillNames(projectRoot);
  for (const name of builtinSkills.filter((n) => turnedOff.includes(n))) {
    if (skills.some((d) => d.file?.startsWith(`${path.join(claude, 'skills', name)}${path.sep}`))) continue; // a copy is back: it is on
    const file = path.join(projectRoot!, 'skills', name, 'SKILL.md');
    for (const def of await definitions('skills', [{ fallback: name, file }], user, 'none')) skills.push({ ...def, off: true });
  }

  const installed = await readJson(path.join(claude, 'plugins', 'installed_plugins.json'));
  const settings = await readJson(path.join(claude, 'settings.json'));
  const markets = await readJson(path.join(claude, 'plugins', 'known_marketplaces.json'));
  const enabled = isRecord(settings) && isRecord(settings.enabledPlugins) ? settings.enabledPlugins : {};
  /** Every install, switched on or not: a link into a switched-off plugin's folder is still that plugin's. */
  const pluginInstalls: PluginInstall[] = [];
  if (isRecord(installed) && isRecord(installed.plugins)) {
    for (const [key, installs] of Object.entries(installed.plugins)) {
      if (!Array.isArray(installs)) continue;
      const plugin = plain(key.split('@')[0]!, MAX_NAME);
      const marketplace = key.includes('@') ? plain(key.slice(key.indexOf('@') + 1), MAX_NAME) : null;
      for (const install of installs) {
        if (!isRecord(install) || typeof install.installPath !== 'string' || !path.isAbsolute(install.installPath)) continue;
        const info: PluginInfo = { name: plugin, key: plain(key, MAX_FIELD), marketplace, source: marketSource(markets, marketplace, home), scope: typeof install.scope === 'string' ? plain(install.scope, 20) : null };
        pluginInstalls.push({ info, installPath: install.installPath });
        if (enabled[key] === false) continue;
        const origin: Origin = { type: 'plugin', plugin, info };
        let available: Available = 'all';
        if (install.scope !== 'user') {
          const repo = typeof install.projectPath === 'string' ? repos.find((r) => under(install.projectPath as string, r.path)) : undefined;
          if (!repo) continue; // Installed for a project Bulbboard does not know.
          available = { repo: repo.path };
        }
        const base = install.installPath;
        agents.push(...(await definitions('agents', await markdownFiles(path.join(base, 'agents')), origin, available, `${plugin}:`)));
        skills.push(...(await definitions('skills', await skillFiles(path.join(base, 'skills')), origin, available, `${plugin}:`)));
        skills.push(...(await definitions('skills', await commandFiles(path.join(base, 'commands')), origin, available, `${plugin}:`)));
      }
    }
  }

  for (const builtIn of BUILT_IN_AGENTS) {
    agents.push({ kind: 'agents', ...builtIn, fullDescription: builtIn.description, origin: { type: 'built-in' }, file: null, available: 'all' });
  }
  for (const role of reviewRoles) {
    agents.push({
      kind: 'agents',
      name: role.id,
      description: firstSentence(scrub(role.lane).text),
      fullDescription: plain(scrub(role.lane).text, 2000),
      origin: { type: 'review-role' },
      file: role.file ?? null,
      model: role.defaultModel,
      tools: null,
      available: 'orchestrator',
    });
  }

  const place: Place = { home, repos, projectRoot, plugins: pluginInstalls, builtinSkills };
  const reals = await realPlaces(place);
  for (const def of [...agents, ...skills]) {
    def.placed = await placeSource(
      {
        kind: def.kind,
        name: def.name,
        type: def.origin.type,
        repo: def.origin.type === 'project' ? def.origin.repo : undefined,
        plugin: def.origin.type === 'plugin' ? def.origin.info : undefined,
        file: def.file,
        off: def.off,
      },
      place,
      reals,
    );
  }
  return { agents, skills };
}

/**
 * Where a marketplace comes from, from ~/.claude/plugins/known_marketplaces.json: a GitHub repo's URL,
 * a git or plain URL, or a folder (with ~). Plain text only; null when not known.
 */
function marketSource(markets: unknown, marketplace: string | null, home: string): string | null {
  if (!marketplace || !isRecord(markets)) return null;
  const entry = markets[marketplace];
  const source = isRecord(entry) && isRecord(entry.source) ? entry.source : null;
  if (!source) return null;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? plain(v, MAX_FIELD) : null);
  const repo = text(source.repo);
  if (source.source === 'github' && repo && /^[\w.-]+\/[\w.-]+$/.test(repo)) return `https://github.com/${repo}`;
  const url = text(source.url);
  if ((source.source === 'git' || source.source === 'url') && url) return withoutSecrets(url);
  const folder = text(source.path);
  if ((source.source === 'directory' || source.source === 'file') && folder) return tilde(folder, home);
  const other = url ?? repo;
  return other ? withoutSecrets(other) : null;
}

/**
 * A URL without what may be a secret: the login (user:token@), the query and the fragment. A value that
 * is no URL with a host (such as host:path, which URL reads as a scheme, or one URL cannot read) loses
 * everything from ? or #, and everything up to an @ before its first / after the scheme.
 */
function withoutSecrets(url: string): string {
  const parsed = URL.parse(url);
  if (!parsed?.host) return url.replace(/[?#].*$/s, '').replace(/^([a-z][\w+.-]*:\/\/)?[^/]*@/i, '$1');
  if (!parsed.username && !parsed.password && !parsed.search && !parsed.hash) return url;
  parsed.username = '';
  parsed.password = '';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

/** A path with ~ for the home folder at its start. */
const tilde = (file: string, home: string) => (file.startsWith(`${home}/`) ? `~/${file.slice(home.length + 1)}` : file);

const kindOf = (origin: Origin): OriginKind => origin.type;

/** The matrix for one kind from its definitions and the uses: used rows first, then by name. */
function buildMatrix(kind: Kind, defs: Definition[], uses: UsageEntry[], columns: MatrixColumn[], columnOf: (cwd: string) => string | null, home: string): Matrix {
  interface Acc {
    name: string;
    defs: Definition[];
    cells: Cell[];
    elsewhere: number;
    total: number;
    last: number;
  }
  const rows = new Map<string, Acc>();
  const rowFor = (key: string, name: string): Acc => {
    let acc = rows.get(key);
    if (!acc) rows.set(key, (acc = { name, defs: [], cells: columns.map(() => ({ uses: 0, available: false })), elsewhere: 0, total: 0, last: 0 }));
    return acc;
  };
  const columnIndex = new Map(columns.map((c, i) => [c.id, i]));

  for (const def of defs) {
    // A review role is a row of its own even when an agent has the same name.
    const acc = rowFor(def.origin.type === 'review-role' ? `review:${def.name}` : def.name, def.name);
    acc.defs.push(def);
    columns.forEach((column, i) => {
      const where = def.available;
      if (where === 'all' || (where === 'orchestrator' && column.kind === 'orchestrator') || (typeof where === 'object' && where.repo === column.id)) acc.cells[i]!.available = true;
    });
  }

  const add = (entry: UsageEntry, acc: Acc) => {
    const column = columnOf(entry.cwd);
    const at = column === null ? undefined : columnIndex.get(column);
    if (at === undefined) acc.elsewhere += entry.count;
    else acc.cells[at]!.uses += entry.count;
    acc.total += entry.count;
    acc.last = Math.max(acc.last, entry.last);
  };
  const used = uses.filter((e) => e.kind === (kind === 'agents' ? 'agent' : 'skill'));
  for (const entry of used) add(entry, rowFor(entry.name, entry.name));
  // A slash command counts for the skill of that name, if there is one; /clear and the like are no skills.
  if (kind === 'skills') for (const entry of uses) if (entry.kind === 'command' && rows.has(entry.name)) add(entry, rows.get(entry.name)!);

  const result: MatrixRow[] = [...rows.values()].map((acc) => {
    const first = acc.defs[0];
    const origins = acc.defs.length ? [...new Set(acc.defs.map((d) => originLabel(d.origin)))] : [NO_DEFINITION];
    const files = [...new Set(acc.defs.flatMap((d) => (d.file ? [tilde(d.file, home)] : [])))];
    return {
      name: acc.name,
      description: acc.defs.find((d) => d.description)?.description ?? '',
      fullDescription: acc.defs.find((d) => d.fullDescription)?.fullDescription ?? '',
      origin: origins.join(', '),
      origins,
      originKind: first ? kindOf(first.origin) : 'none',
      group: first?.placed?.source.group ?? 'unknown',
      groupWhy: first ? (first.placed?.source.why ?? null) : NO_DEFINITION_WHY,
      sources: acc.defs.flatMap((d) => (d.placed ? [d.placed.source] : [])),
      files,
      model: acc.defs.find((d) => d.model)?.model ?? first?.model ?? null,
      tools: acc.defs.find((d) => d.tools)?.tools ?? first?.tools ?? null,
      total: acc.total,
      elsewhere: acc.elsewhere,
      lastUsed: acc.total > 0 ? acc.last : null,
      cells: acc.cells,
    };
  });
  result.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return { kind, columns, rows: result };
}

export interface AgentMatrixOptions {
  home: string;
  repos: RepoRef[];
  /** The orchestrator's folder. */
  orchestrator: string;
  /** The folder every review session runs in (and below): uses there count in the "reviews" column. */
  reviews: string;
  cacheFile: string;
  reviewRoles: ReviewRoleRef[];
  /** The Bulbboard clone: what lies in it is Bulbboard's (src/agentOrigin.ts). */
  projectRoot?: string | null;
  /** The names of the package's skills turned off (the setting turnedOffSkills): listed from the package, available nowhere. */
  turnedOff?: readonly string[];
  /** Where a delete moves things to (src/agentRemoval.ts), for the page to name. */
  archiveDir?: string | null;
  now: number;
  days?: number;
}

/** What src/agentRemoval.ts looks a delete up in: every definition, placed, read from the disk now. */
export interface ListedSource extends Placed {
  kind: Kind;
  name: string;
}

/** Every definition with where it comes from, without reading transcripts: for a delete to look its id up in. */
export async function listSources(options: Pick<AgentMatrixOptions, 'home' | 'repos' | 'reviewRoles' | 'projectRoot' | 'turnedOff'>): Promise<ListedSource[]> {
  const found = await discover(options.home, options.repos, options.reviewRoles, options.projectRoot ?? null, options.turnedOff);
  return [...found.agents, ...found.skills].flatMap((d) => (d.placed ? [{ ...d.placed, kind: d.kind, name: d.name }] : []));
}

/** Both matrices: what is defined (read from files) and what was used in the last `days` days (from the transcripts). */
export async function readAgentMatrix(options: AgentMatrixOptions): Promise<AgentMatrixResult> {
  const { home, repos, orchestrator, reviews, now, days = WINDOW_DAYS } = options;
  const started = performance.now();
  const [found, usage] = await Promise.all([
    discover(home, repos, options.reviewRoles, options.projectRoot ?? null, options.turnedOff),
    scanUsage({ projectsDir: path.join(home, '.claude', 'projects'), cacheFile: options.cacheFile, now, days }),
  ]);
  const columns: MatrixColumn[] = [
    { id: ORCHESTRATOR, label: 'Orchestrator', kind: 'orchestrator' },
    ...[...repos].sort((a, b) => a.name.localeCompare(b.name)).map((r) => ({ id: r.path, label: r.name, kind: 'repo' as const })),
    { id: REVIEWS, label: 'Reviews', kind: 'reviews' },
  ];
  const cache = new Map<string, string | null>();
  const columnOf = (cwd: string) => {
    if (!cache.has(cwd)) cache.set(cwd, columnFor(cwd, { home, repos, orchestrator, reviews }));
    return cache.get(cwd)!;
  };
  return {
    agents: buildMatrix('agents', found.agents, usage.entries, columns, columnOf, home),
    skills: buildMatrix('skills', found.skills, usage.entries, columns, columnOf, home),
    archive: options.archiveDir ? tilde(options.archiveDir, home) : null,
    scan: { files: usage.files, filesRead: usage.filesRead, bytesRead: usage.bytesRead, windowDays: days, ms: Math.round(performance.now() - started) },
  };
}

/**
 * A reader for the page and the CLI to call as often as they like: calls that arrive while a scan runs
 * share it, and its answer is kept for `keepMs` (until forget()). A failure is not kept.
 */
export function matrixReader(read: () => Promise<AgentMatrixResult>, now: () => number = Date.now, keepMs = 10_000): MatrixReader {
  let running: Promise<AgentMatrixResult> | null = null;
  let kept: { at: number; result: AgentMatrixResult } | null = null;
  const reader = () => {
    if (kept && now() - kept.at < keepMs) return Promise.resolve(kept.result);
    running ??= read()
      .then((result) => {
        kept = { at: now(), result };
        return result;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };
  // A delete or an Undo changed the disk: the next read reads it again (a scan running now may still be shared).
  return Object.assign(reader, { forget: () => void (kept = null) });
}

export type MatrixReader = (() => Promise<AgentMatrixResult>) & { forget(): void };
