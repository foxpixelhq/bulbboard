import { readFile } from 'node:fs/promises';
import { DEFAULT_AGENT } from './agentChoice.ts';
import { ENV_PREFIX, envSource } from './brand.ts';
import { DEFAULT_HANDOFF_AT } from './handoff.ts';
import { COMMON_LANGUAGES, DEFAULT_LANGUAGE, type PreferredLanguage, languageProblem } from './language.ts';
import { KEEP_AWAKE_MODES, type KeepAwakeMode } from './keepAwake.ts';
import { DEFAULT_FINDINGS_DIR, expandHome } from './paths.ts';
import { isRecord } from './parsers/errors.ts';
import { serial } from './serial.ts';
import { writeAtomically } from './store.ts';
import { MAX_SLOTS } from './heavyRun.ts';
import { MAX_TRUNKS, type MacSize, PACE_KEYS, type PaceValues, type PaceView, macSize, paceLevels, paceView } from './workPace.ts';

/** When a change takes effect. */
export type Apply = 'now' | 'new-sessions' | 'restart';

export const GROUPS = {
  you: 'You',
  repos: 'Repos',
  sessions: 'Sessions Bulbboard starts',
  orchestrator: 'Orchestrator',
  review: 'Independent review',
  limits: 'Limits',
  cleanup: 'Stopped sessions',
  updates: 'Updates',
  server: 'Server',
} as const;

/** One sentence for each group: what the Settings dialog shows under its name while the section is folded. */
export const GROUP_SUMMARIES = {
  you: 'Your name, your language, notifications and the Team offers.',
  repos: 'Which folders are searched for repos, and how deep.',
  sessions: 'Agent, model, effort and how the orchestrator ships a branch.',
  orchestrator: 'When the orchestrator hands over to a fresh one.',
  review: 'How many reviewers, which roles, how deep and on which model.',
  limits: 'How hard Bulbboard works this Mac, and where plan usage pauses new work.',
  cleanup: 'When stopped background sessions are removed, and how much of their files is kept.',
  updates: 'Which version runs, whether a newer one is out, and the restart onto a newer build.',
  server: 'The findings folder and the port.',
} as const satisfies Record<keyof typeof GROUPS, string>;

interface Common {
  label: string;
  help: string;
  group: keyof typeof GROUPS;
  apply: Apply;
  /**
   * The environment variable that overrides the file, after its prefix (src/brand.ts): 'PORT' is
   * BULBBOARD_PORT, or PORT under the old prefix (src/brand.ts). A setting set there is locked on the page.
   */
  env?: string;
  /**
   * Kept in the settings file, but not a field of the settings dialog: another part of the page sets it, and this
   * says where. A setting has one place to change it, so a setting with this has no field in the dialog.
   */
  offDialog?: string;
}

export type SettingSpec =
  | (Common & { kind: 'text'; default: string; pattern: RegExp; maxLength: number; placeholder?: string; /** What a refused value is told, when the text is not a name. */ invalid?: string })
  | (Common & { kind: 'number'; default: number; min: number; max: number; step: number; offAtZero?: boolean; unit?: string })
  | (Common & { kind: 'choice'; default: string; options: ReadonlyArray<{ value: string; label: string }> })
  | (Common & { kind: 'path'; default: string })
  | (Common & { kind: 'language'; default: PreferredLanguage; common: readonly PreferredLanguage[] })
  | (Common & { kind: 'paths'; default: readonly string[] })
  | (Common & { kind: 'names'; default: readonly string[] });

/** The keepAwake choices as the settings dialog words them, one for each of KEEP_AWAKE_MODES. */
const KEEP_AWAKE_LABELS = {
  off: 'Off: the Mac sleeps as usual',
  'while-working': 'While sessions work, and 2 minutes after',
  always: 'Always, while Bulbboard runs',
} as const satisfies Record<KeepAwakeMode, string>;

/**
 * Every setting in one table. The settings dialog, environment overrides, validation and the
 * "restart needed" notice all come from it, so adding a setting is one entry here.
 */
export const SETTINGS = {
  operatorName: {
    kind: 'text',
    group: 'you',
    label: 'Your name',
    help: 'What sessions call you; empty means "the user".',
    default: '',
    pattern: /^\p{L}[\p{L} .'-]{0,39}$/u,
    maxLength: 40,
    placeholder: 'the user',
    apply: 'new-sessions',
    env: 'OPERATOR',
  },
  preferredLanguage: {
    kind: 'language',
    group: 'you',
    label: 'Preferred language',
    help: 'The language sessions write to you in; code, commits and docs stay English.',
    default: DEFAULT_LANGUAGE,
    common: COMMON_LANGUAGES,
    apply: 'new-sessions',
  },
  notifications: {
    kind: 'choice',
    group: 'you',
    label: 'Notifications',
    help: 'macOS notifications while Bulbboard runs.',
    default: 'waiting',
    options: [
      { value: 'waiting', label: 'When a session waits for you or work pauses' },
      { value: 'all', label: 'Also when a background session finishes' },
      { value: 'off', label: 'Off' },
    ],
    apply: 'now',
  },
  roots: {
    kind: 'paths',
    group: 'repos',
    label: 'Repo folders',
    help: 'Folders whose git repos are listed, one per line.',
    default: ['~/Developer'],
    apply: 'now',
    env: 'ROOTS',
  },
  turnedOffSkills: {
    kind: 'names',
    group: 'repos',
    label: 'Built-in skills turned off',
    help: 'Skills Bulbboard ships that you turned off on the Agents page.',
    default: [],
    apply: 'now',
    offDialog: 'Agents page',
  },
  scanDepth: {
    kind: 'number',
    group: 'repos',
    label: 'Folder depth',
    help: 'How many folder levels below each repo folder are searched for repos.',
    default: 2,
    min: 1,
    max: 4,
    step: 1,
    apply: 'now',
  },
  agent: {
    kind: 'choice',
    group: 'sessions',
    label: 'Agent',
    help: 'The agent that runs the sessions: Claude Code; others are planned, not supported yet.',
    default: DEFAULT_AGENT,
    options: [{ value: 'claude', label: 'Claude Code' }],
    apply: 'new-sessions',
  },
  defaultModel: {
    kind: 'choice',
    group: 'sessions',
    label: 'Model',
    help: "Passed as --model only when no one passes one; an orchestrator's choice for its workers wins.",
    default: '',
    options: [
      { value: '', label: 'Claude Code default' },
      { value: 'fable', label: 'Fable' },
      { value: 'opus', label: 'Opus' },
      { value: 'opus[1m]', label: 'Opus, 1M context' },
      { value: 'sonnet', label: 'Sonnet' },
      { value: 'sonnet[1m]', label: 'Sonnet, 1M context' },
      { value: 'haiku', label: 'Haiku' },
    ],
    apply: 'new-sessions',
  },
  defaultEffort: {
    kind: 'choice',
    group: 'sessions',
    label: 'Effort',
    help: 'Passed as --effort when no one passes one.',
    default: '',
    options: [
      { value: '', label: 'Claude Code default' },
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra high' },
      { value: 'max', label: 'Max' },
    ],
    apply: 'new-sessions',
  },
  designAgentModel: {
    kind: 'choice',
    group: 'sessions',
    label: 'Design agent model',
    help: 'The model of a worker started with --role design-principal, when no one passes --model.',
    default: 'opus',
    options: [
      { value: '', label: 'Same as Model' },
      { value: 'fable', label: 'Fable' },
      { value: 'opus', label: 'Opus' },
      { value: 'opus[1m]', label: 'Opus, 1M context' },
      { value: 'sonnet', label: 'Sonnet' },
      { value: 'sonnet[1m]', label: 'Sonnet, 1M context' },
      { value: 'haiku', label: 'Haiku' },
    ],
    apply: 'new-sessions',
  },
  designAgentEffort: {
    kind: 'choice',
    group: 'sessions',
    label: 'Design agent effort',
    help: 'The effort of a worker started with --role design-principal, when no one passes --effort.',
    default: 'high',
    options: [
      { value: '', label: 'Same as Effort' },
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra high' },
      { value: 'max', label: 'Max' },
    ],
    apply: 'new-sessions',
  },
  designAgentSkills: {
    kind: 'text',
    group: 'sessions',
    label: 'Design agent skills',
    help: 'The skills the design agent loads when you have them, separated by commas; empty means the default.',
    default: 'apple-design, frontend-design:frontend-design',
    pattern: /^[\w.-]+(:[\w.-]+)?(, ?[\w.-]+(:[\w.-]+)?)*$/,
    maxLength: 200,
    placeholder: 'apple-design, frontend-design:frontend-design',
    invalid: 'Design agent skills: skill names (a plugin skill as plugin:skill) separated by commas, up to 200 characters.',
    apply: 'new-sessions',
  },
  designSystemFile: {
    kind: 'text',
    group: 'sessions',
    label: 'Design system file',
    help: 'The file in the repo the design agent holds its work to; empty means docs/design-system.md.',
    default: 'docs/design-system.md',
    pattern: /^(?![/~])(?!.*\.\.)[\w@.+/-]+$/,
    maxLength: 200,
    placeholder: 'docs/design-system.md',
    invalid: 'Design system file: a path inside the repo, such as docs/design-system.md (no spaces, no .., not starting with / or ~), up to 200 characters.',
    apply: 'new-sessions',
  },
  compactAt: {
    kind: 'number',
    group: 'sessions',
    label: 'Compact at',
    help: 'Context size at which sessions compact; 0 leaves it to Claude Code.',
    default: 0,
    min: 100_000,
    max: 1_000_000,
    step: 50_000,
    offAtZero: true,
    unit: 'tokens',
    apply: 'new-sessions',
  },
  deliveryFlow: {
    kind: 'choice',
    group: 'sessions',
    label: 'Shipping a branch',
    help: "How the orchestrator ships a worker's finished branch, always after your yes.",
    default: 'pull-request',
    options: [
      { value: 'pull-request', label: 'Pull request' },
      { value: 'local-merge', label: 'Local merge, then push' },
    ],
    apply: 'new-sessions',
  },
  autoMerge: {
    kind: 'choice',
    group: 'sessions',
    label: 'Merge pull requests when CI is green',
    help: "The orchestrator may turn on GitHub's auto-merge for your pull request once its gate has no MUST.",
    default: 'off',
    options: [
      { value: 'off', label: 'Off: you merge' },
      { value: 'on', label: 'On' },
    ],
    apply: 'now',
  },
  syncMain: {
    kind: 'choice',
    group: 'sessions',
    label: 'Merge main without asking',
    help: 'Lets a worker bring main into its own branch with bulbboard sync-main, without asking.',
    default: 'off',
    options: [
      { value: 'off', label: 'Off: the worker asks you' },
      { value: 'on', label: 'On' },
    ],
    apply: 'now',
  },
  pushBranch: {
    kind: 'choice',
    group: 'sessions',
    label: 'Push and open pull requests without asking',
    help: 'Lets a worker push its own branch and open or update its pull request; merging stays with you.',
    default: 'off',
    options: [
      { value: 'off', label: 'Off: the worker asks you' },
      { value: 'on', label: 'On' },
    ],
    apply: 'now',
  },
  configHold: {
    kind: 'choice',
    group: 'sessions',
    label: "Hold worker starts after a change to Claude Code's configuration until I look",
    help: 'Off, Health only lists the change; on, workers wait until you acknowledge it there or in the chat.',
    default: 'off',
    options: [
      { value: 'off', label: 'Off: Health lists it' },
      { value: 'on', label: 'On' },
    ],
    apply: 'now',
  },
  handoffAt: {
    kind: 'number',
    group: 'orchestrator',
    label: 'Hand off at',
    help: 'Context size at which the orchestrator is asked to hand over to a fresh one; 0 never asks.',
    default: DEFAULT_HANDOFF_AT,
    min: 100_000,
    max: 1_000_000,
    step: 50_000,
    offAtZero: true,
    unit: 'tokens',
    apply: 'now',
  },
  reviewSeats: {
    kind: 'number',
    group: 'review',
    label: 'Reviewers',
    help: 'How many reviewers a review has when you name no preset or roles.',
    default: 1,
    min: 1,
    max: 10,
    step: 1,
    apply: 'now',
  },
  reviewPreset: {
    kind: 'choice',
    group: 'review',
    label: 'Preset',
    help: 'Which roles a review uses when you name none.',
    default: 'auto',
    options: [
      { value: 'auto', label: 'Auto, by what is reviewed' },
      { value: 'code', label: 'Code' },
      { value: 'security', label: 'Security' },
      { value: 'docs', label: 'Documentation' },
      { value: 'text', label: 'Text and editing' },
      { value: 'publish', label: 'Before publishing' },
      { value: 'ux', label: 'UX and interface' },
      { value: 'game', label: 'Game' },
      { value: 'kids', label: 'For children' },
      { value: 'ai', label: 'AI features and prompts' },
      { value: 'full', label: 'Full council' },
    ],
    apply: 'now',
  },
  reviewDepth: {
    kind: 'choice',
    group: 'review',
    label: 'Depth',
    help: "The review session's effort, and how many findings each reviewer reports.",
    default: 'medium',
    options: [
      { value: 'low', label: 'Low: up to 3 findings each' },
      { value: 'medium', label: 'Medium: up to 6 findings each' },
      { value: 'high', label: 'High: up to 10 findings each' },
      { value: 'max', label: 'Max: no limit, highest effort' },
    ],
    apply: 'now',
  },
  reviewModel: {
    kind: 'choice',
    group: 'review',
    label: 'Reviewer model',
    help: 'The model each reviewer runs on; Opus and Fable cost the most plan usage.',
    default: 'sonnet',
    options: [
      { value: 'sonnet', label: 'Sonnet' },
      { value: 'haiku', label: 'Haiku' },
      { value: 'opus', label: 'Opus' },
      { value: 'fable', label: 'Fable' },
      { value: 'role', label: "Each role's own" },
    ],
    apply: 'now',
  },
  reviewMergeModel: {
    kind: 'choice',
    group: 'review',
    label: 'Merge model',
    help: "The model of the session that merges a council's reports.",
    default: '',
    options: [
      { value: '', label: 'Same as the reviewers' },
      { value: 'sonnet', label: 'Sonnet' },
      { value: 'haiku', label: 'Haiku' },
      { value: 'opus', label: 'Opus' },
      { value: 'fable', label: 'Fable' },
    ],
    apply: 'now',
  },
  reviewContext: {
    kind: 'choice',
    group: 'review',
    label: 'Context',
    help: 'What reviewers see besides the change: nothing, the docs, or the whole repo.',
    default: 'none',
    options: [
      { value: 'none', label: 'None: the change and the code' },
      { value: 'docs', label: 'Docs: plus README, docs and commit subjects' },
      { value: 'full', label: 'Full: the whole repo' },
    ],
    apply: 'now',
  },
  reviewJurisdiction: {
    kind: 'choice',
    group: 'review',
    label: 'Jurisdiction',
    help: "Whose law the legal advisor reviews against; Auto is this computer's region plus the EU.",
    default: '',
    options: [
      { value: '', label: "Auto: this computer's region plus the EU" },
      { value: 'PL+EU', label: 'Poland and the EU' },
      { value: 'EU', label: 'The EU only' },
    ],
    apply: 'now',
  },
  maxBackground: {
    kind: 'number',
    group: 'limits',
    label: 'Trunks',
    unit: 'sessions at once',
    help: 'The most background sessions that run at once; more wait in the queue on Activity.',
    default: 6,
    min: 1,
    max: MAX_TRUNKS,
    step: 1,
    apply: 'now',
  },
  adaptToMac: {
    kind: 'choice',
    group: 'limits',
    label: 'Adapt to the Mac',
    help: 'Starts only as many new background sessions as the Mac takes now.',
    default: 'on',
    options: [
      { value: 'on', label: 'On' },
      { value: 'off', label: 'Off: only Trunks counts' },
    ],
    apply: 'now',
  },
  busyLoadPercent: {
    kind: 'number',
    group: 'limits',
    label: 'Busy at CPU',
    help: 'The busy share of the CPU at which no new session starts; 100% is every core.',
    default: 85,
    min: 25,
    max: 400,
    step: 5,
    unit: '% of cores',
    apply: 'now',
  },
  minFreeMemoryPercent: {
    kind: 'number',
    group: 'limits',
    label: 'Keep memory free',
    help: 'No new session starts while less memory than this is free.',
    default: 20,
    min: 5,
    max: 60,
    step: 1,
    unit: '%',
    apply: 'now',
  },
  heavyRunSlots: {
    kind: 'number',
    group: 'limits',
    label: 'Heavy-run slots',
    unit: 'heavy commands at once',
    help: 'How many heavy commands (tests, builds) run at once across all sessions; the rest wait.',
    default: 2,
    min: 1,
    max: MAX_SLOTS,
    step: 1,
    apply: 'now',
  },
  heavyRunLimitMinutes: {
    kind: 'number',
    group: 'limits',
    label: 'Heavy-run time limit',
    unit: 'minutes per heavy command',
    help: 'How long one heavy command may hold its slot before it is ended; 0 sets no limit.',
    default: 60,
    min: 1,
    max: 1_440,
    step: 1,
    offAtZero: true,
    apply: 'now',
  },
  workerSubagents: {
    kind: 'number',
    group: 'limits',
    label: 'Subagents per worker',
    unit: 'at a time',
    help: "How many subagents a worker may run at a time, said in its brief; 0 says nothing.",
    default: 0,
    min: 1,
    max: 16,
    step: 1,
    offAtZero: true,
    apply: 'new-sessions',
  },
  maxTerminals: {
    kind: 'number',
    group: 'limits',
    label: 'Terminal tabs',
    help: 'How many terminal tabs may be open at once.',
    default: 8,
    min: 1,
    max: 16,
    step: 1,
    apply: 'now',
  },
  pauseAtFiveHour: {
    kind: 'number',
    group: 'limits',
    label: 'Pause at 5-hour usage',
    help: 'The 5-hour usage at which Bulbboard stops starting and messaging sessions; 0 never pauses.',
    default: 80,
    min: 50,
    max: 100,
    step: 1,
    offAtZero: true,
    unit: '%',
    apply: 'now',
  },
  pauseAtWeek: {
    kind: 'number',
    group: 'limits',
    label: 'Pause at weekly usage',
    help: 'The weekly usage at which Bulbboard stops starting and messaging sessions; 0 never pauses.',
    default: 80,
    min: 50,
    max: 100,
    step: 1,
    offAtZero: true,
    unit: '%',
    apply: 'now',
  },
  continueAfterLimit: {
    kind: 'choice',
    group: 'limits',
    label: 'Continue after the limit resets',
    help: 'Types "continue" into the sessions a plan limit stopped, once it resets.',
    default: 'on',
    options: [
      { value: 'on', label: 'On' },
      { value: 'off', label: 'Off: you type "continue" yourself' },
    ],
    apply: 'now',
  },
  hideTeamOffers: {
    kind: 'choice',
    group: 'you',
    label: 'Hide Team offers',
    help: 'Takes the Team section and its entry in the navigation off the page.',
    default: 'off',
    options: [
      { value: 'off', label: 'Off: show the Team section' },
      { value: 'on', label: 'On: hide it' },
    ],
    apply: 'now',
  },
  keepAwake: {
    kind: 'choice',
    group: 'sessions',
    offDialog: 'Keep awake button in the toolbar and rail, and the ⌘K palette',
    label: 'Keep awake',
    help: 'Keeps this computer from sleeping mid-reply (caffeinate on a Mac, systemd-inhibit on Linux).',
    default: 'off' satisfies KeepAwakeMode,
    options: KEEP_AWAKE_MODES.map((value) => ({ value, label: KEEP_AWAKE_LABELS[value] })),
    apply: 'now',
  },
  removeStoppedAfterDays: {
    kind: 'number',
    group: 'cleanup',
    label: 'Remove stopped after',
    help: 'A stopped background session idle for longer than this is removed; 0 never removes by age.',
    default: 3,
    min: 1,
    max: 365,
    step: 1,
    offAtZero: true,
    unit: 'days',
    apply: 'now',
  },
  keepStoppedPerRepo: {
    kind: 'number',
    group: 'cleanup',
    label: 'Stopped sessions kept per repo',
    help: 'How many of the newest stopped background sessions stay in each repo; 0 keeps any number.',
    default: 10,
    min: 1,
    max: 100,
    step: 1,
    offAtZero: true,
    apply: 'now',
  },
  archiveMaxGb: {
    kind: 'number',
    group: 'cleanup',
    label: 'Archive size limit',
    help: 'Files kept from removed sessions: past this size the oldest are deleted; 0 sets no limit.',
    default: 2,
    min: 1,
    max: 500,
    step: 1,
    offAtZero: true,
    unit: 'GB',
    apply: 'now',
  },
  archiveKeepDays: {
    kind: 'number',
    group: 'cleanup',
    label: 'Keep archived files for',
    help: 'Files kept from a removed session are deleted this long after it; 0 never deletes by age.',
    default: 30,
    min: 1,
    max: 365,
    step: 1,
    offAtZero: true,
    unit: 'days',
    apply: 'now',
  },
  findingsDir: {
    kind: 'path',
    group: 'server',
    label: 'Findings folder',
    help: 'Where findings are saved and the Inbox reads them: an empty Inbox, or your existing findings.',
    default: DEFAULT_FINDINGS_DIR,
    apply: 'now',
    env: 'FINDINGS_DIR',
  },
  checkForUpdates: {
    kind: 'choice',
    group: 'updates',
    label: 'Check for updates',
    help: 'Looks for a newer Bulbboard every 6 hours; off stops the checks.',
    default: 'on',
    options: [
      { value: 'on', label: 'On' },
      { value: 'off', label: 'Off: only when I press Check now' },
    ],
    apply: 'now',
  },
  autoRestart: {
    kind: 'choice',
    group: 'updates',
    label: 'Restart onto a newer build',
    help: 'Restarts onto a newer Bulbboard on disk once its files stay unchanged and nothing would be cut off.',
    default: 'on',
    options: [
      { value: 'on', label: 'On' },
      { value: 'off', label: 'Off: only when I press Restart to update' },
    ],
    apply: 'now',
  },
  port: {
    kind: 'number',
    group: 'server',
    label: 'Port',
    help: 'Port on 127.0.0.1; the page link and the CLI follow it after a restart.',
    default: 4747,
    min: 1024,
    max: 65535,
    step: 1,
    apply: 'restart',
    env: 'PORT',
  },
} as const satisfies Record<string, SettingSpec>;

export type SettingKey = keyof typeof SETTINGS;
/** A setting's value: a choice is one of its options' values, so code reading it needs no cast. */
type ValueOf<S> = S extends { kind: 'number' }
  ? number
  : S extends { kind: 'paths' | 'names' }
    ? string[]
    : S extends { kind: 'language' }
      ? PreferredLanguage
      : S extends { kind: 'choice'; options: ReadonlyArray<{ value: infer V }> }
        ? V
        : string;
export type Settings = { -readonly [K in SettingKey]: ValueOf<(typeof SETTINGS)[K]> };
/** A setting as the page gets it in the report: its spec without `pattern` (a RegExp does not survive JSON), and its key. */
export type SpecView = (SettingSpec extends infer S ? (S extends SettingSpec ? Omit<S, 'pattern'> : never) : never) & { key: SettingKey };
export type Source = 'env' | 'file' | 'default';

export interface SettingsReport {
  file: string;
  values: Settings;
  sources: Record<SettingKey, Source>;
  /** Restart settings whose saved value differs from the one the server started with. */
  restartNeeded: SettingKey[];
  specs: SpecView[];
  /** Work pace: the level the knobs read as, the table of levels and the Mac they are sized to (src/workPace.ts). */
  workPace: PaceView;
  groups: typeof GROUPS;
  /** One sentence for each group, shown under its name while the section is folded. */
  summaries: typeof GROUP_SUMMARIES;
  /** Values in the file or environment that were ignored, with the reason. */
  problems: string[];
}

export type UpdateResult = { ok: true } | { ok: false; code: 'invalid' | 'locked'; message: string };

const KEYS = Object.keys(SETTINGS) as SettingKey[];
const isKey = (key: string): key is SettingKey => Object.hasOwn(SETTINGS, key);
/** A setting that no longer exists and is carried over once (SettingsStore.#migrateReviewLang) instead of reported as unknown. */
const RETIRED_REVIEW_LANG = 'reviewLang';
/** The one pause line for both plan windows, before the 5-hour and the weekly window got a line each (SettingsStore.#migratePause). */
const RETIRED_PAUSE = 'pauseAtPercent';
const PAUSE_KEYS = ['pauseAtFiveHour', 'pauseAtWeek'] as const satisfies readonly SettingKey[];
/** A skill's folder name: what a built-in skill is called, so no path separators or spaces. */
const isSkillName = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,59}$/i.test(value);
const isPath = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 400 && (value.startsWith('/') || value === '~' || value.startsWith('~/'));

/** Why a value is not allowed for a setting, or null when it is. */
export function settingProblem(key: SettingKey, value: unknown): string | null {
  const spec: SettingSpec = SETTINGS[key];
  switch (spec.kind) {
    case 'text':
      if (typeof value !== 'string') return `${spec.label} must be text.`;
      if (value === '' || (value.length <= spec.maxLength && spec.pattern.test(value))) return null;
      return spec.invalid ?? `${spec.label}: use letters, spaces, dots, apostrophes or dashes, up to ${spec.maxLength} characters.`;
    case 'number': {
      if (typeof value !== 'number' || !Number.isInteger(value)) return `${spec.label} must be a whole number.`;
      if (spec.offAtZero && value === 0) return null;
      if (value < spec.min || value > spec.max || (value - spec.min) % spec.step !== 0) {
        const steps = spec.step === 1 ? '' : ` in steps of ${spec.step.toLocaleString('en')}`;
        const off = spec.offAtZero ? ', or 0 for off' : '';
        return `${spec.label} must be between ${spec.min.toLocaleString('en')} and ${spec.max.toLocaleString('en')}${steps}${off}.`;
      }
      return null;
    }
    case 'choice':
      return spec.options.some((o) => o.value === value) ? null : `${spec.label} must be one of the listed choices.`;
    case 'language':
      return languageProblem(value);
    case 'path':
      return isPath(value) ? null : `${spec.label} must be a full path, starting with / or ~/.`;
    case 'paths':
      if (!Array.isArray(value) || value.length === 0 || value.length > 20) return `${spec.label}: give 1 to 20 folders.`;
      return value.every(isPath) ? null : `${spec.label}: each folder must be a full path, starting with / or ~/.`;
    case 'names':
      if (!Array.isArray(value) || value.length > 50) return `${spec.label}: give at most 50 names.`;
      return value.every(isSkillName) && new Set(value).size === value.length ? null : `${spec.label}: each name must be a skill's folder name, once.`;
  }
}

/** A language as {tag, name} in that order, trimmed, so the saved file and the default compare equal; anything else as it is. */
function cleanLanguage(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const { tag, name } = value as Record<string, unknown>;
  return typeof tag === 'string' && typeof name === 'string' ? { tag: tag.trim(), name: name.trim() } : value;
}

function fromEnv(key: SettingKey, text: string): unknown {
  const spec: SettingSpec = SETTINGS[key];
  if (spec.kind === 'number') return /^\d+$/.test(text) ? Number(text) : text;
  if (spec.kind === 'paths') return text.split(':').filter(Boolean);
  return text;
}

function defaults(): Settings {
  const values = {} as Record<SettingKey, unknown>;
  for (const key of KEYS) {
    const value = SETTINGS[key].default;
    values[key] = structuredClone(value);
  }
  return values as Settings;
}

/**
 * Settings resolved as environment, then the settings file, then the default. A value that fails
 * validation is skipped (and reported), so one bad entry never stops the server.
 */
/** Whether the 6-hourly update check runs on its own: the one place the "Check for updates" setting is read. */
export const updateChecksOn = (settings: Pick<SettingsStore, 'get'>): boolean => settings.get('checkForUpdates') === 'on';
/** The restart onto a newer build on disk, by itself (src/updates.ts, restartOntoNewer). */
export const autoRestartOn = (settings: Pick<SettingsStore, 'get'>): boolean => settings.get('autoRestart') === 'on';

export class SettingsStore {
  readonly file: string;
  #env: NodeJS.ProcessEnv;
  #saved: Partial<Record<SettingKey, unknown>> = {};
  /** What the retired reviewLang held in the file; undefined when the file never had it. */
  #retiredReviewLang: unknown = undefined;
  /** What the retired pauseAtPercent held in the file; undefined when the file never had it. */
  #retiredPause: unknown = undefined;
  #values: Settings = defaults();
  #sources = {} as Record<SettingKey, Source>;
  /** The variable each setting from the environment was read from, with its prefix. */
  #envNames: Partial<Record<SettingKey, string>> = {};
  #started: Settings;
  #problems: string[] = [];
  /** One update at a time: each starts from what the one before saved. */
  #updates = serial();
  /** The Mac the Work pace levels are sized to; the tests pass their own. */
  #mac: MacSize;

  private constructor(file: string, env: NodeJS.ProcessEnv, saved: Record<string, unknown>, fileProblem: string | null, mac: MacSize) {
    this.file = file;
    this.#env = env;
    this.#mac = mac;
    if (fileProblem) this.#problems.push(fileProblem);
    for (const [key, value] of Object.entries(saved)) {
      if (isKey(key)) this.#saved[key] = value;
      else if (key === RETIRED_REVIEW_LANG) this.#retiredReviewLang = value;
      else if (key === RETIRED_PAUSE) this.#retiredPause = value;
      else this.#problems.push(`${file}: unknown setting "${key}" ignored.`);
    }
    this.#migrateReviewLang();
    this.#migratePause();
    this.#resolve();
    this.#started = structuredClone(this.#values);
  }

  static async load(file: string, env: NodeJS.ProcessEnv = process.env, mac: MacSize = macSize()): Promise<SettingsStore> {
    let text: string | null = null;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      // No settings file yet: defaults apply.
    }
    if (text === null) return new SettingsStore(file, env, {}, null, mac);
    try {
      const raw: unknown = JSON.parse(text);
      if (!isRecord(raw)) return new SettingsStore(file, env, {}, `${file} must hold a JSON object; using defaults.`, mac);
      const store = new SettingsStore(file, env, raw, null, mac);
      // The retired Report language and Pause at plan usage are gone from the file once they have been carried over.
      if (store.#retiredReviewLang !== undefined || store.#retiredPause !== undefined) {
        await writeAtomically(file, `${JSON.stringify(store.#saved, null, 2)}\n`, 0o600).catch(() => undefined);
      }
      return store;
    } catch {
      return new SettingsStore(file, env, {}, `${file} is not valid JSON; using defaults.`, mac);
    }
  }

  /**
   * "Report language" (reviewLang) was a second language setting beside Preferred language: reviews now follow
   * Preferred language. A Polish choice becomes Preferred language Polish when that is still the default
   * (English); any other choice is dropped, as Preferred language already says what the person wants.
   */
  #migrateReviewLang(): void {
    if (this.#retiredReviewLang !== 'pl') return;
    const saved = this.#saved.preferredLanguage;
    if (saved !== undefined && JSON.stringify(cleanLanguage(saved)) !== JSON.stringify(DEFAULT_LANGUAGE)) return;
    this.#saved.preferredLanguage = COMMON_LANGUAGES.find((l) => l.tag === 'pl');
  }

  /**
   * "Pause at plan usage" (pauseAtPercent) was one line for both plan windows: it becomes the line of each, the
   * 5-hour and the weekly one, so nothing is lost. A window that already has a line of its own in the file keeps
   * it. A value that is not allowed is dropped and reported, as any bad value in the file is.
   */
  #migratePause(): void {
    if (this.#retiredPause === undefined) return;
    const problem = settingProblem('pauseAtFiveHour', this.#retiredPause);
    if (problem) {
      this.#problems.push(`${this.file}: "${RETIRED_PAUSE}" ${String(this.#retiredPause)} could not be carried over (${problem}) Using the defaults.`);
      return;
    }
    for (const key of PAUSE_KEYS) if (!(key in this.#saved)) this.#saved[key] = this.#retiredPause;
  }

  get<K extends SettingKey>(key: K): Settings[K] {
    return this.#values[key];
  }

  /** The repo folders with ~ expanded, without repeats. */
  roots(): string[] {
    return [...new Set(this.#values.roots.map(expandHome))];
  }

  findingsDir(): string {
    return expandHome(this.#values.findingsDir);
  }

  operator(): string {
    return this.#values.operatorName || 'the user';
  }

  /**
   * Validates every change first; nothing is saved unless all of them are allowed. Updates made at
   * the same time are applied one after another, so none is lost.
   */
  update(changes: Record<string, unknown>): Promise<UpdateResult> {
    return this.#updates(() => this.#update(changes));
  }

  async #update(changes: Record<string, unknown>): Promise<UpdateResult> {
    const next = { ...this.#saved };
    for (const [key, value] of Object.entries(changes)) {
      if (!isKey(key)) return { ok: false, code: 'invalid', message: `There is no setting called "${key}".` };
      const spec: SettingSpec = SETTINGS[key];
      if (this.#sources[key] === 'env' && JSON.stringify(value) !== JSON.stringify(this.#values[key])) {
        return { ok: false, code: 'locked', message: `${spec.label} is set by ${this.#envName(key)}; change it there.` };
      }
      if (this.#sources[key] === 'env') continue;
      const clean = spec.kind === 'text' && typeof value === 'string' ? value.trim() : spec.kind === 'language' ? cleanLanguage(value) : value;
      const problem = settingProblem(key, clean);
      if (problem) return { ok: false, code: 'invalid', message: problem };
      if (JSON.stringify(clean) === JSON.stringify(spec.default)) delete next[key];
      else next[key] = clean;
    }
    await writeAtomically(this.file, `${JSON.stringify(next, null, 2)}\n`, 0o600);
    this.#saved = next;
    this.#problems = [];
    this.#resolve();
    return { ok: true };
  }

  /**
   * Work pace: sets every knob of a level in one update (so nothing is saved unless all of them are allowed).
   * The level is never stored: it reads back from the knobs (report().workPace). Custom writes nothing, so
   * the detailed values stay. None of the five knobs has an environment variable, so none can be locked (a test
   * holds that: a knob that gets one needs a check here first).
   */
  applyPace(id: string): Promise<UpdateResult> {
    return this.#updates(async () => {
      if (id === 'custom') return { ok: true };
      const level = paceLevels(this.#mac).find((l) => l.id === id);
      if (!level) return { ok: false, code: 'invalid', message: `There is no Work pace called "${id}".` };
      return this.#update({ ...level.values });
    });
  }

  /** The variable a setting is read from: the one that was set, else the name with the current prefix. */
  #envName(key: SettingKey): string {
    return this.#envNames[key] ?? `${ENV_PREFIX}${(SETTINGS[key] as SettingSpec).env ?? ''}`;
  }

  report(): SettingsReport {
    return {
      file: this.file,
      values: structuredClone(this.#values),
      sources: { ...this.#sources },
      restartNeeded: KEYS.filter(
        (key) => SETTINGS[key].apply === 'restart' && JSON.stringify(this.#values[key]) !== JSON.stringify(this.#started[key]),
      ),
      specs: KEYS.map((key): SpecView => {
        const { pattern: _pattern, ...rest } = SETTINGS[key] as SettingSpec & { pattern?: RegExp };
        return { key, ...rest, ...(rest.env ? { env: this.#envName(key) } : {}) };
      }),
      workPace: paceView(PACE_KEYS.reduce((values, key) => ({ ...values, [key]: this.#values[key] }), {} as PaceValues), this.#mac),
      groups: GROUPS,
      summaries: GROUP_SUMMARIES,
      problems: [...this.#problems],
    };
  }

  #resolve(): void {
    const values = defaults() as Record<SettingKey, unknown>;
    for (const key of KEYS) {
      const spec: SettingSpec = SETTINGS[key];
      this.#sources[key] = 'default';
      if (key in this.#saved) {
        const problem = settingProblem(key, this.#saved[key]);
        if (problem) this.#problems.push(`${this.file}: ${problem} Using the default.`);
        else {
          values[key] = this.#saved[key];
          this.#sources[key] = 'file';
        }
      }
      const set = spec.env ? envSource(this.#env, spec.env) : null;
      if (set) this.#envNames[key] = set.name;
      else delete this.#envNames[key];
      if (set) {
        const value = fromEnv(key, set.value);
        const problem = settingProblem(key, value);
        if (problem) this.#problems.push(`${set.name}: ${problem} Ignored.`);
        else {
          values[key] = value;
          this.#sources[key] = 'env';
        }
      }
    }
    this.#values = values as Settings;
  }
}
