// How Homebrew and npm installs learn that a newer Bulbboard exists: an npm install from the npm registry's
// `latest` manifest; a Homebrew install from its tap's formula (the version brew can install), then the registry's
// manifest of that exact version. These two hosts are the only ones those installs ask;
// docs/security-model.md says what is sent and what is trusted. Everything they say is data to
// judge, never to run: Bulbboard reads four fields of a manifest and the version of the formula, and an update only
// ever installs the exact X.Y.Z that passed `judgeManifest`.
import https from 'node:https';
import { isRecord } from './parsers/errors.ts';
import { inRange, compareVersions, parseVersion } from './updates.ts';

export const REGISTRY_HOST = 'registry.npmjs.org';
export const REGISTRY_URL = `https://${REGISTRY_HOST}/bulbboard/latest`;
/** The manifest of one exact version: what a Homebrew install reads for the version its tap has. */
export const versionUrl = (version: string): string => `https://${REGISTRY_HOST}/bulbboard/${version}`;
/** The manifest of one version is a few KB; anything near this is not one. */
export const REGISTRY_MAX_BYTES = 512 * 1024;

/**
 * Homebrew installs what its tap's formula names, and the tap gets a version some time after npm does (1.0.4: npm at
 * 11:44 UTC, the tap at about 11:58), so a Homebrew install learns the newest version from the formula itself: the file
 * on the tap's main branch, the one `brew update` fetches. The only address of that host Bulbboard asks.
 */
export const TAP_HOST = 'raw.githubusercontent.com';
export const TAP_FORMULA_URL = `https://${TAP_HOST}/foxpixelhq/homebrew-tap/main/Formula/bulbboard.rb`;

export type Formula = { ok: true; version: string } | { ok: false; reason: string };

/**
 * The version the tap's formula installs: its `version "X.Y.Z"` line when it has one, else the one in its `url`
 * (`…/releases/download/vX.Y.Z/bulbboard-X.Y.Z.tgz`, as scripts/formula.rb.tmpl writes it). Text, never run.
 */
export function parseFormula(text: string): Formula {
  if (!/^class Bulbboard < Formula$/m.test(text)) return { ok: false, reason: "Homebrew's tap answered with something that is not the bulbboard formula." };
  const said = /^\s*version\s+"([^"\n]*)"/m.exec(text)?.[1] ?? /^\s*url\s+"[^"\n]*\/bulbboard-([^"\n/]*)\.tgz"/m.exec(text)?.[1] ?? null;
  if (said === null) return { ok: false, reason: "Homebrew's tap has a bulbboard formula without a version Bulbboard can read." };
  if (!parseVersion(said)) return { ok: false, reason: `Homebrew's tap has bulbboard ${shown(said)}, which is not a plain X.Y.Z release, so Bulbboard does not offer it.` };
  return { ok: true, version: said };
}

/** The four fields of the manifest Bulbboard reads. `version` is always a plain X.Y.Z. */
export interface Manifest {
  version: string;
  /** engines.node; null when the manifest has none (or not a string). */
  node: string | null;
  /** bulbboard.claudeCode: the oldest Claude Code this version wants; null when absent or not a plain X.Y.Z. */
  claudeCode: string | null;
  /** bulbboard.lastSecurityFix: the newest version with a Security group in its changelog; null when absent, not a plain X.Y.Z, or above `version`. */
  lastSecurityFix: string | null;
}

/** Untrusted text on its way into a sentence on the page: one line, short, no control characters. */
const shown = (text: string): string => JSON.stringify(text.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 40));

/** A Manifest from something already parsed (the registry's JSON, or what the cache kept); null when it is not one. */
export function manifestFrom(value: unknown): Manifest | null {
  if (!isRecord(value)) return null;
  const version = typeof value.version === 'string' && parseVersion(value.version) ? value.version : null;
  if (version === null) return null;
  const node = typeof value.node === 'string' ? value.node.slice(0, 80) : null;
  const claude = typeof value.claudeCode === 'string' && parseVersion(value.claudeCode) ? value.claudeCode : null;
  // The one place the security field is judged, for the registry's answer and for the cache alike: a plain X.Y.Z
  // that is not above this manifest's own version. Anything else is not a claim Bulbboard can stand behind: unknown.
  const fix = typeof value.lastSecurityFix === 'string' ? parseVersion(value.lastSecurityFix) : null;
  const lastSecurityFix = fix && compareVersions(fix, parseVersion(version)!) <= 0 ? (value.lastSecurityFix as string) : null;
  return { version, node, claudeCode: claude, lastSecurityFix };
}

export type Parsed = { ok: true; manifest: Manifest } | { ok: false; reason: string };

/** The registry's answer as text. A refusal names why, so the page can say it. */
export function parseManifest(text: string): Parsed {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'The registry did not answer with a manifest (it is not JSON).' };
  }
  if (!isRecord(json) || json.name !== 'bulbboard') return { ok: false, reason: 'The registry answered with something that is not the bulbboard package.' };
  if (typeof json.version !== 'string' || !parseVersion(json.version)) {
    const said = typeof json.version === 'string' ? shown(json.version) : 'no version';
    return { ok: false, reason: `The registry's latest (${said}) is not a plain X.Y.Z release, so Bulbboard does not offer it.` };
  }
  const engines = isRecord(json.engines) ? json.engines : null;
  const own = isRecord(json.bulbboard) ? json.bulbboard : null;
  const manifest = manifestFrom({ version: json.version, node: engines?.node, claudeCode: own?.claudeCode, lastSecurityFix: own?.lastSecurityFix });
  return manifest ? { ok: true, manifest } : { ok: false, reason: 'The registry answered with a manifest Bulbboard cannot read.' };
}

/** Whether the update fixes a security problem, from the manifest alone: see `Release.security` in updates.ts. */
export type Security = 'yes' | 'no' | 'unknown';

export type Judgement =
  | { kind: 'offer'; manifest: Manifest; security: Security }
  /** The registry's latest is the version that runs: nothing to say. */
  | { kind: 'current' }
  | { kind: 'refused'; reason: string };

/** Whether a manifest is an update for this Bulbboard on this Node. Lower or equal, or a Node it does not fit, is not an offer. */
export function judgeManifest(
  manifest: Manifest,
  { current, nodeVersion, newest = "The registry's latest" }: { current: string; nodeVersion: string; /** Where the version comes from, to start a sentence. */ newest?: string },
): Judgement {
  const now = parseVersion(current);
  const latest = parseVersion(manifest.version);
  if (!now || !latest) return { kind: 'refused', reason: `${newest} (${shown(manifest.version)}) is not a plain X.Y.Z release, so Bulbboard does not offer it.` };
  const order = compareVersions(latest, now);
  if (order === 0) return { kind: 'current' };
  if (order < 0) return { kind: 'refused', reason: `${newest} (${manifest.version}) is older than the ${current} that runs, so Bulbboard does not offer it.` };
  if (manifest.node === null) return { kind: 'refused', reason: `${manifest.version} does not say which Node it needs (engines.node), so Bulbboard does not offer it.` };
  const fits = inRange(nodeVersion, manifest.node);
  if (fits === null) return { kind: 'refused', reason: `${manifest.version} asks for Node ${shown(manifest.node)}, which Bulbboard cannot read, so it does not offer it. Update by hand.` };
  if (!fits) return { kind: 'refused', reason: `${manifest.version} needs Node ${manifest.node}, and this one runs on Node ${nodeVersion}. Update Node and restart Bulbboard, then check again.` };
  return { kind: 'offer', manifest, security: securityOf(manifest, now) };
}

/**
 * The newest security fix is above the running version (and, by `manifestFrom`, not above latest): this update
 * has one, even for a user who skips versions. At or below it: this update has none. No usable field: unknown,
 * never "none", because an older release or a damaged answer cannot back a claim of safety.
 */
function securityOf(manifest: Manifest, running: ReturnType<typeof parseVersion>): Security {
  const fix = manifest.lastSecurityFix === null ? null : parseVersion(manifest.lastSecurityFix);
  if (!fix || !running) return 'unknown';
  return compareVersions(fix, running) > 0 ? 'yes' : 'no';
}

export interface FetchedText {
  status: number;
  body: string;
}

/** Reads a manifest or the tap's formula as text; rejects on a network error, a timeout, an oversize answer. Replaceable in tests. */
export type RegistryFetch = (url: string) => Promise<FetchedText>;

/**
 * One GET, over https, to registry.npmjs.org or to the tap's formula only. The only header is Accept: no User-Agent, no cookies,
 * no credentials, a connection of its own (`agent: false`), nothing that says whose Bulbboard this is or
 * which version it runs. A redirect is not followed: its status comes back and is not a 200. `get` is the
 * transport, replaceable in tests.
 */
export function httpsGetText(url: string, { timeoutMs, maxBytes, get = https.get }: { timeoutMs: number; maxBytes: number; get?: typeof https.get }): Promise<FetchedText> {
  return new Promise((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      return reject(new Error('not a URL'));
    }
    // registry.npmjs.org, and of GitHub's raw host only the tap's formula: nothing else is ever asked.
    const allowed = target.protocol === 'https:' && !target.username && !target.password && !target.port && (target.hostname === REGISTRY_HOST || target.href === TAP_FORMULA_URL);
    if (!allowed) {
      return reject(new Error(`refusing ${target.protocol}//${target.hostname}${target.pathname}: Bulbboard asks only https://${REGISTRY_HOST} and ${TAP_FORMULA_URL}`));
    }
    let settled = false;
    const finish = (done: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      done();
    };
    const req = get(target, { headers: { accept: 'application/json' }, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer | string) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        size += buf.length;
        if (size > maxBytes) {
          const err = new Error(`the answer is larger than ${maxBytes} bytes`);
          finish(() => reject(err));
          return req.destroy(err);
        }
        chunks.push(buf);
      });
      res.on('end', () => finish(() => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })));
      res.on('error', (err) => finish(() => reject(err)));
    });
    const deadline = setTimeout(() => req.destroy(new Error('the registry did not answer in time')), timeoutMs);
    req.on('error', (err) => finish(() => reject(err)));
  });
}

/** The request Bulbboard makes: `httpsGetText` with the limits it uses. */
export const fetchRegistry: RegistryFetch = (url) => httpsGetText(url, { timeoutMs: 15_000, maxBytes: REGISTRY_MAX_BYTES });
