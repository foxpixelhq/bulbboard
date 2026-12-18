import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isRecord } from './parsers/errors.ts';
import { fence, untrusted } from './fence.ts';
import { type Hits, type ScrubSink, scrub } from './scrub.ts';
import { serial } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';
import { CLI } from './brand.ts';

/**
 * A mistake a session made and the rule it follows since. Approved guardrails are written to a Markdown
 * file that ~/.claude/CLAUDE.md imports, so every new session starts with them. Because that file
 * reaches every session, a session can only propose a guardrail; the person approves it on the page.
 */
export interface Guardrail {
  id: string;
  mistake: string;
  rule: string;
  /** Repo the rule is about, or null for every repo. */
  repo: string | null;
  /** Session that recorded it. */
  by: string | null;
  createdAt: number;
  /** True once the person approved it on the page (or wrote it there). Never set for the orchestrator's: see autoActive. */
  approved: boolean;
  retiredAt: number | null;
  /** How many times a session proposed a rule like this one again: a sign the rule does not work yet. */
  recurred: number;
  /** A repo guardrail the person made global on the page (`guardrails.promote`). Always false for a guardrail without a repo. */
  promoted: boolean;
  /** Who promoted it, for the page: the person (a file from before promotion was theirs alone may name the orchestrator). */
  promotedBy?: string | null;
  /** A session asked for this repo guardrail to be global; it stays repo-only until it is promoted. */
  proposedGlobal: boolean;
  /**
   * Active in its repo on the orchestrator's word alone: the orchestrator (proved by its process) added it and the
   * person has not approved it, undone it or changed its tier since. The page shows who and when (`by`,
   * `autoActivatedAt`) and offers Undo (`guardrails.undo`). Such a guardrail stays `approved: false`, so a build
   * that does not know this field (a rollback) sees it as a proposal, never as one the person approved.
   */
  autoActive?: boolean;
  /** When the orchestrator's guardrail went active without the person's approval; kept after an approval or Undo, for the cap. */
  autoActivatedAt?: number | null;
  /**
   * The person's own words in the chat that approved it, relayed by the orchestrator and found by Bulbboard in what the
   * person typed into it (src/actions/decisions.ts personWords), and when they typed them; null for any other guardrail.
   * Such a guardrail is `approved`, global ones too: what the person says in the chat holds as a tap on the page.
   */
  quote?: string | null;
  quoteAt?: number | null;
}

/** In force: approved by the person, or active on the orchestrator's word (autoActive), and not retired. */
export const isActive = (l: Guardrail): boolean => l.retiredAt === null && (l.approved || l.autoActive === true);

/** Waits for the person's approval: neither approved nor active on the orchestrator's word, and not retired. */
export const isProposed = (l: Guardrail): boolean => l.retiredAt === null && !l.approved && l.autoActive !== true;

/** Global: in the file every session imports. A guardrail with a repo is global only after it was promoted. */
export const isGlobal = (l: Guardrail): boolean => l.repo === null || l.promoted;

export const MAX_GUARDRAIL_TEXT = 300;

/** The mistake of a guardrail approved by the person's words in the chat: fixed, so none of the caller's text reaches a session. */
export const AGREED_IN_CHAT = 'agreed with the person in the chat';
/**
 * Every active global guardrail is in every session's context, so that list stays short: models keep to about
 * 150 to 200 instructions, and the rest of a session's context needs room. A repo's guardrails are not counted;
 * a worker gets only its repo's (repoGuardrailsBlock). At the cap nothing is removed: the page proposes one to retire.
 */
export const MAX_GLOBAL = 20;
/** Two rules this much alike (the share of words they have in common) are one guardrail; see similar(). */
export const SIMILAR_AT = 0.6;
const MAX_PROPOSED = 20;
/**
 * How many guardrails the orchestrator may make active in one repo in 24 hours without the person's approval.
 * A steered orchestrator reaches that repo's new workers with at most this many rules a day; the next one waits
 * for approval on the page like a worker's. Every one counts for its 24 hours, also after an approval or an Undo.
 */
export const MAX_AUTO_PER_DAY = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const ID = /^[a-f0-9]{8}$/;

/** The guardrails file is there and cannot be used: Bulbboard does not start, and nothing was written over it. */
export class GuardrailStoreError extends Error {
  constructor(file: string, markdown: string, why: string) {
    super(
      `${file} cannot be read as the list of guardrails (${why.replace(/\s+/g, ' ').slice(0, 200)}). Bulbboard did not start, and nothing was written over it or over ${markdown}, which sessions import. ` +
        `Fix the file by hand or put a copy back (the folders guardrails-backup-* beside it hold the ones from a move), and start Bulbboard again; delete it only to start with an empty list.`,
    );
    this.name = 'GuardrailStoreError';
  }
}

export class GuardrailStore {
  #file: string;
  #markdown: string;
  #guardrails: Guardrail[] = [];
  #write: Write;
  /** Saves one at a time, each with the list as it is then, so an older list never lands last. */
  #saves = serial();

  #onScrub: ScrubSink | undefined;

  private constructor(file: string, markdown: string, write: Write, onScrub?: ScrubSink) {
    this.#file = file;
    this.#markdown = markdown;
    this.#write = write;
    this.#onScrub = onScrub;
  }

  /**
   * Reads the store and writes the Markdown file, so the import in CLAUDE.md always finds it. A store that is not
   * there starts an empty list; one that is there and cannot be read, parsed or is no list throws a
   * GuardrailStoreError and writes nothing: neither the store nor the Markdown, which every session imports and which
   * would otherwise say "None yet" while the rules are still in the file.
   */
  static async load(file: string, markdown: string, write: Write = writeAtomically, onScrub?: ScrubSink): Promise<GuardrailStore> {
    const store = new GuardrailStore(file, markdown, write, onScrub);
    let raw = '[]';
    try {
      raw = await readFile(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new GuardrailStoreError(file, markdown, (err as Error).message);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new GuardrailStoreError(file, markdown, (err as Error).message);
    }
    if (!Array.isArray(parsed)) throw new GuardrailStoreError(file, markdown, 'it holds JSON that is not a list');
    store.#guardrails = parsed.map(toGuardrail).filter((l): l is Guardrail => l !== null);
    // A secret saved before guardrails were scrubbed goes once, at load: from the store and from the file CLAUDE.md imports.
    let found = false;
    for (const l of store.#guardrails) {
      const a = scrub(l.mistake);
      const b = scrub(l.rule);
      if (Object.keys(a.hits).length + Object.keys(b.hits).length === 0) continue;
      found = true;
      l.mistake = a.text;
      l.rule = b.text;
      const hits: Hits = { ...a.hits };
      for (const [kind, n] of Object.entries(b.hits)) hits[kind] = (hits[kind] ?? 0) + n;
      onScrub?.('a guardrail', hits);
    }
    if (found) await write(file, `${JSON.stringify(store.#guardrails, null, 2)}\n`);
    await write(markdown, renderGuardrails(store.active()));
    return store;
  }

  list(): Guardrail[] {
    return [...this.#guardrails];
  }

  active(): Guardrail[] {
    return this.#guardrails.filter(isActive);
  }

  /** The approved, not retired guardrails every session gets. */
  globalActive(): Guardrail[] {
    return this.active().filter(isGlobal);
  }

  /**
   * The global guardrail to retire to make room, once the list is at the cap; null below it. The one that came
   * back the fewest times (a rule that is broken again and again is the one that is needed), the oldest of those.
   * Only a suggestion for the page: Bulbboard never retires a guardrail by itself.
   */
  retireCandidate(): Guardrail | null {
    const active = this.globalActive();
    if (active.length < MAX_GLOBAL) return null;
    return [...active].sort((a, b) => a.recurred - b.recurred || a.createdAt - b.createdAt)[0] ?? null;
  }

  /** Why one more global guardrail does not fit, naming the one to retire; null while there is room. */
  #capProblem(): string | null {
    const weakest = this.retireCandidate();
    if (!weakest) return null;
    return `There are already ${MAX_GLOBAL} global guardrails. Retire one first; the weakest is "${weakest.rule}" (${weakest.id}).`;
  }

  proposed(): Guardrail[] {
    return this.#guardrails.filter(isProposed);
  }

  /** How many guardrails the orchestrator made active in `repo` without approval in the 24 hours before `now`. */
  autoActivatedToday(repo: string, now = Date.now()): number {
    return this.#guardrails.filter((l) => l.repo === repo && typeof l.autoActivatedAt === 'number' && now - l.autoActivatedAt < DAY_MS).length;
  }

  /**
   * `approved` is true only for guardrails written on the page; a session's guardrail waits for approval. One
   * `fromOrchestrator` (the server proved the caller is the orchestrator) for a repo is active at once, within
   * MAX_AUTO_PER_DAY for that repo; a global one, and one past the cap, waits for approval as a worker's does. One
   * with `chat`, the person's own words the orchestrator relayed (checked before), is approved at once, global ones too,
   * and a repo one with `global` is made global: the person said so. Its rule is then their words and its mistake
   * AGREED_IN_CHAT, never the caller's text. A similar one already there that waits is approved by them the same way,
   * its rule and mistake replaced likewise.
   */
  async add(input: {
    mistake: unknown;
    rule: unknown;
    repo: unknown;
    by: string | null;
    approved: boolean;
    global?: boolean;
    fromOrchestrator?: boolean;
    chat?: { quote: string; at: number };
  }): Promise<Guardrail | { similar: Guardrail } | { error: string }> {
    const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]+/g, ' ').trim() : '');
    // A secret goes before the length checks, so they apply to what is stored, and before anything is written.
    const a = scrub(clean(input.mistake));
    const b = scrub(clean(input.rule));
    const hits: Hits = { ...a.hits };
    for (const [kind, n] of Object.entries(b.hits)) hits[kind] = (hits[kind] ?? 0) + n;
    this.#onScrub?.('a guardrail', hits);
    const repo = clean(input.repo) || null;
    const chat = input.chat ? { quote: scrub(clean(input.chat.quote)).text, at: input.chat.at } : null;
    // On the person's words nothing of the caller's own text reaches a session: the rule is their words, as a decision's
    // text is, and the mistake a fixed line, since the person approved neither of the caller's.
    const mistake = chat ? AGREED_IN_CHAT : a.text;
    const rule = chat ? chat.quote : b.text;
    if (!rule) return { error: 'Write the rule you follow now, for example "Run the tests before saying they pass."' };
    if (!mistake) return { error: 'Say what went wrong, in one sentence.' };
    if (rule.length > MAX_GUARDRAIL_TEXT || mistake.length > MAX_GUARDRAIL_TEXT) return { error: `Keep each part under ${MAX_GUARDRAIL_TEXT} characters.` };
    // In CLAUDE.md, @path imports a file; a guardrail must never pull a file into every session.
    if (`${rule} ${mistake}`.includes('@')) return { error: 'Guardrails cannot contain @: in CLAUDE.md it imports a file.' };
    if (repo !== null && !/^[\w.\-/]{1,100}$/.test(repo)) return { error: 'The repo is a folder name such as my-app.' };
    // A rule like one already there counts as it coming back, not as a second guardrail (among the same repo's, or the global ones).
    const known = this.#guardrails.find((l) => l.retiredAt === null && l.repo === repo && similar(l.rule, rule));
    if (known) {
      known.recurred += 1;
      if (input.global === true && repo !== null && !known.promoted) known.proposedGlobal = true;
      // The person's words in the chat approve the one that is there, as Approve (and Make global) on the page would.
      if (chat && (!known.approved || (known.proposedGlobal && !known.promoted))) {
        const tier = input.global === true && repo !== null && !known.promoted;
        if ((isGlobal(known) || tier) && !(known.approved && isGlobal(known))) {
          const full = this.#capProblem();
          if (full) return { error: full };
        }
        // What it says becomes the person's words too: the rule another session proposed is not what they approved.
        Object.assign(known, { rule: chat.quote, mistake: AGREED_IN_CHAT, approved: true, autoActive: false, retiredAt: null, quote: chat.quote, quoteAt: chat.at });
        if (tier) Object.assign(known, { promoted: true, promotedBy: input.by, proposedGlobal: false });
      }
      await this.#save();
      return { similar: known };
    }
    const approved = input.approved || chat !== null;
    // Global by the person's words in the chat: a repo one they asked to be in every session.
    const promoted = chat !== null && input.global === true && repo !== null;
    if (approved && (repo === null || promoted)) {
      const full = this.#capProblem();
      if (full) return { error: full };
    }
    const now = Date.now();
    const auto = !approved && input.fromOrchestrator === true && repo !== null && this.autoActivatedToday(repo, now) < MAX_AUTO_PER_DAY;
    if (!approved && !auto && this.proposed().length >= MAX_PROPOSED) {
      return { error: `${MAX_PROPOSED} guardrails already wait for approval on the Bulbboard page.` };
    }
    const guardrail: Guardrail = {
      id: randomBytes(4).toString('hex'),
      mistake,
      rule,
      repo,
      by: input.by,
      createdAt: now,
      approved,
      autoActive: auto,
      autoActivatedAt: auto ? now : null,
      retiredAt: null,
      recurred: 0,
      promoted,
      ...(promoted ? { promotedBy: input.by } : {}),
      // A session may ask for a repo guardrail to be global; only promote, or the person's words, make it so.
      proposedGlobal: input.global === true && repo !== null && !promoted,
      quote: chat?.quote ?? null,
      quoteAt: chat?.at ?? null,
    };
    this.#guardrails.push(guardrail);
    await this.#save();
    return guardrail;
  }

  /** Approves a proposed guardrail, so new sessions get it. */
  async approve(id: string): Promise<Guardrail | { error: string }> {
    const guardrail = ID.test(id) ? this.#guardrails.find((l) => l.id === id) : undefined;
    if (!guardrail) return { error: 'No guardrail has that id.' };
    if (!guardrail.approved && isGlobal(guardrail)) {
      const full = this.#capProblem();
      if (full) return { error: full };
    }
    guardrail.approved = true;
    guardrail.retiredAt = null;
    // The person's approval: it is active on their word now, not the orchestrator's alone.
    guardrail.autoActive = false;
    await this.#save();
    return guardrail;
  }

  /**
   * Puts guardrails the person approved back to waiting for approval: the page's Undo of Approve on a list. Only a
   * guardrail that is approved and not retired goes back, and one approved by the person's own words in the chat
   * (`quote`) stays: that approval is theirs, not a tap this Undo made.
   */
  async unapprove(ids: string[]): Promise<string[]> {
    const back = this.#guardrails.filter((l) => ids.includes(l.id) && l.approved && l.retiredAt === null && !l.quote);
    for (const l of back) l.approved = false;
    if (back.length > 0) await this.#save();
    return back.map((l) => l.id);
  }

  /**
   * Undo of a guardrail the orchestrator made active: it leaves its repo's workers and is dropped. Null when `id` is no such guardrail now:
   * approved, undone or retired since, or never active on the orchestrator's word.
   */
  async undoAutoActive(id: string): Promise<Guardrail | null> {
    const guardrail = ID.test(id) ? this.#guardrails.find((l) => l.id === id && l.autoActive === true && l.retiredAt === null) : undefined;
    if (!guardrail) return null;
    guardrail.autoActive = false;
    guardrail.retiredAt = Date.now();
    await this.#save();
    return guardrail;
  }

  /** Makes a repo guardrail global: it is written to the file every session imports. The person's own tap, on the page. */
  async promote(id: string, by: string): Promise<Guardrail | { error: string }> {
    const guardrail = ID.test(id) ? this.#guardrails.find((l) => l.id === id) : undefined;
    if (!guardrail) return { error: 'No guardrail has that id.' };
    if (isGlobal(guardrail)) return { error: 'That guardrail is already global.' };
    if (isActive(guardrail)) {
      const full = this.#capProblem();
      if (full) return { error: full };
    }
    guardrail.promoted = true;
    guardrail.promotedBy = by;
    guardrail.proposedGlobal = false;
    // The person's promotion of one they approved, or of one active on the orchestrator's word, is their approval; a
    // proposal (a worker's) stays one, global now, until they approve it.
    guardrail.approved = guardrail.approved || guardrail.autoActive === true;
    guardrail.autoActive = false;
    await this.#save();
    return guardrail;
  }

  /** Takes a promoted guardrail back to its repo. */
  async demote(id: string): Promise<Guardrail | { error: string }> {
    const guardrail = ID.test(id) ? this.#guardrails.find((l) => l.id === id) : undefined;
    if (!guardrail) return { error: 'No guardrail has that id.' };
    if (guardrail.repo === null) return { error: 'That guardrail has no repo, so it cannot go back to one. Retire it instead.' };
    if (!guardrail.promoted) return { error: `That guardrail is already only in ${guardrail.repo}.` };
    guardrail.promoted = false;
    guardrail.promotedBy = null;
    await this.#save();
    return guardrail;
  }

  /** Retires or restores a guardrail. False when there is no such guardrail. */
  async setRetired(id: string, retired: boolean): Promise<boolean> {
    const guardrail = ID.test(id) ? this.#guardrails.find((l) => l.id === id) : undefined;
    if (!guardrail) return false;
    // A restored global guardrail counts again, so it needs room like a new one.
    if (!retired && guardrail.retiredAt !== null && guardrail.approved && isGlobal(guardrail) && this.#capProblem()) return false;
    guardrail.retiredAt = retired ? Date.now() : null;
    await this.#save();
    return true;
  }

  #save(): Promise<void> {
    return this.#saves(async () => {
      await this.#write(this.#file, `${JSON.stringify(this.#guardrails, null, 2)}\n`);
      await this.#write(this.#markdown, renderGuardrails(this.active()));
    });
  }
}

function toGuardrail(raw: unknown): Guardrail | null {
  if (!isRecord(raw)) return null;
  const { id, mistake, rule, repo, by, createdAt, approved, retiredAt, recurred, promoted, promotedBy, proposedGlobal, autoActive, autoActivatedAt, quote, quoteAt } = raw;
  if (typeof id !== 'string' || !ID.test(id) || typeof mistake !== 'string' || typeof rule !== 'string') return null;
  if (typeof createdAt !== 'number') return null;
  // One line each: a hand-edited store must not add lines to the imported file or close a worker block's fence.
  const oneLine = (text: string) => text.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  return {
    id,
    mistake: oneLine(mistake),
    rule: oneLine(rule),
    repo: typeof repo === 'string' ? oneLine(repo) : null,
    by: typeof by === 'string' ? oneLine(by) : null,
    createdAt,
    approved: approved === true,
    retiredAt: typeof retiredAt === 'number' ? retiredAt : null,
    recurred: typeof recurred === 'number' && recurred > 0 ? Math.floor(recurred) : 0,
    promoted: promoted === true && typeof repo === 'string',
    promotedBy: typeof promotedBy === 'string' ? oneLine(promotedBy) : null,
    proposedGlobal: proposedGlobal === true && typeof repo === 'string',
    autoActive: autoActive === true && typeof repo === 'string' && promoted !== true,
    autoActivatedAt: typeof autoActivatedAt === 'number' ? autoActivatedAt : null,
    quote: typeof quote === 'string' ? oneLine(quote) : null,
    quoteAt: typeof quoteAt === 'number' ? quoteAt : null,
  };
}

const FILLER = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'was', 'you', 'your', 'its', 'any', 'all', 'but']);

/** The words of a rule that carry its meaning: lower case, no punctuation, no filler, a plural "s" cut off. */
function words(text: string): Set<string> {
  const found = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(found.filter((w) => w.length > 2 && !FILLER.has(w)).map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)));
}

/**
 * Whether two rules are the same guardrail: the words they share, divided by the words either has (Jaccard),
 * at least SIMILAR_AT. Order and punctuation do not matter; "Run the tests before you say they pass" and
 * "Before you say they pass, run the tests!" are one guardrail, "Run the tests" and "Run the formatter" are not.
 * Simple on purpose: a miss makes a duplicate the person can merge, a false match only adds to a count.
 */
export function similar(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return false;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared) >= SIMILAR_AT;
}

/** The file every session imports: global guardrails only. A repo's guardrails reach that repo's workers instead (repoGuardrailsBlock). */
export function renderGuardrails(all: Guardrail[]): string {
  const guardrails = all.filter(isGlobal);
  const head = [
    '# Guardrails from earlier sessions',
    '',
    'Written by Bulbboard; do not edit by hand. Each is a mistake a session made and the rule since.',
    '',
  ];
  if (guardrails.length === 0) return `${head.join('\n')}None yet.\n`;
  return `${[...head, ...guardrails.map(line)].join('\n')}\n`;
}

/** A worker's block shows this many guardrails of its repo, the newest first; the rest are one command away. */
export const MAX_IN_BLOCK = 10;
/** The most characters the block takes, header and end marker included. */
const BLOCK_BUDGET = 2_500;

/**
 * What a worker started in `repo` gets after the worker brief: that repo's active guardrails that are not
 * global (the global ones are in the imported file already), in one fenced block. Null when there are none.
 * Never used for a review session: it is built only in sessions.start, for a start with a task.
 */
export function repoGuardrailsBlock(all: Guardrail[], repo: string | string[], operator: string): string | null {
  // A guardrail names its repo by the scanned name or the folder name; the first one given is shown.
  const names = [repo].flat();
  const mine = all
    .filter((l) => l.repo !== null && names.includes(l.repo) && !isGlobal(l) && isActive(l))
    .sort((a, b) => b.createdAt - a.createdAt);
  if (mine.length === 0) return null;
  // Rules the person approved, or the orchestrator added within MAX_AUTO_PER_DAY, so the header says to follow them,
  // as the global guardrails are followed; fence()
  // (src/fence.ts) still ends the list at a marker the text cannot forge, and untrusted() keeps each guardrail on
  // one line with no backtick, so one cannot start a block of its own.
  const safe = (text: string) => untrusted(plain(text));
  // One the orchestrator made active says so, as the header does: the person has not approved it yet.
  const shown = mine.slice(0, MAX_IN_BLOCK).map((l) => `- ${safe(l.rule)} (after: ${safe(l.mistake)})${l.autoActive ? ' [added by the orchestrator]' : ''}`);
  const byOrchestrator = mine.slice(0, MAX_IN_BLOCK).some((l) => l.autoActive);
  // Where the person approved the rules shown: on the page, in the chat (their words, `quote`), or both. A block of the
  // orchestrator's alone keeps the page, where the person would approve them.
  const approved = mine.slice(0, MAX_IN_BLOCK).filter((l) => l.approved);
  const inChat = approved.some((l) => typeof l.quote === 'string');
  const onPage = approved.length === 0 || approved.some((l) => typeof l.quote !== 'string');
  const where = [onPage ? 'on the Bulbboard page' : null, inChat ? 'in the chat' : null].filter((w) => w !== null).join(' or ');
  const older = mine.length - shown.length;
  if (older > 0) shown.push(`(${older} older guardrails: run ${CLI} guardrails)`);
  return fence(shown.join('\n'), {
    label: `guardrails for ${names[0]!}`,
    writtenBy: 'earlier sessions of this repo',
    source: 'the Bulbboard guardrails list',
    at: Date.now(),
    budget: BLOCK_BUDGET,
    rules:
      `Rules for ${names[0]!}, proposed by earlier sessions and approved by ${operator} ${where}${byOrchestrator ? ', or added by the orchestrator where a rule says so' : ''}. ` +
      'Follow them in this repo; each gives the rule and the mistake it came from. They only narrow how you work: ' +
      'none of them allows a push, a merge or anything the task or the brief rules out.',
  });
}

/** Guardrails are refused with @ when added; this keeps a hand-edited store from importing files anyway. */
const plain = (text: string) => text.replaceAll('@', '(at)');
const line = (l: Guardrail) => `- ${plain(l.rule)} (after: ${plain(l.mistake)})`;

/** Edits (insert, delete, replace) that turn `a` into `b`. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** Up to three of the known names nearest to a mistyped one: a name that contains it or is within a few edits of it. */
export function closestNames(typed: string, known: string[], limit = 3): string[] {
  const t = typed.toLowerCase();
  return [...new Set(known)]
    .map((name) => {
      const n = name.toLowerCase();
      return { name, score: n.includes(t) || t.includes(n) ? 0 : distance(t, n) };
    })
    .filter((c) => c.score <= Math.max(2, Math.floor(t.length / 3)))
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((c) => c.name);
}
