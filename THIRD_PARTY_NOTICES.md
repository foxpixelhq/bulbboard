# Third-party notices

Bulbboard itself is under the [MIT licence](LICENSE). It uses the packages and the font below. Each
keeps its own licence and copyright; the full texts are in the package's folder in `node_modules/` after
`npm install`, and, for the demo, next to the files it ships (below).

## Runtime dependencies

| Package | Version | Licence | Used for |
| --- | --- | --- | --- |
| [@xterm/xterm](https://github.com/xtermjs/xterm.js) | 6.0.0 | MIT | the terminals in the page |
| [@xterm/addon-fit](https://github.com/xtermjs/xterm.js) | 0.11.0 | MIT | fitting a terminal to its tab |
| [@xterm/headless](https://github.com/xtermjs/xterm.js) | 6.0.0 | MIT | reading a session's screen on the server |
| [node-pty](https://github.com/microsoft/node-pty) | 1.1.0 | MIT | the terminals Bulbboard starts |
| [node-addon-api](https://github.com/nodejs/node-addon-api) | 7.1.1 | MIT | node-pty's dependency (native build) |
| [ws](https://github.com/websockets/ws) | 8.23.1 | MIT | the terminal sockets |

Versions are the ones pinned in `package.json` and `package-lock.json`; `node-addon-api` comes in
through node-pty. Packages used only to develop and test Bulbboard (listed under `devDependencies`)
are not shipped.

## Font

**Archivo**, copyright 2020 The Archivo Project Authors
([Omnibus-Type/Archivo](https://github.com/Omnibus-Type/Archivo)), under the SIL Open Font License 1.1.
The files are `public/archivo-latin.woff2` and `public/archivo-latin-ext.woff2`; the licence text is in
[public/archivo-OFL.txt](public/archivo-OFL.txt).

## Map data

The outline of the land behind the status screen's exchange (`public/world.js`) is made from
[Natural Earth](https://www.naturalearthdata.com)'s 1:50m land polygons, which are in the public domain
([terms of use](https://www.naturalearthdata.com/about/terms-of-use/)); `scripts/world-outline.ts`
simplifies and cuts them to the map. No attribution is required; this note says where it comes from. A test
(`test/exchange.test.ts`) keeps the lines off Russia's land with an outline of the country,
`test/fixtures/russia-outline.json`, made by `scripts/russia-outline.ts` from Natural Earth's 1:10m admin-0
countries in its Ukrainian point of view (Crimea is part of Ukraine and not in the outline), under the same terms; it is not shipped with the app.

## Ported code

The patterns in `src/scrub.ts`, which take secrets out of what sessions wrote, are ported from the
sanitizer of [ai-memory](https://github.com/akitaonrails/ai-memory)
(`crates/ai-memory-core/src/sanitize.rs`, commit `0a05a18`), rewritten from Rust regexes to JavaScript
with changes noted at the top of that file. ai-memory's licence:

> MIT License
>
> Copyright (c) 2026 Fabio Akita
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

## The demo build

`npm run demo` copies xterm.js and its fit addon into `dist/demo/vendor/` for the demo site, together
with their licence files (`xterm-LICENSE.txt`, `addon-fit-LICENSE.txt`) and the `@license` headers in the
code itself.
