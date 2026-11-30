import { ParseError } from './errors.ts';

const COMMAND = 'claude --bg';

export interface BackgroundStart {
  id: string;
  name: string | null;
}

/** Thrown when Claude Code refuses to start in a folder nobody has trusted yet. */
export class UntrustedWorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UntrustedWorkspaceError';
  }
}

// Recorded on Claude Code 2.1.311:
//   backgrounded · b1c2d3e4 · fixture-ada-ready
//     claude attach b1c2d3e4    open in this terminal
// Started without a prompt, the name is followed by a note: "storefront-1 (idle — send a prompt to start)".
const BACKGROUNDED = /backgrounded\s+·\s+([0-9a-f]{6,})(?:\s+·\s+(.+?))?(?:\s+\([^)]*\))?\s*$/m;
const ATTACH_HINT = /claude attach ([0-9a-f]{6,})\b/;

export function parseBackgroundStart(output: string): BackgroundStart {
  const trust = /^Workspace not trusted\..*$/m.exec(output);
  if (trust) throw new UntrustedWorkspaceError(trust[0].trim());

  const line = BACKGROUNDED.exec(output);
  if (line) return { id: line[1]!, name: line[2]?.trim() || null };
  const hint = ATTACH_HINT.exec(output);
  if (hint) return { id: hint[1]!, name: null };
  throw new ParseError(COMMAND, 'no session id in the output');
}
