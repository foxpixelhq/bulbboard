// What the anchor (src/anchor.ts) and the handoff file are made of: the register, the board, the sessions,
// what waits on the person and the person's own words from the orchestrator's transcript, gathered from
// Bulbboard's own records. Nothing here asks a model.
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { type AnchorInput, type AnchorTask, type AnchorWorker, readOperatorMessages, renderAnchor } from './anchor.ts';
import type { Decision } from './decisions.ts';
import { untrusted } from './fence.ts';
import type { Session } from './parsers/agents.ts';
import type { DashboardState, Need, NeedWeight, SessionView, WeighedNeed } from './state.ts';
import { type ScrubSink, scrubFor } from './scrub.ts';
import { writeAtomically } from './store.ts';
import { SESSION_ID, workerLamp } from './tasks.ts';
import { projectFolder } from './transcripts.ts';

/** A handoff file this recent is named in the anchor, as one with more detail. */
const RECENT_NOTE_MS = 24 * 3_600_000;
/** The person's latest messages in the handoff file, against five in the anchor. */
const NOTE_RECENT = 20;
/** Handoff files hold the person's own words, so they are not kept for good: older than this go ... */
export const NOTE_KEEP_DAYS = 30;
/** ... except the newest few, which always stay. */
export const NOTE_KEEP_NEWEST = 5;
const NOTE_NAME = /^\d{8}T\d{6}Z\.md$/;

export interface BriefingDeps {
  /** The decisions in force, oldest first. */
  decisions: () => Decision[];
  /** The decisions that moved to history by age lately, newest first (the anchor says what the age-out took). */
  agedDecisions: () => Decision[];
  /** The page's state: Calls for you and the board. */
  dashboard: () => Promise<DashboardState>;
  sessions: () => SessionView[] | null;
  isOrchestrator: (s: Session) => boolean;
  /** The orchestrator's folder: its transcripts live under the one Claude Code names after it. */
  orchestratorDir: string;
  /** Claude Code's ~/.claude/projects. */
  projectsDir: string;
  reviewsDir: string;
  /** Where handoff files are written. */
  noteDir: string;
  operator: () => string;
  cli: () => string;
  now?: () => number;
  /** Where the ledger of removed secrets is told about what the scrubber cut from the person's words. */
  onScrub?: ScrubSink;
}

const LAMP_WORDS: Record<string, string> = {
  busy: 'working',
  waiting: 'waiting on you',
  limited: 'at the plan limit',
  idle: 'idle',
  others: 'waiting on others',
  stopped: 'stopped',
  unknown: 'unknown',
  off: 'off',
};

/** What waits on the person, as one line in words. Task titles are left out: a worker may have written them. */
export function needLine(n: Need, operator: string): string | null {
  switch (n.kind) {
    case 'waiting':
      return `${untrusted(n.name)}${n.task ? ` (${untrusted(n.task.id)})` : ''} ${n.fresh ? 'has not got its task yet' : n.asked && n.question ? `asked ${operator} a question you passed on: "${untrusted(n.question)}"; ${operator} answers it` : n.asked ? 'asked a question in its reply: read it, answer with send' : 'waits on a dialog or a permission prompt: only the user answers it'}`;
    case 'paused':
      return `new work is paused at ${Math.round(n.usedPercent)}% plan usage: only ${operator} resumes`;
    case 'limit-continue':
      return `${untrusted(n.name)} stands at the plan limit, reset passed long ago: Bulbboard did not send "continue" by itself`;
    case 'handoff-overdue':
      return 'you were asked to hand off to a fresh orchestrator and have not yet';
    case 'outlived':
      return `you started before ${operator} logged in again, so pgrep and copy and paste fail in you: only ${operator} restarts you, on the page`;
    case 'queued':
      return `starts waiting for room: ${n.names.map(untrusted).join(', ')} (${untrusted(n.why)})`;
    case 'findings':
      return `${n.count} new finding${n.count === 1 ? '' : 's'} in Agent notes: triage ${n.count === 1 ? 'it' : 'them'} when you are idle`;
    case 'task-proposals':
      return `${n.count} task proposal${n.count === 1 ? '' : 's'} wait${n.count === 1 ? 's' : ''} for ${operator} to accept or drop (tasks accept / tasks drop), newest ${untrusted(n.newest.id)}${n.newest.by ? ` by ${untrusted(n.newest.by)}` : ''}: ${untrusted(n.newest.title)}`;
    case 'module':
      return `${untrusted(n.moduleName)}: ${untrusted(n.title)}, for ${operator}`;
    case 'guardrails':
      return `${n.count} guardrail${n.count === 1 ? '' : 's'} to approve on the page`;
    case 'review-rejected':
      return `${n.count} finished review${n.count === 1 ? '' : 's'} reject${n.count === 1 ? 's' : ''} something (changes required, blocked or a MUST), newest ${untrusted(n.newest.id)}: ${untrusted(n.newest.title)}`;
    case 'checkup':
      return `Claude Code ${untrusted(n.version ?? '')} changed something Bulbboard reads: ${n.failed.map(untrusted).join('; ')}`.replace(/\s+/g, ' ');
    case 'mcp':
      return `MCP server ${untrusted(n.name)} is ${untrusted(n.health)}`;
    case 'cleanup':
      return `the first session cleanup waits for ${operator}'s OK (${n.count} sessions)`;
    case 'archive-prune':
      return `deleting old folders of the session archive waits for ${operator}'s OK (${n.folders} folder${n.folders === 1 ? '' : 's'})`;
    default:
      return n.kind;
  }
}

/**
 * What the anchor says waits on the person: the blocking needs first, then the informational ones, each marked as
 * such, so the orchestrator never reads a notice as a hold-up. The weight is the state's own (needWeight).
 */
export function needLines(needs: WeighedNeed[], operator: string): string[] {
  const lines = (weight: NeedWeight) => needs.filter((n) => n.weight === weight).map((n) => needLine(n, operator)).filter((l): l is string => l !== null);
  return [...lines('blocking'), ...lines('informational').map((l) => `for information, nothing waits on it: ${l}`)];
}

/** Where the orchestrator's transcript is: the session Claude Code started it with, else the newest in its folder. */
async function transcriptsOf(deps: BriefingDeps, sessionId: string | null): Promise<string[]> {
  const folder = path.join(deps.projectsDir, projectFolder(deps.orchestratorDir));
  const files: string[] = [];
  if (sessionId && SESSION_ID.test(sessionId)) files.push(path.join(folder, `${sessionId}.jsonl`));
  try {
    const others = await Promise.all(
      (await readdir(folder))
        .filter((f) => f.endsWith('.jsonl'))
        .map(async (f) => ({ file: path.join(folder, f), at: (await stat(path.join(folder, f))).mtimeMs })),
    );
    files.push(...others.sort((a, b) => b.at - a.at).map((o) => o.file).filter((f) => !files.includes(f)));
  } catch {
    // No folder yet: a first start.
  }
  return files;
}

/** The newest handoff file, when it is recent enough to be worth reading. */
export async function recentNote(dir: string, now: number): Promise<string | null> {
  try {
    const names = (await readdir(dir)).filter((f) => f.endsWith('.md')).sort();
    const last = names.at(-1);
    if (!last) return null;
    return now - (await stat(path.join(dir, last))).mtimeMs <= RECENT_NOTE_MS ? path.join(dir, last) : null;
  } catch {
    return null;
  }
}

/** Everything the anchor and the handoff file say. `sessionId`: the orchestrator session that asks, as a hook tells it. */
export async function collectBriefing(deps: BriefingDeps, options: { sessionId?: string | null; full?: boolean } = {}): Promise<AnchorInput> {
  const now = deps.now?.() ?? Date.now();
  const operator = deps.operator();
  const state = await deps.dashboard();
  const sessions = deps.sessions() ?? [];
  const orchestrator = sessions.filter((s) => deps.isOrchestrator(s) && s.live).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0] ?? null;

  const tasks: AnchorTask[] = state.tasks.items.map((t) => ({
    id: t.id,
    title: t.title,
    note: t.note,
    state: t.state,
    worker: t.worker,
    model: t.model,
    effort: t.effort,
    branch: t.branch,
    repo: t.repo?.name ?? null,
    lamp: t.session,
    addedBy: t.addedBy,
    finishedAt: t.finishedAt,
    release: t.release,
    reported: t.outcome?.state === 'reported',
  }));

  const workers: AnchorWorker[] = sessions
    .filter((s) => s.kind === 'background' && s.live && !deps.isOrchestrator(s) && !s.cwd.startsWith(deps.reviewsDir))
    .map((s) => ({
      name: s.name ?? s.sessionId.slice(0, 8),
      id: s.id ?? null,
      model: s.context?.model ?? null,
      effort: s.context?.effort ?? null,
      state: s.asked && s.askedTo === 'orchestrator' ? 'waiting on you, the orchestrator: answer it with send, or pass it on with ask-person' : (LAMP_WORDS[workerLamp(s)] ?? 'unknown'),
    }));

  // The person's words: this orchestrator session's transcript, and when it has none yet (a fresh one), the newest earlier one.
  let first: string | null = null;
  let recent: string[] = [];
  for (const file of await transcriptsOf(deps, options.sessionId ?? orchestrator?.sessionId ?? null)) {
    const read = await readOperatorMessages(file, options.full ? { recent: NOTE_RECENT } : {});
    if (read.first !== null) {
      // What the person typed may hold a secret; the anchor and the handoff file (written to disk) do not repeat it.
      const clean = (text: string) => scrubFor(text, 'the anchor', deps.onScrub);
      first = clean(read.first);
      recent = read.recent.map(clean);
      break;
    }
  }

  return {
    at: now,
    operator,
    cli: deps.cli(),
    decisions: deps.decisions(),
    aged: deps.agedDecisions(),
    needs: needLines(state.needsYou, operator),
    tasks,
    workers,
    first,
    recent,
    handoffFile: options.full ? null : await recentNote(deps.noteDir, now),
  };
}

/** The anchor, in its budget. */
export async function anchorFor(deps: BriefingDeps, sessionId: string | null): Promise<string> {
  return renderAnchor(await collectBriefing(deps, { sessionId }));
}

/**
 * Removes handoff files older than NOTE_KEEP_DAYS, always keeping the NOTE_KEEP_NEWEST newest and `keep` (the one just
 * written). Only files named as Bulbboard names them are touched. Failing to remove one is not an error.
 */
export async function pruneHandoffNotes(dir: string, now: number, keep?: string): Promise<string[]> {
  const removed: string[] = [];
  try {
    const names = (await readdir(dir)).filter((f) => NOTE_NAME.test(f)).sort();
    for (const name of names.slice(0, Math.max(0, names.length - NOTE_KEEP_NEWEST))) {
      const file = path.join(dir, name);
      if (file === keep) continue;
      try {
        if (now - (await stat(file)).mtimeMs <= NOTE_KEEP_DAYS * 86_400_000) continue;
        await rm(file);
        removed.push(name);
      } catch {
        // Left for the next handoff.
      }
    }
  } catch {
    // No folder.
  }
  return removed;
}

/**
 * The handoff file: `<time>.md` in the handoff folder, from what Bulbboard knows, with no tight budget.
 * Returns its path, or null when it could not be written (a handoff goes on without it).
 */
export async function writeHandoffNote(deps: BriefingDeps): Promise<string | null> {
  try {
    const now = deps.now?.() ?? Date.now();
    const input = await collectBriefing(deps, { full: true });
    const stamp = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');
    const file = path.join(deps.noteDir, `${stamp}.md`);
    const text = [
      '# Bulbboard handoff note',
      '',
      `Written by Bulbboard at ${new Date(now).toISOString()} from its own records, not by a model: ${input.operator}'s decisions, the task board, the sessions, what waits on ${input.operator}.`,
      'A note the previous orchestrator wrote in its memory comes after this and only adds to it.',
      '',
      renderAnchor(input, { budget: null }),
      '',
    ].join('\n');
    await mkdir(deps.noteDir, { recursive: true, mode: 0o700 });
    await writeAtomically(file, text);
    await pruneHandoffNotes(deps.noteDir, now, file);
    return file;
  } catch {
    return null;
  }
}
