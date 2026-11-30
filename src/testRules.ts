// The rules for writing tests that keep the suite from growing by one test per change. One list, said the same
// in four places: the worker brief (src/workerBrief.ts, which reads this list), AGENTS.md, the QA architect's role
// (reviewers/roles/qa-architect.md) and docs/testing.md. test/test-rules.test.ts checks that each of the three files
// holds every sentence, word for word (line breaks aside). Change a sentence here and in all three, or that test fails.

export const TEST_RULES = [
  "A new case of an existing behaviour is a new row in that behaviour's table of cases (one test over a list), in the module's own test file, never a new test or a new *-edges file.",
  "A mutation gap is closed by a row or an assertion in the module's own test, never by a new file.",
  'A test that only pins copy text or a constant is not written, unless the text is a promise to the user (security, legal, a command the docs promise) or an interface something else parses.',
  'A regression test goes into the existing test of that behaviour, not into a new test.',
  'The effect of a change is checked in every place it shows, each at the lowest layer that can see it; the browser checks only what only the page shows.',
  'Unit is fast and isolated and may use its own temp folder; integration is a real server or HTTP, child processes or shared state; e2e is a browser.',
  'Each new or changed assertion is shown red once: break the code it checks, never the test, see it fail, restore the code, see it pass.',
] as const;
