// The setup guide: the folders that hold repos, how Claude Code is set up for Bulbboard (npm run
// setup's steps, one item at a time), and finishing or skipping it.
import { access, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { readGuide, writeGuide } from '../guide.ts';
import { pickFolder } from '../folderPicker.ts';
import { REPO_FOLDERS, type StepId, installContext, ownFindingsDir, planInstall, planRemove } from '../install.ts';
import { FOLDER_ADVICE, folderKind, proposeRoots, readFolderRisks, riskNote } from '../macAccess.ts';
import { appBundle, builtFrom } from '../macApp.ts';
import { prepareWorkspace } from '../orchestrator.ts';
import { DEFAULT_FINDINGS_DIR, expandHome } from '../paths.ts';
import type { Action } from '../server.ts';
import { findRepos } from '../sources/repos.ts';
import { TIMING } from '../timing.ts';
import type { ActionContext } from './context.ts';
import { refuse, respond } from './respond.ts';
import { CLI } from '../brand.ts';

const exists = (file: string) => access(file).then(() => true, () => false);

/**
 * The setup guide's change lists, each item made of `bulbboard setup`'s steps: `step` is the guide step that holds
 * it (connect: Claude Code's own files; start: how Bulbboard starts, the Mac app and the login item).
 */
const SETUP_ITEMS: Array<{ id: string; step: 'connect' | 'start'; label: string; why: string; steps: StepId[] }> = [
  { id: 'statusline', step: 'connect', label: 'Plan usage and the pause', why: 'Shows how much of your plan is used and pauses work before the limit.', steps: ['statusline'] },
  { id: 'guardrails', step: 'connect', label: 'Guardrails in every new session', why: 'Every new session starts with the guardrails you approved.', steps: ['guardrails'] },
  { id: 'skill', step: 'connect', label: 'Findings', why: 'Sessions park what they notice outside their task instead of fixing it there.', steps: ['skill', 'claude-md'] },
  { id: 'council', step: 'connect', label: 'Council review and analysis', why: 'Any session can ask a council to review finished work or analyse a plan first.', steps: ['council-skills'] },
  { id: 'cli', step: 'connect', label: `The ${CLI} command`, why: 'Run Bulbboard from your own terminal.', steps: ['cli'] },
  { id: 'trust', step: 'connect', label: 'Trust for Bulbboard’s own folders', why: 'The orchestrator and reviews start without Claude Code’s trust question.', steps: ['trust'] },
  { id: 'app', step: 'start', label: 'The Mac app', why: 'A window with the page and a lamp on the menu bar, so no browser tab is needed.', steps: ['runtime', 'app'] },
  { id: 'login', step: 'start', label: 'Start at login', why: 'Bulbboard runs whenever you are logged in.', steps: ['runtime', 'login'] },
];

export function guideActions(ctx: ActionContext): Record<string, Action> {
  const { settings, paths, home, projectRoot, run, pollers, platform } = ctx;

  /** The items as `bulbboard setup` would make them now. `inApp`: the page runs in the Mac app, which needs no item for itself. */
  async function setupPlan(inApp = false) {
    // The platform layer decides what start at login is here (LaunchAgent, systemd unit, or nothing).
    const machine = { ...(await installContext(projectRoot)), home, platform };
    const withApp = platform.os === 'darwin' && !inApp;
    const install = await planInstall(machine, { login: platform.startAtLogin !== null, statusLine: true, skill: true, cli: true, guardrails: true, app: withApp, wrapOwnStatusLine: true });
    const remove = await planRemove(machine);
    // runtime.json serves both the Mac app and the login item: one item's undo leaves it while the other still needs it.
    const appBuilt = platform.os === 'darwin' && (await builtFrom(appBundle(home))) !== null;
    const loginOn = remove.some((s) => s.id === 'login');
    const keepsRuntime = (id: string) => (id === 'login' && appBuilt) || (id === 'app' && loginOn);
    return SETUP_ITEMS.filter((item) => item.id !== 'app' || withApp)
      // A power this install does not have (the command of a Homebrew or npm install is on PATH already) is no item at all.
      .filter((item) => {
        const own = install.filter((s) => item.steps.includes(s.id));
        return !(own.length > 0 && own.every((s) => s.hidden));
      })
      .map((item) => {
      const todo = install.filter((s) => item.steps.includes(s.id));
      // What fixes something wrong (an old command that hides the installed one) is not a power to switch off again.
      const fix = todo.find((s) => s.fix && s.apply)?.fix ?? null;
      const undo = fix ? [] : remove.filter((s) => item.steps.includes(s.id) && s.apply && !(s.id === 'runtime' && keepsRuntime(item.id)));
      // The runtime step is planned either way, but it is not this item's job where there is no login item to start
      // with it; an app that cannot be built here says why (no Swift compiler, a run through npx) in its place.
      // One sentence of what is missing, no path and no command: the page draws it as it is (the advice is Health's and the docs').
      const appStep = todo.find((s) => s.id === 'app');
      const appReason =
        item.id === 'app' && !appBuilt && !todo.some((s) => s.id === 'app' && s.apply)
          ? appStep?.detail.startsWith('Skipped:')
            ? 'The Xcode Command Line Tools are not installed, so the app cannot be built here.'
            : 'Bulbboard runs through npx here, so the app cannot be built.'
          : null;
      // The platform's first sentence only: what follows it may name a file or a command (the WSL advice).
      const unavailable = item.id === 'login' && !platform.startAtLogin ? (/^.*?\.(?=\s|$)/.exec(platform.noStartAtLogin ?? '')?.[0] ?? 'Start at login is not available here.') : appReason;
      const steps = unavailable ? [] : todo;
      return {
        id: item.id,
        step: item.step,
        label: item.label,
        why: item.why,
        detail: steps.map((s) => s.detail).join(' '),
        /** Why this item cannot be set up on this system (the platform's own words), else null. */
        unavailable,
        /** The words of the button when the change fixes something that is wrong; null for a power that is switched on. */
        fix,
        canApply: steps.some((s) => s.apply),
        canUndo: undo.length > 0,
        /** What Undo would do, shown before it is pressed. */
        undoDetail: undo.map((s) => s.detail).join(' '),
        todo: steps,
        undo,
      };
    });
  }

  /** The repos a folder holds and what its place means (iCloud, Desktop…), as Add folder shows them. */
  async function countFolder(dir: string) {
    const repos = (await findRepos([dir], settings.get('scanDepth'))).length;
    const [risk] = await readFolderRisks([dir], home, (command, args) => run(command, args, { timeoutMs: TIMING.timeout.gitMs }));
    return { path: dir, repos, risk: folderKind(risk!) === 'plain' ? null : riskNote(risk!) };
  }

  /** One folder window at a time: a second click while it is open is told so. */
  let picking = false;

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
        const found = await countFolder(dir);
        return respond({ ok: true, message: `${found.repos} repos.`, data: found });
      },
    },
    /**
     * Add folder in a browser: macOS's folder window, opened by the server on the same Mac (src/folderPicker.ts).
     * `outcome` is chosen (with the folder's repos, as guide.count answers), cancelled or blocked (with the reason):
     * the page then offers the typed path. Reads folder names only, as guide.count does.
     */
    'folders.choose': {
      pageOnly: 'open the folder window',
      run: async () => {
        if (picking) return refuse('busy', 'The folder window is open already.');
        picking = true;
        try {
          const pick = await pickFolder(platform.os, run);
          if (pick.kind === 'cancelled') return respond({ ok: true, message: 'No folder chosen.', data: { outcome: 'cancelled' } });
          if (pick.kind === 'blocked') return respond({ ok: true, message: `${pick.reason} Type the path instead.`, data: { outcome: 'blocked' } });
          const found = await countFolder(pick.path);
          return respond({ ok: true, message: `${found.repos} repos.`, data: { outcome: 'chosen', ...found } });
        } finally {
          picking = false;
        }
      },
    },
    /**
     * The guide's adopt/own answer for findings another tool left in ~/.claude/findings: own saves a folder of
     * Bulbboard's own as the Findings folder, adopt the default one, so the Inbox shows its files. Only while asked.
     */
    'guide.findings': {
      pageOnly: 'choose the findings folder',
      run: async (body) => {
        const choice = body.choice;
        if (choice !== 'adopt' && choice !== 'own') return refuse('invalid', 'Expected {"choice": "adopt"} or {"choice": "own"}.');
        const offer = ctx.findingsOffer();
        if (!offer) return refuse('not-found', 'There is no findings folder to choose about.');
        const findingsDir = choice === 'own' ? ownFindingsDir(home, process.env) : DEFAULT_FINDINGS_DIR;
        const saved = await settings.update({ findingsDir });
        if (!saved.ok) return refuse(saved.code === 'locked' ? 'forbidden' : 'invalid', saved.message);
        ctx.setGuide(await writeGuide(paths.guide, { findings: choice }));
        await appendFile(paths.changes, `${new Date().toISOString()} findings ${choice}: the Findings folder is ${findingsDir}\n`, { mode: 0o600 });
        void pollers.findings.refresh();
        await prepareWorkspace(paths.orchestrator, ctx.brief());
        return respond({
          ok: true,
          message: choice === 'adopt' ? `Adopted: the Inbox shows the findings in ${offer.dir}.` : `Bulbboard keeps its findings in ${findingsDir} and leaves ${offer.dir} alone.`,
        });
      },
    },
    'setup.plan': {
      pageOnly: 'change how Claude Code is set up',
      run: async (body) => {
        const items = (await setupPlan(body.inApp === true)).map(({ todo: _todo, undo: _undo, ...item }) => item);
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
