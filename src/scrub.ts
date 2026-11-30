// Takes secrets out of text an agent wrote, before Bulbboard writes it to disk: findings, guardrails, task
// notes. A hit is replaced by a typed marker, [redacted:github-token], and counted, so Activity can say what
// was removed and from where.
//
// The pattern list is ported from ai-memory's sanitize.rs (crates/ai-memory-core/src/sanitize.rs, commit
// 0a05a18), which is MIT licensed, Copyright (c) 2026 Fabio Akita; the notice is in THIRD_PARTY_NOTICES.md.
// What changed in the port: regexes for JavaScript instead of Rust (so the patterns that need backtracking
// were rewritten to stay linear); a marker per type; the key=value rules replace the value and keep the key;
// the rules that take a value skip code and placeholders (see looksLikeCode); URL credentials cut at the
// path; the generic *_KEY=... rule is uppercase only; and ai-memory's own key shapes, GoHighLevel tokens and
// credential folder paths (.ssh, .aws, ...) are left out: a path is not a secret.
//
// Every pattern is bounded where a backtracking engine could otherwise go quadratic on a hostile text
// (an environment variable name is at most 64 characters and starts at the start of a word, a scheme at most 32, a JWT segment 8192 and it starts at the start of a word, a key block 8 KB); a token longer than
// its bound is cut there and the rest stays.
//
// What it does not catch: a bare random string with no key around it, a secret split by a line break or an
// invisible character, a password in prose ("the password is hunter2"). It cuts the common shapes; it is
// not a promise that no secret reaches the disk. See docs/security-model.md.
import { readFile } from 'node:fs/promises';
import { type Write, writeAtomically } from './store.ts';
import { serial } from './serial.ts';

/** How many secrets were removed, by type. */
export type Hits = Record<string, number>;

/** The text that takes a secret's place. */
export const redactionMarker = (type: string): string => `[redacted:${type}]`;

/** A value, quoted or not, after `KEY=`: a quoted one ends at its closing quote, escapes inside it included. */
const VALUE = String.raw`(?:(?:\\*")(?<quoted>(?:[^"\\\r\n]|\\.)+(?:"[^\s"\\,;}\]]+)*)|(?<bare>\S+))`;

interface Rule {
  type: string;
  re: RegExp;
  /** The rule takes a value that may be code or a placeholder; those are left alone. */
  value?: boolean;
}

// More specific first: a private key's body lines are still whole for the token rules to leave alone.
// A group named `secret` (or `quoted` / `bare`) is the part that is replaced; without one, the whole match is.
const NL = String.raw`(?:\r?\n|(?:\\r)?\\n)`;
const RULES: Rule[] = [
  // A complete PEM or PGP armor block.
  { type: 'private-key', re: /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----(?:(?!-----BEGIN)[\s\S]){0,8192}?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g },
  // A block with no end line (the head of a key file, a cut-off result): it needs at least one body line of
  // 16+ base64 characters after the header, so a sentence that only names the header survives.
  {
    type: 'private-key',
    re: new RegExp(
      String.raw`(?<secret>-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----${NL}(?:[ \t]*(?:(?:Proc-Type|DEK-Info|Version|Comment|Hash):[^\r\n\\]*)?${NL})*[ \t]*[A-Za-z0-9+/=]{16,}(?:[ \t]*${NL}[ \t]*[A-Za-z0-9+/=]{16,})*)(?=\r?$|["'\\…]|\.\.\.)`,
      'gm',
    ),
  },
  { type: 'bearer-token', re: /bearer\s+[A-Za-z0-9._\-+/=]{16,}/gi },
  // A letter right before the prefix means it ends a word (task-..., disk-...): the one place a match may not start.
  { type: 'api-key', re: /(?:^|[^A-Za-z]|%[0-9A-Fa-f]{2})(?<secret>sk-[A-Za-z0-9_\-]{16,})/g },
  { type: 'stripe-key', re: /(?:^|[^A-Za-z]|%[0-9A-Fa-f]{2})(?<secret>(?:sk|rk)_live_[A-Za-z0-9_\-]{16,})/g },
  // GitHub: personal (ghp_), OAuth (gho_), user-to-server (ghu_), server-to-server (ghs_), refresh (ghr_), fine-grained.
  { type: 'github-token', re: /gh[pousr]_[A-Za-z0-9]{20,}/g },
  { type: 'github-token', re: /github_pat_[A-Za-z0-9_]{20,}/g },
  // AWS access key ids, long-lived (AKIA) and temporary (ASIA): the exact 20 characters, so ASIAPACIFICREGION stays.
  { type: 'aws-key', re: /(?:\b|%[0-9A-Fa-f]{2})(?<secret>(?:AKIA|ASIA)[0-9A-Z]{16})\b/g },
  { type: 'google-api-key', re: /AIza[A-Za-z0-9_\-]{30,}/g },
  { type: 'google-api-key', re: /AQ\.Ab[A-Za-z0-9_\-]{30,}/g },
  { type: 'google-oauth', re: /1\/\/[0-9A-Za-z_\-]{20,}/g },
  { type: 'meta-token', re: /EAA[A-Za-z0-9]{20,}/g },
  // Telegram bot tokens: the issued shape (AA...) and the documented one, length-anchored so a time or host:port stays.
  { type: 'telegram-token', re: /\b\d{6,10}:(?:AA[A-Za-z0-9_\-]{30,}|[A-Za-z0-9_\-]{34,35})\b/g },
  { type: 'slack-token', re: /xox[abprs]-[A-Za-z0-9\-]{10,}/g },
  { type: 'slack-token', re: /xapp-[A-Za-z0-9\-]{10,}/g },
  { type: 'jwt', re: /(?<![A-Za-z0-9_\-])eyJ[A-Za-z0-9_\-]{16,8192}\.[A-Za-z0-9_\-]{16,8192}\.[A-Za-z0-9_\-]{16,8192}/g },
  // A base64 JSON object with no dots (a Cloudflare tunnel token): eyJ is base64 for {", the 40 characters tell it from a fragment.
  { type: 'base64-json-token', re: /(?<![A-Za-z0-9_\-+/])eyJ[A-Za-z0-9_\-+/]{40,}={0,2}/g },
  // scheme://user:password@host: the credentials go, the host stays. No / in them, so a URL with an @ in its path stays.
  { type: 'url-credentials', re: /(?<![a-zA-Z0-9+\-.])[a-zA-Z][a-zA-Z0-9+\-.]{0,31}:\/\/(?<secret>[^:/\s@]+:[^@\s/]+)@[^\s]+/g },
  // Provider env vars, so OPENAI_API_KEY=anything triggers even without an sk- shape.
  {
    type: 'env-secret',
    re: new RegExp(
      String.raw`(?:ANTHROPIC_API_KEY|OPENAI_API_KEY|OPENROUTER_API_KEY|VOYAGE_API_KEY|MISTRAL_API_KEY|GROQ_API_KEY|HF_TOKEN|HUGGINGFACE_TOKEN|AWS_(?:SECRET_)?ACCESS_KEY[A-Z_]*|GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN|GOOGLE_API_KEY|GEMINI_API_KEY|OLLAMA_API_KEY)(?:\\*")?\s*[=:]\s*${VALUE}`,
      'gi',
    ),
    value: true,
  },
  // Any *_KEY / *_TOKEN / *_SECRET / *_PASSWORD / *_CREDENTIAL(S) / *_PRIVATE_KEY assignment. Uppercase only, the
  // environment-variable convention: max_token = 100 and session_key: str are code.
  {
    type: 'env-secret',
    re: new RegExp(String.raw`(?<![A-Za-z0-9_])[A-Z][A-Z0-9_]{0,63}_(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|PRIVATE_KEY)(?:\\*")?\s*[=:]\s*${VALUE}`, 'g'),
    value: true,
  },
  // One step outside those: the other half of an S3 pair, passphrases, signing keys, pepper and salt.
  {
    type: 'env-secret',
    re: new RegExp(String.raw`(?<![A-Za-z0-9_])[A-Z][A-Z0-9_]{0,63}_(?:KEY_ID|PASSPHRASE|SIGNING_KEY|PEPPER|SALT)(?:\\*")?\s*[=:]\s*${VALUE}`, 'g'),
    value: true,
  },
  // Auth-bearing headers and password pairs: X-Api-Key, Private-Token, Authorization, "password": "...". A key or
  // token suffix alone is no secret (Idempotency-Key), so it needs an auth word before it.
  {
    type: 'auth-header',
    re: /(?:authentication|authorization|credentials?|password|passwd|apikey|accountkey|authtoken|(?:client|consumer|app)[-_]secret|(?:api|auth|access|secret|security|private|session|refresh|client|consumer|subscription|app|bearer)[-_](?:key|token))(?:\\*")?\s*[=:]\s*(?:\\*")?(?<secret>(?:(?:basic|bearer|digest|token|apikey)\s+)?"?[A-Za-z0-9._~+/=-]{8,})/gi,
    value: true,
  },
  // A bare token key: a longer floor (32), as tokenizer output and short literals use the same word.
  { type: 'auth-header', re: /(?:^|[^A-Za-z0-9_-])(?<secret>token(?:\\*"|')?\s*[=:]\s*(?:\\*"|')?[A-Za-z0-9._~+/=-]{32,})/gi },
];

/**
 * A value after `password =` or `API_KEY=` that is code or a placeholder and not a secret: a shell or
 * environment reference, an angle-bracket or xxxx placeholder, an already redacted marker, and a name or a
 * call (`getPassword(user)`, `user.password`, `validatedPassword`: letters only, with a dot, an underscore,
 * a lower-then-upper step, a call or a type such as Optional[str]). A word with a digit in it is never a name.
 */
function looksLikeCode(value: string, next: string): boolean {
  const v = value.replace(/^\\*"/, '').replace(/^(?:basic|bearer|digest|token|apikey)\s+/i, '').replace(/^"/, '');
  if (/^(?:\$|%\w+%|<|process\.env|os\.(?:environ|getenv)|ENV\[|env\(|getenv)/i.test(v)) return true;
  if (/^(?:x{4,}|\*{3,}|\.{3}|your[-_ ]|placeholder|\[redacted)/i.test(v)) return true;
  if (/^[A-Za-z_][A-Za-z_.]*(?:\(.*\))?$/.test(v)) return /[_.]/.test(v) || /[a-z][A-Z]/.test(v) || next === '(' || next === '[' || next === '<' || v.endsWith(')');
  return false;
}

/** `text` with the secrets in it replaced, and how many of each type. Text with none is returned as it is. */
export function scrub(text: string): { text: string; hits: Hits } {
  const hits: Hits = {};
  let out = text;
  for (const rule of RULES) {
    out = out.replace(rule.re, (...args: unknown[]) => {
      const hasGroups = typeof args.at(-1) === 'object';
      const groups = (hasGroups ? args.at(-1) : undefined) as Record<string, string | undefined> | undefined;
      const input = args.at(hasGroups ? -2 : -1) as string;
      const offset = args.at(hasGroups ? -3 : -2) as number;
      const match = args[0] as string;
      const secret = groups?.secret ?? groups?.quoted ?? groups?.bare;
      if (rule.value && looksLikeCode(secret ?? match, input[offset + match.length] ?? '')) return match;
      hits[rule.type] = (hits[rule.type] ?? 0) + 1;
      // Only the secret goes; what is around it (the key, the scheme, the host) stays.
      return secret === undefined ? redactionMarker(rule.type) : match.replace(secret, redactionMarker(rule.type));
    });
  }
  return { text: out, hits };
}

/** Where secrets were removed, as Activity lists it. */
export interface Redaction {
  at: number;
  /** What the text was for: "finding f1.json", "a task note", "a guardrail". */
  where: string;
  hits: Hits;
}

/** Removals kept for Activity. */
const KEPT = 20;

/** Counts the secrets scrub() took out, by place and type, and keeps the latest for Activity. Never holds text. */
export class Redactions {
  #file: string | null;
  #write: Write;
  #now: () => number;
  #total = 0;
  #recent: Redaction[] = [];
  #saves = serial();
  #pending: Promise<unknown> = Promise.resolve();

  private constructor(file: string | null, options: { write?: Write; now?: () => number }) {
    this.#file = file;
    this.#write = options.write ?? writeAtomically;
    this.#now = options.now ?? Date.now;
  }

  /** A ledger kept in `file`; one that cannot be read starts empty. */
  static async load(file: string, options: { write?: Write; now?: () => number } = {}): Promise<Redactions> {
    const ledger = new Redactions(file, options);
    try {
      const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (raw && typeof raw === 'object') {
        const r = raw as { total?: unknown; recent?: unknown };
        if (typeof r.total === 'number' && Number.isFinite(r.total) && r.total >= 0) ledger.#total = Math.floor(r.total);
        if (Array.isArray(r.recent)) ledger.#recent = r.recent.map(toRedaction).filter((x): x is Redaction => x !== null).slice(0, KEPT);
      }
    } catch {
      // No ledger yet, or one that cannot be read: start empty.
    }
    return ledger;
  }

  /** A ledger that is not written anywhere, for where nothing keeps one (the demo, tests). */
  static none(options: { now?: () => number } = {}): Redactions {
    return new Redactions(null, options);
  }

  /** Notes that `hits` were taken out of the text for `where`; nothing is recorded for no hits. */
  record(where: string, hits: Hits): void {
    const count = Object.values(hits).reduce((a, b) => a + b, 0);
    if (count === 0) return;
    this.#total += count;
    this.#recent = [{ at: this.#now(), where, hits: { ...hits } }, ...this.#recent].slice(0, KEPT);
    if (this.#file) this.#pending = this.#saves(() => this.#save()).catch(() => undefined);
  }

  /** Resolves once the writes made so far are on disk. */
  async saved(): Promise<void> {
    await this.#pending;
  }

  async #save(): Promise<void> {
    await this.#write(this.#file!, `${JSON.stringify({ total: this.#total, recent: this.#recent }, null, 2)}\n`);
  }
}

function toRedaction(raw: unknown): Redaction | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { at?: unknown; where?: unknown; hits?: unknown };
  if (typeof r.at !== 'number' || typeof r.where !== 'string' || !r.hits || typeof r.hits !== 'object') return null;
  const hits: Hits = {};
  for (const [type, n] of Object.entries(r.hits)) if (typeof n === 'number' && Number.isFinite(n) && n > 0) hits[type] = n;
  return { at: r.at, where: r.where.slice(0, 120), hits };
}

/** What a store does with a text it scrubbed: the sink the ledger's record() fits. */
export type ScrubSink = (where: string, hits: Hits) => void;

/** `text` scrubbed, with what was removed reported to `sink` as coming from `where`. */
export function scrubFor(text: string, where: string, sink?: ScrubSink): string {
  const out = scrub(text);
  sink?.(where, out.hits);
  return out.text;
}
