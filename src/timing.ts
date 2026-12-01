/** Every poll interval, timeout and cache age in one place. */
export const TIMING = {
  poll: {
    sessionsMs: 5_000,
    reposMs: 60_000,
    mcpMs: 300_000,
    findingsMs: 5_000,
    limitsMs: 15_000,
    /** Once Claude Code is found and signed in and the setup guide is done; see setupIntervalMs. */
    setupMs: 600_000,
    /** While something the setup guide waits for is missing, so the page notices a sign-in. */
    setupMissingMs: 60_000,
    tokensMs: 300_000,
    reviewsMs: 5_000,
    /** Load, memory and busy apps, for Adapt to the Mac (src/capacity.ts): ps and sysctl, a few ms. */
    machineMs: 20_000,
    /** Where the Mac app's notifications stand (src/appChannel.ts, STATUS_LINE): one line on a local socket, only while a page looks. */
    appNotificationsMs: 10_000,
    /** Whether gh holds a github.com login for push-branch (src/ghReady.ts): a local read, only while that setting is on and a page looks. */
    ghReadyMs: 300_000,
  },
  /** The findings, reviews, repos and setup pollers stand still once nobody asked for the state this long. */
  idleAfterMs: 120_000,
  /** How long a request that wakes them waits for their runs, so the CLI does not read old data. */
  wakeWaitMs: 3_000,
  repos: {
    /** git status of a repo without a live session; one with a session is read every poll. */
    quietStatusMs: 300_000,
    /** remote.origin.url and whether iCloud Drive moved git's or npm's files out (find -flags). */
    slowMs: 600_000,
  },
  timeout: {
    claudeMs: 20_000,
    mcpMs: 90_000,
    gitMs: 10_000,
    /** git status of a session's worktree for the line "where it stopped" (src/whereStopped.ts). */
    worktreeMs: 3_000,
    /** `claude --bg` can take a while to print its id on a cold start. */
    startMs: 60_000,
    /**
     * A `claude agents` or `claude --bg` while Claude Code's background service may still have to start
     * (src/sources/claude.ts, BackgroundService): the first start can take 45 s (anthropics/claude-code
     * #80093), and since 2.1.246 Claude Code waits about two minutes for a service that is up but slow.
     * Only until one call has reached the service; later calls keep claudeMs and startMs.
     */
    serviceStartMs: 150_000,
    /** Asking whatever holds the port whether it is a running Bulbboard. */
    probeMs: 2_000,
    /**
     * The lsof of who listens on the port, before the token goes there: the bulbboard command's, and
     * npm start's when the port is taken (is it a Bulbboard already?). At load 40 to 100 lsof took more
     * than 5 s; it is asked once more if it does not finish (listenerProblem).
     */
    portOwnerMs: 15_000,
    /** Exporting a repo for a review: git archive of a large tree takes a while. */
    reviewExportMs: 120_000,
  },
  packages: { concurrency: 2, timeoutMs: 90_000, maxAgeMs: 12 * 3_600_000 },
  /** Usage readings older than this are ignored and pruned by the status line script. */
  limitsMaxAgeMs: 8 * 86_400_000,
} as const;
