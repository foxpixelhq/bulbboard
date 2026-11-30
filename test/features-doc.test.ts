// docs/features.md is the one list of what Bulbboard can do. Every feature in it says where it is
// (**Where:**), and every place it names must exist: a section of the page (`#/tasks`), a command of the
// bulbboard CLI (`bulbboard tasks add`, checked against its own help), an npm script, a Settings
// label, a ⌘K entry. And the other way: every section and every command is in the list, so it cannot
// fall behind the code. The checks break on purpose below, so a check that never fails is noticed.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { SESSION_WORDS } from '../public/dom.js';
import { GROUPS, SETTINGS } from '../src/settings.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

/** The groups a feature list must have, in the words of the brief. */
const REQUIRED_GROUPS = [
  'Run sessions',
  'The orchestrator and workers',
  'The task board',
  'Reviews',
  'Calls for you',
  'Limits and usage',
  'Agents and skills',
  'Modules',
  'Health and checkup',
  'Keep awake',
  'Updates',
  'The Mac app',
  'The command line',
  'Security',
  'Platforms',
];

/** What exists, read from the code: nothing here is typed in again. */
interface Known {
  sections: Set<string>;
  /** Every command line of the CLI's help, from its first word: "tasks add <title> …". */
  commands: string[];
  scripts: Set<string>;
  /** Names a Settings dialog shows: setting labels, group titles, and the dialog's own parts. */
  settings: Set<string>;
  /** The page's own text, for ⌘K entries. */
  pageText: string;
}

/** The Settings dialog's own parts that are not in the settings registry; each must be in the page's code. */
const SETTINGS_PARTS = ['Run the setup guide', 'Take the tour', 'Help', 'Theme in this browser', 'Modules', 'Updates', 'Bulbboard app', 'Work pace'];

function pageFiles(): string[] {
  return readdirSync(path.join(root, 'public')).filter((f) => f.endsWith('.js') || f.endsWith('.html'));
}

export function known(): Known {
  const pageText = pageFiles().map((f) => read(`public/${f}`)).join('\n');
  const sections = new Set([...read('public/index.html').matchAll(/id="view-([a-z-]+)"/g)].map((m) => m[1]!));
  // The Agents section registers itself from its own file.
  for (const m of read('public/agents.js').matchAll(/^ {4}id: '([a-z-]+)',/gm)) sections.add(m[1]!);
  const help = execFileSync(process.execPath, [path.join(root, 'bin/bulbboard.mjs'), 'help'], { encoding: 'utf8', env: { ...process.env, BULBBOARD_HOME: path.join(root, 'test-results', 'features-doc-home') } });
  const commands = help.split('\n').flatMap((line) => (/^ {2}[a-z]/.test(line) ? [line.trim()] : []));
  const scripts = new Set(Object.keys((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts));
  // A setting another part of the page changes (offDialog, such as Keep awake) is not a place in the Settings dialog.
  const settings = new Set<string>([...Object.values(SETTINGS).filter((s) => !('offDialog' in s)).map((s) => s.label), ...Object.values(GROUPS), ...SETTINGS_PARTS]);
  return { sections, commands, scripts, settings, pageText };
}

export interface Feature {
  group: string;
  name: string;
  where: string;
}

/** The features of the list: each `###` under a `##`, with its **Where:** line (empty when it has none). */
export function parseFeatures(markdown: string): { groups: string[]; features: Feature[] } {
  const groups: string[] = [];
  const features: Feature[] = [];
  let group = '';
  let current: Feature | null = null;
  for (const line of markdown.split('\n')) {
    const g = /^## (.+)$/.exec(line);
    const f = /^### (.+)$/.exec(line);
    if (g) {
      group = g[1]!.trim();
      groups.push(group);
      current = null;
    } else if (f) {
      current = { group, name: f[1]!.trim(), where: '' };
      features.push(current);
    } else if (current && /^- \*\*Where:\*\*/.test(line)) {
      current.where = line.replace(/^- \*\*Where:\*\*\s*/, '').trim();
    }
  }
  return { groups, features };
}

/** What is wrong with each feature's places, as one sentence each; empty when all of them exist. */
export function checkPlaces(markdown: string, k: Known, listFile = ''): string[] {
  const problems: string[] = [];
  for (const feature of parseFeatures(markdown).features) {
    const at = `"${feature.name}"`;
    const where = feature.where;
    if (where === '') {
      problems.push(`${at} has no **Where:** line`);
      continue;
    }
    let checked = 0;
    for (const m of where.matchAll(/`([^`]+)`/g)) {
      const code = m[1]!;
      if (code.startsWith('#/')) {
        checked++;
        if (!k.sections.has(code.slice(2))) problems.push(`${at} names the section ${code}, which the page does not have (has: ${[...k.sections].join(', ')})`);
      } else if (code === 'bulbboard' || code.startsWith('bulbboard ')) {
        checked++;
        const words = code.slice('bulbboard'.length).trim();
        if (words === '' || !k.commands.some((line) => line === words || line.startsWith(`${words} `))) problems.push(`${at} names \`${code}\`, which the command's help does not list`);
      } else if (code.startsWith('npm run ')) {
        checked++;
        if (!k.scripts.has(code.slice('npm run '.length))) problems.push(`${at} names \`${code}\`, which package.json does not have`);
      }
    }
    // "Settings › A, B (a note); …": each name is a setting label, a group title or a part of the dialog.
    for (const m of where.matchAll(/Settings › ([^;`]+?)(?=;|$|\.$)/g)) {
      for (const raw of m[1]!.replace(/\([^)]*\)/g, '').split(',')) {
        const name = raw.trim().replace(/\.$/, '');
        if (name === '') continue;
        checked++;
        if (!k.settings.has(name)) problems.push(`${at} names Settings › ${name}, which the Settings dialog does not have`);
        else if (SETTINGS_PARTS.includes(name) && !k.pageText.includes(name)) problems.push(`${at} names Settings › ${name}, which no page file says`);
      }
    }
    for (const m of where.matchAll(/⌘K › ([^;`]+?)(?=;|$|\.$)/g)) {
      checked++;
      const name = m[1]!.trim().replace(/\.$/, '').replace(/…$/, '');
      if (!k.pageText.includes(name)) problems.push(`${at} names ⌘K › ${name}, which the palette does not have`);
    }
    for (const m of where.matchAll(/\]\(([^)#]*)(?:#([^)]*))?\)/g)) {
      checked++;
      const file = m[1]!;
      if (file !== '' && listFile !== '' && !existsSync(path.resolve(path.dirname(path.join(root, listFile)), file))) problems.push(`${at} links to ${file}, which does not exist`);
    }
    if (checked === 0) problems.push(`${at} names no place that can be checked (a section, a command, a setting, a link)`);
  }
  return problems;
}

/** What the list leaves out: a group the brief names, a section of the page, a command of the CLI. */
export function checkCoverage(markdown: string, k: Known): string[] {
  const problems: string[] = [];
  const { groups } = parseFeatures(markdown);
  for (const g of REQUIRED_GROUPS) if (!groups.includes(g)) problems.push(`the list has no group "${g}"`);
  const wheres = parseFeatures(markdown).features.map((f) => f.where).join('\n');
  for (const id of k.sections) if (id !== 'setup' && !wheres.includes(`#/${id}`)) problems.push(`no feature names the section #/${id}`);
  for (const verb of new Set(k.commands.map((c) => c.split(' ')[0]!))) {
    if (!new RegExp(`\`bulbboard ${verb}[ \`]`).test(wheres)) problems.push(`no feature names the command bulbboard ${verb}`);
  }
  return problems;
}

describe('docs/features.md', () => {
  const markdown = read('docs/features.md');
  const k = known();

  it('every feature names a place that exists', () => {
    assert.deepEqual(checkPlaces(markdown, k, 'docs/features.md'), []);
  });

  it('every group of the brief, every section of the page and every command is in the list', () => {
    assert.deepEqual(checkCoverage(markdown, k), []);
  });

  it('reads the page and the CLI it checks against (a check over nothing passes everything)', () => {
    for (const id of ['repos', 'tasks', 'decisions', 'inbox', 'activity', 'health', 'agents']) assert.ok(k.sections.has(id), `section ${id}`);
    for (const verb of ['sessions', 'start', 'tasks add', 'token rotate', 'checkup']) assert.ok(k.commands.some((c) => c.startsWith(`${verb} `) || c === verb), `command ${verb}`);
    assert.ok(k.settings.has('Pause at 5-hour usage') && k.settings.has('Pause at weekly usage') && !k.settings.has('Keep awake'), 'Keep awake is the toolbar’s, not Settings’');
    assert.ok(parseFeatures(markdown).features.length >= 40, 'the list has its features');
  });

  // The 5-hour and the weekly window each have a pause line: what tells the person about it names both.
  it('names both pause lines in the settings page, the feature list and the tour’s Plan limits step', () => {
    for (const key of ['pauseAtFiveHour', 'pauseAtWeek'] as const) {
      const { label, default: value } = SETTINGS[key];
      assert.ok(read('docs/settings.md').includes(`| ${label} (\`${key}\`) | ${value} % (0 = this window never pauses)`), `docs/settings.md has the row of ${key}, with its default`);
      assert.ok(markdown.includes(label), `docs/features.md names ${label}`);
    }
    assert.ok(markdown.includes('Settings has no field for Keep awake'), 'docs/features.md says Keep awake is not in Settings');
    assert.match(read('public/tour.js'), /pause lines you set in Settings, one for the 5-hour window and one for the week/);
  });

  it('names the real place of the notification test, Settings › You (Notifications), never the old Settings › Notifications', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(rel);
        else if (/\.(md|ts|js|mjs)$/.test(entry.name)) files.push(rel);
      }
    };
    walk('docs');
    walk('src');
    // A released section of the changelog keeps the words of its day; System Settings › Notifications is macOS's own.
    const old = /(?<!System )Settings › Notifications/;
    assert.deepEqual(files.filter((file) => old.test(read(file))), [], 'no file of docs/ or src/ names the old place');
    assert.ok(old.test('Settings › Notifications') && !old.test('System Settings › Notifications'), 'the check itself tells the two apart');
    assert.match(read('docs/features.md'), /Settings › You \(Notifications, with Send a test\)/);
  });

  it('has a feature list the README and the page both point at', () => {
    assert.match(read('README.md'), /docs\/features\.md/);
    // The page's link is a full GitHub address of the file, so the file must be where it says.
    const link = /https:\/\/github\.com\/foxpixelhq\/bulbboard\/blob\/main\/(docs\/features\.md)/.exec(read('public/tour.js'));
    assert.ok(link, 'public/tour.js links docs/features.md');
    assert.ok(existsSync(path.join(root, link[1]!)));
    assert.match(read('public/app.js'), /FEATURES_URL/, 'Settings uses it');
  });

  describe('the checks break on purpose', () => {
    const entry = (where: string) => `## Run sessions\n\n### A feature\nWords.\n\n- **Where:** ${where}\n`;

    it('a section the page does not have', () => {
      assert.deepEqual(checkPlaces(entry('`#/tasks`'), k), []);
      assert.match(checkPlaces(entry('`#/taskz`'), k)[0] ?? '', /section #\/taskz/);
    });

    it('a command the help does not list, and a subcommand it does not list', () => {
      assert.deepEqual(checkPlaces(entry('`bulbboard tasks add`'), k), []);
      assert.match(checkPlaces(entry('`bulbboard taskz`'), k)[0] ?? '', /bulbboard taskz/);
      assert.match(checkPlaces(entry('`bulbboard tasks frobnicate`'), k)[0] ?? '', /tasks frobnicate/);
      assert.match(checkPlaces(entry('`bulbboard`'), k)[0] ?? '', /help does not list/);
    });

    it('a script, a setting and a palette entry that are not there', () => {
      assert.deepEqual(checkPlaces(entry('`npm run rollback`'), k), []);
      assert.match(checkPlaces(entry('`npm run explode`'), k)[0] ?? '', /npm run explode/);
      assert.deepEqual(checkPlaces(entry('Settings › Trunks, Pause at 5-hour usage, Pause at weekly usage (a note, with a comma).'), k), []);
      assert.match(checkPlaces(entry('Settings › Trunks, Keep asleep'), k)[0] ?? '', /Keep asleep/);
      assert.match(checkPlaces(entry('Settings › Keep awake'), k)[0] ?? '', /Keep awake/, 'a setting that moved out of the dialog');
      assert.match(checkPlaces(entry('Settings › Pause at plan usage'), k)[0] ?? '', /Pause at plan usage/, 'the retired single line');
      assert.deepEqual(checkPlaces(entry('⌘K › Restart to update'), k), []);
      assert.match(checkPlaces(entry('⌘K › Reboot the moon'), k)[0] ?? '', /Reboot the moon/);
    });

    it('a feature with no Where line, or with nothing in it that can be checked', () => {
      assert.match(checkPlaces('## Run sessions\n\n### Bare\nWords.\n', k)[0] ?? '', /no \*\*Where:\*\* line/);
      assert.match(checkPlaces(entry('somewhere nice'), k)[0] ?? '', /names no place/);
    });

    it('a link to a file that is not there', () => {
      assert.deepEqual(checkPlaces(entry('[the review](review.md)'), k, 'docs/features.md'), []);
      assert.match(checkPlaces(entry('[the review](nope.md)'), k, 'docs/features.md')[0] ?? '', /nope\.md/);
    });

    it('a group, a section or a command left out of the list', () => {
      assert.ok(checkCoverage(entry('`#/repos`, `bulbboard sessions`'), k).length > 10, 'a short list misses most');
      const without = markdown.replace(/`bulbboard checkup`/g, '`bulbboard checkups`');
      assert.ok(checkCoverage(without, k).some((p) => /bulbboard checkup$/.test(p)), 'a command that is no longer named');
      assert.ok(checkCoverage(markdown.replace(/`#\/agents`/g, '`#/agent`'), k).some((p) => /#\/agents/.test(p)));
      assert.ok(checkCoverage(markdown.replace('## Security', '## Safety'), k).some((p) => /group "Security"/.test(p)));
    });
  });
});

describe('docs/glossary.md', () => {
  const glossary = read('docs/glossary.md');

  it('is linked from the README and from the feature list', () => {
    assert.match(read('README.md'), /\]\(docs\/glossary\.md\)/);
    assert.match(read('docs/features.md'), /\]\(glossary\.md\)/);
  });

  it('explains every telephone word the page and the command line show, and the page shows them as written', () => {
    // [the glossary's word, where it is shown, how it is written there if not the same]: On hold is a word beside a lamp, in lower case.
    const shown: Array<[string, string, string?]> = [
      ['Calls for you', read('public/app.js')],
      ['No calls for you', read('public/app.js')],
      ['Calling', read('public/app.js')],
      ['On hold', `'${SESSION_WORDS.others!.word}'`, "'on hold'"],
      ['Trunks', read('src/settings.ts')],
      ['Number, please?', read('public/index.html')],
      ['One moment, please…', read('public/status.js')],
      ['listen', read('bin/bulbboard.mjs')],
      ['hold', read('bin/bulbboard.mjs')],
    ];
    for (const [word, source, written] of shown) {
      assert.ok(glossary.includes(word), `the glossary explains "${word}"`);
      assert.ok(source.includes(written ?? word), `and the page or the CLI says "${written ?? word}"`);
    }
    assert.equal(SETTINGS.maxBackground.label, 'Trunks');
    assert.equal((SETTINGS.maxBackground as { unit?: string }).unit, 'sessions at once', 'with its plain meaning beside it');
  });

  it('never shows Operator as a label of the page', () => {
    assert.doesNotMatch(read('public/index.html'), />\s*Operator\s*</);
    assert.doesNotMatch(read('public/app.js'), /['`]Operator['`]/);
  });
});
