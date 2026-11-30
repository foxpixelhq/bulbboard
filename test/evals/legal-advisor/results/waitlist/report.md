# Independent review: site

**Verdict: CHANGES REQUIRED**

Jurisdiction: PL, EU.

## VERDICT
The site collects an email address for a waitlist and passes it to a US mail provider, but shows no privacy information at the point of collection and gives no postal address in its imprint. Two duties are plainly unmet on the text in the law pack (GDPR art. 13 information; e-services act art. 5 imprint), so changes are required. I am not a lawyer; a lawyer should confirm the transfer, processor and marketing-consent points.

## MUST
1. No information to the person at the point of collection: the form takes an email and says nothing on purpose, legal basis, recipients (the US mail provider), transfer, storage period or rights, and links to no privacy notice — evidence: target/site/index.html:3 `<form action="/api/waitlist" method="post"><input type="email" name="email" required><button>Add me</button></form>`; target/site/api/waitlist.js:1 "Stores the email in a list hosted by the mail provider (a US company)"; law/pack-1.md:8 Art. 13(1): "Where personal data relating to a data subject are collected from the data subject," the controller "shall, at the time when personal data are obtained" provide the listed information (https://publications.europa.eu/resource/cellar/3e485e15-11bd-11e6-ba9a-01aa75ed71a1.0006.03/DOC_1, read 2026-11-21; the list's points are paraphrase only in the pack) — do: add a short notice next to the form and a privacy-policy page naming the controller, purpose, legal basis, the mail provider as recipient, the US transfer and its safeguard, the retention period, the data-subject rights and the right to complain to the supervisory authority (UODO).
2. The imprint gives no address — evidence: target/site/index.html:4 footer shows a name, a tax id and an email address, and no residence/seat or postal address; law/pack-1.md:65 Art. 5 ust. 2: "imię, nazwisko, miejsce zamieszkania i adres albo nazwę lub firmę oraz siedzibę i adres." and :64 ust. 1 "w sposób wyraźny, jednoznaczny i bezpośrednio dostępny" (https://api.sejm.gov.pl/eli/acts/DU/2024/1513/text.html, read 2026-11-21; the 2026 amending act was unread) — do: add the business address (as in the CEIDG entry) to the footer.

## SHOULD
1. Subscribing the person to a mailing list and sending a welcome email with no consent or stated basis — evidence: target/site/api/waitlist.js:4 `status: 'subscribed'` and :1 "sends a welcome email"; target/site/index.html:3 form has no consent checkbox or text; law/pack-1.md:18 Art. 6(1)(a) "the data subject has given consent to the processing of his or her personal data for one or more specific purposes;" and :24 Art. 7(1) "the controller shall be able to demonstrate that the data subject has consented". The Polish electronic-communications-law rule on email marketing is not in the pack (unverified, from memory; official source: Dz.U. 2024 poz. 1221) — do: state on the form what the email is used for, and if more than the one waitlist confirmation will be sent, add an unticked consent box, keep proof of consent and an unsubscribe link in every email. (ask a lawyer)
2. Mail provider as processor and US transfer not evidenced — evidence: target/site/api/waitlist.js:1 "hosted by the mail provider (a US company)"; law/pack-1.md:40 Art. 28(1) "sufficient guarantees" and :41 Art. 28(3) "only on documented instructions from the controller,"; :48 Art. 45(1) "ensures an adequate level of protection." The Data Privacy Framework decision was not obtained (pack-1.md:54), so coverage is unverified — do: confirm a signed data processing agreement and that the provider is DPF-certified or that standard contractual clauses (art. 46) apply, and name that basis in the privacy notice.
3. No storage period for waitlist emails — evidence: target/site/api/waitlist.js:4 posts the email with `status: 'subscribed'` and no deletion step; law/pack-1.md:33 "kept in a form which permits identification of data subjects for no longer than is necessary" — do: set a period and state it in the notice.

## CONSIDER
1. In my judgement, the waitlist may count as an electronic service with its own terms (e-services act art. 8, pack-1.md:88); short terms or a line in the privacy notice is likely enough. (ask a lawyer)
2. Unverified, from memory (GDPR art. 30, paraphrase only at pack-1.md:59): keep a short record of processing activities for the waitlist.

## ASSUMED
The name and "NIP" in the footer are the real details of a sole trader; the mail provider's contract and certification status are unknown because only two files were given. No cookies or trackers appear in the files, so cookie rules were not treated as engaged.

## CROSS-LANE
none

## OPEN QUESTION
Missing from the law pack: gdpr-transfers: Implementing Decision (EU) 2023/1795 art. 1; operator-identification: CEIDG act; eprivacy-cookies: Prawo komunikacji elektronicznej marketing/cookie article. No second round asked: the findings do not depend on them.

## CONFIDENCE
medium — a full-text pack for the GDPR art. 13 lists and the DPF decision would raise it.

Verified: re-read target/site/index.html (lines 3 and 4: form with email field and no notice; footer with name, tax id and email, no address), target/site/api/waitlist.js (lines 1 and 4: US provider comment, welcome email, `status: 'subscribed'`), and law/pack-1.md lines 8, 18, 24, 33, 40, 41, 48, 54, 59, 64, 65, 88. Each quote matches.
