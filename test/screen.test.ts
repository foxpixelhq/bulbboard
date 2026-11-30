// renderScreen plays `claude logs` output into a terminal and returns the text. test/roadmap.test.ts
// covers colours and rules; these cases cover the line joining and the blank lines at the end.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderScreen } from '../src/screen.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const ESC = '\x1b';
/** The input line of a screen, wrapped parts joined. */
const inputLine = (text: string) => text.split('\n').findLast((l) => l.startsWith('❯'));

describe('renderScreen', () => {
  it('joins a line the terminal wrapped back into one line', async () => {
    assert.equal(await renderScreen('x'.repeat(30), 10, 5), 'x'.repeat(30));
  });

  it('keeps lines that end with a newline apart', async () => {
    assert.equal(await renderScreen('one\r\ntwo', 10, 5), 'one\ntwo');
  });

  it('leaves no blank lines at the end of the screen', async () => {
    assert.equal(await renderScreen('hi\r\n\r\n\r\n', 40, 10), 'hi');
  });

  // `bulbboard read` shows the text of the screen, where Claude Code's grey prompt suggestion in the input
  // field looks like something typed. It is marked.
  it('marks a real prompt suggestion in the input field (recorded)', async () => {
    const line = inputLine(await renderScreen(fixture('claude-logs.suggestion.recorded.txt')));
    assert.match(line!, /^❯ \(suggestion\) \S/);
  });

  it('marks the suggestion on a screen whose replay starts below the field’s top rule (recorded)', async () => {
    assert.equal(inputLine(await renderScreen(fixture('claude-logs.suggestion-tail.recorded.txt'))), '❯ (suggestion) yes, run it again');
  });

  it('marks a suggestion drawn dim or grey, and leaves typed text and an empty field as they are', async () => {
    const hint = fixture('claude-logs.hint.synthetic.txt');
    const field = `${ESC}[2m❯${ESC}[22m ${ESC}[7md${ESC}[27m${ESC}[2mure, merge the changes and close the task${ESC}[22m`;
    assert.ok(hint.includes(field));
    assert.equal(inputLine(await renderScreen(hint)), '❯ (suggestion) dure, merge the changes and close the task');
    const grey = hint.replace(field, `❯ ${ESC}[38;2;153;153;153msure, merge${ESC}[39m`);
    assert.equal(inputLine(await renderScreen(grey)), '❯ (suggestion) sure, merge');
    const typed = hint.replace(field, '❯ sure, merge');
    assert.equal(inputLine(await renderScreen(typed)), '❯ sure, merge', 'typed text is shown as it is');
    const empty = hint.replace(field, `${ESC}[2m❯${ESC}[22m ${ESC}[7m ${ESC}[27m`);
    assert.equal(inputLine(await renderScreen(empty)), '❯', 'an empty field gets no mark');
  });

  it('marks nothing on the typed form of the recorded tail', async () => {
    const typed = fixture('claude-logs.suggestion-tail.recorded.txt').replace(`${ESC}[2myes, run it again${ESC}[22m`, 'yes, run it again');
    assert.doesNotMatch(inputLine(await renderScreen(typed))!, /suggestion/);
    assert.match(inputLine(await renderScreen(typed))!, /^❯\s+yes, run it again$/);
  });
});
