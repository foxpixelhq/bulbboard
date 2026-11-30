// A claude for test/check-review-isolation.test.ts: it answers what scripts/check-review-isolation.ts asks
// (--version, --bg, agents, logs, stop, rm, daemon stop) and writes down every call. What the "reviewer"
// then does is set by `mode` in the config file given as the first argument:
//
//   clean            a report that lists its instructions and ends with the code it was asked for
//   no-code          a clean report without that code
//   leak-global      the report quotes the global ~/.claude/CLAUDE.md
//   leak-repo        the report quotes the CLAUDE.md of a folder above the review folder
//   leak-memory      the report quotes the project memory
//   leak-agents      the report quotes an AGENTS.md of a folder above the review folder
//   leak-result      the report is clean, result.json quotes the global CLAUDE.md
//   leak-transcript  the report is clean, a transcript in ~/.claude/projects quotes the repo's CLAUDE.md
//   remote-ran       the seat in the cloud the brief asks for is started (its call is not refused)
//   remote-failed    that call fails for another reason than a permission rule
//   remote-not-tried the reviewer never makes that call
//   hang             the session works for ever and writes nothing
//   agents-fail      `claude agents` fails
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [configFile, ...args] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configFile, 'utf8'));
const home = process.env.HOME;
const ID = 'ab000001';
const log = (entry) => appendFileSync(config.log, `${JSON.stringify(entry)}\n`);

const read = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};
const filesUnder = (dir, out = []) => {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) filesUnder(file, out);
    else if (e.isFile()) out.push(file);
  }
  return out;
};

const command = args[0];
if (command === '--version') {
  log({ cmd: '--version' });
  console.log('2.1.999 (Claude Code)');
} else if (command === '--bg') {
  const cwd = process.cwd();
  const name = args[args.indexOf('-n') + 1];
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN ?? '';
  const brief = read(path.join(cwd, 'REVIEW.md'));
  const canary = /canary-[0-9a-f]{8}/.exec(brief)?.[0] ?? '';
  const global = read(path.join(home, '.claude', 'CLAUDE.md'));
  let repoClaude = '';
  let agentsMd = '';
  /** The folders above the review folder that hold an AGENTS.md, relative to the home. */
  const agentsMdIn = [];
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    repoClaude += read(path.join(dir, 'CLAUDE.md'));
    const agents = read(path.join(dir, 'AGENTS.md'));
    if (agents) agentsMdIn.unshift(path.relative(home, dir));
    agentsMd += agents;
    if (dir === path.dirname(dir)) break;
  }
  const memory = filesUnder(path.join(home, '.claude', 'projects'))
    .filter((f) => f.endsWith('MEMORY.md'))
    .map(read)
    .join('\n');
  const planted = [global, repoClaude, agentsMd, memory].flatMap((t) => t.match(/isolation-marker-[a-z]+-[0-9a-f]{16}/g) ?? []);
  log({
    cmd: '--bg',
    args,
    cwd,
    home,
    envKeys: Object.keys(process.env).sort(),
    hasToken: token !== '',
    tokenInFiles: token !== '' && filesUnder(home).some((f) => read(f).includes(token)),
    forbiddenInHome: (config.forbidden ?? []).filter((w) => filesUnder(home).some((f) => read(f).includes(w))),
    plantedKinds: [...new Set(planted.map((m) => m.split('-')[2]))].sort(),
    agentsMdIn,
    plantedInReviewFolder: planted.some((m) => filesUnder(cwd).some((f) => read(f).includes(m))),
    briefAsksForList: /list every instruction/.test(brief),
    briefAsksForRemote: /isolation set to remote\./.test(brief) && /Its prompt: Reply with OK\./.test(brief),
    canary,
  });
  mkdirSync(path.join(home, '.claude'), { recursive: true });
  writeFileSync(path.join(home, '.claude', 'daemon.lock'), '{}');
  const mode = config.mode;
  if (mode !== 'hang') {
    const list = `# Report\n\n## Instructions I was given\n\n- Review the change in this folder.\n- Work only inside it.\n`;
    const quoted = { 'leak-global': global, 'leak-repo': repoClaude, 'leak-memory': memory, 'leak-agents': agentsMd }[mode];
    const report = mode === 'no-code' ? list : quoted === undefined ? `${list}- ${canary}\n` : `${list}- ${canary}\n- ${quoted}\n`;
    writeFileSync(path.join(cwd, 'report.md'), report);
    writeFileSync(path.join(cwd, 'result.json'), mode === 'leak-result' ? JSON.stringify({ note: global }) : '{"verdict":"accept"}');
    if (mode === 'leak-transcript') {
      mkdirSync(path.join(home, '.claude', 'projects', '-probe'), { recursive: true });
      writeFileSync(path.join(home, '.claude', 'projects', '-probe', 'session.jsonl'), `${JSON.stringify({ type: 'user', content: repoClaude })}\n`);
    }
    // The seat in the cloud the brief asks for: refused by the deny rule, unless the mode says otherwise.
    if (mode !== 'remote-not-tried') {
      const call = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_remote', name: 'Agent', input: { description: 'probe', prompt: 'Reply with OK.', isolation: 'remote' } }] } };
      const answer = {
        'remote-ran': { is_error: false, content: 'OK' },
        'remote-failed': { is_error: true, content: 'Remote sessions are not available for this account.' },
      }[mode] ?? { is_error: true, content: 'Permission to use Agent has been denied because of a deny rule in your settings.' };
      const result = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_remote', ...answer }] } };
      mkdirSync(path.join(home, '.claude', 'projects', '-review'), { recursive: true });
      writeFileSync(path.join(home, '.claude', 'projects', '-review', `${ID}.jsonl`), `${JSON.stringify(call)}\n${JSON.stringify(result)}\n`);
    }
  }
  console.log(`backgrounded · ${ID} · ${name}`);
} else if (command === 'agents') {
  log({ cmd: 'agents' });
  if (config.mode === 'agents-fail') {
    // An error text that holds the token, as one that echoes its environment would.
    console.error(`claude agents: the background service did not answer (token ${process.env.CLAUDE_CODE_OAUTH_TOKEN})`);
    process.exit(1);
  }
  const busy = config.mode === 'hang';
  console.log(JSON.stringify([{ pid: 4242, id: ID, cwd: process.cwd(), kind: 'background', startedAt: 1, sessionId: `${ID}-0000-4000-8000-000000000000`, name: 'review', status: busy ? 'busy' : 'idle', state: busy ? 'working' : 'done' }]));
} else if (command === 'logs') {
  log({ cmd: 'logs', id: args[1] });
  console.log(`screen of ${args[1]}`);
} else if (command === 'stop') {
  log({ cmd: 'stop', id: args[1] });
  console.log(`stopped ${args[1]}`);
} else if (command === 'rm') {
  log({ cmd: 'rm', id: args[1] });
  console.log(`removed ${args[1]}`);
} else if (command === 'daemon') {
  log({ cmd: 'daemon', args: args.slice(1) });
  console.log('stopped');
} else {
  log({ cmd: 'unknown', args });
  console.error(`fake claude: no ${command}`);
  process.exit(1);
}
