// Every action the server takes (POST /api/actions/<name>), by group. Which of them only the page may
// take is pinned in test/actions.test.ts.
import type { Action } from '../server.ts';
import type { ActionContext } from './context.ts';
import { agentActions } from './agents.ts';
import { anchorActions } from './anchor.ts';
import { autoMergeActions } from './autoMerge.ts';
import { decisionActions } from './decisions.ts';
import { findingActions } from './findings.ts';
import { guideActions } from './guide.ts';
import { handoffActions } from './handoff.ts';
import { healthActions } from './health.ts';
import { ideaActions } from './ideas.ts';
import { guardrailActions } from './guardrails.ts';
import { limitActions } from './limits.ts';
import { moduleActions } from './modules.ts';
import { repoActions } from './repos.ts';
import { reviewActions } from './reviews.ts';
import { sessionActions } from './sessions.ts';
import { settingActions } from './settings.ts';
import { taskActions } from './tasks.ts';
import { terminalActions } from './terminals.ts';
import { trustActions } from './trust.ts';
import { updateActions } from './updates.ts';

export const GROUPS: ReadonlyArray<(ctx: ActionContext) => Record<string, Action>> = [
  sessionActions,
  terminalActions,
  handoffActions,
  healthActions,
  trustActions,
  repoActions,
  findingActions,
  guardrailActions,
  decisionActions,
  anchorActions,
  taskActions,
  autoMergeActions,
  ideaActions,
  reviewActions,
  guideActions,
  settingActions,
  updateActions,
  limitActions,
  agentActions,
  moduleActions,
];

/** The action table; two groups with an action of the same name would be a mistake, so it throws. */
export function actionTable(ctx: ActionContext, groups: ReadonlyArray<(ctx: ActionContext) => Record<string, Action>> = GROUPS): Record<string, Action> {
  const table: Record<string, Action> = {};
  for (const group of groups) {
    for (const [name, action] of Object.entries(group(ctx))) {
      if (Object.hasOwn(table, name)) throw new Error(`Two actions are called ${name}.`);
      table[name] = action;
    }
  }
  return table;
}
