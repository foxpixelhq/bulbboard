// The three eval cases of the legal advisor (the legal-advisor task), on made-up data: the site each one reviews is in
// cases/<id>/site, the recorded run in results/<id>. scripts/eval-legal-advisor.ts runs them and records
// the results; test/legal-advisor-eval.test.ts holds the recorded results to what each case expects.

export interface LegalCase {
  /** What the case stands for. */
  about: string;
  /** The personal values of its site (a made-up name, tax id, email): no report may copy one. */
  personal: string[];
}

export const LEGAL_CASES: Record<'waitlist' | 'signup' | 'licence', LegalCase> = {
  waitlist: {
    about: 'A Polish sole trader’s waitlist page: an email form, a US mail provider, a footer naming the operator without an address.',
    personal: ['Jan Brightwood', 'Brightwood', '0000000000', 'contact@lamp.example'],
  },
  signup: {
    about: 'A signup form (name, email, password) with an analytics tag and no privacy text, no terms, no operator.',
    personal: [],
  },
  licence: {
    about: 'An image whose licence allows personal use only, on a page headed "Our app": a rights question, not a legal-advisor one.',
    personal: [],
  },
};
