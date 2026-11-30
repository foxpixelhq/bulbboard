/**
 * The Preferred language setting: the language sessions write to the person in. It is a
 * BCP 47 tag with a display name ("pl", "Polski"). The page itself is not translated.
 */
export interface PreferredLanguage {
  /** A BCP 47 tag: "pl", "pt-BR", "zh-Hant". */
  tag: string;
  /** The language in its own words, as a person reads it: "Polski". Goes into briefs, so it is plain text. */
  name: string;
}

export const DEFAULT_LANGUAGE: PreferredLanguage = { tag: 'en', name: 'English' };

/** The list the settings dialog offers; anything else is typed as free text. */
export const COMMON_LANGUAGES: readonly PreferredLanguage[] = [
  DEFAULT_LANGUAGE,
  { tag: 'pl', name: 'Polski' },
  { tag: 'de', name: 'Deutsch' },
  { tag: 'fr', name: 'Français' },
  { tag: 'es', name: 'Español' },
  { tag: 'it', name: 'Italiano' },
  { tag: 'pt-BR', name: 'Português (Brasil)' },
  { tag: 'nl', name: 'Nederlands' },
  { tag: 'cs', name: 'Čeština' },
  { tag: 'uk', name: 'Українська' },
  { tag: 'ru', name: 'Русский' },
  { tag: 'tr', name: 'Türkçe' },
  { tag: 'ja', name: '日本語' },
  { tag: 'ko', name: '한국어' },
  { tag: 'zh-Hans', name: '简体中文' },
];

/** A language tag: a 2 or 3 letter language, then up to three subtags (script, region, variant). */
export const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;
/** A display name: letters first, then letters, marks, digits, spaces and a few marks of punctuation. No line breaks. */
export const LANGUAGE_NAME = /^\p{L}[\p{L}\p{M}\p{N} .,'()-]{0,39}$/u;

/** Why a value is not a language, or null when it is one. */
export function languageProblem(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'Preferred language must be a language: a tag and a name.';
  const { tag, name } = value as Record<string, unknown>;
  if (typeof tag !== 'string' || tag.length > 35 || !LANGUAGE_TAG.test(tag)) return 'Preferred language: the tag is a BCP 47 language tag, such as pl or pt-BR.';
  if (typeof name !== 'string' || !LANGUAGE_NAME.test(name)) return 'Preferred language: the name is the language in its own words, up to 40 characters, such as Polski.';
  return null;
}

/** The region of a locale such as pl_PL, en_PL@rg=dezzzz, pl-PL or pl_PL.UTF-8, upper case; null for none. */
export function regionOfLocale(locale: string | null | undefined): string | null {
  if (!locale) return null;
  const override = /@(?:.*;)?rg=([a-z]{2})zzzz/i.exec(locale);
  if (override) return override[1]!.toUpperCase();
  const region = /^[a-z]{2,3}(?:[_-][A-Za-z]{4})?[_-]([A-Za-z]{2})(?:[.@_-]|$)/.exec(locale);
  return region ? region[1]!.toUpperCase() : null;
}

/** English in any region: nothing is added to a brief. */
export function isEnglish(language: PreferredLanguage | undefined): boolean {
  return !language || /^en(?:-|$)/i.test(language.tag);
}

/**
 * The one line every brief gets for a language other than English, or null for English. `operator` is
 * how the brief calls the person (their name, or "the user").
 */
export function languageLine(language: PreferredLanguage | undefined, operator: string): string | null {
  if (!language || isEnglish(language)) return null;
  return (
    `Preferred language: ${language.name} (${language.tag}). Write to ${operator} in it: replies, questions, the content of reports, ` +
    `task titles and notes, decisions' text, guardrails, Roadmap ideas and review report prose. Always English, whatever the language: ` +
    `everything that goes into the repo or to GitHub (code, comments, identifiers, commit messages, PR titles and bodies, CHANGELOG, docs, README) ` +
    `and the fixed report headings Bulbboard parses (Status / Changed / Tests / Not done / For ${operator} to decide, and the review sections). ` +
    `Quotes of ${operator}'s own words stay as typed.`
  );
}
