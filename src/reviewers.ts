import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { CLI } from './brand.ts';

/**
 * The reviewer catalog: roles (one seat's instructions each) and presets (ordered lists of roles).
 * Built-in ones ship in the repo under reviewers/; yours live in <bulbboard home>/reviewers/ in
 * the same format, and one with a built-in's id replaces it. Nothing is ever read from a repo under
 * review: its own agent or reviewer files would make the reviewer part of the thing it judges.
 */

export const REVIEW_MODELS = ['haiku', 'sonnet', 'opus', 'fable'] as const;
export type ReviewModel = (typeof REVIEW_MODELS)[number];
/** Groups in the order the page lists them; a role of yours may name another, listed after these. */
export const ROLE_GROUPS = ['engineering', 'product', 'content', 'audience', 'games', 'business', 'ai'] as const;
export const CATALOG_ID = /^[a-z][a-z0-9-]{1,39}$/;
const MAX_FILE = 20_000;

export type Source = 'built-in' | 'yours';

export interface Role {
  id: string;
  name: string;
  group: string;
  /** One sentence: what this seat owns. */
  lane: string;
  goodFor: string[];
  /** Used when the review's model is "role". */
  defaultModel: ReviewModel | null;
  /** The seat's instructions, the file without its frontmatter. */
  body: string;
  source: Source;
  file: string;
}

export interface Preset {
  id: string;
  name: string;
  /** In priority order: with N seats a preset gives its first N roles. */
  roles: string[];
  description: string;
  source: Source;
  file: string;
}

export interface Catalog {
  roles: Role[];
  presets: Preset[];
  /** Files that were skipped, with the reason. */
  problems: Array<{ file: string; reason: string }>;
}

/** What the page and the CLI are told about the catalog: no file bodies. */
export interface CatalogView {
  roles: Array<Omit<Role, 'body'>>;
  presets: Preset[];
  problems: Catalog['problems'];
  userDir: string;
}

export function catalogView(catalog: Catalog, userDir: string): CatalogView {
  return {
    roles: catalog.roles.map(({ body: _body, ...role }) => role),
    presets: catalog.presets,
    problems: catalog.problems,
    userDir,
  };
}

/** `---` key: value lines `---`, then the body. Null when the file has no frontmatter. */
export function parseFrontmatter(text: string): { fields: Record<string, string>; body: string } | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) return null;
  const fields: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const pair = /^([a-z][a-z-]*):\s*(.*)$/.exec(line);
    if (pair) fields[pair[1]!] = pair[2]!.trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return { fields, body: match[2]!.trim() };
}

const list = (value: string | undefined) => (value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const plain = (value: string | undefined, max: number) => (value ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);

/** A role file, or the reason it is not one. */
export function parseRole(file: string, text: string, source: Source): Role | string {
  if (text.length > MAX_FILE) return `longer than ${MAX_FILE} characters`;
  const parsed = parseFrontmatter(text);
  if (!parsed) return 'no frontmatter (--- id, name, lane ... ---)';
  const { fields, body } = parsed;
  const id = fields.id ?? '';
  if (!CATALOG_ID.test(id)) return '"id" must be 2 to 40 lower-case letters, digits or dashes';
  if (path.basename(file, '.md') !== id) return `the file must be called ${id}.md`;
  const name = plain(fields.name, 60);
  if (!name) return '"name" is missing';
  const lane = plain(fields.lane, 300);
  if (!lane) return '"lane" is missing';
  const model = fields['default-model'];
  if (model && !(REVIEW_MODELS as readonly string[]).includes(model)) return `"default-model" must be one of ${REVIEW_MODELS.join(', ')}`;
  if (body.length < 40) return 'the instructions under the frontmatter are missing or too short';
  return {
    id,
    name,
    group: CATALOG_ID.test(fields.group ?? '') ? fields.group! : 'other',
    lane,
    goodFor: list(fields['good-for']).slice(0, 12),
    defaultModel: (model as ReviewModel | undefined) ?? null,
    body,
    source,
    file,
  };
}

/** A preset file, or the reason it is not one. Its roles are checked against the catalog later. */
export function parsePreset(file: string, text: string, source: Source): Preset | string {
  if (text.length > MAX_FILE) return `longer than ${MAX_FILE} characters`;
  const parsed = parseFrontmatter(text);
  if (!parsed) return 'no frontmatter (--- id, name, roles ---)';
  const { fields, body } = parsed;
  const id = fields.id ?? '';
  if (!CATALOG_ID.test(id) || id === 'auto') return '"id" must be 2 to 40 lower-case letters, digits or dashes, and not "auto"';
  if (path.basename(file, '.md') !== id) return `the file must be called ${id}.md`;
  const name = plain(fields.name, 60);
  if (!name) return '"name" is missing';
  const roles = list(fields.roles);
  if (roles.length === 0) return '"roles" is missing: a comma-separated list of role ids';
  if (new Set(roles).size !== roles.length) return '"roles" names a role twice';
  return { id, name, roles, description: plain(body, 400), source, file };
}

async function readFolder(dir: string): Promise<Array<{ file: string; text: string }>> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.md') && !n.startsWith('.')).sort();
  } catch {
    return [];
  }
  const files = [];
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      files.push({ file, text: await readFile(file, 'utf8') });
    } catch {
      // Gone between readdir and read, or not a file.
    }
  }
  return files;
}

/** Built-in roles and presets from `builtInDir`, then yours from `userDir`, yours winning on the same id. */
export async function loadCatalog(builtInDir: string, userDir: string): Promise<Catalog> {
  const problems: Catalog['problems'] = [];
  const roles = new Map<string, Role>();
  const presets = new Map<string, Preset>();
  for (const [dir, source] of [
    [builtInDir, 'built-in'],
    [userDir, 'yours'],
  ] as const) {
    for (const { file, text } of await readFolder(path.join(dir, 'roles'))) {
      const role = parseRole(file, text, source);
      if (typeof role === 'string') problems.push({ file, reason: role });
      else roles.set(role.id, role);
    }
    for (const { file, text } of await readFolder(path.join(dir, 'presets'))) {
      const preset = parsePreset(file, text, source);
      if (typeof preset === 'string') problems.push({ file, reason: preset });
      else presets.set(preset.id, preset);
    }
  }
  for (const [id, preset] of presets) {
    const unknown = preset.roles.filter((r) => !roles.has(r));
    if (unknown.length === 0) continue;
    problems.push({ file: preset.file, reason: `no role called ${unknown.join(', ')}` });
    presets.delete(id);
  }
  const groupOrder = (g: string) => {
    const at = (ROLE_GROUPS as readonly string[]).indexOf(g);
    return at === -1 ? ROLE_GROUPS.length : at;
  };
  const builtInOrder = [...roles.values()].filter((r) => r.source === 'built-in').map((r) => r.id);
  return {
    roles: [...roles.values()].sort(
      (a, b) =>
        groupOrder(a.group) - groupOrder(b.group) ||
        a.group.localeCompare(b.group) ||
        a.name.localeCompare(b.name) ||
        builtInOrder.indexOf(a.id) - builtInOrder.indexOf(b.id),
    ),
    presets: [...presets.values()],
    problems,
  };
}

export type Selection = { roles: Role[]; preset: Preset | null } | { error: string };

/**
 * The seats for a review: exactly `roles` when given; otherwise the preset's roles, cut to `seats`.
 * A preset named without seats gives the whole preset; the default preset gives `defaultSeats`.
 */
export function selectRoles(
  catalog: Catalog,
  choice: { roles: string[] | null; preset: string | null; seats: number | null; defaultPreset: string; defaultSeats: number },
): Selection {
  const byId = new Map(catalog.roles.map((r) => [r.id, r]));
  if (choice.roles) {
    const unknown = choice.roles.filter((id) => !byId.has(id));
    if (unknown.length) return { error: `No role called ${unknown.join(', ')}. ${CLI} reviewers lists them.` };
    return { roles: choice.roles.map((id) => byId.get(id)!), preset: null };
  }
  const presetId = choice.preset ?? choice.defaultPreset;
  const preset = catalog.presets.find((p) => p.id === presetId);
  if (!preset) return { error: `No preset called ${presetId}. ${CLI} reviewers lists them.` };
  const seats = choice.seats ?? (choice.preset ? preset.roles.length : choice.defaultSeats);
  return { roles: preset.roles.slice(0, seats).map((id) => byId.get(id)!), preset };
}
