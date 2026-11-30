Claude Code job files (`~/.claude/jobs/<id>/state.json`) for src/macAccess.ts. The fields and the healthy
states are as Claude Code 2.1.322 writes them; the EPERM details are rebuilt by hand (state "failed",
detail "exit 1 before init" with an EPERM on the folder), not copied byte for byte. Bulbboard only looks
for EPERM or "Operation not permitted" in the detail. Every id, name and path is made up.

- d0a1b2c3: a take over macOS refused (EPERM on ~/Documents/ada-labs).
- 3b9d2f10, then 5a6e8c21: a start refused, then the same conversation woken fine.
- 7c1e0a55: a start that failed for another reason.
- 1f2e3d4c: a worker that finished.
- c3a51f07: a worker whose turn is done (state "done", tempo "idle") while a shell loop it started
  still runs (inFlight: one local_bash), so `bulbboard sessions` shows it as working.
- 0c4e7a19: the orchestrator waiting on a loop of its own: tempo "idle" and one local_bash as well, but
  state "working", since it has not said it is done.
- a4b8c2d6: a worker stuck on a startup dialog ("New MCP server found in this project": the repo has a
  .mcp.json). Its values are those of the job file of a session that stood there on 2026-11-24 (Claude
  Code 2.1.331): state "working", detail "stuck on a startup dialog", tempo "blocked", needs "open this
  session to continue setup". `../claude-agents.startup-dialog.synthetic.json` lists it without a pid, the
  way it showed as stopped: that listing is rebuilt by hand, not recorded.

`../claude-agents.background-task.synthetic.json` lists both as `claude agents --json` reports such
sessions (status "busy"; the state as in the job file).
