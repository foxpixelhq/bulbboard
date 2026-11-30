// Actions for when macOS or Claude Code gets in the way: Files and Folders access, and the checkup
// of what Bulbboard reads from Claude Code.
import { openNotificationsPane, openSettingsPane } from '../launch.ts';
import { FOLDER_ADVICE, NO_FULL_DISK_ACCESS, folderKind, folderRisk, riskNote } from '../macAccess.ts';
import type { Action } from '../server.ts';
import { type ActionContext, helpers } from './context.ts';
import { refuse, respond } from './respond.ts';
import { wslLines } from '../wsl.ts';
import { modsLines } from '../mods.ts';

/**
 * The last line of the checkup's output: the checkup only reads flags and output formats, it does not
 * prove a review session still sees no CLAUDE.md. That proof is a live check the person runs on
 * purpose (scripts/check-review-isolation.ts, docs/review.md); the checkup never starts it.
 */
export const ISOLATION_HINT =
  'HINT  After a Claude Code update, also run `npm run check:review-isolation` yourself: it starts one small review on haiku and proves it sees no CLAUDE.md, AGENTS.md or memory. It needs CLAUDE_CODE_OAUTH_TOKEN and uses a little plan usage, so the checkup does not run it.';

export function healthActions(ctx: ActionContext): Record<string, Action> {
  const { control, folderAccess, sessions, pollers, home, nameOf } = ctx;
  const { Operator } = helpers(ctx);
  const tilde = (p: string) => (p.startsWith(`${home}/`) ? `~/${p.slice(home.length + 1)}` : p);
  return {
    /**
     * Health's I have seen it: what Claude Code loads now becomes what the person saw (src/configWatch.ts), and held
     * workers may be resumed again. The page only: a session must not acknowledge a change for the person.
     */
    'config.acknowledge': {
      pageOnly: "acknowledge a change of Claude Code's configuration",
      run: async () => {
        if (!ctx.configWatch) return refuse('invalid', "Bulbboard does not watch Claude Code's configuration here.");
        const lines = await ctx.configWatch.acknowledge();
        return respond({ ok: true, message: lines > 0 ? `Seen: ${lines} ${lines === 1 ? 'change' : 'changes'}. Held workers can be resumed again.` : 'Nothing was waiting; what is there now counts as seen.' });
      },
    },
    /** Opens System Settings at Files and Folders, the one fixed pane; never at Full Disk Access (NO_FULL_DISK_ACCESS). */
    'access.openSettings': {
      pageOnly: 'open System Settings',
      run: async (body) => {
        if (body.pane !== 'files') return refuse('invalid', body.pane === 'full-disk' ? NO_FULL_DISK_ACCESS : 'pane is "files".');
        const problem = await openSettingsPane('files');
        if (problem) return refuse('failed', `Could not open System Settings (${problem}). Open it yourself: Privacy & Security, Files and Folders.`);
        return respond({ ok: true, message: 'System Settings opened at Files and Folders.' });
      },
    },
    /** Opens System Settings at Notifications: the button of Health's tile for a denied Mac app (src/healthTile.ts). Takes no argument. */
    'access.openNotifications': {
      pageOnly: 'open System Settings',
      run: async () => {
        const problem = await openNotificationsPane();
        if (problem) return refuse('failed', `Could not open System Settings (${problem}). Open it yourself: Notifications, Bulbboard.`);
        return respond({ ok: true, message: 'System Settings opened at Notifications.' });
      },
    },
    /**
     * After macOS access is fixed: wakes background sessions whose take-over or wake it refused (a refused
     * start has no conversation to wake: it says to start it again), asks the ones that
     * stopped on "Operation not permitted" to try again, and runs the check after an update again.
     */
    'access.retry': {
      pageOnly: 'retry sessions macOS blocked',
      run: async () => {
        const details: string[] = [];
        const list = sessions() ?? [];
        const live = new Set(list.filter((s) => s.live).map((s) => s.sessionId));
        for (const refused of folderAccess.view().refused) {
          if (refused.sessionId && live.has(refused.sessionId)) {
            details.push(`${refused.name}: its conversation still runs in its terminal; take it over again from Repos.`);
            continue;
          }
          // A refused start never ran and has no conversation: control.wake would refuse it (resumeProblem), as
          // it does for sessions.wake; its reason names the session already. A refused take-over or wake has
          // one and is woken.
          const empty = control.resumeProblem(refused.id, null);
          details.push(empty ?? `${refused.name}: ${(await control.wake(refused.id)).message}`);
        }
        // The same sessions the Calls for you entry names (folderAccessNeed in src/state.ts).
        for (const s of list.filter((x) => x.live && x.accessDenied && x.activity !== 'busy' && folderKind(folderRisk(x.cwd, home)) !== 'plain')) {
          if (s.kind !== 'background' || !s.id) {
            details.push(`${nameOf(s)}: runs in another terminal; tell it there to try again.`);
            continue;
          }
          // It stopped to ask, so it reports waiting: let it through at its input prompt, here only (page-only action).
          const sent = await control.send(
            s.id,
            `[Bulbboard] ${Operator()} fixed macOS access to this folder (Privacy & Security, Files and Folders). Try the step that failed with "Operation not permitted" again.`,
            { atPrompt: true },
          );
          details.push(`${nameOf(s)}: ${sent.ok ? 'asked to try again.' : sent.message}`);
        }
        const probe = await folderAccess.recheck();
        if (probe) details.push(probe.ok ? `A new session starts in ${tilde(probe.folder)} again.` : `A new session still cannot start in ${tilde(probe.folder)}: ${probe.detail}`);
        await folderAccess.refresh();
        void pollers.sessions.refresh();
        return respond({ ok: true, message: details.length ? 'Tried again.' : 'Nothing is blocked any more.', details });
      },
    },
    'checkup.run': {
      run: async () => {
        await pollers.checkup.refresh();
        const report = pollers.checkup.snapshot.data;
        if (!report) return refuse('failed', pollers.checkup.snapshot.error ?? 'The checkup did not run.');
        const failed = report.checks.filter((c) => c.ok === false).length;
        return respond({
          ok: true,
          message: failed ? `Claude Code ${report.version ?? '?'}: ${failed} of ${report.checks.length} surfaces changed.` : `Claude Code ${report.version ?? '?'}: every surface Bulbboard reads is as expected.`,
          details: [
            ...report.checks.map((c) => `${c.ok === null ? '?' : c.ok ? 'ok' : 'CHANGED'}  ${c.surface}: ${c.detail}`),
            ...(report.folders ?? []).map((f) => `WARN  Repo folder ${tilde(f.path)}: ${riskNote(f)}.`),
            ...(report.folders?.length ? [FOLDER_ADVICE] : []),
            ...wslLines(report.wsl),
            ...modsLines(report.mods),
            ISOLATION_HINT,
          ],
        });
      },
    },
  };
}
