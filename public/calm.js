// @ts-check
// Calm: while nobody looks at the page, its decorations stop. A hidden page (minimized, on another
// Space or tab, the app hidden with ⌘H) is calm at once; a page in the background, while the person
// works in another app, after CALM_AFTER_MS. styles.css stops the breathing and blinking under
// :root[data-calm]; the lamps keep their colours. Nothing here touches the DOM until initCalm runs.
//
// data-calm says why: "hidden" while the page is hidden, empty while it is only without focus. The
// status screen keeps its lamps moving in the second case (styles.css): while it shows, they are the
// only sign that Bulbboard is working, and in the Mac app the window can be in front while
// document.hasFocus() is false. A hidden page stops everything.

/** How long the window may be without focus before its decorations stop. */
export const CALM_AFTER_MS = 10_000;

/**
 * Starts watching. `onShown` runs each time a hidden page is shown again.
 * @param {{ onShown?: () => void }} [options]
 */
export function initCalm({ onShown } = {}) {
  const root = document.documentElement;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const update = () => {
    clearTimeout(timer);
    timer = undefined;
    // Shown again, or the focus moved away: the lamps breathe until the person has been away a while.
    if (document.hidden) root.dataset.calm = 'hidden';
    else delete root.dataset.calm;
    if (!document.hidden && !document.hasFocus()) {
      timer = setTimeout(() => {
        if (document.hidden || !document.hasFocus()) root.dataset.calm = '';
      }, CALM_AFTER_MS);
    }
  };
  document.addEventListener('visibilitychange', () => {
    update();
    if (!document.hidden) onShown?.();
  });
  window.addEventListener('focus', update);
  window.addEventListener('blur', update);
  update();
}
