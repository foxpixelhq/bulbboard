#!/usr/bin/env node
// @ts-check
// Claude Code status line for Bulbboard. Claude Code runs it with the session as JSON on stdin; it
// saves the plan usage windows for the dashboard and prints one short line back.
//
// Use it as your statusLine command, or keep a status line of your own with --wrap '<your command>': this script then
// records the usage, runs your command with the same input and prints what it prints, byte for byte (the setup guide's
// button writes this form for you and Undo puts your command back):
//   { "statusLine": { "type": "command", "command": "/path/to/bin/statusline.mjs", "refreshInterval": 30 } }

import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// Brand: the names and the data folder as src/brand.ts has them (that file says why). This block is the
// same in bin/bulbboard.mjs and bin/statusline.mjs; test/brand.test.ts holds it equal to src/brand.ts.
const BRAND = { name: 'Bulbboard', cli: 'bulbboard', configDir: 'bulbboard', envPrefix: 'BULBBOARD_' };

/**
 * BULBBOARD_<name> and its value; empty counts as not set.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 * @returns {{ name: string, value: string } | null}
 */
function envSource(env, name) {
  const full = `${BRAND.envPrefix}${name}`;
  const value = env[full];
  return value ? { name: full, value } : null;
}

/**
 * The data folder, in the order of chooseAppDir in src/brand.ts: BULBBOARD_HOME, an existing
 * ~/.config/<configDir>, else a new one.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} home
 * @param {(dir: string) => boolean} exists
 * @returns {{ dir: string, source: 'env' | 'existing' | 'new' }}
 */
function chooseAppDir(env, home, exists) {
  const set = envSource(env, 'HOME');
  if (set) {
    const p = set.value;
    return { dir: p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : path.resolve(p), source: 'env' };
  }
  const dir = path.join(home, '.config', BRAND.configDir);
  return { dir, source: exists(dir) ? 'existing' : 'new' };
}
// End of brand.

/**
 * @typedef {{ used_percentage?: unknown, resets_at?: unknown }} RawWindow
 * @typedef {{ used_percentage: number, resets_at: number }} Window
 * @typedef {object} StatusInput What Claude Code passes on stdin (docs/claude-dependencies.md); any part may be missing.
 * @property {unknown} [session_id]
 * @property {unknown} [transcript_path]
 * @property {{ five_hour?: RawWindow, seven_day?: RawWindow }} [rate_limits]
 * @property {{ used_percentage?: unknown }} [context_window]
 * @property {{ display_name?: string }} [model]
 */

const MAX_AGE_MS = 8 * 86_400_000;
const TAIL_BYTES = 256 * 1024;

const dir = path.join(chooseAppDir(process.env, homedir(), existsSync).dir, 'limits');

// --wrap '<command>': the person's own status line, run around this one.
const wrapAt = process.argv.indexOf('--wrap', 2);
const wrapped = wrapAt >= 0 ? process.argv[wrapAt + 1] : undefined;

/** @type {Buffer[]} */
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
process.stdin.on('end', () => {
  // The bytes as they came: --wrap passes them on untouched.
  const raw = Buffer.concat(chunks);
  const input = raw.toString('utf8');
  /** @type {StatusInput} */
  let data = {};
  try {
    const parsed = JSON.parse(input);
    // null, a number or a string is valid JSON but has nothing to read: treated as empty input.
    if (parsed && typeof parsed === 'object') data = parsed;
  } catch {
    // Not JSON: print nothing rather than break the status line.
  }
  try {
    save(data);
  } catch {
    // A status line must never fail loudly.
  }
  if (wrapped === undefined) {
    process.stdout.write(line(data));
    return;
  }
  // Their command prints the line, as it would without this script; its exit code is ours.
  const run = spawnSync(wrapped, { shell: true, input: raw, stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 16 * 1024 * 1024 });
  if (run.stdout?.length) process.stdout.write(run.stdout);
  process.exitCode = run.status ?? 1;
});

/**
 * @param {RawWindow | undefined} raw
 * @returns {Window | undefined}
 */
function window(raw) {
  if (!raw || typeof raw.used_percentage !== 'number' || typeof raw.resets_at !== 'number') return undefined;
  return { used_percentage: raw.used_percentage, resets_at: raw.resets_at };
}

/**
 * When the session last got an API reply: the timestamp of the last assistant line in its transcript
 * (Claude Code passes `transcript_path`). The rate_limits in this input are from that reply, so this,
 * not the time of this run, says how fresh they are. Null when it cannot be read.
 * @param {unknown} transcriptPath
 * @returns {number | null}
 */
function lastReplyAt(transcriptPath) {
  if (typeof transcriptPath !== 'string' || !transcriptPath) return null;
  let fd;
  try {
    fd = openSync(transcriptPath, 'r');
    const size = statSync(transcriptPath).size;
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const text = lines[i];
      if (!text?.includes('"assistant"')) continue;
      let entry;
      try {
        entry = JSON.parse(text);
      } catch {
        continue; // The first line of a tail is usually cut off.
      }
      if (entry?.type !== 'assistant' || typeof entry.timestamp !== 'string') continue;
      const at = Date.parse(entry.timestamp);
      if (!Number.isNaN(at)) return at;
    }
  } catch {
    // No transcript yet, or unreadable.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return null;
}

/**
 * Without a transcript: keep the earlier observedAt while the numbers are unchanged.
 * @param {string} file
 * @param {Window | undefined} fiveHour
 * @param {Window | undefined} sevenDay
 * @returns {number | null}
 */
function carriedObservedAt(file, fiveHour, sevenDay) {
  try {
    const before = JSON.parse(readFileSync(file, 'utf8'));
    /** @type {(a: RawWindow | undefined, b: RawWindow | undefined) => boolean} */
    const same = (a, b) => a?.used_percentage === b?.used_percentage && a?.resets_at === b?.resets_at;
    const unchanged = same(fiveHour, before.fiveHour) && same(sevenDay, before.sevenDay);
    return unchanged && typeof before.observedAt === 'number' ? before.observedAt : null;
  } catch {
    return null;
  }
}

/** @param {StatusInput} data */
function save(data) {
  const id = typeof data.session_id === 'string' && /^[\w-]{1,80}$/.test(data.session_id) ? data.session_id : null;
  if (!id) return;
  const file = path.join(dir, `${id}.json`);
  const fiveHour = window(data.rate_limits?.five_hour);
  const sevenDay = window(data.rate_limits?.seven_day);
  const reading = {
    id,
    fiveHour,
    sevenDay,
    // When these numbers were observed (the session's last reply), not when this file is written: an
    // idle session rewrites the same old numbers on every refresh.
    observedAt: lastReplyAt(data.transcript_path) ?? carriedObservedAt(file, fiveHour, sevenDay) ?? Date.now(),
    writtenAt: Date.now(),
  };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${id}.${process.pid}.tmp`);
  writeFileSync(temp, `${JSON.stringify(reading)}\n`, { mode: 0o600 });
  renameSync(temp, file);
  prune();
}

function prune() {
  const now = Date.now();
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    try {
      if (now - statSync(file).mtimeMs > MAX_AGE_MS) rmSync(file, { force: true });
    } catch {
      // Removed by another session meanwhile.
    }
  }
}

/**
 * @param {StatusInput} data
 * @returns {string}
 */
function line(data) {
  const parts = [];
  if (data.model?.display_name) parts.push(data.model.display_name);
  const context = data.context_window?.used_percentage;
  if (typeof context === 'number') parts.push(`context ${Math.round(context)}%`);
  const five = data.rate_limits?.five_hour?.used_percentage;
  const week = data.rate_limits?.seven_day?.used_percentage;
  if (typeof five === 'number') parts.push(`5h ${Math.round(five)}%`);
  if (typeof week === 'number') parts.push(`week ${Math.round(week)}%`);
  return parts.join(' · ');
}
