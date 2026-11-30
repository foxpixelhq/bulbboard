// @ts-check
// Before the page sends the token, the server on the port proves that it holds the token too.
//
// A page left open keeps asking the port after Bulbboard stops, and whatever takes the port then
// (a program of another account) would get the token with the next request. So before every request
// that carries the token, the page sends a fresh random nonce to /api/hello?name=bulbboard, the server
// answers HMAC-SHA256(token, "bulbboard-hello:<port>:<nonce>"), and the page sends the token only when that
// matches what it computes itself with WebCrypto. A program without the token cannot make the answer;
// the port in it keeps a program from passing on the answer of a Bulbboard on another port.
//
// A proof is good only for a moment (PROOF_FRESH_MS), and only until a request fails: tokenGate is
// the one way the page sends the token, and holds it to that.
//
// Only at 127.0.0.1: at localhost the browser may reach a program on ::1 that hands the nonce on to
// the real Bulbboard on 127.0.0.1 and its answer back, which would pass. Plain functions, so the
// tests run them in Node against the real server.

import { CLI } from './brand.js';

const NONCE_BYTES = 24;
/** A program that takes the port and never answers must not hold the page up for good. */
const TIMEOUT_MS = 10_000;

/** @typedef {'ok' | 'down' | 'impostor' | 'host' | 'unsupported'} Outcome What proveServer found. */
/** @typedef {{ wall: number, mono: number, epoch: number }} Proof When a proof's question left, on both clocks, and in which epoch. */

/** @type {(bytes: Uint8Array) => string} */
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Whether the server at `origin` holds `token`: 'ok', or why the token must not go there: 'down' (no
 * answer), 'impostor' (an answer without the proof), 'host' (not at 127.0.0.1), 'unsupported' (no WebCrypto).
 * @param {string} token
 * @param {string} origin
 * @param {typeof fetch} [fetchImpl]
 * @param {Crypto | undefined} [cryptoImpl]
 * @returns {Promise<Outcome>}
 */
export async function proveServer(token, origin, fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto) {
  const where = new URL(origin);
  if (where.hostname !== '127.0.0.1') return 'host';
  if (!cryptoImpl?.subtle || typeof cryptoImpl.getRandomValues !== 'function') return 'unsupported';
  const nonce = hex(cryptoImpl.getRandomValues(new Uint8Array(NONCE_BYTES)));
  let res;
  try {
    res = await fetchImpl(`${where.origin}/api/hello?nonce=${nonce}&name=${CLI}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return 'down';
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || typeof body?.proof !== 'string') return 'impostor';
  const encode = (/** @type {string} */ text) => new TextEncoder().encode(text);
  const key = await cryptoImpl.subtle.importKey('raw', encode(token), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const port = Number(where.port) || 80;
  const expected = hex(new Uint8Array(await cryptoImpl.subtle.sign('HMAC', key, encode(`${CLI}-hello:${port}:${nonce}`))));
  return body.proof === expected ? 'ok' : 'impostor';
}

/**
 * How long after its question a proof clears the token: older, and the page asks again first. The page
 * hands a request to the browser at most that long after the question, so a program that takes the port
 * later than that has to wait for the next proof. What the gate cannot bound is the browser's own time
 * between being handed a request and putting it on the wire (docs/security-model.md).
 */
export const PROOF_FRESH_MS = 1000;

/** How often the page asks for the state while the server answers, and so how often it proves the server (app.js). */
export const POLL_MS = 4000;
/**
 * A redraw starts a read of its own (a waiting session's screen, a finding's evidence, a review's report,
 * the setup guide's lists) only when the server proved itself this recently, as it does on every poll.
 * Longer ago, the page may have lost touch (Bulbboard stopped, the Mac slept, the tab froze), and the
 * read waits for the next poll, which proves the server first.
 */
export const IN_TOUCH_MS = POLL_MS + 2000;
/**
 * Whether an answer with this HTTP status voids the proof (the page asks again before the token goes
 * out). A refused token (401, 403) means the server is not the Bulbboard the page holds the token
 * for. Ordinary errors (400, 404, 409, 503 and the like) come from a server that has just proved it holds
 * the token: they say the request was wrong, and voiding the proof for them would only stall the
 * requests that run alongside. (An answer that is no JSON voids it too: the page decides that.)
 */
/** @type {(status: number) => boolean} */
export const statusVoidsProof = (status) => status === 401 || status === 403;
/** Proofs asked in a row for one request before the page gives up, too slow to use one in time ('slow'). */
const PROOF_TRIES = 3;

/**
 * The page's one way to send `token` to `origin`: every request and terminal socket that carries it goes
 * through `send(use, { abortable })`, which calls `use(token, signal)` only with a fresh proof
 * (proveServer) and throws why not otherwise: 'impostor', 'down', 'host', 'unsupported', 'slow' (every
 * proof came back too old) or 'unsettled' (another request failed while this one waited).
 *
 * - Each request gets a proof of its own; requests made while one is on its way share it.
 * - A proof clears the token for PROOF_FRESH_MS after its question left, on both clocks: Date.now()
 *   for the gaps performance.now() does not count (a Mac that slept), performance.now() for a wall
 *   clock that was set back. An answer that came later than that (a page under load) is asked again.
 * - After a request failed (`use` threw or rejected, or the caller says so with distrust()), no proof
 *   asked before counts any more, so the token waits for an /api/hello that left after the failure.
 * - cutOff() does that and also aborts `signal` for every abortable request on its way, when the poll
 *   fails. A request that is not abortable (a write: it may already have done its work) gets a signal
 *   that never aborts, and waits for its answer; the next one still needs a new proof.
 * - age() says how long ago the question of the last good proof left; Infinity after a failure.
 * @param {string} token
 * @param {string} origin
 * @param {{ fetchImpl?: typeof fetch, cryptoImpl?: Crypto, wall?: () => number, mono?: () => number }} [options] tests replace the network, WebCrypto and the clocks
 */
export function tokenGate(
  token,
  origin,
  { fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto, wall = () => Date.now(), mono = () => performance.now() } = {},
) {
  /** Goes up with every failure; a proof asked before it does not count. */
  let epoch = 0;
  /**
   * When the question of the last good proof left, or null when none counts.
   * @type {Proof | null}
   */
  let last = null;
  /**
   * The proof on its way, shared by the requests made meanwhile.
   * @type {Promise<Proof> | null}
   */
  let proving = null;
  let cut = new AbortController();

  /** @type {(t: Proof) => number} */
  const since = (t) => {
    const w = wall() - t.wall;
    const m = mono() - t.mono;
    // A clock that went back cannot say how long it has been.
    return w < 0 || m < 0 ? Infinity : Math.max(w, m);
  };

  const distrust = () => {
    epoch += 1;
    last = null;
  };

  const prove = () => {
    proving ??= (async () => {
      const asked = { wall: wall(), mono: mono(), epoch };
      const outcome = await proveServer(token, origin, fetchImpl, cryptoImpl);
      if (outcome !== 'ok') {
        distrust();
        throw new Error(outcome);
      }
      if (asked.epoch === epoch) last = asked;
      return asked;
    })().finally(() => {
      proving = null;
    });
    return proving;
  };

  return {
    /**
     * @template T
     * @param {(token: string, signal: AbortSignal) => Promise<T>} use
     * @param {{ abortable?: boolean }} [options]
     * @returns {Promise<T>}
     */
    async send(use, { abortable = true } = {}) {
      let why = 'slow';
      for (let tries = 0; tries < PROOF_TRIES; tries++) {
        const proof = await prove();
        // A failure elsewhere voids the proof; one that is merely too old says the page is slow. Neither
        // is a failure of this request, so neither makes the next requests start from scratch.
        if (proof.epoch !== epoch) {
          why = 'unsettled';
          continue;
        }
        if (since(proof) > PROOF_FRESH_MS) {
          why = 'slow';
          continue;
        }
        // Nothing between the check and the call: the token goes out on this proof or not at all.
        try {
          return await use(token, abortable ? cut.signal : new AbortController().signal);
        } catch (err) {
          distrust();
          throw err;
        }
      }
      throw new Error(why);
    },
    distrust,
    cutOff() {
      distrust();
      cut.abort(new Error('cut off'));
      cut = new AbortController();
    },
    age: () => (last ? since(last) : Infinity),
  };
}
