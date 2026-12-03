// Quoting for the shell commands Bulbboard writes outside the package (the login item, the bulbboard command,
// the status line, the guardrail line): one copy, so every place quotes alike.

/** `p` as it sits inside single quotes in a shell command. */
export const shellInner = (p: string): string => p.replaceAll("'", "'\\''");

/**
 * The words of `text` when it is only single-quoted words separated by one space, as shellInner writes
 * them (`'` inside a word is `'\''`); null for anything else, so a command with other shell syntax in it
 * is never taken for ours.
 */
export function shellWords(text: string): string[] | null {
  const words: string[] = [];
  let i = 0;
  while (i < text.length) {
    let word = '';
    for (;;) {
      if (text[i] !== "'") return null;
      const end = text.indexOf("'", i + 1);
      if (end < 0) return null;
      word += text.slice(i + 1, end);
      i = end + 1;
      if (!text.startsWith("\\''", i)) break;
      word += "'";
      i += 2; // the escaped quote; the quote that opens the word again is read at the top
    }
    words.push(word);
    if (i === text.length) break;
    if (text[i] !== ' ' || i + 1 === text.length) return null;
    i++;
  }
  return words.length > 0 ? words : null;
}
