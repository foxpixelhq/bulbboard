// What the config guard keeps of a watched file (src/configCopy.ts): a copy with its secrets hidden, and which changes
// are Claude Code's own. The guard's flow, Health and the record are in test/config-watch.test.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_COPY, copyDiff, copyOf, gitCopy, ownFileChange, ownFolderChange } from '../src/configCopy.ts';

const config = '/home/ada/.claude';
const installed = `${config}/plugins/installed_plugins.json`;
const cache = `${config}/plugins/cache/claude-plugins-official/a`;
const plugin = (installPath: string, version = '1.0.1') => ({ json: { version: 2, plugins: { 'a@claude-plugins-official': [{ scope: 'user', installPath, version }] } } });

describe('a copy of a watched file', () => {
  it('hides every secret, and keeps none of a file it cannot read as it is', () => {
    const json = (value: unknown) => JSON.stringify((copyOf('/x/s.json', Buffer.from(JSON.stringify(value))) as { json: unknown }).json);
    const rows: Array<[what: string, text: string, secret: string, kept: string]> = [
      ['an env value', json({ env: { A: 'tok-1' } }), 'tok-1', '"A":"‹hidden '],
      ['a header', json({ mcpServers: { m: { headers: { 'X-Key': 'tok-2' } } } }), 'tok-2', '"X-Key":"‹hidden '],
      ['a key named a token', json({ m: { authToken: 'tok-3' } }), 'tok-3', '"authToken":"‹hidden '],
      ["a URL's user and query", json({ url: 'https://u:tok-4@h.example/p?k=tok-5' }), 'tok-', '"url":"https://‹hidden '],
      ["a flag's value in a server's args", json({ mcpServers: { m: { args: ['--api-key', 'tok-7', '--port', '8080'] } } }), 'tok-7', '"--port","8080"'],
      ['a flag written with =', json({ mcpServers: { m: { args: ['--token=tok-8'] } } }), 'tok-8', '"--token=‹hidden '],
      ['a bearer header in args', json({ mcpServers: { m: { args: ['-H', 'Authorization: Bearer tok-9'] } } }), 'tok-9', '"Authorization: Bearer ‹hidden '],
      ['a git credential helper', gitCopy(['credential.helper\n!echo tok-6', 'alias.st\n!git status']).lines.join('|'), 'tok-6', 'alias.st = !git status'],
    ];
    for (const [what, text, secret, kept] of rows) {
      assert.equal(text.includes(secret), false, `${what}: hidden`);
      assert.ok(text.includes(kept), `${what}: ${text}`);
    }
    // The copy keeps a secret's whole hash, so any change of it counts; what is shown is cut to 12 characters.
    assert.match(json({ env: { A: 'tok-1' } }), /"A":"‹hidden [0-9a-f]{64}›"/);
    const secret = (c: string) => ({ json: { env: { A: `‹hidden ${c.repeat(64)}›` } } });
    assert.deepEqual(copyDiff(secret('a'), secret('b')), [`- env.A = "‹hidden ${'a'.repeat(12)}›"`, `+ env.A = "‹hidden ${'b'.repeat(12)}›"`]);
    assert.equal(copyOf('/x/s.json', Buffer.from('{ not json')), null, 'a .json that is not JSON');
    assert.equal(copyOf('/x/CLAUDE.md', Buffer.alloc(MAX_COPY + 1, 'a')), null, 'too large');
    assert.deepEqual(copyOf('/x/CLAUDE.md', Buffer.from('a\nb')), { lines: ['a', 'b'] });
  });

  it("tells Claude Code's own changes from any other", () => {
    const rows: Array<[what: string, key: string, before: unknown, after: unknown, own: boolean]> = [
      ['a model switch', `${config}/settings.json`, { model: 'a', hooks: {} }, { model: 'b', modelSettings: { b: { effortLevel: 'low' } }, hooks: {} }, true],
      ['a model switch in a repo', '/repo/.claude/settings.json', { model: 'a' }, { model: 'b' }, false],
      ['a model switch in settings.local.json', `${config}/settings.local.json`, { model: 'a' }, { model: 'b' }, false],
      ['another key in modelSettings', `${config}/settings.json`, { modelSettings: { a: { effortLevel: 'high' } } }, { modelSettings: { a: { effortLevel: 'low', extra: 1 } } }, false],
      ['a modelSettings that is not per model', `${config}/settings.json`, { model: 'a' }, { model: 'a', modelSettings: { x: 1 } }, false],
      ['an official update in its cache', installed, plugin(`${cache}/1.0.0`, '1.0.0').json, plugin(`${cache}/1.0.1`).json, true],
      ['an install path out of its cache', installed, plugin(`${cache}/1.0.0`, '1.0.0').json, plugin(`${cache}/../b/1.0.1`).json, false],
      ['an install path below a version', installed, plugin(`${cache}/1.0.0`, '1.0.0').json, plugin(`${cache}/1.0.1/x`).json, false],
    ];
    for (const [what, key, before, after, own] of rows) assert.equal(ownFileChange(key, config, { json: before }, { json: after }), own, what);
    assert.equal(ownFileChange(`${config}/CLAUDE.md`, config, { lines: ['a'] }, { lines: ['b'] }), false, 'a text is never its own');
    const skills = `${config}/skills/`;
    const [h1, h2, h3] = ['1'.repeat(32), '2'.repeat(32), '3'.repeat(32)];
    const folders: Array<[what: string, key: string, before: Record<string, string[]>, after: Record<string, string[]>, own: boolean]> = [
      ['the sync updates a skill it had', skills, { 'synced/b/x/SKILL.md': [h1], 'synced/b/manifest.json': [h1] }, { 'synced/b/x/SKILL.md': [h2], 'synced/b/x/ref.md': [h3], 'synced/b/manifest.json': [h2] }, true],
      ['a synced skill removed', skills, { 'synced/b/x/SKILL.md': [h1] }, {}, true],
      ['a new synced skill', skills, { 'synced/b/x/SKILL.md': [h1] }, { 'synced/b/x/SKILL.md': [h1], 'synced/b/y/SKILL.md': [h2] }, false],
      ['a new folder of the sync', skills, { 'synced/b/x/SKILL.md': [h1] }, { 'synced/b/x/SKILL.md': [h1], 'synced/c/manifest.json': [h2] }, false],
      ['a file right under synced/', skills, { 'synced/b/x/SKILL.md': [h1], 'synced/a.md': [h1] }, { 'synced/b/x/SKILL.md': [h1], 'synced/a.md': [h2] }, false],
      ['a folder right under synced/ that became a file', skills, { 'synced/a/x': [h1] }, { 'synced/a': [h2] }, false],
      ['a skill next to it', skills, { 'synced/b/x/SKILL.md': [h1] }, { 'synced/b/x/SKILL.md': [h2], 'mine/SKILL.md': [h3] }, false],
      ['the synced folder itself', skills, { synced: ['-> /a'] }, { synced: ['-> /b'] }, false],
      ['a link under synced/', skills, { 'synced/b/x/SKILL.md': [h1] }, { 'synced/b/x/SKILL.md': ['-> /elsewhere', h1] }, false],
      ['an unreadable entry under synced/', skills, { 'synced/b/x/SKILL.md': [h1] }, { 'synced/b/x/SKILL.md': ['unreadable EACCES'] }, false],
      ['another folder', `${config}/agents/`, { 'synced/a.md': [h1] }, { 'synced/a.md': [h2] }, false],
    ];
    for (const [what, key, before, after, own] of folders) assert.equal(ownFolderChange(key, config, before, after), own, what);
  });
});
