# Full sweep (the user asks to clean up the whole Inbox)

The user asked for it, so there is no cap of 5 and nothing in the Inbox is skipped. Step 0 and the rules
for security findings, untrusted reports and decisions in force in SKILL.md stand. The user's request is
the yes for closing a finding you have evidence for; a task, a guardrail or anything that leaves this
machine still needs its own yes. Work in this order:

1. **Read first** (step 0), then list every finding whose `status` is `new`, `proposed` or `accepted`.
2. **Findings, in parallel.** Give each subagent a slice of about 12, grouped by theme, and ask for
   read-only verdicts (grep, git log and show, reading files; no visual suite, no local model, no heavy
   process): the verdict, its evidence, and for a duplicate the finding it duplicates. Check against the
   default branch and the repo a finding names, not against what the finding says. You apply the edits.
   Each finding ends as one of three:
   - **done:** the fix is in the code, a commit or a test. Set `status` to `done`, `updatedAt` to now
     (ISO time) and `resolution` to the evidence (`file:line`, commit, or test).
   - **dropped:** it no longer applies: the feature was removed or redesigned, a decision in force
     supersedes it, a one-off machine state is gone, or it duplicates another finding (keep one and name
     it). Set `status` to `dropped`, `updatedAt` and `resolution` (why, and the evidence or the finding
     it duplicates).
   - **still holds:** leave it `new`. List it in the report with `file:line` proof from the code now,
     grouped by theme, with a one-line proposal: fold it into an existing board item by id, a new task,
     or leave it in the inbox. A fix that exists only on an unmerged branch still holds: say which branch.

   Edit a finding's JSON only in `status`, `updatedAt` and `resolution`; keep every other field. Never
   close a security finding without code evidence, and name it only in your reply to the user.
3. **Reviews.** Run `bulbboard reviews`. A finished review is outdated when its branch is merged into the
   default branch and released (the reviewed head is an ancestor of it and a release tag contains it; after
   a rebase compare with `git cherry`) and every MUST finding was fixed or answered (a label in
   `answer.md`, a later round's `earlier[]`, or the current code). Keep a review unread when it has an open
   MUST nobody answered, or when its work is not merged and released, and list those with the MUST.
   Marking a review read is a page-only action: the server refuses anyone else, and you must not imitate
   the page to get around it. List the outdated ones by id for the user to mark read in Inbox › Reviews.
4. **Guardrails** (step 1), changing nothing: only the user approves. Propose a merged wording for each group
   of duplicates and name the guardrails that are outdated, with what enforces the rule now (a test, a line
   in AGENTS.md, the code).
5. **Everything else the Inbox shows:** accepted findings, sessions the cleanup kept (a worktree with
   unpushed commits: say which commits and where, never delete it), a server running an older build than
   the one on disk, an MCP server that needs authentication or failed. For each, say what it is, whether
   it can go, and who does it.
6. **Report**, step 5's format without the cap: counts (findings done, dropped and still open; reviews
   outdated and kept; guardrails to merge), the findings that stay open grouped by theme with a proposal
   each, the reviews that stay unread with their open MUST, the guardrail proposals, and the rest. What you
   closed carries its evidence in the finding itself.
