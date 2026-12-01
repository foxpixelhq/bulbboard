# Security policy

Bulbboard can start Claude Code sessions and type into them, so a hole in Bulbboard is a hole in your
machine. Please report one privately, and do not open a public issue.

## Supported versions

| Version | Security fixes |
| --- | --- |
| The latest `1.x` minor release | yes |
| Anything older | no: update first, then check whether the problem is still there |

A fix ships as a new release on top of the latest one, not as a backport.
[CHANGELOG.md](CHANGELOG.md) lists every release; security fixes are under **Security**.

## Scope

In scope:

- the local server and its HTTP and WebSocket API;
- the `bulbboard` command and the status line script;
- the page, including the demo at bulbboard.com;
- the Mac app;
- what `bulbboard setup` writes to your machine;
- the npm package and the Homebrew formula in `foxpixelhq/homebrew-tap` (both from 1.0.1; 1.0.0 is a
  source release), and the update check and **Update**;
- the review sandbox (a reviewed file that escapes it is in scope).

Out of scope:

- Claude Code itself: report that to Anthropic;
- attacks that need a program already running as your user, or root: Bulbboard is not a sandbox
  against those (the [security model](docs/security-model.md) explains why);
- a machine set up differently on purpose (for example a firewall rule that exposes 127.0.0.1);
- modules you approved yourself: approving one gives it the page's rights by design;
- denial of service against your own machine by your own sessions.

Not sure? Report it anyway.

## How to report

Use [GitHub's private vulnerability reporting](https://github.com/foxpixelhq/bulbboard/security/advisories/new):
the repository's **Security** tab, then **Report a vulnerability**.

If you cannot use GitHub, write to **[security@bulbboard.com](mailto:security@bulbboard.com)**.

Please include:

- what you found, and what an attacker gains (read the token, run a command, reach a session, …);
- what `bulbboard --version` prints (the Bulbboard version, how it was installed, and the Node and
  Claude Code it runs with), and your OS and its version;
- steps or a small proof of concept that reproduces it;
- anything you already know about a fix.

## What happens next

- **First answer:** we confirm we received the report within 7 days.
- **Assessment:** within 14 days we tell you whether we can reproduce it and how serious we think it is.
- **The fix:** we work on it in a private fork, and may ask you to check it. You see the advisory draft
  before it is published.
- **Disclosure:** we publish a GitHub security advisory when the fixed release is out, crediting you
  unless you prefer not to be named. We aim to release a fix within **90 days** of your report. If we
  need longer, we tell you why and agree a new date with you. If we stop answering, you may publish
  after those 90 days.

Please keep the details private until the advisory is published.

## Not a vulnerability report?

A question about how Bulbboard protects you: read the [security model](docs/security-model.md), then
open an issue if it does not answer it. A conduct problem: see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
