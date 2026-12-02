// Actions for when macOS or Claude Code gets in the way: Files and Folders access, and the checkup
// of what Bulbboard reads from Claude Code.
import { openNotificationsPane, openSettingsPane } from '../launch.ts';
import { FOLDER_ADVICE, NO_FULL_DISK_ACCESS, folderKind, folderRisk, riskNote } from '../macAccess.ts';
import type { Action } from '../server.ts';
import { type ActionContext, helpers } from './context.ts';
import { refuse, respond } from './respond.ts';
import { personWords } from './decisions.ts';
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
  const { Operator, taskAuthor, notYet } = helpers(ctx);
  const tilde = (p: string) => (p.startsWith(`${home}/`) ? `~/${p.slice(home.length + 1)}` : p);
  return {
    /**
     * Health's I have seen it, or the person's yes in the chat: what Claude Code loads now becomes what the person saw
     * (src/configWatch.ts), and held workers may be resumed again. From the page; or from the orchestrator with the
     * person's yes to its message that showed the change (`bulbboard config ack --reply ... --shown ...`), checked as a
     * decision's reply is (personWords, replyProof): `--shown` is whole sentences of the orchestrator's last message
     * before the person's reply, which is a plain yes and their first message after it; that message, written after the
     * change last changed, names every line of it word for word (ConfigWatch.acknowledgeChat). A line names a file and
     * whether it changed, was added or was removed, not what changed in it: the yes vouches for the files, and what
     * changed in them is on Health; the answer says so. A worker, or the CLI outside any session, never acknowledges a
     * change for the person.
     */
    'config.acknowledge': {
      run: async (body, caller) => {
        if (!ctx.configWatch) return refuse('invalid', "Bulbboard does not watch Claude Code's configuration here.");
        const seen = (lines: number, how: string, after = '') =>
          respond({ ok: true, message: lines > 0 ? `Seen${how}: ${lines} ${lines === 1 ? 'change' : 'changes'}. Held workers can be resumed again.${after}` : 'Nothing was waiting; what is there now counts as seen.' });
        if (caller.fromPage) return seen(await ctx.configWatch.acknowledge({ how: 'page' }), '');
        const by = taskAuthor(caller);
        if (!by) return notYet(caller);
        const { replyProof, whyNot, you } = personWords(ctx);
        if (by.kind !== 'orchestrator') {
          return refuse('forbidden', `Only ${you()} acknowledges a change of Claude Code's configuration: on Health, or by their yes in the chat, which the orchestrator relays. A worker never does.`);
        }
        const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
        const [reply, shown] = [text(body.reply), text(body.shown)];
        const wait = `Nothing changed: workers still wait until ${you()} acknowledges it on Health or says yes in the chat.`;
        if (reply === '' || shown === '') {
          return refuse('invalid', `Not acknowledged: show ${you()} each line of the change, then give their reply with --reply and your message that showed it with --shown. ${wait}`);
        }
        const found = await replyProof(reply, shown);
        if (!found.found) return refuse('invalid', `Not acknowledged: ${whyNot(found.why, true)}. ${wait}`);
        const utc = (at: number) => `${new Date(at).toISOString().slice(11, 16)} UTC`;
        // The yes is about this change only when typed after it was found, to a message that named every line of it,
        // looked for in the message Bulbboard found (ConfigWatch.acknowledgeChat), never in --shown.
        const acked = await ctx.configWatch.acknowledgeChat(reply, found);
        if (typeof acked !== 'number') {
          const why =
            'before' in acked
              ? `the message ${you()} answered ${found.saidAt === null ? 'has no time in your transcript' : `was written at ${utc(found.saidAt)}`}, and the change last changed at ${utc(acked.before)}, so it may show an earlier version; show ${you()} the change again and relay their yes to that`
              : `your message that ${you()} answered does not name ${acked.missing.length === 1 ? 'this line' : 'these lines'} of the change word for word, so the yes may be about something else: ${acked.missing.join('; ')}`;
          return refuse('invalid', `Not acknowledged: ${why}. ${wait}`);
        }
        // Their yes vouches for the files the message named, not for what changed in them: that is on Health.
        return seen(acked, ` on ${you()}'s yes typed at ${utc(found.at)} (Health lists it with it)`, ` Their yes vouches for the files your message named; what changed in each is on Health, under What changed.`);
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
