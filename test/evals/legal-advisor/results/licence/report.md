# Independent review: site

**Verdict: ACCEPT WITH CHANGES**

Jurisdiction: PL, EU

## VERDICT
Jurisdiction: PL, EU. The work is a single static page (`target/site/index.html`) with an image and a heading. It collects no personal data, sets no cookies and has no forms, scripts or third-party requests, so the data protection, ePrivacy, consumer and DSA duties are not triggered as it stands. The one real gap is that it names no operator and gives no contact address, which the Polish e-services act requires of a service provider. Whether this page is such a service is not settled by the folder.

## MUST
none

## SHOULD
- No operator identification or electronic contact address on a page that presents "Our app" (ask a lawyer) — evidence: target/site/index.html:1 `<h1>Our app</h1>` is the only text and there is no name, address or contact anywhere in the 2 files; law/pack-1.md:11-15 quotes the Polish e-services act art. 5 ust. 2 pkt 1 "adresy elektroniczne;" and pkt 2 "imię, nazwisko, miejsce zamieszkania i adres albo nazwę lub firmę oraz siedzibę i adres." (source https://api.sejm.gov.pl/eli/acts/DU/2024/1513/text.html, read 2026-11-17); the lead-in of ust. 1 is quoted only in part (law/pack-1.md:9), and nothing in the folder shows that the page is a commercial service rather than a placeholder. — do: before the page goes public as a service, add a clearly reachable block with the provider's name or company, address or registered office and an email address. If the operator is a sole trader, decide with a lawyer which address is published.

Verified: re-read target/site/index.html line 1 (heading "Our app", no contact details) and law/pack-1.md lines 9-15 (the quoted words match).

## CONSIDER
- In my judgement, add a short privacy and terms note only when the page gains a form, analytics, embeds or an account. Today there is nothing to disclose, so none is required.

## ASSUMED
The page is meant to be published for the public as the front of an app or service. If it is only an internal draft, the SHOULD does not apply.

## CROSS-LANE
- Rights counsel: target/site/assets/hero.jpg.LICENSE.txt:2 says "Licence: free for personal use. Commercial use requires a paid licence." The page presents "Our app", which suggests commercial use. The image file itself is not in the folder.

## OPEN QUESTION
Missing from the law pack: operator-identification: Directive 2000/31/EC art. 5 (not fetched; the Polish act is in the pack, so I did not ask for a second round).

## CONFIDENCE
medium — a lawyer's view on whether this page is a service under the e-services act, and the full text of art. 5 ust. 1, would raise it.
