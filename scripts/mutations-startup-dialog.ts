import { forModule, type Mutation } from './mutation-types.ts';

// A background session stuck on one of Claude Code's startup dialogs (its job file says needs "open this session to
// continue setup"): waiting for you in Calls for you, sessions and wait, refused by send; its job files read
// once per change (JobFiles). Ids start with startup- so `--only startup-` runs these rows alone.
const VIEW = ['test/asked-in-text.test.ts', 'test/background-task.test.ts', 'test/cli-wait.test.ts'];
const PAGE = ['test/e2e/inbox.spec.ts'];

export const STARTUP_DIALOG: Mutation[] = [
  ...forModule('src/macAccess.ts', VIEW, [
    ['startup-needs-text', 'any needs text counts as a startup dialog', 'job.needs?.trim().toLowerCase() === STARTUP_NEEDS', 'job.needs != null'],
    ['startup-ended-job', 'a job that ended still counts as a startup dialog', ' && !(job.state !== null && ENDED.has(job.state));', ';'],
    ['startup-parse-needs', 'the job file is read without its needs', '    needs: str(raw.needs),', '    needs: null,'],
  ]),
  ...forModule('src/macAccess.ts', ['test/mac-access.test.ts'], [
    ['startup-files-always-read', 'every listing parses the job file again', 'cached.mtimeMs !== stamp.mtimeMs || cached.size !== stamp.size', 'true'],
    ['startup-files-time', 'a job file that changed in time alone is not read again', 'cached.mtimeMs !== stamp.mtimeMs || cached.size !== stamp.size', 'cached.size !== stamp.size'],
    ['startup-files-size', 'a job file that changed in size alone is not read again', 'cached.mtimeMs !== stamp.mtimeMs || cached.size !== stamp.size', 'cached.mtimeMs !== stamp.mtimeMs'],
    ['startup-files-forget', 'a job that is gone stays in the cache', '    for (const id of [...this.#cache.keys()]) if (!ids.has(id)) this.#cache.delete(id);\n  }\n}\n\n/**\n * Starts macOS', '  }\n}\n\n/**\n * Starts macOS'],
  ]),
  ...forModule('src/state.ts', VIEW, [
    ['startup-read-stopped', 'the job file of a session listed without a process is not read', "(!s.live || s.activity === 'busy' || ", "(s.live && s.activity === 'busy' || "],
    ['startup-read-no-id', 'a session with no id is looked up in the job files', "s.kind === 'background' && s.id !== null && (!s.live", "s.kind === 'background' && (!s.live"],
    ['startup-interactive', 'an interactive session takes a background job file for a startup dialog', "const needs = s.kind === 'background' && s.id !== null && startupDialog(job) ? job.needs : null;", 'const needs = startupDialog(job) ? job.needs : null;'],
    ['startup-live', 'a session on a startup dialog stays stopped', "s = { ...s, live: true, activity: 'waiting', waitingFor: STARTUP_DIALOG }", "s = { ...s, activity: 'waiting', waitingFor: STARTUP_DIALOG }"],
    ['startup-activity', 'a session on a startup dialog does not wait on you', "s = { ...s, live: true, activity: 'waiting', waitingFor: STARTUP_DIALOG }", "s = { ...s, live: true, waitingFor: STARTUP_DIALOG }"],
    ['startup-dialog-open', 'a session on a startup dialog has no dialog open, so send may type into it', "s = { ...s, live: true, activity: 'waiting', waitingFor: STARTUP_DIALOG }", "s = { ...s, live: true, activity: 'waiting' }"],
    ['startup-view-needs', 'the view does not carry the reason', '    apiError,\n    needs,\n', '    apiError,\n    needs: null,\n'],
    ['startup-api-needs', 'the CLI is not sent the reason', 'needs: s.needs ?? null,', 'needs: null,'],
    ['startup-call-needs', 'Calls for you is not sent the reason', '      ...(s.needs ? { needs: s.needs } : {}),\n', ''],
  ]),
  ...forModule('src/parsers/agents.ts', VIEW, [
    ['startup-refusal-words', 'send refuses a startup dialog without saying what it is', "  [STARTUP_DIALOG]: 'a startup dialog (for example an MCP server to approve)',\n", ''],
  ]),
  ...forModule('bin/bulbboard.mjs', ['test/cli-wait.test.ts'], [
    ['startup-wait-reason', 'wait does not name the reason', 's.needs ? `${w} (${startupNote(w, s)})` : s.waitingFor', 's.waitingFor'],
    ['startup-wait-attach', 'wait does not name the way to its terminal', '`${s.waitingFor}: ${s.needs}; claude attach ${s.id ?? word}`', '`${s.waitingFor}: ${s.needs}`'],
    ['startup-wait-needs', 'wait does not say what Claude Code asks for', '`${s.waitingFor}: ${s.needs}; claude attach ${s.id ?? word}`', '`${s.waitingFor}; claude attach ${s.id ?? word}`'],
  ]),
  ...forModule('public/app.js', PAGE, [
    ['startup-page-line', 'the Inbox line calls a session on a startup dialog "waiting for you"', "n.needs ? `${n.name} is stuck on a startup dialog` : ", ''],
    ['startup-page-title', 'the Inbox detail calls a session on a startup dialog "waiting for you"', "need.needs ? `${need.name} is stuck on a startup dialog` : ", ''],
    ['startup-page-reason', 'the Inbox detail gives no reason', "    need.needs ? h('p', {}, `Claude Code says: ${need.needs}. Answer it in its terminal here, or run claude attach ${need.id} in one.`) : null,\n", ''],
    ['startup-page-attach', 'the Inbox detail leaves out the id for claude attach', 'run claude attach ${need.id} in one.', 'run claude attach in one.'],
    ['startup-page-now-kind', 'the Now strip calls it "waiting for you"', "need.needs ? 'startup' : ", ''],
    ['startup-page-now-words', 'the Now strip says a dialog is open', "startup: { text: 'is stuck on a startup dialog',", "startup: { text: 'has a dialog open',"],
    ['startup-page-now-reason', 'the Now strip gives no reason', '    need.needs ?? null,\n', ''],
  ]),
];
