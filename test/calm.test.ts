// When the page goes calm (public/calm.js), on node:test's mock clock: the page test checks what calm
// does to the lamps in Chrome, and this one when it comes, without waiting 10 real seconds for it.
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { CALM_AFTER_MS, initCalm } from '../public/calm.js';

/** The little of document and window that calm.js reads: hidden, hasFocus(), the dataset and the events. */
function fakePage() {
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    focused: true,
    hasFocus() {
      return this.focused;
    },
    documentElement: { dataset: {} as Record<string, string> },
  });
  const win = new EventTarget();
  const g = globalThis as unknown as { document?: unknown; window?: unknown };
  g.document = doc;
  g.window = win;
  const calm = () => doc.documentElement.dataset.calm;
  const blur = () => {
    doc.focused = false;
    win.dispatchEvent(new Event('blur'));
  };
  const focus = () => {
    doc.focused = true;
    win.dispatchEvent(new Event('focus'));
  };
  const hide = (hidden: boolean) => {
    doc.hidden = hidden;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  return { calm, blur, focus, hide };
}

describe('calm', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => {
    mock.timers.reset();
    const g = globalThis as unknown as { document?: unknown; window?: unknown };
    delete g.document;
    delete g.window;
  });

  it('comes CALM_AFTER_MS after the window lost focus, not before, and goes when it has it again', () => {
    const page = fakePage();
    initCalm();
    assert.equal(page.calm(), undefined, 'a page in front is not calm');
    page.blur();
    mock.timers.tick(CALM_AFTER_MS - 1);
    assert.equal(page.calm(), undefined, 'a moment in another app changes nothing');
    mock.timers.tick(1);
    assert.equal(page.calm(), '', 'calm, and not because the page is hidden');
    page.focus();
    assert.equal(page.calm(), undefined);
  });

  it('starts the wait again for each time away, so a short look back does not count', () => {
    const page = fakePage();
    initCalm();
    page.blur();
    mock.timers.tick(CALM_AFTER_MS - 1000);
    page.focus();
    page.blur();
    mock.timers.tick(CALM_AFTER_MS - 1);
    assert.equal(page.calm(), undefined, 'the first wait was cancelled');
    mock.timers.tick(1);
    assert.equal(page.calm(), '');
  });

  it('is calm at once while hidden, and shown again tells onShown', () => {
    const page = fakePage();
    let shown = 0;
    initCalm({ onShown: () => shown++ });
    page.hide(true);
    assert.equal(page.calm(), 'hidden');
    assert.equal(shown, 0);
    page.hide(false);
    assert.equal(page.calm(), undefined);
    assert.equal(shown, 1);
  });
});
