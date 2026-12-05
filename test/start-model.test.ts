// Which model and effort a start goes out with: what the caller passed (the orchestrator, the CLI)
// always wins over the Model and Effort settings, which only fill in what no one passed.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startChoice, withFableNote } from '../src/actions/sessions.ts';
import { parseAuth } from '../src/setup.ts';

describe('the model and effort of a start', () => {
  it('uses --model and --effort over the Model and Effort settings', () => {
    assert.deepEqual(startChoice({ model: 'haiku', effort: 'low' }, { defaultModel: 'opus', defaultEffort: 'xhigh' }), { model: 'haiku', effort: 'low' });
  });

  it('lets the settings apply only to what was not passed', () => {
    assert.deepEqual(startChoice({}, { defaultModel: 'opus', defaultEffort: 'high' }), { model: 'opus', effort: 'high' });
    assert.deepEqual(startChoice({ model: 'sonnet' }, { defaultModel: 'opus', defaultEffort: 'high' }), { model: 'sonnet', effort: 'high' });
    assert.deepEqual(startChoice({ effort: 'low' }, { defaultModel: 'opus', defaultEffort: 'high' }), { model: 'opus', effort: 'low' });
  });

  it('leaves both to Claude Code when nothing is passed and the settings are empty', () => {
    assert.deepEqual(startChoice({}, { defaultModel: '', defaultEffort: '' }), { model: undefined, effort: undefined });
  });

  // A start with --role design-principal: what was passed, then the Design agent settings, then the general ones.
  const general = { defaultModel: 'sonnet', defaultEffort: 'medium' };
  const designRows: Array<[string, Parameters<typeof startChoice>[0], { model: string; effort: string } | null, { model: string | undefined; effort: string | undefined }]> = [
    ['the Design agent settings over the general ones', {}, { model: 'opus', effort: 'high' }, { model: 'opus', effort: 'high' }],
    ['--model and --effort over the Design agent settings', { model: 'haiku', effort: 'low' }, { model: 'opus', effort: 'high' }, { model: 'haiku', effort: 'low' }],
    ['only the model passed', { model: 'haiku' }, { model: 'opus', effort: 'high' }, { model: 'haiku', effort: 'high' }],
    ['a Design agent setting left empty falls to the general one', {}, { model: '', effort: '' }, { model: 'sonnet', effort: 'medium' }],
    ['no role: the general settings only', {}, null, { model: 'sonnet', effort: 'medium' }],
  ];

  it('puts the Design agent settings between what was passed and the general settings', () => {
    for (const [what, body, role, want] of designRows) assert.deepEqual(startChoice(body, general, role), want, what);
  });
});

// Pro pays for Fable in usage credits from the first request; a background session holds Claude Code's consent
// question for 5 minutes and then ends the turn without work. The plan is `subscriptionType` of `claude auth status --json`.
describe('a start or a model switch on Fable', () => {
  const ok = { ok: true, message: 'Started w1.' } as const;
  const rows: Array<[string, string | undefined, string | null, boolean]> = [
    ['the alias on a Pro login', 'fable', 'pro', true],
    ['a full model id on a Pro login', 'claude-fable-5-2', 'Pro', true],
    ['Fable on Max', 'fable', 'max', false],
    ['Fable on Ultra', 'fable', 'ultra', false],
    ['Fable with the plan not read', 'fable', null, false],
    ['another model on a Pro login', 'opus', 'pro', false],
    ['no model on a Pro login', undefined, 'pro', false],
  ];

  it('warns on a Pro login only, in the message the CLI and the page show', () => {
    for (const [what, model, plan, warns] of rows) {
      const result = withFableNote(ok, model, parseAuth({ code: 0, stdout: JSON.stringify({ loggedIn: true, subscriptionType: plan }), timedOut: false }).plan);
      assert.equal(result.ok && result.message.startsWith('Started w1. Warning: on a Pro plan Fable runs on usage credits from the first request'), warns, what);
      if (!warns) assert.deepEqual(result, ok, what);
    }
    assert.deepEqual(withFableNote({ ok: false, code: 'busy', message: 'No.' }, 'fable', 'pro'), { ok: false, code: 'busy', message: 'No.' }, 'a refused start says nothing more');
  });
});
