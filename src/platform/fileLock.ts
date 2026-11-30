// File locks a heavy run holds (src/heavyRun.ts): flock(2) taken by open(2) itself, so a lock is held by the
// open descriptor and the kernel frees it when the process ends in any way. Node has no flock call; on
// macOS (and the BSDs) open takes the lock with O_EXLOCK or O_SHLOCK, which Node passes through as numbers.

/** The open(2) flags that take a lock as the file opens. */
export interface LockFlags {
  exclusive: number;
  shared: number;
}

/**
 * macOS's O_EXLOCK and O_SHLOCK; Node's fs.constants leaves them out. Checked against the SDK's header,
 * MacOSX.sdk/usr/include/sys/fcntl.h: `#define O_SHLOCK 0x00000010 /* open with shared file lock *\/` and
 * `#define O_EXLOCK 0x00000020 /* open with exclusive file lock *\/`. test/heavyRun.test.ts compares them
 * with the header when the SDK is installed.
 */
const DARWIN: LockFlags = { exclusive: 0x20, shared: 0x10 };

/** The flags for this system, or null where open cannot take a lock (Linux, Windows: no port yet). */
export function lockOpenFlags(os: NodeJS.Platform = process.platform): LockFlags | null {
  return os === 'darwin' ? DARWIN : null;
}
