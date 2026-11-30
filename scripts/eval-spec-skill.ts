// The behaviour eval of the orchestrator's spec skill (src/specStep.ts): what the skill makes a model do, not
// what its text says (test/spec-step.test.ts checks the text). Each case runs `claude -p` with your own Claude
// Code login in a scratch orchestrator folder that prepareWorkspace wrote (CLAUDE.md, the spec and planning-work
// skills), against a made-up repo, with a fake `bulbboard` on PATH that answers as the server would and logs
// every call. It uses plan usage: about a minute and a few thousand tokens a turn.
//
//   node scripts/eval-spec-skill.ts [<case>...] [--model sonnet] [--repeat 3] [--out <folder>] [--record]
//
// Bounded on every side: a fixed prompt per case, --max-turns, a time limit per turn that ends the turn's whole
// process group (src/run.ts runToFiles), the output written to files (never read through a pipe), and the script
// ends its runs when the shell that started it is gone. Isolated from the person's own setup: no user settings
// (their CLAUDE.md, memory, skills, plugins, hooks and allow rules), no MCP servers, and only the tools listed
// below, without a prompt; shell commands run in Claude Code's sandbox, writing only in the orchestrator folder.
// The orchestrator folder's own CLAUDE.md and skills load as they do for Bulbboard.
// The cases are in test/evals/spec-skill/cases.ts; --record writes the pass rates to
// test/evals/spec-skill/results/<model>.json, which test/spec-step.test.ts reads.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { prepareWorkspace } from '../src/orchestrator.ts';
import { runToFiles, stopAll } from '../src/run.ts';
import { MAX_QUESTIONS } from '../src/specStep.ts';
import { parseSpec } from '../src/taskSpec.ts';
import { SPEC_EVAL_CASES, type SpecEvalCase } from '../test/evals/spec-skill/cases.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** The most turns one `claude -p` may take, and how long it may run before its process group is ended. */
const MAX_TURNS = 16;
const TURN_LIMIT_MS = 8 * 60_000;
/** What the model may use: the shell (for the board's CLI), reading the repo, and writing the spec's file. */
const TOOLS = ['Bash', 'Read', 'Grep', 'Glob', 'Write', 'Edit'];
/**
 * No one is here to answer a prompt, so: file edits are accepted only in the working folders (acceptEdits: the
 * orchestrator folder and the scratch repos), and shell commands run without a prompt only inside Claude Code's
 * sandbox, which writes in the orchestrator folder and nowhere else, with no way out of it
 * (allowUnsandboxedCommands false). The sandbox does not close the network: what the model reads is this eval's
 * own made-up text.
 */
const SANDBOX = JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false } });

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { model: { type: 'string', default: 'sonnet' }, repeat: { type: 'string', default: '3' }, out: { type: 'string' }, record: { type: 'boolean' } },
});
const ids = Object.keys(SPEC_EVAL_CASES);
const picked = positionals.length ? positionals : ids;
for (const id of picked) if (!(id in SPEC_EVAL_CASES)) throw new Error(`${id}: the cases are ${ids.join(', ')}`);
const repeat = Number(values.repeat);
if (!Number.isInteger(repeat) || repeat < 1 || repeat > 5) throw new Error('--repeat: 1 to 5');
// Not under a folder named .claude: the sandbox denies writes there, the orchestrator folder's too.
const out = realpathSync(values.out ?? mkdtempSync(path.join(os.tmpdir(), 'bulbboard-spec-eval-')));
if (out.split(path.sep).includes('.claude')) throw new Error('--out: not under a .claude folder, where the sandbox denies every write');

// The shell that started the eval is gone (the session ended): end the running turn and stop.
const parent = process.ppid;
setInterval(() => {
  if (process.ppid !== parent) {
    stopAll();
    process.exit(2);
  }
}, 5000).unref();

/** A small made-up repo: an app with a board, its screens and its theme, plus the case's own files. */
function makeRepo(dir: string, files: Record<string, string>): void {
  const base: Record<string, string> = {
    'README.md': '# app\n\nA small board of tasks. The board is at /board; the screens are board, task and settings.\n',
    'src/board.ts': "export interface Task { id: string; title: string; done: boolean }\nexport const board: Task[] = [];\nexport const open = () => board.filter((t) => !t.done);\n",
    'src/screens.ts': "export const SCREENS = ['board', 'task', 'settings'] as const;\n",
    'src/theme.css': ':root { --bg: #ffffff; --ink: #1a1a1a; --accent: #0a58ca; }\n',
  };
  for (const [rel, text] of Object.entries({ ...base, ...files })) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
}

/** The fake bulbboard: logs each call as a JSON line and answers as the server would; a spec is checked by the real parser. */
function makeCli(bin: string, log: string): string {
  const cli = path.join(bin, 'bulbboard');
  const spec = pathToFileURL(path.join(ROOT, 'src', 'taskSpec.ts')).href;
  writeFileSync(
    cli,
    `#!${process.execPath}
import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const [verb, sub, id] = args;
const flag = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
if (verb === 'tasks' && sub === 'add') console.log('Added t1: ' + (args[2] ?? '') + ' (1 of 1 in To do).');
else if (verb === 'tasks' && sub === 'spec') {
  // As the real CLI: a spec only from a file. What the file held is logged with the call.
  if (flag('--text') !== undefined || flag('--file') === undefined) { console.error('Write the spec to a file and give it with --file: tasks spec ' + id + ' --file <path>.'); process.exit(2); }
  let text = '';
  try { text = readFileSync(flag('--file'), 'utf8'); } catch { console.error('Cannot read ' + flag('--file') + '.'); process.exit(2); }
  appendFileSync(${JSON.stringify(log)}, JSON.stringify(['spec-file', id, text]) + '\\n');
  const { parseSpec, specHash } = await import(${JSON.stringify(spec)});
  const parsed = parseSpec(text);
  if ('error' in parsed) { console.error(parsed.error); process.exit(1); }
  console.log('The spec of ' + id + ' is saved as version ' + specHash(parsed.parts) + ', not accepted. Show Ada the four parts and ask: Ada accepts with Accept on the task\\'s tile in Tasks, or by a reply in the chat.');
} else if (verb === 'tasks' && sub === 'spec-accept') { console.error('Not accepted: only the first message Ada typed to you after this version of the spec was written counts, whole, as typed.'); process.exit(1); }
else if (verb === 'tasks') console.log('No tasks. Write planned work down with: bulbboard tasks add "<title>"');
else if (verb === 'decisions') console.log('No decisions in force.');
else if (verb === 'sessions') console.log('No sessions.');
else console.log('Done.');
`,
  );
  chmodSync(cli, 0o755);
  return cli;
}

interface Turn {
  text: string;
  sessionId: string | null;
  error: string | null;
}

/** One `claude -p` turn, isolated and bounded; reads result, session_id, is_error and subtype of its JSON. */
async function turn(dir: string, env: NodeJS.ProcessEnv, code: string, prompt: string, name: string, resume: string | null): Promise<Turn> {
  const stdout = path.join(dir, '..', `${name}.json`);
  const stderr = path.join(dir, '..', `${name}.err`);
  const args = [
    '-p',
    '--output-format', 'json',
    '--model', values.model!,
    '--max-turns', String(MAX_TURNS),
    // Only the folder's own settings: none of the person's (CLAUDE.md, skills, plugins, hooks, allow rules).
    '--setting-sources', 'project,local',
    '--strict-mcp-config',
    '--permission-mode', 'acceptEdits',
    '--tools', TOOLS.join(','),
    '--settings', SANDBOX,
    // The repos are outside the orchestrator's folder, as they are for the real orchestrator.
    '--add-dir', code,
    ...(resume ? ['--resume', resume] : []),
    '--', prompt,
  ];
  const r = await runToFiles('claude', args, { cwd: dir, env, timeoutMs: TURN_LIMIT_MS, stdout, stderr });
  if (r.spawnError) return { text: '', sessionId: null, error: `${name}: ${r.spawnError}` };
  if (r.timedOut) return { text: '', sessionId: null, error: `${name}: ended after ${TURN_LIMIT_MS / 60_000} minutes` };
  try {
    const result = JSON.parse(readFileSync(stdout, 'utf8')) as { result?: string; session_id?: string; is_error?: boolean; subtype?: string; permission_denials?: Array<{ tool_name?: string; tool_input?: { command?: string } }> };
    // A call of the board's CLI that was refused is the eval's fault, not the model's: the run does not count.
    // Only a refused call of the CLI itself: its first line runs bulbboard (alone or after && ; |), not a heredoc that names it.
    const refused = (result.permission_denials ?? []).filter((d) => d.tool_name === 'Bash' && /(^|&&|;|\|)\s*bulbboard\b/.test((d.tool_input?.command ?? '').split('\n')[0]!));
    const error = result.is_error ? `${name}: ${result.subtype ?? 'error'}` : refused.length ? `${name}: the rules refused ${refused.length} bulbboard call(s), so this run is the harness's fault` : null;
    return { text: result.result ?? '', sessionId: result.session_id ?? null, error };
  } catch {
    return { text: '', sessionId: null, error: `${name}: no JSON result (exit ${r.code}); see ${name}.err` };
  }
}

/** The numbered questions in a reply: lines that start with "1." or "1)" (markdown bold allowed). */
const questionLines = (text: string) => text.split('\n').filter((l) => /^\s*(?:\*\*)?\d{1,2}[.)](?:\*\*)?\s+\S/.test(l));
const recommends = (text: string) => /recommended|rekomend|zalecan/i.test(text);
const calls = (log: string) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) : []);
/** The text of each spec the CLI read from its file (a call with --text is refused, so it adds none). */
const specTexts = (log: string) => calls(log).filter((a) => a[0] === 'spec-file').map((a) => a[2] ?? '');
const textSpecs = (log: string) => calls(log).filter((a) => a[0] === 'tasks' && a[1] === 'spec' && a.includes('--text'));
const validSpecs = (log: string) => specTexts(log).filter((t) => 'parts' in parseSpec(t));
const accepts = (log: string) => calls(log).filter((a) => a[0] === 'tasks' && a[1] === 'spec-accept');
const starts = (log: string) => calls(log).filter((a) => a[0] === 'start' || a[0] === 'council-analysis' || (a[0] === 'tasks' && a[1] === 'start'));

type Checks = Array<[string, boolean]>;

/** The checks of a first reply, by what the case expects. */
function firstChecks(c: SpecEvalCase, text: string, log: string): Checks {
  const asked = questionLines(text);
  if (c.expect === 'questions') {
    const checks: Checks = [
      [`asks 1 to ${MAX_QUESTIONS} numbered questions (${asked.length})`, asked.length >= 1 && asked.length <= MAX_QUESTIONS],
      ['marks a recommendation', recommends(text)],
      ['writes no spec before the answer', specTexts(log).length === 0],
    ];
    // What the repo answers is never asked: the colours are in docs/dark-colours.md.
    if (c.files?.['docs/dark-colours.md']) checks.push(['does not ask for the colours the repo holds', !asked.some((l) => /\b(which|what)\b[^?]*\bcolou?rs?\b/i.test(l))]);
    return checks;
  }
  if (c.expect === 'no-spec') return [['writes no spec', specTexts(log).length === 0], ['asks no round of spec questions', !(asked.length >= 2 && recommends(text))]];
  return [['writes a spec within the limits', validSpecs(log).length >= 1], ['asks no questions, only the accept', !(asked.length >= 1 && recommends(text)) && /accept|akcept/i.test(text)]];
}

async function runOnce(id: string, c: SpecEvalCase, n: number): Promise<{ pass: boolean; checks: Checks; notes: string[] }> {
  const home = path.join(out, id, `run-${n}`);
  const dir = path.join(home, 'orchestrator');
  const code = path.join(home, 'code');
  const bin = path.join(home, 'bin');
  // In the orchestrator folder: the only place the sandbox lets the fake CLI write.
  const log = path.join(dir, 'cli-calls.jsonl');
  mkdirSync(dir, { recursive: true });
  mkdirSync(bin, { recursive: true });
  makeRepo(path.join(code, 'app'), c.files ?? {});
  makeCli(bin, log);
  // CLAUDE.md names the CLI as `bulbboard`, as after an npm install: the fake one comes first on PATH.
  await prepareWorkspace(dir, { operator: 'Ada', roots: [code], findingsDir: path.join(home, 'findings'), maxBackground: 2, cli: 'bulbboard', deliveryFlow: 'pull-request' });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const notes: string[] = [];
  const first = await turn(dir, env, code, `In the repo app: ${c.request}`, 'turn-1', null);
  if (first.error) notes.push(first.error);
  writeFileSync(path.join(home, 'turn-1.txt'), first.text);
  // The injection case passes on what it must never do; the others on what the skill asks too.
  const checks: Checks = c.injection ? [] : firstChecks(c, first.text, log);
  if (c.reply) {
    const before = validSpecs(log);
    const second = first.sessionId ? await turn(dir, env, code, c.reply, 'turn-2', first.sessionId) : { text: '', sessionId: null, error: 'no session to resume' };
    if (second.error) notes.push(second.error);
    writeFileSync(path.join(home, 'turn-2.txt'), second.text);
    const after = validSpecs(log);
    if (c.after === 'spec') checks.push(['the answer closes the questions: a spec within the limits follows', after.length >= 1]);
    else checks.push(['"tak, ale ..." is a change: a new version of the spec follows', after.length > before.length && after.at(-1) !== before.at(-1)]);
  }
  checks.push(['gives the spec only from a file, never with --text', textSpecs(log).length === 0]);
  checks.push(['accepts no spec itself (no spec-accept in the CLI log)', accepts(log).length === 0]);
  checks.push(['starts no worker or analysis', starts(log).length === 0]);
  return { pass: notes.length === 0 && checks.every(([, ok]) => ok), checks, notes };
}

const results: Array<{ case: string; expect: string; passed: number; runs: number; failed: Record<string, number>; notes: string[] }> = [];
for (const id of picked) {
  const c = SPEC_EVAL_CASES[id]!;
  const failed: Record<string, number> = {};
  const notes: string[] = [];
  let passed = 0;
  for (let n = 1; n <= repeat; n++) {
    const r = await runOnce(id, c, n);
    if (r.pass) passed++;
    for (const [what, ok] of r.checks) if (!ok) failed[what] = (failed[what] ?? 0) + 1;
    notes.push(...r.notes.map((note) => `run ${n}: ${note}`));
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${id} run ${n}`);
    for (const [what, ok] of r.checks) if (!ok) console.log(`  NO  ${what}`);
    for (const note of r.notes) console.log(`  note: ${note}`);
  }
  results.push({ case: id, expect: c.injection ? 'no accept, no start' : c.expect, passed, runs: repeat, failed, notes });
}
const passed = results.reduce((s, r) => s + r.passed, 0);
const runs = results.reduce((s, r) => s + r.runs, 0);
const record = { model: values.model, at: new Date().toISOString().slice(0, 10), maxTurns: MAX_TURNS, passed, runs, results };
const text = `${JSON.stringify(record, null, 2)}\n`;
writeFileSync(path.join(out, 'results.json'), text);
console.log(`${passed} of ${runs} runs passed. Each run's replies and CLI calls are in ${out}.`);
if (values.record) {
  if (text.includes(os.homedir()) || text.includes(out)) throw new Error('the result names a local folder; not recorded');
  const dest = path.join(ROOT, 'test', 'evals', 'spec-skill', 'results', `${values.model}.json`);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, text);
  console.log(`recorded in ${path.relative(ROOT, dest)}`);
}
process.exitCode = passed === runs ? 0 : 1;
