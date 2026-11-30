// The names in one place (src/brand.ts) and their copies in bin/bulbboard.mjs, bin/statusline.mjs and
// mac/Bulbboard.swift: the same values, and the same data folder for the same folders on disk. Every
// home here is a scratch folder; nothing reads or writes the real ~/.config or ~/.claude.
import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';
import {
  BACKUP_SUFFIX,
  BUNDLE_ID,
  CLI,
  CLI_FILE,
  CONFIG_DIR,
  ENV_PREFIX,
  LAUNCH_AGENT_LABEL,
  NAME,
  REPO_URL,
  UNIT,
  chooseAppDir,
  envSource,
  envVar,
  expandHomeIn,
} from '../src/brand.ts';
import { ANCHOR_HOOK } from '../src/checkup.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import * as pageBrand from '../public/brand.js';
import { appPaths, appPathsIn } from '../src/paths.ts';
import { scratch } from './helpers.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

describe('brand: the values', () => {
  it('are the one name', () => {
    assert.deepEqual(
      { NAME, CLI, CLI_FILE, CONFIG_DIR, ENV_PREFIX, LAUNCH_AGENT_LABEL, UNIT, BUNDLE_ID, BACKUP_SUFFIX, REPO_URL },
      {
        NAME: 'Bulbboard',
        CLI: 'bulbboard',
        CLI_FILE: 'bulbboard.mjs',
        CONFIG_DIR: 'bulbboard',
        ENV_PREFIX: 'BULBBOARD_',
        LAUNCH_AGENT_LABEL: 'com.bulbboard.server',
        UNIT: 'bulbboard.service',
        BUNDLE_ID: 'com.bulbboard.app',
        BACKUP_SUFFIX: '.before-bulbboard',
        REPO_URL: 'https://github.com/foxpixelhq/bulbboard',
      },
    );
  });
});

describe('brand: envVar', () => {
  it('reads BULBBOARD_<name>; empty is not set', () => {
    assert.equal(envVar({ BULBBOARD_PORT: '1' }, 'PORT'), '1');
    assert.equal(envVar({ BULBBOARD_PORT: '' }, 'PORT'), undefined);
    assert.equal(envVar({}, 'PORT'), undefined);
    assert.deepEqual(envSource({ BULBBOARD_TOKEN: 't' }, 'TOKEN'), { name: 'BULBBOARD_TOKEN', value: 't' });
  });

  it('reads no other prefix', () => {
    assert.equal(envVar({ OTHER_PORT: '2', PORT: '3' }, 'PORT'), undefined);
    assert.equal(envSource({ OTHER_TOKEN: 't' }, 'TOKEN'), null);
  });
});

/** A data-folder layout in a scratch home: which folders exist and which variables are set. */
interface Layout {
  name: string;
  env: Record<string, string>;
  folders: string[];
  /** The folder chosen (relative to home) and where it came from (AppDirSource). */
  chosen: [string, 'env' | 'existing' | 'new'];
}

const LAYOUTS: Layout[] = [
  {
    name: 'BULBBOARD_HOME set (and ~/.config/bulbboard there)',
    env: { BULBBOARD_HOME: '~/custom-b' },
    folders: ['custom-b', '.config/bulbboard'],
    chosen: ['custom-b', 'env'],
  },
  {
    name: 'only ~/.config/bulbboard there',
    env: {},
    folders: ['.config/bulbboard'],
    chosen: ['.config/bulbboard', 'existing'],
  },
  {
    name: 'no data folder yet',
    env: {},
    folders: [],
    chosen: ['.config/bulbboard', 'new'],
  },
];

let base = '';
before(() => {
  base = scratch(null, 'brand');
});

/** A new scratch home with the layout's folders. */
function homeFor(layout: Layout, tag: string): string {
  const home = path.join(base, `${tag}-${LAYOUTS.indexOf(layout)}`);
  mkdirSync(home, { recursive: true });
  for (const folder of layout.folders) mkdirSync(path.join(home, folder), { recursive: true });
  return home;
}

describe('brand: chooseAppDir, the data folder', () => {
  for (const layout of LAYOUTS) {
    it(`${layout.name}: ${layout.chosen[0]} (${layout.chosen[1]})`, () => {
      const home = homeFor(layout, 'src');
      assert.deepEqual(chooseAppDir({ env: layout.env, home }), { dir: path.join(home, layout.chosen[0]), source: layout.chosen[1] });
    });
  }

  it('reads ~ and ~/ against the home it is given, and anything else against the working folder', () => {
    assert.equal(expandHomeIn('/h/ada', '~'), '/h/ada');
    assert.equal(expandHomeIn('/h/ada', '~/sb'), '/h/ada/sb');
    assert.equal(expandHomeIn('/h/ada', '~bob/sb'), path.resolve('~bob/sb'), '~name is not a home folder');
    assert.equal(expandHomeIn('/h/ada', 'rel/sb'), path.resolve('rel/sb'));
    assert.equal(chooseAppDir({ env: { BULBBOARD_HOME: '~' }, home: '/h/ada' }).dir, '/h/ada');
  });
});

/** bin/<file>'s brand block, run on its own: its values and functions. */
function binBrand(file: string) {
  const text = read(file);
  const start = text.indexOf('// Brand: the names and the data folder');
  const end = text.indexOf('// End of brand.');
  assert.ok(start > 0 && end > start, `${file} has the brand block`);
  const block = text.slice(start, end + '// End of brand.'.length);
  const exported = vm.runInNewContext(`${block}\n({ BRAND, envSource, chooseAppDir })`, { path }) as {
    BRAND: { name: string; cli: string; configDir: string; envPrefix: string };
    envSource: (env: object, name: string) => { name: string; value: string } | null;
    chooseAppDir: (env: object, home: string, exists: (d: string) => boolean) => { dir: string; source: string };
  };
  return { block, ...exported };
}

describe('brand: the copies in bin/', () => {
  it('bulbboard.mjs and statusline.mjs carry the same block', () => {
    assert.equal(binBrand('bin/bulbboard.mjs').block, binBrand('bin/statusline.mjs').block);
  });

  it('with the values of src/brand.ts', () => {
    const bin = binBrand('bin/bulbboard.mjs');
    assert.deepEqual({ ...bin.BRAND }, { name: NAME, cli: CLI, configDir: CONFIG_DIR, envPrefix: ENV_PREFIX });
    assert.deepEqual({ ...bin.envSource({ BULBBOARD_PORT: '1', OTHER_PORT: '2' }, 'PORT') }, { ...envSource({ BULBBOARD_PORT: '1', OTHER_PORT: '2' }, 'PORT') });
    assert.equal(bin.envSource({ OTHER_PORT: '2' }, 'PORT'), null, 'no other prefix');
  });

  it('and the same choice of folder for every layout', () => {
    const bin = binBrand('bin/statusline.mjs');
    for (const layout of LAYOUTS) {
      const home = homeFor(layout, 'bin');
      assert.deepEqual({ ...bin.chooseAppDir(layout.env, home, existsSync) }, { dir: path.join(home, layout.chosen[0]), source: layout.chosen[1] }, layout.name);
    }
  });
});

/** env for a child process: HOME and PATH only, so no variable of the machine running the tests counts. */
const cleanEnv = (home: string, extra: Record<string, string> = {}) => ({ HOME: home, PATH: '/usr/bin:/bin', ...extra });

describe('brand: the CLI and the status line use the block', () => {
  const token = 'a'.repeat(40);
  const reading = JSON.stringify({ session_id: 'brand-1', rate_limits: { five_hour: { used_percentage: 5, resets_at: 2_000_000_000 } } });

  for (const layout of LAYOUTS) {
    it(`${layout.name}: bulbboard url reads the token there, the status line writes there`, () => {
      const home = homeFor(layout, 'run');
      const dir = path.join(home, layout.chosen[0]);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'token'), token);
      const env = cleanEnv(home, layout.env);
      const url = execFileSync(process.execPath, [path.join(ROOT, 'bin', 'bulbboard.mjs'), 'url'], { env }).toString();
      assert.match(url, new RegExp(`#token=${token}\\n$`));
      execFileSync(process.execPath, [path.join(ROOT, 'bin', 'statusline.mjs')], { env, input: reading });
      assert.ok(existsSync(path.join(dir, 'limits', 'brand-1.json')), `the reading is in ${dir}/limits`);
    });
  }
});

const run = promisify(execFile);
const swiftc = ['/usr/bin/swiftc', '/usr/local/bin/swiftc'].find((p) => existsSync(p)) ?? null;
/** swiftc leaves TemporaryDirectory.* in TMPDIR; it gets a folder of its own, removed with the scratch folder. */
const swiftcEnv = () => {
  const tmp = path.join(base, 'swiftc-tmp');
  mkdirSync(tmp, { recursive: true });
  return { ...process.env, TMPDIR: tmp };
};

describe('brand: the copy in the Mac app', () => {
  const swift = read('mac/Bulbboard.swift');
  const value = (name: string) => new RegExp(`^let ${name} = (.+)$`, 'm').exec(swift)?.[1];

  it('has the values of src/brand.ts', () => {
    assert.equal(value('brandName'), JSON.stringify(NAME));
    assert.equal(value('brandConfigDir'), JSON.stringify(CONFIG_DIR));
    assert.equal(value('envPrefix'), JSON.stringify(ENV_PREFIX));
    assert.equal(value('launchAgentLabel'), JSON.stringify(LAUNCH_AGENT_LABEL));
    assert.ok(!/environment\["BULBBOARD_/.test(swift), 'every variable goes through envValue');
    assert.ok(/func loginItemPid\(\) async -> \(service: String, pid: Int32\)\? \{\n\s+let service = "gui\/\\\(getuid\(\)\)\/\\\(launchAgentLabel\)"/.test(swift), 'launchd is asked for the label of src/platform/darwin.ts');
  });

  it('the bundle id has one source, src/brand.ts: mac/build-app.sh reads it from there', () => {
    // What the script writes into Info.plist is in test/mac-app.test.ts.
    assert.ok(!read('mac/build-app.sh').includes(BUNDLE_ID), `mac/build-app.sh takes ${BUNDLE_ID} from src/brand.ts`);
  });

  // The typecheck of the whole file is a step of the release gate and of CI (docs/updates.md; test/serve-verb.test.ts
  // keeps it there), not of every test run; the block below is compiled and run.

  describe('chooses the same folder for every layout', { skip: swiftc ? false : 'no swiftc here' }, () => {
    let binary = '';
    before(async () => {
      const start = swift.indexOf('// Brand: begin.');
      const end = swift.indexOf('// Brand: end.');
      assert.ok(start > 0 && end > start, 'mac/Bulbboard.swift has the brand block');
      const dir = path.join(base, 'swift');
      mkdirSync(dir, { recursive: true });
      // The block as it is, and a main that prints the choice for the env and home it is given.
      writeFileSync(
        path.join(dir, 'main.swift'),
        `import Foundation\n${swift.slice(start, end)}\n` +
          'let a = CommandLine.arguments\n' +
          'let env = (try! JSONSerialization.jsonObject(with: Data(a[1].utf8))) as! [String: String]\n' +
          'let home = URL(fileURLWithPath: a[2])\n' +
          'let exists: (URL) -> Bool = { FileManager.default.fileExists(atPath: $0.path) }\n' +
          'let chosen = chooseAppDirectory(env: env, home: home, exists: exists)\n' +
          'print("\\(chosen.source) \\(chosen.url.path)")\n',
      );
      binary = path.join(dir, 'choose');
      await run(swiftc!, ['-o', binary, path.join(dir, 'main.swift')], { timeout: 120_000, env: swiftcEnv() });
    });

    for (const layout of LAYOUTS) {
      it(layout.name, async () => {
        const home = homeFor(layout, 'swift');
        const asked = (await run(binary, [JSON.stringify(layout.env), home], { env: cleanEnv(home) })).stdout.trim();
        assert.equal(asked, `${layout.chosen[1]} ${path.join(home, layout.chosen[0])}`);
      });
    }
  });
});

describe('brand: the copy for the page', () => {
  it('public/brand.js has the names of src/brand.ts', () => {
    assert.equal(pageBrand.CLI, CLI);
    assert.equal(pageBrand.APP_HANDLER, `${CLI}App`);
    assert.equal(pageBrand.APP_INTENT, `${CLI}Intent`);
    assert.equal(pageBrand.REPO_URL, REPO_URL, 'the page builds its docs links from the one repo address');
  });
});

describe('brand: the command in messages', () => {
  it('messages name the command through CLI', () => {
    assert.ok(ANCHOR_HOOK.includes(`${CLI} anchor --hook`));
    assert.ok(read('src/main.ts').includes('`${CLI} url prints the link'));
  });
});

describe('brand: the server chooses its data folder once', () => {
  it('main.ts chooses it at start and builds every path from the same choice', () => {
    const main = read('src/main.ts');
    assert.equal(main.match(/appDirChoice\(/g)?.length, 1, 'one choice');
    assert.match(main, /const dataDir = appDirChoice\(\);\nconst paths = appPathsIn\(dataDir\.dir\);/);
    assert.doesNotMatch(main, /\bappPaths\(/, 'no second choice through appPaths()');
  });

  it('appPathsIn builds every path in the folder it is given', () => {
    const dir = path.join(base, 'paths-in');
    const paths = appPathsIn(dir);
    assert.equal(paths.dir, dir);
    for (const [key, value] of Object.entries(paths)) assert.ok(value === dir || value.startsWith(`${dir}${path.sep}`), key);
    assert.deepEqual(appPaths({ BULBBOARD_HOME: dir }), paths);
  });
});
