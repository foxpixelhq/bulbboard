// Which files of the page and the command line tsc checks. npm run typecheck runs bin/tsconfig.json and
// tsconfig.page.json, which take a JavaScript file only when it starts with // @ts-check. A new file is
// checked from the start; the ones not checked yet are listed here (NOT_YET).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const NOT_YET = ['public/app.js'];

const root = new URL('..', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, root), 'utf8');
const files = [
  ...readdirSync(new URL('bin/', root)).filter((name) => name.endsWith('.mjs')).map((name) => `bin/${name}`),
  ...readdirSync(new URL('public/', root)).filter((name) => name.endsWith('.js')).map((name) => `public/${name}`),
];
/** The marker opens the file, after the #! line of a script. */
const checked = (file: string) => /^(#![^\n]*\n)?\/\/ @ts-check\n/.test(read(file));

describe('the page and the command line under tsc', () => {
  it('checks every file but the ones planned', () => {
    assert.deepEqual(files.filter((file) => !checked(file)).sort(), NOT_YET);
  });

  it('runs tsc over both in npm run typecheck', () => {
    const script: string = JSON.parse(read('package.json')).scripts.typecheck;
    assert.match(script, /tsc --noEmit -p bin( |$)/);
    assert.match(script, /tsc --noEmit -p tsconfig\.page\.json( |$)/);
  });
});
