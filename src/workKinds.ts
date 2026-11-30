/**
 * The kinds of work the orchestrator's planning-work skill (src/planningWork.ts) sorts a request into, and
 * the council each kind gets. One table: the skill's kinds.md is written from it, and `--kind` on
 * council-review and council-analysis (src/review.ts) reads it, so the plan and the code never disagree.
 */
export interface WorkKind {
  id: string;
  name: string;
  /** What falls under it, for the skill's table. */
  examples: string;
  /** The reviewer preset (reviewers/presets) for the analysis and for a milestone's council. */
  preset: string;
  /**
   * Whether a council analysis comes before the work: always, never, or when the skill's rule says so
   * (something new, risky or hard to undo).
   */
  analysis: 'always' | 'by-rule' | 'never';
  /** The seats of a milestone council, when the milestone gets one. */
  councilSeats: number;
  /** Why every milestone of this kind gets a council, not only a risky one; null when only a risky one does. */
  alwaysCouncil: string | null;
}

export const WORK_KINDS: readonly WorkKind[] = [
  { id: 'feature', name: 'Feature', examples: 'a new feature, module, command or setting', preset: 'code', analysis: 'always', councilSeats: 3, alwaysCouncil: null },
  { id: 'bug', name: 'Bug', examples: 'a fix of something that worked, or should have', preset: 'code', analysis: 'by-rule', councilSeats: 2, alwaysCouncil: null },
  { id: 'refactor', name: 'Refactor', examples: 'the same behaviour, better code: names, structure, tests, tech debt', preset: 'code', analysis: 'by-rule', councilSeats: 3, alwaysCouncil: null },
  {
    id: 'migration',
    name: 'Migration',
    examples: 'a data format, storage, a framework or dependency swap, a version upgrade',
    preset: 'code',
    analysis: 'always',
    councilSeats: 3,
    alwaysCouncil: 'it is hard to undo',
  },
  { id: 'docs', name: 'Docs and text', examples: 'READMEs, guides, reference; an article, a letter, copy', preset: 'docs', analysis: 'never', councilSeats: 2, alwaysCouncil: null },
  { id: 'ux', name: 'UX and interface', examples: 'a screen, a flow, a component, the words on them', preset: 'ux', analysis: 'by-rule', councilSeats: 3, alwaysCouncil: null },
  { id: 'game', name: 'Game', examples: 'a game or a change to one: mechanics, levels, engine work', preset: 'game', analysis: 'by-rule', councilSeats: 3, alwaysCouncil: null },
  {
    id: 'kids',
    name: 'For children',
    examples: 'anything a child will use or watch: an episode, a class, a book, an app',
    preset: 'kids',
    analysis: 'always',
    councilSeats: 3,
    alwaysCouncil: 'a child receives it',
  },
  { id: 'ai', name: 'AI and prompts', examples: 'prompts, skills, agents, a feature built on a model', preset: 'ai', analysis: 'by-rule', councilSeats: 3, alwaysCouncil: null },
  {
    id: 'publish',
    name: 'Publication',
    examples: 'text, images, video or audio about to leave the machine: a post, a release note, a store page',
    preset: 'publish',
    analysis: 'by-rule',
    councilSeats: 3,
    alwaysCouncil: 'it leaves the machine',
  },
  { id: 'research', name: 'Research', examples: 'a question answered with a report; nothing in a repo changes', preset: 'text', analysis: 'never', councilSeats: 1, alwaysCouncil: null },
];

export const WORK_KIND_IDS = WORK_KINDS.map((k) => k.id);

export function workKind(id: string): WorkKind | null {
  return WORK_KINDS.find((k) => k.id === id) ?? null;
}

/**
 * The preset a kind gives. Docs and text is `docs` for a change in a repo and `text` for a file or folder,
 * as the choice by what is reviewed has it (autoPreset).
 */
export function presetOfKind(kind: WorkKind, target: 'ref' | 'path' | 'plan'): string {
  if (kind.id === 'docs' && target === 'path') return 'text';
  return kind.preset;
}

/**
 * What makes a change risky, said the same way in the skill, CLAUDE.md and reference/review.md: the
 * milestone gate adds a council for it, and the analysis rule counts it.
 */
export const RISKY = 'security, money, personal data, the build or release, or three or more modules';
/** What the words in RISKY mean, for the files that have room to say it. */
export const RISKY_TERMS =
  'Security is authentication, secrets, permissions or input from outside; a module is a top-level source folder or a package.';

export type Risk = 'security' | 'money' | 'personal-data' | 'build-or-release' | 'many-modules';

/** What the orchestrator knows about a milestone when it plans it: the facts the analysis rule and the risk rule read. */
export interface WorkFacts {
  kind: string;
  /** The user asked for an analysis of this request. */
  asked?: boolean;
  /** The user declined one for this request. */
  declined?: boolean;
  /** It adds something others will build on: a new module, screen, game mechanic, agent or prompt. */
  buildsOn?: boolean;
  /** What of RISKY it touches. */
  touches?: Risk[];
  /** It changes a data format or storage, or the architecture. */
  dataOrArchitecture?: boolean;
  /** It is hard to undo: a migration, a public API or file format, anything published. */
  hardToUndo?: boolean;
  /** The plan marked it for a council at the gate. */
  councilMarked?: boolean;
}

/**
 * The analysis rule of the planning-work skill, in the order the skill states it: the user's ask wins, then
 * what rules an analysis out (the user declined, or the kind says no), then what calls for one.
 */
export function analysisDecision(facts: WorkFacts): { analysis: boolean; because: string } {
  const kind = workKind(facts.kind);
  if (!kind) throw new Error(`No kind ${facts.kind}.`);
  if (facts.asked) return { analysis: true, because: 'asked for' };
  if (facts.declined) return { analysis: false, because: 'declined' };
  if (kind.analysis === 'never') return { analysis: false, because: 'the kind says no' };
  if (kind.analysis === 'always') return { analysis: true, because: 'the kind says always' };
  if (facts.buildsOn) return { analysis: true, because: 'rule a: others build on it' };
  if ((facts.touches ?? []).length > 0 || facts.dataOrArchitecture) return { analysis: true, because: 'rule b: risky' };
  if (facts.hardToUndo) return { analysis: true, because: 'rule c: hard to undo' };
  return { analysis: false, because: 'no rule holds' };
}

/**
 * The milestone gate: always the one-seat check against the task, and a council when the risk rule holds,
 * `--preset security` for a change that touches security, else the milestone's kind. The commands as the
 * orchestrator types them.
 */
export function gateDecision(facts: WorkFacts): { commands: string[]; council: boolean } {
  const kind = workKind(facts.kind);
  if (!kind) throw new Error(`No kind ${facts.kind}.`);
  const on = kind.id === 'research' ? '<report file>' : '<branch> --repo <repo>';
  const check = `review ${on} --task <id>`;
  const touches = facts.touches ?? [];
  const council = kind.alwaysCouncil !== null || touches.length > 0 || facts.councilMarked === true;
  if (!council) return { commands: [check], council };
  const by = touches.includes('security') ? '--preset security' : `--kind ${kind.id}`;
  return { commands: [check, `${check} ${by} --seats ${kind.councilSeats}`], council };
}

/** Worked cases, shown in kinds.md and checked by the tests: what the rules give for a few common requests. */
export const WORKED_CASES: Array<{ request: string; facts: WorkFacts }> = [
  { request: 'Fix a typo in the README', facts: { kind: 'docs' } },
  { request: 'A release note for the store page, about to be published', facts: { kind: 'docs', hardToUndo: true } },
  { request: 'Move the task list from JSON to SQLite', facts: { kind: 'migration', dataOrArchitecture: true } },
  { request: 'Fix a crash when the list is empty', facts: { kind: 'bug' } },
  { request: 'Fix how the login reads its token', facts: { kind: 'bug', touches: ['security'] } },
  { request: 'Add a moving platform to the platformer', facts: { kind: 'game', buildsOn: true } },
  { request: 'Rename a helper inside one module', facts: { kind: 'refactor' } },
];

/** The task details the planning-work skill writes: a `Kind: <id>` line and an `## Acceptance criteria` section. */
export interface PlanDetails {
  kind: WorkKind | null;
  /** The word on the `Kind:` line as written, also when it is no kind of the table; null without one. */
  kindName: string | null;
  /** The section's text without its heading, up to the next heading; null when there is none or it is empty. */
  criteria: string | null;
}

const KIND_LINE = /^Kind:[ \t]*(\S+)[ \t]*$/im;
const CRITERIA_HEADING = /^#{1,3}\s*Acceptance criteria\s*:?\s*$/im;

/**
 * Reads what the plan wrote into a task's details. The `Kind:` line counts only in the head of the details,
 * before the first heading, where the skill writes it: one in the brief or the criteria is text.
 */
export function planDetails(details: string | null): PlanDetails {
  if (details === null) return { kind: null, kindName: null, criteria: null };
  const firstHeading = /^#{1,3}\s/m.exec(details);
  const head = firstHeading ? details.slice(0, firstHeading.index) : details;
  const kindName = KIND_LINE.exec(head)?.[1]?.toLowerCase() ?? null;
  const heading = CRITERIA_HEADING.exec(details);
  let criteria: string | null = null;
  if (heading) {
    const rest = details.slice(heading.index + heading[0].length);
    const next = /^#{1,3}\s/m.exec(rest);
    const body = (next ? rest.slice(0, next.index) : rest).trim();
    criteria = body === '' ? null : body;
  }
  return { kind: kindName === null ? null : workKind(kindName), kindName, criteria };
}
