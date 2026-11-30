import headless, { type IBuffer, type IBufferCell, type IBufferLine } from '@xterm/headless';

/** What renderScreen puts after the prompt mark on an input line that shows Claude Code's grey prompt suggestion. */
export const SUGGESTION = '(suggestion)';

/**
 * Plays raw terminal output (cursor moves, colours, screen clears, as `claude logs` prints it) into a
 * headless terminal and returns the text that screen shows. Rules drawn across the whole width are
 * shortened and runs of blank lines become one, so the text reads well in a narrow terminal.
 */
export function renderScreen(raw: string, cols = 240, rows = 60): Promise<string> {
  const term = new headless.Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
  return new Promise((resolve) => {
    term.write(raw, () => {
      const buffer = term.buffer.active;
      const lines = bufferRows(buffer).map((row) => row.text);
      // The faint prompt suggestion in the input field reads like typed text once the colour is gone.
      const suggested = readPrompt(buffer).suggestion;
      if (suggested !== null) lines[suggested] = lines[suggested]!.replace(/^❯\s*/, `❯ ${SUGGESTION} `);
      term.dispose();
      resolve(tidy(lines));
    });
  });
}

/** What the bottom of a session's screen shows, for the check before text is typed into it. */
export type PromptState = 'input' | 'draft' | 'question' | 'unknown';

/** How many lines from the bottom are read, blank runs counted once. */
const TAIL = 12;
/** A rule drawn across the screen: the input field has one above and one below it. */
const RULE = /^─{3,}/;
/** A dialog: a permission prompt ("Do you want to proceed?"), numbered choices, or a yes/no question. */
const DIALOG = /Do you want|❯\s*\d+\.|\(y\/n\)/i;

/**
 * Plays raw `claude logs` output into a headless terminal and reads the bottom of the screen:
 * - "input": the input field (a `❯` line between two rules) holds nothing typed. A prompt suggestion
 *   in it counts as nothing typed: Claude Code 2.1.322 draws it faint (dim), the terminal's cursor on
 *   its first letter, and Enter on a pasted message sends the message, not the suggestion.
 *   `claude logs` replays only the tail of a session's output, and Claude Code redraws only the cells
 *   that change, so after a long turn the field's rules may have been drawn before the tail starts: the
 *   top one, or both (claude-logs.asked-tail.recorded.txt). Without them, the field is the `❯` line the
 *   terminal's cursor rests in (Claude Code parks it there after every redraw), with a blank line above
 *   it (where the rule was) and nothing blank down to the rule below, or down to the blank line where
 *   that rule was.
 * - "draft": the field holds text someone typed and did not send.
 * - "question": no input field, and a dialog shows. Claude Code draws a dialog in place of the field,
 *   so with the field on the screen, "Do you want …" or numbered choices above it are text in a reply
 *   (a worker asking in its report), not a dialog.
 * - "unknown": anything else.
 */
export function promptState(raw: string, cols = 240, rows = 60): Promise<PromptState> {
  const term = new headless.Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
  return new Promise((resolve) => {
    term.write(raw, () => {
      try {
        resolve(readPrompt(term.buffer.active).state);
      } finally {
        term.dispose();
      }
    });
  });
}

/** A screen line, wrapped parts joined, with the buffer lines it was drawn on (from `top` down). */
interface Row {
  text: string;
  lines: IBufferLine[];
  top: number;
}

/** The screen's lines with the ones the terminal wrapped joined, as renderScreen and readPrompt both read them. */
function bufferRows(buffer: IBuffer): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i);
    const text = line?.translateToString(true) ?? '';
    const last = rows[rows.length - 1];
    if (line?.isWrapped && last) {
      last.text += text;
      last.lines.push(line);
    } else rows.push({ text, lines: line ? [line] : [], top: i });
  }
  return rows;
}

/** The state of the input field, and `suggestion`: the index (in bufferRows) of the field's first line when it shows a prompt suggestion. */
function readPrompt(buffer: IBuffer): { state: PromptState; suggestion: number | null } {
  const rows = bufferRows(buffer);
  const indexOf = new Map(rows.map((row, n) => [row, n]));
  const cursor = buffer.baseY + buffer.cursorY;
  const holdsCursor = (row: Row) => row.top <= cursor && cursor < row.top + row.lines.length;
  const kept: Row[] = [];
  for (const row of rows) {
    row.text = row.text.trimEnd();
    if (row.text === '' && (kept.length === 0 || kept[kept.length - 1]!.text === '')) continue;
    kept.push(row);
  }
  while (kept.length > 0 && kept[kept.length - 1]!.text === '') kept.pop();
  const tail = kept.slice(-TAIL);

  // The input field: the last `❯` line right below a rule, down to the next rule (text of several
  // lines, typed or suggested, takes the lines in between). With either rule missing from the replay,
  // only the `❯` line the cursor rests in, below a blank line (or the rule), down to the rule or to the
  // blank line where the rule was, with no blank line in between.
  for (let i = tail.length - 1; i > 0; i--) {
    if (!/^❯(\s|$)/.test(tail[i]!.text)) continue;
    const ruled = RULE.test(tail[i - 1]!.text);
    if (!ruled && tail[i - 1]!.text !== '') continue;
    const below = tail.findIndex((row, j) => j > i && RULE.test(row.text));
    const blank = tail.findIndex((row, j) => j > i && row.text === '');
    const end = below !== -1 ? below : blank !== -1 ? blank : tail.length;
    const field = tail.slice(i, end);
    const whole = ruled && below !== -1;
    if (!whole && !(field.some(holdsCursor) && field.every((row) => row.text !== ''))) continue;
    if (tail.slice(end).some((row) => DIALOG.test(row.text))) return { state: 'question', suggestion: null };
    const texts = field.map((row, k) => fieldText(row, k === 0));
    if (texts.includes('typed')) return { state: 'draft', suggestion: null };
    return { state: 'input', suggestion: texts.includes('suggestion') ? indexOf.get(field[0]!)! : null };
  }
  return { state: tail.some((row) => DIALOG.test(row.text)) ? 'question' : 'unknown', suggestion: null };
}

/**
 * What a line of the field holds: nothing, a prompt suggestion, or typed text. A prompt suggestion is
 * faint: dim, as Claude Code 2.1.322 draws it (claude-logs.suggestion.recorded.txt), or grey. On its
 * first line the first letter may be inverted instead, a cursor drawn in the text. Typed text is neither.
 */
function fieldText(row: Row, first: boolean): 'none' | 'suggestion' | 'typed' {
  const cells: IBufferCell[] = [];
  for (const line of row.lines) {
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      if (cell && cell.getWidth() > 0) cells.push(cell);
    }
  }
  cells.length = withoutChip(cells);
  const prompt = first ? cells.findIndex((c) => c.getChars() === '❯') : -1;
  const shown = cells.slice(prompt + 1).filter((c) => c.getChars().trim() !== '');
  if (shown.length === 0) return 'none';
  const [lead, ...rest] = shown;
  // A lone inverted letter is a one-letter draft under the cursor, not a suggestion.
  const cursor = first && rest.length > 0 && lead!.isInverse() !== 0;
  return !rest.every(faint) || !(faint(lead!) || cursor) ? 'typed' : 'suggestion';
}

/**
 * How many of a field line's cells come before the artifact chip. After the session publishes an Artifact
 * Claude Code draws "· ⧉ <title>" right-aligned on the field's first line, a gap away from anything typed
 * (od -c of a real screen: "❯", spaces, then the chip). It is not text in the field. Blank cells count as
 * a gap from two on, so a typed "· ⧉ x" after a single space stays typed.
 */
function withoutChip(cells: IBufferCell[]): number {
  const box = cells.findLastIndex((c) => c.getChars() === '⧉');
  if (box === -1) return cells.length;
  let dot = box - 1;
  while (dot >= 0 && cells[dot]!.getChars().trim() === '') dot--;
  if (dot < 0 || cells[dot]!.getChars() !== '·') return cells.length;
  let gap = 0;
  while (dot - gap - 1 >= 0 && cells[dot - gap - 1]!.getChars().trim() === '') gap++;
  return gap >= 2 ? dot : cells.length;
}

function faint(cell: IBufferCell): boolean {
  if (cell.isDim() !== 0) return true;
  if (cell.isFgPalette()) return cell.getFgColor() === 8;
  if (!cell.isFgRGB()) return false;
  const rgb = cell.getFgColor();
  const [r, g, b] = [(rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff];
  return r === g && g === b && r <= 160;
}

function tidy(lines: string[]): string {
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.replace(/─{12,}/g, '─'.repeat(12)).trimEnd();
    if (line === '' && (out.length === 0 || out[out.length - 1] === '')) continue;
    out.push(line);
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}
