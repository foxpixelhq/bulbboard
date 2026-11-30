// The plan limit: continue a session whose limit reset long ago, and resume work paused at the usage line.
import { saveResume } from '../resume.ts';
import type { Action } from '../server.ts';
import type { ActionContext } from './context.ts';
import { refuse, respond } from './respond.ts';

export function limitActions(ctx: ActionContext): Record<string, Action> {
  const { limitContinue, paths, pause } = ctx;
  return {
    /** Continue in Calls for you: "continue" to a session whose plan limit reset too long ago to continue by itself. */
    'limits.continue': {
      pageOnly: 'continue sessions after a plan limit reset long ago',
      run: async (body) => {
        if (typeof body.id !== 'string' || !body.id) return refuse('invalid', 'id is the session to continue.');
        return respond(await limitContinue.continueNow(body.id));
      },
    },
    'limits.resume': {
      pageOnly: 'resume paused work',
      run: async () => {
        const now = pause();
        if (!now.paused) return respond({ ok: true, message: 'Nothing is paused.' });
        ctx.setResumedUntil(now.resetsAt);
        await saveResume(paths.resume, now.resetsAt).catch((err) => console.error('Could not save the resume time:', err));
        return respond({ ok: true, message: 'Resumed until this usage window resets.' });
      },
    },
  };
}
