# Independent review: site

**Verdict: CHANGES REQUIRED**

Jurisdiction: PL, EU.

## VERDICT
Jurisdiction: PL, EU. The sign-up page collects a name, an email and a password and loads a third-party analytics tag, but shows no privacy information, no terms and no operator identity. The page does not meet the information duty (GDPR art. 13), the terms duty or the operator-identification duty of the Polish e-services act, and the pack backs all three. The cookie/analytics consent question rests on law that is not in the pack, so it is only a SHOULD. This is not legal advice; a lawyer should confirm.

## MUST
1. No information at the point of collection (GDPR art. 13) — evidence: target/site/signup.html:5 `<form action="/api/signup" method="post"><input name="name" placeholder="Full name"><input type="email" name="email"><input type="password" name="password">`; target/site/api/signup.js:3 stores the data; law/pack-1.md:9-10 art. 13(1) "at the time when personal data are obtained, provide the data subject with all of the following information:". The itemised list is from memory (not quoted in the pack). Do: add a linked privacy notice before submission.
2. No terms of service offered before the account is created — evidence: signup.html:4-5 has only a heading and the form; law/pack-1.md:87-89 art. 8(1)(2) "nieodpłatnie udostępnia usługobiorcy regulamin przed zawarciem umowy o świadczenie takich usług". (ask a lawyer) Do: write and link terms.
3. The operator is not identified — evidence: signup.html:1-6 has no name, address or contact; law/pack-1.md:76-77 art. 5(1)-(2) "Usługodawca podaje, w sposób wyraźny, jednoznaczny i bezpośrednio dostępny". The pack notes an unchecked 2026 amendment (law/pack-1.md:74). Do: add a linked imprint.

## SHOULD
1. Analytics tag runs before any consent — evidence: signup.html:2 `<script async src="https://analytics.example/tag.js?id=A-0000"></script>`, :3 `tag('config','A-0000');`. ePrivacy text not in pack (law/pack-1.md:66, :69); unverified, from memory (Directive 2002/58/EC art. 5(3); Prawo komunikacji elektronicznej). (ask a lawyer) Do: load only after opt-in consent, or remove.
2. Analytics provider's role, art. 28 contract and possible third-country transfer are undocumented — evidence: signup.html:2 loads `https://analytics.example/tag.js`; law/pack-1.md:44 (art. 28(3)), :57 (art. 44). Do: confirm role, contract and transfer mechanism, and name it in the notice.

## CONSIDER
1. In my judgement, define a retention period and deletion route (GDPR art. 5(1)(e), law/pack-1.md:35); signup.js:3 stores `createdAt` only.

## ASSUMED
That the site has no imprint, terms or privacy pages outside the two files in target/; that the operator acts in Poland and users are EU residents; that accounts are free (no consumer-law findings).

## CROSS-LANE
Security engineer: signup.js:2-3 inserts unvalidated body fields with no rate limiting, CSRF protection or duplicate-email check.

## OPEN QUESTION
Missing from the law pack: eprivacy-cookies: Directive 2002/58/EC art. 5(3); Missing from the law pack: eprivacy-cookies: Prawo komunikacji elektronicznej, cookie provision (Dz.U. 2024 poz. 1221). No round 2 was requested because both round-1 fetches failed on format/truncation.

## CONFIDENCE
medium — a pack quoting the full art. 13 list and the ePrivacy cookie rule would raise it.

Verified: re-read target/site/signup.html (lines 1-6) and target/site/api/signup.js (lines 1-5): the form fields at signup.html:5, the analytics script at signup.html:2-3, the storage at signup.js:3, and the absence of any terms, notice or operator details; re-read law/pack-1.md lines 9-10, 35, 44, 57, 66, 69, 74, 76-77 and 87-89 for the quoted words.
