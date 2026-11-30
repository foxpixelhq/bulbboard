import { ParseError } from './errors.ts';

const COMMAND = 'claude mcp list';

export type McpHealth = 'connected' | 'needs-auth' | 'failed' | 'unknown';
export type McpTransport = 'http' | 'sse' | 'stdio';
export type McpOrigin = 'claude.ai' | 'plugin' | 'local';

export interface McpServer {
  name: string;
  /** URL for remote servers, the command line for stdio ones. */
  target: string;
  transport: McpTransport;
  origin: McpOrigin;
  health: McpHealth;
  /** Status as printed, without the leading symbol. */
  statusText: string;
  /** npm package for servers run through npx. Remote servers expose no version. */
  npmPackage: string | null;
}

export interface McpListResult {
  servers: McpServer[];
  /** Non-empty lines that did not look like a server line. */
  unparsed: string[];
}

// "<name>: <target> - <symbol> <status>". Names can contain colons ("plugin:x:y") but not ": ".
// The target is greedy, so a " - " inside a command line stays in the target.
const LINE = /^(?<name>.+?): (?<target>.+) - (?<status>.+)$/;
const NOISE = [/^Checking MCP server health/i, /^No MCP servers configured/i];

export function parseMcpList(stdout: string): McpListResult {
  const servers: McpServer[] = [];
  const unparsed: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || NOISE.some((re) => re.test(line))) continue;
    const groups = LINE.exec(line)?.groups;
    if (!groups?.name || !groups.target || !groups.status) {
      unparsed.push(line);
      continue;
    }
    servers.push(toServer(groups.name, groups.target, groups.status));
  }
  if (servers.length === 0 && unparsed.length > 0) {
    throw new ParseError(COMMAND, `no server line recognised (first line: "${unparsed[0]}")`);
  }
  return { servers, unparsed };
}

function toServer(name: string, rawTarget: string, rawStatus: string): McpServer {
  const suffix = /\s+\((HTTP|SSE)\)$/i.exec(rawTarget);
  const target = suffix ? rawTarget.slice(0, suffix.index) : rawTarget;
  const transport: McpTransport = suffix
    ? (suffix[1]!.toLowerCase() as McpTransport)
    : /^https?:\/\//i.test(target)
      ? 'http'
      : 'stdio';
  const statusText = rawStatus.replace(/^[^\p{L}]+/u, '').trim();
  return {
    name,
    target,
    transport,
    origin: name.startsWith('claude.ai ') ? 'claude.ai' : name.startsWith('plugin:') ? 'plugin' : 'local',
    health: healthOf(statusText),
    statusText,
    npmPackage: transport === 'stdio' ? npmPackageOf(target) : null,
  };
}

function healthOf(statusText: string): McpHealth {
  if (/^connected$/i.test(statusText)) return 'connected';
  if (/auth/i.test(statusText)) return 'needs-auth';
  if (/fail|error|disconnect|timed? ?out/i.test(statusText)) return 'failed';
  return 'unknown';
}

function npmPackageOf(command: string): string | null {
  const words = command.split(/\s+/);
  const start = words[0] === 'npx' || words[0] === 'bunx' ? 1 : words[0] === 'pnpm' && words[1] === 'dlx' ? 2 : -1;
  if (start < 0) return null;
  return words.slice(start).find((word) => !word.startsWith('-')) ?? null;
}
