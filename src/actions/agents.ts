// The agent and skill matrix: which agents and skills exist where, and how often each was used lately.
import path from 'node:path';
import { installBuiltinSkill, packageSkillNames } from '../builtinSkills.ts';
import type { Action } from '../server.ts';
import type { ActionContext } from './context.ts';
import { refuse, respond } from './respond.ts';

/** As many names as the store holds per kind (src/hiddenAgents.ts). */
const MAX_NAMES = 500;

export function agentActions(ctx: ActionContext): Record<string, Action> {
  return {
    /**
     * Moves one agent or skill of yours into Bulbboard's archive (src/agentRemoval.ts). It takes the id
     * the matrix gave, never a path: the server looks the id up in its own fresh list, and the rules in
     * src/agentOrigin.ts decide. Never for a session: one could be told to by text it read.
     */
    'agents.remove': {
      pageOnly: 'delete agents and skills',
      run: async (body) => {
        const done = await ctx.agentRemover.remove(body.id);
        if (!done.ok) return respond(done);
        const { ok, ...rest } = done;
        return { status: 200, body: { ok, message: `Moved ${done.from} to ${done.archived}.`, ...rest } };
      },
    },
    /** Moves what agents.remove moved back, by the Undo it answered with, while Bulbboard runs. */
    'agents.restore': {
      pageOnly: 'undo deleting agents and skills',
      run: async (body) => {
        const done = await ctx.agentRemover.restore(body.undo);
        if (!done.ok) return respond(done);
        return { status: 200, body: { ok: true, message: `Moved it back to ${done.restored}.`, restored: done.restored } };
      },
    },
    /**
     * Turns off a skill that Bulbboard ships: its name goes into the setting turnedOffSkills, then its folder in
     * ~/.claude/skills moves into the archive (the move is the one agents.remove makes, minus the Undo). The
     * setting comes first, so a setup that runs in between never copies it back; should the move fail, the
     * setting is put back. Review roles cannot be turned off (the reason is in the matrix, per source).
     */
    'agents.turnOff': {
      pageOnly: 'turn off built-in skills',
      run: async (body) => {
        const listed = await ctx.agentRemover.lookup(body.id);
        if (!listed) return refuse('not-found', 'No agent or skill has that id now. Refresh the page and look again.');
        const { builtin } = listed.source;
        if (!builtin) return refuse('forbidden', 'Only a skill that Bulbboard ships can be turned off.');
        if (builtin.state === 'off') return refuse('forbidden', 'It is turned off already.');
        if (!builtin.turnOff.allowed) return refuse('forbidden', builtin.turnOff.reason);
        const name = listed.entry ? path.basename(listed.entry) : '';
        if (!(await packageSkillNames(ctx.projectRoot)).includes(name)) return refuse('forbidden', 'Only a skill that Bulbboard ships can be turned off.');
        const before = ctx.settings.get('turnedOffSkills');
        const saved = await ctx.settings.update({ turnedOffSkills: [...new Set([...before, name])].sort() });
        if (!saved.ok) return refuse('failed', saved.message);
        const moved = await ctx.agentRemover.remove(body.id, 'turn-off');
        if (!moved.ok) {
          await ctx.settings.update({ turnedOffSkills: before }).catch(() => undefined);
          return respond(moved);
        }
        return { status: 200, body: { ok: true, message: `Turned off ${name}. Moved ${moved.from} to ${moved.archived}.`, name, from: moved.from, archived: moved.archived } };
      },
    },
    /**
     * Turns a built-in skill on again: its name leaves turnedOffSkills, then the package's copy goes into
     * ~/.claude/skills, as setup copies it, and never over anything that is there. Should the copy fail, the
     * name goes back into the setting.
     */
    'agents.turnOn': {
      pageOnly: 'turn on built-in skills',
      run: async (body) => {
        const listed = await ctx.agentRemover.lookup(body.id);
        if (!listed) return refuse('not-found', 'No agent or skill has that id now. Refresh the page and look again.');
        if (listed.source.builtin?.state !== 'off' || !listed.entry) return refuse('forbidden', 'It is not turned off.');
        const name = path.basename(listed.entry);
        if (!(await packageSkillNames(ctx.projectRoot)).includes(name)) return refuse('forbidden', 'Bulbboard no longer ships a skill of that name.');
        const before = ctx.settings.get('turnedOffSkills');
        const saved = await ctx.settings.update({ turnedOffSkills: before.filter((n) => n !== name) });
        if (!saved.ok) return refuse('failed', saved.message);
        const copied = await installBuiltinSkill(ctx.projectRoot, ctx.home, name);
        if (!copied.ok) {
          await ctx.settings.update({ turnedOffSkills: before }).catch(() => undefined);
          return refuse(copied.code, copied.message);
        }
        ctx.agentRemover.changed();
        return { status: 200, body: { ok: true, message: `Turned on ${name}: copied it into ~/.claude/skills.`, name } };
      },
    },
    /**
     * Hides names transcripts used and no file defines from the page's Agents section: one by name, or
     * a list by names. The server looks each name up in its own read and refuses the whole call when one
     * has a definition, so a hide never covers a real agent. Only the page's view changes.
     */
    'agents.hide': {
      pageOnly: 'hide agents and skills',
      run: async (body) => {
        const kind = body.kind;
        if (kind !== 'agents' && kind !== 'skills') return refuse('invalid', 'Name agents or skills.');
        const asked = Array.isArray(body.names) ? body.names : typeof body.name === 'string' ? [body.name] : [];
        if (asked.length === 0 || asked.length > MAX_NAMES || !asked.every((n) => typeof n === 'string' && n !== '')) return refuse('invalid', 'Name the agent or skill to hide, or a list of at most 500.');
        let rows;
        try {
          rows = (await ctx.agentMatrix())[kind].rows;
        } catch {
          return refuse('failed', 'Could not read agents and skills.');
        }
        /** A name with a definition in any row is never hidden, whichever row the page meant. */
        const defined = new Set(rows.filter((r) => r.sources.length > 0).map((r) => r.name));
        const undefinedNames = new Set(rows.filter((r) => r.sources.length === 0).map((r) => r.name));
        const names = [...new Set(asked as string[])];
        const one = kind === 'agents' ? 'agent' : 'skill';
        const withDefinition = names.find((n) => defined.has(n));
        if (withDefinition) return refuse('forbidden', `${withDefinition} has a definition on this Mac, so it is not hidden from here.`);
        const missing = names.find((n) => !undefinedNames.has(n));
        if (missing) return refuse('not-found', `No ${one} is called ${missing} now. Refresh the page and look again.`);
        const hidden = await ctx.hiddenAgentNames.hide(kind, names);
        if ('error' in hidden) return refuse('invalid', hidden.error);
        return { status: 200, body: { ok: true, message: hidden.added === 1 ? 'Hidden.' : `${hidden.added} hidden.`, hidden: ctx.hiddenAgentNames.list() } };
      },
    },
    /** Shows hidden names again: one, or every name of the kind when none is named. */
    'agents.unhide': {
      pageOnly: 'show hidden agents and skills',
      run: async (body) => {
        const kind = body.kind;
        if (kind !== 'agents' && kind !== 'skills') return refuse('invalid', 'Name agents or skills.');
        if (body.name !== undefined && (typeof body.name !== 'string' || body.name === '')) return refuse('invalid', 'Name the agent or skill to show.');
        const shown = await ctx.hiddenAgentNames.show(kind, typeof body.name === 'string' ? [body.name] : undefined);
        if (shown === 0) return refuse('not-found', 'Nothing hidden by that name.');
        return { status: 200, body: { ok: true, message: shown === 1 ? 'Shown again.' : `${shown} shown again.`, hidden: ctx.hiddenAgentNames.list() } };
      },
    },
    /**
     * Read-only, so sessions may take it through the CLI. The answer holds names, counts and times, a short
     * plain-text description per row and where each definition is: its path with ~, its origin label, a
     * plugin's marketplace source (a URL without login, query or fragment, see marketSource) and the
     * Claude Code commands that disable or uninstall a plugin, built only from a safe key and a known scope.
     * The page renders all of it escaped. A refresh is cheap (see src/usage.ts).
     */
    'agents.matrix': {
      run: async () => {
        try {
          const matrix = await ctx.agentMatrix();
          // The hidden names are read now, not kept with the scan: hiding one must show at once.
          return { status: 200, body: { ok: true, message: 'Read.', ...matrix, hidden: ctx.hiddenAgentNames.list() } };
        } catch (err) {
          // The reason is the error's code at most: its message names files under ~/.claude.
          const code = err instanceof Error && 'code' in err && typeof err.code === 'string' ? ` (${err.code})` : '';
          return refuse('failed', `Could not read agents and skills${code}.`);
        }
      },
    },
  };
}
