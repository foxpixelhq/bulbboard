// Modules (docs/modules.md). In the page (public/modules.js, here in Node with the page's own section and
// palette registries): what a module may add and its limits, refused with a warning past them; a module
// that throws, while it sets up or later, is taken out with what it added and listed as failed. In the
// server (src/modules.ts, src/server.ts): only folders of the person's own in the modules folder are
// read (no links on the way, nobody else may write them, by mode or ACL), a module runs only after the
// person approved its code as it is now, and its code goes only to the page: a ticket with the token,
// then the code from the page's own address with the ticket, once.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createModuleStore, foldersUp, listModules, MODULES_OFF, moduleCode, parseAcl, readApprovals } from '../src/modules.ts';
import { createServer, MODULE_TICKET_MS } from '../src/server.ts';
import type { DashboardState } from '../src/state.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { createModuleHost, loadModule, loadModules, MODULE_LIMITS, serverStatusLine } from '../public/modules.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { createSections } from '../public/sections.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { createPaletteModules } from '../public/palette.js';
import { noSessions, SERVER_MODULES } from './helpers.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/modules', import.meta.url));
const NOTES = path.join(FIXTURES, 'notes');
const entry = (id: string, extra: Record<string, unknown> = {}) => ({ id, folder: `/home/me/.config/bulbboard/modules/${id}`, ok: true, approved: true, name: id[0]!.toUpperCase() + id.slice(1), version: '1.0.0', ...extra });
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** A host over registries of its own; warnings are kept, and a failure's clean-up runs at once on flush(). */
function setup(setupMs?: number) {
  const sections = createSections();
  const palette = createPaletteModules();
  const warnings: string[] = [];
  const queued: Array<() => void> = [];
  const host = createModuleHost({ sections, palette, warn: (msg: string) => warnings.push(msg), later: (fn: () => void) => queued.push(fn), setupMs });
  const flush = () => {
    for (const fn of queued.splice(0)) fn();
  };
  return { sections, palette, warnings, host, flush };
}

const status = (host: any, id: string) => host.overview().modules.find((m: any) => m.id === id);

describe('a module in the page', () => {
  it('adds a section in its own group, one Now line, one palette group and task fields', async () => {
    const { sections, palette, host, warnings } = setup();
    const notes = await import(pathToFileURL(path.join(NOTES, 'module.js')).href);
    const loaded = await host.load(entry('notes', { name: 'Notes', version: '0.1.0' }), notes.default);
    assert.equal(loaded.status, 'loaded');
    const list = sections.get('notes-list');
    assert.equal(list.module, 'notes', 'its section is marked as the module’s, for its rail group');
    assert.equal(list.key, null, 'a module’s section takes no key');
    assert.ok(list.order >= 1000, 'after the page’s own sections');
    assert.deepEqual(list.count({}), { n: 3, tone: null, label: '3 notes' });
    assert.deepEqual(host.nowLines({}), [{ module: 'notes', name: 'Notes', text: '2 notes pinned for today', open: { section: 'notes-list' } }]);
    const [group] = palette.list();
    assert.equal(group.module, 'notes');
    assert.equal(group.name, 'Notes');
    const lines = group.items({});
    assert.deepEqual(lines.map((l: any) => [l.id, l.label, l.hint, l.icon]), [
      ['module:notes:0', 'Open note: Rename the settings dialog', undefined, 'module'],
      ['module:notes:1', 'Open note: Read the node-pty changelog', undefined, 'module'],
      ['module:notes:2', 'Open note: Try the new palette keys', undefined, 'module'],
    ]);
    assert.deepEqual(host.taskFields(), [{ module: 'notes', moduleName: 'Notes', key: 'estimate', label: 'Estimate', placeholder: 'S, M or L' }]);
    assert.equal(palette.list().length, 1, 'the second group was refused');
    assert.deepEqual(warnings, [
      'Bulbboard: the module notes already has its line in the Now strip; a module has at most 1.',
      'Bulbboard: the module notes already has its palette group; a module has at most 1.',
    ]);
    assert.equal(host.name('notes'), 'Notes');
  });

  it('refuses a call past a limit with a warning and goes on, and throws on a wrong argument', async () => {
    const { host, warnings, sections } = setup();
    const results: unknown[] = [];
    await host.load(entry('lots'), (sb: any) => {
      for (let i = 0; i < MODULE_LIMITS.taskFields + 1; i++) results.push(sb.addTaskField({ key: `f${i}`, label: `Field ${i}` }));
      results.push(sb.addTaskField({ key: 'f0', label: 'Again' }));
      results.push(sb.addNowLine(() => null), sb.addNowLine(() => null));
      sb.addSection({ id: 'lots', name: 'Lots', render: () => {} });
      sb.addSection({ id: 'lots-more', name: 'More', render: () => {} });
    });
    assert.equal(status(host, 'lots').status, 'loaded', 'refusals do not fail the module');
    assert.deepEqual(results, [true, true, true, true, false, false, true, false]);
    assert.equal(host.taskFields().length, MODULE_LIMITS.taskFields);
    assert.equal(warnings.length, 3);
    assert.match(warnings[0]!, /already has 4 task fields/);
    assert.match(warnings[1]!, /already has the task field f0/);
    assert.deepEqual(sections.list().map((s: any) => s.id), ['lots', 'lots-more']);

    const other = setup();
    await other.host.load(entry('notes'), (sb: any) => sb.addSection({ id: 'list', name: 'List', render: () => {} }));
    assert.equal(status(other.host, 'notes').status, 'failed', 'a section id that is not its own');
    assert.match(status(other.host, 'notes').reason, /has the id notes or one that starts with notes-/);
    assert.deepEqual(other.sections.list(), []);
  });

  it('takes out a module that throws while it sets up, with all it added, and lists it as failed', async () => {
    const { host, sections, palette, warnings } = setup();
    const broken = await import(pathToFileURL(path.join(FIXTURES, 'broken', 'module.js')).href);
    await host.load(entry('broken'), broken.default);
    await host.load(entry('fine'), (sb: any) => sb.addSection({ id: 'fine', name: 'Fine', render: () => {} }));
    assert.deepEqual(status(host, 'broken'), { id: 'broken', name: 'Broken', version: '1.0.0', folder: entry('broken').folder, status: 'failed', reason: 'Its setup threw: the notes store is not configured', codeHash: null, manifestHash: null, changedAt: null, serverHash: null, serverStatus: null, connect: [], calls: [] });
    assert.equal(sections.get('broken'), null, 'its section is gone');
    assert.deepEqual(host.taskFields(), [], 'its task field is gone');
    assert.equal(palette.list().length, 0);
    assert.equal(status(host, 'fine').status, 'loaded', 'the next module loads as if nothing happened');
    assert.match(warnings[0]!, /the module broken failed and was taken out: Its setup threw/);
  });

  it('takes out a module whose section, Now line or palette lines throw later, after the drawing that found it', async () => {
    const { host, sections, palette, flush } = setup();
    let explode = false;
    await host.load(entry('notes'), (sb: any) => {
      sb.addSection({ id: 'notes', name: 'Notes', render: (el: unknown) => { if (explode) throw new Error('draw failed'); }, count: () => { if (explode) throw new Error('count failed'); return null; } });
      sb.addNowLine(() => ({ text: 'Fine' }));
    });
    const drawn: unknown[] = [];
    explode = true;
    // The page's drawing goes on: the section's own fallback draws instead of an exception.
    assert.equal(sections.get('notes').count({}), null);
    assert.equal(status(host, 'notes').status, 'loaded', 'taken out only after the drawing');
    flush();
    assert.equal(status(host, 'notes').status, 'failed');
    assert.match(status(host, 'notes').reason, /The count of notes threw: count failed/);
    assert.equal(sections.get('notes'), null);
    assert.deepEqual(host.nowLines({}), []);
    assert.deepEqual(drawn, []);

    const now = setup();
    await now.host.load(entry('now'), (sb: any) => sb.addNowLine(() => { throw new Error('no line'); }));
    assert.deepEqual(now.host.nowLines({}), []);
    now.flush();
    assert.match(status(now.host, 'now').reason, /Its Now line threw: no line/);

    const odd = setup();
    await odd.host.load(entry('odd'), (sb: any) => sb.addNowLine(() => ({ text: 'Open elsewhere', open: { section: 'repos' } })));
    assert.deepEqual(odd.host.nowLines({}), [], 'Open goes only to a section of its own');
    odd.flush();
    assert.match(status(odd.host, 'odd').reason, /Its Now line is not \{ text, open \}/);

    const pal = setup();
    await pal.host.load(entry('pal'), (sb: any) => sb.addPaletteGroup({ name: 'Pal', items: () => [{ label: 'No run' }] }));
    assert.deepEqual(pal.palette.list()[0].items({}), []);
    pal.flush();
    assert.equal(pal.palette.list().length, 0);
    assert.match(status(pal.host, 'pal').reason, /Its palette group threw: each palette line needs a label and a run function/);
  });

  it('fails a module with no setup function, or one that takes too long', async () => {
    const { host } = setup(30);
    await host.load(entry('empty'), undefined);
    assert.match(status(host, 'empty').reason, /no default export function/);
    await host.load(entry('slow'), () => new Promise(() => {}));
    assert.equal(status(host, 'slow').reason, 'Its setup threw: It did not finish setting up within 0 s.');
    await assert.rejects(host.load(entry('slow'), () => {}), /loaded already/);
  });

  it('says in Settings how a module’s server part stands, and that one taken out needs a restart to be gone', () => {
    assert.equal(serverStatusLine(null), null);
    assert.deepEqual(serverStatusLine({ status: 'loaded' }), { problem: false, text: 'Its server part runs in Bulbboard, with your rights.' });
    assert.deepEqual(serverStatusLine({ status: 'failed', reason: 'Its setup threw.' }), { problem: true, text: 'Its server part failed: Its setup threw.' });
    assert.deepEqual(serverStatusLine({ status: 'stopped', reason: 'Its folder is gone.' }), {
      problem: true,
      text: 'Its server part was taken out: Its folder is gone. Restart Bulbboard to unload its code completely.',
    });
  });

  it('reaches its own server only through the relay, as itself, and lists its addresses for Settings', async () => {
    const asked: Array<[string, unknown]> = [];
    const sections = createSections();
    const host = createModuleHost({
      sections,
      palette: createPaletteModules(),
      warn: () => {},
      later: (fn: () => void) => fn(),
      relay: async (id: string, ask: unknown) => {
        asked.push([id, ask]);
        return { ok: true, status: 200, type: 'application/json', body: '{"total":7}' };
      },
    });
    const tally = await import(pathToFileURL(path.join(FIXTURES, 'tally', 'module.js')).href);
    const connect = [{ origin: 'https://tally.example.com', allowed: false }];
    await host.load(entry('tally', { serverHash: 'f'.repeat(64), connect }), tally.default);
    assert.deepEqual(sections.get('tally').count({ modules: { tally: { state: { count: 4 } } } }), { n: 4, tone: null, label: '4 counted' }, 'it reads the state its server part gave');
    let api: any;
    await host.load(entry('probe'), (bulbboard: unknown) => {
      api = bulbboard;
    });
    assert.deepEqual(await api.fetch('https://tally.example.com/total', { method: 'GET', cookie: 'no' }), { ok: true, status: 200, type: 'application/json', body: '{"total":7}' });
    assert.deepEqual(asked, [['probe', { method: 'GET', headers: undefined, body: undefined, url: 'https://tally.example.com/total' }]], 'under its own id; nothing but method, headers and body goes on');
    const listed = status(host, 'tally');
    assert.deepEqual([listed.serverHash, listed.connect], ['f'.repeat(64), connect]);
    host.setAllowed('tally', 'https://tally.example.com', true);
    assert.deepEqual(status(host, 'tally').connect, [{ origin: 'https://tally.example.com', allowed: true }]);
  });
});

describe('loading the modules', () => {
  /** The fixture's file stands in for the code the server sends for a ticket. */
  const importFixture = (urls: string[]) => async (url: string) => {
    urls.push(url);
    return import(pathToFileURL(path.join(NOTES, 'module.js')).href);
  };

  it('lists refused ones as failed, runs approved ones from the page’s own address with a ticket, and keeps a failed load from the rest', async () => {
    const { host, sections } = setup();
    const asked: string[] = [];
    const urls: string[] = [];
    await loadModules(host, {
      list: async () => ({
        dir: '/home/me/.config/bulbboard/modules',
        problem: null,
        modules: [entry('notes', { name: 'Notes', version: '0.1.0' }), { id: 'bad', folder: '/x/bad', ok: false, reason: 'module.json is missing.' }, entry('gone')],
      }),
      ticket: async (id: string) => {
        asked.push(id);
        if (id === 'gone') throw new Error('No such module');
        return `t-${id}`;
      },
      importer: importFixture(urls),
    });
    assert.deepEqual(asked, ['notes', 'gone'], 'a refused module’s code is never asked for');
    assert.deepEqual(urls, ['/api/modules/notes/code?ticket=t-notes'], 'no blob: URL: the code comes from the server, under script-src self');
    assert.deepEqual(host.overview().modules.map((m: any) => [m.id, m.status, m.reason]), [
      ['notes', 'loaded', null],
      ['bad', 'failed', 'module.json is missing.'],
      ['gone', 'failed', 'Its code could not be loaded: No such module'],
    ]);
    assert.ok(sections.get('notes-list'));
    assert.equal(host.overview().dir, '/home/me/.config/bulbboard/modules');
  });

  it('runs no module waiting for approval: it is listed with its hash, and loads once approved', async () => {
    const { host, sections } = setup();
    const urls: string[] = [];
    const waiting = entry('notes', { name: 'Notes', approved: false, codeHash: 'a'.repeat(64), manifestHash: 'b'.repeat(64), changedAt: '2026-11-13T10:00:00.000Z' });
    await loadModules(host, {
      list: async () => ({ dir: '/m', problem: null, modules: [waiting] }),
      ticket: async () => assert.fail('no ticket for a module that waits'),
      importer: importFixture(urls),
    });
    assert.deepEqual(host.overview().modules.map((m: any) => [m.id, m.status, m.codeHash, m.changedAt]), [['notes', 'waiting', 'a'.repeat(64), '2026-11-13T10:00:00.000Z']]);
    assert.equal(host.waitingCount(), 1);
    assert.equal(sections.get('notes-list'), null);
    assert.deepEqual([host.nowLines({}), host.taskFields(), host.hasNowLine()], [[], [], false]);
    // Approved in Settings: it takes its place in the list and runs.
    await loadModule(host, { ...waiting, approved: true }, { ticket: async () => 't1', importer: importFixture(urls) });
    assert.deepEqual(urls, ['/api/modules/notes/code?ticket=t1']);
    assert.deepEqual(host.overview().modules.map((m: any) => [m.id, m.status]), [['notes', 'loaded']]);
    assert.equal(host.waitingCount(), 0);
    assert.ok(sections.get('notes-list'));
    await assert.rejects(host.load(waiting, () => {}), /loaded already/);
  });

  it('changes nothing when no module is installed, or the page was opened without modules', async () => {
    const { host, sections, palette } = setup();
    let changes = 0;
    host.subscribe(() => changes++);
    await loadModules(host, { list: async () => ({ dir: '/m', modules: [], problem: null }), ticket: async () => assert.fail('no code is asked for') });
    assert.deepEqual([sections.list(), palette.list(), host.nowLines({}), host.taskFields(), host.overview().modules], [[], [], [], [], []]);
    assert.equal(changes, 1, 'only where modules would live is noted, for Settings');
    host.off();
    assert.equal(host.overview().off, true);
  });
});

describe('the modules folder', () => {
  let root = '';
  let dir = '';
  /** The walk up from the modules folder stops here, as it stops at your home folder. */
  let opts: { home: string } = { home: '' };
  const install = (id: string, from = NOTES) => {
    cpSync(from, path.join(dir, id), { recursive: true });
    chmodSync(path.join(dir, id), 0o755);
    for (const f of ['module.json', 'module.js']) chmodSync(path.join(dir, id, f), 0o644);
  };
  const manifest = (id: string, body: Record<string, unknown>) => writeFileSync(path.join(dir, id, 'module.json'), JSON.stringify(body));

  before(() => {
    // Its real path: os.tmpdir() on macOS is under /var, a link to /private/var.
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bulbboard-modules-')));
    chmodSync(root, 0o700);
    opts = { home: root };
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  const fresh = () => {
    const app = mkdtempSync(path.join(root, 'app-'));
    chmodSync(app, 0o700);
    dir = path.join(app, 'modules');
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    return app;
  };

  it('lists nothing when there is no modules folder, and a module of your own as ready, with its hashes', async () => {
    const app = fresh();
    assert.deepEqual(await listModules(path.join(app, 'nothing-here'), opts), { dir: path.join(app, 'nothing-here'), modules: [], problem: null });
    install('notes');
    writeFileSync(path.join(dir, '.DS_Store'), '');
    writeFileSync(path.join(dir, 'notes.txt'), 'not a module');
    const listed = await listModules(dir, opts);
    const code = path.join(dir, 'notes', 'module.js');
    const json = path.join(dir, 'notes', 'module.json');
    assert.deepEqual(listed, {
      dir,
      problem: null,
      modules: [
        {
          id: 'notes',
          folder: path.join(dir, 'notes'),
          ok: true,
          name: 'Notes',
          version: '0.1.0',
          main: 'module.js',
          description: 'An example module for the tests: one section, one Now line, one palette group, one task field.',
          manifestHash: sha256(json),
          codeHash: sha256(code),
          server: null,
          serverHash: null,
          connect: [],
          changedAt: new Date(Math.max(statSync(code).mtimeMs, statSync(json).mtimeMs)).toISOString(),
          approved: false,
        },
      ],
    });
    const found = await moduleCode(dir, 'notes', opts);
    assert.match(found!.text, /export default function setup/);
    assert.deepEqual([found!.hash, found!.approved], [sha256(code), false]);
  });

  it('refuses what someone else could have written: links, folders and files others may write, files of another user', async () => {
    fresh();
    // A link to a folder anyone with a pull request can write (a repo) is the attack this stops.
    const repo = mkdtempSync(path.join(root, 'repo-'));
    cpSync(NOTES, path.join(repo, 'notes'), { recursive: true });
    symlinkSync(path.join(repo, 'notes'), path.join(dir, 'linked'));
    install('shared');
    manifest('shared', { id: 'shared', name: 'Shared', version: '1.0.0' });
    chmodSync(path.join(dir, 'shared'), 0o777);
    install('groupfile');
    manifest('groupfile', { id: 'groupfile', name: 'G', version: '1.0.0' });
    chmodSync(path.join(dir, 'groupfile', 'module.js'), 0o664);
    install('linkedfile');
    manifest('linkedfile', { id: 'linkedfile', name: 'L', version: '1.0.0' });
    rmSync(path.join(dir, 'linkedfile', 'module.js'));
    symlinkSync(path.join(repo, 'notes', 'module.js'), path.join(dir, 'linkedfile', 'module.js'));
    install('notes');
    const reasons = Object.fromEntries((await listModules(dir, opts)).modules.map((m) => [m.id, m.ok ? 'ok' : m.reason]));
    assert.deepEqual(reasons, {
      groupfile: 'module.js can be written by other users (chmod go-w).',
      linked: 'The folder is a link; a module must be a real folder in the modules folder.',
      linkedfile: "module.js is a link; a module's files must be real files.",
      shared: 'The folder can be written by other users (chmod go-w).',
      notes: 'ok',
    });
    for (const id of ['linked', 'shared', 'groupfile', 'linkedfile', '../notes', 'Notes', 'notes/../notes']) assert.equal(await moduleCode(dir, id, opts), null, id);
    // Another user's files: the uid Bulbboard runs as is not theirs.
    const other = await listModules(dir, { ...opts, uid: (process.getuid?.() ?? 0) + 1 });
    assert.equal(other.problem, `${dir} belongs to another user.`);
    assert.deepEqual(other.modules, []);
    assert.equal(await moduleCode(dir, 'notes', { ...opts, uid: (process.getuid?.() ?? 0) + 1 }), null);
  });

  it('reads no module from a modules folder that is a link, or that others may write', async () => {
    const app = fresh();
    install('notes');
    const elsewhere = path.join(app, 'elsewhere');
    rmSync(elsewhere, { force: true, recursive: true });
    cpSync(dir, elsewhere, { recursive: true });
    rmSync(dir, { recursive: true });
    symlinkSync(elsewhere, dir);
    assert.deepEqual(await listModules(dir, opts), { dir, modules: [], problem: `${dir} is a link; modules are read only from real folders, every folder on the way included.` });
    assert.equal(await moduleCode(dir, 'notes', opts), null);
    // unlinkSync, not rmSync: Node 24.3.0's rmSync takes a link to a folder for the folder (ERR_FS_EISDIR).
    unlinkSync(dir);
    cpSync(elsewhere, dir, { recursive: true });
    chmodSync(dir, 0o757);
    assert.match((await listModules(dir, opts)).problem!, /can be written by other users/);
    chmodSync(dir, 0o755);
    chmodSync(app, 0o777);
    assert.equal((await listModules(dir, opts)).problem, `${app} can be written by other users (chmod go-w).`);
    chmodSync(app, 0o700);
    assert.equal((await listModules(dir, opts)).modules[0]?.ok, true);
  });

  it('checks every folder on the way up to your home folder: a link or a folder others may write anywhere above refuses all', async () => {
    // home/real/bulbboard/modules, reached through home/dotfiles → home/real: Bulbboard's folder in a
    // linked dotfiles repo.
    const home = mkdtempSync(path.join(root, 'home-'));
    chmodSync(home, 0o700);
    const real = path.join(home, 'real');
    mkdirSync(path.join(real, 'bulbboard', 'modules'), { recursive: true, mode: 0o755 });
    for (const f of [real, path.join(real, 'bulbboard'), path.join(real, 'bulbboard', 'modules')]) chmodSync(f, 0o755);
    dir = path.join(real, 'bulbboard', 'modules');
    install('notes');
    assert.equal((await listModules(dir, { home })).modules[0]?.ok, true);
    symlinkSync(real, path.join(home, 'dotfiles'));
    const linked = path.join(home, 'dotfiles', 'bulbboard', 'modules');
    assert.deepEqual(await listModules(linked, { home }), { dir: linked, modules: [], problem: `${path.join(home, 'dotfiles')} is a link; modules are read only from real folders, every folder on the way included.` });
    assert.equal(await moduleCode(linked, 'notes', { home }), null);
    // Two folders up, writable by others: someone else could swap Bulbboard's folder under it.
    chmodSync(real, 0o777);
    assert.equal((await listModules(dir, { home })).problem, `${real} can be written by other users (chmod go-w).`);
    chmodSync(real, 0o755);
    // Outside the home folder the walk goes on to /, past folders of root's (macOS: /private/var/folders).
    if (process.platform === 'darwin') assert.equal((await listModules(dir, { home: '/no-such-home' })).modules[0]?.ok, true);
  });

  it('walks up to the home folder, or to / for a modules folder outside it', () => {
    assert.deepEqual(foldersUp('/Users/me/.config/bulbboard/modules', '/Users/me'), ['/Users/me/.config/bulbboard/modules', '/Users/me/.config/bulbboard', '/Users/me/.config', '/Users/me']);
    assert.deepEqual(foldersUp('/opt/sb/modules', '/Users/me'), ['/opt/sb/modules', '/opt/sb', '/opt', '/']);
    assert.deepEqual(foldersUp('/Users/me2/modules', '/Users/me'), ['/Users/me2/modules', '/Users/me2', '/Users', '/']);
  });

  it('refuses a folder or file an ACL lets someone else write, whatever its mode bits say', async () => {
    const out = [
      'drwxr-xr-x  3 me  staff  96 Nov 13 22:02 /h/sb/modules',
      ' 0: group:everyone deny delete',
      '-rw-r--r--  1 me  staff   2 Nov 13 22:00 /h/sb/modules/notes/module.js',
      ' 0: user:me allow write',
      ' 1: group:staff inherited allow write,append',
      'drwxr-xr-x  3 me  staff  96 Nov 13 22:02 /h/sb',
      ' 0: user:me allow add_file',
      ' 1: user:me inherited allow write',
    ].join('\n');
    const found = parseAcl(out, ['/h/sb', '/h/sb/modules', '/h/sb/modules/notes/module.js', '/h/gone'], 'me');
    assert.deepEqual(Object.fromEntries(found), { '/h/sb/modules': null, '/h/sb/modules/notes/module.js': 'group:staff inherited allow write,append', '/h/sb': null });
    // An ACL that writes, given to the module's file: refused, and so is one on Bulbboard's folder.
    const app = fresh();
    install('notes');
    const acl = async (paths: string[]) => new Map(paths.map((p) => [p, p.endsWith('module.js') ? 'group:everyone allow write' : null]));
    assert.deepEqual((await listModules(dir, { ...opts, acl })).modules.map((m) => (m.ok ? 'ok' : m.reason)), [
      'module.js can be written by someone else through an ACL (group:everyone allow write); remove it with chmod -N.',
    ]);
    const above = async (paths: string[]) => new Map(paths.map((p) => [p, p === app ? 'group:staff allow add_file' : null]));
    assert.equal((await listModules(dir, { ...opts, acl: above })).problem, `${app} can be written by someone else through an ACL (group:staff allow add_file); remove it with chmod -N.`);
    // A path the check could not see is refused, not let through.
    assert.match((await listModules(dir, { ...opts, acl: async () => new Map() })).problem!, /could not be checked/);
  });

  it('on macOS, finds an ACL chmod +a gave without changing the mode bits', { skip: process.platform !== 'darwin' && 'chmod +a (ACLs) is macOS only' }, async () => {
    fresh();
    install('notes');
    const file = path.join(dir, 'notes', 'module.js');
    execFileSync('/bin/chmod', ['+a', 'everyone allow write', file]);
    assert.equal(statSync(file).mode & 0o777, 0o644, 'the mode bits say nobody else may write it');
    assert.deepEqual((await listModules(dir, opts)).modules.map((m) => (m.ok ? 'ok' : m.reason)), [
      'module.js can be written by someone else through an ACL (group:everyone allow write); remove it with chmod -N.',
    ]);
    execFileSync('/bin/chmod', ['-N', file]);
    execFileSync('/bin/chmod', ['+a', 'group:staff allow add_file', dir]);
    assert.equal((await listModules(dir, opts)).problem, `${dir} can be written by someone else through an ACL (group:staff allow add_file); remove it with chmod -N.`);
    execFileSync('/bin/chmod', ['-N', dir]);
    assert.equal((await listModules(dir, opts)).modules[0]?.ok, true);
  });

  it('checks the manifest: its id is the folder’s, a name, a version, a main file in the folder', async () => {
    fresh();
    const cases: Array<[Record<string, unknown> | string, RegExp]> = [
      ['not json', /not valid JSON/],
      [{ id: 'other', name: 'X', version: '1.0.0' }, /must say "id": "m"/],
      [{ id: 'm', name: '', version: '1.0.0' }, /needs a "name"/],
      [{ id: 'm', name: 'Two\nlines', version: '1.0.0' }, /needs a "name"/],
      [{ id: 'm', name: 'M', version: 'one' }, /needs a "version"/],
      [{ id: 'm', name: 'M', version: '1.0.0', main: '../notes/module.js' }, /"main" must be a file name/],
      [{ id: 'm', name: 'M', version: '1.0.0', main: 'missing.js' }, /missing\.js is missing/],
    ];
    install('m');
    for (const [body, reason] of cases) {
      writeFileSync(path.join(dir, 'm', 'module.json'), typeof body === 'string' ? body : JSON.stringify(body));
      const [m] = (await listModules(dir, opts)).modules;
      assert.equal(m?.ok, false, JSON.stringify(body));
      assert.match(m.ok ? '' : m.reason, reason);
    }
    rmSync(path.join(dir, 'm', 'module.json'));
    assert.deepEqual((await listModules(dir, opts)).modules, [{ id: 'm', folder: path.join(dir, 'm'), ok: false, reason: 'module.json is missing.' }]);
    mkdirSync(path.join(dir, 'Bad_Name'));
    assert.match(JSON.stringify((await listModules(dir, opts)).modules), /lowercase letters, digits and dashes/);
  });
});

describe('approving a module', () => {
  let root = '';
  before(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bulbboard-approvals-')));
    chmodSync(root, 0o700);
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  const make = () => {
    const app = mkdtempSync(path.join(root, 'app-'));
    chmodSync(app, 0o700);
    const dir = path.join(app, 'modules');
    cpSync(NOTES, path.join(dir, 'notes'), { recursive: true });
    for (const f of [dir, path.join(dir, 'notes')]) chmodSync(f, 0o755);
    for (const f of ['module.json', 'module.js']) chmodSync(path.join(dir, 'notes', f), 0o644);
    const approvals = path.join(app, 'module-approvals.json');
    return { dir, approvals, store: createModuleStore({ dir, approvals, home: root, now: () => new Date('2026-11-13T12:00:00.000Z') }) };
  };
  const hashes = (dir: string) => ({ manifest: sha256(path.join(dir, 'notes', 'module.json')), code: sha256(path.join(dir, 'notes', 'module.js')) });

  it('runs a new module only after you approved exactly its code, and again only after you approved a change', async () => {
    const { dir, approvals, store } = make();
    const [listed] = (await store.list()).modules;
    assert.deepEqual([listed?.ok, listed?.ok && listed.approved], [true, false], 'new: it waits');
    assert.equal(await store.code('notes'), null, 'and no code is sent for it');
    // The hashes the page showed are what is approved; another file's are refused.
    assert.deepEqual(await store.approve('notes', { manifest: 'a'.repeat(64), code: hashes(dir).code }), {
      ok: false,
      code: 'changed',
      message: 'The module changed since this page listed it. Look at it again before you approve it.',
    });
    assert.equal((await store.approve('notes', { manifest: 'nope', code: 1 })).ok, false);
    assert.equal((await store.approve('other', hashes(dir))).ok, false);
    assert.deepEqual(await store.approve('notes', hashes(dir)), { ok: true, name: 'Notes' });
    assert.equal((await store.list()).modules[0]?.ok && (await store.list()).modules[0]!.ok ? ((await store.list()).modules[0] as { approved: boolean }).approved : null, true);
    assert.equal((await store.code('notes'))?.hash, hashes(dir).code);
    // Kept outside the modules folder, private, with what was approved and when.
    assert.equal(path.dirname(approvals), path.dirname(dir));
    assert.equal(statSync(approvals).mode & 0o777, 0o600);
    assert.deepEqual(await readApprovals(approvals), { notes: { ...hashes(dir), at: '2026-11-13T12:00:00.000Z' } });
    // Changed after it was approved (a session wrote it, say): it waits for you again.
    writeFileSync(path.join(dir, 'notes', 'module.js'), 'export default () => { /* changed */ };\n');
    assert.equal(await store.code('notes'), null);
    assert.equal(((await store.list()).modules[0] as { approved: boolean }).approved, false);
    const manifest = path.join(dir, 'notes', 'module.json');
    writeFileSync(path.join(dir, 'notes', 'module.js'), readFileSync(path.join(NOTES, 'module.js')));
    assert.ok(await store.code('notes'), 'back as approved');
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), name: 'Renamed' }));
    assert.equal(await store.code('notes'), null, 'a changed manifest waits too');
  });

  it('starts without modules with BULBBOARD_MODULES=off: none listed, sent or approved', async () => {
    const { dir, approvals } = make();
    const on = createModuleStore({ dir, approvals, home: root });
    assert.equal((await on.approve('notes', hashes(dir))).ok, true);
    const off = createModuleStore({ dir, approvals, home: root, off: true });
    assert.deepEqual(await off.list(), { dir, modules: [], problem: MODULES_OFF });
    assert.equal(await off.code('notes'), null);
    assert.equal((await off.approve('notes', hashes(dir))).ok, false);
    assert.ok(await on.code('notes'));
  });

  it('reads only well-formed approvals', async () => {
    const { approvals } = make();
    writeFileSync(approvals, JSON.stringify({ modules: { notes: { manifest: 'x', code: 'y' }, 'Bad id': { manifest: 'a'.repeat(64), code: 'a'.repeat(64) }, ok: { manifest: 'a'.repeat(64), code: 'b'.repeat(64), at: 't' } } }));
    assert.deepEqual(await readApprovals(approvals), { ok: { manifest: 'a'.repeat(64), code: 'b'.repeat(64), at: 't' } });
    renameSync(approvals, `${approvals}.gone`);
    assert.deepEqual(await readApprovals(approvals), {});
  });
});

describe('the server and modules', () => {
  const TOKEN = 'test-token-0123456789';
  const asked: string[] = [];
  let clock = 1_000_000;
  let notesCode = 'export default () => {}';
  const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');
  const server = createServer({
    token: TOKEN,
    publicDir: fileURLToPath(new URL('../public', import.meta.url)),
    ...SERVER_MODULES,
    getState: () => ({ generatedAt: 1 }) as unknown as DashboardState,
    getSessions: () => noSessions(),
    operator: () => 'Ada',
    refresh: () => true,
    actions: {},
    connectTerminal: () => false,
    modules: {
      list: async () => ({ dir: '/m', modules: [], problem: null }),
      code: async (id) => {
        asked.push(id);
        if (id === 'notes') return { text: notesCode, hash: hashOf(notesCode) };
        if (id === 'other') return { text: 'export default () => {}', hash: hashOf('other') };
        return null;
      },
      now: () => clock,
    },
  });
  let port = 0;
  before(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  after(() => server.close());

  const send = (method: string, url: string, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; type: string; csp: string; body: string }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method, path: url, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type']), csp: String(res.headers['content-security-policy']), body }));
      });
      req.on('error', reject);
      req.end();
    });
  const page = () => ({ Authorization: `Bearer ${TOKEN}`, Origin: `http://127.0.0.1:${port}` });
  const ticket = async (id = 'notes') => {
    const res = await send('POST', `/api/modules/${id}/code`, page());
    assert.equal(res.status, 200, res.body);
    const body = JSON.parse(res.body) as { ticket: string; url: string };
    assert.match(body.ticket, /^[0-9a-f]{64}$/);
    assert.equal(body.url, `/api/modules/${id}/code?ticket=${body.ticket}`);
    return body.ticket;
  };

  it('lists the modules only with the token', async () => {
    assert.equal((await send('GET', '/api/modules')).status, 401);
    assert.equal((await send('GET', '/api/modules', { Authorization: 'Bearer wrong-token-0123456789' })).status, 401);
    const listed = await send('GET', '/api/modules', page());
    assert.equal(listed.status, 200);
    assert.deepEqual(JSON.parse(listed.body), { dir: '/m', modules: [], problem: null });
    assert.equal((await send('GET', '/api/modules', { ...page(), Origin: 'https://evil.example' })).status, 403);
  });

  it('gives a ticket for a module’s code only to the page with the token, never to a session, another site or without it', async () => {
    asked.length = 0;
    assert.equal((await send('POST', '/api/modules/notes/code')).status, 401, 'no token');
    assert.equal((await send('POST', '/api/modules/notes/code', { Origin: `http://127.0.0.1:${port}` })).status, 401, 'the page’s Origin without the token');
    assert.equal((await send('POST', '/api/modules/notes/code', { Authorization: `Bearer ${TOKEN}` })).status, 403, 'the CLI, as a session runs it');
    assert.equal((await send('POST', '/api/modules/notes/code', { ...page(), Origin: 'https://evil.example' })).status, 403, 'another site');
    assert.deepEqual(asked, [], 'nothing was read for them');
    assert.equal((await send('POST', '/api/modules/missing/code', page())).status, 404, 'not installed, or waiting for approval');
    assert.equal((await send('POST', '/api/modules/..%2Fnotes/code', page())).status, 404);
    assert.equal((await send('GET', '/modules/notes/module.js')).status, 404, 'never as a static file');
  });

  it('sends the code once for a ticket: not again, not after it ran out, not for another module, not changed since', async () => {
    const t = await ticket();
    const code = await send('GET', `/api/modules/notes/code?ticket=${t}`);
    assert.deepEqual([code.status, code.type, code.body], [200, 'text/javascript; charset=utf-8', notesCode]);
    assert.equal((await send('GET', `/api/modules/notes/code?ticket=${t}`)).status, 403, 'once');
    assert.equal((await send('GET', '/api/modules/notes/code')).status, 403, 'no ticket');
    assert.equal((await send('GET', '/api/modules/notes/code', page())).status, 403, 'the token is no ticket');
    assert.equal((await send('GET', `/api/modules/notes/code?ticket=${'0'.repeat(64)}`)).status, 403, 'a made-up one');

    const late = await ticket();
    clock += MODULE_TICKET_MS;
    assert.equal((await send('GET', `/api/modules/notes/code?ticket=${late}`)).status, 403, 'ran out');

    const forNotes = await ticket();
    assert.equal((await send('GET', `/api/modules/other/code?ticket=${forNotes}`)).status, 403, 'for another module');
    assert.equal((await send('GET', `/api/modules/notes/code?ticket=${forNotes}`)).status, 403, 'and used up by trying');

    const beforeChange = await ticket();
    notesCode = 'export default () => { /* changed */ }';
    assert.equal((await send('GET', `/api/modules/notes/code?ticket=${beforeChange}`)).status, 409, 'the code changed after the ticket');

    const fromElsewhere = await ticket();
    assert.equal((await send('GET', `/api/modules/notes/code?ticket=${fromElsewhere}`, { Origin: 'https://evil.example' })).status, 403, 'another site');
  });

  it('lets the page run code only from itself: no blob:, no eval', async () => {
    for (const res of [await send('GET', '/api/modules', page()), await send('GET', '/')]) {
      assert.match(res.csp, /(?:^|; )script-src 'self'(?:;|$)/);
      assert.doesNotMatch(res.csp, /blob:|unsafe-eval|script-src[^;]*(?:data:|https?:|\*|unsafe-inline)/);
    }
  });
});
