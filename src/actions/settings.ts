// The settings dialog: saving settings, start at login, a test notification.
import { disableAll, disabledWords, readLog, stillEnabled } from '../autoMerge.ts';
import { describeReason } from '../log.ts';
import { setStartAtLogin } from '../install.ts';
import { prepareWorkspace } from '../orchestrator.ts';
import { paceMessage } from '../workPace.ts';
import type { Action } from '../server.ts';
import type { ActionContext } from './context.ts';
import { refuse, respond } from './respond.ts';

export function settingActions(ctx: ActionContext): Record<string, Action> {
  const { settings, pollers, paths, home, projectRoot, brief, updateAwake, platform } = ctx;
  return {
    'notify.test': {
      pageOnly: 'send a test notification',
      run: async () => {
        const text = { title: 'Notifications work', message: 'This is how Bulbboard tells you a session is calling (waiting for you).' };
        const notice = await platform.notify({ ...text, plain: text });
        if (!notice.sent) return refuse('invalid', `Nothing was sent: ${notice.why}`);
        return respond({ ok: true, message: `Sent. ${notice.help ?? platform.notifyHelp}`.trim() });
      },
    },
    'settings.update': {
      pageOnly: 'change settings',
      run: async (body) => {
        const before = settings.report().values;
        const result = await settings.update(body);
        if (!result.ok) return refuse(result.code === 'locked' ? 'forbidden' : 'invalid', result.message);
        const after = settings.report().values;
        const changed = (key: keyof typeof after) => JSON.stringify(before[key]) !== JSON.stringify(after[key]);
        if (changed('roots') || changed('scanDepth')) void pollers.repos.refresh();
        if (changed('findingsDir')) void pollers.findings.refresh();
        if (changed('keepAwake')) updateAwake();
        // The hold turned off: a change that waits on Health holds nothing any more (src/configWatch.ts release).
        if (changed('configHold') && after.configHold === 'off') await ctx.configWatch?.release();
        // Push and open pull requests without asking needs gh logged in to github.com: turned on, it says so when it is not.
        const gh = changed('pushBranch') && after.pushBranch === 'on' ? await ctx.ghReady?.() : null;
        // Merge pull requests when CI is green turned off: auto-merge goes off on every pull request Bulbboard turned it on for
        // (src/autoMerge.ts), in the background as at a start, so the save never waits on GitHub; server.log says how it went.
        const merges = changed('autoMerge') && after.autoMerge === 'off' && ctx.autoMerge ? stillEnabled(await readLog(ctx.autoMerge.logFile)).length : 0;
        if (merges > 0 && ctx.autoMerge) {
          const deps = ctx.autoMerge;
          void disableAll(deps, 'setting').then(
            (r) => deps.say?.(disabledWords(r) ?? 'nothing was left to turn off'),
            (err: unknown) => deps.say?.(`turning auto-merge off failed: ${describeReason(err)}`),
          );
        }
        await prepareWorkspace(paths.orchestrator, brief());
        const restart = settings.report().restartNeeded.length > 0;
        const saved = restart ? 'Saved. The port changes when Bulbboard restarts.' : 'Saved.';
        const off = merges > 0 ? `Auto-merge is being turned off on ${merges} pull request${merges === 1 ? '' : 's'}; server.log says how it went.` : null;
        // The level the saved values read as: the page shows it, it never works it out itself.
        return respond({ ok: true, message: [saved, gh, off].filter((s) => s).join(' '), data: { level: settings.report().workPace.level } });
      },
    },
    /** Work pace in the settings: a level sets all its knobs in one update (src/workPace.ts); Custom keeps the values. */
    'settings.pace': {
      pageOnly: 'change Work pace',
      run: async (body) => {
        const level = typeof body.level === 'string' ? body.level : '';
        const result = await settings.applyPace(level);
        if (!result.ok) return refuse('invalid', result.message);
        await prepareWorkspace(paths.orchestrator, brief());
        const pace = settings.report().workPace;
        return respond({ ok: true, message: paceMessage(level, pace), data: { level: pace.level } });
      },
    },
    /** Start at login in the settings: the server's LaunchAgent or systemd unit (src/platform/); nothing starts or stops now. */
    'login.set': {
      pageOnly: 'change whether Bulbboard starts at login',
      run: async (body) => {
        if (typeof body.on !== 'boolean') return refuse('invalid', 'Expected {"on": true} or {"on": false}.');
        return respond(await setStartAtLogin({ home, projectRoot, env: process.env, node: process.execPath, platform }, body.on));
      },
    },
  };
}
