// CPU of the status screen, per engine: node test/visual/measure-status-cpu.ts (docs/testing.md).
// Not a test (no *.spec.ts, so test:visual does not run it): a measurement to repeat before and after a
// change to the status screen's animation (headless WebKit spent 20-27% of a core on it,
// Chromium 3-6%).
//
// Opens the page as the visual tests do (harness.ts, no server), shows one status mood, waits, then reads
// the CPU time of every process the browser started (ps, the same clock Activity Monitor uses) at the
// start and the end of the window, and in steps between. CPU % is of one core: 100% is one core busy.
// Run it with `nice -n 10`, one browser at a time, on a quiet Mac: it says the load average it saw and
// waits for it to fall below --max-load (default 8) for up to --wait seconds before it measures.
//
//   --engine webkit|chromium|both   (both)
//   --mood starting,link,error,off  which screen (starting: the exchange at work; link: the quiet board of
//                                   lamps; error: the rose board; off: the dimmed, stopped exchange)
//   --seconds 30  --warmup 3  --runs 1  --step 5
//   --scale 2     --size 1440x900  --scheme dark|light  --reduced   (prefers-reduced-motion)
//   --css '<rules>'                 added to the page after it settled: switch one thing off, see what it cost
//   --public <dir>                  another copy of public/ (BULBBOARD_PUBLIC), to set a change beside what was
//   --json <file>                   the results, as JSON

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { type Browser, type BrowserContext, type Page, chromium, webkit } from '@playwright/test';
import { type Backend, openPage } from './harness.ts';

const MOODS = {
  starting: { open: { hello: 'down' } as Backend, heading: 'One moment, please…' },
  link: { open: { hello: 'ok' } as Backend, heading: 'Open Bulbboard again' },
  error: { open: { hello: 'impostor' } as Backend, heading: 'Bulbboard did not prove it is yours' },
  off: { open: { hello: 'down' } as Backend, heading: 'Bulbboard isn’t running' },
} as const;
type Mood = keyof typeof MOODS;

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i]!;
  if (!a.startsWith('--')) continue;
  const next = process.argv[i + 1];
  if (next === undefined || next.startsWith('--')) args.set(a.slice(2), 'true');
  else {
    args.set(a.slice(2), next);
    i += 1;
  }
}
const num = (name: string, fallback: number) => Number(args.get(name) ?? fallback);
const engines = args.get('engine') === 'webkit' ? ['webkit'] : args.get('engine') === 'chromium' ? ['chromium'] : ['webkit', 'chromium'];
const moods = (args.get('mood') ?? 'starting,link').split(',') as Mood[];
const seconds = num('seconds', 30);
const warmup = num('warmup', 3);
const runs = num('runs', 1);
const step = num('step', 5);
const scale = num('scale', 2);
const [width, height] = (args.get('size') ?? '1440x900').split('x').map(Number) as [number, number];
const scheme = args.get('scheme') === 'light' ? 'light' : 'dark';
const reduced = args.has('reduced');
const css = args.get('css');
const maxLoad = num('max-load', 8);
const waitS = num('wait', 300);

interface Sample {
  at: number;
  /** CPU seconds per process, by pid. */
  cpu: Map<number, { role: string; s: number }>;
}

/** "1:02:03.45", "2:03.45" or "3.45" as seconds. */
const toSeconds = (time: string): number => time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

function role(comm: string): string {
  const name = comm.split('/').pop() ?? comm;
  if (/WebContent/i.test(comm)) return 'WebContent';
  if (/GPU/i.test(comm)) return 'GPU';
  if (/Networking/i.test(comm)) return 'Networking';
  if (/Playwright|MiniBrowser/i.test(name)) return 'UI process';
  if (/headless_shell|Chromium/i.test(name)) return 'browser';
  return name;
}

/** A WebKit helper of Playwright's own build (the XPC services are started by launchd, so they are not our children). */
const WEBKIT_HELPER = /ms-playwright\/webkit-\d+\/com\.apple\.WebKit\.\w+\.xpc/;
/** Playwright browsers' helpers that were running before this one started: another job's, not counted. */
let others = new Set<number>();

function playwrightHelpers(): number[] {
  const out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  return out
    .split('\n')
    .filter((line) => WEBKIT_HELPER.test(line))
    .map((line) => Number(line.trim().split(/\s+/)[0]));
}

/** What this process started (the browser and its helpers, however deep), with each one's CPU time. */
function sample(): Sample {
  const out = execFileSync('ps', ['-axo', 'pid=,ppid=,time=,command='], { encoding: 'utf8' });
  const rows = out
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), s: toSeconds(m[3]!), comm: m[4]! }));
  const mine = new Set([process.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) {
      if (!mine.has(row.pid) && mine.has(row.ppid)) {
        mine.add(row.pid);
        grew = true;
      }
    }
  }
  mine.delete(process.pid);
  for (const row of rows) if (WEBKIT_HELPER.test(row.comm) && !others.has(row.pid)) mine.add(row.pid);
  const cpu = new Map<number, { role: string; s: number }>();
  for (const row of rows) {
    // ps is itself our child while it runs.
    if (!mine.has(row.pid) || /^ps\s/.test(row.comm) || row.comm.startsWith('/bin/ps')) continue;
    cpu.set(row.pid, { role: role(row.comm.split(' --')[0]!), s: row.s });
  }
  return { at: performance.now(), cpu };
}

/** CPU % of one core between two samples, in total and by role: processes in both samples only. */
function between(a: Sample, b: Sample): { total: number; roles: Record<string, number> } {
  const wall = (b.at - a.at) / 1000;
  const roles: Record<string, number> = {};
  let total = 0;
  for (const [pid, now] of b.cpu) {
    const was = a.cpu.get(pid);
    if (!was) continue;
    const pct = ((now.s - was.s) / wall) * 100;
    roles[now.role] = (roles[now.role] ?? 0) + pct;
    total += pct;
  }
  return { total, roles };
}

async function quiet(): Promise<{ load: number; calm: boolean }> {
  const start = Date.now();
  while (os.loadavg()[0]! > maxLoad && Date.now() - start < waitS * 1000) await new Promise((r) => setTimeout(r, 10_000));
  return { load: os.loadavg()[0]!, calm: os.loadavg()[0]! <= maxLoad };
}

interface Result {
  engine: string;
  mood: Mood;
  run: number;
  load: number;
  calm: boolean;
  dataMood: string | null;
  total: number;
  roles: Record<string, number>;
  steps: number[];
}

async function measure(engine: 'webkit' | 'chromium', mood: Mood, run: number): Promise<Result> {
  others = new Set(playwrightHelpers());
  if (others.size > 0) console.log(`  note: ${others.size} WebKit helpers of another Playwright run were already going; not counted, but they load the Mac`);
  const browser: Browser = await (engine === 'webkit' ? webkit : chromium).launch();
  try {
    const context: BrowserContext = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: scale,
      colorScheme: scheme,
      reducedMotion: reduced ? 'reduce' : 'no-preference',
      locale: 'en-US',
      timezoneId: 'UTC',
    });
    const page: Page = await context.newPage();
    await openPage(page, { ...MOODS[mood].open, ready: false, token: mood === 'link' ? false : undefined });
    if (mood === 'off') {
      await page.evaluate(() =>
        import(/* @vite-ignore */ String('/status.js')).then((m: { showStatus: (spec: object) => void }) =>
          m.showStatus({ kind: 'offline', title: 'Bulbboard isn’t running', detail: 'Run `npm start` in its folder.' }),
        ),
      );
    }
    await page.getByRole('heading', { name: MOODS[mood].heading }).waitFor();
    if (css) await page.addStyleTag({ content: css });
    const dataMood = await page.locator('#status-screen').getAttribute('data-mood');
    await page.waitForTimeout(warmup * 1000);
    const { load, calm } = await quiet();
    const first = sample();
    const marks = [first];
    for (let t = step; t <= seconds; t += step) {
      await page.waitForTimeout(step * 1000);
      marks.push(sample());
    }
    const { total, roles } = between(first, marks[marks.length - 1]!);
    const steps = marks.slice(1).map((m, i) => between(marks[i]!, m).total);
    return { engine, mood, run, load, calm, dataMood, total, roles, steps };
  } finally {
    await browser.close();
  }
}

const fmt = (n: number) => n.toFixed(1).padStart(5);
const results: Result[] = [];
console.log(`load average ${os.loadavg().map((n) => n.toFixed(1)).join(' ')}; ${width}x${height} @${scale}x ${scheme}${reduced ? ', reduced motion' : ''}; ${seconds} s per run${css ? `; css: ${css}` : ''}`);
for (const engine of engines as ('webkit' | 'chromium')[]) {
  for (const mood of moods) {
    for (let run = 1; run <= runs; run += 1) {
      const r = await measure(engine, mood, run);
      results.push(r);
      const by = Object.entries(r.roles)
        .map(([k, v]) => `${k} ${v.toFixed(1)}`)
        .join(', ');
      console.log(`${engine.padEnd(8)} ${mood.padEnd(8)} run ${run}: ${fmt(r.total)}%  [${by}]  steps ${r.steps.map((s) => s.toFixed(0)).join('/')}  load ${r.load.toFixed(1)}${r.calm ? '' : ' (BUSY)'} mood=${r.dataMood}`);
    }
  }
}
const json = args.get('json');
if (json) writeFileSync(json, JSON.stringify({ at: new Date().toISOString(), width, height, scale, scheme, reduced, seconds, css: css ?? null, results }, null, 2));
