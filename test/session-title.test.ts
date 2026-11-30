// The title Add to plan suggests for a session (src/transcripts.ts, suggestedTitle in src/state.ts): the
// first thing the person asked it, else Claude Code's latest recap of it, one line that fits a task.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { suggestedTitle } from '../src/state.ts';
import { MAX_TITLE } from '../src/tasks.ts';
import { firstPrompt, latestRecap } from '../src/transcripts.ts';

const lines = (...entries: unknown[]) => entries.map((e) => JSON.stringify(e)).join('\n');
const user = (content: unknown, extra: Record<string, unknown> = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });

describe('the title a session suggests', () => {
  it('is the first prompt a person typed: its first line, past Claude Code’s own lines', () => {
    const text = lines(
      { type: 'permission-mode', mode: 'default' },
      user('<local-command-caveat>Caveat: the messages below were generated</local-command-caveat>', { isMeta: true }),
      user('Continue from where you left off.', { isMeta: true }),
      user('<command-name>/clear</command-name>'),
      user('Caveat: something Claude Code says'),
      user([{ type: 'tool_result', content: 'output' }]),
      user('Side chain', { isSidechain: true }),
      user([{ type: 'text', text: '  Make the CSV export faster  \nIt takes a minute.' }]),
      user('A later prompt'),
    );
    assert.equal(firstPrompt(text), 'Make the CSV export faster');
    assert.equal(firstPrompt(lines(user('<command-name>/model</command-name>'))), null, 'no prompt yet');
    assert.equal(firstPrompt('{ broken\n'), null);
  });

  it('is the latest recap when it has no prompt to go on', () => {
    const tail = lines({ type: 'system', subtype: 'away_summary', content: 'Old recap' }, { type: 'assistant' }, { type: 'system', subtype: 'away_summary', content: 'Profiling the export.\nMore.' });
    assert.equal(latestRecap(tail), 'Profiling the export.');
    assert.equal(latestRecap(lines({ type: 'assistant' })), null);
    assert.equal(suggestedTitle(null, 'Profiling the export.'), 'Profiling the export.');
    assert.equal(suggestedTitle('Make it faster', 'Profiling the export.'), 'Make it faster', 'the prompt first');
    assert.equal(suggestedTitle(null, null), null);
  });

  it('fits a task title, cut at a word', () => {
    const long = `Rewrite ${'the payment flow so that it '.repeat(10)}works`;
    const title = suggestedTitle(long, null)!;
    assert.ok(title.length <= MAX_TITLE, `${title.length}`);
    assert.ok(title.endsWith('…'));
    assert.ok(long.startsWith(title.slice(0, -1)), 'a cut of the prompt');
    assert.ok(!/\s…$/.test(title));
  });
});
