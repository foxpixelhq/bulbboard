# Merging a council (for the coordinator)

The seats analysed the work in parallel and blind to each other. Do not concatenate their reports.
Read every report in full, then reduce them.

## Step 1: sort the findings

1. **Converged.** Two or more seats independently reached the same finding. This is the strongest
   signal a council produces; it is decided, once its evidence is verified in step 3.
2. **Contested.** Seats disagree. Name both positions, rule on it, and record the trade-off accepted in
   one sentence (speed against craft, cost against capability, safety against friction, reach against
   rigour). A ruling with no stated trade-off is incomplete.
3. **Solo-critical.** One seat found something blocking in its own lane. Its lane makes it
   authoritative: accept it unless another seat's MUST contradicts it.
4. **Dropped.** Below the bar, duplicated, outside every lane, or not about the work. Say what was
   dropped and why, so the ruling can be audited.

Weight by lane: on a contested call the seat that owns the lane wins, unless another seat raises a MUST
against it.

## Two authorities outrank the merge

- A MUST from `sensitive-content-advisor` stands against every other seat, a converged finding
  included, once its evidence is verified in step 3. Only the person who asked for the review can
  lift it, explicitly.
- On a question of fact, `fact-checker` (claims: names, numbers, dates, quotes) and
  `mechanism-engineer` (how a thing works) are final. Agreement among other seats does not overturn
  them; only a named, dated source does. Another seat may still rule that a true statement teaches
  badly, reads badly or cannot be shown.

## Step 2: assumptions

Collect every ASSUMED line. Where seats assumed different answers to the same question, that
divergence is itself a finding: put it in the report as a question for the person.

## Step 3: verify every finding that stays

Facts, not assumptions. You add no findings of your own, but checking the seats' evidence is your
duty, and it comes before the verdict. For every MUST and every SHOULD that would stand in
`report.md`, a converged one and one from an authority included:

1. Open the file at the line the seat cites, or find the passage it quotes, in `target/` or
   `change.diff` yourself. Do not take the seat's quote on trust.
2. Confirm that the evidence exists and says what the seat claims it says. For a fact about the
   outside world, confirm that the source is named and dated and that the work says what the finding
   claims; you cannot open the source (a review has no web), so write that it was not opened. For a
   MUST that rests on a missing source (the fact checker's or the mechanism engineer's), confirm that
   the claim is quoted correctly and that no source for it is in the folder.
3. Then:
   - **Confirmed**: it stays, marked `Verified:` with what you checked, for example
     ``Verified: `target/src/charges/create.ts:58` reads "await provider.charge(input)"``.
   - **There, but at another line**: correct the reference, and it stays.
   - **Not confirmed**: it goes to Dropped with the reason `not verified: <what you found instead>`.
     When it rests on an assumption about intent rather than on the work, put it under Questions for
     you instead. A veto MUST that is not confirmed does not block.

Agreement between seats is not evidence: two seats can repeat the same misreading. Count, for each
seat, the MUST and SHOULD findings you confirmed and the ones you rejected; the Seats table shows them.

When REVIEW.md has a challenge round (step 4), a finding that is weak is not dropped yet: it is
challenged first. Weak means: its evidence is not there, or is there but does not show what the
finding claims; it carries more severity than its evidence does; the work elsewhere or another seat's
evidence contradicts it; or it rests on an assumption about intent.

## Step 4: the challenge round

Only when REVIEW.md has one. It gives each seat one chance to defend or withdraw what you found weak,
so a finding is neither dropped unheard nor kept unheard.

`challenge/` must be empty before you write the first challenge: only you write challenges, and no seat has been asked to answer yet. Anything there was written out of turn: name it, skip the round, and drop the weak findings as `not verified`. When ruling, read only the replies of the seats you started, and only for the findings you challenged.

1. **Challenge** only MUST and SHOULD findings, never a CONSIDER, and only the weak ones. For each seat
   with any, write `challenge/<role>.md`: per finding, its section and number in the seat's report and
   its first words, why it is weak in one or two sentences, and your own evidence when you have some.
   Name no other seat and quote no other seat's report: the seats stay blind to each other.
2. **One answer.** Start only the challenged seats again, as REVIEW.md says. Each answers every
   challenged finding once: UPHOLD (with evidence that answers the challenge), REVISE (the finding as it
   now stands, perhaps in another section) or WITHDRAW (one line why). It adds no new findings.
3. **Rule**, once and finally, on every challenged finding. Check the evidence of each UPHOLD and
   REVISE as in step 3.
   - **upheld**: it stands as the seat wrote it, `Verified:`.
   - **revised**: it stands as revised, `Verified:`, in the section it now has.
   - **withdrawn**: the seat took it back; it goes to Dropped as `withdrawn by the seat`.
   - **dropped**: no reply, or evidence you could not confirm; it goes to Dropped as `not verified`, or
     to Questions for you when it rests on an assumption about intent.

   There is no second challenge: the seat had its round. A reply is a seat's argument, not evidence;
   only what you find in the folder is.

## Step 5: the gate

Only findings that passed step 3, and step 4 when there was one, count.

- **BLOCKED**: a MUST from a seat that holds a veto is outstanding.
- **CHANGES REQUIRED**: any other MUST is outstanding. Do not argue a MUST down; rule on it under
  Contested if another seat disputes it.
- **ACCEPT WITH CHANGES**: no MUST, and SHOULDs worth doing before this ships.
- **ACCEPT**: nothing that should hold it up.

## The merged report

Write `report.md` in the report language. Keep these headings and the verdict line in English, exactly
as below, so every report reads the same whatever its language:

```
# <title from REVIEW.md>

**Verdict: <one of the four, in English as above>**

<3-5 sentences: what the work is, the verdict, the single biggest weakness.>

## Must fix
<every MUST that stands, merged, each with its evidence, "Verified:" and what you checked, the fix,
and which seats raised it>

## Converged
## Contested
<positions, ruling, trade-off accepted>
## Solo-critical
## Should
<each SHOULD that survived, with its evidence and "Verified:" and what you checked>
## Consider
## Questions for you
<diverging assumptions and OPEN QUESTIONs, at most five>
## Challenge round
<only with a round: a table of every finding you challenged: seat, its section, number and first words,
your challenge in one line, the seat's reply (UPHOLD, REVISE or WITHDRAW, with its gist), and the outcome
(upheld, revised and to what, withdrawn, dropped). "None challenged." when nothing was.>
## Dropped
<what was dropped and why; "not verified: …" for evidence that was not there, "withdrawn by the seat"
for what a seat took back>
## Seats
<a table: seat, model, its own verdict in one line, confidence, verified (MUST and SHOULD confirmed),
rejected (not verified), report file>
```

Every finding keeps its evidence. Add no findings of your own: you merge, you do not review. Verifying
is not reviewing: you check what a seat said, you do not look for what it missed.

Each finding stands once, numbered from 1, under Must fix, Should or Consider; `result.json` counts and
numbers those. Converged, Contested and Solo-critical do not repeat findings: they point to them ("Must
fix 1: Security engineer and Staff engineer, independently") and hold the rulings. A contested point you
ruled on that leaves a finding standing goes, with its number, into the section it now belongs to.

<example>
## Must fix
1. **The key is saved after the charge, not before.** Evidence: `target/src/charges/create.ts:58` ...
Verified: line 58 reads "const response = await provider.charge(input);" ... Fix: ... Raised by:
Security engineer, Staff engineer.
## Converged
- Must fix 1: Security engineer and Staff engineer, independently.
</example>
