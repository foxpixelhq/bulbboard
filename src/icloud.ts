import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_URL } from './brand.ts';
import type { Runner } from './run.ts';

/**
 * Bulbboard's own folder can sit in iCloud Drive (~/Documents, ~/Desktop). With Optimize Mac Storage
 * on, iCloud moves files nobody opened lately out to the cloud and leaves "dataless" placeholders.
 * Bulbboard started as a login item cannot download them, so reading one fails: the page answered
 * a bare {"error":"Not found"} while the API kept working. This finds such files and says what to do.
 */

/**
 * What Bulbboard reads to run: its code, its page and the packages both load. The code is src/ in a clone
 * and lib/ in the npm package; the one that is not there is not a complaint (see evictedFiles).
 */
const NEEDED = ['package.json', 'bin', 'src', 'lib', 'public', 'node_modules'];
const EXAMPLES = 3;

export const ICLOUD_HINT =
  'Turn off Optimize Mac Storage (System Settings › Apple Account › iCloud › iCloud Drive), or select the folder in Finder ' +
  'and choose Download Now (Keep Downloaded keeps it on this Mac).';

export interface EvictedFiles {
  count: number;
  /** A few of them, relative to the folder. */
  examples: string[];
}

/**
 * The files in Bulbboard's folder that iCloud Drive moved to the cloud. `find -flags +dataless` reads
 * only metadata, so the check downloads nothing. null when it could not be told (find failed or timed out).
 */
export async function evictedFiles(root: string, run: Runner, timeoutMs = 15_000, platform = process.platform): Promise<EvictedFiles | null> {
  if (platform !== 'darwin') return { count: 0, examples: [] };
  const result = await run('find', [...NEEDED.map((p) => path.join(root, p)), '-flags', '+dataless', '-type', 'f', '-print'], { timeoutMs });
  if (result.spawnError || result.timedOut) return null;
  const files = result.stdout.split('\n').filter(Boolean);
  // find exits 1 for a path that is missing (bin in an old checkout); any other complaint means it could not look.
  const complaints = result.stderr.split('\n').filter((line) => line.trim() && !/No such file or directory/.test(line));
  if (files.length === 0 && result.code !== 0 && complaints.length > 0) return null;
  return { count: files.length, examples: files.slice(0, EXAMPLES).map((f) => path.relative(root, f)) };
}

/** What happened, in a sentence, without the hint. */
export function evictedText(root: string, evicted: EvictedFiles): string {
  const files = evicted.count === 1 ? '1 file' : `${evicted.count} files`;
  const examples = evicted.examples.length ? `, ${evicted.examples.join(', ')}${evicted.count > evicted.examples.length ? ' and more' : ''}` : '';
  return `iCloud Drive moved ${files} of Bulbboard out of this Mac (${root}${examples}). Started as a login item, Bulbboard cannot download them.`;
}

/**
 * Why Bulbboard could not read one of its own files, for the person at the page: iCloud first, then
 * macOS privacy (a login item may lose access to ~/Documents), then the bare error.
 */
export async function unreadableReason(file: string, error: unknown, root: string, run: Runner, platform = process.platform): Promise<string> {
  const evicted = await evictedFiles(root, run, undefined, platform);
  if (evicted && evicted.count > 0) return `${evictedText(root, evicted)} ${ICLOUD_HINT}`;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'EPERM' || code === 'EACCES') {
    return (
      `macOS did not let Bulbboard read ${file} (${code}). Allow node in System Settings › Privacy & Security › ` +
      'Files and Folders, or move Bulbboard out of Documents and Desktop.'
    );
  }
  return `Bulbboard could not read ${file}${code ? ` (${code})` : ''}.`;
}

/** At startup, says in the server log when iCloud Drive moved Bulbboard's own files out of this Mac. */
export async function warnIfEvicted(root: string, run: Runner, log: (line: string) => void = console.error, platform = process.platform): Promise<void> {
  const evicted = await evictedFiles(root, run, undefined, platform);
  if (evicted && evicted.count > 0) log(`${evictedText(root, evicted)} ${ICLOUD_HINT}`);
}

/** Where the page's help link goes: the page on macOS, iCloud and Bulbboard's own folder. */
export const UNREADABLE_HELP = `${REPO_URL}/blob/main/docs/macos-folders.md`;

/** Where the page's own files are: public/ beside src/ in a clone and lib/ in the npm package. */
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
/** The lamp block of styles.css (docs/lamps.md): the one place a lamp is drawn, between these two comments. */
const LAMP_BLOCK = /\/\* lamp block: begin \*\/[\s\S]*?\/\* lamp block: end \*\//;
const lampStyleCache = new Map<string, string>();

/**
 * The CSS the lamps of this page are drawn with, read from the page's own files and not copied: the palette
 * (palette.css: the colours, the lamp's looks and its size tokens) and the lamp block of styles.css (the component).
 * A page that does not load stylesheets (the files it would load may be the ones that cannot be read) carries them
 * inline. What was read once is kept, so a file that iCloud moves away later is no loss; when none was ever read
 * (the very files are the ones that cannot be), the page has no lamps and still says why. Empty text then.
 */
export function lampStyles(publicDir = PUBLIC_DIR): string {
  const kept = lampStyleCache.get(publicDir);
  if (kept !== undefined) return kept;
  try {
    const block = LAMP_BLOCK.exec(readFileSync(path.join(publicDir, 'styles.css'), 'utf8'))?.[0];
    if (!block) return '';
    const css = `${readFileSync(path.join(publicDir, 'palette.css'), 'utf8')}\n${block}`;
    lampStyleCache.set(publicDir, css);
    return css;
  } catch {
    return '';
  }
}

/**
 * The status screen's board of lamps (public/status.js) for an error: every lamp a small Calling lamp, as lamp() in
 * public/dom.js writes it (the class, data-state and aria-hidden of the component; lampStyles draws it), rose with a
 * ring, pulsing, as the three looks of the lamps say a thing you must act on (docs/features.md, The lamps).
 */
function errorLamps(columns = 16, rows = 5): string {
  const column = `<span class="column">${'<span class="lamp small" data-state="waiting" aria-hidden="true"></span>'.repeat(rows)}</span>`;
  return column.repeat(columns);
}

/**
 * The page that says why the dashboard cannot load, in the status screen's look: the lamps, the title,
 * the reason in a line, and a link to help. It needs nothing but itself: no styles.css, no script (the
 * files it would load may be the ones that cannot be read), so it carries its styles inline, the lamps' from
 * the page's own files (lampStyles) and the rest its own. `lamps` is lampStyles of the folder the page is served from.
 */
export function unreadablePage(reason: string, lamps = lampStyles()): string {
  const text = reason.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bulbboard cannot load</title>
<style>
${lamps}
  :root { color-scheme: dark; }
  @media (prefers-color-scheme: light) { :root { color-scheme: light; } }
  * { box-sizing: border-box; }
  html, body { background: var(--night); }
  body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center;
    padding: 48px 16px 9vh; color: var(--ink); text-align: center; font: 400 15px/1.55 system-ui, -apple-system, sans-serif;
    -webkit-font-smoothing: antialiased; }
  /* The board of the status screen (.status-board in styles.css): the small lamp's outer size and 6 px between two, dimmed. */
  .board { --pitch: calc(var(--lamp-outer-small) + 6px); --board-dim: 0.55; display: flex; padding: 16px 18px; border: 1px solid var(--line);
    border-radius: 14px;
    background: radial-gradient(circle at 50% 50%, var(--board-socket-hi) 0 1.5px, var(--board-socket-lo) 4.5px, transparent 5.5px) 0 0 / var(--pitch) var(--pitch),
      radial-gradient(120% 140% at 50% 0%, var(--board-hi) 0%, var(--panel) 55%, var(--board-lo) 100%);
    background-origin: content-box, border-box; background-clip: content-box, border-box; box-shadow: var(--menu-shadow); }
  .lit { display: flex; opacity: var(--board-dim); }
  .column { display: flex; flex-direction: column; }
  .lit .lamp { margin: calc((var(--pitch) - var(--lamp-size-small)) / 2); }
  h1 { margin: 36px 0 0; max-width: 34rem; font-size: clamp(21px, 1.1rem + 0.7vw, 28px); font-weight: 600; letter-spacing: -0.012em;
    line-height: 1.2; text-wrap: balance; }
  .detail { max-width: 46ch; margin: 10px 0 0; color: var(--ink-soft); text-wrap: pretty; }
  .then { margin: 14px 0 0; color: var(--ink-faint); font-size: 13px; }
  a { display: inline-block; margin-top: 18px; padding: 3px 10px; border: 1px solid var(--mauve); border-radius: 5px;
    color: var(--ink-soft); font-size: 12.5px; text-decoration: none; }
  a:hover { border-color: var(--accent-ink); color: var(--accent-ink); }
  a:focus-visible { outline: 2px solid var(--accent-ink); outline-offset: 2px; }
  @media (max-width: 480px) { .board { --pitch: calc(var(--lamp-outer-small) + 4px); } .column:nth-child(n + 15) { display: none; } }
</style>
</head>
<body>
<div class="board" aria-hidden="true"><div class="lit">${errorLamps()}</div></div>
<h1>Bulbboard cannot load its page</h1>
<p class="detail">${text}</p>
<p class="then">Reload this page when that is done.</p>
<a href="${UNREADABLE_HELP}" target="_blank" rel="noreferrer">How to fix it</a>
</body>
</html>
`;
}
