/** The model names that mean Fable: the alias, or a full id such as claude-fable-5-2. */
export const isFable = (model: string | null | undefined): boolean => /fable/i.test(model ?? '');

/**
 * `subscriptionType` of `claude auth status --json` (src/setup.ts, AuthStatus.plan) for a Pro login. Pro pays
 * for Fable in usage credits from the first request (support.claude.com article 15424964); Max, Ultra and
 * team seats have a share of the weekly limit for it. Any other value, or none read, says nothing.
 */
export const isProPlan = (plan: string | null | undefined): boolean => plan?.trim().toLowerCase() === 'pro';

/**
 * What to tell whoever starts a session on Fable, or switches one to it, on a Pro login, or null when
 * nothing applies. In a background session Claude Code asks for the consent first and holds the question
 * for `dialogExpiry` (5 minutes by default): unanswered, it ends the turn without sending the request
 * (docs: model-config, "Fable and usage credits").
 */
export function fableCreditsNote(model: string | null | undefined, plan: string | null | undefined): string | null {
  if (!isFable(model) || !isProPlan(plan)) return null;
  return (
    'Warning: on a Pro plan Fable runs on usage credits from the first request. Claude Code can ask for your consent ' +
    'in the session; in a background session it holds the question for 5 minutes (dialogExpiry) and, unanswered, ends the turn ' +
    'without sending the request. Answer it in the session’s terminal, or use another model.'
  );
}
