// The SessionStart hook that gives the orchestrator its anchor (src/anchor.ts). It is passed to claude
// with --settings, the way Bulbboard already passes a session's env block, so nothing is written to
// ~/.claude/settings.json or to any file of the orchestrator's folder, and only the orchestrator gets it:
// workers and reviews are started without it.
//
// The hook runs `bulbboard anchor --hook`, which prints JSON with the anchor as additionalContext
// (docs/claude-dependencies.md). It must never hold a session back: a time limit here and inside the
// command, and `|| true` so even a node that will not start leaves exit code 0.

/** How long Claude Code waits for the hook, in seconds, before it starts the session without it. */
export const HOOK_TIMEOUT_S = 6;
/** The command's own limit, shorter, so it answers with a line instead of being cut off. */
export const HOOK_DEADLINE_MS = 4500;
/** When it runs: after a compaction, on a fresh start and on a resume. */
export const HOOK_SOURCES = ['compact', 'startup', 'resume'] as const;

/**
 * Whether a hook's input is for a subagent rather than the session itself. From Claude Code 2.1.323 a
 * subagent's compaction also runs the session's post-compaction SessionStart hooks, with `agent_id` and
 * `agent_type` on stdin (the hooks docs, common input); the session's own runs carry no `agent_id`. The
 * anchor and the worker brief are for the session: a subagent (a council seat, an Explore search) gets
 * neither, so `anchor --hook` and `anchor --worker` add nothing for it.
 */
export function forSubagent(input: Record<string, unknown>): boolean {
  return typeof input.agent_id === 'string' && input.agent_id.trim() !== '';
}

export interface HookEntry {
  matcher: string;
  hooks: Array<{ type: 'command'; command: string; timeout: number }>;
}
// A type, not an interface, so it also passes as the plain object --settings is built from.
export type AnchorHookSettings = {
  hooks: { SessionStart: HookEntry[] };
};

/** A path as one word for a shell. */
const quote = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;

/** The command the hook runs: this node, this clone's CLI, `anchor --hook`, and a success exit whatever happens. */
export function anchorHookCommand(node: string, script: string): string {
  return `${quote(node)} ${quote(script)} anchor --hook || true`;
}

/** The `hooks` of the --settings JSON the orchestrator starts and resumes with. */
export function anchorHookSettings(node: string, script: string): AnchorHookSettings {
  const command = anchorHookCommand(node, script);
  return { hooks: { SessionStart: HOOK_SOURCES.map((matcher) => ({ matcher, hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_S }] })) } };
}

/** What a session started in `cwd` gets besides its env: the hook in the orchestrator's folder, nothing anywhere else. */
export function sessionSettingsFor(cwd: string, orchestratorDir: string, node: string, script: string): AnchorHookSettings | undefined {
  return cwd === orchestratorDir ? anchorHookSettings(node, script) : undefined;
}

/** Whether a settings object carries the anchor hook for every source, as the checkup asks. */
export function hasAnchorHook(settings: unknown): { ok: boolean; missing: string[]; command: string | null } {
  const entries = (settings as { hooks?: { SessionStart?: unknown } } | null)?.hooks?.SessionStart;
  const list = Array.isArray(entries) ? (entries as Array<Partial<HookEntry>>) : [];
  const commands = list.flatMap((e) => (e.hooks ?? []).map((h) => ({ matcher: e.matcher, command: h.command, timeout: h.timeout })));
  const mine = commands.filter((c) => typeof c.command === 'string' && /\banchor --hook\b/.test(c.command));
  const missing = HOOK_SOURCES.filter((s) => !mine.some((c) => c.matcher === s && typeof c.timeout === 'number' && c.timeout <= HOOK_TIMEOUT_S));
  return { ok: missing.length === 0, missing: [...missing], command: mine[0]?.command ?? null };
}
