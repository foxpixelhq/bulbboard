# How strong the tests are

Whether a test fails when the code is wrong, not only whether it passes when the code is right.
`scripts/mutation-check.ts` changes one place in one file at a time (an inverted condition, a removed call,
a constant returned, a flipped comparison, a skipped check), runs the tests of that module, and records whether
any of them failed. A change that no test notices is a **survivor**: a test that cannot fail there, or none at all.
No dependency was added; the list of changes is data in `scripts/mutations*.ts` (file, text to find, replacement, tests).

## Running it

```
node scripts/mutation-check.ts --escalate --resume --json /tmp/mutations.json --markdown /tmp/mutations.md
```

The default mode is gentle: one clone at a time (`git clone --shared` of HEAD in a temp folder, never your checkout),
low priority (`nice -n 10`), a pause while the load average is above 10, and 60 s per test. It writes the result
after every mutation, so `--resume` continues an interrupted run. Tests that drive headless Chrome run only for
mutations in `public/` (and where a list names one by hand). `--escalate` runs every survivor against all
tests that need no browser, to tell "no test anywhere" from "only the tests of another module". `--dry` checks that
every mutation still applies to the code (run it after a refactor; a mutation that no longer applies is "invalid").
`--head-tests` uses the tests committed at HEAD instead of the working tree's, which gives the "before" of a change.
Test files that fail without any mutation are left out and named in the output.

A full run takes about 2 hours, so its result is not kept in the repository: run it, read the table it writes
(`--markdown`), and close each survivor with a row or an assertion in the module's own test.
