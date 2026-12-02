// Whether a shell command a worker is about to run may push, merge or open or merge a pull request, in any
// form the shell lets it be written: `git -C x push`, `git -c k=v push`, `env git push`, `command git push`,
// `bash -c "git push"`, a shell script it runs, an alias or function, `a && b`, `a; b`, `a | b`, `timeout`,
// `nice` and the other wrappers. Claude Code's own ask rules match the command text only
// (docs/claude-dependencies.md), so a worker's PreToolUse hook asks this instead (src/workerSettings.ts).
//
// It reads the command the way a shell would, close enough to be safe, and tells three answers apart
// (checkCommand): outward, a push, merge or pull request it found; unreadable, a command it cannot read (an
// open quote, a name computed when it runs, a git subcommand it does not know, which may be an alias, a
// shell fed from a pipe, a script it cannot open), which never runs as written; unchecked, a check it could
// not finish (its time ran out, the session's shell could not be read in full). A worker's hook asks the
// person for the first and the last, and refuses the second back to the worker with how to write it. What
// it does not follow is written in docs/security-model.md: programs other than git, gh and the shells
// (curl, a node or python file, a test, a git hook, make), and code that builds the command while it runs.
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import path from 'node:path';
import { CLI } from './brand.ts';

/** What a command may do that leaves the machine; null when it does none of it. */
export type Outward = string | null;

/**
 * What the check found in a command. `outward`: a push, a merge or a pull request (a read-only worker: a commit
 * too), in a form it knows. `unreadable`: a part it cannot read, so it cannot tell. `unchecked`: a check it could
 * not finish, which no rewrite of the command helps. `unreadable` beside an outward finding says what else it
 * could not read.
 */
export type Finding = { kind: 'outward'; what: string; unreadable: string | null } | { kind: 'unreadable' | 'unchecked' | 'refused'; what: string };

/**
 * A file or folder of Bulbboard's that a worker may not change (src/workerSettings.ts, protectedPlaces): its data
 * folder, what starts it at login, the Mac app, the install. `except`: folders inside it a worker may write (the
 * install's own worktrees, where workers on Bulbboard itself work).
 */
export interface ProtectedPlace {
  path: string;
  /** What it is, as a refusal names it. */
  name: string;
  except?: string[];
  /**
   * A place inside a git working tree (its .claude settings, its git folder): a git command that changes the files of a
   * folder above it (`git -C <tree> checkout`) does not count as writing it, as git keeps those files itself.
   */
  inTree?: true;
}

export interface ShellContext {
  /** The folder the command runs in; null when unknown (relative script paths then count as outward). */
  cwd: string | null;
  /** The session's environment, for `$HOME/x` and the like; a name the command sets itself is not taken from it. */
  env: Record<string, string | undefined>;
  /**
   * A text file's contents, or null when it cannot be read; 'binary' for a file that is not text; 'program' for one
   * too large to read that starts as a compiled program, which only the kernel runs as itself (not a shell given it).
   */
  readFile: (file: string) => string | 'binary' | 'program' | null;
  /** The aliases and functions of the session's shell (sessionShell); none when left out. */
  shell?: SessionShell;
  /** A read-only worker: `git commit` counts too. */
  commit?: boolean;
  /** When the check must stop (Date.now() time): past it, what is left counts as outward. */
  deadline?: number;
  /**
   * Bulbboard's own files: a command that writes one is refused (`refused`), and so is one that starts a program
   * outside the session or keeps one running after its command ends, whether or not any are given.
   */
  protect?: readonly ProtectedPlace[];
  /**
   * A git command that may move a branch (src/refGuard.ts): why it is refused, or null. `dir` is the folder git runs
   * in (`-C` applied); null when it cannot be told, as after --git-dir or --work-tree.
   */
  refs?: (verb: string, args: ReadonlyArray<{ text: string; dynamic: boolean }>, dir: string | null) => string | null;
}

/** The aliases and functions a session's shell has: an alias's text, and what a function does. */
export interface SessionShell {
  aliases: Map<string, string>;
  /** `plain`: a function that plainly does none of it; it may still set or trap a variable. */
  functions: Map<string, 'outward' | 'git' | 'gh' | 'plain'>;
  /** Set when not every snapshot could be read (the deadline, or too much text): every command then counts as unchecked. */
  incomplete?: true;
  /**
   * The shell that runs the commands, when every snapshot read names the same one (`snapshot-zsh-…`): bash splits
   * an unquoted `$B` into words, zsh does not. Unknown: a value is read both ways.
   */
  name?: 'bash' | 'zsh';
  /** Set when a snapshot may change how words are split (IFS, an option, an emulation): an unquoted `$B` is not put in. */
  splitting?: true;
}

/** How deep scripts, `bash -c` and command substitutions are followed; deeper counts as outward. */
const MAX_DEPTH = 8;
/** Longer commands and scripts are not read: they count as outward. */
const MAX_TEXT = 256 * 1024;

// ---------------------------------------------------------------------------------------------------------
// Reading the words

interface Word {
  /** The word with its quotes removed and the expansions Bulbboard could resolve filled in. */
  text: string;
  /** Holds an expansion that is only known when it runs ($x set by the command, $(…), a glob, {a,b}). */
  dynamic: boolean;
  /** How much of `text` came before the first part only known when it runs (`BASH${T}=x`: 4). */
  known?: number;
  /** The word is one variable and nothing else (`$B`, `${B}`, `"$B"`): a value set earlier in the line may stand in. */
  variable?: { name: string; quoted: boolean };
}

interface Redirect {
  op: string;
  target: Word | null;
  /** A here-document's body. */
  body?: string;
}

type Token = { kind: 'word'; word: Word } | { kind: 'op'; op: string; redirect?: Redirect };

interface Lexed {
  tokens: Token[];
  /** Bodies of $(…), `…`, <(…) and >(…): they run whatever the command around them is. */
  subs: string[];
}

class Unreadable extends Error {}

const OPERATORS = ['&&', '||', ';;&', ';;', ';&', '|&', '&>>', '&>', '<<<', '<<-', '<<', '>>', '<&', '>&', '<>', '>|', ';', '&', '|', '(', ')', '<', '>', '\n'];
const REDIRECTS = new Set(['&>>', '&>', '<<<', '<<-', '<<', '>>', '<&', '>&', '<>', '>|', '<', '>']);
const META = new Set([' ', '\t', '\n', ';', '&', '|', '(', ')', '<', '>']);

/** The index just past the `)` that closes a `(` opened before `from`, minding quotes, here-documents and nesting. */
function closeParen(s: string, from: number): number {
  let depth = 1;
  const pending: Heredoc[] = [];
  for (let i = from; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\') i++;
    else if (c === '\n' && pending.length > 0) i = skipHeredocs(s, i + 1, pending.splice(0)) - 1;
    else if (c === '#' && (i === from || /[\s;&|(]/.test(s[i - 1]!))) {
      const end = s.indexOf('\n', i);
      if (end === -1) break;
      i = end - 1;
    } else if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') {
      const doc = heredocAt(s, i + 2);
      pending.push(doc.heredoc);
      i = doc.end - 1;
    } else if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end === -1) throw new Unreadable('open quote');
      i = end;
    } else if (c === '"') i = closeDouble(s, i + 1, []) - 1;
    else if (c === '`') i = closeBacktick(s, i + 1, []) - 1;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  throw new Unreadable('open parenthesis');
}

interface Heredoc {
  delimiter: string;
  strip: boolean;
}

/** The here-document opened by `<<` just before `from`: its delimiter, and where the delimiter word ends. */
function heredocAt(s: string, from: number): { heredoc: Heredoc; end: number } {
  let i = from;
  const strip = s[i] === '-';
  if (strip) i++;
  while (s[i] === ' ' || s[i] === '\t') i++;
  const start = i;
  while (i < s.length && !META.has(s[i]!)) {
    if (s[i] === "'" || s[i] === '"') {
      const end = s.indexOf(s[i]!, i + 1);
      if (end === -1) throw new Unreadable('open quote');
      i = end + 1;
    } else i += s[i] === '\\' ? 2 : 1;
  }
  return { heredoc: { delimiter: s.slice(start, i).replace(/['"\\]/g, ''), strip }, end: i };
}

/** The index past the bodies of these here-documents, which start at `from`. */
function skipHeredocs(s: string, from: number, docs: Heredoc[], bodies: string[] = []): number {
  let i = from;
  for (const doc of docs) {
    const lines: string[] = [];
    while (i < s.length) {
      const end = s.indexOf('\n', i);
      const line = s.slice(i, end === -1 ? s.length : end);
      i = end === -1 ? s.length : end + 1;
      if ((doc.strip ? line.replace(/^\t+/, '') : line) === doc.delimiter) break;
      lines.push(line);
    }
    bodies.push(lines.join('\n'));
  }
  return i;
}

/** The index just past the closing backtick; the body goes to `subs`. */
function closeBacktick(s: string, from: number, subs: string[]): number {
  let body = '';
  for (let i = from; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\' && i + 1 < s.length) {
      body += s[i + 1];
      i++;
    } else if (c === '`') {
      subs.push(body);
      return i + 1;
    } else body += c;
  }
  throw new Unreadable('open backtick');
}

/** The index just past the `}` of a `${`, minding nesting; what is inside is scanned for substitutions. */
function closeBrace(s: string, from: number, subs: string[]): number {
  let depth = 1;
  for (let i = from; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\') i++;
    else if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end === -1) throw new Unreadable('open quote');
      i = end;
    } else if (c === '"') i = closeDouble(s, i + 1, subs) - 1;
    else if (c === '`') i = closeBacktick(s, i + 1, subs) - 1;
    else if (c === '$' && s[i + 1] === '(') {
      const end = closeParen(s, i + 2);
      subs.push(s.slice(i + 2, end - 1));
      i = end - 1;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      // bash 5.3 and zsh 5.10: `${ cmd; }` and `${| cmd; }` run cmd in the shell itself, as `$(…)` does in a subshell.
      if (COMMAND_BRACE.test(s[from] ?? '')) subs.push(s.slice(s[from] === '|' ? from + 1 : from, i));
      return i + 1;
    }
  }
  throw new Unreadable('open ${');
}

/** What follows `${` in a command run by the shell itself (`${ cmd; }`, `${| cmd; }`), not a parameter. */
const COMMAND_BRACE = /^[\s|]$/;

/** The index just past the closing `"` of a double-quoted part; substitutions inside go to `subs`. */
function closeDouble(s: string, from: number, subs: string[]): number {
  for (let i = from; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\') i++;
    else if (c === '"') return i + 1;
    else if (c === '`') i = closeBacktick(s, i + 1, subs) - 1;
    else if (c === '$' && s[i + 1] === '(') {
      const end = closeParen(s, i + 2);
      subs.push(s.slice(i + 2, end - 1));
      i = end - 1;
    } else if (c === '$' && s[i + 1] === '{') i = closeBrace(s, i + 2, subs) - 1;
  }
  throw new Unreadable('open double quote');
}

/** The text of $'…' with its escapes decoded. */
function ansiC(body: string): string {
  return body.replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|c.|.)/gs, (_m, e: string) => {
    if (e[0] === 'x' || e[0] === 'u' || e[0] === 'U') return String.fromCodePoint(parseInt(e.slice(1), 16));
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8));
    if (e[0] === 'c') return String.fromCharCode(e.charCodeAt(1) & 31);
    const named: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v' };
    return named[e] ?? e;
  });
}

/** A variable's value when the session's environment has it and the command does not set it; null otherwise. */
type Resolve = (name: string) => string | null;

/** Splits a command into words and operators, here-documents and substitutions, as a shell reads it. */
export function lex(s: string, resolve: Resolve = () => null): Lexed {
  if (s.length > MAX_TEXT) throw new Unreadable('too long');
  const tokens: Token[] = [];
  const subs: string[] = [];
  const pending: Array<{ redirect: Redirect; heredoc: Heredoc; quoted: boolean }> = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === ' ' || c === '\t') {
      i++;
      continue;
    }
    if (c === '\\' && s[i + 1] === '\n') {
      i += 2;
      continue;
    }
    if (c === '#') {
      const end = s.indexOf('\n', i);
      i = end === -1 ? s.length : end;
      continue;
    }
    if (c === '\n' && pending.length > 0) {
      // Here-documents start on the next line, in the order they were opened.
      const docs = pending.splice(0);
      const bodies: string[] = [];
      i = skipHeredocs(s, i + 1, docs.map((d) => d.heredoc), bodies);
      docs.forEach((d, k) => {
        d.redirect.body = bodies[k]!;
        // An unquoted delimiter: the body's substitutions run.
        if (!d.quoted) collectSubs(bodies[k]!, subs);
      });
      tokens.push({ kind: 'op', op: '\n' });
      continue;
    }
    if ((c === '<' || c === '>') && s[i + 1] === '(') {
      // Process substitution: it runs, and stands for a file name.
      const end = closeParen(s, i + 2);
      subs.push(s.slice(i + 2, end - 1));
      tokens.push({ kind: 'word', word: { text: '/dev/fd/63', dynamic: true } });
      i = end;
      continue;
    }
    const op = OPERATORS.find((o) => s.startsWith(o, i));
    if (op === '<<' || op === '<<-') {
      const doc = heredocAt(s, i + 2);
      const raw = s.slice(i + op.length, doc.end).trim();
      const redirect: Redirect = { op, target: { text: doc.heredoc.delimiter, dynamic: false }, body: '' };
      pending.push({ redirect, heredoc: doc.heredoc, quoted: /['"\\]/.test(raw) });
      tokens.push({ kind: 'op', op, redirect });
      i = doc.end;
      continue;
    }
    if (op) {
      i += op.length;
      if (REDIRECTS.has(op)) {
        // A redirect takes the next word as its target.
        while (s[i] === ' ' || s[i] === '\t') i++;
        let target: Word | null = null;
        if (i < s.length && !META.has(s[i]!)) {
          const read = readWord(s, i, subs, resolve);
          target = read.word;
          i = read.end;
        }
        tokens.push({ kind: 'op', op, redirect: { op, target } });
      } else tokens.push({ kind: 'op', op });
      continue;
    }
    const read = readWord(s, i, subs, resolve);
    i = read.end;
    // `2>file`: digits right before a redirect are its file descriptor, not a word.
    if (/^\d+$/.test(read.word.text) && (s[i] === '<' || s[i] === '>')) continue;
    tokens.push({ kind: 'word', word: read.word });
  }
  return { tokens, subs };
}

/** Substitutions in a text that a shell expands (a here-document body, a double-quoted string). */
function collectSubs(text: string, subs: string[]): void {
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\') i++;
    else if (c === '`') i = closeBacktick(text, i + 1, subs) - 1;
    else if (c === '$' && text[i + 1] === '(') {
      const end = closeParen(text, i + 2);
      subs.push(text.slice(i + 2, end - 1));
      i = end - 1;
    } else if (c === '$' && text[i + 1] === '{') i = closeBrace(text, i + 2, subs) - 1;
  }
}

/**
 * What after `$` makes a value only known when it runs: special parameters (`$1`, `$@`, `$?`), and zsh's flags before a
 * name, `$=B` (split), `$~B` (glob), `$^B` (spread over the word) and `$+B` (set or not).
 */
const SPECIAL_AFTER_DOLLAR = /[\d@*#?$!=~^+-]/;

/** One word from `from`: quotes removed, expansions resolved or marked dynamic. */
function readWord(s: string, from: number, subs: string[], resolve: Resolve): { word: Word; end: number } {
  let text = '';
  let dynamic = false;
  // How much of `text` came before the first part only known when it runs.
  let known: number | undefined;
  let i = from;
  const variable = (name: string) => {
    const value = /^[A-Za-z_]\w*$/.test(name) ? resolve(name) : null;
    if (value === null) dynamic = true;
    else text += value;
  };
  while (i < s.length && !META.has(s[i]!)) {
    const before = text.length;
    readPart();
    if (known === undefined && (dynamic as boolean)) known = before;
  }
  function readPart(): void {
    const c = s[i]!;
    if (c === '\\') {
      if (s[i + 1] === '\n') i += 2;
      else {
        text += s[i + 1] ?? '';
        i += 2;
      }
    } else if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end === -1) throw new Unreadable('open quote');
      text += s.slice(i + 1, end);
      i = end + 1;
    } else if (c === '$' && s[i + 1] === "'") {
      let end = i + 2;
      while (end < s.length && s[end] !== "'") end += s[end] === '\\' ? 2 : 1;
      if (end >= s.length) throw new Unreadable('open quote');
      text += ansiC(s.slice(i + 2, end));
      i = end + 1;
    } else if (c === '"') {
      const end = closeDouble(s, i + 1, subs);
      const inner = readDouble(s.slice(i + 1, end - 1), resolve);
      text += inner.text;
      dynamic ||= inner.dynamic;
      i = end;
    } else if (c === '`') {
      i = closeBacktick(s, i + 1, subs);
      dynamic = true;
    } else if (c === '$' && s[i + 1] === '(') {
      const end = closeParen(s, i + 2);
      subs.push(s.slice(s[i + 2] === '(' ? i + 3 : i + 2, s[i + 2] === '(' ? end - 2 : end - 1));
      dynamic = true;
      i = end;
    } else if (c === '$' && s[i + 1] === '{') {
      const end = closeBrace(s, i + 2, subs);
      variable(s.slice(i + 2, end - 1));
      i = end;
    } else if (c === '$' && /[A-Za-z_]/.test(s[i + 1] ?? '')) {
      const name = /^[A-Za-z_]\w*/.exec(s.slice(i + 1))![0];
      variable(name);
      i += 1 + name.length;
    } else if (c === '$' && SPECIAL_AFTER_DOLLAR.test(s[i + 1] ?? '')) {
      dynamic = true;
      i += 2;
    } else {
      // Globs and brace expansion make the word only known when it runs. A `[` is read as a glob unless the whole
      // word is `[` or `[[`, the test commands: a quote can hide the `]` that closes one (`gi[t' ']`).
      if ('*?'.includes(c) || (c === '[' && !testCommand(s, from, i)) || (c === '{' && /^\{[^}\s]*[,.][^}\s]*\}/.test(s.slice(i)))) dynamic = true;
      text += c;
      i++;
    }
  }
  const one = /^(")?\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})(")?$/.exec(s.slice(from, i));
  const only = one && Boolean(one[1]) === Boolean(one[4]) ? { name: (one[2] ?? one[3])!, quoted: Boolean(one[1]) } : undefined;
  const word: Word = { text, dynamic, ...(known !== undefined ? { known } : {}) };
  return { word: only ? { ...word, variable: only } : word, end: i };
}

/** Whether the `[` at `at` is part of a word that is, unquoted, `[` or `[[` and nothing else. */
function testCommand(s: string, from: number, at: number): boolean {
  const word = /^\[\[?/.exec(s.slice(from, from + 2))?.[0];
  if (!word) return false;
  const end = from + word.length;
  return at < end && (end === s.length || META.has(s[end]!));
}

/** The text of a double-quoted part, its variables resolved where they can be. */
function readDouble(inner: string, resolve: Resolve): Word {
  let text = '';
  let dynamic = false;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (c === '\\' && '$`"\\\n'.includes(inner[i + 1] ?? '')) {
      text += inner[i + 1];
      i++;
    } else if (c === '`' || (c === '$' && inner[i + 1] === '(')) {
      // Its body went to subs while the quote was closed; skip it here.
      dynamic = true;
      if (c === '`') i = closeBacktick(inner, i + 1, []) - 1;
      else i = closeParen(inner, i + 2) - 1;
    } else if (c === '$' && inner[i + 1] === '{') {
      const end = closeBrace(inner, i + 2, []);
      const value = resolveName(inner.slice(i + 2, end - 1), resolve);
      if (value === null) dynamic = true;
      else text += value;
      i = end - 1;
    } else if (c === '$' && /[A-Za-z_]/.test(inner[i + 1] ?? '')) {
      const name = /^[A-Za-z_]\w*/.exec(inner.slice(i + 1))![0];
      const value = resolve(name);
      if (value === null) dynamic = true;
      else text += value;
      i += name.length;
    } else if (c === '$' && SPECIAL_AFTER_DOLLAR.test(inner[i + 1] ?? '')) {
      dynamic = true;
      i++;
    } else text += c;
  }
  return { text, dynamic };
}

const resolveName = (name: string, resolve: Resolve) => (/^[A-Za-z_]\w*$/.test(name) ? resolve(name) : null);

// ---------------------------------------------------------------------------------------------------------
// Following the commands

interface Simple {
  words: Word[];
  redirects: Redirect[];
  /** Fed by a `|` from the command before it. */
  piped: boolean;
  /** The operator that ends it (`;`, `&&`, `|`, a newline…); null at the end of the text. */
  sep: string | null;
}

/** The simple commands of a token list, split at every operator. */
function simpleCommands(tokens: Token[]): Simple[] {
  const out: Simple[] = [];
  let current: Simple = { words: [], redirects: [], piped: false, sep: null };
  const flush = (op: string | null) => {
    current.sep = op;
    if (current.words.length > 0 || current.redirects.length > 0) out.push(current);
    // An empty command between two operators (`( (`) is not one: the operators around it still split.
    else if (out.length > 0 && op !== null) out[out.length - 1]!.sep = `${out[out.length - 1]!.sep} ${op}`;
    current = { words: [], redirects: [], piped: op === '|' || op === '|&', sep: null };
  };
  for (const t of tokens) {
    if (t.kind === 'word') current.words.push(t.word);
    else if (t.redirect) current.redirects.push(t.redirect);
    else flush(t.op);
  }
  flush(null);
  return out;
}

/** Operators after which the next command runs in the same shell, right after the one before it. */
const SAME_SHELL_NEXT = new Set([';', '\n', '&&']);
/** A word of a line, as the shell reads it (quotes and `$'…'` undone), that may change how words are split. */
/** The shells' tables that give a name a program, an alias or a function's code. */
const TABLE_NAMES = 'BASH_CMDS|BASH_ALIASES|commands|aliases|galiases|saliases|functions|functions_source|builtins|reswords|dis_\\w+';
/** A write to one in the text, wherever it stands: `commands[g]=…`, `functions+=(…)`, `${commands[g]::=…}`. */
const TABLE_WRITE = new RegExp(`(?<![\\w$])(?:${TABLE_NAMES})(?:\\[|\\+?=|\\()|\\$\\{[^}]*\\b(?:${TABLE_NAMES})\\b`);
/**
 * On the words as the shell reads them (quotes removed): an entry written (`typeset 'commands[g]'=…`), a name
 * reference or value naming a table (`typeset -n r=commands`), and a bare table name given to a command that sets
 * variables (`set -A functions …`, `read -A aliases`).
 */
const TABLE_ENTRY = new RegExp(`^(?:${TABLE_NAMES})(?:\\[|\\+?=|\\()|=(?:${TABLE_NAMES})(?:\\[|$)`);
const TABLE_WORD = new RegExp(`^(?:${TABLE_NAMES})$`);
const WRITES_NAMED = /^(set|zformat|zregexparse|pcre_match|zsystem|zselect|zsocket|ztcp|zpty|zstyle|zle)$/;
/**
 * A command whose arguments are names of variables to set, given one only known when it runs (`typeset -A "$T"`,
 * `read -A "$T"`, `set -A "$T" …`, `printf -v "$T" …`): the table it writes is not known. `NAME=$value` is fine.
 */
const NAME_TAKERS =
  /^(typeset|declare|local|private|export|readonly|integer|float|read|vared|mapfile|readarray|unset|zparseopts|getopts|sysread|getln|strftime|zstat|stat|zselect|zformat|zregexparse|pcre_match|zstyle|compadd|zle|zsocket|ztcp|zpty|zsystem)$/;
/** `NAME=` or `NAME+=` written out in full before any part only known when it runs: it sets NAME, whatever the value. */
const namesItself = (w: Word) => {
  const name = /^[A-Za-z_]\w*\+?=/.exec(w.text)?.[0];
  return name !== undefined && (w.known === undefined || w.known >= name.length);
};
const dynamicName = (s: Simple) => {
  const takes = s.words.some((w) => NAME_TAKERS.test(w.text)) || (s.words.some((w) => /^(set|printf|print)$/.test(w.text)) && s.words.some((w) => /^[-+]\w*[Av]/.test(w.text)));
  return takes && s.words.some((w, i) => i > 0 && w.dynamic && !namesItself(w));
};
/** A name reference (`typeset -n`, `declare -n`, `local -n`): what it writes is only known when it runs. */
const nameReference = (s: Simple) => s.words.some((w) => /^(typeset|declare|local)$/.test(w.text)) && s.words.some((w) => /^-\w*n/.test(w.text));
const writesTable = (text: string, simples: Simple[]) =>
  TABLE_WRITE.test(text) ||
  // zsh's ${(P)r::=…} writes the parameter r names.
  /\$\{\([^)]*P/.test(text) ||
  simples.some((s) => {
    const writer = s.words.some((w) => RUNS_OR_SETS.test(w.text) || WRITES_NAMED.test(w.text));
    return nameReference(s) || dynamicName(s) || s.words.some((w, i) => TABLE_ENTRY.test(w.text) || (writer && i > 0 && TABLE_WORD.test(w.text)));
  });
/** zsh's tables of code and options written as a word (functions[f]=…, functions+=(…), aliases[x]=…, options[…]=…). */
const CODE_TABLES = /^\w*(functions|aliases|options|builtins|commands|modules|parameters)\w*(\[|\+?=|\()/;
// eval, source and `.` make every variable unknown already (assignedNames); an autoloaded function is no snapshot's.
const touchesSplitting = (w: Word) =>
  /^(set|setopt|unsetopt|emulate|shopt|autoload|zmodload|functions|enable|disable)$/.test(w.text) ||
  /options\[|shwordsplit/i.test(w.text.replaceAll('_', ''));

/** A function defined in the text, on the tokens as the shell reads them: `(` right before `)`, or the word `function`. */
const definesFunction = (tokens: Token[]) =>
  tokens.some((t, i) => (t.kind === 'op' && t.op === '(' && tokens[i + 1]?.kind === 'op' && (tokens[i + 1] as { op: string }).op === ')') || (t.kind === 'word' && t.word.text === 'function'));
/**
 * Words, as the shell reads them, of commands that run text as code, set variables their own way or give them
 * attributes (read-only, upper case, a name reference): no value of the line is trusted. Only assignments may stand
 * between an assignment and its use, so this is for what runs before, and kept wide.
 */
const RUNS_OR_SETS =
  /^(eval|source|\.|read|mapfile|readarray|getopts|select|printf|print|vared|zparseopts|let|declare|typeset|local|private|export|readonly|unset|trap|integer|float|builtin|command|sysread|strftime|getln|zstat|zle|fc|exec|noglob|nocorrect|alias|unalias|functions|unfunction|autoload|zmodload|enable|disable)$/;

/**
 * zsh options a snapshot may set that leave how zsh splits words as it is: lower case, without `_` or a leading `no`.
 * Any other option, `set` with flags other than `-o`/`+o` of these, `emulate`, `options[…]` or `IFS` in a snapshot
 * makes how the session splits words unknown.
 */
const SAFE_OPTIONS = new Set(
  (
    'hashdirs hashcmds hashlistall login aliases interactivecomments extendedglob autocd promptsubst promptpercent ' +
    'banghist histignoredups histignorealldups histignorespace histreduceblanks histverify sharehistory incappendhistory ' +
    'appendhistory extendedhistory completeinword alwaystoend autopushd pushdignoredups pushdsilent correct correctall ' +
    'monitor zle beep listbeep histbeep autolist automenu autoparamslash listtypes'
  ).split(' '),
);

/** Whether a shell snapshot may make the session split words otherwise than its shell does by default. */
export function snapshotSplits(text: string): boolean {
  const safe = (option: string) => SAFE_OPTIONS.has(option.toLowerCase().replace(/[_'"\\-]/g, '').replace(/^no/, ''));
  if (/\bIFS\b|options\[|\bemulate\b|shwordsplit/i.test(text.replace(/[_'"\\]/g, ''))) return true;
  // Every set, setopt and unsetopt wherever it stands (after `;`, `builtin`, `then`, in a function or an alias), with
  // the words after it up to the next operator: only options known to leave the splitting pass.
  // A line continued with a backslash is one command: joined first.
  for (const part of text.replace(/\\\r?\n/g, ' ').replace(/['"\\]/g, '').split(/[\n;&|(){}`=]/)) {
    const words = part.trim().split(/\s+/);
    for (let at = 0; at < words.length; at++) {
      const rest = words.slice(at + 1);
      if ((words[at] === 'setopt' || words[at] === 'unsetopt') && !rest.every((w) => w.startsWith('#') || safe(w))) return true;
      if (words[at] !== 'set') continue;
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '-o' || rest[i] === '+o') {
          if (!safe(rest[++i] ?? '')) return true;
        } else if (/^[-+]/.test(rest[i]!)) return true;
      }
    }
  }
  return false;
}
/** Variables the shell sets or reads its own way (`$_`, `$RANDOM`, `$PWD`, zsh's tied arrays): their value is not the one assigned. */
const SPECIAL_NAMES = /^(_|RANDOM|SRANDOM|SECONDS|LINENO|EPOCH\w*|BASH\w*|FUNCNAME|PPID|UID|EUID|GID|EGID|OPTIND|OPTARG|REPLY|PIPESTATUS|HISTCMD|PWD|OLDPWD|IFS|PATH|HOME|CDPATH|status|argv|path|cdpath|fpath|pipestatus|psvar|funcstack|ZSH\w*|TTY\w*|MATCH|match|mbegin|mend|LANG|LC_\w+)$/;
/** Commands that may set, unset or trap a variable without `NAME=` in the text: a value set in the line is not trusted then. */
const SETS_VARIABLES = /(?:^|[\s;&|(`{])(?:trap|unset|declare|typeset|local|export|readonly|let|integer|float|vared|zparseopts)(?=[\s;&|)]|$)|\$\{[^}]*=/;

/**
 * The values set earlier in the line that a command may use as `$NAME`: an assignment of a known value (`B='…';`)
 * in a command of its own, right before this one in the same shell (`;`, a newline or `&&`, with only such
 * assignments between), the only assignment of that name in the whole text, and nothing in the line that sets
 * variables some other way. Anything else stays a value only known when it runs.
 */
function literalValues(simples: Simple[], at: number, text: string, assigned: Set<string> | 'all', shell: SessionShell | undefined, defines: boolean): Map<string, string> {
  const values = new Map<string, string>();
  // A command after else, elif or the end of a block may run where the assignment before it did not.
  const lead = simples[at]?.words[0];
  const branch = lead && !lead.dynamic && SHELL_KEYWORDS.has(lead.text) && !['{', '!', 'do', 'then'].includes(lead.text);
  // An alias of the session's shell may end in `&&` or `||`, and a function may set or trap the variable: not trusted.
  const own = (w: Word | undefined) => w !== undefined && !w.dynamic && (shell?.aliases.has(w.text) === true || shell?.functions.has(w.text) === true);
  const named = (s: Simple) => s.words.find((w) => w.dynamic || !(SHELL_KEYWORDS.has(w.text) || /^[A-Za-z_]\w*\+?=/.test(w.text)));
  const session = simples.slice(0, at + 1).some((s) => own(named(s)));
  // Read on the words as the shell reads them too: `'eval' 'B=git'` hides from the text, not from them.
  // A function defined in the line may run between two commands (zsh's TRAPDEBUG(), a trap that calls it).
  // A function or trap written into zsh's code tables runs between commands too, quoted "$B" or not.
  const runs = simples.some((s) => s.words.some((w) => RUNS_OR_SETS.test(w.text) || CODE_TABLES.test(w.text))) || defines;
  if (assigned === 'all' || branch || session || runs || SETS_VARIABLES.test(text)) return values;
  let j = at - 1;
  for (; j >= 0; j--) {
    const s = simples[j]!;
    // `&&` only right before the use: deeper in the chain, an assignment that fails (`A=$(false) && B=ls`) skips the rest.
    if (!(j === at - 1 ? SAME_SHELL_NEXT : UNCONDITIONAL_CHAIN).has(s.sep ?? '') || s.piped || s.redirects.length > 0) break;
    // Keywords before the assignments (`do B=…`, `then B=…`) run it all the same; coproc runs it in another shell.
    let k = 0;
    while (k < s.words.length && SHELL_KEYWORDS.has(s.words[k]!.text) && !s.words[k]!.dynamic && s.words[k]!.text !== 'coproc') k++;
    const words = s.words.slice(k);
    const pairs = words.map((w) => /^([A-Za-z_]\w*)=(.*)$/s.exec(w.text));
    if (words.length === 0 || pairs.some((p) => p === null)) break;
    words.forEach((w, k) => {
      const [, name, value] = pairs[k]!;
      const once = [...text.matchAll(new RegExp(`(?<![\\w$])${name}(?:\\[[^\\]]*\\])?\\+?=`, 'g'))].length === 1 && !new RegExp(`\\b(?:for|select)\\s+${name}\\b`).test(text);
      if (!w.dynamic && value !== '' && once && !SPECIAL_NAMES.test(name!) && !values.has(name!)) values.set(name!, value!);
    });
  }
  // The assignments run for sure only after the start, `;`, a newline or `&`: after `&&` or `||` they may not, and an
  // unset `$B` vanishes, so the next word would be the command (`false && B=ls; $B ./push.sh` runs ./push.sh).
  return j < 0 || UNCONDITIONAL_NEXT.has(simples[j]!.sep ?? '') ? values : new Map();
}

/** Operators after which the next command runs whatever the one before it did. */
const UNCONDITIONAL_NEXT = new Set([';', '\n', '&']);
/** The same, in the same shell: between two assignments of the chain. */
const UNCONDITIONAL_CHAIN = new Set([';', '\n']);

/** Names the command sets itself: their value is not the session's. 'all' when it may set any. */
function assignedNames(s: string): Set<string> | 'all' {
  if (/(?:^|[\s;&|(`])(?:read|mapfile|readarray|getopts|select|printf\s+-v|source|eval|\.)(?=\s)/.test(s)) return 'all';
  const names = new Set<string>();
  for (const m of s.matchAll(/([A-Za-z_]\w*)\+?=/g)) names.add(m[1]!);
  for (const m of s.matchAll(/\bfor\s+([A-Za-z_]\w*)/g)) names.add(m[1]!);
  return names;
}

const SHELL_KEYWORDS = new Set(['!', '{', '}', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', 'fi', 'done', 'esac', 'coproc']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish', 'csh', 'tcsh', 'ash']);
/**
 * Interpreters whose code may run a command: every argument is searched for the words of an outward command, so
 * `perl -le`, `python3 -Bc` and `node --eval=` are found as well as `-e`. The files they run are not read.
 */
const INTERPRETERS = new Set(['python', 'node', 'nodejs', 'bun', 'deno', 'perl', 'ruby', 'php', 'osascript', 'lua', 'tclsh', 'expect', 'awk', 'gawk', 'mawk', 'nawk', 'Rscript', 'pwsh', 'jshell', 'swift']);

/** Wrappers that run the rest of their words as a command: the options that take a value, and words before the command. */
const WRAPPERS: Record<string, { valued: string[]; positional?: number }> = {
  command: { valued: [] },
  builtin: { valued: [] },
  exec: { valued: ['-a'] },
  nohup: { valued: [] },
  noglob: { valued: [] },
  nocorrect: { valued: [] },
  time: { valued: ['-o', '-f'] },
  nice: { valued: ['-n'] },
  timeout: { valued: ['-s', '-k'], positional: 1 },
  gtimeout: { valued: ['-s', '-k'], positional: 1 },
  stdbuf: { valued: ['-i', '-o', '-e'] },
  sudo: { valued: ['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '-T'] },
  doas: { valued: ['-u', '-C'] },
  xargs: { valued: ['-n', '-L', '-P', '-I', '-E', '-d', '-s', '-a', '-J', '-R', '-l'] },
  caffeinate: { valued: ['-t', '-w'] },
  arch: { valued: ['-arch', '-e', '-d'] },
  ionice: { valued: ['-c', '-n', '-p'] },
  taskpolicy: { valued: ['-c', '-t', '-l', '-p'] },
  unbuffer: { valued: [] },
  chronic: { valued: [] },
  flock: { valued: ['-w', '-E'], positional: 1 },
  script: { valued: ['-F', '-t', '-T'], positional: 1 },
  busybox: { valued: [] },
};

/** Long options of xargs that take a value as the next word. */
const XARGS_LONG_VALUED = new Set(['--arg-file', '--delimiter', '--max-args', '--max-procs', '--max-chars', '--process-slot-var']);

/** Git commands that stay on the machine. Any other subcommand may be an alias, so it counts as outward. */
const GIT_KNOWN = new Set(
  (
    'add am annotate apply archive backfill bisect blame branch bugreport bundle cat-file check-attr check-ignore check-mailmap ' +
    'check-ref-format checkout checkout-index cherry cherry-pick citool clean clone column commit commit-graph commit-tree config ' +
    'count-objects credential credential-cache credential-store credential-osxkeychain describe diagnose diff diff-files diff-index ' +
    'diff-pairs diff-tree difftool fast-export fast-import fetch fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo ' +
    'format-patch fsck fsck-objects gc get-tar-commit-id grep gui hash-object help hook index-pack init init-db instaweb ' +
    'interpret-trailers last-modified log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge-base merge-file ' +
    'merge-index merge-one-file merge-tree mergetool mktag mktree multi-pack-index mv name-rev notes pack-objects pack-redundant ' +
    'pack-refs patch-id prune prune-packed range-diff read-tree rebase reflog refs remote repack replace replay repo request-pull ' +
    'rerere reset restore rev-list rev-parse revert rm scalar send-email shortlog show show-branch show-index show-ref ' +
    'sparse-checkout stage stash status stripspace submodule switch symbolic-ref tag unpack-file unpack-objects update-index ' +
    'update-ref update-server-info var verify-commit verify-pack verify-tag version whatchanged worktree write-tree lfs subtree svn p4'
  ).split(' '),
);
/** Git commands that send to a remote or merge (`pull` merges what it fetched; `pull-request` is hub's). */
const GIT_OUTWARD = new Set(['push', 'merge', 'pull', 'send-pack', 'http-push', 'pull-request']);
/** Subcommands of git commands that send or merge. */
const GIT_OUTWARD_SUB: Record<string, string[]> = { subtree: ['push', 'pull', 'merge'], lfs: ['push'], svn: ['dcommit'], p4: ['submit'] };
/** Git global options that take the next word as their value. */
const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path', '--attr-source', '--list-cmds']);
/** Options of git commands whose value is a command git runs. */
const GIT_COMMAND_OPTIONS: Record<string, string[]> = {
  rebase: ['-x', '--exec'],
  difftool: ['-x', '--extcmd'],
  fetch: ['--upload-pack'],
  clone: ['-u', '--upload-pack'],
  'ls-remote': ['--upload-pack'],
  'fetch-pack': ['--upload-pack', '--exec'],
  archive: ['--exec'],
  'filter-branch': ['--env-filter', '--tree-filter', '--index-filter', '--msg-filter', '--commit-filter', '--tag-name-filter', '--parent-filter'],
};
/** Variables whose value a program runs as a command (BASH_ENV and ENV: a file of commands a shell reads first). */
const COMMAND_VARIABLES = /^(GIT_(SEQUENCE_)?EDITOR|GIT_PAGER|GIT_SSH(_COMMAND)?|GIT_ASKPASS|SSH_ASKPASS|GIT_EXTERNAL_DIFF|GIT_PROXY_COMMAND|GH_PAGER|GH_EDITOR|GH_BROWSER|BROWSER|EDITOR|VISUAL|PAGER|MANPAGER|FCEDIT|LESSOPEN|LESSCLOSE|PS4|PROMPT_COMMAND|BASH_ENV|ENV)$/;
/** Variables that bring in git config, a git program folder or code from elsewhere: not followed, so outward. */
const UNSURE_VARIABLES = /^(GIT_CONFIG(_PARAMETERS|_COUNT|_KEY_\d+|_VALUE_\d+|_GLOBAL|_SYSTEM)?|GIT_EXEC_PATH|GIT_TEMPLATE_DIR|ZDOTDIR|LD_PRELOAD|DYLD_INSERT_LIBRARIES)$/;
/** Variables that move where git and gh find their config or themselves: outward for a git or gh after them. */
const MOVING_VARIABLES = /^(HOME|XDG_CONFIG_HOME|PATH|GH_CONFIG_DIR)$/;
/** Variables that point git at another repo or another git folder: after one, the branch check cannot tell which repo it is. */
const GIT_REPO_VARIABLES = /^(GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR|GIT_OBJECT_DIRECTORY|GIT_INDEX_FILE|GIT_NAMESPACE)$/;
/** Git config keys whose value git runs as a command. */
export const GIT_COMMAND_KEYS =
  /^(core\.(editor|pager|sshcommand|askpass|fsmonitor|gitproxy)|sequence\.editor|diff\.external|diff\..+\.(command|textconv)|merge\..+\.driver|filter\..+\.(clean|smudge|process)|credential\.(.+\.)?helper|gpg\.(.+\.)?program|pager\..+|remote\..+\.(uploadpack|receivepack)|uploadpack\.packobjectshook|(difftool|mergetool)\..+\.(cmd|path)|interactive\.difffilter|core\.alternaterefscommand|submodule\..+\.update|web\.browser|browser\..+\.cmd|sendemail\..*(cmd|command)|trailer\..+\.(cmd|command)|gpg\.ssh\.defaultkeycommand|hook\..+\.command|man\..+\.cmd|guitool\..+\.cmd|sendemail\.smtpserver)$/;
/** Git config keys that bring in more config, hooks or transports: not followed, so outward. */
export const GIT_UNSURE_KEYS = /^(include\.path|includeif\..+|core\.hookspath|core\.worktree|init\.templatedir|protocol\..+)$/;
/** Programs that write the files their words name: a script they touch earlier in the line is not read as it is now. */
const FILE_WRITERS = new Set(['cp', 'mv', 'ln', 'install', 'tee', 'dd', 'rsync', 'ditto', 'sed', 'perl', 'truncate']);
/** Programs that write files their words do not name (an archive's, a download's): after one, any path may be written. */
const ANY_WRITERS = new Set(['tar', 'unzip', 'gunzip', 'bunzip2', 'xz', 'unxz', '7z', 'cpio', 'pax', 'patch', 'curl', 'wget', 'npx', 'degit']);
/** find's actions that write the file named after them. */
const FIND_WRITES = new Set(['-fprint', '-fprint0', '-fprintf', '-fls']);
/** Git commands that change files of the worktree. */
const GIT_WORKTREE_WRITERS = new Set(['checkout', 'switch', 'restore', 'reset', 'stash', 'apply', 'am', 'cherry-pick', 'rebase', 'revert', 'read-tree', 'checkout-index', 'merge', 'pull', 'clone', 'worktree', 'submodule', 'sparse-checkout', 'mv', 'rm', 'bisect']);

/** hub's own commands besides git's. */
const HUB_KNOWN = new Set(['browse', 'compare', 'create', 'fork', 'ci-status', 'issue', 'release', 'sync', 'gist', 'api']);
/** gh command groups. Any other first word may be an alias or an extension, so it counts as outward. */
const GH_KNOWN = new Set(
  (
    'accessibility agent-task alias api attestation auth browse cache co codespace completion config copilot extension gist ' +
    'gpg-key help issue label org pr preview project release repo ruleset run search secret ssh-key status variable workflow version'
  ).split(' '),
);

/**
 * gh commands that make or change a release, or start a workflow (the one that publishes runs on a release tag):
 * always the person's, whatever the worker push setting says (push-branch pushes one branch, never a tag).
 * `gh release create` makes the tag on GitHub when it is not there yet; `gh run rerun` runs a workflow again with the
 * GITHUB_SHA and GITHUB_REF of its first event (GitHub's docs on re-running workflows), so a re-run of a tag's run
 * starts its release job again.
 */
const GH_RELEASE_ACTIONS: Record<'release' | 'workflow' | 'run', string[]> = {
  release: ['create', 'edit', 'delete', 'delete-asset', 'upload'],
  workflow: ['run', 'enable', 'disable'],
  run: ['rerun'],
};

/**
 * Whether a `git push` sends a tag, as its words say: `--tags`, `--follow-tags`, `--mirror`, a refspec under
 * refs/tags/, `tag <name>`, or push.followTags set with `-c`. A push of a tag starts a release, so the prompt names
 * it; every push asks anyway, and one whose words do not say (a tag pushed by its short name, push.followTags in
 * the repo's config) asks as a push.
 */
function pushesTag(options: Word[], rest: Word[]): boolean {
  if (rest.some((w) => ['--tags', '--follow-tags', '--mirror'].includes(w.text) || /(^|[+:])refs\/tags\//.test(w.text))) return true;
  if (rest.some((w, j) => w.text === 'tag' && j > 0 && !rest[j - 1]!.text.startsWith('-') && rest[j + 1] !== undefined)) return true;
  return options.some((w, j) => {
    const value = w.text === '-c' ? (options[j + 1]?.text ?? '') : w.text.startsWith('-c') ? w.text.slice(2) : '';
    return /^push\.followtags(=(?!(false|no|off|0)$).*)?$/i.test(value);
  });
}

/**
 * Whether a text holds the words of an outward command, for code Bulbboard cannot read as a shell. A git config key
 * (`push.followTags`, `pull.rebase`: the word, a dot, a name) is not the command of that word; the same word later in
 * the text still is (`git -c push.followTags=true push`).
 */
export function mentionsOutward(text: string, commit = false): Outward {
  const git = /\b(?:git|hub)\b[^\n;]*?\b(push|merge|pull|send-pack|http-push|pull-request|dcommit)\b(?!\.[A-Za-z])/.exec(text);
  if (git) return `git ${git[1]}`;
  const gh = /\bgh\b[^\n;]*?\bpr\b[^\n;]*?\b(create|merge|new)\b/.exec(text);
  if (gh) return `gh pr ${gh[1]}`;
  for (const [group, actions] of Object.entries(GH_RELEASE_ACTIONS)) {
    const found = new RegExp(String.raw`\bgh\b[^\n;]*?\b${group}\b[^\n;]*?\b(${actions.join('|')})\b`).exec(text);
    if (found) return `gh ${group} ${found[1]}`;
  }
  if (/\b(?:mergePullRequest|createPullRequest|enablePullRequestAutoMerge)\b/.test(text)) return 'a pull request through the GitHub API';
  if (commit && /\bgit\b[^\n;]*?\bcommit\b/.test(text)) return 'git commit';
  return null;
}

/** How a command was reached: a command word is read in full; any other word only for what it names plainly. */
type Mode = 'strict' | 'loose';

const NO_STDIN: Pick<Simple, 'redirects' | 'piped'> = { redirects: [], piped: false };

/** What one simple command may write: the paths it names, a path only known when it runs, or any path (an archive, a checkout). */
interface Writes {
  paths: Set<string>;
  unknown: boolean;
  any: boolean;
}

class Follower {
  /** Aliases being expanded: a shell does not expand an alias inside its own expansion. */
  private readonly expanding = new Set<string>();

  private readonly ctx: ShellContext;
  /** The first part Bulbboard could not read; the check goes on, for an outward command later in the line. */
  unreadable: string | null = null;
  /** The first reason the check could not finish. */
  unfinished: string | null = null;
  /** The first thing a worker may never do (leave its session, change Bulbboard's files): it ends the check. */
  refused: string | null = null;

  constructor(ctx: ShellContext) {
    this.ctx = ctx;
  }

  /** What a worker may never do, whatever else the command does: noted, and the walk stops. */
  private refuse(reason: string): Outward {
    this.refused ??= reason;
    return reason;
  }

  /** What each simple command of the line may write (a redirect target, a word of cp or mv), for the scripts the line runs. */
  private readonly writes = new Map<Simple, { all: Writes; own: Writes }>();
  /** The simple command being checked: what it writes itself does not count for the script it runs. */
  private current: Simple | null = null;
  /** HOME, PATH or XDG_CONFIG_HOME set earlier in the line: git and gh may read other config or be another program. */
  private moved: string | null = null;
  /** GIT_DIR or another variable that moves git to another repo, set in the line: the branch check cannot tell the repo. */
  private otherRepo = false;

  /** Whether the check is past its deadline. */
  private late(): boolean {
    return this.ctx.deadline !== undefined && Date.now() > this.ctx.deadline;
  }

  /** What Bulbboard cannot follow: noted, and the rest is read on; the text's answer stays what it finds for sure. */
  private unsure(reason: string): Outward {
    this.unreadable ??= reason;
    return null;
  }

  /** A check that cannot finish, whatever the command says: noted, and nothing more is read of this text. */
  private cannotFinish(reason: string): Outward {
    this.unfinished ??= reason;
    return null;
  }

  /** The first plainly outward thing in a piece of shell text; what it cannot read or finish is noted beside it. */
  text(s: string, cwd: string | null, depth: number): Outward {
    if (this.late()) return this.cannotFinish('a check that ran out of time');
    if (this.ctx.shell?.incomplete) return this.cannotFinish('a shell setup it could not read in full');
    if (depth > MAX_DEPTH) return this.unsure('commands nested too deep to follow');
    const assigned = assignedNames(s);
    const resolve: Resolve = (name) => (assigned === 'all' || assigned.has(name) ? null : (this.ctx.env[name] ?? null));
    let lexed: Lexed;
    try {
      lexed = lex(s, resolve);
    } catch (err) {
      if (err instanceof Unreadable) return this.unsure(`a command Bulbboard cannot read (${err.message})`);
      throw err;
    }
    const plain = simpleCommands(lexed.tokens);
    // `$B` after `B='…';` reads as its value, each way the shell may split it.
    // A line or a session that may change how words are split: an unquoted one is not put in.
    const splitting = plain.some((simple) => simple.words.some(touchesSplitting)) || this.ctx.shell?.splitting === true;
    // `${ cmd; }` runs in this shell, and its end is found by counting braces, not as the shell finds it: the line is
    // unreadable (and no value set in it is put in to make it readable); a push read in it still asks.
    if (/\$\{[\s|]/.test(s)) this.unsure('a ${ …; } command, which Bulbboard does not read exactly');
    // As `hash` does: zsh's commands[g]=/usr/bin/git, functions[g]='git push', bash's BASH_CMDS[g]=…, BASH_ALIASES[g]=….
    if (writesTable(s, plain)) this.unsure("a write to the shell's table of commands, aliases or functions");
    const defines = definesFunction(lexed.tokens);
    const simples = plain.map((simple, k) => this.readings(simple, literalValues(plain, k, s, assigned, this.ctx.shell, defines), assigned, splitting));
    // A job sent to the background, a write to Bulbboard's files and a program that leaves the session are looked
    // for in the whole text first: a push earlier in the line must not hide them behind a question to the person.
    const background = backgroundJob(lexed.tokens, plain);
    if (background) return this.refuse(background);
    // What the line writes counts for every script it runs, before or after, and in its substitutions, which run first.
    let at = cwd;
    for (const readings of simples) {
      for (const simple of readings) {
        this.noteWrites(simple, at);
        const refused = this.protectedWrite(simple, at) ?? leavesSession(this.programOf(simple.words) ?? []);
        if (refused) return this.refuse(refused);
      }
      at = readings.length === 1 ? this.cd(readings[0]!.words, at) : null;
    }
    for (const sub of lexed.subs) {
      const found = this.text(sub, cwd, depth + 1);
      if (found) return found;
    }
    let here = cwd;
    for (const readings of simples) {
      if (this.late()) return this.cannotFinish('a check that ran out of time');
      for (const simple of readings) {
        const found = this.simple(simple, here, depth);
        if (found) return found;
      }
      here = readings.length === 1 ? this.cd(readings[0]!.words, here) : null;
    }
    return null;
  }

  /**
   * A command with the values set earlier in the line put in for `$NAME`: bash splits an unquoted one at blanks, zsh
   * does not unless SH_WORD_SPLIT is set, and a snapshot is not known to show an option set in ~/.zshenv. So a value
   * with blanks is split in bash, and read both ways in zsh or a shell not known: a push in either reading asks, a
   * reading that cannot be read refuses. A value with a glob or `~` in it is left as only known when it runs, and so is
   * an unquoted one where the line or the session sets IFS or an option that may change how words are split.
   */
  private readings(simple: Simple, values: Map<string, string>, assigned: Set<string> | 'all', splitting: boolean): Simple[] {
    if (values.size === 0) return [simple];
    const ifs = splitting || this.ctx.env.IFS !== undefined || assigned === 'all' || assigned.has('IFS');
    const put = (split: boolean): Word[] =>
      simple.words.flatMap((w) => {
        const value = w.variable && w.dynamic ? values.get(w.variable.name) : undefined;
        if (value === undefined || /[*?[~]/.test(value) || (ifs && !w.variable!.quoted)) return [w];
        if (w.variable!.quoted || !split) return [{ text: value, dynamic: false }];
        return value.split(/[ \t\n]+/).filter((part) => part !== '').map((text) => ({ text, dynamic: false }));
      });
    const blanks = simple.words.some((w) => w.variable && !w.variable.quoted && /[ \t\n]/.test(values.get(w.variable.name) ?? ''));
    // The snapshots' shell counts only where the session's own SHELL says the same: a snapshot file can be planted.
    const own = path.basename(this.ctx.env.SHELL || '');
    const name = this.ctx.shell?.name === own ? own : null;
    const ways = !blanks ? [false] : name === 'bash' ? [true] : [true, false];
    return ways.map((split) => ({ ...simple, words: put(split) }));
  }

  /** The folder after `cd <path>`; null when it cannot be told. */
  private cd(words: Word[], cwd: string | null): string | null {
    const [name, target] = words;
    if (!name || (name.text !== 'cd' && name.text !== 'pushd')) return cwd;
    if (!target) return this.ctx.env.HOME ?? null;
    if (target.dynamic || target.text === '-') return null;
    const dir = this.home(target.text);
    if (path.isAbsolute(dir)) return dir;
    return cwd === null ? null : path.resolve(cwd, dir);
  }

  /** Records the files a command may write, for a script run elsewhere in the same line. */
  private noteWrites(simple: Simple, cwd: string | null): void {
    const writes: Writes = { paths: new Set(), unknown: false, any: false };
    // What counts for the command's own script too: a redirect that adds to the file while the script is read.
    const own: Writes = { paths: new Set(), unknown: false, any: false };
    const add = (w: Word | null, into: Writes[] = [writes]) => {
      if (!w) return;
      const p = this.home(w.text);
      for (const x of into) {
        if (w.dynamic || (!path.isAbsolute(p) && cwd === null)) x.unknown = true;
        else x.paths.add(samePath(path.isAbsolute(p) ? p : path.resolve(cwd!, p)));
      }
    };
    for (const r of simple.redirects) {
      // `>& file` writes the file as `&>` does; `>&2` and `>&-` move or close a descriptor.
      if (r.op === '>&' && (!r.target || /^(\d+|-)$/.test(r.target.text))) continue;
      // The shell opens a redirect before the command runs: one that empties the file leaves its own script empty,
      // one that appends (or opens it to read and write) can add to it while a shell still reads it.
      if (['>>', '&>>', '<>'].includes(r.op)) add(r.target, [writes, own]);
      else if (['>', '>|', '&>', '>&'].includes(r.op)) add(r.target);
    }
    const words = simple.words;
    if (words.some((w) => ANY_WRITERS.has(path.basename(w.text)))) writes.any = true;
    const at = words.findIndex((w) => FILE_WRITERS.has(path.basename(w.text)));
    if (at !== -1) for (const w of words.slice(at + 1)) if (!w.text.startsWith('-')) add(w);
    // find writes the file after -fprint, -fprint0, -fprintf and -fls (-fprintf with text of its own choosing),
    // whatever name it runs under (gfind, a link): the words are counted on any command.
    words.forEach((w, i) => FIND_WRITES.has(w.text) && add(words[i + 1] ?? null));
    const git = words.findIndex((w) => path.basename(w.text) === 'git');
    if (git !== -1 && words.slice(git + 1).some((w) => GIT_WORKTREE_WRITERS.has(w.text))) writes.any = true;
    this.writes.set(simple, { all: writes, own });
  }

  /**
   * Why a simple command may not run because it changes Bulbboard's own files (ShellContext.protect), or null: a
   * redirect, or the words a known writer writes, in a place of `protect`. A word only known when it runs counts by
   * the part known before it (`~/.config/bul*`, `~/.config/bulbboard/$F`); a path wholly unknown is not followed.
   */
  private protectedWrite(simple: Simple, cwd: string | null): string | null {
    const places = this.ctx.protect;
    if (!places || places.length === 0) return null;
    /**
     * `tree`: the word's folder and all under it change (rm, mv's source), so a folder above a protected one counts.
     * `whole`: the path itself is replaced (a link's or a rename's destination).
     */
    const hit = (w: Word | null | undefined, tree = false, file?: string, git = false, whole = false): string | null => {
      // A word that starts with a variable (`"$OUT"`, `$T/x.log`) names no path Bulbboard can tell; one that starts
      // with a glob (`*`) is in the folder the command runs in.
      if (!w || (w.dynamic && (w.known ?? 0) === 0 && !/^[*?[{]/.test(w.text))) return null;
      const known = w.dynamic ? w.text.slice(0, w.known ?? 0) : w.text;
      const p = this.home(known);
      if (!path.isAbsolute(p) && cwd === null) return null;
      // Joined as text, not resolved: protectedPlace walks `..` the way the system does, after the links before it.
      const full = path.isAbsolute(p) ? p : `${cwd}/${p}`;
      if (file !== undefined && w.dynamic) return null;
      const place = protectedPlace(file === undefined ? full : `${full}/${file}`, places, { tree, partial: w.dynamic && file === undefined, git, whole });
      return place === null ? null : `a write to ${place}`;
    };
    /**
     * Nothing is renamed, copied, linked or unpacked into an exception folder (heldException), whatever it is now: a
     * link or a folder put there could carry a later write out of it, in the same line or a later line of a script, all
     * checked before any of it runs. A file is written there by a redirect, a writer or the Edit tool, never moved in.
     */
    const putInto = (dest: Word | null | undefined): string | null => {
      if (!dest || dest.dynamic) return null;
      const p = this.home(dest.text);
      if (!path.isAbsolute(p) && cwd === null) return null;
      const place = exceptionOf(path.isAbsolute(p) ? p : `${cwd}/${p}`, places);
      return place === null ? null : `a write to ${place}`;
    };
    for (const r of simple.redirects) {
      if (r.op === '>&' && (!r.target || /^(\d+|-)$/.test(r.target.text))) continue;
      if (['>', '>|', '>>', '&>', '&>>', '<>', '>&'].includes(r.op)) {
        const found = hit(r.target);
        if (found) return found;
      }
    }
    const program = this.programOf(simple.words);
    return program ? this.writerTargets(path.basename(program[0]!.text), program.slice(1), hit, putInto) : null;
  }

  /**
   * The program a simple command runs, with its words: past assignments, keywords (not `coproc`, which sends it to the
   * background) and the wrappers Bulbboard knows (`env`, `sudo`, `timeout`, `xargs`…; not `nohup`, which keeps it
   * running). null when it runs none, or a name only known when it runs.
   */
  private programOf(words: Word[]): Word[] | null {
    let rest = [...words];
    for (;;) {
      while (rest.length > 0 && (/^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/.test(rest[0]!.text) || (SHELL_KEYWORDS.has(rest[0]!.text) && rest[0]!.text !== 'coproc' && !rest[0]!.dynamic))) rest.shift();
      const head = rest[0];
      if (!head || head.dynamic) return null;
      const name = path.basename(head.text);
      if (name === 'env') {
        let i = 1;
        while (i < rest.length && (rest[i]!.text.startsWith('-') || /^[A-Za-z_]\w*=/.test(rest[i]!.text))) {
          // -S splits a string into words: the walk reads it as shell text (Follower.env).
          if (/^(-S|--split-string)/.test(rest[i]!.text)) return null;
          i += ['-u', '-C', '-P', '--unset', '--chdir'].includes(rest[i]!.text) ? 2 : 1;
        }
        rest = rest.slice(i);
      } else if (name in WRAPPERS && name !== 'nohup') rest = name === 'xargs' ? this.xargs(rest.slice(1)) : this.unwrap(name, rest.slice(1));
      else return rest;
    }
  }

  /** What the writer `name` writes among `args`, checked by `hit`; null when none is protected. */
  private writerTargets(
    name: string,
    args: Word[],
    hit: (w: Word | null | undefined, tree?: boolean, file?: string, git?: boolean, whole?: boolean) => string | null,
    putInto: (dest: Word | null | undefined) => string | null = () => null,
  ): string | null {
    const operands = args.filter((w) => !w.text.startsWith('-') || w.text === '-');
    const first = (...found: Array<string | null>) => found.find((f) => f !== null) ?? null;
    const valueOf = (short: string[], long: string[]): Word[] => {
      const out: Word[] = [];
      args.forEach((w, i) => {
        if (short.includes(w.text) || long.includes(w.text)) out.push(args[i + 1] ?? { text: '', dynamic: true });
        for (const l of long) if (w.text.startsWith(`${l}=`)) out.push({ ...w, text: w.text.slice(l.length + 1), known: w.known === undefined ? undefined : Math.max(0, w.known - l.length - 1) });
      });
      return out;
    };
    const all = (words: Word[], tree = false) => first(...words.map((w) => hit(w, tree)));
    if (TREE_CHANGERS.has(name)) return all(operands, true);
    if (FILE_CHANGERS.has(name)) return all(operands);
    if (name === 'mv' || COPIERS.has(name)) {
      const into = valueOf(['-t'], ['--target-directory']);
      const dest = into[0] ?? operands.at(-1);
      const sources = into.length > 0 ? operands : operands.slice(0, -1);
      const deletes = args.some((w) => w.text.startsWith('--delete'));
      const links = name === 'ln' || name === 'gln';
      // A link's relative source is read from the link's own folder, not the shell's: `ln -s . ~/.claude/findings` points
      // at ~/.claude whatever folder it runs in. The destination may be that folder or the link itself.
      const base = links && dest && !dest.dynamic ? this.home(dest.text) : null;
      const fromLink = base === null ? [] : sources.filter((s) => !s.dynamic && !path.isAbsolute(this.home(s.text))).flatMap((s) => [base, path.dirname(base)].map((b) => ({ ...s, text: `${b}/${s.text}` })));
      return first(
        // A link into Bulbboard's files lets a later write go there under another name: made in the same line, it is not
        // there yet when the line is checked, so making it is refused too.
        name === 'mv' || links || makesLinks(name, args) ? all([...sources, ...fromLink], true) : null,
        name === 'rsync' ? all(valueOf([], ['--link-dest']), true) : null,
        hit(dest, deletes, undefined, false, name === 'mv' || links),
        putInto(dest),
        ...sources.map((s) => (s.dynamic ? null : hit(dest, false, path.basename(s.text.replace(/\/+$/, ''))))),
      );
    }
    if (name === 'dd') return all(args.filter((w) => w.text.startsWith('of=')).map((w) => ({ ...w, text: w.text.slice(3), known: w.known === undefined ? undefined : Math.max(0, w.known - 3) })));
    if (IN_PLACE_EDITORS.has(name) && args.some((w) => /^-[A-Za-z]*i/.test(w.text) || w.text.startsWith('--in-place'))) return all(operands);
    if (name === 'curl') return all(valueOf(['-o'], ['--output']).concat(args.filter((w) => /^-o./.test(w.text)).map((w) => ({ ...w, text: w.text.slice(2) }))));
    if (name === 'wget') return first(all(valueOf(['-O'], ['--output-document'])), all(valueOf(['-P'], ['--directory-prefix']), true));
    if (name === 'tar' || name === 'bsdtar' || name === 'gtar') {
      const creates = /^-?[A-Za-z]*[cru]/.test(args[0]?.text ?? '');
      return first(all(valueOf(['-C'], ['--directory']), true), ...valueOf(['-C'], ['--directory']).map((d) => putInto(d)), creates ? all(valueOf(['-f'], ['--file'])) : null);
    }
    if (name === 'unzip') return first(all(valueOf(['-d'], []), true), ...valueOf(['-d'], []).map((d) => putInto(d)));
    if (name === 'find') {
      const expression = args.findIndex((w) => /^[-(!]/.test(w.text));
      const starts = expression === -1 ? args : args.slice(0, expression);
      // -delete, and rm or chmod run on what it finds, change the folders it starts from; cp or tee write their own words.
      const groups = args.flatMap((w, i) => {
        if (!/^-(exec|execdir|ok|okdir)$/.test(w.text)) return [];
        const end = args.findIndex((x, j) => j > i && (x.text === ';' || x.text === '+'));
        return [args.slice(i + 1, end === -1 ? undefined : end).map((x) => (x.text.includes('{}') ? { text: '', dynamic: true } : x))];
      });
      const onFound = groups.some((g) => TREE_CHANGERS.has(path.basename(g[0]?.text ?? '')) || g[0]?.text === 'mv');
      if (args.some((w) => w.text === '-delete') || onFound) return all(starts, true);
      return first(all(args.filter((_, i) => i > 0 && FIND_WRITES.has(args[i - 1]!.text))), ...groups.map((g) => (g[0] && !g[0].dynamic ? this.writerTargets(path.basename(g[0].text), g.slice(1), hit) : null)));
    }
    if (name === 'git') {
      const dir = valueOf(['-C'], [])[0];
      const verb = args.find((w, i) => !w.text.startsWith('-') && args[i - 1]?.text !== '-C' && args[i - 1]?.text !== '-c');
      const after = verb ? args.slice(args.indexOf(verb) + 1).filter((w) => !w.text.startsWith('-')) : [];
      // A path it names inside a tree's .claude or .git folder (`git checkout other -- .claude/settings.json`) is a write
      // there, though git keeps the rest of the tree: checked from the folder of -C.
      if (verb && GIT_WORKTREE_WRITERS.has(verb.text)) {
        for (const w of after.filter((x) => x.text.split('/').some((part) => part === '.claude' || part === '.git'))) {
          const at = dir && !path.isAbsolute(this.home(w.text)) ? { ...w, text: `${dir.text}/${w.text}`, known: w.known === undefined ? undefined : w.known + dir.text.length + 1, dynamic: w.dynamic || dir.dynamic } : w;
          const found = hit(at, true);
          if (found) return found;
        }
      }
      if (verb && (GIT_WORKTREE_WRITERS.has(verb.text) || verb.text === 'init') && dir) return hit(dir, true, undefined, true);
      if (verb?.text === 'clone' || verb?.text === 'init') return hit(after.at(verb.text === 'clone' ? 1 : 0) ?? null, true);
      if (verb?.text === 'worktree' && after[0]?.text === 'add') return hit(after[1] ?? null, true);
      return null;
    }
    if (PACKAGE_MANAGERS.has(name)) {
      const verb = operands[0]?.text ?? '';
      const global = args.some((w) => w.text === '-g' || w.text === '--global' || w.text === '--location=global') || verb === 'global';
      const changes = /^(i|install|add|un|uninstall|remove|rm|r|update|up|upgrade|link|ln)$/.test(verb) || verb === 'global';
      if (changes && (global || ((verb === 'link' || verb === 'ln') && operands.length === 1))) return `a global ${name} ${verb}, which may replace Bulbboard's install`;
      return null;
    }
    if (name === 'brew') {
      const verb = operands[0]?.text ?? '';
      const named = operands.slice(1);
      if (/^(upgrade|reinstall|uninstall|remove|rm|link|unlink|switch|install)$/.test(verb) && (named.length === 0 ? verb !== 'install' : named.some((w) => w.dynamic || OUR_PACKAGE.test(w.text)))) {
        return `brew ${verb}, which may replace Bulbboard's install`;
      }
    }
    return null;
  }

  /**
   * A second command the one being checked runs inside it (`find -exec`, `git bisect run`, a shell reading BASH_ENV):
   * it runs after the first one's own words may have written (`find -exec curl -o x ; -exec ./x ;`), so every
   * write of that command counts for it, its own included.
   */
  private inner<T>(check: () => T): T {
    const outer = this.current;
    this.current = null;
    try {
      return check();
    } finally {
      this.current = outer;
    }
  }

  /** What the commands of the line may write: all of each other one, and what adds to the file of the one being checked. */
  private othersWrite(): { any: boolean; unknown: boolean; named: (file: string) => boolean } {
    const others = [...this.writes].map(([s, w]) => (s === this.current ? w.own : w.all));
    return {
      any: others.some((w) => w.any),
      unknown: others.some((w) => w.unknown),
      named: (file) => others.some((w) => [...w.paths].some((t) => file === t || file.startsWith(`${t}/`))),
    };
  }

  private home(p: string): string {
    return p.replace(/^~(?=\/|$)/, this.ctx.env.HOME ?? homedir());
  }

  /** The first outward thing in one simple command. */
  private simple(simple: Simple, cwd: string | null, depth: number): Outward {
    const outer = this.current;
    this.current = simple;
    try {
      return this.simpleNow(simple, cwd, depth);
    } finally {
      this.current = outer;
    }
  }

  private simpleNow(simple: Simple, cwd: string | null, depth: number): Outward {
    const words = [...simple.words];
    // Keywords (`do`, `then`, `!`) and leading assignments, in any order (`do c=$(…)`), before the command's name.
    // An assignment's value may be a command others run (GIT_EDITOR, GIT_SSH_COMMAND).
    for (;;) {
      if (words.length > 0 && /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/.test(words[0]!.text)) {
        const found = this.assignment(words.shift()!, cwd, depth);
        if (found) return found;
      } else if (words.length > 0 && SHELL_KEYWORDS.has(words[0]!.text) && !words[0]!.dynamic) words.shift();
      else break;
    }
    if (words.length === 0) return null;
    return this.command(words, simple, cwd, depth, 'strict');
  }

  /** A value that may be run as a command by a program Bulbboard does not know of: read as shell text when it could be one. */
  private value(value: string, cwd: string | null, depth: number): Outward {
    if (!/[\s;&|`$]/.test(value)) return null;
    return this.text(value, cwd, depth + 1);
  }

  /**
   * `NAME=value`: a variable programs run (GIT_EDITOR) is followed even as one word, one that brings in config is
   * outward, and any other value that could be a command is read as one too, for a program not in the list.
   */
  private assignment(word: Word, cwd: string | null, depth: number): Outward {
    const eq = word.text.indexOf('=');
    const name = word.text.slice(0, eq).replace(/[[+].*$/, '');
    const value = word.text.slice(eq + 1);
    if (UNSURE_VARIABLES.test(name)) return this.unsure(`${name} set by the command`);
    if (MOVING_VARIABLES.test(name)) this.moved ??= name;
    if (GIT_REPO_VARIABLES.test(name)) this.otherRepo = true;
    if (!COMMAND_VARIABLES.test(name)) return word.dynamic ? null : this.value(value, cwd, depth);
    if (word.dynamic) return this.unsure(`${name} set to a command only known when it runs`);
    // A shell the command starts reads it, maybe after the command's own words wrote it.
    if (name === 'BASH_ENV' || name === 'ENV') return value === '' ? null : this.inner(() => this.script({ text: value, dynamic: false }, cwd, depth, true));
    return this.text(value, cwd, depth + 1);
  }

  private command(words: Word[], stdin: Pick<Simple, 'redirects' | 'piped'>, cwd: string | null, depth: number, mode: Mode): Outward {
    const [head, ...args] = words as [Word, ...Word[]];
    if (head.dynamic) return mode === 'strict' ? this.unsure('a command whose name is only known when it runs') : null;
    // zsh: `=git` is the path of git.
    if (/^=[^=]/.test(head.text)) return this.command([{ text: head.text.slice(1), dynamic: false }, ...args], stdin, cwd, depth, mode);
    const name = path.basename(head.text);
    const bare = !head.text.includes('/');
    // Reached through a wrapper, a script or `bash -c` too: `env nohup …`, `find -exec setsid …`.
    const leaves = leavesSession(words);
    if (leaves) return this.refuse(leaves);

    if (bare && mode === 'strict') {
      const alias = this.ctx.shell?.aliases.get(head.text);
      // An alias or function only adds: the command is read as expanded and as written, and outward if either is.
      if (alias !== undefined && !this.expanding.has(head.text)) {
        this.expanding.add(head.text);
        try {
          const found = this.text(`${alias} ${args.map((w) => (w.dynamic ? '"$_"' : quoteWord(w.text))).join(' ')}`, cwd, depth + 1);
          if (found) return found;
        } finally {
          this.expanding.delete(head.text);
        }
      }
      const fn = this.ctx.shell?.functions.get(head.text);
      if (fn === 'outward') return `the shell function ${head.text}`;
      if (fn === 'git' || fn === 'gh') {
        const found = this.command([{ text: fn, dynamic: false }, ...args], stdin, cwd, depth + 1, mode);
        if (found) return found;
      }
    }
    if (name === 'git' || name === 'hub') return this.git(args, cwd, depth, mode, name === 'hub');
    if (name === 'gh') return this.gh(args, cwd, depth, mode);
    if (SHELLS.has(name)) return this.shell(name, args, stdin, cwd, depth, mode);
    if (bare && (name === 'eval' || name === 'watch')) {
      const rest = name === 'watch' ? args.slice(args.findIndex((w) => !w.text.startsWith('-'))) : args;
      if (rest.some((w) => w.dynamic)) return this.unsure(`${name} of a command only known when it runs`);
      return this.text(rest.map((w) => w.text).join(' '), cwd, depth + 1);
    }
    if (bare && (name === 'source' || name === '.')) return args[0] ? this.script(args[0], cwd, depth, true) : null;
    if (bare && name === 'alias') {
      for (const w of args) {
        const eq = w.text.indexOf('=');
        const found = eq > 0 ? this.text(w.text.slice(eq + 1), cwd, depth + 1) : null;
        if (found) return found;
      }
      return null;
    }
    if (bare && ['export', 'declare', 'typeset', 'local', 'readonly'].includes(name)) {
      for (const w of args) {
        const found = /^[A-Za-z_]\w*\+?=/.test(w.text) ? this.assignment(w, cwd, depth) : null;
        if (found) return found;
      }
      return null;
    }
    // bash's `hash -p /usr/bin/git g` and zsh's `hash g=/usr/bin/git` make a later `g push` run git.
    if (bare && name === 'hash' && args.length > 0) return this.unsure('hash, which may give a program another name');
    if (bare && name === 'trap' && args[0] && !args[0].text.startsWith('-')) {
      return args[0].dynamic ? this.unsure('trap of a command only known when it runs') : this.text(args[0].text, cwd, depth + 1);
    }
    if (name === 'env') return this.env(args, stdin, cwd, depth, mode);
    if (name in WRAPPERS) {
      const rest = name === 'xargs' ? this.xargs(args) : this.unwrap(name, args);
      return rest.length > 0 ? this.command(rest, stdin, cwd, depth, mode) : null;
    }
    if (name === 'find') {
      const found = this.findExec(args, cwd, depth);
      if (found) return found;
    }
    if (INTERPRETERS.has(name) || INTERPRETERS.has(name.replace(/[\d.]+$/, ''))) {
      // Inline code (a word with blanks, brackets or `;`, not a file name) that starts a detached process.
      const detaches = args.find((w) => /[\s();=]/.test(w.text) && DETACHING_CODE.test(w.text));
      if (detaches) return this.refuse(LEAVES(`${name} code that starts a detached process`));
      for (const w of args) {
        const found = mentionsOutward(w.text, this.ctx.commit);
        if (found) return found;
      }
    }
    if (!bare && mode === 'strict') {
      const found = this.script(head, cwd, depth, false);
      if (found) return found;
    }
    return this.loose(args, cwd, depth);
  }

  /** Any later word that names git, gh or a shell with options plainly, as a wrapper Bulbboard does not know would run it. */
  private loose(args: Word[], cwd: string | null, depth: number): Outward {
    for (let i = 0; i < args.length; i++) {
      const w = args[i]!;
      if (w.dynamic) continue;
      const name = path.basename(w.text);
      if (name === 'git' || name === 'hub' || name === 'gh' || (SHELLS.has(name) && args[i + 1]?.text.startsWith('-'))) {
        const found = this.command(args.slice(i), NO_STDIN, cwd, depth, 'loose');
        if (found) return found;
      }
    }
    return null;
  }

  /** The words after a wrapper's own options. */
  private unwrap(name: string, args: Word[]): Word[] {
    const { valued, positional = 0 } = WRAPPERS[name]!;
    let i = 0;
    while (i < args.length && args[i]!.text.startsWith('-') && !args[i]!.dynamic) {
      const w = args[i++]!.text;
      if (w === '--') break;
      if (valued.includes(w)) i++;
    }
    return args.slice(i + positional);
  }

  /** The command xargs runs: its replace string and the words it adds at the end are only known when it runs. */
  private xargs(args: Word[]): Word[] {
    let replace: string | null = null;
    let i = 0;
    for (; i < args.length; i++) {
      const w = args[i]!;
      // An option only known when it runs may be a replace string: every word is then unknown.
      if (w.dynamic && w.text.startsWith('-')) return args.slice(i + 1).map((a) => ({ text: a.text, dynamic: true }));
      if (w.text === '--') {
        i++;
        break;
      }
      if (!w.text.startsWith('-') || w.text === '-') break;
      if (w.text.startsWith('--')) {
        const [name, value] = w.text.includes('=') ? [w.text.slice(0, w.text.indexOf('=')), w.text.slice(w.text.indexOf('=') + 1)] : [w.text, null];
        if (name === '--replace') replace = value ?? '{}';
        else if (value === null && XARGS_LONG_VALUED.has(name)) i++;
        continue;
      }
      // A group of short options: I, J and i set the replace string; n, L, P and their kin take a value.
      for (let k = 1; k < w.text.length; k++) {
        const c = w.text[k]!;
        const tail = w.text.slice(k + 1);
        if (c === 'I' || c === 'J') {
          replace = tail || (args[++i]?.text ?? '');
          break;
        }
        if (c === 'i') {
          replace = tail || '{}';
          break;
        }
        if ('nLPEdsaRS'.includes(c)) {
          if (!tail) i++;
          break;
        }
        if (c === 'e' || c === 'l') break;
      }
    }
    const rest = args.slice(i);
    const words = rest.map((w) => (replace !== null && w.text.includes(replace) ? { text: w.text, dynamic: true } : w));
    return replace === null && words.length > 0 ? [...words, { text: '', dynamic: true }] : words;
  }

  /** `env [-i] [-u N] [-C dir] [-S text] [N=v]… command`. */
  private env(args: Word[], stdin: Pick<Simple, 'redirects' | 'piped'>, cwd: string | null, depth: number, mode: Mode): Outward {
    let i = 0;
    for (; i < args.length; i++) {
      const w = args[i]!.text;
      if (w === '--') {
        i++;
        break;
      }
      const split = w === '-S' || w === '--split-string' ? (args[++i]?.text ?? '') : /^(-S|--split-string=)(.+)$/.exec(w)?.[2];
      if (split !== undefined) return this.text(`${split} ${args.slice(i + 1).map((a) => quoteWord(a.text)).join(' ')}`, cwd, depth + 1);
      if (['-u', '-C', '-P', '--unset', '--chdir'].includes(w)) i++;
      else if (/^[A-Za-z_]\w*=/.test(w)) {
        const found = this.assignment(args[i]!, cwd, depth);
        if (found) return found;
      } else if (!w.startsWith('-')) break;
    }
    const rest = args.slice(i);
    return rest.length > 0 ? this.command(rest, stdin, cwd, depth, mode) : null;
  }

  /** `find … -exec cmd … ;` and its kin. */
  private findExec(args: Word[], cwd: string | null, depth: number): Outward {
    for (let i = 0; i < args.length; i++) {
      if (!['-exec', '-execdir', '-ok', '-okdir'].includes(args[i]!.text)) continue;
      const end = args.findIndex((w, j) => j > i && (w.text === ';' || w.text === '+'));
      const words = args.slice(i + 1, end === -1 ? undefined : end).map((w) => (w.text.includes('{}') ? { text: w.text, dynamic: true } : w));
      const found = words.length > 0 ? this.inner(() => this.command(words, NO_STDIN, cwd, depth, 'strict')) : null;
      if (found) return found;
    }
    return null;
  }

  /** `bash -c text`, `bash file`, `bash <<EOF`, `… | bash`. */
  private shell(name: string, args: Word[], stdin: Pick<Simple, 'redirects' | 'piped'>, cwd: string | null, depth: number, mode: Mode): Outward {
    let commandText = false;
    let i = 0;
    for (; i < args.length; i++) {
      const w = args[i]!;
      if (w.text === '--' || w.text === '-') {
        i++;
        break;
      }
      if (!/^[-+]/.test(w.text) || w.dynamic) break;
      if (['-o', '+o', '-O', '+O', '--rcfile', '--init-file'].includes(w.text)) i++;
      else if (w.text === '--command' || /^-[A-Za-z]*c[A-Za-z]*$/.test(w.text)) commandText = true;
    }
    const operand = args[i];
    if (commandText) {
      if (!operand) return null;
      if (operand.dynamic) return this.unsure(`${name} -c with a command only known when it runs`);
      return this.text(operand.text, cwd, depth + 1);
    }
    if (mode === 'loose') return null;
    if (operand) return this.script(operand, cwd, depth, true);
    // No command and no file: the shell runs what comes in on stdin.
    for (const r of stdin.redirects) {
      if (r.op === '<<' || r.op === '<<-') return this.text(r.body ?? '', cwd, depth + 1);
      if (r.op === '<<<' && r.target) return r.target.dynamic ? this.unsure(`${name} fed a command only known when it runs`) : this.text(r.target.text, cwd, depth + 1);
      if (r.op === '<' && r.target) return this.script(r.target, cwd, depth, true);
    }
    return this.unsure(`${name} reading commands from ${stdin.piped ? 'a pipe' : 'its input'}`);
  }

  /** A script run by a shell (`shell`: read as one, whatever its first line) or by its path. */
  private script(file: Word, cwd: string | null, depth: number, shell: boolean): Outward {
    if (file.dynamic) return this.unsure('a script whose path is only known when it runs');
    const p = this.home(file.text);
    if (!path.isAbsolute(p) && cwd === null) return this.unsure(`the script ${file.text}, in a folder Bulbboard cannot tell`);
    const full = path.isAbsolute(p) ? p : path.resolve(cwd!, p);
    const real = samePath(full);
    // Written by another command of the line (its own redirect is opened before it runs, and truncates at most).
    const others = this.othersWrite();
    const written = `the script ${file.text}, which an earlier command may write`;
    if (others.any || others.named(real)) return this.unsure(written);
    const text = this.ctx.readFile(full);
    // A large compiled program (node from nodejs.org or nvm) runs as itself only when run by its path: a shell given
    // it (`bash file`, `. file`) reads it as a script, which Bulbboard did not read.
    if (text === null || (text === 'program' && shell)) return this.unsure(`the script ${file.text}, which Bulbboard cannot read`);
    // A file with another interpreter (node, python) is that program's code, not a shell's: not followed.
    const compiled = text === 'binary' || text === 'program';
    const first = compiled ? '' : text.slice(0, text.indexOf('\n') === -1 ? undefined : text.indexOf('\n'));
    const otherProgram = compiled || (!shell && first.startsWith('#!') && !/^#!\s*\S*\/(?:env\s+(?:-\S+\s+)*)?(?:ba|z|da|k|mk|a)?sh\b/.test(first));
    // A write to a path only known when it runs (`> $LOG`) may be this file, unless it is a program (node, a CLI) and
    // not a shell script: one line turning a program into a script is not followed (docs/security-model.md).
    if (others.unknown && !otherProgram) return this.unsure(written);
    if (otherProgram) return null;
    const found = this.text(text, path.dirname(full), depth + 1);
    return found ? `${found}, in the script ${file.text}` : null;
  }

  /** git's own answer first; after HOME, PATH or XDG_CONFIG_HOME is set, any git that does nothing outward is not sure either. */
  private git(args: Word[], cwd: string | null, depth: number, mode: Mode, hub: boolean): Outward {
    const found = this.gitCommand(args, cwd, depth, mode, hub);
    if (found || !this.moved || args.length === 0) return found;
    return this.unsure(`git after ${this.moved} is set, which may be other config or another git`);
  }

  private gitCommand(args: Word[], cwd: string | null, depth: number, mode: Mode, hub: boolean): Outward {
    let i = 0;
    /** Where git runs, for the branch check: the folder after each -C; null when it cannot be told. */
    let dir = cwd;
    while (i < args.length && args[i]!.text.startsWith('-') && !args[i]!.dynamic) {
      const w = args[i++]!.text;
      const eq = w.indexOf('=');
      const option = w.startsWith('--') && eq > 0 ? w.slice(0, eq) : w.startsWith('-c') && w.length > 2 ? '-c' : w;
      if (!GIT_VALUED.has(option)) continue;
      const joined = (w.startsWith('--') && eq > 0) || (option === '-c' && w.length > 2);
      const next = joined ? null : (args[i++] ?? null);
      const value = w.startsWith('--') && eq > 0 ? w.slice(eq + 1) : option === '-c' && w.length > 2 ? w.slice(2) : (next?.text ?? '');
      if (option === '-C') {
        const to = this.home(value);
        dir = next?.dynamic || (!path.isAbsolute(to) && dir === null) ? null : path.resolve(dir ?? '/', to);
      }
      if (option === '--git-dir' || option === '--work-tree') dir = null;
      if (option === '-c') {
        const found = next?.dynamic ? this.unsure('git -c with a key or value only known when it runs') : this.gitConfig(value, cwd, depth);
        if (found) return found;
      }
      if (option === '--config-env') {
        // The value comes from a variable: a key that runs it is not followed.
        const key = value.slice(0, value.includes('=') ? value.indexOf('=') : value.length).toLowerCase();
        const found = this.gitConfig(key, cwd, depth) ?? (GIT_COMMAND_KEYS.test(key) ? this.unsure(`the git config ${key} from a variable`) : null);
        if (found) return found;
      }
    }
    const sub = args[i];
    if (!sub) return null;
    if (sub.dynamic) return this.unsure('a git command only known when it runs');
    const verb = sub.text;
    const rest = args.slice(i + 1);
    const firstArg = rest.find((w) => !w.text.startsWith('-'))?.text ?? '';
    if (verb === 'push' && pushesTag(args.slice(0, i), rest)) return 'git push of a tag';
    if (GIT_OUTWARD.has(verb)) return `git ${verb}`;
    if (this.ctx.commit && verb === 'commit') return 'git commit';
    if (GIT_OUTWARD_SUB[verb]?.includes(firstArg)) return `git ${verb} ${firstArg}`;
    // A branch other than the worker's own is never moved (src/refGuard.ts): refused back to the worker.
    const moved = this.otherRepo || Object.keys(this.ctx.env).some((name) => GIT_REPO_VARIABLES.test(name) && this.ctx.env[name] !== undefined);
    const moves = GIT_KNOWN.has(verb) ? (this.ctx.refs?.(verb, rest, moved ? null : dir) ?? null) : null;
    if (moves) return this.refuse(moves);
    // The ext:: transport runs a command of its own.
    if (rest.some((w) => w.text.includes('ext::'))) return this.unsure('a git ext:: transport');
    if (verb === 'config') {
      const words: Word[] = [];
      for (let j = 0; j < rest.length; j++) {
        if (['-f', '--file', '--blob', '--type', '--default', '--comment'].includes(rest[j]!.text)) j++;
        else if (!rest[j]!.text.startsWith('-')) words.push(rest[j]!);
      }
      if (['set', 'add'].includes(words[0]?.text ?? '')) words.shift();
      const [key, value] = words;
      if (key && value) {
        const found = key.dynamic ? this.unsure('git config of a key only known when it runs') : this.gitConfig(`${key.text}=${value.text}`, cwd, depth, value.dynamic);
        if (found) return found;
      }
    }
    // Commands git runs for you: their text is a command too.
    for (let j = 0; j < rest.length; j++) {
      const w = rest[j]!.text;
      for (const o of GIT_COMMAND_OPTIONS[verb] ?? []) {
        const value = w === o ? rest[j + 1]?.text : w.startsWith(`${o}=`) ? w.slice(o.length + 1) : undefined;
        const found = value === undefined ? null : this.text(value, cwd, depth + 1);
        if (found) return found;
      }
    }
    if (verb === 'submodule' && firstArg === 'foreach') {
      const text = rest.filter((w) => !w.text.startsWith('-') && w.text !== 'foreach');
      if (text.some((w) => w.dynamic)) return this.unsure('git submodule foreach with a command only known when it runs');
      const found = this.text(text.map((w) => w.text).join(' '), cwd, depth + 1);
      if (found) return found;
    }
    if (verb === 'bisect' && firstArg === 'run') {
      const words = rest.slice(rest.findIndex((w) => w.text === 'run') + 1);
      const found = words.length > 0 ? this.inner(() => this.command(words, NO_STDIN, cwd, depth + 1, 'strict')) : null;
      if (found) return found;
    }
    if (verb === 'for-each-repo') return this.git(rest.filter((w) => !w.text.startsWith('--config')), cwd, depth + 1, mode, hub);
    if (!GIT_KNOWN.has(verb) && !(hub && HUB_KNOWN.has(verb))) return mode === 'strict' ? this.unsure(`git ${verb}, which may be an alias`) : null;
    return null;
  }

  /**
   * A git config `key=value`: an alias counts as outward, a command value (core.editor) is followed, a key
   * that brings in config, hooks or a transport is outward, and any other value that could be a command is read
   * as one, for a key not in the list.
   */
  private gitConfig(pair: string, cwd: string | null, depth: number, dynamic = false): Outward {
    const eq = pair.indexOf('=');
    const key = (eq === -1 ? pair : pair.slice(0, eq)).toLowerCase();
    if (key.startsWith('alias.')) return 'a git alias set on the command line';
    if (GIT_UNSURE_KEYS.test(key)) return this.unsure(`the git config ${key}`);
    // A value only known when it runs: for a key that runs it, or a key that is not whole, outward.
    if (dynamic && (GIT_COMMAND_KEYS.test(key) || !/^[\w-]+(\..+)?\.[\w-]+$/.test(key))) return this.unsure(`the git config ${key || 'key'} set to a value only known when it runs`);
    if (eq === -1 || dynamic) return null;
    // `submodule.<name>.update=!cmd` runs cmd.
    const value = pair.slice(eq + 1).replace(/^!/, '');
    return GIT_COMMAND_KEYS.test(key) ? this.text(value, cwd, depth + 1) : this.value(value, cwd, depth);
  }

  /** gh's own answer first, as for git. */
  private gh(args: Word[], cwd: string | null, depth: number, mode: Mode): Outward {
    const found = this.ghCommand(args, cwd, depth, mode);
    if (found || !this.moved || args.length === 0) return found;
    return this.unsure(`gh after ${this.moved} is set, which may be other config or another gh`);
  }

  private ghCommand(args: Word[], cwd: string | null, depth: number, mode: Mode): Outward {
    const positional: Word[] = [];
    for (let i = 0; i < args.length; i++) {
      const w = args[i]!;
      if (['-R', '--repo', '--hostname'].includes(w.text)) i++;
      else if (!w.text.startsWith('-') || w.dynamic) positional.push(w);
    }
    const [group, action] = positional;
    if (!group) return null;
    if (group.dynamic || action?.dynamic) return this.unsure('a gh command only known when it runs');
    if (group.text === 'pr' && ['create', 'new', 'merge'].includes(action?.text ?? '')) return `gh pr ${action!.text}`;
    if (Object.hasOwn(GH_RELEASE_ACTIONS, group.text) && GH_RELEASE_ACTIONS[group.text as keyof typeof GH_RELEASE_ACTIONS].includes(action?.text ?? '')) return `gh ${group.text} ${action!.text}`;
    // gh repo create --push pushes the local commits; gh repo sync updates a branch from another repo, on GitHub or here.
    if (group.text === 'repo' && action?.text === 'sync') return 'gh repo sync';
    if (group.text === 'repo' && action?.text === 'create') {
      if (args.some((w) => w.text === '--push' || w.text.startsWith('--push='))) return 'gh repo create --push';
      if (args.some((w) => w.dynamic)) return this.unsure('a gh repo create option only known when it runs');
    }
    if (group.text === 'api') return this.ghApi(args);
    if (group.text === 'alias' && action?.text === 'set') {
      const expansion = positional[3];
      if (!expansion) return null;
      if (expansion.dynamic) return this.unsure('a gh alias only known when it runs');
      const shell = expansion.text.startsWith('!') || args.some((w) => w.text === '--shell' || w.text === '-s');
      return this.text(shell ? expansion.text.replace(/^!/, '') : `gh ${expansion.text}`, cwd, depth + 1);
    }
    if (!GH_KNOWN.has(group.text)) return mode === 'strict' ? this.unsure(`gh ${group.text}, which may be an alias or an extension`) : null;
    return null;
  }

  /** `gh api` that writes: a method other than GET, or fields without one (which make it a POST); GraphQL only for a mutation. */
  private ghApi(args: Word[]): Outward {
    let method: string | null = null;
    let fields = false;
    let mutation = false;
    for (let i = 0; i < args.length; i++) {
      const word = args[i]!;
      const w = word.text;
      const long = /^(--method|--field|--raw-field|--input)=(.*)$/s.exec(w);
      const short = /^(-[XfF])(.+)$/s.exec(w);
      const option = long?.[1] ?? short?.[1] ?? w;
      const value = (): Word => (long || short ? { text: long?.[2] ?? short![2]!, dynamic: word.dynamic } : (args[++i] ?? { text: '', dynamic: false }));
      if (option === '-X' || option === '--method') method = value().text.toUpperCase();
      else if (['-f', '-F', '--field', '--raw-field'].includes(option)) {
        fields = true;
        const v = value();
        // A query read from a file or stdin (`=@`), or only known when it runs, may be a mutation.
        if (v.dynamic || /\bmutation\b/.test(v.text) || (option !== '--raw-field' && option !== '-f' && /=@/.test(v.text))) mutation = true;
      } else if (option === '--input') {
        fields = true;
        mutation = true;
        value();
      }
    }
    const graphql = args.some((w) => w.text === 'graphql');
    const writes = graphql ? mutation : (method !== null && method !== 'GET' && method !== 'HEAD') || (method === null && fields);
    return writes ? 'a GitHub API call that changes something' : null;
  }
}

/**
 * A path as the file system tells files apart: links resolved as far as the path exists, and in lower case on
 * a Mac or Windows, whose usual file systems do not tell cases apart.
 */
function samePath(p: string): string {
  const rest: string[] = [];
  let at = path.resolve(p);
  let real = at;
  for (;;) {
    try {
      real = path.join(realpathSync(at), ...rest.reverse());
      break;
    } catch {
      const parent = path.dirname(at);
      if (parent === at) break;
      rest.push(path.basename(at));
      at = parent;
    }
  }
  return foldCase(real);
}

const foldCase = (p: string) => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p);

/**
 * Where the exception `except` of the place at `root` is, as samePath spells it, or null when it opens nothing: it is
 * not below the place, or a part of its path below the place is a link or not a folder. An exception is never followed
 * through a link, so turning it into one (`ln -s . ~/.claude/findings`) opens nothing beyond it. A part not there yet
 * is fine: nothing below it is there either.
 */
function heldException(root: string, except: string): string | null {
  const from = path.resolve(root);
  const rel = path.relative(from, path.resolve(except));
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  let at = from;
  for (const part of rel.split(path.sep)) {
    at = path.join(at, part);
    try {
      const info = lstatSync(at);
      if (info.isSymbolicLink() || !info.isDirectory()) return null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') break;
      return null;
    }
  }
  return path.join(samePath(from), foldCase(rel));
}

/**
 * An absolute path as the system walks it: each link followed where it stands, so `link/..` is the link target's
 * parent, not the folder the link is in (path.resolve drops `link/..` by its letters).
 */
function physicalPath(p: string): string {
  let at = '/';
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') at = path.dirname(at);
    else {
      const next = path.join(at, part);
      try {
        at = realpathSync(next);
      } catch {
        at = next;
      }
    }
  }
  return at;
}

/** A word as the shell would read it back. */
const quoteWord = (w: string) => (/^[\w./=:@%+,-]+$/.test(w) ? w : `'${w.replaceAll("'", "'\\''")}'`);

// ---------------------------------------------------------------------------------------------------------
// What a worker may never do: leave its session, or change Bulbboard's own files (docs/security-model.md)

/** Programs that change each path they name and everything under it. */
const TREE_CHANGERS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash', 'chmod', 'chown', 'chgrp', 'chflags']);
/** Programs that write each path they name. */
const FILE_CHANGERS = new Set(['tee', 'touch', 'mkdir', 'truncate', 'xattr', 'mkfifo']);
/** Programs that copy into their last path (or -t): the destination, and the destination with each source's name. */
const COPIERS = new Set(['cp', 'install', 'ditto', 'rsync', 'ln', 'scp', 'gcp', 'gln']);
/** Programs that write the files they name with -i (in place). */
const IN_PLACE_EDITORS = new Set(['sed', 'gsed', 'perl', 'ruby']);
/** Package managers whose global installs and links may replace an install of Bulbboard. */
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

/** Programs that start another outside the session, or keep one running after the command ends, whatever their words. */
const LEAVERS = new Set(['nohup', 'setsid', 'disown', 'bg', 'coproc', 'daemonize', 'start-stop-daemon', 'systemd-run', 'at', 'batch', 'dtach', 'abduco', 'pm2', 'forever', 'pueue']);
/** tmux commands that only read: any other may start a program in tmux's own server, outside the session. */
const TMUX_READS = new Set(['ls', 'list-sessions', 'has-session', 'list-windows', 'list-panes', 'list-clients', 'capture-pane', 'show-options', 'display-message']);
/** launchctl subcommands that only read. */
const LAUNCHCTL_READS = new Set(['list', 'print', 'print-cache', 'print-disabled', 'blame', 'managerpid', 'manageruid', 'managername', 'version', 'error', 'help', 'getenv']);
/** systemctl verbs that only read. */
const SYSTEMCTL_READS = new Set(['status', 'show', 'cat', 'list-units', 'list-unit-files', 'list-timers', 'is-active', 'is-enabled', 'is-failed', 'help']);
/** What opening hands to a program that runs it: an app, a script Terminal runs, an installer, a Java archive. */
const RUNNABLE = /\.(app|command|tool|terminal|sh|zsh|bash|csh|scpt|scptd|applescript|workflow|action|jar|pkg|mpkg|desktop)\/?$/i;
/** AppleScript or JXA that runs a shell command, types into another app or starts one. */
const SCRIPT_THAT_RUNS = /do\s+shell\s+script|doShellScript|\bdo\s+script\b|run\s+script|\bTerminal\b|iTerm|System Events|keystroke|key\s+code|open\s+location|\blaunch\b|Application\(/i;
/** Whether cp makes links to its sources instead of copies (-s, -l, --link), or rsync hard-links to --link-dest. */
const makesLinks = (name: string, args: readonly Word[]) =>
  ((name === 'cp' || name === 'gcp') && args.some((w) => /^-[A-Za-z]*[sl]/.test(w.text) || w.text === '--link' || w.text === '--symbolic-link')) ||
  (name === 'rsync' && args.some((w) => w.text.startsWith('--link-dest')));

/**
 * Interpreter code that starts a process of its own outside the session: node's `detached: true`, Python's
 * `start_new_session` or `setsid`, a fork that becomes a daemon, or a program above, named in its code.
 */
const DETACHING_CODE =
  /detached\s*:|\.unref\s*\(|\bPopen\s*\(|\bos\.spawn|\bposix_spawn|start_new_session|\bsetsid\b|\bsetpgid\b|\bos\.fork\b|\bdaemon(ize)?\b|\bnohup\b|\bdisown\b|\blaunchctl\b|\bcrontab\b|\bsystemd-run\b|do\s+shell\s+script|doShellScript|\bProcess\.detach\b|\bspawn_detached\b/;
/** Bulbboard's own package (`bulbboard`, `@x/bulbboard@1.2`). */
const OUR_PACKAGE = new RegExp(`(^|/)${CLI}(@|$)`);
/** The programs that open a file or an app by name: Linux's openers, and macOS's `open`. */
const OPENERS = new Set(['xdg-open', 'gnome-open', 'kde-open', 'kde-open5', 'gio', 'kioclient', 'kioclient5', 'gtk-launch', 'open']);

const LEAVES = (what: string) => `${what}, which starts a program outside this session or keeps one running after the command`;

/**
 * Why a command (its program first, its words after) may leave the session, or null. These programs hand the work to
 * launchd, cron, at, tmux's server, another app or a process of its own, and what they start runs under none of the
 * session's processes: Bulbboard's server would take it for the person's (src/personOnly.ts).
 */
/** ssh's options that take a value (autossh's -M too). */
const SSH_VALUED = 'BbcDEeFIiJLlmOoPpQRSWwM';
/** `claude agents <verb>` verbs that start a session. */
const CLAUDE_STARTS = new Set(['start', 'new', 'spawn', 'run', 'create', 'launch']);

/** Whether an ssh destination (`host`, `user@host`, `ssh://user@host:port`, `user@host,host2` for -J) is this machine. */
function loopbackHost(destination: string): boolean {
  const here = hostname().toLowerCase();
  return destination.split(',').some((one) => {
    const bare = one.replace(/^ssh:\/\//i, '').replace(/^[^@]*@/, '');
    // [v6]:port, v6 bare (more than one colon), or name:port.
    const host = (/^\[(.*)\](:\d+)?$/.exec(bare)?.[1] ?? ((bare.match(/:/g) ?? []).length > 1 ? bare : bare.replace(/:\d+$/, ''))).toLowerCase();
    return /^(localhost(\.localdomain)?|ip6-localhost|ip6-loopback|127(\.\d{1,3}){0,3}|0(\.0){0,3}|::1|0:0:0:0:0:0:0:1)$/.test(host) || host === here || host === here.replace(/\.local$/, '') || `${host}.local` === here;
  });
}

function leavesSession(words: readonly Word[]): string | null {
  const head = words[0];
  if (!head || head.dynamic) return null;
  const name = path.basename(head.text);
  const args = words.slice(1);
  const texts = args.map((w) => w.text);
  if (LEAVERS.has(name)) return LEAVES(name);
  // A new Claude Code session runs under Claude Code's own service, not under this one.
  if (name === 'claude' || name === 'claude.exe') {
    const verb = texts.filter((t) => !t.startsWith('-'));
    if (texts.some((t) => t === '--bg' || t === '--background' || t.startsWith('--bg=')) || verb[0] === 'bg' || (verb[0] === 'agents' && verb[1] !== undefined && CLAUDE_STARTS.has(verb[1]))) {
      return LEAVES('claude starting a session of its own');
    }
  }
  // An ssh to this machine starts its command under sshd, outside every session.
  if (name === 'ssh' || name === 'autossh' || name === 'mosh') {
    const hosts: Word[] = [];
    for (let i = 0; i < args.length; i++) {
      const t = texts[i]!;
      if (t.startsWith('-') && t.length > 1) {
        // A cluster of flags (-vN), up to the first that takes a value: the rest of the word, or the next word.
        const at = [...t.slice(1)].findIndex((c) => SSH_VALUED.includes(c));
        if (at < 0) continue;
        const attached = t.slice(at + 2);
        if (t[at + 1] === 'J') hosts.push(...(attached ? [{ ...args[i]!, text: attached }] : args[i + 1] ? [args[i + 1]!] : []));
        if (!attached) i++;
        continue;
      }
      hosts.push(args[i]!);
      break;
    }
    if (hosts.some((w) => !w.dynamic && loopbackHost(w.text))) return LEAVES(`${name} to this machine`);
  }
  if (name === 'crontab') return texts.length > 0 && texts.every((t) => t === '-l') ? null : LEAVES('crontab');
  if (name === 'screen') return texts.length > 0 && texts.every((t) => ['-ls', '-list', '-v', '-version', '-q'].includes(t)) ? null : LEAVES('screen');
  if (name === 'tmux') {
    const verb = texts.find((t) => !t.startsWith('-'));
    return (verb === undefined && texts.every((t) => t === '-V')) || (verb !== undefined && TMUX_READS.has(verb)) ? null : LEAVES('tmux');
  }
  if (name === 'systemctl' || name === 'loginctl' || name === 'launchctl') {
    const verb = texts.find((t) => !t.startsWith('-'));
    return verb !== undefined && (name === 'launchctl' ? LAUNCHCTL_READS : SYSTEMCTL_READS).has(verb) ? null : LEAVES(name);
  }
  if (name === 'osascript') {
    const code = args.filter((_, i) => texts[i - 1] === '-e');
    // A script file or its input: Bulbboard does not read AppleScript files.
    if (code.length === 0) return LEAVES('osascript running a script Bulbboard does not read');
    if (code.some((w) => w.dynamic || SCRIPT_THAT_RUNS.test(w.text))) return LEAVES('osascript that runs a command or starts an app');
    return null;
  }
  if (OPENERS.has(name)) {
    if (name === 'gio' && texts[0] !== 'open' && texts[0] !== 'launch') return null;
    if (texts.some((t) => ['-a', '-b', '-n', '--new', '--env', '-F', '--fresh'].includes(t) || t.startsWith('--env='))) return LEAVES(`${name} of an app`);
    for (const w of args.filter((x) => !x.text.startsWith('-'))) {
      if (w.dynamic) return LEAVES(`${name} of something only known when it runs`);
      const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(w.text)?.[1]?.toLowerCase();
      if (scheme !== undefined && !['http', 'https', 'mailto', 'file'].includes(scheme)) return LEAVES(`${name} of a ${scheme}: link`);
      if (RUNNABLE.test(w.text)) return LEAVES(`${name} of ${path.basename(w.text.replace(/\/+$/, ''))}`);
    }
  }
  return null;
}

/**
 * Why the line sends a job to the background, or null: a job started with `&` (zsh's `&!` and `&|` too) outlives the
 * shell that started it, and a process whose parent ended is no longer under the session. A line that ends with a
 * plain `wait`, in the same shell, waits for its jobs and is let through.
 */
function backgroundJob(tokens: Token[], plain: Simple[]): string | null {
  if (!tokens.some((t) => t.kind === 'op' && t.op === '&')) return null;
  let last = -1;
  plain.forEach((s, i) => {
    if ((s.sep ?? '').split(' ').includes('&')) last = i;
  });
  // A subshell's jobs are not the outer shell's to wait for: `(cmd &); wait` waits for nothing.
  const subshell = tokens.some((t) => t.kind === 'op' && (t.op === '(' || t.op === ')'));
  const waits = !subshell && plain.slice(last + 1).some((s) => s.words.length === 1 && s.words[0]!.text === 'wait' && !s.words[0]!.dynamic && s.redirects.length === 0);
  return waits ? null : 'a job sent to the background with &, which can outlive the command and leave this session (use the Bash tool\'s run_in_background instead)';
}

/**
 * The place of `places` that `file` is in, by name; null when none. `tree`: the file is a folder changed with all
 * under it, so a folder above a place counts too. `partial`: only the start of the path is known (a glob or a
 * variable follows), so any place whose path starts with it counts. `whole`: the path itself is replaced (the
 * destination of a link or a rename). The exceptions of a place (`except`, heldException) do not count, but for a
 * removal, rename or link of an exception folder itself, which could make it point anywhere.
 */
export function protectedPlace(file: string, places: readonly ProtectedPlace[], { tree = false, partial = false, git = false, whole = false } = {}): string | null {
  const target = samePath(physicalPath(file));
  for (const place of places) {
    const root = samePath(place.path);
    const inside = within(root, target);
    if (!inside && git && place.inTree) continue;
    if (!inside && !(tree && within(target, root)) && !(partial && root.startsWith(target))) continue;
    const excepted = (e: string) => {
      const at = heldException(place.path, e);
      return at !== null && within(at, target) && !((tree || whole) && target === at);
    };
    if (inside && (place.except ?? []).some(excepted)) continue;
    return place.name;
  }
  return null;
}

/** Whether `inner` is `outer` or below it, both as samePath spells them. */
const within = (outer: string, inner: string) => inner === outer || inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`);

/** The place of `places` whose exception folder (heldException) `file` is in, by name; null when it is in none. */
export function exceptionOf(file: string, places: readonly ProtectedPlace[]): string | null {
  const target = samePath(physicalPath(file));
  for (const place of places) {
    if (!within(samePath(place.path), target)) continue;
    if ((place.except ?? []).some((e) => {
      const at = heldException(place.path, e);
      return at !== null && within(at, target);
    })) return place.name;
  }
  return null;
}

/**
 * What `command` may do: the first push, merge or pull request in it (outward), else the first part Bulbboard cannot
 * read (unreadable), else why the check could not finish (unchecked); null when it is ordinary work. An outward
 * finding wins over the others: the person is asked, as before, and told what else could not be read.
 */
export function checkCommand(command: string, ctx: ShellContext): Finding | null {
  const follower = new Follower(ctx);
  const what = follower.text(command, ctx.cwd, 0);
  // Leaving the session or changing Bulbboard's files is refused back to the worker: never a question to the person.
  if (follower.refused) return { kind: 'refused', what: follower.refused };
  if (what) return { kind: 'outward', what, unreadable: follower.unreadable ?? follower.unfinished };
  if (follower.unreadable) return { kind: 'unreadable', what: follower.unreadable };
  if (follower.unfinished) return { kind: 'unchecked', what: follower.unfinished };
  return null;
}

// ---------------------------------------------------------------------------------------------------------
// The session's shell: aliases and functions from Claude Code's shell snapshots

/**
 * The aliases and functions in a shell snapshot: how Claude Code gives the Bash tool the user's own (`alias --
 * name=value`, `name () {` … `}`, `function name {` … `}`). An alias is expanded where it is used, as the shell
 * does. A function counts as outward when its body names an outward command, and as git or gh when it hands
 * its arguments to them (`git "$@"`).
 */
export function shellSnapshot(text: string, into: SessionShell = { aliases: new Map(), functions: new Map() }, deadline?: number): SessionShell {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const alias = /^alias\s+(?:--\s+)?([^=\s]+)=(.*)$/.exec(line);
    if (alias) {
      let value = alias[2]!;
      try {
        const first = lex(value).tokens[0];
        if (first?.kind === 'word') value = first.word.text;
      } catch {
        // Kept as written: reading it at use counts it as outward.
      }
      into.aliases.set(alias[1]!, value);
      continue;
    }
    const fn = /^(?:function\s+([^\s(){}]+)\s*(?:\(\s*\))?|([^\s(){}=]+)\s*\(\s*\))\s*\{?\s*$/.exec(line);
    if (!fn) continue;
    const body: string[] = [];
    for (i++; i < lines.length && lines[i] !== '}'; i++) body.push(lines[i]!);
    const text = body.join('\n');
    const passes = /(?:^|[;&|({]|\b(?:command|exec|noglob)\s)\s*(git|gh|hub)\s[^\n;|&]*(?:"\$@"|\$@|"\$\*"|\$\*)/m.exec(text);
    // Only what the body plainly does: a name it computes when it runs would otherwise hold every call of it.
    const reader = new Follower({ cwd: null, env: {}, readFile: () => null, deadline });
    const kind = reader.text(text, null, 0) ? 'outward' : passes ? (passes[1] === 'gh' ? 'gh' : 'git') : 'plain';
    // Snapshots only add: a function of the same name in another one never weakens what one already found.
    const name = fn[1] ?? fn[2]!;
    const before = into.functions.get(name);
    if (before === undefined || FUNCTION_RANK[kind] > FUNCTION_RANK[before]) into.functions.set(name, kind);
  }
  return into;
}

/** How strong a function's kind is: a later snapshot keeps the strongest. */
const FUNCTION_RANK = { plain: 0, git: 1, gh: 1, outward: 2 } as const;

/**
 * A file as text for outwardIn: null when it cannot be read or is too large, 'binary' when it holds a NUL, and
 * 'program' when it is too large but starts as a compiled program. node from nodejs.org, nvm, fnm, asdf or a CI
 * runner is one of about 100 MB (Homebrew's links a library and is small).
 */
export function readScript(file: string): string | 'binary' | 'program' | null {
  try {
    const s = statSync(file);
    if (!s.isFile()) return null;
    if (s.size > MAX_TEXT) return compiled(file) ? 'program' : null;
    const buffer = readFileSync(file);
    return buffer.includes(0) ? 'binary' : buffer.toString('utf8');
  } catch {
    return null;
  }
}

/** Mach-O (thin, either byte order, or universal) and ELF: the kernel runs these itself. */
const PROGRAM_MAGIC = [[0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe], [0xca, 0xfe, 0xba, 0xbf], [0x7f, 0x45, 0x4c, 0x46]];

/**
 * Whether a file starts as a compiled program: Mach-O or ELF by its first bytes, and a NUL in its first line, so a
 * shell that falls back to reading it (the kernel refused it) takes it for binary too, as bash's check of its first
 * 80 bytes does. Only those bytes are read.
 */
function compiled(file: string): boolean {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const head = Buffer.alloc(80);
    const n = readSync(fd, head, 0, head.length, 0);
    const nul = head.subarray(0, n).indexOf(0);
    const newline = head.subarray(0, n).indexOf(0x0a);
    return n >= 4 && PROGRAM_MAGIC.some((m) => m.every((b, i) => head[i] === b)) && nul !== -1 && (newline === -1 || nul < newline);
  } finally {
    closeSync(fd);
  }
}

/**
 * The aliases and functions of the session's own shell snapshot. Claude Code names it `snapshot-<shell>-<the time
 * it was made, in ms>-<random>.sh`, makes it at the session's start or its first shell command, removes it when
 * the session ends, and the Bash tool of a session sources only its own (seen live on 2.1.330,
 * docs/claude-dependencies.md). So its own is among the first made since `startedAt`, the session's start from
 * `sessions/<pid>.json`: all of those are read, so another session's made after the start can only add. Before its
 * first command made one, or without a start, every snapshot, made from the same shell setup; a `.sh` whose name
 * gives no time is always read. Aliases only add strictness (outwardIn reads a command as written too), so another
 * session's file, or one planted there, cannot hide a command, only make one ask. Nothing caps the number of
 * files but the deadline, past which outwardIn answers as for a command it could not check.
 */
/**
 * At most `limit` bytes of a snapshot, never blocking: opened without following a link and without waiting, and
 * read only when that open file is a regular file (a FIFO or a device would never end). Throws otherwise.
 */
function readSnapshot(file: string, limit: number): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('not a regular file');
    const buffer = Buffer.alloc(Math.max(0, limit));
    let read = 0;
    for (let n = 1; n > 0 && read < buffer.length; read += n) n = readSync(fd, buffer, read, buffer.length - read, null);
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/** The most snapshot text read for one check; past it the check counts every command as outward. */
const MAX_SHELL_BYTES = 4 * 1024 * 1024;

export function sessionShell(dir: string, startedAt: number | null = null, deadline?: number, maxBytes = MAX_SHELL_BYTES): SessionShell {
  const shell: SessionShell = { aliases: new Map(), functions: new Map() };
  let found: Array<{ name: string; at: number | null }> = [];
  try {
    found = readdirSync(dir)
      .filter((name) => name.endsWith('.sh'))
      .map((name) => ({ name, at: Number(/^snapshot-\w+-(\d+)-\w+\.sh$/.exec(name)?.[1] ?? NaN) || null }));
  } catch {
    return shell;
  }
  const since = startedAt === null ? [] : found.filter((f) => f.at !== null && f.at >= startedAt - 1_000);
  const chosen = since.length > 0 ? [...since, ...found.filter((f) => f.at === null)] : found;
  // The shell, when every snapshot read names the same one; a planted file of another name only makes it unknown.
  const names = new Set(chosen.map(({ name }) => /^snapshot-([a-z]+)-/.exec(name)?.[1] ?? '?'));
  const only = names.size === 1 ? [...names][0] : undefined;
  if (only === 'bash' || only === 'zsh') shell.name = only;
  let bytes = 0;
  for (const { name } of chosen) {
    if (deadline !== undefined && Date.now() > deadline) {
      shell.incomplete = true;
      break;
    }
    let buffer: Buffer;
    try {
      buffer = readSnapshot(path.join(dir, name), maxBytes - bytes + 1);
    } catch (error) {
      // Gone between the listing and the read: its session has just ended. Anything else is not read in full.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      shell.incomplete = true;
      break;
    }
    bytes += buffer.length;
    if (bytes > maxBytes || buffer.includes(0)) {
      shell.incomplete = true;
      break;
    }
    const text = buffer.toString('utf8');
    // A setup that may split words otherwise: how it splits is not told by its name.
    if (snapshotSplits(text)) shell.splitting = true;
    shellSnapshot(text, shell, deadline);
  }
  return shell;
}
