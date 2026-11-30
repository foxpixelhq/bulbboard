// What the two lamp-clip specs (test/e2e/lamps.spec.ts, which the mutation check runs, and test/visual/lamp-clip.spec.ts, at
// more widths and with reduced motion) measure in the page: no lamp is cut by a box that clips on its way up the page.
// It runs in the page (page.evaluate), so it uses nothing from this file but its own body.

/** What `cutLamps` found: the lamps it looked at, and a line for each one cut by a clipping ancestor. */
export interface CutLamps {
  looked: number;
  found: string[];
}

/**
 * Every visible lamp, its ring band included, must lie inside the padding box of each ancestor that clips (overflow other
 * than visible). The band is --ring all round the lamp's box and is no part of its layout, so it is added here. The terminal
 * tabs are a strip that scrolls on purpose: a tab scrolled partly out of view is no cut lamp.
 */
export function cutLamps(): CutLamps {
  const found: string[] = [];
  let looked = 0;
  for (const lamp of document.querySelectorAll<HTMLElement>('.lamp')) {
    const box = lamp.getBoundingClientRect();
    if (box.width === 0 || lamp.closest('details:not([open]) > :not(summary), #console-tabs')) continue;
    looked++;
    const ring = Number.parseFloat(getComputedStyle(lamp).getPropertyValue('--ring')) || 0;
    for (let el = lamp.parentElement; el && el !== document.documentElement; el = el.parentElement) {
      const css = getComputedStyle(el);
      if (css.overflowX === 'visible' && css.overflowY === 'visible') continue;
      const r = el.getBoundingClientRect();
      const [l, t, rt, b] = [r.left + el.clientLeft, r.top + el.clientTop, r.left + el.clientLeft + el.clientWidth, r.top + el.clientTop + el.clientHeight];
      const sides: string[] = [];
      if (css.overflowX !== 'visible') {
        if (box.left - ring < l - 0.01) sides.push('left');
        if (box.right + ring > rt + 0.01) sides.push('right');
      }
      if (css.overflowY !== 'visible') {
        if (box.top - ring < t - 0.01) sides.push('top');
        if (box.bottom + ring > b + 0.01) sides.push('bottom');
      }
      if (sides.length) found.push(`${lamp.dataset.state ?? 'off'} lamp in ${lamp.parentElement?.tagName.toLowerCase()} cut on ${sides.join('+')} by ${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : `.${[...el.classList].join('.')}`}`);
    }
  }
  return { looked, found };
}
