// The page's section registry (public/sections.js): one list of the sections the page shows (Repos,
// Tasks, Inbox, Activity, Health, and any other code adds), each with its address, name, key, badge,
// how it draws and the module it comes from. Run in Node: the registry touches no DOM.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { ALIASES, askedRoute, createSections } from '../public/sections.js';

interface Section {
  id: string;
  name: string;
  key: string | null;
  badge: 'count' | 'dot' | null;
  order: number;
  module: string | null;
  count: (state: unknown) => unknown;
  render: (el: unknown, state: unknown) => void;
}
interface Registry {
  register(section: Partial<Section>): () => void;
  list(): Section[];
  get(id: string): Section | null;
  byKey(key: string): Section | null;
  route(hash: string, search?: string, demo?: boolean): string | null;
  subscribe(listener: () => void): () => void;
}
const make = createSections as () => Registry;
const asked = askedRoute as (hash: string, search?: string, demo?: boolean) => string | null;

const render = () => {};
const section = (id: string, extra: Partial<Section> = {}): Partial<Section> => ({ id, name: id[0]!.toUpperCase() + id.slice(1), render, ...extra });

describe('the section registry', () => {
  it('lists sections by their order, then in the order they came', () => {
    const r = make();
    r.register(section('health', { order: 50 }));
    r.register(section('repos', { order: 10 }));
    r.register(section('agents'));
    r.register(section('tasks', { order: 20 }));
    r.register(section('notes', { module: 'notes' }));
    assert.deepEqual(r.list().map((s) => s.id), ['repos', 'tasks', 'health', 'agents', 'notes']);
  });

  it('fills in what a section leaves out: no key, no badge, no module, order 100, no count', () => {
    const r = make();
    r.register(section('agents'));
    const s = r.get('agents')!;
    assert.equal(s.name, 'Agents');
    assert.equal(s.key, null);
    assert.equal(s.badge, null);
    assert.equal(s.module, null);
    assert.equal(s.order, 100);
    assert.equal(s.count({}), null);
    assert.equal(Object.isFrozen(s), true, 'a section cannot be changed behind the registry');
  });

  it('finds a section by id and by its key', () => {
    const r = make();
    r.register(section('repos', { key: '1' }));
    r.register(section('tasks', { key: '5' }));
    assert.equal(r.get('tasks')?.name, 'Tasks');
    assert.equal(r.byKey('5')?.id, 'tasks');
    assert.equal(r.byKey('9'), null);
    assert.equal(r.get('nope'), null);
  });

  it('refuses a section it could not show or route to', () => {
    const r = make();
    r.register(section('repos', { key: '1' }));
    const refused = (extra: Partial<Section>, why: RegExp) => assert.throws(() => r.register({ ...section('x'), ...extra }), why);
    refused({ id: 'repos' }, /already/);
    refused({ id: 'board' }, /kept/);
    refused({ id: 'Bad Id' }, /id/);
    refused({ id: 'terminal' }, /kept/);
    refused({ id: 'setup' }, /kept/);
    refused({ id: 'token' }, /kept/);
    refused({ name: '' }, /name/);
    refused({ key: '1' }, /key 1 .*repos/);
    refused({ key: 'ab' }, /key/);
    refused({ badge: 'star' as never }, /badge/);
    refused({ render: undefined }, /render/);
    refused({ count: 3 as never }, /count/);
    refused({ order: Number.NaN }, /order/);
    refused({ module: '' }, /module/);
    assert.deepEqual(r.list().map((s) => s.id), ['repos'], 'nothing refused was kept');
  });

  it('takes a section out again, and tells its listeners each time the list changes', () => {
    const r = make();
    let told = 0;
    const stop = r.subscribe(() => told++);
    const remove = r.register(section('agents', { key: 'a' }));
    assert.equal(told, 1);
    remove();
    assert.equal(r.get('agents'), null);
    assert.equal(r.byKey('a'), null);
    assert.equal(told, 2);
    remove();
    assert.equal(told, 2, 'a second remove changes nothing');
    stop();
    r.register(section('agents'));
    assert.equal(told, 2, 'an unsubscribed listener hears nothing');
  });

  it('routes #/id to a section it has, and nothing else', () => {
    const r = make();
    r.register(section('tasks'));
    assert.equal(r.route('#/tasks'), 'tasks');
    assert.equal(r.route('#/tasks&token=abc'), 'tasks');
    assert.equal(r.route('#/agents'), null, 'not registered (yet)');
    r.register(section('agents'));
    assert.equal(r.route('#/agents'), 'agents', 'a section added later routes too');
    assert.equal(r.route(''), null);
    assert.equal(r.route('#token=abc'), null);
  });

  it('takes an old address for the section it became: #/board, and ?view=board in the demo, are Repos', () => {
    assert.deepEqual({ ...ALIASES }, { board: 'repos' });
    assert.equal(asked('#/board'), 'repos');
    assert.equal(asked('#/board&token=x'), 'repos');
    assert.equal(asked('', '?view=board', true), 'repos');
    const r = make();
    r.register(section('repos'));
    assert.equal(r.route('#/board'), 'repos');
  });

  it('reads the asked address from the hash, and from ?view= only in the demo', () => {
    assert.equal(asked('#/inbox'), 'inbox');
    assert.equal(asked('#/terminal&token=x'), 'terminal');
    assert.equal(asked('', '?view=tasks', true), 'tasks');
    assert.equal(asked('', '?view=tasks', false), null);
    assert.equal(asked('#/health', '?view=tasks', true), 'health', 'the hash wins');
    assert.equal(asked('#token=abc'), null);
  });
});
