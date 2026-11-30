import { whichIn } from './platform/index.ts';

/**
 * The agents the setup guide offers. Bulbboard drives Claude Code and nothing else yet: the others are
 * listed so the choice is visible from the first screen, and are marked planned. There is no adapter for
 * them (no src/agents/): a planned agent is a card, a name and a program to look for on PATH.
 */
export interface AgentInfo {
  id: string;
  /** What the card is called: the account you would sign in with. */
  label: string;
  /** The program Bulbboard would run. */
  program: string;
  supported: boolean;
}

export const AGENTS = [
  { id: 'claude', label: 'Claude (Anthropic)', program: 'claude', supported: true },
  { id: 'codex', label: 'ChatGPT / OpenAI (Codex)', program: 'codex', supported: false },
  { id: 'opencode', label: 'OpenCode', program: 'opencode', supported: false },
] as const satisfies readonly AgentInfo[];

/** What the `agent` setting accepts today. */
export const SUPPORTED_AGENTS = ['claude'] as const;
export type AgentId = (typeof SUPPORTED_AGENTS)[number];
export const DEFAULT_AGENT: AgentId = 'claude';

/** One card of the setup guide: an agent, and whether its program is on PATH. */
export interface AgentCard extends AgentInfo {
  onPath: boolean;
}

/**
 * Every agent with whether its program is on PATH. Only PATH is looked at: a planned agent's program is
 * never started, not even for --version.
 */
export function agentCards(env: NodeJS.ProcessEnv = process.env): AgentCard[] {
  return AGENTS.map((agent) => ({ ...agent, onPath: whichIn(env, agent.program) !== null }));
}

export type AgentArg = { ok: true; agent: AgentId; rest: string[] } | { ok: false; message: string };

const PLANNED = AGENTS.filter((a) => !a.supported);
const CHOICES = `claude (supported); ${PLANNED.map((a) => a.id).join(', ')} (planned, not supported yet)`;

/**
 * `--agent <name>` or `--agent=<name>` out of the arguments of `npm run setup`: claude when it is not
 * given, and the arguments left over. Any other agent is a plain sentence, so the script can stop before
 * it reads or writes anything.
 */
export function parseAgentArg(argv: readonly string[]): AgentArg {
  const rest: string[] = [];
  let name: string = DEFAULT_AGENT;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg !== '--agent' && !arg.startsWith('--agent=')) {
      rest.push(arg);
      continue;
    }
    const given = arg === '--agent' ? argv[++i] : arg.slice('--agent='.length);
    if (!given || given.startsWith('--')) return { ok: false, message: `--agent needs a name: ${CHOICES}. Nothing was changed.` };
    name = given;
  }
  const known = AGENTS.find((a) => a.id === name.toLowerCase());
  if (!known) return { ok: false, message: `Unknown agent "${name}". Choose ${CHOICES}. Nothing was changed.` };
  if (!known.supported) {
    const label = known.id === 'codex' ? 'Codex' : known.label;
    return {
      ok: false,
      message: `${label} is planned, not supported yet: Bulbboard drives Claude Code only. Nothing was changed. Run npm run setup without --agent, or with --agent claude.`,
    };
  }
  return { ok: true, agent: known.id, rest };
}
