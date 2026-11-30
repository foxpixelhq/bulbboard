// Runs the legal advisor's eval cases (test/evals/legal-advisor) through this checkout's own code, with
// your own Claude Code login: it uses plan usage (a coordinator, one or two research rounds and the seat,
// about 15 minutes a case). prepareReview builds the review folder and brief, the coordinator runs as
// `claude -p` in the review sandbox (resumed with Bulbboard's line instead of typed into a terminal), and
// advanceLaw runs the real research rounds, on a Claude Code version the sandbox was proved on.
//
//   node scripts/eval-legal-advisor.ts <case>... [--out <folder>] [--record]
//
// --record copies each run's reports, questions and law pack into test/evals/legal-advisor/results/<case>,
// with the run's folders named <review> and <site>. The cases are made up; nothing of yours is in them.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { LEGAL_CASES } from '../test/evals/legal-advisor/cases.ts';
import { installedClaudeVersion } from '../src/claudeVersion.ts';
import { SandboxProof, runLawCheck } from '../src/lawProof.ts';
import { type LawDeps, advanceLaw } from '../src/lawResearch.ts';
import { appPaths } from '../src/paths.ts';
import { prepareReview, readReviews, sandboxArgs, writeRecord } from '../src/review.ts';
import { loadCatalog } from '../src/reviewers.ts';
import { run } from '../src/run.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EVALS = path.join(ROOT, 'test', 'evals', 'legal-advisor');
const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, record: { type: 'boolean' } } });
const ids = positionals.length ? positionals : Object.keys(LEGAL_CASES);
for (const id of ids) if (!(id in LEGAL_CASES)) throw new Error(`no case ${id}: ${Object.keys(LEGAL_CASES).join(', ')}`);
const out = realpathSync(values.out ?? mkdtempSync(path.join(os.tmpdir(), 'bulbboard-legal-eval-')));
/** As the server does: a Claude Code the research sandbox was not proved on is proved once, before its first round. */
const sandbox = new SandboxProof({ file: appPaths().lawProof, version: () => installedClaudeVersion(run), check: () => runLawCheck({ run }) });

/** The files of a run that say what the legal advisor found, and from which law. */
const RECORDED = /^(report\.md|result\.json|reports\/legal-advisor\.md|law-ask\/round-\d\.json|law\/pack-\d\.md|law\/sources-\d\.json)$/;

async function runCase(id: string): Promise<number> {
  const log = (line: string) => console.log(`[${id}] ${line}`);
  const home = path.join(out, id);
  const site = path.join(home, 'site');
  cpSync(path.join(EVALS, 'cases', id, 'site'), site, { recursive: true });
  const reviewsDir = path.join(home, 'reviews');
  const prepared = await prepareReview({
    request: { target: { kind: 'path', path: site }, roles: ['legal-advisor'], preset: null, seats: null, depth: 'medium', model: 'sonnet', mergeModel: null, context: 'none', lang: 'en', focus: [], task: null, spec: null, backend: 'session' },
    defaults: { seats: 1, preset: 'auto', depth: 'medium', model: 'sonnet', mergeModel: '', context: 'none', lang: 'en' },
    catalog: await loadCatalog(path.join(ROOT, 'reviewers'), '/nonexistent'),
    builtInDir: path.join(ROOT, 'reviewers'),
    reviewsDir,
    home,
    appDir: path.join(home, '.config', 'bulbboard'),
    run,
    timeoutMs: 20_000,
    now: Date.now(),
    takenNames: new Set(),
    repoName: () => null,
    usage: null,
    costGate: false,
    jurisdiction: async () => ({ jurisdiction: ['PL', 'EU'], unsourced: [] }),
  });
  if (!prepared.ok) throw new Error(prepared.message);
  const dir = prepared.dir;

  /** One coordinator turn: claude -p in the review sandbox, resumed after Bulbboard's line. */
  const turn = (prompt: string, sessionId: string | null): string => {
    const args = ['-p', ...sandboxArgs(path.join(dir, 'session-settings.json')), '--model', prepared.record.coordinatorModel, '--output-format', 'json', ...(sessionId ? ['--resume', sessionId] : []), prompt];
    const r = spawnSync('claude', args, { cwd: dir, encoding: 'utf8', timeout: 1_800_000, maxBuffer: 50_000_000 });
    const answer = JSON.parse(r.stdout) as { session_id: string; result: string };
    log(`coordinator: ${answer.result.slice(-160).replace(/\n/g, ' ')}`);
    return answer.session_id;
  };

  let session = turn(prepared.prompt, null);
  const running = new Set<string>();
  const record = (await readReviews(reviewsDir, 100))[0]!.record;
  await writeRecord(reviewsDir, { ...record, session: { name: 'eval', id: 'coordinator' }, status: 'started' });
  for (let pass = 0; pass < 4; pass++) {
    const told: string[] = [];
    const deps: LawDeps = {
      reviewsDir,
      read: () => readReviews(reviewsDir, 100),
      write: (r) => writeRecord(reviewsDir, r),
      sessions: () => [{ id: 'coordinator', kind: 'background', live: true, cwd: dir, activity: 'idle' } as never],
      research: (args, cwd, timeoutMs) => run('claude', args, { cwd, timeoutMs }),
      send: async (_id, text) => (told.push(text), { ok: true }),
      seen: async (d) => realpathSync(d),
      sandbox: () => sandbox.gate(),
    };
    await advanceLaw(deps, running);
    // The sandbox check on a new Claude Code runs before the round: wait for it, then start the round.
    await sandbox.settled();
    await advanceLaw(deps, running);
    // A research round takes minutes: look again every few seconds until it has ended.
    while (running.size) await new Promise((resolve) => setTimeout(resolve, 3000));
    await advanceLaw(deps, running);
    if (told.length === 0) break;
    log(`bulbboard: ${told[0]!.slice(0, 200)}`);
    session = turn(told[0]!, session);
  }
  if (!existsSync(path.join(dir, 'result.json'))) {
    log(`no result.json: ${dir}`);
    return 1;
  }
  log(`result: ${readFileSync(path.join(dir, 'result.json'), 'utf8').slice(0, 300)}`);
  if (values.record) {
    const dest = path.join(EVALS, 'results', id);
    rmSync(dest, { recursive: true, force: true });
    const walk = (rel: string): string[] =>
      readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(rel, e.name)) : [path.join(rel, e.name)]));
    for (const rel of walk('').filter((f) => RECORDED.test(f))) {
      const text = readFileSync(path.join(dir, rel), 'utf8').replaceAll(dir, '<review>').replaceAll(site, '<site>').replaceAll(out, '<eval>');
      if (text.includes(os.homedir())) throw new Error(`${rel} names your home folder; not recorded`);
      mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
      writeFileSync(path.join(dest, rel), text);
    }
    log(`recorded in ${path.relative(ROOT, dest)}`);
  }
  return 0;
}

let failed = 0;
for (const id of ids) failed += await runCase(id);
console.log(`Runs in ${out}`);
process.exitCode = failed ? 1 : 0;
