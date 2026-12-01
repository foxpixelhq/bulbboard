import { homedir } from 'node:os';
import { CANNOT_START, cannotStart } from '../../public/claude-start.js';
import { claudeMissing } from '../serverPath.ts';
import { AGENT_VIEW_OFF, type AgentViewInputs, agentViewOff, agentViewOffMessage } from '../agentView.ts';
import { type AgentsResult, parseAgents } from '../parsers/agents.ts';
import { type McpListResult, parseMcpList } from '../parsers/mcp.ts';
import { type Runner, describeFailure } from '../run.ts';
import { TIMING } from '../timing.ts';

/** Starts the message when `claude` itself cannot be run (not on the PATH, or not executable): see claudeProblem. */
export { CANNOT_START };

/**
 * The sessions error for a spawn error (public/claude-start.js gives its form). ENOENT is claude not found
 * on the server's PATH: for a moment while Claude Code updates itself, or for good when the server has
 * another PATH than the terminal (the login item before setup recorded one), which only setup puts right:
 * claudeMissing (src/serverPath.ts) says so. Anything else (EACCES) is most likely the update.
 */
export function cannotStartError(spawnError: string, env: NodeJS.ProcessEnv = process.env): string {
  if (/\bENOENT\b/.test(spawnError)) {
    return cannotStart(spawnError, `${claudeMissing(env.PATH ?? '')} Bulbboard tries again by itself meanwhile, which is enough while Claude Code updates itself.`);
  }
  return cannotStart(spawnError, 'It may be updating itself; Bulbboard tries again by itself.');
}

/**
 * Why Claude Code gives no sessions at all, from an error message or a source's error; null when it is
 * some other failure. `claude` cannot be started (while Claude Code updates itself, npm replaces the
 * binary and `claude` is gone for a while), or its background sessions are turned off (src/agentView.ts).
 */
export function claudeProblem(error: string | null | undefined): string | null {
  return error?.startsWith(CANNOT_START) || error?.startsWith(AGENT_VIEW_OFF) ? error : null;
}

/**
 * Whether Claude Code's background service has answered yet. The first `claude agents` or `claude --bg`
 * that finds it down starts it, which can take 45 s (anthropics/claude-code#80093) and, since 2.1.246, up
 * to about two minutes. Until one call has reached it, a call that may start it gets
 * TIMING.timeout.serviceStartMs, so a slow first start does not read as failed; once one has, the short
 * limits apply. A call that did not reach it makes the next one patient again: the service may have gone.
 */
export class BackgroundService {
  #reached = false;

  /** The limit for a call that may have to start the service, `shortMs` once it answered. */
  limit(shortMs: number): number {
    return this.#reached ? shortMs : Math.max(shortMs, TIMING.timeout.serviceStartMs);
  }

  /** After each such call: whether it reached the service. */
  seen(reached: boolean): void {
    this.#reached = reached;
  }
}

export interface FetchSessionsOptions {
  /** Waits out a first start of Claude Code's background service (BackgroundService). */
  service?: BackgroundService;
  /** Where to look whether background sessions are turned off; while they are, `claude agents` is not run. */
  agentView?: AgentViewInputs;
}

/**
 * `--all` adds stopped and finished background sessions, so they can be woken. With background sessions
 * turned off in Claude Code it throws why (AGENT_VIEW_OFF) without running `claude agents`, which they
 * turn off as well.
 */
export async function fetchSessions(run: Runner, timeoutMs: number, { service, agentView }: FetchSessionsOptions = {}): Promise<AgentsResult> {
  const off = agentView ? await agentViewOff(agentView) : null;
  if (off) throw new Error(agentViewOffMessage(off));
  const limitMs = service?.limit(timeoutMs) ?? timeoutMs;
  const result = await run('claude', ['agents', '--json', '--all'], { cwd: homedir(), timeoutMs: limitMs });
  service?.seen(result.code === 0);
  if (result.spawnError) throw new Error(cannotStartError(result.spawnError));
  if (result.code !== 0) throw new Error(describeFailure('claude agents --json --all', result, limitMs));
  return parseAgents(result.stdout);
}

/**
 * `claude mcp list` checks every server, so it is slow (tens of seconds) and runs on a long interval.
 * It runs from the home folder, so it shows user-level servers, not the ones a single project adds.
 */
export async function fetchMcp(run: Runner, timeoutMs: number): Promise<McpListResult> {
  const result = await run('claude', ['mcp', 'list'], { cwd: homedir(), timeoutMs });
  if (result.code !== 0) throw new Error(describeFailure('claude mcp list', result, timeoutMs));
  return parseMcpList(result.stdout);
}
