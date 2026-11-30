// The setup guide: the folders that hold repos, how Claude Code is set up for Bulbboard (npm run
// setup's steps, one item at a time), and finishing or skipping it.
import { access, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { readGuide, writeGuide } from '../guide.ts';
import { REPO_FOLDERS, type StepId, installContext, planInstall, planRemove } from '../install.ts';
import { FOLDER_ADVICE, folderKind, proposeRoots, readFolderRisks, riskNote } from '../macAccess.ts';
import { expandHome } from '../paths.ts';
import type { Action } from '../server.ts';
import { findRepos } from '../sources/repos.ts';
import { TIMING } from '../timing.ts';
import type { ActionContext } from './context.ts';
import { refuse, respond } from './respond.ts';
import { CLI } from '../brand.ts';

const exists = (file: string) => access(file).then(() => true, () => false);

/** What the setup guide's "Connect" step offers, each made of npm run setup's steps. */
const SETUP_ITEMS: Array<{ id: string; label: string; why: string; steps: StepId[] }> = [
  { id: 'statusline', label: 'Plan usage and the pause', why: 'Bulbboard’s status line writes usage readings.', steps: ['statusline'] },
  { id: 'guardrails', label: 'Guardrails in every new session', why: 'CLAUDE.md imports the guardrails you approved.', steps: ['guardrails'] },
  { id: 'skill', label: 'Findings', why: 'Sessions park what they notice outside their task instead of fixing it there.', steps: ['skill', 'claude-md'] },
  { id: 'council', label: 'Council review and analysis', why: 'Every session can ask a council of reviewers to review finished work or analyse a plan first.', steps: ['council-skills'] },
  { id: 'login', label: 'Start at login', why: 'Bulbboard runs whenever you are logged in.', steps: ['runtime', 'login'] },
  { id: 'cli', label: `The ${CLI} command`, why: `${CLI} sessions, wait, read… in your own terminal.`, steps: ['cli'] },
];

export function guideActions(ctx: ActionContext): Record<string, Action> {
  const { settings, paths, home, projectRoot, run, pollers, platform } = ctx;

  async function setupPlan() {
    // The platform layer decides what start at login is here (LaunchAgent, systemd unit, or nothing).
    const machine = { ...(await installContext(projectRoot)), home, platform };
    const install = await planInstall(machine, { login: platform.startAtLogin !== null, statusLine: true, skill: true, cli: true, guardrails: true });
    const remove = await planRemove(machine);
    return SETUP_ITEMS.map((item) => {
      // The runtime step is planned either way (the Mac app uses it), but it is not this item's job where
      // there is no login item to start with it.
      const unavailable = item.id === 'login' && !platform.startAtLogin ? (platform.noStartAtLogin ?? 'Start at login is not available here.') : null;
      const todo = unavailable ? [] : install.filter((s) => item.steps.includes(s.id));
      return {
        id: item.id,
        label: item.label,
        why: item.why,
        detail: todo.map((s) => s.detail).join(' '),
        /** Why this item cannot be set up on this system (the platform's own words), else null. */
        unavailable,
        canApply: todo.some((s) => s.apply),
        canUndo: remove.some((s) => item.steps.includes(s.id) && s.apply),
        todo,
        undo: remove.filter((s) => item.steps.includes(s.id) && s.apply),
      };
    });
  }

  return {
    'guide.finish': {
      pageOnly: 'finish the setup guide',
      run: async (body) => {
        const status = body.skipped === true ? 'skipped' : 'finished';
        // On a first start the guided tour follows, so it is due; run again from Settings, it is not.
        const tour = ctx.guideAuto() && (await readGuide(paths.guide)).tour === null ? 'due' : undefined;
        ctx.setGuide(await writeGuide(paths.guide, tour ? { status, tour } : { status }));
        return respond({ ok: true, message: status === 'skipped' ? 'Skipped. Run it again from Settings.' : 'Set up.', data: { tour: tour ?? null } });
      },
    },
    /** The guided tour was closed (finished, skipped or Esc): it does not start by itself again. */
    'guide.tour': {
      pageOnly: 'finish the guided tour',
      run: async () => {
        ctx.setGuide(await writeGuide(paths.guide, { tour: 'seen' }));
        return respond({ ok: true, message: 'Tour seen. Start it again from Settings.' });
      },
    },
    /** Folders that may hold your clones, with how many repos each holds. Reads folder names only. */
    'guide.folders': {
      pageOnly: 'look for repo folders',
      run: async () => {
        const depth = settings.get('scanDepth');
        const candidates = [...new Set([...settings.roots(), ...REPO_FOLDERS.map((f) => path.join(home, f))])];
        const found = [];
        for (const dir of candidates) {
          if (!(await exists(dir))) continue;
          found.push({ path: dir, repos: (await findRepos([dir], depth)).length, chosen: settings.roots().includes(dir) });
        }
        const risks = await readFolderRisks(found.map((f) => f.path), home, (command, args) => run(command, args, { timeoutMs: TIMING.timeout.gitMs }));
        const folders = found.map((f, i) => ({ ...f, risk: folderKind(risks[i]!) === 'plain' ? null : riskNote(risks[i]!) }));
        // A first start proposes ~/Developer when it exists, else the first three folders holding repos.
        const fromRepoFolders = found.filter((f) => REPO_FOLDERS.some((r) => path.join(home, r) === f.path));
        const proposed = proposeRoots(home, fromRepoFolders.map((f) => f.path), fromRepoFolders.filter((f) => f.repos > 0).slice(0, 3).map((f) => f.path));
        const machine = await installContext(projectRoot);
        return respond({ ok: true, message: `${folders.length} folders found.`, data: { folders, proposed, advice: FOLDER_ADVICE, gitName: machine.gitName } });
      },
    },
    'guide.count': {
      pageOnly: 'look for repo folders',
      run: async (body) => {
        const raw = String(body.path ?? '').trim();
        if (!(raw.startsWith('/') || raw === '~' || raw.startsWith('~/')) || raw.length > 400) return refuse('invalid', 'A folder starts with / or ~/.');
        const dir = expandHome(raw);
        if (!(await exists(dir))) return refuse('not-found', 'No such folder.');
        const repos = (await findRepos([dir], settings.get('scanDepth'))).length;
        const [risk] = await readFolderRisks([dir], home, (command, args) => run(command, args, { timeoutMs: TIMING.timeout.gitMs }));
        return respond({ ok: true, message: `${repos} repos.`, data: { path: dir, repos, risk: folderKind(risk!) === 'plain' ? null : riskNote(risk!) } });
      },
    },
    'setup.plan': {
      pageOnly: 'change how Claude Code is set up',
      run: async () => {
        const items = (await setupPlan()).map(({ todo: _todo, undo: _undo, ...item }) => item);
        return respond({ ok: true, message: 'Planned.', data: { items } });
      },
    },
    /** Applies one item; refused when the plan changed since the page showed it. */
    'setup.apply': {
      pageOnly: 'change how Claude Code is set up',
      run: async (body) => {
        const item = (await setupPlan()).find((i) => i.id === body.id);
        if (!item) return refuse('not-found', 'No such setup item.');
        if (item.detail !== body.detail) return refuse('busy', 'Something changed since the page showed this. Look at the new plan and try again.');
        if (!item.canApply) return respond({ ok: true, message: 'Already set.' });
        for (const step of item.todo) if (step.apply) await step.apply();
        await appendFile(paths.changes, `${new Date().toISOString()} applied ${item.id}: ${item.detail}\n`, { mode: 0o600 });
        void pollers.setup.refresh();
        return respond({ ok: true, message: 'Done.' });
      },
    },
    'setup.undo': {
      pageOnly: 'change how Claude Code is set up',
      run: async (body) => {
        const item = (await setupPlan()).find((i) => i.id === body.id);
        if (!item) return refuse('not-found', 'No such setup item.');
        if (item.undo.length === 0) return respond({ ok: true, message: 'Nothing of Bulbboard’s to take back.' });
        for (const step of item.undo) await step.apply!();
        await appendFile(paths.changes, `${new Date().toISOString()} undid ${item.id}: ${item.undo.map((s) => s.detail).join(' ')}\n`, { mode: 0o600 });
        void pollers.setup.refresh();
        return respond({ ok: true, message: 'Taken back.' });
      },
    },
  };
}
