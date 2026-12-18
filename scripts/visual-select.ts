// Which visual specs (test/visual/*.spec.ts) a change can reach, for CI's pull request gate. The gate runs them in
// Chromium; the full run after the merge runs every spec in Chromium and WebKit at every width and theme, so a missed
// mapping shows up there. A change checks the area it changed and no other.
//
//   node scripts/visual-select.ts --base <ref>              the choice; with GITHUB_OUTPUT set, writes mode= and specs=
//   node scripts/visual-select.ts --grep --mode <m> --specs "<files>"
//                                                           the --grep that runs it, as grep= (a run of Playwright is needed to list)
//
// mode is `none` (no page or visual file changed: no visual test runs), `some` (the specs named, every test of them) or
// `representative` (the specs named, every test of them, and of every other spec one test at the widest width in the
// dark theme: a change that touches every area, such as the palette, the page shell or the visual harness). A change is
// mapped in these ways, and a file nothing knows runs the representative set, never nothing:
//   - public/styles.css, by the section its changed lines are in ("/* ---------- toolbar: ... ---------- */"): the
//     specs of that section's area (CSS_AREAS); the rules before the first section are global;
//   - another page file (public/): the specs that list it in SPEC_FILES; the page shell, the palette, index.html, fonts
//     and the icon are global (GLOBAL); public/demo.js is the demo build only and draws nothing the specs show;
//   - a source file (src/): the specs whose files reach it by imports, through the visual tests' own files (fixtures,
//     harness, checks) but not through other source files, the way npm run test:diff reads imports; a source file no
//     visual file imports directly runs no visual spec, and the fixtures' own source files reach every spec (global);
//   - a spec or a helper of the visual tests: the specs that reach it; one that every spec reaches is global;
//   - anything else (docs, the unit tests, scripts, the Mac app): no visual spec.
// test/visual-config.test.ts holds the tables to their rules: every spec, every page file and every CSS section has a place.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { changedFiles, importsOf, isPageFile, resolveBase } from './test-diff.ts';

const ROOT = path.join(import.meta.dirname, '..');
const VISUAL = 'test/visual';
/** The CPU budget runs in the full run alone: it measures the page with nothing else running (playwright.config.ts). */
export const FULL_RUN_ONLY = 'performance.spec.ts';
export const STYLES = 'public/styles.css';

/**
 * Each visual spec and the page files (public/) whose change runs it. `[]`: a spec that only a CSS section, its own
 * change or a helper it imports runs. A new spec is added here (the test fails until it is).
 */
export const SPEC_FILES: Record<string, string[]> = {
  'activity-fit.spec.ts': [],
  'agents.spec.ts': ['public/agents.js'],
  'behaviour.spec.ts': ['public/calm.js', 'public/capitals.js', 'public/exchange.js', 'public/map.js', 'public/status.js', 'public/toast.js', 'public/world.js'],
  'decisions.spec.ts': ['public/decision-order.js'],
  'dialogs.spec.ts': ['public/awake.js', 'public/board.js', 'public/disclosure.js', 'public/macapp.js', 'public/review-cost.js', 'public/rotate.js', 'public/settings.js'],
  'dock.spec.ts': [],
  'error-state.spec.ts': ['public/claude-start.js'],
  'exchange-lamp.spec.ts': ['public/build-order.js', 'public/exchange-lamp.js', 'public/updates.js', 'public/version.js'],
  'failures.spec.ts': ['public/handshake.js', 'public/toast.js'],
  'guardrail-form.spec.ts': ['public/notes.js'],
  'guide.spec.ts': [],
  'inbox-needs.spec.ts': ['public/needs.js'],
  'lamp-clip.spec.ts': [],
  'lamp-size.spec.ts': [],
  'mark-contrast.spec.ts': [],
  'modules.spec.ts': ['public/modules.js'],
  'notes.spec.ts': ['public/notes.js', 'public/review-cost.js'],
  'orch-board.spec.ts': ['public/board.js', 'public/toast.js'],
  'palette.spec.ts': ['public/palette.js'],
  [FULL_RUN_ONLY]: ['public/calm.js', 'public/exchange.js', 'public/status.js'],
  'queue-edit.spec.ts': ['public/health.js', 'public/work.js'],
  'repo-detail.spec.ts': ['public/work.js'],
  'repos-columns.spec.ts': [],
  'roadmap.spec.ts': ['public/board.js', 'public/idea-moves.js', 'public/task-moves.js'],
  'rules.spec.ts': [],
  'states.spec.ts': ['public/empty.js'],
  'status.spec.ts': ['public/capitals.js', 'public/exchange.js', 'public/loading.html', 'public/loading.js', 'public/map.js', 'public/status.js', 'public/world.js'],
  'task-edit.spec.ts': ['public/board.js', 'public/idea-moves.js', 'public/task-moves.js'],
  'task-proposals.spec.ts': ['public/needs.js'],
  'team.spec.ts': ['public/empty.js', 'public/team.js'],
  'tour.spec.ts': ['public/tour.js'],
  'trust.spec.ts': ['public/health.js'],
  'update-dialog.spec.ts': ['public/build-order.js', 'public/settings.js', 'public/updates.js', 'public/version.js'],
  'work-pace.spec.ts': ['public/disclosure.js', 'public/settings.js'],
};

/** Page files nothing in the specs shows: the demo build's own file. */
export const NO_VISUAL = ['public/demo.js'];

/** Changes that touch every area: the representative set. */
export const GLOBAL: RegExp[] = [
  // The shell and what every view is made of: the page's script, its helpers, the registry of sections, the palette, the markup, fonts, icon.
  /^public\/(?:index\.html|app\.js|dom\.js|brand\.js|sections\.js|palette\.css|favicon\.svg|[^/]+\.woff2)$/,
  // The screenshots themselves and the CSS laid over them.
  /^test\/visual\/(?:screenshot\.css|__screenshots__\/.*)$/,
  /^playwright\.config\.ts$/,
  // The Playwright version, and with it how a page is drawn.
  /^package-lock\.json$/,
];

type Area = string[] | 'global' | 'none';
const GLOBAL_AREA = 'global';

/**
 * The areas of public/styles.css, by the title of the section ("/* ---------- <title> ---------- *\/"): the first rule
 * whose pattern matches the title. A section no rule matches is global, and the test fails until it has a rule.
 */
export const CSS_AREAS: Array<[title: RegExp, area: Area]> = [
  [/^toolbar:/, ['states.spec.ts']],
  [/^plan usage meters/, ['activity-fit.spec.ts', 'dialogs.spec.ts', 'states.spec.ts', 'work-pace.spec.ts']],
  [/^what blocks work/, ['inbox-needs.spec.ts', 'states.spec.ts']],
  [/^the board: one jack/, ['repos-columns.spec.ts', 'states.spec.ts']],
  [/^lamps$/, ['exchange-lamp.spec.ts', 'lamp-clip.spec.ts', 'lamp-size.spec.ts', 'mark-contrast.spec.ts']],
  [/^repo list/, ['repo-detail.spec.ts', 'repos-columns.spec.ts', 'states.spec.ts']],
  [/^side panels/, ['dock.spec.ts', 'states.spec.ts']],
  [/^console: terminals/, ['behaviour.spec.ts', 'dock.spec.ts']],
  [/^controls$/, GLOBAL_AREA],
  [/^findings$/, ['notes.spec.ts']],
  [/^narrow screens/, GLOBAL_AREA],
  [/^context per session/, ['repo-detail.spec.ts']],
  [/^the sessions of a repo/, ['queue-edit.spec.ts', 'repo-detail.spec.ts']],
  [/^setup$/, ['guide.spec.ts']],
  [/^settings dialog/, ['dialogs.spec.ts', 'work-pace.spec.ts']],
  [/^version and updates/, ['exchange-lamp.spec.ts', 'update-dialog.spec.ts']],
  [/^the orchestrator's board/, ['dialogs.spec.ts', 'orch-board.spec.ts']],
  [/^waiting on others/, ['states.spec.ts']],
  [/^tokens per day/, ['activity-fit.spec.ts', 'states.spec.ts']],
  [/^guardrails$/, ['guardrail-form.spec.ts', 'notes.spec.ts']],
  [/^Agent notes:/, ['guardrail-form.spec.ts', 'notes.spec.ts', 'rules.spec.ts']],
  [/^checkup$/, ['states.spec.ts']],
  [/^theme button/, GLOBAL_AREA],
  [/^the shell:/, ['dock.spec.ts', 'states.spec.ts']],
  [/^the Now strip/, ['error-state.spec.ts', 'states.spec.ts']],
  [/^the call:/, ['error-state.spec.ts', 'inbox-needs.spec.ts', 'task-proposals.spec.ts', 'trust.spec.ts']],
  [/^the orchestrator and the lamps/, ['exchange-lamp.spec.ts', 'lamp-size.spec.ts', 'orch-board.spec.ts']],
  [/^A board's tiles/, ['roadmap.spec.ts', 'task-edit.spec.ts']],
  [/^Tasks:/, ['roadmap.spec.ts', 'task-edit.spec.ts', 'task-proposals.spec.ts']],
  [/^Roadmap:/, ['roadmap.spec.ts']],
  [/^a narrow desktop/, ['states.spec.ts']],
  [/^the rail:/, ['dock.spec.ts', 'states.spec.ts']],
  [/^the phone's bar/, ['states.spec.ts']],
  [/^phone: views/, ['dock.spec.ts', 'states.spec.ts']],
  [/^demo build only/, 'none'],
  [/^Inbox:/, ['inbox-needs.spec.ts', 'notes.spec.ts', 'states.spec.ts']],
  [/^Activity: one column/, ['activity-fit.spec.ts']],
  [/^Activity$/, ['activity-fit.spec.ts', 'states.spec.ts']],
  [/^Health$/, ['queue-edit.spec.ts', 'states.spec.ts', 'trust.spec.ts']],
  [/^the setup guide/, ['guide.spec.ts']],
  [/^keep awake/, ['dialogs.spec.ts']],
  [/^status screen/, ['behaviour.spec.ts', 'status.spec.ts']],
  [/^the exchange/, ['behaviour.spec.ts', 'exchange-lamp.spec.ts', 'status.spec.ts']],
  [/^Agents section/, ['agents.spec.ts']],
  [/^the ⌘K palette/, ['palette.spec.ts']],
  [/^Modules/, ['modules.spec.ts']],
  [/^Decisions:/, ['decisions.spec.ts']],
  [/^Empty view/, ['states.spec.ts', 'team.spec.ts']],
];

/** The sections of a stylesheet: the line (1-based) of each "/* ---- title ---- *\/" header, and its title. */
export function sectionsOf(css: string): Array<{ line: number; title: string }> {
  const found: Array<{ line: number; title: string }> = [];
  css.split('\n').forEach((text, i) => {
    const m = /^\/\* -{3,} (.+?)(?: -{3,})?(?: \*\/)?\s*$/.exec(text);
    if (m) found.push({ line: i + 1, title: m[1]!.replace(/\s*-+$/, '') });
  });
  return found;
}

/** The area of the section titled `title`: the first rule that matches, else global. */
export const areaOfSection = (title: string): Area => CSS_AREAS.find(([re]) => re.test(title))?.[1] ?? GLOBAL_AREA;

/** The areas of the lines `ranges` (1-based, inclusive) of a stylesheet `css`: before its first section is global. */
export function areasOfLines(css: string, ranges: Array<[number, number]>): Area[] {
  const sections = sectionsOf(css);
  const areas: Area[] = [];
  for (const [from, to] of ranges) {
    // The section of every line of the range: the last header at or above it.
    const starts = new Set<number>([from, ...sections.map((s) => s.line).filter((l) => l > from && l <= to)]);
    for (const line of starts) {
      const section = [...sections].reverse().find((s) => s.line <= line);
      areas.push(section ? areaOfSection(section.title) : GLOBAL_AREA);
    }
  }
  return areas;
}

export interface Selection {
  mode: 'none' | 'some' | 'representative';
  /** The specs whose every test runs (the CPU budget is the full run's alone). */
  specs: string[];
  /** Why, one line each, in the order the changed files were read. */
  why: string[];
}

/** The visual specs of `root`, by name. */
export const specsIn = (root: string): string[] => readdirSync(path.join(root, VISUAL)).filter((n) => n.endsWith('.spec.ts')).sort();

/** The source files (src/) each visual spec reaches, through the visual tests' own files and not through source files. */
export function sourceReach(root: string, spec: string, cache = new Map<string, string[]>()): Set<string> {
  const imports = (f: string): string[] => cache.get(f) ?? (cache.set(f, /\.(ts|mjs|js)$/.test(f) ? importsOf(f) : []), cache.get(f)!);
  const seen = new Set<string>();
  const todo = [path.join(root, VISUAL, spec)];
  while (todo.length) {
    for (const dep of imports(todo.pop()!)) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      const rel = path.relative(root, dep);
      // A source file or a page file ends the walk: what it imports is for the unit tests and the full run.
      if (!rel.startsWith(`src${path.sep}`) && !rel.startsWith(`public${path.sep}`)) todo.push(dep);
    }
  }
  return seen;
}

/**
 * What the changed files (`changed`, paths relative to `root`) run of the visual specs; see the top of this file.
 * `lines(file)` gives the changed line ranges of public/styles.css (1-based, inclusive), or null when they are not known.
 */
export function selectVisual(root: string, changed: string[], lines: (file: string) => Array<[number, number]> | null = () => null): Selection {
  const all = specsIn(root);
  const gateSpecs = all.filter((s) => s !== FULL_RUN_ONLY);
  const picked = new Map<string, string>();
  const why: string[] = [];
  let global = false;
  const pick = (spec: string, because: string) => {
    if (spec !== FULL_RUN_ONLY && !picked.has(spec)) picked.set(spec, because);
  };
  const makeGlobal = (because: string) => {
    global = true;
    why.push(`${because}: every area`);
  };
  for (const file of changed) {
    if (GLOBAL.some((re) => re.test(file))) makeGlobal(file);
    else if (file === STYLES) {
      const ranges = lines(file);
      if (!ranges || !ranges.length) makeGlobal(`${file}: lines unknown`);
      else
        for (const area of areasOfLines(readFileSync(path.join(root, file), 'utf8'), ranges)) {
          if (area === 'global') makeGlobal(`${file}: outside the sections, or a section no rule knows`);
          else if (area !== 'none') for (const spec of area) pick(spec, `${file} section`);
        }
    } else if (isPageFile(file) && !NO_VISUAL.includes(file)) {
      const named = all.filter((s) => SPEC_FILES[s]?.includes(file));
      // A page file no spec lists is a new one: every area looks at it, until the table says which specs do.
      if (!named.length) makeGlobal(`${file} (no spec lists it)`);
      for (const spec of named) pick(spec, file);
    }
  }
  const hit = new Set(changed.filter((c) => !c.startsWith('public/')).map((c) => path.resolve(root, c)));
  const cache = new Map<string, string[]>();
  const reached = new Map<string, string>();
  for (const spec of all) {
    const file = path.join(root, VISUAL, spec);
    const via = hit.has(file) ? file : [...sourceReach(root, spec, cache)].find((dep) => hit.has(dep));
    if (via) reached.set(spec, path.relative(root, via));
  }
  // A file that every spec reaches (the fixtures' source files, the harness) touches every area.
  if (reached.size >= all.length) makeGlobal([...reached.values()][0]!);
  else for (const [spec, via] of reached) pick(spec, via);
  const specs = [...picked.keys()].sort();
  if (global) return { mode: 'representative', specs, why };
  if (!specs.length) return { mode: 'none', specs: [], why: ['no page or visual file changed'] };
  return { mode: 'some', specs, why: specs.map((s) => `${s}: ${picked.get(s)}`) };
}

/** The changed line ranges of `file` on this branch since `base` (new numbering, inclusive); a deletion counts the line it sat at. */
export function changedRanges(root: string, base: string, file: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const range of [`${base}...HEAD`, 'HEAD']) {
    const diff = execFileSync('git', ['-C', root, 'diff', '-U0', range, '--', file], { encoding: 'utf8' });
    for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      out.push(count === 0 ? [start, start + 1] : [start, start + count - 1]);
    }
  }
  return out;
}

/** What a regular expression needs to match `text` as it is. */
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * One test of each spec, from the listing of Chromium's tests (`[chromium] › file:line:col › titles`): the widest width
 * in the dark theme where the spec has one, else the dark one, else the wide one, else its first. The CPU budget is not here.
 */
export function representatives(listing: string[]): Array<{ file: string; titles: string[] }> {
  const best = new Map<string, { file: string; titles: string[]; score: number }>();
  for (const line of listing) {
    const parts = line.replace(/^\s*\[[^\]]+\] › /, '').split(' › ');
    const file = parts[0]!.replace(/:\d+:\d+$/, '');
    const titles = parts.slice(1);
    if (file === FULL_RUN_ONLY || !titles.length) continue;
    const text = titles.join(' ');
    const score = (/1440|desktop|wide/i.test(text) ? 2 : 0) + (/dark/i.test(text) ? 1 : 0);
    const now = best.get(file);
    if (!now || score > now.score) best.set(file, { file, titles, score });
  }
  return [...best.values()].sort((a, b) => a.file.localeCompare(b.file)).map(({ file, titles }) => ({ file, titles }));
}

/**
 * The --grep that runs the representative set and every test of the `whole` specs. Playwright matches it against the
 * test's file and titles, so a test is "file, then its titles in order, to the end".
 */
export function representativeGrep(listing: string[], whole: string[]): string {
  const start = '(?:^| )';
  const parts = representatives(listing).map(({ file, titles }) => (whole.includes(file) ? `${start}${escapeRe(file)}` : `${start}${escapeRe(file)}.*${titles.map(escapeRe).join('.*')}$`));
  return parts.join('|');
}

/** The listing of Chromium's visual tests, one line each, from Playwright (needs the dependencies, not the browsers). */
export function listChromium(root = ROOT): string[] {
  const cli = createRequire(path.join(root, 'package.json')).resolve('@playwright/test/cli');
  const out = execFileSync(process.execPath, [cli, 'test', '--config', 'playwright.config.ts', '--list', '--reporter=list', '--project', 'chromium'], { cwd: root, env: { ...process.env, CI: '1' }, encoding: 'utf8', timeout: 120_000 });
  return out.split('\n').filter((line) => line.startsWith('  ['));
}

const flag = (argv: string[], name: string): string | undefined => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
};

/** The command's run: prints the choice, and writes it for the next step of a GitHub job when GITHUB_OUTPUT is set. */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env, root = ROOT, write: (text: string) => void = (t) => void process.stdout.write(t), changed?: string[], ranges?: (file: string) => Array<[number, number]> | null, listing?: () => string[]): number {
  const out = (text: string) => (env.GITHUB_OUTPUT ? appendFileSync(env.GITHUB_OUTPUT, text) : undefined);
  if (argv.includes('--grep')) {
    const mode = flag(argv, '--mode');
    if (mode !== 'some' && mode !== 'representative') {
      write('usage: node scripts/visual-select.ts --grep --mode some|representative --specs "<spec files>"\n');
      return 1;
    }
    const whole = (flag(argv, '--specs') ?? '').split(/\s+/).filter(Boolean).map((s) => path.basename(s));
    // `some` is run by file name; only the representative set needs a pattern.
    const grep = mode === 'representative' ? representativeGrep((listing ?? (() => listChromium(root)))(), whole) : '';
    write(`${grep}\n`);
    out(`grep=${grep}\n`);
    return 0;
  }
  const base = flag(argv, '--base');
  if (!base) {
    write('usage: node scripts/visual-select.ts --base <ref>\n');
    return 1;
  }
  const from = changed ? null : resolveBase(root, base);
  const sel = selectVisual(root, changed ?? changedFiles(root, from!), ranges ?? ((file) => (from ? changedRanges(root, from, file) : null)));
  write(`# Visual specs for the gate: ${sel.mode}${sel.specs.length ? ` (${sel.specs.length} specs in full)` : ''}\n`);
  for (const line of sel.why) write(`#   ${line}\n`);
  out(`mode=${sel.mode}\nspecs=${sel.specs.map((s) => `${VISUAL}/${s}`).join(' ')}\n`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
