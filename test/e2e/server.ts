// What a test reads from a real Bulbboard besides the page: its own record on disk and the state it serves. A test of an
// action proves the effect in all three places: the status the server answered, this record, and the page.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { type RealServer, expect } from './fixtures.ts';

/** A JSON store of the server (`settings.json`, `guardrails.json`) as it is on disk now. */
export const storeOf = <T = unknown>(server: RealServer, file: string): T => JSON.parse(readFileSync(path.join(server.appDir, file), 'utf8')) as T;

/** A text file of the server's folder (`guardrails.md`, the one every session imports) as it is now. */
export const textOf = (server: RealServer, file: string): string => readFileSync(path.join(server.appDir, file), 'utf8');

/** The ids `claude stop` was run for, in order (the fake `claude` logs them). */
export const stopped = (server: RealServer): string[] => {
  const log = path.join(server.home, 'stopped.log');
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
};

/** The ids `claude rm` was run for, in order (the fake `claude` logs them). */
export const removed = (server: RealServer): string[] => {
  const log = path.join(server.home, 'removed.log');
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
};

/** The conversations `claude --bg --resume` was run for, in order (the fake `claude` logs them). */
export const resumed = (server: RealServer): string[] => {
  const log = path.join(server.home, 'resumed.log');
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
};

/**
 * A process table for the server's `ps` (a program in `bin/`, first on its PATH): `rows` as `ps -o pid=,ppid=,uid=,lstart=,command=`
 * prints them, so the server reads which background sessions outlived the login (src/outlived.ts). Pids above macOS's
 * highest (99998): no process can have one, so nothing the server signals by them exists.
 */
export const fakeProcessTable = (rows: Array<{ pid: number; ppid: number; command: string }>): Record<string, string> => {
  const uid = process.getuid?.() ?? 501;
  // Every process started the evening of Nov 22, and the console login is the morning of Nov 23: they started before it (src/outlived.ts).
  const table = rows.map((r) => `${String(r.pid).padStart(7)} ${String(r.ppid).padStart(7)} ${uid} Sun Nov 22 21:00:00 2026     ${r.command}`).join('\n');
  return {
    'ps-table.txt': `${table}\n`,
    'bin/ps': '#!/bin/sh\ncat "$HOME/ps-table.txt"\n',
    'bin/who': '#!/bin/sh\necho "$(id -un)   console  Nov 23 08:00"\n',
  };
};

/** The state the server serves the page, from its API with the page's token. */
export const stateOf = async (server: RealServer): Promise<any> => (await (await fetch(`${server.origin}/api/state`, { headers: { Authorization: `Bearer ${server.token()}` } })).json()) as any;

/** The names of the sessions the server lists as live now (the repos' and the ones outside them), from its state. */
export const liveSessions = async (server: RealServer): Promise<string[]> => {
  const state = await stateOf(server);
  const orchestrator = state.orchestrator.session;
  return [...(orchestrator ? [orchestrator] : []), ...state.repos.flatMap((r: any) => r.sessions), ...state.outsideSessions].filter((s: any) => s.live).map((s: any) => s.name);
};

/** Waits for the server's first checkup of Claude Code, whose result adds a need of its own to the Inbox: a count read before it would not be the count after. */
export const checkedUp = (server: RealServer): Promise<void> => expect.poll(async () => (await stateOf(server)).checkup !== null, 'the server finished its checkup').toBe(true);

/**
 * An action sent as a session sends it (from the command line or a hook): the token, no Origin, so the server takes it
 * for a caller other than the page. Resolves with the status and the answer.
 */
export const actAsSession = async (server: RealServer, action: string, body: Record<string, unknown>): Promise<{ status: number; body: any }> => {
  const answer = await fetch(`${server.origin}/api/actions/${action}`, { method: 'POST', headers: { Authorization: `Bearer ${server.token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: answer.status, body: await answer.json() };
};

/** Asks the server to read `source` (findings, sessions …) again now, as Read now does, and waits until its state says `ready`. */
export async function readAgain(server: RealServer, source: string, ready: (state: any) => boolean): Promise<void> {
  const answer = await fetch(`${server.origin}/api/refresh`, { method: 'POST', headers: { Authorization: `Bearer ${server.token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ source }) });
  expect(answer.status, `the server took the refresh of ${source}`).toBe(202);
  await expect.poll(async () => ready(await stateOf(server)), `the server read ${source} again`).toBe(true);
}

/** The findings files of the server's home (`~/.claude/findings`), by file name: each one's status as it is on disk now. */
export const findingStatuses = (server: RealServer): Record<string, string> => {
  const dir = path.join(server.home, '.claude', 'findings');
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => [f, (JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as { status: string }).status]),
  );
};
