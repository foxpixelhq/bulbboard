# Writing a module

A module is code of your own that plugs into Bulbboard. It can have two parts: a **page part** that
runs in the Bulbboard page (sections, one line in the Now strip, one group in the ⌘K palette, fields
on tasks) and a **server part** that runs in the Bulbboard server (actions and CLI verbs, pollers,
its own part of the state, Calls-for-you items, a section in the orchestrator's brief). Bulbboard itself
ships no module, and with none installed everything is exactly as it is without this feature.

## Design in short

**The module API.** A module is a folder in `~/.config/bulbboard/modules/<id>/` with `module.json`
and up to two ES module files: `main` (the page part, required) and `server` (the server part,
optional). Each file's default export is a setup function that gets one object to plug in with. That
object is the setup function's argument, not a global (there is no `window.bulbboard`). The page part's
object is described under [module.js](#modulejs), the server part's under
[server.js](#serverjs). Everything a module adds carries its id: its actions are `<id>.<verb>`, its
CLI verbs `bulbboard <id> <verb>`, its pollers `<id>.<name>`, its state `state.modules.<id>`.

**The trust model.**
- A module's code runs only after you approved it in Settings › Modules, and again after each change
  to its manifest or to either code file. Only the page can approve, never a session through the CLI.
- The page part runs with the page's rights. The server part runs inside the Bulbboard server, as
  you, with Node's full rights: it could read your files and open connections on its own. Both are
  code you chose to trust, so approve only code you know.
- A module that talks to a server of its own (a team server, say) does it **through the Bulbboard
  server**, never from the page: the page keeps `connect-src 'self'`. The module names its server's
  addresses in `module.json` (`connect`), you allow each address in Settings › Modules, and the
  Bulbboard server relays a request only to an allowed address: https only, no address on your own
  machine or network (checked after the name is looked up, and the connection goes to the address
  that was checked), no redirect off the list, at most 1 MB back and 10 seconds per call. Your
  consent is kept by the server, in `module-approvals.json`, not in the page. Each call is logged
  (time, module, method, address, path, status, size), never its query, headers or content.
- Only the page may relay: a session, or the CLI, is refused. An action of a module that a session
  calls gets a `fetch` that refuses too; pollers, which run on their own, may relay.
- `BULBBOARD_MODULES=off` starts the server with no module at all, page part or server part.

**What the open core gives.** Generic places only: the page slots, action groups, pollers registered
at run time instead of a fixed list, generic Calls-for-you items, `bulbboard <module> <verb>`, a section
in the orchestrator's brief, a small JSON store per module, and the relay with its allowlist.

**What it does not give.** No feature of any particular product, no team features, no licence checks,
no code from the network: a module is only ever read from your own folder. No module can replace a
core action or command, reach another module's actions or state, change the page's
Content-Security-Policy, or relay to an address you did not allow.


## What a module can do

**A module runs in the page with the page's rights.** It can do whatever the page can: read
everything the page shows, start and stop sessions, answer for you, page-only actions included. **Its
server part runs in the Bulbboard server with your rights**: it can do whatever a program of yours
can.

Any program or session running as you that can write a file in `~/.config/bulbboard/modules` can put
code there. So a module runs only after you approve it in Settings › Modules, and again after each
change to its `module.json`, its code or its server part. Approve only code you know.

## Where modules live

Each module is a folder of its own:

```
~/.config/bulbboard/modules/<id>/
  module.json   the manifest
  module.js     the code: one ES module file
```

(`$BULBBOARD_HOME/modules/<id>/` when `BULBBOARD_HOME` is set.)

Bulbboard loads modules only from this folder. Nothing comes from the network, and nothing is read
from a repo. The server checks every folder and file before it sends the code:

- the modules folder and every folder above it, up to your home folder (up to `/` when the modules
  folder is outside it), are real folders, not links, belong to you (above the modules folder, root's
  count too), and are writable by no one else;
- each module folder, `module.json` and the code file belong to you, are writable by no one else, and
  are not links (a link could point into a repo, which anyone with a pull request can write);
- "writable by no one else" means no group or other write bit (`chmod go-w`) and, on macOS, no ACL entry
  that lets anyone but you write (`ls -le` shows ACLs, `chmod -N` removes them);
- the folder name is the module's id: lowercase letters, digits and dashes, starting with a letter.

A module that fails a check is listed in Settings › Modules with the reason and is not loaded.

## Approving a module

A module that is new, or whose `module.json`, code file or server part changed since you approved it,
does not run. The Now strip says that a module waits for your approval, and Settings › Modules shows it
with the SHA-256 of its code file (and of its server part), when it changed, and Approve. Check the
hashes against the files you know:

```
shasum -a 256 ~/.config/bulbboard/modules/<id>/module.js ~/.config/bulbboard/modules/<id>/server.js
```

Approve runs it at once: its server part starts in the server, its page part in the page, and both
again on every start and page load after, until a file changes again. Only the page can approve, not a
session through the CLI. The approvals (the SHA-256 of each approved `module.json`, code file and
server part) are kept in `~/.config/bulbboard/module-approvals.json`, outside the modules folder.
While you work on a module, each change waits for Approve again. A server part that changed is taken
out when you approve the change, or when Bulbboard starts; until then the one you approved runs.

The page gets the code only with its token: `POST /api/modules/<id>/code`, which the server answers only
to the page itself (not to the CLI, so not to a session), gives a ticket that holds once, for 30
seconds, and only for that module and the code you approved. The page then imports the code from
`/api/modules/<id>/code?ticket=…` on the same server, so the page runs scripts only from itself (no
`blob:`, no `eval`). A module has no address of its own that anything else could load.

## Starting without modules

A module whose setup never returns (a loop) hangs the page, and the page then cannot reach Settings.
Open the page without modules:

- add `?modules=off` to its address (`http://127.0.0.1:4747/?modules=off`, with the link's `#token=…`),
  or follow "open the page without modules" in Settings › Modules (a section that Settings has only while a module is installed or waiting for approval, and while the page is without modules); or
- start Bulbboard with `BULBBOARD_MODULES=off`: the server then lists, sends and runs no module,
  server parts included. A server part that hangs the server (a loop) needs this one.

Then delete or fix the module's folder, and open the page as usual.

## The Team slot

The page has one section, **Team** (`#/team`, after Health in the navigation), that is a slot for a
module. With no module in it, it is a placeholder: a blurred, non-interactive preview of a team board
drawn from made-up names, one line about Bulbboard Team and a link to https://bulbboard.com. A module
whose id is `team` that adds a section `team` (`addSection({ id: 'team', … })`) replaces the placeholder
with its own section; the placeholder comes back if that section is taken out. The setting **Hide Team
offers** ([settings](settings.md)) removes the placeholder and its navigation entry; it does not touch a
module you installed. Paid team features are not in this repository: it holds the placeholder and nothing
else about Team.

## module.json

```json
{
  "id": "tally",
  "name": "Tally",
  "version": "0.1.0",
  "main": "module.js",
  "server": "server.js",
  "connect": ["https://tally.example.com"],
  "description": "What it adds, in one line."
}
```

- `id`: the folder's name. It may not be the name of a Bulbboard command or of a group of its
  actions (`tasks`, `sessions`, …): `bulbboard <id>` is the module's.
- `name`: 1 to 40 characters on one line; the page shows it as the module's name.
- `version`: such as `1.0.0` or `1.0.0-beta.1`.
- `main` (optional, default `module.js`): the page part, a file in the module's folder, `.js` or `.mjs`.
- `server` (optional): the server part, another file in the module's folder, `.js` or `.mjs`
  ([server.js](#serverjs)).
- `connect` (optional): up to four addresses of the module's own server, each `https://` and a host (and
  a port), no path. No address on your own machine or network. Each is reached only through the
  [relay](#reaching-the-modules-own-server), and only once you allowed it.
- `description` (optional): up to 200 characters on one line.

## module.js

The file's default export is a function. Bulbboard calls it once, after the page has its first
state, with one object to plug in with. It may be `async`; it must finish within 5 seconds.

```js
export default function setup(bulbboard) {
  const { h, fill } = bulbboard; // the page's DOM helpers: every string goes in as text

  bulbboard.addSection({
    id: 'notes-list',
    name: 'Notes',
    badge: 'count',
    count: (state) => ({ n: 3, tone: null, label: '3 notes' }),
    render(el, state) {
      fill(el, h('p', {}, 'Rename the settings dialog'));
    },
  });

  bulbboard.addNowLine((state) => ({ text: '2 notes pinned for today', open: { section: 'notes-list' } }));

  bulbboard.addPaletteGroup({
    name: 'Notes',
    items: (state) => [{ label: 'Open note: Rename the settings dialog', hint: 'Notes', run: () => { /* … */ } }],
  });

  bulbboard.addTaskField({ key: 'estimate', label: 'Estimate', placeholder: 'S, M or L' });
}
```

`bulbboard.module` is `{ id, name, version }` from the manifest. `state` is what the page draws from
(`GET /api/state`); it may gain fields in any version, so read it defensively.

### addSection({ id, name, render, count?, badge? })

A section with its own address (`#/<id>`). Its id is the module's id, or starts with it and a dash
(`notes-list`). The rail shows a module's sections after the page's own, in a group under the module's
name with a small "module" chip; on a phone they are under More. A module's section has no key.
`render(el, state)` draws into `el` on every new state; `count(state)` gives what shows next to its name
(`{ n, tone, label }`) and `badge` says how: `'count'`, `'dot'` or nothing. Returns a function that takes
the section out again. A module may add as many sections as it needs.

### addNowLine(line)

At most one line in the Now strip. `line(state)` gives `{ text, open }` or `null` for no line now.
`open` is `{ section: '<one of its own section ids>' }` (an Open link) or `{ label, run }` (a button), or
left out. The strip keeps one height while a module has a line, so it does not jump when the line comes
and goes. The Now strip is for what needs you now: never progress, logs or finished work.

### addPaletteGroup({ name, items })

At most one group in the palette, after Actions. `items(state)` gives up to 50 lines
`{ label, hint?, run }`; the query matches the label.

### addTaskField({ key, label, placeholder? })

Up to four fields on tasks. Each shows in the New task form and, when it has a value, on the task's
card. The value is kept with the task under the module's id, in `worklist.json`:

```json
{ "id": "t7", "title": "Refund limits", "modules": { "notes": { "estimate": "M" } } }
```

Bulbboard keeps these fields as they are, also when the module is not installed, and reads none of
them; `bulbboard tasks` shows only their number ("+1 module field"). A value is text on one line, up
to 200 characters; a field `key` is letters, digits, `_` and `-`, starting with a lowercase letter.

### fetch(url, init?)

A call to the module's own server, through the Bulbboard server ([the relay](#reaching-the-modules-own-server)):
`await bulbboard.fetch('https://tally.example.com/total')` gives `{ ok: true, status, type, body }`
(the body as text) or `{ ok: false, code, message }`. `init` takes `method`, `headers` and `body` (text).

## server.js

The server part's default export is a function too. Bulbboard calls it in the server once the module
is approved (and on each start after), with one object to plug in with. It may be `async`; it must finish
within 5 seconds. It runs from the exact text Settings › Modules showed you the hash of, as one file:
it can import Node's own modules (`node:fs`), not files beside it.

```js
export default async function setup(bulbboard) {
  let items = (await bulbboard.storage.read())?.items ?? [];

  bulbboard.addAction('add', {
    usage: '<text>  count one more item',
    run: async ({ args }) => {
      items = [...items, args.join(' ')];
      await bulbboard.storage.write({ items });
      return { message: `Counted ${args.join(' ')}.` };
    },
  });
  bulbboard.addAction('clear', { pageOnly: 'clear the tally', run: () => ({ message: 'Cleared.' }) });

  const total = bulbboard.addPoller('total', {
    everySeconds: 60,
    run: async () => JSON.parse((await bulbboard.fetch('https://tally.example.com/total')).body),
  });

  bulbboard.setState(() => ({ count: items.length, total: total.data() }));
  bulbboard.addNeeds(() => (items.length >= 3 ? [{ key: 'full', title: `${items.length} items counted` }] : []));
  bulbboard.addBriefSection({
    text: 'Count an item with `{cli} tally add <text>`.',
    data: () => (items.length ? `${items.length} items counted: ${items.join(', ')}` : null),
  });
}
```

`bulbboard.module` is `{ id, name, version }`.

### addAction(verb, { run, usage?, pageOnly? })

A verb: the action `<id>.<verb>` (`POST /api/actions/<id>.<verb>`), and from a terminal or a session
`bulbboard <id> <verb> [words] [--option value]`, which sends `{ args: [...words], options: { … } }`.
`bulbboard <id>` alone lists the module's verbs with their `usage`. `run(input, call)` gives
`{ message, lines?, data? }` (the CLI prints the message and each line), or `{ ok: false, message }` to
refuse. `call` is `{ fromPage, sessionId, fetch }`: who asked, and a `fetch` that refuses when a session
or the CLI asked, so a session cannot reach the module's server through a verb. With `pageOnly` (the end
of "Only you can …") only the page may run it. A verb is lowercase letters, digits and dashes; a module
has at most 20.

### addPoller(name, { everySeconds, run })

`run()` again every 15 seconds to once a day, after the server starts (the pollers of what only the page
shows stand still while no page or CLI asks). `/api/refresh` with `{"source": "<id>.<name>"}` runs it now.
Returns `{ data(), refresh() }`: `data()` is the last result that did not throw. At most four.

### setState(read)

`state.modules.<id>.state` on every state, for the page part and the CLI: `read()` gives JSON of up to
64 KB. `state.modules.<id>.sources` says how its pollers stand, `error` what failed last.

### addNeeds(read)

Calls-for-you items: `read()` gives `[{ key, title, detail?, link? }]`, five at most. `title` and `detail` are
one line of text (cut at 120 and 300 characters), `link` is `{ label, url }` with an `https://` url (any
other is dropped). They show in Calls for you with the module's name, and in the orchestrator's anchor.

### addBriefSection(text) or addBriefSection({ text, data? })

A section in the orchestrator's brief (its `CLAUDE.md`), under "<name> (module)". The orchestrator is an
agent that starts sessions and sends them work, so the section is in two parts:

- `text` is instructions, and only what you, the module's author, wrote: fixed when the module sets up
  (`{cli}` and `{operator}` in it are filled in), at most 2000 characters, and a line that would open a
  heading of its own is indented, so the section cannot pass for one of Bulbboard's. Never build it
  from anything the module's server sent, from storage, or from what other people wrote.
- `data()`, if given, is read each time the brief is written and shows anything else: counts, names,
  text from the module's server or from other people. Bulbboard puts it in a fence, a block marked
  as data that says it came from the module and never changes the orchestrator's rules, and that ends
  at a marker the data cannot forge (at most 3000 characters with its header). Text is shown as it is,
  anything else as JSON.

A server part gives its section only while it sets up; a call later (from a verb, a poller) is refused,
so its instructions stay those you approved. A function in place of `text` is refused for the same
reason.

### fetch(url, init?) and storage

`bulbboard.fetch` is the relay, as for the page part. Inside a verb a session or the CLI called, it
refuses as `call.fetch` does, and so does every call that verb starts later (a timer, a promise): who
called the verb goes with it. A poller, called by no one, reaches the module's server.
`bulbboard.storage.read()` and
`.write(value)` keep up to 256 KB of JSON in `~/.config/bulbboard/module-data/<id>.json`, outside the
modules folder.

## Reaching the module's own server

The page reaches only the Bulbboard server (`connect-src 'self'`), so a module talks to a server of
its own through it: `POST /api/modules/<id>/fetch`, which `bulbboard.fetch` sends. The server relays a
call only when all of these hold:

- the module is approved as it is now;
- the address's origin is one the module lists in `connect`, and you allowed it in Settings › Modules
  (Allow next to each address; Take back undoes it). Your consent is kept by the server in
  `module-approvals.json`, never by the page;
- the call comes from the page: a session, or anything else through the CLI, is refused (in the server
  part, a verb a session or the CLI called gets a `fetch` that refuses, both `call.fetch` and
  `bulbboard.fetch`);
- it is `https://`, with no name or password in the address;
- every address the name has is public: none on this machine, its network, link-local (such as
  169.254.169.254), or a special range, nor an IPv6 address that carries an IPv4 one (`::a.b.c.d`,
  `::ffff:a.b.c.d`, `::ffff:0:a.b.c.d`, 6to4, NAT64, Teredo). The connection goes to the address that was
  checked, so a name that answers differently a moment later still cannot lead inside;
- a redirect goes only to an address that passes the same checks, at most three times; the
  `Authorization` header and `x-…` headers (an API key, say) stay with the origin they were given for;
- the answer is at most 1 MB and comes within 10 seconds.

Only a few request headers go on (`accept`, `accept-language`, `authorization`, `content-type`,
`if-match`, `if-none-match`, and `x-…` ones); no cookie. Each call is logged in
`~/.config/bulbboard/module-calls.jsonl` (private, moved to `.1` past 256 KB): when, which module, the
method, origin and path, the status, size and time, never the query, the headers or the content.
Settings › Modules shows each module's latest calls.

The relay binds what goes through Bulbboard. A server part is code in Bulbboard's own process and
could open a connection itself; what you trust there is the code you approved.

## Limits and failures

- A call past a limit (a second Now line, a second palette group, a fifth task field, a field key used
  twice) is refused: it returns `false`, the console says why, and the module goes on.
- A wrong argument (a section id that is not the module's, a missing function) throws, and the module
  fails.
- A module whose setup throws, or that throws later while it draws, counts, gives its Now line or its
  palette lines, is taken out with everything it added, and Settings › Modules lists it as failed with
  the reason. The rest of the page goes on.
- A server part whose setup throws, takes longer than 5 seconds, or calls something wrongly is taken out
  with everything it added, and Settings › Modules says why. One whose state, Calls-for-you items or brief
  section throws gives none of them that time. A verb that throws answers with the error.

## Removing a module

Delete its folder and reload the page. Settings › Modules lists what is installed, its version,
folder, the SHA-256 of its code, and whether it loaded or waits for approval; nothing is installed from
the page. Its approval stays in `module-approvals.json` and matches only that exact code; the
addresses you allowed for it are forgotten once its folder is gone, so a later module with the same id
asks again.

A server part is different: it runs in the server's process. Bulbboard checks the running ones again
each time Settings lists the modules and every minute, and takes one out with everything it added
(verbs, pollers, state, Calls-for-you items, brief section) once any of its files changed, its approval
went or its folder is gone; Settings › Modules then says it was taken out. Its code stays loaded,
though: an ES module cannot be unloaded from a running Node process, so timers or connections it
opened itself go on until Bulbboard restarts. To be rid of a server part completely, delete its
folder and restart Bulbboard.
