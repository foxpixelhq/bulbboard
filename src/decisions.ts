import { readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readStoreObject } from './storeFile.ts';
import { isRecord } from './parsers/errors.ts';
import { type ScrubSink, scrubFor } from './scrub.ts';
import { serial } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';

/**
 * A standing order or decision of the person's: "up to 4 workers at a time", "changes that touch security
 * get an independent review before a release". The orchestrator loses these when its context is compacted
 * or handed off (a model writes the summary), so they live here, with the date and the person's own words
 * when there are some, and the anchor (src/anchor.ts) puts them back in front of it. A decision is never
 * deleted: replaced or retired, it stays in the history.
 */
export interface Decision {
  /** d1, d2, ...: never given out again. */
  id: string;
  text: string;
  /** The person's own words, as they said them; null when there are none. */
  quote: string | null;
  /** Repo the decision is about, or null for every repo. */
  repo: string | null;
  /** Who wrote it down: the orchestrator, or the person on the page. */
  by: string | null;
  createdAt: number;
  /** When the page last corrected the text or the quote. */
  editedAt: number | null;
  retiredAt: number | null;
  /**
   * When the person confirmed it: at once for one they wrote on the page; for one the orchestrator wrote down
   * from the conversation, at once when Bulbboard finds the person's words in what they typed into the
   * orchestrator (confirmedBy 'quote' or 'reply'); otherwise when they press Confirm on the page, or correct it
   * there. null: not confirmed yet, a question that waits for the person under Open questions; the anchor says so.
   */
  confirmedAt: number | null;
  /**
   * How it was confirmed: 'page' (written, confirmed or corrected there), 'quote' (the orchestrator's --quote is
   * whole sentences of a message the person typed into it) or 'reply' (the person's reply, kept in `quote`, was
   * their first message after the orchestrator's text that showed the decision; the text is those words, exactly
   * as the person saw them), both found by src/quoteCheck.ts. null while not.
   */
  confirmedBy: 'page' | 'quote' | 'reply' | null;
  /** For 'quote' and 'reply': when the person typed the message the quote or the reply was found in. */
  quoteAt: number | null;
  /**
   * The orchestrator's own note beside a decision confirmed from the conversation: what it wrote as the decision
   * when that differs from the words in force, the words it showed and the person answered (--reply with --shown)
   * or the person's own quoted words (--quote). Only a note, which a worker's text may have steered: never the
   * decision, and shown as data. null otherwise.
   */
  note: string | null;
  /** The decision this one replaced (`decision --replaces`). */
  replaces: string | null;
  /** The decision that replaced this one; set together with `retiredAt`. */
  replacedBy: string | null;
  /**
   * A standing order that never ages out and that Clear unpinned leaves alone. Set and cleared on the page
   * only (decisions.pin), never by the orchestrator; a decision that replaces a pinned one keeps the pin.
   */
  pinned: boolean;
  /** The page's Confirm all that confirmed it, while that still stands; its Undo takes the confirmation back (`unconfirmBatch`). */
  confirmedBatch: string | null;
  /** Why it left the decisions in force; null while it is in force. */
  retiredReason: RetiredReason | null;
  /** The decisions retired in one step (one age-out, one Clear unpinned) share it; Undo restores a batch. */
  retiredBatch: string | null;
  /** When the page last restored it: from then on it counts as the newest (recency). */
  restoredAt: number | null;
}

/** manual: Retire; aged: past the newest RECENT_KEPT unpinned ones; cleared: Clear unpinned; replaced: by `--replaces`. */
export type RetiredReason = 'manual' | 'aged' | 'cleared' | 'replaced';
const REASONS: readonly RetiredReason[] = ['manual', 'aged', 'cleared', 'replaced'];

/** What a change that may age decisions out answers: the decision, and the ones that moved to history by age. */
export type Changed = Decision & { aged: Decision[] };

/**
 * How new a decision counts for the age-out: when it was decided (created, or confirmed on the page), and a
 * restore makes it the newest. So the ones you restore or confirm now are not the first to go.
 */
export function recency(d: Pick<Decision, 'createdAt' | 'confirmedAt' | 'restoredAt'>): number {
  return Math.max(d.confirmedAt ?? d.createdAt, d.restoredAt ?? 0);
}

type Ranked = Pick<Decision, 'id' | 'createdAt' | 'confirmedAt' | 'restoredAt'>;

/** Newest first by `recency`; a higher id wins a tie. */
const newestFirst = (a: Ranked, b: Ranked): number => recency(b) - recency(a) || Number(b.id.slice(1)) - Number(a.id.slice(1));

/**
 * The age-out's choice, oldest first: which of these unpinned decisions in force move to history so that
 * RECENT_KEPT stay. Waiting ones past the newest WAITING_KEPT waiting go first, oldest first, so decisions
 * nobody confirmed cannot push the person's confirmed ones out; then the oldest of the rest. The page runs the
 * same rule (public/decision-order.js, held to this one by test/decision-order.test.ts).
 */
export function agedOut<T extends Ranked>(recent: readonly T[]): T[] {
  const ranked = [...recent].sort(newestFirst);
  const over = ranked.length - RECENT_KEPT;
  if (over <= 0) return [];
  const first = ranked.filter((d) => d.confirmedAt === null).slice(WAITING_KEPT).reverse();
  const rest = ranked.filter((d) => !first.includes(d)).reverse();
  return [...first, ...rest].slice(0, over).sort((a, b) => newestFirst(b, a));
}

/** The `by` of a decision the orchestrator wrote down. */
export const ORCHESTRATOR = 'the orchestrator';
export const MAX_TEXT = 400;
export const MAX_QUOTE = 600;
/**
 * The one bound of the register: unpinned decisions in force, confirmed or not, are the newest this many (by
 * `recency`); an older one moves to history by age (`aged`) in the same save, so nothing is ever refused for
 * room. 40 beside the page's MAX_PINNED keeps the anchor at the 50 decisions it carried before.
 */
export const RECENT_KEPT = 40;
/**
 * Waiting decisions that compete with confirmed ones by recency alone. Past this many waiting, the oldest
 * waiting one goes first (`agedOut`): a flood of decisions nobody confirmed pushes out at most this many
 * confirmed ones, and the person still sees the newest ten under Open questions.
 */
export const WAITING_KEPT = 10;
/** Pins at most: at this many, Pin is refused until one is unpinned (the page waits too). Pinned decisions never age out. */
export const MAX_PINNED = 10;
/** The anchor and the handoff note name what moved to history by age within this long (two weeks). */
export const AGED_SHOWN_MS = 14 * 24 * 3_600_000;
/** The anchor carries every active decision, so the list stays short: this many are in force with the pins the page allows. */
export const MAX_ACTIVE = RECENT_KEPT + MAX_PINNED;
/** What the file keeps: past this the oldest retired decisions go. Active ones never do. */
export const MAX_KEPT = 500;
/** The copies a load keeps of an older file it settled (`<file>.before-age-out-<time>`): the newest this many; older ones are deleted. */
export const COPIES_KEPT = 3;
const ID = /^d\d{1,6}$/;
const REPO = /^[\w.\-/]{1,100}$/;
const BATCH = /^b\d{1,6}$/;

export type DecisionError = { error: string; code: 'invalid' | 'not-found' };

interface Options {
  write?: Write;
  /** What a scrub took out, and from which text (the ledger of src/scrub.ts). */
  onScrub?: ScrubSink;
  now?: () => number;
  /** Where a load says why it left the file as it was (src/main.ts: the server's log). */
  log?: (line: string) => void;
}

/**
 * One line of text: control characters and runs of space become one space, and a secret is cut out of it
 * (src/scrub.ts) before anything is kept, so the length checks apply to what is stored.
 */
function clean(value: unknown, where: string, sink?: ScrubSink): string {
  if (typeof value !== 'string') return '';
  const line = value.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  return scrubFor(line, where, sink);
}

/**
 * What is wrong with the words that showed a decision beside its reply, or null: a reply goes with them, and
 * they become the decision's text, so they keep to its length.
 */
function shownError(reply: string | null, shown: string | null): DecisionError | null {
  if (shown === null) return null;
  if (reply === null) return { code: 'invalid', error: "Give the person's reply, whole, with --reply." };
  if (shown.length > MAX_TEXT) return { code: 'invalid', error: `Keep the words you showed under ${MAX_TEXT} characters: they are the decision.` };
  return null;
}

/** The same words: white space, letter case and a closing . ! ? or … aside. */
function sameWords(a: string, b: string): boolean {
  const fold = (v: string) =>
    v
      .normalize('NFC')
      .replace(/\s+/gu, ' ')
      .trim()
      .toLowerCase()
      .replace(/[.!?…]+["'”’»)\]]*$/u, '')
      .trim();
  return fold(a) === fold(b);
}

/** The orchestrator's text beside the words it showed: kept as its note only when it says something else, else null. */
function noteBeside(text: string, shown: string): string | null {
  return text === '' || sameWords(text, shown) ? null : text;
}

/**
 * A decision confirmed by the person's quote: the orchestrator's text stays in force only when it says the same
 * words; otherwise the quote is the text and the orchestrator's text its note (a note it had already stays).
 */
function quotedInForce(text: string, quote: string, note: string | null): { text: string; note: string | null } {
  return sameWords(text, quote) ? { text, note } : { text: quote, note: note ?? noteBeside(text, quote) };
}

export class DecisionStore {
  #file: string;
  #items: Decision[] = [];
  #next = 1;
  #nextBatch = 1;
  #write: Write;
  #now: () => number;
  #onScrub: ScrubSink | undefined;
  /** Saves one at a time, each with the list as it is then, so an older list never lands last. */
  #saves = serial();

  private constructor(file: string, options: Options) {
    this.#file = file;
    this.#write = options.write ?? writeAtomically;
    this.#now = options.now ?? Date.now;
    this.#onScrub = options.onScrub;
  }

  /**
   * A missing file starts an empty register. One that is there and cannot be read throws a StoreFileError
   * (src/storeFile.ts) and nothing is written over it. Each decision is read by `toDecision`, which gives a
   * field an older file lacks its default and never confirms one. Then the age-out runs once: a register that
   * holds more unpinned decisions than RECENT_KEPT (a file from before this rule, or one edited by hand) keeps
   * the newest, and the rest move to history by age in one batch, which Undo restores. Only then is the file
   * written: first a copy of it as it was (`<file>.before-age-out-<time>`, never over another; the newest
   * COPIES_KEPT are kept), then the new one atomically, so a crash in between leaves the old file as it was. When
   * the copy or the write is refused (a full disk, a folder it may not write), the load says so in the log and
   * goes on: the file stays as it was, the register in memory is settled, and the next change writes it. Nothing
   * is lost either way: an aged-out decision is in Retired, not deleted. A register within the bound is not
   * written at all, so a second load changes nothing.
   */
  static async load(file: string, options: Options = {}): Promise<DecisionStore> {
    const store = new DecisionStore(file, options);
    // No file yet starts empty; one that cannot be used throws a StoreFileError (src/storeFile.ts).
    const parsed = await readStoreObject(file, 'decisions', 'items');
    if (parsed) {
      store.#items = (parsed.items as unknown[]).map(toDecision).filter((d): d is Decision => d !== null);
      const highest = Math.max(0, ...store.#items.map((d) => Number(d.id.slice(1))));
      store.#next = Math.max(highest + 1, typeof parsed.next === 'number' && Number.isInteger(parsed.next) ? parsed.next : 1);
      // A batch id is given out again only once no decision holds it, so the highest one on file decides the next.
      store.#nextBatch = Math.max(0, ...store.#items.flatMap((d) => [Number(d.retiredBatch?.slice(1) ?? 0), Number(d.confirmedBatch?.slice(1) ?? 0)])) + 1;
      const now = store.#now();
      const aged = store.#ageOut(now).length;
      if (aged > 0) {
        let step = 'could not keep a copy of it';
        try {
          await keepCopy(file, now);
          step = 'could not write it';
          await store.#save();
        } catch (err) {
          const why = (err as NodeJS.ErrnoException).code ?? (err as Error).message;
          options.log?.(`Left ${file} as it was: Bulbboard ${step} (${why}). The ${aged} older unpinned decisions show in Retired by age on the page and are written with the next change; nothing is deleted.`);
          return store;
        }
        await dropOldCopies(file, options.log);
      }
    }
    return store;
  }

  /** Every decision, oldest first, retired ones too. */
  list(): Decision[] {
    return this.#items.map((d) => ({ ...d }));
  }

  active(): Decision[] {
    return this.list().filter((d) => d.retiredAt === null);
  }

  #find(id: unknown): Decision | undefined {
    return typeof id === 'string' && ID.test(id) ? this.#items.find((d) => d.id === id) : undefined;
  }

  /** Unpinned and in force, confirmed or not: the ones the age-out counts, RECENT_KEPT at most. */
  #recent(): Decision[] {
    return this.#items.filter((d) => d.retiredAt === null && !d.pinned);
  }

  /** A retired decision leaves the batch of a Confirm all: its Undo takes back only what is still in force and unpinned. */
  #retire(d: Decision, reason: RetiredReason, batch: string | null, now: number): void {
    d.retiredAt = now;
    d.retiredReason = reason;
    d.retiredBatch = batch;
    d.confirmedBatch = null;
  }

  /** In force again: no reason or batch left. A restore or a pin makes it the newest (`restoredAt`); Undo keeps its place. */
  #reinstate(d: Decision, restoredAt: number | null): void {
    d.retiredAt = null;
    d.retiredReason = null;
    d.retiredBatch = null;
    if (restoredAt !== null) d.restoredAt = restoredAt;
  }

  #newBatch(): string {
    return `b${this.#nextBatch++}`;
  }

  /**
   * The age-out, the register's one displacement rule: of the unpinned decisions in force, confirmed or not,
   * RECENT_KEPT stay and the rest go to history as 'aged' (`agedOut` chooses: waiting ones past the newest
   * WAITING_KEPT first, then the oldest), in one batch that Undo restores (`restoreBatch`). Pinned ones are
   * never touched. A change that may add to them runs it before it saves, and so does a load (`load`), so the
   * register never holds more than RECENT_KEPT of them; `active()` only reads. A rule by time would be one
   * more condition in `agedOut`, as 'aged'.
   */
  #ageOut(now: number): Decision[] {
    // Oldest first, as they are told to the orchestrator.
    const old = agedOut(this.#recent());
    if (old.length === 0) return [];
    const batch = this.#newBatch();
    for (const d of old) this.#retire(d, 'aged', batch, now);
    return old.map((d) => ({ ...d }));
  }

  /**
   * Writes a decision down. `replaces` retires the old one in the same step, or nothing changes. It is never
   * refused for room: the unpinned decisions past the newest RECENT_KEPT go to history by age in the same save
   * (`aged`). A pinned decision is replaced from the page only (`byPage`), like retiring it, and what replaces
   * it keeps the pin.
   */
  async add(input: {
    text: unknown;
    quote: unknown;
    repo: unknown;
    by: string | null;
    confirmed?: boolean;
    byPage?: boolean;
    replaces?: unknown;
    /**
     * The orchestrator's words that showed the decision to the person: then `quote` is the person's reply to
     * them, and a proof makes it a decision confirmed by 'reply' instead of 'quote'. These words, as they are,
     * are the decision's text; `text`, when it says something else, is kept only as the orchestrator's note.
     */
    shown?: unknown;
    /**
     * Asked with the quote (or reply) and the shown words as they will be kept, before anything changes: the
     * time of the person's message it stands in (src/quoteCheck.ts), or null. Not asked for one `confirmed` already.
     */
    quoteProof?: (quote: string, shown: string | null) => Promise<number | null>;
  }): Promise<Changed | DecisionError> {
    const written = clean(input.text, 'a decision', this.#onScrub);
    const quote = clean(input.quote, 'a decision quote', this.#onScrub) || null;
    const shown = clean(input.shown, 'a decision as shown', this.#onScrub) || null;
    const repo = clean(input.repo, 'a decision repo') || null;
    // Recorded from the words the person saw: those words are the decision, literally, in the language they
    // saw; the orchestrator's own text is only its note.
    const text = shown ?? written;
    const note = shown === null ? null : noteBeside(written, shown);
    const wrongShown = shownError(quote, shown);
    if (wrongShown) return wrongShown;
    if (note !== null && note.length > MAX_TEXT) return { code: 'invalid', error: `Keep the note under ${MAX_TEXT} characters.` };
    if (!text) return { code: 'invalid', error: 'Write the decision in a sentence, for example "up to 4 workers at a time".' };
    if (text.length > MAX_TEXT) return { code: 'invalid', error: `Keep the decision under ${MAX_TEXT} characters.` };
    if (quote !== null && quote.length > MAX_QUOTE) return { code: 'invalid', error: `Keep the quote under ${MAX_QUOTE} characters.` };
    if (repo !== null && !REPO.test(repo)) return { code: 'invalid', error: 'The repo is a folder name such as my-app.' };
    let replaced: Decision | undefined;
    const pinnedElsewhere = (d: Decision) => ({
      code: 'invalid' as const,
      error: `${d.id} is pinned: it is a standing order the person keeps, and only they replace it. Write the new wording as a decision of its own and ask them to unpin, retire or edit ${d.id} on the Decisions page.`,
    });
    if (input.replaces !== undefined && input.replaces !== null && input.replaces !== '') {
      replaced = this.#find(input.replaces);
      if (!replaced) return { code: 'not-found', error: `No decision ${String(input.replaces)} to replace.` };
      if (replaced.retiredAt !== null) {
        return { code: 'invalid', error: `${replaced.id} is already retired${replaced.replacedBy ? ` (replaced by ${replaced.replacedBy})` : ''}. Replace the one that is current.` };
      }
    }
    const quoteAt = !input.confirmed && quote !== null && input.quoteProof ? await input.quoteProof(quote, shown) : null;
    // The proof was read while other calls could run: what it replaces may have changed meanwhile.
    if (replaced && replaced.retiredAt !== null) {
      return { code: 'invalid', error: `${replaced.id} is already retired${replaced.replacedBy ? ` (replaced by ${replaced.replacedBy})` : ''}. Replace the one that is current.` };
    }
    // After the proof: the person may have pinned it while it was read.
    if (replaced && replaced.pinned && !input.byPage) return pinnedElsewhere(replaced);
    const confirmedNow = input.confirmed || quoteAt !== null;
    // A reply that proved nothing is not the person's answer to this decision: the decision is a plain question
    // then, in the words shown, which a later reply confirms (confirmByReply).
    const unproved = !confirmedNow && shown !== null;
    const confirmedBy = input.confirmed ? 'page' : quoteAt === null ? null : shown === null ? 'quote' : 'reply';
    // Confirmed by the person's quote: their words are what is in force; the orchestrator's text only when it
    // says the same, else it is its note.
    const inForce = confirmedBy === 'quote' ? quotedInForce(text, quote!, note) : { text, note };
    const pinned = replaced?.pinned ?? false;
    const now = this.#now();
    const decision: Decision = {
      id: `d${this.#next++}`,
      text: inForce.text,
      quote: unproved ? null : quote,
      repo,
      by: input.by,
      createdAt: now,
      editedAt: null,
      retiredAt: null,
      confirmedAt: confirmedNow ? now : null,
      confirmedBy,
      quoteAt,
      note: inForce.note,
      replaces: replaced?.id ?? null,
      replacedBy: null,
      // The pin is a standing order's, not the wording's: what replaces a pinned decision stays pinned.
      pinned,
      confirmedBatch: null,
      retiredReason: null,
      retiredBatch: null,
      restoredAt: null,
    };
    if (replaced) {
      this.#retire(replaced, 'replaced', null, now);
      replaced.replacedBy = decision.id;
    }
    this.#items.push(decision);
    const aged = this.#ageOut(now);
    this.#trim();
    await this.#save();
    return { ...decision, aged };
  }

  /** The page's correction of the text, the quote or both; a field left out stays. An empty quote takes it away. */
  async edit(id: string, input: { text?: unknown; quote?: unknown }): Promise<Changed | DecisionError> {
    const decision = this.#find(id);
    if (!decision) return { code: 'not-found', error: `No decision ${id}.` };
    const text = input.text === undefined ? decision.text : clean(input.text, 'a decision', this.#onScrub);
    const quote = input.quote === undefined ? decision.quote : clean(input.quote, 'a decision quote', this.#onScrub) || null;
    if (!text) return { code: 'invalid', error: 'Write the decision in a sentence, for example "up to 4 workers at a time".' };
    if (text.length > MAX_TEXT) return { code: 'invalid', error: `Keep the decision under ${MAX_TEXT} characters.` };
    if (quote !== null && quote.length > MAX_QUOTE) return { code: 'invalid', error: `Keep the quote under ${MAX_QUOTE} characters.` };
    const now = this.#now();
    decision.text = text;
    decision.quote = quote;
    decision.editedAt = now;
    // The person read it to correct it: that is a confirmation, on the page, whatever confirmed it before.
    decision.confirmedAt ??= decision.editedAt;
    decision.confirmedBy = 'page';
    decision.quoteAt = null;
    decision.confirmedBatch = null;
    // A correction moves nothing in or out of force, so nothing ages out.
    await this.#save();
    return { ...decision, aged: [] };
  }

  /**
   * The person's reply in the conversation confirms a decision that waits (the orchestrator relays it,
   * src/actions/decisions.ts): `proof` answers when the person typed it, or null. As for one written with them
   * (`add`), the words that showed the decision become its text, the text it had its note, and the reply its
   * quote. One without a quote only: a
   * quote it holds is the person's other words, which the reply would hide.
   */
  async confirmByReply(id: string, input: { reply: unknown; shown: unknown }, proof: (reply: string, shown: string) => Promise<number | null>): Promise<Changed | (DecisionError & { unproved?: true })> {
    const decision = this.#find(id);
    if (!decision) return { code: 'not-found', error: `No decision ${id}.` };
    const reply = clean(input.reply, 'a decision quote', this.#onScrub) || null;
    const shown = clean(input.shown, 'a decision as shown', this.#onScrub) || null;
    const wrongShown = shownError(reply, shown) ?? (shown === null ? { code: 'invalid' as const, error: 'Give the words of your message that showed the decision with --shown.' } : null);
    if (wrongShown) return wrongShown;
    const state = (d: Decision): DecisionError | null =>
      d.retiredAt !== null
        ? { code: 'invalid', error: `${d.id} is retired; a reply confirms only one in force.` }
        : d.confirmedAt !== null
          ? { code: 'invalid', error: `${d.id} is confirmed already.` }
          : d.quote !== null
            ? { code: 'invalid', error: `${d.id} holds a quote already; write it again with the reply and --replaces ${d.id}.` }
            : null;
    const before = state(decision);
    if (before) return before;
    const at = await proof(reply!, shown!);
    if (at === null) return { code: 'invalid', error: 'not confirmed', unproved: true };
    // The proof was read while other calls could run: the page may have confirmed, corrected or retired it meanwhile.
    const after = state(decision);
    if (after) return after;
    // The words the person answered are the decision now, as they saw them; the text it had becomes the note,
    // unless it has the orchestrator's own note already (one written with words shown that proved nothing).
    decision.note ??= noteBeside(decision.text, shown!);
    decision.text = shown!;
    decision.quote = reply;
    decision.confirmedAt = this.#now();
    decision.confirmedBy = 'reply';
    decision.quoteAt = at;
    decision.confirmedBatch = null;
    await this.#save();
    return { ...decision, aged: [] };
  }

  /**
   * The page's Confirm: the person says the orchestrator recorded this decision as they meant it. One that
   * waited counts as decided now (`recency`), so it is not the next to age out. A Confirm moves nothing in or
   * out of force, so nothing ages out (`aged` is empty).
   */
  async confirm(id: string): Promise<Changed | DecisionError> {
    const decision = this.#find(id);
    if (!decision) return { code: 'not-found', error: `No decision ${id}.` };
    if (decision.confirmedAt === null) {
      decision.confirmedAt = this.#now();
      decision.confirmedBy = 'page';
      decision.quoteAt = null;
      decision.confirmedBatch = null;
      await this.#save();
    }
    return { ...decision, aged: [] };
  }

  /**
   * The page's Pin and Unpin. A pinned one never ages out and Clear unpinned leaves it. Pinning a retired
   * decision (one that aged out, say) brings it back in force pinned: pinned ones are outside the RECENT_KEPT,
   * so it displaces nothing. At MAX_PINNED pinned in force a Pin is refused (the page waits too), so the anchor
   * holds MAX_ACTIVE at most. Pinning takes a decision out of the batch of a Confirm all. Unpinning one makes it
   * a recent one again, so it may age out at once (`aged`).
   */
  async setPinned(id: string, pinned: boolean): Promise<Changed | DecisionError> {
    const decision = this.#find(id);
    if (!decision) return { code: 'not-found', error: `No decision ${id}.` };
    const retired = decision.retiredAt !== null;
    if (decision.pinned === pinned && !(retired && pinned)) return { ...decision, aged: [] };
    if (pinned && this.#items.filter((d) => d.retiredAt === null && d.pinned).length >= MAX_PINNED) {
      return { code: 'invalid', error: `${MAX_PINNED} decisions are pinned, the most. Unpin one first, then pin ${decision.id}.` };
    }
    const now = this.#now();
    decision.pinned = pinned;
    if (pinned) decision.confirmedBatch = null;
    if (retired && pinned) this.#reinstate(decision, now);
    const aged = this.#ageOut(now);
    await this.#save();
    return { ...decision, aged };
  }

  /**
   * Retires or restores a decision. A restored one that was replaced is current again beside its replacement.
   * A pinned one is retired by the page only (`byPage`): the orchestrator does not drop a standing order.
   * A restored one counts as the newest: at RECENT_KEPT it displaces the oldest unpinned one (`aged`). A restore
   * is never refused for room.
   */
  async setRetired(id: string, retired: boolean, options: { byPage?: boolean } = {}): Promise<Changed | DecisionError> {
    const decision = this.#find(id);
    if (!decision) return { code: 'not-found', error: `No decision ${id}.` };
    if (retired && decision.pinned && decision.retiredAt === null && !options.byPage) {
      return { code: 'invalid', error: `${decision.id} is pinned: it is a standing order the person keeps. Ask them to unpin or retire it on the page.` };
    }
    const now = this.#now();
    if (!retired && decision.retiredAt !== null) {
      this.#reinstate(decision, now);
      const aged = this.#ageOut(now);
      await this.#save();
      return { ...decision, aged };
    }
    if (retired && decision.retiredAt === null) this.#retire(decision, 'manual', null, now);
    await this.#save();
    return { ...decision, aged: [] };
  }

  /**
   * The page's Clear unpinned: retires, in one batch, those of `ids` (what the page showed) that are still
   * in force, confirmed and unpinned. Anything that came in or was pinned or confirmed since is left alone.
   * Nothing waits between choosing and retiring, so a concurrent add cannot slip in or be cleared.
   * The batch id goes back for Undo (`restoreBatch`).
   */
  async clearUnpinned(ids: unknown): Promise<{ batch: string | null; cleared: Decision[] }> {
    const wanted = new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
    const chosen = this.#items.filter((d) => wanted.has(d.id) && d.retiredAt === null && !d.pinned && d.confirmedAt !== null);
    if (chosen.length === 0) return { batch: null, cleared: [] };
    const batch = this.#newBatch();
    const now = this.#now();
    for (const d of chosen) this.#retire(d, 'cleared', batch, now);
    await this.#save();
    return { batch, cleared: chosen.map((d) => ({ ...d })) };
  }

  /**
   * The page's Confirm all: confirms, in one batch, those of `ids` (what the page showed) that are still in
   * force and wait for a Confirm. Anything that came in, or was confirmed, retired or corrected since, is left
   * alone. The batch id goes back for Undo (`unconfirmBatch`).
   * A confirmation moves nothing in or out of force, so nothing ages out.
   */
  async confirmMany(ids: unknown): Promise<{ batch: string | null; confirmed: Decision[] }> {
    const wanted = new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
    const chosen = this.#items.filter((d) => wanted.has(d.id) && d.retiredAt === null && d.confirmedAt === null);
    if (chosen.length === 0) return { batch: null, confirmed: [] };
    const batch = this.#newBatch();
    const now = this.#now();
    for (const d of chosen) {
      d.confirmedAt = now;
      d.confirmedBy = 'page';
      d.quoteAt = null;
      d.confirmedBatch = batch;
    }
    await this.#save();
    return { batch, confirmed: chosen.map((d) => ({ ...d })) };
  }

  /**
   * Undo of Confirm all: the decisions of that batch wait for a Confirm again, except one the person confirmed,
   * corrected, pinned or retired since, or one that aged out (each takes it out of the batch).
   */
  async unconfirmBatch(batch: unknown): Promise<{ unconfirmed: Decision[] } | DecisionError> {
    const members = typeof batch === 'string' && BATCH.test(batch) ? this.#items.filter((d) => d.confirmedBatch === batch) : [];
    if (members.length === 0) return { code: 'not-found', error: 'Nothing is left to undo: those decisions were confirmed or corrected one by one since.' };
    for (const d of members) {
      d.confirmedAt = null;
      d.confirmedBy = null;
      d.confirmedBatch = null;
    }
    await this.#save();
    return { unconfirmed: members.map((d) => ({ ...d })) };
  }

  /**
   * Undo of Clear unpinned or of one age-out: restores the decisions of that batch that are still retired,
   * newest first, as many as fit under RECENT_KEPT beside the ones in force now; `left` are the ones that stay
   * retired (the batch stays, so Undo can be pressed again once there is room). Refused when none fits.
   */
  async restoreBatch(batch: unknown): Promise<{ restored: Decision[]; left: number } | DecisionError> {
    const members = typeof batch === 'string' ? this.#items.filter((d) => d.retiredBatch === batch && undoable(d)) : [];
    if (members.length === 0) return { code: 'not-found', error: 'Nothing is left to undo: those decisions are in force again or gone.' };
    const recent = this.#recent().length;
    const room = Math.max(0, RECENT_KEPT - recent);
    if (room === 0) {
      return { code: 'invalid', error: `Undo does not fit: ${recent} newer unpinned decisions are in force now, and ${RECENT_KEPT} is the most. Retire some and press Undo again, or Restore the ones you need one by one.` };
    }
    const back = members.sort(newestFirst).slice(0, room);
    for (const d of back) this.#reinstate(d, null);
    await this.#save();
    return { restored: back.map((d) => ({ ...d })), left: members.length - back.length };
  }

  /** The decisions that moved to history by age within `since` ms of now, newest first, still retired. */
  recentlyAged(since: number): Decision[] {
    const from = this.#now() - since;
    return this.list()
      .filter((d) => d.retiredReason === 'aged' && d.retiredAt !== null && d.retiredAt >= from)
      .sort((a, b) => (b.retiredAt ?? 0) - (a.retiredAt ?? 0));
  }

  /** Past MAX_KEPT the oldest retired decisions go, never an active one nor one of the newest batch Undo can restore (`undoable`). */
  #trim(): void {
    let over = this.#items.length - MAX_KEPT;
    if (over <= 0) return;
    const newest = this.#items.filter(undoable).reduce<string | null>((top, d) => (top === null || Number(d.retiredBatch!.slice(1)) > Number(top.slice(1)) ? d.retiredBatch : top), null);
    this.#items = this.#items.filter((d) => {
      if (over > 0 && d.retiredAt !== null && !(newest !== null && undoable(d) && d.retiredBatch === newest)) {
        over--;
        return false;
      }
      return true;
    });
  }

  #save(): Promise<void> {
    return this.#saves(() => this.#write(this.#file, `${JSON.stringify({ next: this.#next, items: this.#items }, null, 2)}\n`));
  }
}

/** Retired in a batch that Undo restores: by Clear unpinned or by one age-out. `restoreBatch` and `#trim` both read it. */
function undoable(d: Decision): boolean {
  return d.retiredAt !== null && d.retiredBatch !== null && (d.retiredReason === 'cleared' || d.retiredReason === 'aged');
}

/**
 * The file as it is, beside it as `<file>.before-age-out-<UTC time>` (-2, -3 ... when that name is taken), private,
 * before the load's age-out writes over it. Written with `wx`: an earlier copy is never replaced.
 */
async function keepCopy(file: string, now: number): Promise<string> {
  const bytes = await readFile(file);
  const stamp = new Date(now).toISOString().replace(/\.\d+Z$/, '').replace(/[-:]/g, '').replace('T', '-');
  for (let n = 1; ; n++) {
    const copy = `${file}.before-age-out-${stamp}${n === 1 ? '' : `-${n}`}`;
    try {
      await writeFile(copy, bytes, { flag: 'wx', mode: 0o600 });
      return copy;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST' && n < 100) continue;
      throw err;
    }
  }
}

/** Keeps the newest COPIES_KEPT copies of `file` a load made, and deletes the older ones (by their time, then -n). */
async function dropOldCopies(file: string, log?: (line: string) => void): Promise<void> {
  const prefix = `${path.basename(file)}.before-age-out-`;
  const named = /^(\d{8}-\d{6})(?:-(\d+))?$/;
  const key = (name: string) => {
    const m = named.exec(name.slice(prefix.length));
    return m ? [m[1]!, Number(m[2] ?? 1)] as const : null;
  };
  const copies = (await readdir(path.dirname(file)).catch(() => [] as string[]))
    .filter((name) => name.startsWith(prefix) && key(name) !== null)
    .sort((a, b) => {
      const [sa, na] = key(a)!;
      const [sb, nb] = key(b)!;
      return sb.localeCompare(sa) || nb - na;
    });
  for (const name of copies.slice(COPIES_KEPT)) {
    await unlink(path.join(path.dirname(file), name)).catch((err: NodeJS.ErrnoException) => log?.(`Could not delete the old copy ${name}: ${err.code ?? err.message}.`));
  }
}

function toDecision(raw: unknown): Decision | null {
  if (!isRecord(raw)) return null;
  const { id, text, quote, repo, by, createdAt, editedAt, retiredAt, confirmedAt, confirmedBy, quoteAt, note, replaces, replacedBy, pinned, confirmedBatch, retiredReason, retiredBatch, restoredAt } = raw;
  if (typeof id !== 'string' || !ID.test(id) || typeof text !== 'string' || text === '' || typeof createdAt !== 'number') return null;
  const some = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
  const at = (v: unknown) => (typeof v === 'number' ? v : null);
  // A file from before confirmation existed: what the orchestrator wrote stays unconfirmed, the person's own is confirmed.
  const confirmed = confirmedAt === undefined ? (some(by) === ORCHESTRATOR ? null : createdAt) : at(confirmedAt);
  // One confirmed before confirmedBy existed was confirmed on the page; so is a 'quote' or a 'reply' without its words.
  const fromChat = typeof quoteAt === 'number' && (confirmedBy === 'quote' || confirmedBy === 'reply') && some(quote) !== null;
  const how = confirmed === null ? null : fromChat ? (confirmedBy as 'quote' | 'reply') : 'page';
  const retired = at(retiredAt);
  // One confirmed by its quote while the orchestrator's text said something else (it was its "reading" before):
  // the quote is in force, as it is for one written now, and that text becomes its note.
  const inForce = how === 'quote' ? quotedInForce(text, some(quote)!, some(note)) : { text, note: some(note) };
  return {
    id,
    text: inForce.text,
    quote: some(quote),
    repo: some(repo),
    by: some(by),
    createdAt,
    editedAt: at(editedAt),
    retiredAt: retired,
    confirmedAt: confirmed,
    confirmedBy: how,
    quoteAt: how === 'quote' || how === 'reply' ? at(quoteAt) : null,
    note: inForce.note,
    replaces: some(replaces),
    replacedBy: some(replacedBy),
    // A file from before pinning and reasons: nothing is pinned; a retired decision was replaced, or retired by hand.
    pinned: pinned === true,
    // Only a page confirmation that still stands belongs to a Confirm all; a file from before it has none.
    confirmedBatch: how === 'page' && typeof confirmedBatch === 'string' && BATCH.test(confirmedBatch) ? confirmedBatch : null,
    retiredReason: retired === null ? null : (REASONS.find((r) => r === retiredReason) ?? (some(replacedBy) ? 'replaced' : 'manual')),
    // A batch id is b and digits; anything else in a damaged or hand-edited file is dropped.
    retiredBatch: retired === null || typeof retiredBatch !== 'string' || !BATCH.test(retiredBatch) ? null : retiredBatch,
    restoredAt: at(restoredAt),
  };
}
