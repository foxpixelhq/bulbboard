// Every command of `bulbboard help` is described in docs/cli.md: a verb as a line
// `bulbboard <verb> …`, and each word of a verb that has several (`tasks add`, `token rotate`, `guardrails retire`)
// on that verb's lines in the page. A verb added to the CLI without a word in the docs fails here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const REPO = path.join(import.meta.dirname, '..');

/** A command of the usage text: its verb, and the second words it takes (`add`, `rotate`), if any. */
export interface UsageVerb {
  verb: string;
  subverbs: string[];
}

/**
 * The commands of the usage text. A command is a line indented by exactly two spaces; options (six spaces)
 * and continued descriptions (more) are not. `guardrails [retire|demote <id>]` takes two second words,
 * `tasks [--all]` and `send <session>` none.
 */
export function usageVerbs(usage: string): UsageVerb[] {
  const found = new Map<string, Set<string>>();
  for (const line of usage.split('\n')) {
    const m = /^ {2}(\S+)(?: (\S+))?/.exec(line);
    if (!m) continue;
    const [, verb, second] = m as unknown as [string, string, string | undefined];
    if (!/^(--)?[a-z][a-z-]*$|^<module>$/.test(verb)) continue;
    const subs = found.get(verb) ?? new Set<string>();
    found.set(verb, subs);
    for (const word of (second ?? '').replace(/^\[/, '').split('|')) if (/^[a-z][a-z-]*$/.test(word)) subs.add(word);
  }
  return [...found].map(([verb, subs]) => ({ verb, subverbs: [...subs] }));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The lines of `doc` that describe `verb`: each line that starts with `bulbboard <verb>` (or `bulbboard a|<verb>`),
 * and the indented lines that continue it.
 */
export function verbLines(doc: string, verb: string): string[] {
  const head = new RegExp(`^bulbboard (?:[\\w-]+\\|)*${escape(verb)}(?=[\\s|]|$)`);
  const lines = doc.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!head.test(lines[i]!)) continue;
    out.push(lines[i]!);
    for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]!); j++) out.push(lines[j]!);
  }
  return out;
}

/** What the usage text has that the doc does not describe: `verb` or `verb sub`, none when complete. */
export function undescribed(usage: string, doc: string): string[] {
  const missing: string[] = [];
  for (const { verb, subverbs } of usageVerbs(usage)) {
    const lines = verbLines(doc, verb);
    if (!lines.length) {
      missing.push(verb);
      continue;
    }
    const text = lines.join('\n');
    for (const sub of subverbs) if (!new RegExp(`(^|[\\s|[])${escape(sub)}(?=[\\s|]|$)`, 'm').test(text)) missing.push(`${verb} ${sub}`);
  }
  return missing;
}

/** The `--flags` of the usage text that the pages name nowhere (a flag is described in cli.md or in a page it points to). */
export function undocumentedFlags(usage: string, pages: string): string[] {
  const flags = new Set(usage.match(/--[a-z][a-z-]*/g) ?? []);
  return [...flags].filter((flag) => !new RegExp(`${escape(flag)}(?![a-z-])`).test(pages));
}

const usage = (() => {
  const r = spawnSync(process.execPath, [path.join(REPO, 'bin', 'bulbboard.mjs'), 'help'], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
})();
const doc = readFileSync(path.join(REPO, 'docs', 'cli.md'), 'utf8');

describe('docs/cli.md describes every command of bulbboard help', () => {
  it('reads the usage text: the commands, and the second words of the ones that have them', () => {
    const verbs = usageVerbs(usage);
    const names = verbs.map((v) => v.verb);
    for (const verb of ['sessions', 'start', 'send', 'tasks', 'ideas', 'council-review', 'setup', 'app', '--version', 'serve', 'token', '<module>']) {
      assert.ok(names.includes(verb), `found ${verb} in the usage (found: ${names.join(', ')})`);
    }
    assert.ok(names.length >= 35, `found ${names.length} commands`);
    assert.deepEqual(verbs.find((v) => v.verb === 'token')?.subverbs, ['rotate']);
    assert.deepEqual(verbs.find((v) => v.verb === 'guardrails')?.subverbs, ['retire', 'demote'], 'promote is the page’s alone, never offered');
    assert.deepEqual(verbs.find((v) => v.verb === 'send')?.subverbs, []);
    assert.ok(verbs.find((v) => v.verb === 'tasks')!.subverbs.includes('ack'));
  });

  it('has a line for each, and names each second word on that verb\'s lines', () => {
    assert.deepEqual(undescribed(usage, doc), []);
  });

  it('names every --flag of the usage text, here or in the review, council and install pages', () => {
    const pages = ['cli', 'review', 'council', 'install'].map((f) => readFileSync(path.join(REPO, 'docs', `${f}.md`), 'utf8')).join('\n');
    assert.deepEqual(undocumentedFlags(usage, pages), []);
  });

  describe('breaks on purpose', () => {
    it('a flag no page names, and a longer flag does not stand in for a shorter one', () => {
      assert.deepEqual(undocumentedFlags('  anchor [--hook] [--protect]\n', 'bulbboard anchor --hook --protect-all'), ['--protect']);
    });
    it('a verb the doc has no line for', () => {
      assert.deepEqual(undescribed(`${usage}\n  frobnicate <x>     made up\n`, doc), ['frobnicate']);
    });
    it('a second word missing from that verb\'s lines, even when another verb\'s line has it', () => {
      assert.deepEqual(undescribed('  token rotate     x\n  tasks add <t>    y\n', 'bulbboard token renew\nbulbboard tasks rotate | add <t>\n'), ['token rotate']);
    });
    it('a mention in prose is not a line for the verb', () => {
      assert.deepEqual(undescribed('  selftest     x\n', 'Run `bulbboard selftest` to check.\n'), ['selftest']);
    });
  });
});
