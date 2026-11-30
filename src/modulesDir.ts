import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * The node_modules folder an installed package sits in, found the way Node finds it for the file `from`
 * (a path, a file: URL or the string of one such as import.meta.url), or null when it cannot be found. The
 * server sends xterm to the page from there.
 * Not always <Bulbboard's folder>/node_modules: `npm install bulbboard` in a project puts the package and
 * what it needs side by side in the project's node_modules, one level up from the package's own folder.
 */
export function modulesDirOf(packageName: string, from: string | URL): string | null {
  const parts = packageName.split('/').length;
  try {
    // A string is a path, or the text of a file: URL (import.meta.url): that one is never read as a path, which
    // would join it to the current folder and find a different node_modules depending on where it was run.
    const url = typeof from === 'string' ? pathToFileURL(from.startsWith('file:') ? fileURLToPath(from) : from) : from;
    const manifest = createRequire(url).resolve(`${packageName}/package.json`);
    // <node_modules>/<name>/package.json, or <node_modules>/@scope/<name>/package.json.
    return path.resolve(path.dirname(manifest), ...Array<string>(parts).fill('..'));
  } catch {
    return null;
  }
}

/**
 * The node_modules a checkout at `projectRoot` uses, found the way Node finds it from there: in a git worktree,
 * which has none of its own, the main checkout's a few folders up. Found by @xterm/xterm, a dependency every
 * install has (a dev dependency would be missing after npm install --omit=dev). <projectRoot>/node_modules when
 * Node finds none.
 */
export function checkoutModulesDir(projectRoot: string): string {
  return modulesDirOf('@xterm/xterm', path.join(projectRoot, 'package.json')) ?? path.join(projectRoot, 'node_modules');
}

/**
 * Where the page's terminal files come from: xterm and its fit addon, each found the way Node finds it, each
 * falling back to <projectRoot>/node_modules. They are two packages and can sit in different node_modules
 * folders (a hoisted xterm with an addon-fit nested under bulbboard), so one folder is not assumed for both.
 */
export function xtermModuleDirs(from: string | URL, projectRoot: string): { xterm: string; fit: string } {
  const fallback = path.join(projectRoot, 'node_modules');
  return { xterm: modulesDirOf('@xterm/xterm', from) ?? fallback, fit: modulesDirOf('@xterm/addon-fit', from) ?? fallback };
}

/**
 * The terminal library's files the page loads, by their name under /vendor/, each in the folder of its own
 * package: xterm's from `dirs.xterm`, the fit addon's from `dirs.fit`. The one map of them: src/server.ts sends
 * them, scripts/build-demo.ts copies them into the demo, test/visual/harness.ts serves them to Playwright.
 */
export function vendorFiles(dirs: { xterm: string; fit: string }): Record<'xterm.mjs' | 'xterm.css' | 'addon-fit.mjs', string> {
  return {
    'xterm.mjs': path.join(dirs.xterm, '@xterm', 'xterm', 'lib', 'xterm.mjs'),
    'xterm.css': path.join(dirs.xterm, '@xterm', 'xterm', 'css', 'xterm.css'),
    'addon-fit.mjs': path.join(dirs.fit, '@xterm', 'addon-fit', 'lib', 'addon-fit.mjs'),
  };
}

/** The licenses of the two packages, by the name the demo gives them under vendor/. */
export function vendorLicenses(dirs: { xterm: string; fit: string }): Record<'xterm-LICENSE.txt' | 'addon-fit-LICENSE.txt', string> {
  return {
    'xterm-LICENSE.txt': path.join(dirs.xterm, '@xterm', 'xterm', 'LICENSE'),
    'addon-fit-LICENSE.txt': path.join(dirs.fit, '@xterm', 'addon-fit', 'LICENSE'),
  };
}
