// What the exchange lamp says (public/exchange-lamp.js): pure functions, tested without a browser. The page
// that draws it is in test/e2e/exchange.spec.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { chipLamp, isSecurity, lampName, lampOf, securityWord } from '../public/exchange-lamp.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { lampLook, plural } from '../public/dom.js';

const quiet = { label: '0.76.0', rows: [] as string[], security: false, step: null, failed: null, reconnecting: false };

describe('the exchange lamp', () => {
  it('is Quiet, unlit, with the version and its word when there is nothing to do', () => {
    assert.deepEqual(lampOf(quiet), { kind: 'quiet', state: 'idle', text: 'v0.76.0', word: 'up to date', count: 0 });
    assert.equal(lampLook(chipLamp(lampOf(quiet).state)), 'quiet');
  });

  it('is quiet, with a count and its word, when something wants a look: an update alone, or several things: nothing must be done now', () => {
    assert.deepEqual(lampOf({ ...quiet, rows: ['update'] }), { kind: 'update', state: 'idle', text: 'v0.76.0', word: 'update', count: 1 });
    assert.deepEqual(lampOf({ ...quiet, rows: ['stale', 'app', 'update'] }), { kind: 'todo', state: 'idle', text: 'v0.76.0', word: 'to do', count: 3 });
    assert.equal(lampLook(chipLamp(lampOf({ ...quiet, rows: ['update'] }).state)), 'quiet', 'a plain update does not call');
    assert.equal(lampLook(chipLamp(lampOf({ ...quiet, rows: ['stale', 'app'] }).state)), 'quiet', 'nor does a to-do');
    assert.equal(lampOf({ ...quiet, rows: ['stale'] }).kind, 'todo', 'one row that is not the update is something to do');
  });

  it('is Working, gold and steady, and says the step while an update or restart is at work, with no count', () => {
    assert.deepEqual(lampOf({ ...quiet, rows: ['update'], step: 'Updating…' }), { kind: 'updating', state: 'busy', text: 'Updating…', word: '', count: 0 });
    assert.equal(lampLook('busy'), 'busy');
  });

  it('is Working too, and steady, and says Reconnecting… on a short miss of the server', () => {
    assert.deepEqual(lampOf({ ...quiet, reconnecting: true }), { kind: 'reconnecting', state: 'busy', text: 'Reconnecting…', word: '', count: 0 });
  });

  it('calls with its word when something failed, over everything else', () => {
    const failed = lampOf({ ...quiet, rows: ['page-error'], step: 'Updating…', reconnecting: true, security: true, failed: 'Page error' });
    assert.deepEqual(failed, { kind: 'failed', state: 'bad', text: 'Page error', word: '', count: 0 });
    assert.equal(lampLook(chipLamp(failed.state)), 'waiting');
  });

  it('calls with the word Security for a release marked security', () => {
    const lamp = lampOf({ ...quiet, rows: ['update'], security: true });
    assert.deepEqual(lamp, { kind: 'security', state: 'bad', text: 'Security', word: '', count: 1 });
    assert.equal(lampLook(chipLamp(lamp.state)), 'waiting');
  });

  it('has the three looks and no more: every state it gives is one of working, calling or quiet', () => {
    const inputs = [quiet, { ...quiet, rows: ['update'] }, { ...quiet, step: 'Updating…' }, { ...quiet, reconnecting: true }, { ...quiet, security: true, rows: ['update'] }, { ...quiet, failed: 'x' }];
    assert.deepEqual([...new Set(inputs.map((i) => lampLook(chipLamp(lampOf(i).state))))].sort(), ['busy', 'quiet', 'waiting']);
  });

  it('draws each state in its look and word: only security and a page error call; an update, a to-do and up to date are quiet; at work and reconnecting are working', () => {
    const rows: Array<[string, Parameters<typeof lampOf>[0], string, string]> = [
      ['up to date', quiet, 'quiet', 'up to date'],
      ['update', { ...quiet, rows: ['update'] }, 'quiet', 'update'],
      ['to do', { ...quiet, rows: ['stale', 'app'] }, 'quiet', 'to do'],
      ['security', { ...quiet, rows: ['update'], security: true }, 'waiting', 'Security'],
      ['page error', { ...quiet, failed: 'Page error' }, 'waiting', 'Page error'],
      ['updating', { ...quiet, step: 'Updating…' }, 'busy', 'Updating…'],
      ['reconnecting', { ...quiet, reconnecting: true }, 'busy', 'Reconnecting…'],
    ];
    for (const [name, input, look, word] of rows) {
      const lamp = lampOf(input);
      assert.equal(lampLook(chipLamp(lamp.state)), look, `${name}: the look`);
      assert.ok([lamp.word, lamp.text].includes(word), `${name}: its word "${word}" is what the chip says, saw ${JSON.stringify(lamp)}`);
    }
  });

  it('puts the update, the step and a reconnect in order: failed, at work, reconnecting, security, rows', () => {
    assert.equal(lampOf({ ...quiet, rows: ['update'], security: true, reconnecting: true, step: 'Restarting…' }).kind, 'updating');
    assert.equal(lampOf({ ...quiet, rows: ['update'], security: true, reconnecting: true }).kind, 'reconnecting');
    assert.equal(lampOf({ ...quiet, rows: ['update'], security: true }).kind, 'security');
  });

  it('names the button from what it shows, then the count in words, then what is behind it (WCAG 2.5.3)', () => {
    const lamp = lampOf({ ...quiet, rows: ['stale', 'app', 'update'] });
    assert.equal(lampName(lamp, 'Bulbboard v0.76.0 + 3.', plural), 'v0.76.0 to do 3. 3 things to look at. Bulbboard v0.76.0 + 3.');
    assert.ok(lampName(lamp, 'x', plural).startsWith(`${lamp.text} ${lamp.word} ${lamp.count}`), 'all the visible text, in the order it is drawn');
    assert.equal(lampName(lampOf({ ...quiet, rows: ['update'] }), 'x', plural), 'v0.76.0 update 1. 1 thing to look at. x');
    assert.equal(lampName(lampOf(quiet), 'x', plural), 'v0.76.0 up to date. x');
    assert.equal(lampName(lampOf({ ...quiet, failed: 'Page error' }), 'x', plural), 'Page error. x');
  });
});

describe('a release marked security', () => {
  // The server decides (Release.security, from the changelog sections of a clone or the manifest of a package install);
  // the lamp only reads the one word it was sent.
  it('is one the server marks yes', () => {
    assert.equal(isSecurity({ security: 'yes' }), true);
    assert.equal(securityWord({ security: 'yes' }), 'yes');
  });

  it('is not one it marks no or unknown, nor anything it does not understand, nor no release at all', () => {
    assert.equal(isSecurity({ security: 'no' }), false);
    assert.equal(isSecurity({ security: 'unknown' }), false);
    for (const odd of [true, 1, 'Yes', 'security', 'Security', 'yes ', null, undefined, {}, ['yes']]) {
      assert.equal(isSecurity({ security: odd }), false, JSON.stringify(odd));
      assert.equal(securityWord({ security: odd }), 'unknown', JSON.stringify(odd));
    }
    assert.equal(isSecurity({}), false);
    assert.equal(isSecurity(null), false);
    assert.equal(isSecurity(undefined), false);
  });

  it('does not read the changelog sections any more: the clone\'s rule lives on the server, in one place', () => {
    const notes = [{ version: '9.1.0', groups: [{ name: 'Security', items: ['Tighter checks.'] }] }];
    assert.equal(isSecurity({ security: 'no', notes }), false);
    assert.equal(isSecurity({ security: 'yes', notes: [] }), true);
  });
});
