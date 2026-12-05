// Whether a decision's quote is the person's own words: `bulbboard decision <text> --quote <words>` from
// the orchestrator confirms itself when the words stand, as they are, in a message the person typed into
// the orchestrator in the last QUOTE_WINDOW_MS. Otherwise it waits for Confirm on the page (src/decisions.ts).
//
// What counts as typed by the person is operatorEntries (src/anchor.ts): never a tool result, a system
// reminder, a sidechain, a compaction summary or text that starts as Bulbboard's does. On top of that,
// here: nothing pasted (Claude Code wraps a paste in <pasted_content>; the person may have pasted a
// worker's report), and nothing Bulbboard typed into the orchestrator itself (TypedLedger below, which
// control.send and the orchestrator's start prompt write to), and no quote that also stands in text a worker
// wrote that Bulbboard keeps (compared on letters alone, so markdown hides nothing). The match is exact
// after folding white space and letter case, on whole sentences, never a question nor right after a
// sentence ending in a negation ("No."): no fuzzy match, letters with marks as they are.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { type OperatorMessage, operatorEntries } from './anchor.ts';
import { isRecord } from './parsers/errors.ts';
import { serial } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';

/** How recent a message must be to confirm a decision. A constant of the code. */
export const QUOTE_WINDOW_MS = 24 * 3_600_000;
/** The shortest quote that confirms by itself, after folding: "yes", "ok" or "yep" never do. */
export const MIN_QUOTE_CHARS = 15;
/** How long the ledger keeps what Bulbboard typed in: past the window, with room for a slow clock. */
const LEDGER_KEEP_MS = 2 * QUOTE_WINDOW_MS;
const LEDGER_MAX = 1000;

/** White space (line breaks, tabs, no-break spaces) and control characters to one space, lower case, NFC. */
export function foldQuote(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\s\x00-\x1f\x7f]+/gu, ' ')
    .trim()
    .toLowerCase();
}

/** Cuts a message where something was pasted, so a pasted part and a match across one are never read. */
const CUT = '\u0000';
/** A paste as Claude Code writes it into the transcript; one never closed runs to the end of the message. */
const PASTED_BLOCK = /<pasted_content\b[^>]*>[\s\S]*?(?:<\/pasted_content\b[^>]*>|$)/gi;
/** The placeholder Claude Code shows for a long paste, should it ever reach a transcript. */
const PASTED_MARK = /\[Pasted text #\d+[^\]]*\]/gi;
/** A line copied from Claude Code's screen, where a quote is drawn with this bar: not typed. */
const COPIED_LINE = /^[ \t]*▎.*$/gm;

/** The parts of a message the person typed, cut at every paste. */
export function typedParts(message: string): string[] {
  return message
    .replace(PASTED_BLOCK, CUT)
    .replace(PASTED_MARK, CUT)
    .replace(COPIED_LINE, CUT)
    .split(CUT)
    .filter((part) => part.trim() !== '');
}

export type QuoteCheck =
  | { found: true; at: number }
  | { found: false; why: 'no-quote' | 'too-short' | 'not-found' | 'worker-text' | 'ledger-unreadable' };

export interface QuoteOptions {
  now: number;
  /** Whether Bulbboard typed this text (folded) into the orchestrator itself. */
  typedByBulbboard?: (folded: string) => boolean;
  /**
   * True while the ledger of what Bulbboard typed in could not be read (TypedLedger.trusted): then no
   * quote confirms, since text Bulbboard typed could pass for the person's.
   */
  ledgerUnreadable?: boolean;
  /**
   * Text a worker or a reviewer wrote that Bulbboard can read (reports, task notes, review reports, the
   * workers' latest replies). A quote found in one may have been pasted from it, and an older Claude Code
   * marks no paste: such a quote never confirms.
   */
  workerText?: () => string[] | Promise<string[]>;
}

/** A word that turns around what follows it: a quote right after a sentence ending in one is no proof. */
const NEGATION = new Set(['nie', 'ani', 'nigdy', 'bez', 'not', 'no', 'never', 'nor', 'without', "don't", 'dont', "doesn't", "won't", "isn't", "aren't", "can't", 'cannot']);
/** A possible end of a sentence: a run of . ! ? … with closing quotes or brackets, then space. */
const SENTENCE_END = /[.!?…]+["'”’»)\]]*\s+/gu;
const END_MARK = /[.!?…]+["'”’»)\]]*$/u;
/** What a new sentence starts with: a capital letter, perhaps after an opening quote or bracket. */
const SENTENCE_START = /^["'„“«(\[]*\p{Lu}/u;
/** Words a full stop follows without ending the sentence ("Mr. Smith", "e.g. Main"), folded and without it. */
const ABBREVIATIONS = new Set(['np', 'tzn', 'tj', 'itd', 'itp', 'wg', 'pkt', 'nr', 'zob', 'por', 'ew', 'ws', 'dot', 'ul', 'dr', 'mgr', 'inż', 'prof', 'godz', 'min', 'tys', 'mln', 'mld', 'etc', 'vs', 'cf', 'mr', 'mrs', 'ms', 'st', 'approx']);

/** Whether a full stop after `word` may end a sentence: not after an abbreviation, a number or one letter. */
function endsSentence(word: string, marks: string): boolean {
  if (marks !== '.') return true;
  const bare = word.toLowerCase().replace(/^[^\p{L}\p{N}]+/u, '');
  return !(ABBREVIATIONS.has(bare) || bare.includes('.') || /^\p{N}+$/u.test(bare) || /^\p{L}$/u.test(bare));
}

/**
 * One line as its sentences. A sentence ends at . ! ? or … followed by space and a capital letter, so
 * "we skip this, i.e. push to main" stays one sentence; a full stop after an abbreviation, a number or a
 * single letter ("np.", "2.", "a.") never ends one. Too few cuts only makes a quote wait for the page.
 */
function sentencesOfLine(line: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (const end of line.matchAll(SENTENCE_END)) {
    const cut = end.index + end[0].length;
    const marks = end[0].replace(/["'”’»)\]\s]+$/u, '');
    const word = line.slice(start, end.index).split(/\s+/).at(-1) ?? '';
    if (!SENTENCE_START.test(line.slice(cut)) || !endsSentence(word, marks)) continue;
    sentences.push(line.slice(start, cut));
    start = cut;
  }
  sentences.push(line.slice(start));
  return sentences;
}

/** A typed part as its sentences, each folded: cut at a sentence's end (sentencesOfLine) and every line break. */
export function sentencesOf(part: string): string[] {
  return part
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .flatMap(sentencesOfLine)
    .map(foldQuote)
    .filter((s) => s !== '');
}

/** A sentence that asks: its end mark has a question mark. */
const asks = (sentence: string) => (sentence.match(END_MARK)?.[0] ?? '').includes('?');
/** A sentence without the . ! or … it ends with; a question keeps its mark. */
const unmarked = (sentence: string) => (asks(sentence) ? sentence : sentence.replace(END_MARK, ''));
const lastWord = (sentence: string) => (sentence.split(' ').at(-1) ?? '').replace(/[^\p{L}\p{N}'’]/gu, '').replace(/’/g, "'");

/**
 * Whether `wanted` is whole sentences of the typed part: it starts where a sentence (or the message) starts
 * and ends where one ends, its last end mark aside. Never a question, and never right after a sentence that
 * ends in a negation ("No. Do it" reads either way).
 */
export function standsAsSentences(part: string, wanted: string): boolean {
  const sentences = sentencesOf(part);
  for (let i = 0; i < sentences.length; i++) {
    let span = '';
    for (let j = i; j < sentences.length; j++) {
      span = j === i ? sentences[j]! : `${span} ${sentences[j]}`;
      if (span !== wanted && unmarked(span) !== wanted) {
        if (unmarked(span).length >= wanted.length) break;
        continue;
      }
      // A sentence ends only before a capital letter, so these look inside one too: "Push to main? no, …"
      // asks, and "No. push to main" turns around what follows "No.".
      if (/[?¿]/u.test(span)) break;
      if (span.split(' ').some((word) => END_MARK.test(word) && NEGATION.has(lastWord(word)))) break;
      if (i > 0 && NEGATION.has(lastWord(sentences[i - 1]!))) break;
      return true;
    }
  }
  return false;
}

/**
 * Text as the screen shows it, roughly: letters and digits only, lower case, one space between words. A
 * worker writes "**nie** pushuj do `main`" and the person copies "nie pushuj do main" from the terminal.
 */
function lettersOf(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The newest message, in the window, whose typed part holds the quote as whole sentences. */
export async function findQuote(quote: string | null, messages: OperatorMessage[], options: QuoteOptions): Promise<QuoteCheck> {
  const wanted = foldQuote(quote ?? '');
  if (wanted === '') return { found: false, why: 'no-quote' };
  if (wanted.length < MIN_QUOTE_CHARS) return { found: false, why: 'too-short' };
  if (options.ledgerUnreadable) return { found: false, why: 'ledger-unreadable' };
  // Compared on letters alone, so markdown, code spans or a list marker in a worker's text hide nothing.
  const letters = lettersOf(wanted);
  if ((await (options.workerText?.() ?? [])).some((text) => lettersOf(text).includes(letters))) return { found: false, why: 'worker-text' };
  const byBulbboard = options.typedByBulbboard ?? (() => false);
  let best: number | null = null;
  for (const m of messages) {
    // A message with no time cannot show it is recent; one from the future is a clock or a forgery.
    if (m.at === null || m.at < options.now - QUOTE_WINDOW_MS || m.at > options.now + 60_000) continue;
    if (best !== null && m.at <= best) continue;
    // A prompt suggestion the person sent is a short reply of theirs, but a model wrote its words: no quote.
    if (m.suggested === true || byBulbboard(foldQuote(m.text))) continue;
    const hit = typedParts(m.text).some((part) => !byBulbboard(foldQuote(part)) && standsAsSentences(part, wanted));
    if (hit) best = m.at;
  }
  return best === null ? { found: false, why: 'not-found' } : { found: true, at: best };
}

/** The person's messages in a transcript, read line by line so a large one never sits in memory whole. */
async function messagesIn(file: string, since: number): Promise<OperatorMessage[]> {
  try {
    if ((await stat(file)).mtimeMs < since) return [];
  } catch {
    return [];
  }
  const lines: string[] = [];
  const input = createReadStream(file, { encoding: 'utf8' });
  try {
    for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) {
      if (line.includes('"human"')) lines.push(line);
    }
  } catch {
    // Gone or unreadable half way: what was read stands.
  } finally {
    input.destroy();
  }
  return operatorEntries(lines.join('\n'));
}

/** findQuote over the orchestrator's transcripts (this session and the ones before it). */
export async function quoteInTranscripts(quote: string | null, files: string[], options: QuoteOptions): Promise<QuoteCheck> {
  // The checks that need no file first; the workers' text is read once, below.
  const first = await findQuote(quote, [], { ...options, workerText: undefined });
  if (first.found || first.why !== 'not-found') return first;
  const messages = (await Promise.all([...new Set(files)].map((f) => messagesIn(f, options.now - QUOTE_WINDOW_MS)))).flat();
  return findQuote(quote, messages, options);
}

// ---------- a reply that accepts a spec ----------

/** The longest reply that accepts a spec: a few words, such as "tak" or "brzmi dobrze, akceptuję". */
export const MAX_REPLY_CHARS = 300;

export type ReplyCheck =
  | { found: true; at: number }
  | { found: false; why: 'no-quote' | 'too-long' | 'ledger-unreadable' | 'asks' | 'negation' | 'condition' | 'not-found' | 'not-first' };

/**
 * Words that make a yes conditional or turn part of it around ("tak, ale zmień punkt 2", "yes if it stays
 * small"): a reply with one is an answer to discuss, never an accept. Lower case, as foldQuote leaves them.
 */
export const CONDITION = new Set([
  'ale', 'lecz', 'jednak', 'tylko', 'jesli', 'jeśli', 'jezeli', 'jeżeli', 'gdyby', 'oprocz', 'oprócz', 'poza', 'chyba', 'warunkiem', 'zamiast', 'natomiast', 'choc', 'choć', 'chociaz', 'chociaż', 'byle',
  'but', 'however', 'only', 'if', 'unless', 'except', 'though', 'although', 'provided', 'instead', 'apart', 'besides',
]);

/**
 * The person's reply to a spec (src/taskSpec.ts), which accepts it in the chat. Only the first message the person
 * typed into the orchestrator after `since` (when this version of the spec was written, in the turn that shows it),
 * in the window, counts, and only when it is the quote, whole. A message typed while the orchestrator was still
 * working (queued) came before the turn that showed the spec ended, so it is not that first message. A message with
 * anything pasted in it, a question, a reply that starts with a negation ("nie", "no") or holds a condition or a
 * contrast ("ale", "but", "if": CONDITION) never accepts. Short replies count ("tak"). Text Bulbboard typed in is
 * never the person's.
 */
export function findReply(quote: string | null, messages: OperatorMessage[], options: { now: number; since: number; typedByBulbboard?: (folded: string) => boolean; ledgerUnreadable?: boolean }): ReplyCheck {
  const wanted = unmarked(foldQuote(quote ?? ''));
  const refused = replyRefusal(wanted, options);
  if (refused) return refused;
  const byBulbboard = options.typedByBulbboard ?? (() => false);
  const after = messages
    .filter((m): m is OperatorMessage & { at: number } => m.at !== null && m.at > options.since && m.at >= options.now - QUOTE_WINDOW_MS && m.at <= options.now + 60_000)
    .filter((m) => !m.queued && !byBulbboard(foldQuote(m.text)))
    .sort((a, b) => a.at - b.at);
  const first = after[0];
  if (!first) return { found: false, why: 'not-found' };
  const parts = typedParts(first.text);
  // Anything pasted cuts the message into parts or shortens it: only a message typed whole counts.
  const whole = parts.length === 1 && parts[0]!.trim() === first.text.trim();
  return whole && unmarked(foldQuote(first.text)) === wanted ? { found: true, at: first.at } : { found: false, why: 'not-first' };
}

/** Why a reply (folded, its last end mark aside) can never accept or confirm anything, whoever typed it; null when it may. */
function replyRefusal(wanted: string, options: { ledgerUnreadable?: boolean }): { found: false; why: Exclude<ReplyCheck, { found: true }>['why'] } | null {
  if (wanted === '') return { found: false, why: 'no-quote' };
  if (wanted.length > MAX_REPLY_CHARS) return { found: false, why: 'too-long' };
  if (/[?¿]/u.test(wanted)) return { found: false, why: 'asks' };
  const words = wanted.split(/[^\p{L}'’]+/u).filter(Boolean);
  if (NEGATION.has(lastWord(words[0] ?? ''))) return { found: false, why: 'negation' };
  if (words.some((w) => CONDITION.has(w))) return { found: false, why: 'condition' };
  if (options.ledgerUnreadable) return { found: false, why: 'ledger-unreadable' };
  return null;
}

/** findReply over the orchestrator's transcripts (this session and the ones before it). */
export async function replyInTranscripts(quote: string | null, files: string[], options: Parameters<typeof findReply>[2]): Promise<ReplyCheck> {
  const first = findReply(quote, [], options);
  if (first.found || first.why !== 'not-found') return first;
  const messages = (await Promise.all([...new Set(files)].map((f) => messagesIn(f, Math.max(options.since, options.now - QUOTE_WINDOW_MS))))).flat();
  return findReply(quote, messages, options);
}

// ---------- a reply that confirms a decision the orchestrator showed ----------

/** In a transcript, in order: a text the orchestrator wrote on the screen, or a message the person typed (operatorEntries). */
export type Said = { kind: 'said'; text: string; at: number | null } | { kind: 'typed'; message: OperatorMessage };

/**
 * What the orchestrator wrote (its text blocks, never a tool call, a tool result or a sidechain) and what the
 * person typed, in the order of the transcript's lines. Everything else (a tool result, a notification, text
 * Bulbboard typed in that it marks as its own) is left out.
 */
export function conversationOf(lines: Iterable<string>): Said[] {
  const said: Said[] = [];
  for (const raw of lines) {
    if (raw.includes('"assistant"')) {
      let entry: unknown;
      try {
        entry = JSON.parse(raw);
      } catch {
        continue;
      }
      // A line of the orchestrator's own, whatever else it holds (a field that says "human", say).
      if (isRecord(entry) && entry.type === 'assistant') {
        if (entry.isSidechain === true || !isRecord(entry.message) || !Array.isArray(entry.message.content)) continue;
        for (const block of entry.message.content) if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') said.push({ kind: 'said', text: block.text, at: typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) || null : null });
        continue;
      }
    }
    if (raw.includes('"human"')) for (const message of operatorEntries(raw)) said.push({ kind: 'typed', message });
  }
  return said;
}

/**
 * `said`: the orchestrator's message the reply answered, as it wrote it, and `saidAt` when it wrote it (null when the
 * transcript does not say), so a caller checks its own words and their time against it.
 */
export type ShownReplyCheck =
  | { found: true; at: number; said: string; saidAt: number | null }
  | { found: false; why: Exclude<ReplyCheck, { found: true }>['why'] | 'not-assent' | 'shown-too-short' | 'not-shown' | 'worker-text' };

/**
 * The words and phrases that say yes to a decision the orchestrator showed. Lower case, as foldQuote leaves them.
 * A reply is a yes (isAssent) when it opens or closes with one and holds at most MAX_ASSENT_EXTRA other words:
 * "tak oba", "ok wdrażaj", "Tag 1.0.7 tak", "teraz wygląda dobrze :)". "Zrób najpierw eksport" is no assent.
 */
export const ASSENTS: readonly string[] = [
  'tak', 'ok', 'okej', 'leć', 'lec', 'leć dalej', 'lec dalej', 'zgoda', 'akceptuję', 'akceptuje', 'yes', 'go',
  'pasuje', 'jasne', 'dobrze', 'dawaj', 'wydawaj', 'wdrażaj', 'wdrazaj',
];
/** How many words besides the assent a yes may hold ("tak wydawaj", "tag 1.0.7 tak"). */
const MAX_ASSENT_EXTRA = 3;
const ASSENT_SET = new Set(ASSENTS);

/**
 * Whether a reply (folded) is an assent (ASSENTS) at its start or end with at most MAX_ASSENT_EXTRA words
 * besides, and no negation among them. A question, "ale", "tylko" or "jeśli" never get here: replyRefusal turns
 * them away first.
 */
export function isAssent(wanted: string): boolean {
  // Marks and emoticons are no words: ":)" and "." fall away with the punctuation round each word.
  const words = wanted.split(/\s+/u).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
  if (words.length === 0 || words.some((w) => NEGATION.has(w))) return false;
  const edge = (size: number) => words.length >= size && (ASSENT_SET.has(words.slice(0, size).join(' ')) || ASSENT_SET.has(words.slice(-size).join(' ')));
  const size = [2, 1].find(edge);
  return size !== undefined && words.length - size <= MAX_ASSENT_EXTRA;
}

/**
 * Whether `letters` (lettersOf the words shown) are whole sentences of a text the orchestrator wrote, compared on
 * letters alone so markdown and a question mark hide nothing: a span that starts and ends where sentences (or
 * lines) do, never right after a sentence that ends in a negation. So "pushujemy do main" is not cut out of "Nie
 * pushujemy do main", nor out of "Nie. Pushujemy do main".
 */
function showsAsSentences(text: string, letters: string): boolean {
  // Bold and code marks out first, so "**Porzucamy** ..." still starts a sentence.
  const sentences = sentencesOf(text.replace(/[*`]+/g, ''));
  for (let i = 0; i < sentences.length; i++) {
    if (i > 0 && NEGATION.has(lastWord(sentences[i - 1]!))) continue;
    let span = '';
    for (let j = i; j < sentences.length; j++) {
      span = lettersOf(`${span} ${sentences[j]}`);
      if (span === letters) return true;
      if (span.length >= letters.length) break;
    }
  }
  return false;
}

/**
 * The person's short reply ("tak") to a message of the orchestrator that showed a decision, which confirms it
 * (src/actions/decisions.ts). `shown` is the orchestrator's own words that put the decision to the person, as it
 * wrote them on the screen; `reply` the person's reply, whole. They count only when `shown` is whole sentences
 * (showsAsSentences) of the orchestrator's last text before the reply, the one the person answered, and `reply`
 * is an assent (ASSENTS) and the person's first message after it: typed whole (nothing pasted), or a prompt
 * suggestion they sent with Enter, not while the orchestrator was still working (queued), in the window, and
 * never text Bulbboard typed in, which is not the person's message at all. So one reply confirms several
 * decisions only when each one's words stand in that one last text. The same refusals as a spec's reply first:
 * no question, no reply that starts with a no, no condition or "but" (findReply). Each transcript is one
 * conversation, so a reply never answers a message of another session.
 */
export function findShownReply(
  reply: string | null,
  shown: string | null,
  conversations: Said[][],
  options: { now: number; typedByBulbboard?: (folded: string) => boolean; ledgerUnreadable?: boolean },
): ShownReplyCheck {
  const wanted = unmarked(foldQuote(reply ?? ''));
  const refused = replyRefusal(wanted, options);
  if (refused) return refused;
  if (!isAssent(wanted)) return { found: false, why: 'not-assent' };
  const letters = lettersOf(shown ?? '');
  if (letters.length < MIN_QUOTE_CHARS) return { found: false, why: 'shown-too-short' };
  const byBulbboard = options.typedByBulbboard ?? (() => false);
  const inWindow = (at: number | null): at is number => at !== null && at >= options.now - QUOTE_WINDOW_MS && at <= options.now + 60_000;
  let best: { at: number; said: string; saidAt: number | null } | null = null;
  let answered = false;
  let waiting = false;
  for (const conversation of conversations) {
    // The orchestrator's latest text since the person's previous message: the one a reply answers.
    let last: { text: string; at: number | null } | null = null;
    let previous: OperatorMessage | null = null;
    for (const item of conversation) {
      if (item.kind === 'said') {
        last = item;
        continue;
      }
      const m = item.message;
      // Text Bulbboard typed in is not the person's message: it neither answers nor ends what was shown.
      if (byBulbboard(foldQuote(m.text))) continue;
      // A queued message comes again as a typed one right after it: still the one typed while the orchestrator worked.
      const queued = m.queued === true || (previous?.queued === true && previous.text === m.text);
      previous = m;
      const answers = last;
      const showed = last !== null && showsAsSentences(last.text, letters);
      last = null;
      if (!showed || !inWindow(m.at)) continue;
      answered = true;
      const parts = typedParts(m.text);
      const whole = parts.length === 1 && parts[0]!.trim() === m.text.trim();
      if (!queued && whole && unmarked(foldQuote(m.text)) === wanted && (best === null || m.at > best.at)) best = { at: m.at, said: answers!.text, saidAt: answers!.at };
    }
    if (last !== null && showsAsSentences(last.text, letters)) waiting = true;
  }
  if (best !== null) return { found: true, ...best };
  return { found: false, why: answered ? 'not-first' : waiting ? 'not-found' : 'not-shown' };
}

/**
 * The orchestrator's text and the person's messages in a transcript written in the window, parsed line by line as
 * it streams. Only the orchestrator's text blocks and the typed messages are kept, and of the orchestrator's texts
 * between two messages only the last (the one a reply answers), so a long transcript costs little memory.
 */
async function conversationIn(file: string, since: number): Promise<Said[]> {
  try {
    if ((await stat(file)).mtimeMs < since) return [];
  } catch {
    return [];
  }
  const said: Said[] = [];
  const input = createReadStream(file, { encoding: 'utf8' });
  try {
    for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) {
      if (!line.includes('"human"') && !line.includes('"assistant"')) continue;
      for (const item of conversationOf([line])) {
        if (item.kind === 'said' && said.at(-1)?.kind === 'said') said[said.length - 1] = item;
        else said.push(item);
      }
    }
  } catch {
    // Gone or unreadable half way: what was read stands.
  } finally {
    input.destroy();
  }
  return said;
}

/**
 * findShownReply over the orchestrator's transcripts (this session and the ones before it), each one conversation,
 * read one after another. Words shown that also stand in text a worker or a reviewer wrote (`workerText`, compared
 * on letters) never confirm: they become the decision, and the orchestrator may have copied them from there.
 */
export async function shownReplyInTranscripts(
  reply: string | null,
  shown: string | null,
  files: string[],
  options: Parameters<typeof findShownReply>[3] & { workerText?: QuoteOptions['workerText'] },
): Promise<ShownReplyCheck> {
  const first = findShownReply(reply, shown, [], options);
  if (first.found || first.why !== 'not-shown') return first;
  const letters = lettersOf(shown ?? '');
  if ((await (options.workerText?.() ?? [])).some((text) => lettersOf(text).includes(letters))) return { found: false, why: 'worker-text' };
  const conversations: Said[][] = [];
  for (const f of new Set(files)) conversations.push(await conversationIn(f, options.now - QUOTE_WINDOW_MS));
  return findShownReply(reply, shown, conversations, options);
}

// ---------- text workers and reviewers wrote, which the person may have pasted ----------

/** How much of the end of a worker's transcript is read for its latest replies. */
const REPLY_TAIL_BYTES = 1024 * 1024;
/** The longest review report read, and how many of the newest reviews. */
const REPORT_MAX_BYTES = 512 * 1024;
const REVIEWS_READ = 50;

/** The end of a file, from its first whole line; '' when it cannot be read. */
async function tailOf(file: string, bytes: number): Promise<string> {
  let handle;
  try {
    handle = await open(file, 'r');
    const size = (await handle.stat()).size;
    const from = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - from);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    return from === 0 ? text : text.slice(text.indexOf('\n') + 1);
  } catch {
    return '';
  } finally {
    await handle?.close();
  }
}

/** The text of every reply in a transcript tail (what a session shows on its screen as its own words). */
export function repliesIn(jsonl: string): string[] {
  const texts: string[] = [];
  for (const raw of jsonl.split('\n')) {
    if (!raw.includes('"assistant"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isRecord(entry) || entry.type !== 'assistant' || !isRecord(entry.message) || !Array.isArray(entry.message.content)) continue;
    for (const block of entry.message.content) if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
  }
  return texts;
}

/** The latest replies of the given transcripts (workers', reviewers'), each written in the window. */
export async function latestReplies(files: string[], since: number): Promise<string[]> {
  const all = await Promise.all(
    [...new Set(files)].map(async (file) => {
      try {
        if ((await stat(file)).mtimeMs < since) return [];
      } catch {
        return [];
      }
      return repliesIn(await tailOf(file, REPLY_TAIL_BYTES));
    }),
  );
  return all.flat();
}

/** The reports of the newest reviews in the reviews folder: report.md and each seat's report. */
export async function reviewReports(dir: string): Promise<string[]> {
  let folders: Array<{ dir: string; at: number }>;
  try {
    const names = await readdir(dir, { withFileTypes: true });
    folders = await Promise.all(
      names.filter((n) => n.isDirectory()).map(async (n) => ({ dir: path.join(dir, n.name), at: (await stat(path.join(dir, n.name)).catch(() => ({ mtimeMs: 0 }))).mtimeMs })),
    );
  } catch {
    return [];
  }
  const texts: string[] = [];
  for (const folder of folders.sort((a, b) => b.at - a.at).slice(0, REVIEWS_READ)) {
    const seats = await readdir(path.join(folder.dir, 'reports')).catch(() => [] as string[]);
    for (const file of [path.join(folder.dir, 'report.md'), ...seats.filter((f) => f.endsWith('.md')).map((f) => path.join(folder.dir, 'reports', f))]) {
      const text = await tailOf(file, REPORT_MAX_BYTES);
      if (text) texts.push(text);
    }
  }
  return texts;
}

const digest = (folded: string) => createHash('sha256').update(folded).digest('hex');

/**
 * Every text Bulbboard typed into the orchestrator (a message sent on the page, its own notices,
 * "continue", the start prompt of a fresh orchestrator), so a quote is never matched in it. Claude Code
 * writes such text into the transcript as typed by a human. Only a hash of the folded text is kept, on
 * disk so a restart of the server does not forget it, for LEDGER_KEEP_MS.
 */
export class TypedLedger {
  #file: string | null;
  #items: Array<{ hash: string; at: number }> = [];
  /** Until when no quote confirms: the file could not be read, so what Bulbboard typed lately is unknown. */
  #untrustedUntil: number | null = null;
  #write: Write;
  #now: () => number;
  #saves = serial();

  private constructor(file: string | null, options: LedgerOptions) {
    this.#file = file;
    this.#write = options.write ?? writeAtomically;
    this.#now = options.now ?? Date.now;
  }

  /**
   * A missing file starts empty; null keeps it in memory only (tests). A file that cannot be read or makes
   * no sense starts empty too, but then no quote confirms for QUOTE_WINDOW_MS (told to `log`), and that is
   * saved at once, so a restart in between does not forget it.
   */
  static async load(file: string | null, options: LedgerOptions = {}): Promise<TypedLedger> {
    const ledger = new TypedLedger(file, options);
    if (file === null) return ledger;
    let problem: string | null = null;
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (!isRecord(parsed) || !Array.isArray(parsed.items)) throw new Error('it holds no list of items');
      ledger.#items = parsed.items.filter(
        (i): i is { hash: string; at: number } => isRecord(i) && typeof i.hash === 'string' && /^[0-9a-f]{64}$/.test(i.hash) && typeof i.at === 'number',
      );
      if (typeof parsed.untrustedUntil === 'number') ledger.#untrustedUntil = parsed.untrustedUntil;
    } catch (err) {
      if (!(isRecord(err) && err.code === 'ENOENT')) problem = err instanceof Error ? err.message : String(err);
    }
    if (problem !== null) {
      ledger.#untrustedUntil = ledger.#now() + QUOTE_WINDOW_MS;
      options.log?.(
        `Could not read ${file} (${problem}): no quote confirms a decision by itself until ${new Date(ledger.#untrustedUntil).toISOString()}; until then decisions wait for Confirm on the page.`,
      );
      await ledger.#save().catch(() => {});
    }
    return ledger;
  }

  /** Writes it down before it is typed, so a quote is never matched in it even if the save is late. */
  async record(text: string): Promise<void> {
    const folded = foldQuote(text);
    if (folded === '') return;
    const now = this.#now();
    const hashes = new Set([folded, ...typedParts(text).map(foldQuote)].filter(Boolean).map(digest));
    this.#items = [...this.#items.filter((i) => now - i.at <= LEDGER_KEEP_MS), ...[...hashes].map((hash) => ({ hash, at: now }))].slice(-LEDGER_MAX);
    await this.#save();
  }

  #save(): Promise<void> {
    const file = this.#file;
    if (file === null) return Promise.resolve();
    const until = this.untrustedUntil();
    const body = { items: this.#items, ...(until !== null ? { untrustedUntil: until } : {}) };
    return this.#saves(() => this.#write(file, `${JSON.stringify(body, null, 2)}\n`));
  }

  /** Whether Bulbboard typed this folded text in. */
  has(folded: string): boolean {
    const hash = digest(folded);
    return this.#items.some((i) => i.hash === hash);
  }

  /** null while a quote may confirm; else until when it may not (the file could not be read). */
  untrustedUntil(): number | null {
    return this.#untrustedUntil !== null && this.#now() < this.#untrustedUntil ? this.#untrustedUntil : null;
  }
}

interface LedgerOptions {
  write?: Write;
  now?: () => number;
  /** Where a file that could not be read is told about. */
  log?: (line: string) => void;
}
