// The page's proof before it sends the token (public/handshake.js, /api/hello in src/server.ts), as a test of the real
// server code in this process sees it: what the page asked of whom, and the waits for it. Actions first, then reads.
import { type App, type Asked, type InServer, expect } from '../fixtures.ts';

/**
 * How long a test waits for the page's first draw, which it only sets up. A proof that comes back later than
 * PROOF_FRESH_MS is not used (handshake.js); after three in a row a poll fails and comes again 2 s later, so a few
 * seconds of a busy Mac can cost a first draw 15 s and more. The wait fails at once when the page says the server
 * did not prove itself (`honestly`), so a broken proof costs a second, not this long.
 */
export const FIRST_DRAW_MS = 60_000;

/**
 * The status screen's titles for a server that did not prove itself: a stranger, or (for a server that runs another
 * build than the page, or one too old to name its build) that build (public/version.js, explainOtherBuild).
 */
const UNPROVEN = ['Bulbboard did not prove it is yours', 'Bulbboard is older than this page', 'Bulbboard runs another version than this page'];

export const handshakeActions = (app: App, server: InServer) => {
  const page = app.page;
  const title = page.locator('#status-screen[open] #status-title');
  /**
   * What the page and the server saw, for a wait that ran out: a page that stands still (it answers nothing), one that
   * asks and gets no answer, and one that never asked fail alike otherwise.
   */
  const witness = async (): Promise<string> => {
    const says = page.evaluate(() => `${document.readyState}, ${document.visibilityState}, its status screen says "${document.querySelector('#status-screen[open] #status-title')?.textContent ?? ''}"`);
    const still = new Promise<string>((resolve) => setTimeout(() => resolve('stands still: no answer to a question of ours in 2 s'), 2_000));
    const last = server.asked.slice(-8).map((r) => `  ${Date.now() - r.at} ms ago ${r.by} ${r.url.split('?')[0]}${r.auth ? ' with the token' : ''}`);
    return [`the page: ${await Promise.race([says.catch((err: unknown) => String(err)), still])}`, `the server: ${server.asked.length} requests, ${server.unanswered()} not answered yet; the last ones:`, ...last].join('\n');
  };
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Loads the page anew from `url` and returns once it has taken the token out of the address bar (or had none to take). */
    async load(url: string) {
      // From a blank page: a link that differs from the last only after its # would otherwise move within the page.
      await page.goto('about:blank');
      await page.goto(url);
      await expect(page, 'the token left the address bar').not.toHaveURL(/token=/);
    },

    /**
     * Waits until `done` holds, on a server that can prove itself, failing at once when the page says it did not:
     * an honest server always can, so the wait would only run out its time.
     */
    async honestly(done: () => boolean | Promise<boolean>, what: string, timeout = FIRST_DRAW_MS) {
      let seen = '';
      await expect
        .poll(
          async () => {
            if (await done()) return (seen = 'done');
            const shown = (await title.count()) ? await title.textContent() : null;
            return (seen = shown && UNPROVEN.includes(shown) ? `the page says the server did not prove itself, which it can: ${shown}` : 'waiting');
          },
          { message: what, timeout },
        )
        .not.toBe('waiting')
        .catch(async (err: unknown) => {
          throw new Error(`${what}: not within ${timeout} ms\n${await witness()}`, { cause: err });
        });
      expect(seen, what).toBe('done');
    },

    /** The page asks the server again now, as when it is shown again, without waiting for an answer. */
    askNow: () => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange'))),

    /** Puts a token in both of the page's stores, as an older version of the page kept it. */
    storeTokenAsBefore: (token: string) =>
      page.evaluate((t) => {
        sessionStorage.setItem('bulbboard-token', t);
        localStorage.setItem('bulbboard-token', t);
      }, token),

    /**
     * Counts every terminal socket of the page that closed, from the next load on (`socketsClosed`): the count goes up
     * after the page's own handlers of the socket's error, and before its close handler.
     */
    watchSockets: () =>
      page.addInitScript(() => {
        const Native = window.WebSocket;
        const w = window as unknown as { socketsClosed: number };
        w.socketsClosed = 0;
        window.WebSocket = class extends Native {
          constructor(...args: ConstructorParameters<typeof WebSocket>) {
            super(...args);
            this.addEventListener('close', () => void w.socketsClosed++);
          }
        };
      }),

    /** Marks the page, so a test can tell whether it was loaded again since (`reloaded`). */
    mark: () => page.evaluate(() => void ((window as unknown as { beforeReload?: boolean }).beforeReload = true)),

    // -------------------------------------------------------------------------------------------------------
    // Reads
    // -------------------------------------------------------------------------------------------------------

    /** How many of the page's terminal sockets closed since it loaded (`watchSockets`). */
    socketsClosed: () => page.evaluate(() => (window as unknown as { socketsClosed: number }).socketsClosed),

    /** What the page's origin keeps in its two stores, as one string. */
    stores: () => page.evaluate(() => JSON.stringify([Object.entries(sessionStorage), Object.entries(localStorage)])),

    /** Whether the page was loaded again since `mark`, and is done loading, with no token in its address. */
    // A poll that lands in the middle of the navigation finds its execution context destroyed: that is "not loaded yet", so false.
    reloaded: () =>
      page
        .evaluate(() => (window as unknown as { beforeReload?: boolean }).beforeReload === undefined && document.readyState === 'complete' && !location.hash.includes('token='))
        .catch((err: unknown) => {
          if (/Execution context was destroyed|Target (page, context or browser has been )?closed|frame was detached/.test(String(err))) return false;
          throw err;
        }),

    /** The requests that reached the port from index `from` on. */
    since: (from = 0): Asked[] => server.asked.slice(from),

    /** Whether the page read the state with the token, from index `from` on. */
    readState: (from = 0) => server.asked.slice(from).some((r) => r.url === '/api/state' && r.auth === `Bearer ${server.token}` && r.by === 'bulbboard'),

    /** The requests from index `from` on that carried the token anywhere: its header, its address, a socket's protocol. */
    withToken: (from = 0, token = server.token): Asked[] => server.asked.slice(from).filter((r) => r.auth || r.url.includes(token) || r.protocol.includes(token)),

    /** The requests the other program on the port got from index `from` on. */
    toOther: (from = 0): Asked[] => server.asked.slice(from).filter((r) => r.by === 'other'),
  };
};

/** The paths of `asked`, for a message. */
export const paths = (asked: Asked[]): string[] => asked.map((r) => `${r.by} ${r.url}`);
