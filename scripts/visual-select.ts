// Which visual specs (test/visual/*.spec.ts) a change can reach, for CI's pull request gate: the gate runs those in
// Chromium; the full run after the merge runs every spec in Chromium and WebKit, so a missed mapping shows up there.
//
//   node scripts/visual-select.ts --base <ref>     prints the choice; with GITHUB_OUTPUT set, writes mode= and specs=
//
// mode is `none` (no page or visual file changed: no visual test runs), `some` (the specs named) or `full` (every
// spec). A change is mapped in three ways, and a file nothing knows is `full`, never `none`:
//   - a page file (public/): the specs that list it in SPEC_FILES below, plus states.spec.ts (every state at every
//     width) as a net under any of them; shared look (SHARED_LOOK: the page shell, CSS, fonts, config, the lock file,
//     the screenshots) is `full`; public/demo.js is the demo build only and draws nothing the specs show;
//   - a spec or a helper of the visual tests, or a source file they import: the specs that reach it through their
//     imports, two steps deep (spec, then the helper or source file it imports, then what that one imports: the
//     fixtures' source files reach every spec, a source file only one spec imports reaches that spec); deeper source
//     code is for the unit tests and the full run. public/ is left out of this one, the table above is its map;
//   - anything else (docs, the unit tests, scripts, the Mac app): no visual spec.
// test/visual-config.test.ts holds the table to its rules: every spec is in it, every page file is somewhere in it.
import { appendFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { changedFiles, importsOf, isPageFile, resolveBase } from './test-diff.ts';

const ROOT = path.join(import.meta.dirname, '..');
const VISUAL = 'test/visual';
/** The CPU budget runs in the full run alone: it measures the page with nothing else running (playwright.config.ts). */
export const FULL_RUN_ONLY = 'performance.spec.ts';
/** The spec that shows every state at every width, run under any page file that has a spec of its own. */
export const NET = 'states.spec.ts';

/**
 * Each visual spec and the page files (public/) whose change runs it. `[]`: a spec that only the shared look, its own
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
  [NET]: [],
  'status.spec.ts': ['public/capitals.js', 'public/exchange.js', 'public/map.js', 'public/status.js', 'public/world.js'],
  'task-edit.spec.ts': ['public/board.js', 'public/idea-moves.js', 'public/task-moves.js'],
  'task-proposals.spec.ts': ['public/needs.js'],
  'team.spec.ts': ['public/team.js'],
  'tour.spec.ts': ['public/tour.js'],
  'trust.spec.ts': ['public/health.js'],
  'update-dialog.spec.ts': ['public/build-order.js', 'public/settings.js', 'public/updates.js', 'public/version.js'],
  'work-pace.spec.ts': ['public/disclosure.js', 'public/settings.js'],
};

/** Page files nothing in the specs shows: the demo build's own file. */
export const NO_VISUAL = ['public/demo.js'];

/** Changes that touch how every screen looks or how every spec runs: the whole suite. */
export const SHARED_LOOK: RegExp[] = [
  // The shell and what every view is made of: the page's script, its helpers, CSS, fonts, icon, the registry of sections.
  /^public\/(?:index\.html|app\.js|dom\.js|brand\.js|sections\.js|favicon\.svg|[^/]+\.css|[^/]+\.woff2)$/,
  // The screenshots themselves and the CSS laid over them.
  /^test\/visual\/(?:screenshot\.css|__screenshots__\/.*)$/,
  /^playwright\.config\.ts$/,
  // The Playwright version, and with it how a page is drawn.
  /^package-lock\.json$/,
];

export interface Selection {
  mode: 'none' | 'some' | 'full';
  /** The spec file names for `some`; every spec the gate runs for `full` (the CPU budget is the full run's alone). */
  specs: string[];
  /** Why, one line each, in the order the changed files were read. */
  why: string[];
}

/** The visual specs of `root`, by name. */
export const specsIn = (root: string): string[] => readdirSync(path.join(root, VISUAL)).filter((n) => n.endsWith('.spec.ts')).sort();

/** The files `file` imports directly, and what those import: the reach of a spec that selects it. */
function reach(file: string, cache: Map<string, string[]>): Set<string> {
  const imports = (f: string): string[] => cache.get(f) ?? (cache.set(f, /\.(ts|mjs|js)$/.test(f) ? importsOf(f) : []), cache.get(f)!);
  const seen = new Set<string>();
  for (const first of imports(file)) {
    seen.add(first);
    for (const second of imports(first)) seen.add(second);
  }
  return seen;
}

/** What the changed files (`changed`, paths relative to `root`) run of the visual specs; see the top of this file. */
export function selectVisual(root: string, changed: string[]): Selection {
  const all = specsIn(root);
  const gateSpecs = all.filter((s) => s !== FULL_RUN_ONLY);
  const full = (why: string): Selection => ({ mode: 'full', specs: gateSpecs, why: [why] });
  const picked = new Map<string, string>();
  const pick = (spec: string, why: string) => {
    if (spec !== FULL_RUN_ONLY && !picked.has(spec)) picked.set(spec, why);
  };
  for (const file of changed) {
    if (SHARED_LOOK.some((re) => re.test(file))) return full(`${file}: shared look`);
    if (isPageFile(file) && !NO_VISUAL.includes(file)) {
      const named = all.filter((s) => SPEC_FILES[s]?.includes(file));
      // A page file no spec lists is a new one: the whole suite looks at it, until the table says which specs do.
      if (!named.length) return full(`${file}: a page file no spec lists`);
      for (const spec of named) pick(spec, file);
      pick(NET, file);
    }
  }
  const hit = new Set(changed.filter((c) => !c.startsWith('public/')).map((c) => path.resolve(root, c)));
  const cache = new Map<string, string[]>();
  for (const spec of all) {
    const file = path.join(root, VISUAL, spec);
    const via = hit.has(file) ? file : [...reach(file, cache)].find((dep) => hit.has(dep));
    if (via) pick(spec, path.relative(root, via));
  }
  const specs = [...picked.keys()].sort();
  if (specs.length === 0) return { mode: 'none', specs: [], why: ['no page or visual file changed'] };
  if (specs.length >= gateSpecs.length) return full('every spec is reached');
  return { mode: 'some', specs, why: specs.map((s) => `${s}: ${picked.get(s)}`) };
}

/** The command's run: prints the choice, and writes it for the next step of a GitHub job when GITHUB_OUTPUT is set. */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env, root = ROOT, write: (text: string) => void = (t) => void process.stdout.write(t), changed?: string[]): number {
  const at = argv.indexOf('--base');
  const base = at >= 0 ? argv[at + 1] : undefined;
  if (!base) {
    write('usage: node scripts/visual-select.ts --base <ref>\n');
    return 1;
  }
  const sel = selectVisual(root, changed ?? changedFiles(root, resolveBase(root, base)));
  write(`# Visual specs for the gate: ${sel.mode}${sel.mode === 'some' ? ` (${sel.specs.length})` : ''}\n`);
  for (const line of sel.why) write(`#   ${line}\n`);
  if (env.GITHUB_OUTPUT) {
    // Whole suite: no list, so the run takes every Chromium spec; the CPU budget is not among them either way (a project of its own).
    const list = sel.mode === 'some' ? sel.specs.map((s) => `${VISUAL}/${s}`).join(' ') : '';
    appendFileSync(env.GITHUB_OUTPUT, `mode=${sel.mode}\nspecs=${list}\n`);
  }
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
