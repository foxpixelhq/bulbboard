// The made-up agent and skill matrix the demo (src/demo.ts) answers agents.matrix with: the same shape the
// server builds (src/agentMatrix.ts), with made-up names, so the Agents section can be tried without
// reading anything from a Mac.
import type { AgentMatrixResult, Cell, Matrix, MatrixColumn, MatrixRow, OriginKind } from './agentMatrix.ts';
import { type BuiltIn, type OriginGroup, type PluginInfo, type Removal, type Source, NO_DEFINITION_WHY, ROLE_NO_TURN_OFF, sourceId } from './agentOrigin.ts';

const DAY = 86_400_000;

interface Spec {
  name: string;
  kind: OriginKind;
  /** "built in", "user", "plugin qa", "project payments-api", ... */
  origin: string;
  description: string;
  full?: string;
  files?: string[];
  model?: string;
  tools?: string;
  /** Where it is defined: every column, the orchestrator's only, or these repos. */
  where: 'all' | 'orchestrator' | string[];
  /** Where it comes from, when the kind alone does not say (Bulbboard's setup skill). */
  group?: OriginGroup;
  /** Where a linked file really is. */
  linkTo?: string;
  /** Uses by column: a repo's name, "orchestrator" or "reviews", with the days since the last use. */
  uses?: Record<string, number>;
  lastDaysAgo?: number;
  /** A skill of Bulbboard's that is turned off: defined nowhere, listed from the package. */
  off?: boolean;
}

const AGENTS: Spec[] = [
  { name: 'general-purpose', kind: 'built-in', origin: 'built in', description: 'Open-ended work in several steps: looking things up in the code, answering a question, making a change.', tools: 'All tools', where: 'all', uses: { orchestrator: 9, 'payments-api': 14, storefront: 6, reviews: 5, 'design-system': 2 }, lastDaysAgo: 0 },
  { name: 'Explore', kind: 'built-in', origin: 'built in', description: 'Looks through the code without changing it, for questions that span many files.', tools: 'All except Edit, Write, NotebookEdit', where: 'all', uses: { 'payments-api': 7, storefront: 3, 'data-pipeline': 1 }, lastDaysAgo: 1 },
  { name: 'Plan', kind: 'built-in', origin: 'built in', description: 'Works out how to build something before any code is written; makes no edits.', tools: 'All except Edit, Write, NotebookEdit', where: 'all', uses: { storefront: 2 }, lastDaysAgo: 4 },
  { name: 'statusline-setup', kind: 'built-in', origin: 'built in', description: 'Sets up the status line in your Claude Code settings.', model: 'sonnet', tools: 'Read, Edit', where: 'all' },
  { name: 'claude-code-guide', kind: 'built-in', origin: 'built in', description: 'Explains how Claude Code, its Agent SDK and the Claude API work.', tools: 'Bash, Read, WebFetch, WebSearch', where: 'all', uses: { orchestrator: 1 }, lastDaysAgo: 11 },
  { name: 'web-fetch', kind: 'built-in', origin: 'built in', description: 'Reads a public web page and reports what the caller asked about it.', tools: 'WebFetch', where: 'all' },
  { name: 'code-reviewer', kind: 'user', origin: 'user', description: 'Reviews a diff for bugs and missing tests.', full: 'Reviews a diff for bugs and missing tests. Reports only what it can point to in the code, ranked by how likely it is to bite.', files: ['~/.claude/agents/code-reviewer.md'], model: 'opus', tools: 'Read, Grep, Glob', where: 'all', uses: { 'payments-api': 4, 'design-system': 1 }, lastDaysAgo: 2 },
  { name: 'release-notes', kind: 'user', origin: 'user', description: 'Drafts release notes from merged pull requests.', files: ['~/.claude/agents/release-notes.md'], where: 'all' },
  { name: 'qa:ticket-scout', kind: 'plugin', origin: 'plugin qa', description: 'Reads a ticket and lists what to check before it is done.', files: ['~/.claude/plugins/cache/market/qa/1.0.0/agents/ticket-scout.md'], tools: 'Read, Grep', where: 'all', uses: { storefront: 3 }, lastDaysAgo: 6 },
  { name: 'ledger-auditor', kind: 'project', origin: 'project payments-api', description: 'Checks that every change to ledger code keeps debits and credits balanced.', files: ['~/Code/payments-api/.claude/agents/ledger-auditor.md'], model: 'sonnet', where: ['payments-api'], uses: { 'payments-api': 6 }, lastDaysAgo: 3 },
  { name: 'checkout-tester', kind: 'project', origin: 'project storefront', description: 'Walks the checkout flow in a browser and reports what breaks.', files: ['~/Code/storefront/.claude/agents/checkout-tester.md'], where: ['storefront'] },
  { name: 'staff-engineer', kind: 'review-role', origin: 'Bulbboard review role', description: 'Owns the design: boundaries, naming and what will hurt in a year.', files: ['~/Code/bulbboard/reviewers/roles/staff-engineer.md'], model: 'opus', where: 'orchestrator' },
  { name: 'security-engineer', kind: 'review-role', origin: 'Bulbboard review role', description: 'Looks for ways in: input that is trusted, secrets that leak, permissions that are too wide.', files: ['~/Code/bulbboard/reviewers/roles/security-engineer.md'], where: 'orchestrator' },
  { name: 'qa-architect', kind: 'review-role', origin: 'Bulbboard review role', description: 'Judges whether the tests would fail if the code were wrong.', files: ['~/Code/bulbboard/reviewers/roles/qa-architect.md'], where: 'orchestrator' },
  { name: 'council-seat', kind: 'none', origin: 'no definition on disk', description: '', uses: { reviews: 4 }, lastDaysAgo: 9, where: [] },
  { name: 'council-accessibility', kind: 'none', origin: 'no definition on disk', description: '', uses: { reviews: 10 }, lastDaysAgo: 23, where: [] },
  { name: 'docs-scout', kind: 'none', origin: 'no definition on disk', description: '', uses: { reviews: 3 }, lastDaysAgo: 26, where: [] },
  { name: 'seat-a', kind: 'none', origin: 'no definition on disk', description: '', uses: { reviews: 2 }, lastDaysAgo: 27, where: [] },
];

const SKILLS: Spec[] = [
  { name: 'bulbboard-park-finding', kind: 'user', group: 'bulbboard', origin: 'user', description: 'Use when a session notices a bug, a UX problem or tech debt outside its current task.', full: "Use when a session notices a bug, UX problem, security lead, missing test or tech debt outside its current task. Parks it in Bulbboard's findings inbox with its evidence instead of fixing it on the current branch.", files: ['~/.claude/skills/bulbboard-park-finding/SKILL.md'], where: 'all', uses: { 'payments-api': 12, storefront: 8, 'design-system': 3, orchestrator: 2 }, lastDaysAgo: 0 },
  { name: 'bulbboard-council-review', kind: 'user', group: 'bulbboard', origin: 'user', description: 'Use when the user asks for a review of finished work, or before a change that touches security or money is proposed for merging.', files: ['~/.claude/skills/bulbboard-council-review/SKILL.md'], where: 'all', uses: { orchestrator: 3, storefront: 1 }, lastDaysAgo: 2 },
  { name: 'bulbboard-backlog-cleanup', kind: 'user', group: 'bulbboard', origin: 'user', description: 'Use when a plan item is done and accepted, before the next one starts.', files: ['~/Code/bulbboard/skills/bulbboard-backlog-cleanup/SKILL.md'], where: [], off: true },
  { name: 'shell-helpers', kind: 'user', origin: 'user', description: 'Small shell recipes this Mac uses: aliases, a safer rm, the PATH.', files: ['~/.claude/skills/shell-helpers/SKILL.md'], linkTo: '~/dotfiles/claude/skills/shell-helpers', where: 'all', uses: { orchestrator: 1 }, lastDaysAgo: 8 },
  { name: 'apple-design', kind: 'user', origin: 'user', description: 'Interface design and motion in the manner of Apple, for the web.', files: ['~/.claude/skills/apple-design/SKILL.md'], where: 'all', uses: { 'design-system': 2 }, lastDaysAgo: 5 },
  { name: 'superpowers:test-driven-development', kind: 'plugin', origin: 'plugin superpowers', description: 'Use when implementing any feature or bugfix, before writing implementation code.', files: ['~/.claude/plugins/cache/market/superpowers/7.0.2/skills/test-driven-development/SKILL.md'], where: 'all', uses: { 'payments-api': 9, storefront: 4 }, lastDaysAgo: 0 },
  { name: 'superpowers:systematic-debugging', kind: 'plugin', origin: 'plugin superpowers', description: 'Use when encountering any bug, test failure or unexpected behavior, before proposing fixes.', files: ['~/.claude/plugins/cache/market/superpowers/7.0.2/skills/systematic-debugging/SKILL.md'], where: 'all', uses: { 'payments-api': 5 }, lastDaysAgo: 1 },
  { name: 'superpowers:brainstorming', kind: 'plugin', origin: 'plugin superpowers', description: 'Use this before any creative work: new features, components or behavior.', files: ['~/.claude/plugins/cache/market/superpowers/7.0.2/skills/brainstorming/SKILL.md'], where: 'all' },
  { name: 'deploy-preview', kind: 'project', origin: 'project storefront', description: 'Deploys the current branch to a preview URL and reports it.', files: ['~/Code/storefront/.claude/skills/deploy-preview/SKILL.md'], tools: 'Bash(npm run preview:*)', where: ['storefront'], uses: { storefront: 3 }, lastDaysAgo: 2 },
  { name: 'loop', kind: 'none', origin: 'no definition on disk', description: '', where: [], uses: { orchestrator: 4, 'payments-api': 1 }, lastDaysAgo: 3 },
  { name: 'claude-api', kind: 'none', origin: 'no definition on disk', description: '', where: [], uses: { storefront: 2 }, lastDaysAgo: 13 },
];

/** The made-up plugins' marketplaces. */
const PLUGINS: Record<string, PluginInfo> = {
  qa: { name: 'qa', key: 'qa@acme-tools', marketplace: 'acme-tools', source: 'https://github.com/acme/claude-tools', scope: 'user' },
  superpowers: { name: 'superpowers', key: 'superpowers@claude-plugins-official', marketplace: 'claude-plugins-official', source: 'https://github.com/anthropics/claude-plugins-official', scope: 'user' },
};

const SETUP_NOTE = 'Turning it off moves its folder into the archive. Setup, updates and Health then leave it out, and you can turn it on again here.';

/** Where a made-up definition comes from and whether it may be deleted, by the rules of src/agentOrigin.ts. */
function demoSource(kind: Matrix['kind'], s: Spec): Source | null {
  if (s.kind === 'none') return null;
  const file = s.files?.[0] ?? null;
  const entry = file && kind === 'skills' && file.endsWith('/SKILL.md') ? file.slice(0, -'/SKILL.md'.length) : file;
  const id = sourceId({ kind, type: s.kind, file, name: s.name });
  const refuse = (reason: string, commands: string[] = []): Removal => ({ allowed: false, reason, commands });
  const base = { id, file, linkTo: s.linkTo ?? null, plugin: null, why: null, builtin: null as BuiltIn | null };
  switch (s.kind) {
    case 'built-in':
      return { ...base, group: 'claude-code', label: 'built in', removal: refuse('Built into Claude Code; it cannot be deleted.') };
    case 'review-role':
      return { ...base, builtin: { state: 'on', turnOff: { allowed: false, reason: ROLE_NO_TURN_OFF } }, group: 'review-role', label: 'review role', removal: refuse("This is part of Bulbboard itself (~/Code/bulbboard): deleting it would change Bulbboard's own files, and an update would put it back.") };
    case 'plugin': {
      const plugin = PLUGINS[s.origin.replace(/^plugin /, '')] ?? null;
      const commands = plugin ? [`claude plugin disable ${plugin.key}`, `claude plugin uninstall ${plugin.key}`] : [];
      const reason = `Part of plugin ${plugin?.name ?? s.origin}. It goes only with the whole plugin: disable the plugin (it can be enabled again) or uninstall it with Claude Code’s own command, in a terminal. Sessions that run keep it until /reload-plugins.`;
      return { ...base, plugin, group: 'web', label: s.origin, removal: refuse(reason, commands) };
    }
    default: {
      const label = s.kind === 'user' ? 'user' : s.origin;
      if (s.linkTo) return { ...base, group: 'yours', label, removal: refuse(`${entry} is a link to ${s.linkTo}. Bulbboard does not delete links that point elsewhere; remove it yourself if you mean to.`) };
      const what = kind === 'skills' ? 'folder' : 'file';
      if (s.group === 'bulbboard') {
        const turnOff: BuiltIn['turnOff'] = s.off ? { allowed: false, reason: 'It is turned off already.' } : { allowed: true, target: entry ?? '', note: SETUP_NOTE };
        const reason = s.off ? 'It is turned off: sessions do not see it. Turn it on to copy it into ~/.claude/skills again.' : 'Built in: Bulbboard’s setup installs it, so deleting it would only have setup copy it back. Turn it off instead.';
        return { ...base, builtin: { state: s.off ? 'off' : 'on', turnOff }, group: 'bulbboard', label: s.off ? 'built in, turned off' : 'built in', removal: refuse(reason) };
      }
      const note = s.kind === 'project' ? `It lies in the repo ${s.origin.replace(/^project /, '')}. If git tracks it there, the move shows up as a deleted file in that repo; Undo puts it back, or git restore does.` : null;
      return { ...base, group: 'yours', label, removal: { allowed: true, target: entry ?? '', what, note } };
    }
  }
}

function matrix(kind: Matrix['kind'], specs: Spec[], columns: MatrixColumn[], repoNames: Map<string, string>, now: number): Matrix {
  const idOf = (key: string) => (key === 'orchestrator' || key === 'reviews' ? key : repoNames.get(key));
  const rows: MatrixRow[] = specs.map((s) => {
    const cells: Cell[] = columns.map((c) => {
      const repoName = [...repoNames].find(([, id]) => id === c.id)?.[0];
      const available =
        s.where === 'all' ||
        (s.where === 'orchestrator' && c.kind === 'orchestrator') ||
        (Array.isArray(s.where) && repoName !== undefined && s.where.includes(repoName));
      const key = c.kind === 'repo' ? repoName : c.id;
      const uses = s.uses && key !== undefined ? (s.uses[key] ?? 0) : 0;
      return { uses, available };
    });
    // A use in a repo the demo does not show counts as elsewhere.
    const elsewhere = Object.entries(s.uses ?? {}).reduce((sum, [key, n]) => sum + (idOf(key) === undefined ? n : 0), 0);
    const total = cells.reduce((sum, c) => sum + c.uses, 0) + elsewhere;
    const source = demoSource(kind, s);
    return {
      name: s.name,
      description: s.description,
      fullDescription: s.full ?? s.description,
      origin: s.origin,
      origins: [s.origin],
      originKind: s.kind,
      group: source?.group ?? 'unknown',
      groupWhy: source ? null : NO_DEFINITION_WHY,
      sources: source ? [source] : [],
      files: s.files ?? [],
      model: s.model ?? null,
      tools: s.tools ?? null,
      total,
      elsewhere,
      lastUsed: total > 0 ? now - (s.lastDaysAgo ?? 0) * DAY - 37 * 60_000 : null,
      cells,
    };
  });
  rows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return { kind, columns, rows };
}

/** The demo's matrices, for the repos it shows (by path and name), as of `now`. */
export function demoAgentMatrix(repos: Array<{ path: string; name: string }>, now: number): AgentMatrixResult {
  const sorted = [...repos].sort((a, b) => a.name.localeCompare(b.name));
  const columns: MatrixColumn[] = [
    { id: 'orchestrator', label: 'Orchestrator', kind: 'orchestrator' },
    ...sorted.map((r) => ({ id: r.path, label: r.name, kind: 'repo' as const })),
    { id: 'reviews', label: 'Reviews', kind: 'reviews' },
  ];
  const repoNames = new Map(sorted.map((r) => [r.name, r.path]));
  return {
    agents: matrix('agents', AGENTS, columns, repoNames, now),
    skills: matrix('skills', SKILLS, columns, repoNames, now),
    archive: '~/.config/bulbboard/archive/agents-and-skills',
    hidden: { agents: [], skills: [] },
    scan: { files: 212, filesRead: 0, bytesRead: 0, windowDays: 30, ms: 9 },
  };
}
