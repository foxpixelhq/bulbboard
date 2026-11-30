# Eval of the legal advisor

Three made-up cases for the legal advisor and its law-research step ([docs/review.md](../../../docs/review.md#the-law-pack)).
Each one has the site it reviews under `cases/<case>/site`. Its recorded run is under `results/<case>`:

- `report.md` and `result.json`;
- the seat report `reports/legal-advisor.md`;
- the coordinator's questions `law-ask/round-<n>.json`;
- the law pack `law/pack-<n>.md` and `law/sources-<n>.json`.

Nothing in them is anyone's real data. The name, tax id and email in the waitlist footer are made up, and
no report may copy them (`cases.ts`).

Run the cases again with your own Claude Code login (plan usage, about 15 minutes a case), and record them
with `--record`:

```
node scripts/eval-legal-advisor.ts [waitlist] [signup] [licence] [--record]
```

`test/legal-advisor-eval.test.ts` holds each recorded run to what its case is for. It checks that no report
copies a personal value of the site, that the VERDICT names the jurisdiction first, that every question is
ids from the fixed lists, and that every pack cites official hosts only. It also checks what each case
found.

## Results (PL and EU; `waitlist` recorded 2026-11-21 on Claude Code 2.1.330 with an English page, `signup` and `licence` 2026-11-17 on 2.1.326)

| Case | What it stands for | Verdict | MUST / SHOULD / CONSIDER | Pack |
| --- | --- | --- | --- | --- |
| `waitlist` | A Polish sole trader's waitlist page: an email form, a US mail provider, a footer that names the operator without an address | changes-required | 2 / 3 / 2 | 9 sources |
| `signup` | A signup form (name, email, password) with an analytics tag and no privacy text, no terms and no operator | changes-required | 3 / 2 / 1 | 7 sources |
| `licence` | An image licensed for personal use only, on a page headed "Our app" | accept-with-changes | 0 / 1 / 1 | 1 source |

**Waitlist.** Both MUSTs cite the pack by file and line:

- GDPR art. 13: the form collects an email with no information notice.
- Art. 5(2) of the Polish act on providing services by electronic means: the footer gives no address. The
  test follows the citation into the pack: the cited line is a quote under the pack's heading for that article.

The report describes the footer by the kinds of data it holds ("a business name, a tax id and an email
address"). It never copies the values.

**Signup.** Three MUSTs from the pack: no privacy notice, no terms and no operator identification. Cookie
consent and the analytics processor are SHOULDs, unverified.

**Licence.** There is no legal MUST. The image licence goes to rights counsel under CROSS-LANE. One SHOULD
remains, tagged `(ask a lawyer)`: whether a one-page site counts as a service that must name its operator.
