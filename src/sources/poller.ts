export interface Snapshot<T> {
  /** Last good data. Kept when a later attempt fails, so the panel can show it as stale. */
  data: T | null;
  updatedAt: number | null;
  attemptedAt: number | null;
  error: string | null;
  running: boolean;
}

/**
 * Whether anyone asked for the state lately (the page polls every few seconds; the CLI asks now and
 * then). A poller given one stands still once nobody asked for `idleMs`, and runs again as soon as
 * someone asks: what only the page shows is not read for nobody.
 */
export class Demand {
  #idleMs: number;
  #now: () => number;
  #last: number;
  #parked = new Set<() => Promise<void>>();

  constructor(idleMs: number, now: () => number = Date.now) {
    this.#idleMs = idleMs;
    this.#now = now;
    this.#last = now();
  }

  get active(): boolean {
    return this.#now() - this.#last < this.#idleMs;
  }

  /**
   * Someone asked for the state: wakes every poller that stood still. Settles once their runs end;
   * null when none stood still.
   */
  asked(): Promise<void> | null {
    this.#last = this.#now();
    if (this.#parked.size === 0) return null;
    const woken = [...this.#parked];
    this.#parked.clear();
    return Promise.all(woken.map((wake) => wake())).then(() => {});
  }

  /** A poller that stands still until the next ask. */
  park(wake: () => Promise<void>): void {
    this.#parked.add(wake);
  }
}

/**
 * Re-runs a fetch on an interval. A new run starts only after the previous one finished,
 * so a slow CLI never piles up processes.
 */
export class Poller<T> {
  readonly name: string;
  #fetch: () => Promise<T>;
  #intervalMs: number | (() => number);
  #onData: ((data: T) => void) | undefined;
  #now: () => number;
  #demand: Demand | undefined;
  #snapshot: Snapshot<T> = { data: null, updatedAt: null, attemptedAt: null, error: null, running: false };
  #inflight: Promise<void> | null = null;
  /** When the run whose data is kept began: the data is no older than that. */
  #dataFrom: number | null = null;
  /** The run that follows the one in flight, for the refreshes asked while it ran; null when none was asked. */
  #again: Promise<void> | null = null;
  /** While onData runs. */
  #delivering = false;
  #timer: NodeJS.Timeout | null = null;
  #stopped = true;
  /** Standing still: nobody asked for the state when its timer came (see Demand). */
  #parked = false;

  constructor(
    name: string,
    fetch: () => Promise<T>,
    options: {
      /** A function is read after each run, so the interval can follow what the run found. */
      intervalMs: number | (() => number);
      onData?: (data: T) => void;
      now?: () => number;
      demand?: Demand;
    },
  ) {
    this.name = name;
    this.#fetch = fetch;
    this.#intervalMs = options.intervalMs;
    this.#onData = options.onData;
    this.#now = options.now ?? Date.now;
    this.#demand = options.demand;
  }

  get snapshot(): Snapshot<T> {
    return { ...this.#snapshot };
  }

  start(): void {
    this.#stopped = false;
    void this.refresh();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /**
   * Runs now. While a run is in flight, one more run starts right after it: the one in flight began
   * before this call and may have read what was there before the change the caller is refreshing for
   * (a session started, a file written). Every refresh asked meanwhile shares that one run. A refresh
   * from onData is answered by the run that just read: one more after it would poll without a pause.
   */
  /** When the run whose data is kept began (the data shows nothing older); null before the first good run. */
  get dataFrom(): number | null {
    return this.#dataFrom;
  }

  /** The run in flight, to wait for instead of asking for another (refresh queues one more after it); null when none runs. */
  get inflight(): Promise<void> | null {
    return this.#inflight;
  }

  refresh(): Promise<void> {
    if (this.#inflight && this.#delivering) return this.#inflight;
    if (this.#inflight) {
      this.#again ??= this.#inflight.then(() => {
        this.#again = null;
        return this.refresh();
      });
      return this.#again;
    }
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#parked = false;
    this.#snapshot.running = true;
    const began = this.#now();
    this.#snapshot.attemptedAt = began;
    this.#inflight = this.#fetch()
      .then((data) => {
        this.#snapshot.data = data;
        this.#snapshot.updatedAt = this.#now();
        this.#dataFrom = began;
        this.#snapshot.error = null;
        this.#delivering = true;
        try {
          this.#onData?.(data);
        } finally {
          this.#delivering = false;
        }
      })
      .catch((err: unknown) => {
        this.#snapshot.error = err instanceof Error ? err.message : String(err);
      })
      .finally(() => {
        this.#snapshot.running = false;
        this.#inflight = null;
        if (!this.#stopped) this.#timer = setTimeout(() => this.#tick(), typeof this.#intervalMs === 'function' ? this.#intervalMs() : this.#intervalMs);
      });
    return this.#inflight;
  }

  #tick(): void {
    this.#timer = null;
    if (this.#demand && !this.#demand.active) {
      this.#parked = true;
      this.#demand.park(this.#wake);
      return;
    }
    void this.refresh();
  }

  #wake = (): Promise<void> => {
    if (!this.#parked || this.#stopped) return Promise.resolve();
    return this.refresh();
  };
}
