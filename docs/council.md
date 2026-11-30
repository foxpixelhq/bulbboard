# Council review and council analysis

Two ways to ask the same council of reviewers (the roles and presets of [review.md](review.md)):

- **council-review**, after the work: a branch, a commit, a range, a path. The seats review blind and in
  parallel, the coordinator checks their findings and **challenges the weak ones**, each challenged
  seat answers **once**, and then the coordinator writes the final review with its verdict. This is
  `bulbboard review` as it was, plus the challenge round; `bulbboard review` stays as its alias.
- **council-analysis**, before the work: the same council analyses a plan, a proposal or a question
  (text, or a file) and gives one merged recommendation, with the options it weighed and the dissent.
  It writes no code and changes nothing.

Both run in the review sandbox of [review.md](review.md) (one background session, no shell, no web, no
CLAUDE.md, writes only to its own folder), both appear under Inbox → Reviews, and both are reachable
from any session in any repo: the CLI commands and two global skills that setup installs into
`~/.claude/skills`, as it does bulbboard-park-finding.

## The challenge round

Today the coordinator verifies every MUST and SHOULD against the work and drops what it cannot
confirm. A finding can be weak in ways a lookup does not settle: the cited line is there but does not
show what the finding claims, the severity is more than the evidence carries, another seat's evidence
or the work elsewhere contradicts it, it rests on a guess about intent. Dropping it unheard loses the
seat's reasons; keeping it unheard keeps a misreading. The round asks the seat once.

**In one session.** A review is one Claude Code session; its seats are subagents (Agent tool) on the
seats' models. The session cannot message a finished subagent: the sandbox's tools are
`Read,Glob,Grep,Write,Edit,Agent`, and adding a messaging tool would widen what text under review can
reach. So the round goes through files, and a challenged seat is started again as a fresh subagent
with the same role and model, which reads its own report and the challenge:

```
coordinator                                     seats (subagents)
1. start every seat, in parallel ─────────────▶ reports/<role>.md            (round 1, blind)
2. sort (MERGE.md 1-2), verify each MUST and SHOULD (step 3)
3. confirmed and sound    → stands
   weak                   → challenge/<role>.md: finding, why it is weak, the coordinator's own evidence
4. start only the challenged seats, in parallel ▶ challenge/<role>.reply.md   (round 2, once)
5. read the replies, check the evidence they give, rule: upheld | revised | withdrawn | dropped
6. (follow-up only) mark the earlier round
7. report.md with a Challenge round section, then result.json
```

- **What is challenged:** MUST and SHOULD only, never CONSIDER (an opinion, cheap to skip). A finding
  whose evidence is plainly not there may be challenged too, so the seat can correct a moved line;
  that is the coordinator's call.
- **The reply** (one per seat, every challenged finding answered once): **UPHOLD** with evidence that
  answers the challenge, quoted as PROTOCOL.md requires; **REVISE** with the finding as it now stands
  (another section, wording or evidence); **WITHDRAW** with one line why. No new findings. The seat
  reads only its report, its challenge file and the files either cites, not the other seats' reports.
- **The ruling** is the coordinator's and is final: no second challenge. Upheld or revised evidence
  is verified like any other (MERGE.md step 3). **upheld**: stands as it was; **revised**: stands as
  revised; **withdrawn**: dropped; **dropped**: no reply, or the reply's evidence was not there, so it
  goes to Dropped as `not verified` as before.
- **When there is a round:** a council (two or more seats) or a follow-up round (`--after`), where the
  coordinator is not the seat. One seat alone has no one to answer to: it self-checks as before.
  `--no-challenge` (and the form's "Challenge round" box) turns the round off; then step 3 drops what
  it cannot confirm, as before.
- **Sandbox:** `session-settings.json` also allows writes under `challenge/**`. Nothing else changes:
  the Agent model rules still allow only the seats' models.
- **What holds the round's boundaries: the prompt, not the sandbox.** The permission is the session's,
  and its subagents run under it, so any seat, in either round, *can* write any file under
  `challenge/` (as it always could under `reports/**`). That a seat reads and writes only its own
  challenge and reply is a rule of its prompt. The coordinator's own steps narrow what a stray file can
  do: before it writes the first challenge it checks with Glob that `challenge/` is empty, and when
  anything is there it names it and skips the round (the weak findings are dropped as `not verified`,
  as without a round); when ruling it reads only the replies of the seats it started, for the findings
  it challenged. What is left: a seat answering in round 2 could overwrite another challenged seat's
  reply, which at worst withdraws a finding the coordinator had already found weak.

### The report

`report.md` gets a section after Should/Consider:

```
## Challenge round
| Seat | Finding | Challenge | Reply | Outcome |
| security-engineer | MUST 2: token compared with == | the cited line compares hashes, not tokens (target/src/auth.ts:41) | WITHDRAW: misread the helper | withdrawn |
| qa-architect | SHOULD 1: no test for retry | … | REVISE: SHOULD → CONSIDER | revised |
```

"None challenged." when nothing was. `result.json` gets a list, read by Bulbboard:

```json
"challenges": [{"seat": "security-engineer", "section": "MUST", "title": "<the finding as the seat wrote it>", "outcome": "upheld | revised | withdrawn | dropped", "now": "MUST | SHOULD | CONSIDER | "}]
```

`bulbboard reviews` shows "challenged 3: 1 upheld, 1 revised, 1 withdrawn" after the counts (built
from the outcome values alone, never from a title a model wrote), the page "Challenge round: 3 challenged, 1 upheld, 1 revised, 1 withdrawn."

### Cost

A council's cost is dominated by its seats, each reading the whole change. The round adds:

- the coordinator writing short challenge files and reading short replies (small);
- one fresh subagent per **challenged** seat, which reads its own report, the challenge and the few
  files they cite, not the whole change. Its fixed cost (system prompt, PROTOCOL.md) plus that reading
  is in our estimate a tenth to a quarter of the seat's first pass.

So: nothing when no finding is challenged, about +5–20% on a council where some are, and at most about
+25% when every seat is challenged. It is held down by: MUST and SHOULD only; only the challenged
seats start again; one round, no new findings in a reply; the reply on the seat's own model (the
Agent model rules); `--no-challenge` to skip it. The cost gate (`costNote`) keeps its thresholds (three
or more opus seats, six or more seats), but the share of the 5-hour window it prints counts a council
with a round at 1.25 times (`CHALLENGE_FACTOR`), the worst case, so it does not undercount. These
numbers are estimates, not measured: measure one council with and without the round before trusting
them.

### Compatibility

- `result.json` without `challenges` (every review before this) reads with an empty list; the
  verdict, counts, findings and their ids are unchanged. A finding's id is still made from its section,
  number and title **as it stands in report.md**, so a revised finding has the id of its final form.
- `answer.md` and `--after` work as before. The answer labels (CONTEST, ESCALATE, PROPOSE FIX,
  DECLINE) answer the final review; the challenge round happens inside the review, before the author
  sees anything. A follow-up round's seats can be challenged too; marking the earlier round comes after
  the ruling.
- `review.json` gets `kind` (`"review"` or `"analysis"`) and `challenge` (true or false). A record
  without them is a review without a round.
- `bulbboard review` and `reviews.start` keep every flag and field; a body without `kind` is a review.

## Council analysis

`bulbboard council-analysis <file> | --text "<plan or question>" [--repo R [--ref REF]]` and the
usual council options (`--seats`, `--roles`, `--preset`, `--depth`, `--model`, `--merge-model`,
`--context`, `--focus`, `--lang`, `--no-challenge`).

- **The subject** is copied into `subject/`: the file as `subject/<name>` or the text as
  `subject/question.md`, at most 200 KB of text; a file named like a secret, a folder or a protected
  path is refused, as a spec file is.
- **Context:** with `--repo`, the repo at `--ref` (default `HEAD`) is exported into `target/` as for a
  review (git archive, the same context filter and limits), so the seats can check the plan against the
  code. There is no `change.diff`. Without `--repo` the seats have the subject alone.
- **Seats** come from the same catalog and the Preset setting. With no `--seats`, `--roles` or
  `--preset`, an analysis convenes **3 seats**, the first three of the preset, not the
  Reviewers setting, which stays a review's scale (1). That is about three times the cost of one
  opinion, plus the challenge round, which stays on; `--seats 1` is a single opinion without a round.
  `--roles` and `--preset` name the seats as for a review. `auto` is `code`, with or without a repo: a
  plan is judged by the lanes that will build it, unless `--kind` names the kind of work the plan chose
  (`game`, `ux`, `kids`, `ai`, …, as for a review: [review.md](review.md#presets)): then that
  kind's preset. Name `--preset` (`ux`, `docs`, `ai`, …) for anything else.
- **The protocol** (`reviewers/ANALYSIS.md`, copied as the folder's `PROTOCOL.md`): each seat writes
  RECOMMENDATION, OPTIONS (two or three, each with what speaks for and against it), MUST (what the plan
  must address or it fails), SHOULD, CONSIDER, ASSUMED, CROSS-LANE, OPEN QUESTION, CONFIDENCE. The
  evidence rule is the same: a passage of the subject, a `file:line` in `target/`, or a named, dated
  source.
- **The merge** (`reviewers/ANALYSIS-MERGE.md`, copied as `MERGE.md`): converged, contested, verify,
  the challenge round, then the recommendation: what to do, in what order, what is out of scope; the
  options weighed and which seats favour each; and **Dissent**: the strongest position against the
  recommendation, in its seat's best words, kept and not smoothed away.
- **The verdict** is one of `proceed`, `proceed-with-changes`, `rethink`, `do-not-proceed`.
  `bulbboard reviews` shows the verdict and the counts, never the recommendation: that is text a model
  wrote after reading an untrusted plan and code, and sessions read the CLI's output. The
  recommendation is in `report.md` and on the page.
  `result.json` adds `"kind": "analysis"`, `recommendation`, `options` (`[{n, title, recommended}]`),
  `dissent` and `confidence`.
- **Not for analysis:** `--after`, `--task`, `--spec` (the subject is the thing analysed).

## From every session

- **CLI:** `bulbboard council-review [<target>] …` (`review` is the same command) and
  `bulbboard council-analysis …`. The cost gate, the plan-limit pause and the session limit apply as
  for a review.
- **Skills:** `skills/bulbboard-council-review/SKILL.md` and `skills/bulbboard-council-analysis/SKILL.md`, copied by
  `npm run setup` (a step of its own, "Council skills"; the setup guide item "Council review and analysis") into `~/.claude/skills/<name>/`, updated when the
  clone's copy changes, removed by `npm run setup -- --remove` when unchanged. They say when to
  call the command (council-review: when asked, or before proposing a merge of a change that touches
  security, money or data; council-analysis: when asked, or before building a large or hard-to-undo
  change), how to scale it, how to read the result as data, and that a large council is started from
  the page.
- **Page:** Inbox → Reviews lists both kinds; an analysis shows its recommendation, a review its
  verdict, and both the challenge outcome. The Start form has a third "What": "A plan or question
  (analysis)", with a text box, a file path and an optional repo for context.

## Left for later

Measuring the round's real cost; a round for one seat with a separate coordinator; follow-up rounds
of an analysis; the product's new name.
