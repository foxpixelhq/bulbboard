/**
 * Variables a Claude Code session sets for the processes it runs. When Bulbboard itself was started
 * from a Claude Code session, they would make every claude it spawns look like that session's child
 * (and share its messaging socket), so they are removed. Your own CLAUDE_CODE_* settings are kept.
 */
const SESSION_MARKERS = new Set([
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
]);

/**
 * API credentials. Claude Code bills to the API instead of the subscription whenever one of these is
 * set (claude -p always does), so a key exported where Bulbboard runs would move every session it
 * starts off the plan. Sessions started by Bulbboard run on the subscription, so these never reach them.
 */
const API_CREDENTIALS = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);

export function childEnv(env: NodeJS.ProcessEnv = process.env, extra: Record<string, string> = {}): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...env, ...extra })) {
    if (value !== undefined && !SESSION_MARKERS.has(key) && !API_CREDENTIALS.has(key)) clean[key] = value;
  }
  return clean;
}
