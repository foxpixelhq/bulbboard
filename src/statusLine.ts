// The statusLine command of Claude Code's settings.json, in the forms Bulbboard writes and recognises.
//
// Three forms are Bulbboard's: `'<node>' '<x>/bin/statusline.mjs'` (today), the bare script path (the one before), and
// `'<node>' '<x>/bin/statusline.mjs' --wrap '<your command>'`: a status line of the person's own that Bulbboard's script runs
// with the same input, printing its output unchanged while it records the usage. Undo puts <your command> back as it was.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { CLI_FILE } from './brand.ts';
import { shellInner, shellWords } from './shellQuote.ts';

/**
 * What the status line setting is, for the setup report: nothing, Bulbboard's own script (`bulbboard`), Bulbboard's script around
 * the person's own command (`wrapped`), Bulbboard's script or its node that is not there any more (a brew upgrade, a change of node version: `stale`),
 * or something else of the person's own (`other`).
 */
export type StatusLineKind = 'none' | 'bulbboard' | 'wrapped' | 'stale' | 'other';

/** The word that puts the person's own command after the script. */
const WRAP_FLAG = '--wrap';

/** The command Bulbboard writes for `node` and `script`, around `wraps` (the person's own command, exactly as it was) when given. */
export function statusLineText(node: string, script: string, wraps: string | null = null): string {
  const pair = `'${shellInner(node)}' '${shellInner(script)}'`;
  return wraps === null ? pair : `${pair} ${WRAP_FLAG} '${shellInner(wraps)}'`;
}

/** Whether `file` is an absolute <somewhere>/bin/node: what the node of a pair of ours looks like. */
const isNodeFile = (file: string) => path.isAbsolute(file) && path.basename(file) === 'node';

export interface ParsedStatusLine {
  /** The absolute <x>/bin/statusline.mjs the command runs. */
  script: string;
  /** The absolute <somewhere>/bin/node that runs it (a version manager's is pinned to one version); null in the bare-path form. */
  node: string | null;
  /** The person's own command it runs around, exactly as written; null when it is the plain script. */
  wraps: string | null;
}

/**
 * The script (and the command around which it runs) of a command in one of Bulbboard's forms, whatever install wrote it;
 * null for anything else, which is the person's own. Only the form is read here: whether the script is Bulbboard's is
 * parseOurStatusLine's question.
 */
export function parseStatusLine(command: string): ParsedStatusLine | null {
  let head = command;
  let wraps: string | null = null;
  const cut = command.indexOf(`' ${WRAP_FLAG} '`);
  if (cut >= 0) {
    const tail = shellWords(command.slice(cut + `' ${WRAP_FLAG} `.length));
    if (tail === null || tail.length !== 1 || tail[0] === '') return null;
    head = command.slice(0, cut + 1);
    wraps = tail[0]!;
  }
  // The older form is the bare absolute path, whatever characters it has: the old setup wrote it as it was and never parsed it.
  const words = wraps === null && path.isAbsolute(head) ? [head] : shellWords(head);
  if (words === null || words.length > 2) return null;
  const script = words[words.length - 1]!;
  if (words.length === 2 && !isNodeFile(words[0]!)) return null;
  if (!path.isAbsolute(script) || path.basename(script) !== 'statusline.mjs' || path.basename(path.dirname(script)) !== 'bin') return null;
  return { script, node: words.length === 2 ? words[0]! : null, wraps };
}

/**
 * parseStatusLine, when the script is Bulbboard's: it sits beside that install's CLI (either name, src/brand.ts), or its install
 * is gone (it moved, or a brew upgrade removed its Cellar). Another script that happens to be called bin/statusline.mjs is the
 * person's own, and so is a command with anything else around the script.
 */
export function parseOurStatusLine(command: unknown): ParsedStatusLine | null {
  if (typeof command !== 'string') return null;
  const parsed = parseStatusLine(command);
  if (parsed === null) return null;
  return existsSync(path.join(path.dirname(parsed.script), CLI_FILE)) || !existsSync(parsed.script) ? parsed : null;
}

/** What the `command` of the status line setting is (see StatusLineKind); a setting without one is none. */
export function statusLineKind(command: unknown): StatusLineKind {
  if (typeof command !== 'string') return 'none';
  const ours = parseOurStatusLine(command);
  if (ours === null) return 'other';
  // Its script is gone (a brew upgrade removed the Cellar), or the node that runs it (a version manager's, after a change of
  // version): the line prints nothing, the person's own output included, and no reading arrives.
  if (!existsSync(ours.script) || (ours.node !== null && !existsSync(ours.node))) return 'stale';
  return ours.wraps === null ? 'bulbboard' : 'wrapped';
}
