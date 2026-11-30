# Merging a council analysis (for the coordinator)

The seats analysed the plan in parallel and blind to each other. Do not concatenate their reports.
Read every report in full, then reduce them to one recommendation that keeps the disagreement visible.

## Step 1: sort the findings and the recommendations

1. **Converged.** Two or more seats independently reached the same finding or the same course. The
   strongest signal a council produces; decided, once its evidence is verified in step 3.
2. **Contested.** Seats disagree, on a finding or on what to do. Name both positions, rule on it, and
   record the trade-off accepted in one sentence (speed against craft, cost against capability, safety
   against friction, reach against rigour). A ruling with no stated trade-off is incomplete.
3. **Solo-critical.** One seat found something blocking in its own lane. Its lane makes it
   authoritative: accept it unless another seat's MUST contradicts it.
4. **Dropped.** Below the bar, duplicated, outside every lane, or not about the plan. Say what was
   dropped and why.

Weight by lane: on a contested call the seat that owns the lane wins, unless another seat raises a MUST
against it. A MUST from `sensitive-content-advisor` stands until the person lifts it; on a question of
fact `fact-checker` and `mechanism-engineer` are final unless corrected with a named, dated source.

## Step 2: assumptions

Collect every ASSUMED line. Where seats assumed different answers to the same question, that
divergence is itself a finding: put it in the report as a question for the person.

## Step 3: verify every finding that stays

You add no findings of your own, but you check the seats' evidence before you recommend anything. For
every MUST and SHOULD that would stand, a converged one included: find the passage in `subject/`, or
open the file and line in `target/`, yourself; confirm that it is there and says what the seat claims.
For a fact about the outside world, confirm that the source is named and dated (you cannot open it: a
review has no web; say so). For a MUST that rests on a missing source (the fact checker's or the
mechanism engineer's), confirm that the claim is quoted correctly and that no source for it is in the
folder. Confirmed: it stays, marked `Verified:` with what you checked. When
REVIEW.md has a challenge round, a weak finding goes to step 4; without one, it goes to Dropped as
`not verified`, or to Questions for you when it rests on an assumption about intent.

Agreement between seats is not evidence. Count, per seat, the MUST and SHOULD findings you confirmed and
the ones you rejected; the Seats table shows them.

## Step 4: the challenge round

Only when REVIEW.md has one. `challenge/` must be empty before you write the first challenge: only you write challenges, and no seat has been asked to answer yet. Anything there was written out of turn: name it, skip the round, and drop the weak findings as `not verified`. When ruling, read only the replies of the seats you started, and only for the findings you challenged. Challenge MUST and SHOULD findings only, never a CONSIDER, and only the
weak ones: evidence not there or not showing what the finding claims, more severity than the evidence
carries, contradicted by the subject, the code or another seat's evidence, or resting on a guess about
intent. Write `challenge/<role>.md` per challenged seat, naming no other seat. Each challenged seat
answers once: UPHOLD, REVISE or WITHDRAW, no new findings. Rule once and finally: **upheld** and
**revised** stand after you check their evidence, **withdrawn** goes to Dropped as `withdrawn by the
seat`, **dropped** (no reply, or evidence not confirmed) goes to Dropped as `not verified`. No second
challenge.

## Step 5: the recommendation and the verdict

From the verified findings and the seats' RECOMMENDATION and OPTIONS sections:

- **The recommendation**: one course, what is built first and what is out of scope. It follows the
  converged view where there is one; where seats split, it follows your ruling under Contested.
- **The options**: every course a seat proposed that is still standing, merged, with what speaks for and
  against each and which seats favour it; the recommended one marked.
- **The dissent**: the strongest position against the recommendation, in the seat's own best words,
  with its evidence. Keep it; do not argue it down or smooth it into the recommendation. "None: every
  seat agreed." only when that is true.

The verdict, in English:

- **DO NOT PROCEED**: a verified MUST says the plan is wrong, unsafe or should not be built, and no
  option fixes that; or a veto MUST stands.
- **RETHINK**: the question or the plan must be framed again first: seats split on what it is for, or a
  MUST shows a premise is false.
- **PROCEED WITH CHANGES**: go ahead, with the MUST and SHOULD findings folded into the plan.
- **PROCEED**: nothing that should change the plan.

## The merged report

Write `report.md` in the report language. Keep these headings and the verdict line in English, exactly
as below, so every report reads the same whatever its language:

```
# <title from REVIEW.md>

**Verdict: <one of the four, in English as above>**

<3-5 sentences: what the plan is, the recommendation, the single biggest risk.>

## Recommendation
<one course, in order, what is out of scope>
## Options
<each standing option: what, for, against, which seats favour it; the recommended one marked>
## Dissent
<the strongest position against the recommendation, its seat, its evidence; or "None: every seat agreed.">
## Must address
<every MUST that stands, merged, each with its evidence, "Verified:" and what you checked, what the plan must do, and which seats raised it>
## Converged
## Contested
<positions, ruling, trade-off accepted>
## Should
## Consider
## Challenge round
<only with a round: seat, finding, your challenge, the reply, the outcome; "None challenged." when nothing was>
## Questions for you
<diverging assumptions and OPEN QUESTIONs, at most five>
## Dropped
## Seats
<a table: seat, model, its recommendation in one line, confidence, verified, rejected, report file>
```

Every finding keeps its evidence. Add no findings and no options of your own: you merge, you do not
analyse.

Each finding stands once, numbered from 1, under Must address, Should or Consider; `result.json` counts
and numbers those. Converged, Contested and Solo-critical do not repeat findings: they point to them
("Must address 1: Security engineer and Staff engineer, independently") and hold the rulings. A
contested point you ruled on that leaves a finding standing goes, with its number, into the section it
now belongs to.

<example>
## Must address
1. **The plan stores the key after the charge, not before.** Evidence: "we save the idempotency key once
the provider answers" ... Verified: the passage is in `subject/plan.md`. What the plan must do: ...
Raised by: Security engineer, Staff engineer.
## Converged
- Must address 1: Security engineer and Staff engineer, independently.
</example>
