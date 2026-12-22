// The action table src/main.ts serves is put together from the groups in src/actions/ (index.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionContext } from '../src/actions/context.ts';
import { readFileSync, readdirSync } from 'node:fs';
import { GROUPS, actionTable } from '../src/actions/index.ts';
import type { Action } from '../src/server.ts';

// A group takes what it uses from the context only when an action runs, so none is needed to list them.
const ctx = {} as ActionContext;
const action = (pageOnly?: string): Action => ({ pageOnly, run: async () => ({ status: 200, body: {} }) });

describe('actionTable', () => {
  it('holds every group’s actions, each under its own name', () => {
    const table = actionTable(ctx);
    const expected = GROUPS.flatMap((group) => Object.keys(group(ctx)));
    // Nothing lost and nothing doubled: the table is exactly what the groups register, names all different.
    assert.equal(new Set(expected).size, expected.length);
    assert.deepEqual(Object.keys(table).sort(), [...expected].sort());
    for (const group of GROUPS) {
      const own = group(ctx);
      assert.ok(Object.keys(own).length > 0, 'a group with no actions');
      for (const [name, action] of Object.entries(own)) assert.equal(table[name]?.pageOnly, action.pageOnly, `${name} is missing from the table or changed on the way`);
    }
  });

  it('holds the module actions, each for the page only: approving a module and allowing it an address (docs/modules.md)', () => {
    const table = actionTable(ctx);
    for (const name of ['modules.approve', 'modules.connect']) assert.ok(table[name]?.pageOnly, `${name} is in the table, for the page only`);
    // A module's own verbs (<id>.<verb>) are not in this table: the server asks src/hooks.ts after it (test/module-hooks.test.ts).
  });

  it('gives each of the cleanup’s two OKs only its own, the archive’s with what its card showed', async () => {
    const reached: unknown[] = [];
    const cleanup = {
      confirm: async () => (reached.push('sessions'), { ok: true, message: 'ok' }),
      confirmArchive: async (shown: unknown) => (reached.push(shown), { ok: true, message: 'ok' }),
    };
    const table = actionTable({ cleanup } as unknown as ActionContext);
    const press = (name: string, body: Record<string, unknown>) => table[name]!.run(body, { kind: 'page' } as never);
    await press('cleanup.confirm', {});
    await press('cleanup.confirmArchive', { folders: 3, bytes: 5 });
    // A page from before the card sent its amounts gives no OK.
    await press('cleanup.confirmArchive', {});
    assert.deepEqual(reached, ['sessions', { folders: 3, bytes: 5 }]);
  });

  it('lists every group in src/actions/ in the table, so a new group cannot be left out', async () => {
    const dir = new URL('../src/actions/', import.meta.url);
    const listed = new Set<unknown>(GROUPS);
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.ts') || file === 'index.ts') continue;
      const mod = (await import(new URL(file, dir).href)) as Record<string, unknown>;
      for (const [key, value] of Object.entries(mod)) {
        if (/Actions$/.test(key) && typeof value === 'function') assert.ok(listed.has(value), `${file} exports ${key}, which is not in GROUPS`);
      }
    }
  });

  it('has no action and no route that starts the restart onto a newer build: only the server’s own look at the disk does (docs/security-model.md)', () => {
    // Restart to update is for the page only; the restart by itself must not become a way round that for a session.
    const src = new URL('../src/', import.meta.url);
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && f !== 'updates.ts');
    // A call, not a mention: comments name it too.
    const callers = files.filter((f) => /restartOntoNewer\s*\(/.test(readFileSync(new URL(f, src), 'utf8')));
    assert.deepEqual(callers, [], 'no action, route, hook or module server reaches it');
    // Past that, the one way in is what BuildWatch calls after its own look (onBuildChecked); test/updates.test.ts drives it from a real watch.
    const users = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && /onBuildChecked\s*\(/.test(readFileSync(new URL(f, src), 'utf8')));
    assert.deepEqual(users, ['main.ts'], 'only src/main.ts calls it, for BuildWatch');
    const main = readFileSync(new URL('main.ts', src), 'utf8');
    assert.deepEqual([...main.matchAll(/^.*onBuildChecked\s*\(.*$/gm)].map((m) => m[0].trim()), ['onChecked: onBuildChecked(() => updater),'], 'src/main.ts hands it to BuildWatch alone');
  });

  it('refuses two groups that name an action the same, instead of one quietly replacing the other', () => {
    const first = () => ({ 'sessions.stop': action() });
    const second = () => ({ 'sessions.stop': action('stop sessions') });
    assert.throws(() => actionTable(ctx, [first, second]), /Two actions are called sessions\.stop\./);
  });
});
