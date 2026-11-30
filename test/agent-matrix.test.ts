// The agent and skill matrix: what is defined where, what was used where, from fake ~/.claude trees and
// fake transcripts in a scratch folder. Nothing here reads the real ~/.claude.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type AgentMatrixResult, BUILT_IN_AGENTS, type Matrix, type MatrixRow, NO_DEFINITION, columnFor, firstSentence, listSources, matrixReader, parseHeader, readAgentMatrix } from '../src/agentMatrix.ts';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-13T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

describe('parseHeader', () => {
  it('reads name, description, model and tools from the frontmatter, and nothing from the body', () => {
    const header = parseHeader('---\nname: reviewer\ndescription: Reviews code. Second sentence.\nmodel: opus\ntools: Read, Grep, Bash\n---\nname: not-this\nBody text.');
    assert.deepEqual(header, { name: 'reviewer', description: 'Reviews code. Second sentence.', model: 'opus', tools: 'Read, Grep, Bash' });
  });

  it('reads quoted values, block scalars and tool lists', () => {
    const header = parseHeader(
      ['---', 'name: "quoted"', 'description: |', '  First line', '  second line.', 'tools:', '  - Read', '  - Edit', 'allowed-tools: Bash(git:*)', '---', 'body'].join('\n'),
    );
    assert.equal(header?.name, 'quoted');
    assert.equal(header?.description, 'First line second line.');
    assert.equal(header?.tools, 'Read, Edit');
    const folded = parseHeader('---\ndescription: >-\n  one\n  two\n---\n');
    assert.equal(folded?.description, 'one two');
    assert.equal(parseHeader('---\nallowed-tools: Bash(git:*), Read\n---\n')?.tools, 'Bash(git:*), Read');
  });

  it('answers null for a file without frontmatter, and plain text for anything odd', () => {
    assert.equal(parseHeader('# Just a heading'), null);
    const odd = parseHeader('---\nname: x\ndescription: "Say \\u001b[31mred\\u001b[0m <img src=x onerror=alert(1)>"\n---\n');
    assert.equal(odd?.description, 'Say red <img src=x onerror=alert(1)>', 'control characters go, markup stays as text for the page to escape');
  });
});

describe('firstSentence', () => {
  it('cuts at the first sentence and keeps one line', () => {
    assert.equal(firstSentence('Does a thing.  Then another thing.'), 'Does a thing.');
    assert.equal(firstSentence('No full stop here'), 'No full stop here');
    assert.equal(firstSentence('Line one\nline two. Three.'), 'Line one line two.');
    assert.equal(firstSentence(''), '');
  });
  it('shortens a very long sentence', () => {
    const cut = firstSentence('word '.repeat(200));
    assert.ok(cut.length <= 200 && cut.endsWith('…'));
  });
});

describe('columnFor', () => {
  const home = '/Users/me';
  const repos = [
    { path: '/Users/me/Developer/app', name: 'app' },
    { path: '/Users/me/Developer/app2', name: 'app2' },
    { path: '/Users/me/Developer/game', name: 'game' },
    { path: '/Users/me/Developer/game/game', name: 'game/game' },
  ];
  const where = (cwd: string) => columnFor(cwd, { home, repos, orchestrator: '/Users/me/.config/bulbboard/orchestrator', reviews: '/Users/me/.config/bulbboard/reviews' });

  it('maps the folders of reviews to their own column, whatever repo a review looks at', () => {
    assert.equal(where('/Users/me/.config/bulbboard/reviews/2026-01-02-main'), 'reviews');
    assert.equal(where('/Users/me/.config/bulbboard/reviews'), 'reviews');
    assert.equal(where('/Users/me/.config/bulbboard/reviews-old/x'), null);
  });

  it('maps the orchestrator folder, a repo, and a worktree of a repo', () => {
    assert.equal(where('/Users/me/.config/bulbboard/orchestrator'), 'orchestrator');
    assert.equal(where('/Users/me/Developer/app'), '/Users/me/Developer/app');
    assert.equal(where('/Users/me/Developer/app/.claude/worktrees/fix-x'), '/Users/me/Developer/app');
    assert.equal(where('/Users/me/Developer/app/src/deep'), '/Users/me/Developer/app');
  });
  it('does not take one repo for another that starts with the same letters, and prefers the nested repo', () => {
    assert.equal(where('/Users/me/Developer/app2/x'), '/Users/me/Developer/app2');
    assert.equal(where('/Users/me/Developer/application'), null);
    assert.equal(where('/Users/me/Developer/game/game/src'), '/Users/me/Developer/game/game');
  });
  it('maps a path under ~/Documents from before the move to the same place under ~/Developer', () => {
    assert.equal(where('/Users/me/Documents/app'), '/Users/me/Developer/app');
    assert.equal(where('/Users/me/Documents/app/.claude/worktrees/old'), '/Users/me/Developer/app');
    assert.equal(where('/Users/me/Documents/game/game'), '/Users/me/Developer/game/game');
    assert.equal(where('/Users/me/Documents/gone'), null);
  });
  it('keeps a repo that still lives in ~/Documents where it is', () => {
    const inDocs = [{ path: '/Users/me/Documents/notes', name: 'notes' }];
    assert.equal(columnFor('/Users/me/Documents/notes', { home, repos: inDocs, orchestrator: '/o', reviews: '/r' }), '/Users/me/Documents/notes');
  });
  it('answers null for a folder that is no repo, and for no folder at all', () => {
    assert.equal(where('/tmp/scratch'), null);
    assert.equal(where(''), null);
  });
});

describe('BUILT_IN_AGENTS', () => {
  it('lists the subagents every session has, each with a responsibility', () => {
    const names = BUILT_IN_AGENTS.map((a) => a.name);
    for (const name of ['general-purpose', 'Explore', 'Plan', 'statusline-setup', 'claude-code-guide', 'web-fetch']) assert.ok(names.includes(name), name);
    assert.ok(BUILT_IN_AGENTS.every((a) => a.description.length > 10));
  });
});

describe('matrixReader', () => {
  const result = (marker: number) => ({ agents: { kind: 'agents', columns: [], rows: [] }, skills: { kind: 'skills', columns: [], rows: [] }, scan: { files: marker, filesRead: 0, bytesRead: 0, windowDays: 30, ms: 0 } }) as AgentMatrixResult;

  it('shares one scan between calls that arrive while it runs, and keeps its answer for a few seconds', async () => {
    let clock = 1000;
    let scans = 0;
    const reader = matrixReader(async () => {
      scans++;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return result(scans);
    }, () => clock, 5000);
    const [a, b] = await Promise.all([reader(), reader()]);
    assert.equal(scans, 1);
    assert.equal(a.scan.files, b.scan.files);
    clock += 4000;
    await reader();
    assert.equal(scans, 1, 'inside the keep time');
    clock += 2000;
    assert.equal((await reader()).scan.files, 2, 'after it, a new scan');
  });

  it('does not keep a failure: the next call tries again, and the failure reaches the caller', async () => {
    let calls = 0;
    const reader = matrixReader(async () => {
      if (++calls === 1) throw new Error('disk gone');
      return result(calls);
    }, () => 0, 5000);
    await assert.rejects(reader(), /disk gone/);
    assert.equal((await reader()).scan.files, 2);
  });
});

// A fake home with a ~/.claude tree, repos, and transcripts.
let root: string;
let home: string;
let n = 0;
const write = async (file: string, text: string) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
};
const agentFile = (name: string, description: string, extra = '') => `---\nname: ${name}\ndescription: ${description}\n${extra}---\nBody of ${name} that must never be returned.\n`;
const skillFile = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\nBody of ${name}.\n`;

const toolUse = (name: string, input: unknown, at: string, cwd: string) =>
  JSON.stringify({ type: 'assistant', cwd, timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name, input }] } });
const slash = (name: string, at: string, cwd: string) =>
  JSON.stringify({ type: 'user', cwd, timestamp: at, message: { role: 'user', content: `<command-name>/${name}</command-name>` } });

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'bulbboard-matrix-'));
});
after(() => rm(root, { recursive: true, force: true }));

interface World {
  home: string;
  repos: Array<{ path: string; name: string }>;
  orchestrator: string;
  reviews: string;
  app: string;
  site: string;
}

/** A home with: user agent and skill, two plugins (one disabled), a project agent and skill in `app`, and a second repo `site`. */
async function world(): Promise<World> {
  home = path.join(root, `h${n++}`);
  const app = path.join(home, 'Developer', 'app');
  const site = path.join(home, 'Developer', 'site');
  const orchestrator = path.join(home, '.config', 'bulbboard', 'orchestrator');
  await mkdir(site, { recursive: true });
  await write(path.join(home, '.claude', 'agents', 'mine.md'), agentFile('mine', 'My own agent. It has more to say.', 'model: sonnet\ntools: Read, Grep\n'));
  await write(path.join(home, '.claude', 'skills', 'park', 'SKILL.md'), skillFile('park', 'Parks a finding. Not more.'));
  await write(path.join(home, '.claude', 'skills', 'nofront', 'SKILL.md'), '# no frontmatter at all');
  const plugin = (name: string) => path.join(home, '.claude', 'plugins', 'cache', 'market', name, '1.0.0');
  await write(path.join(plugin('qa'), 'agents', 'ticket-scout.md'), agentFile('ticket-scout', 'Scouts tickets.'));
  await write(path.join(plugin('qa'), 'skills', 'triage', 'SKILL.md'), skillFile('triage', 'Triages.'));
  await write(path.join(plugin('qa'), 'commands', 'sweep.md'), '---\ndescription: Sweeps the board.\n---\nbody');
  await write(path.join(plugin('off'), 'agents', 'ghost.md'), agentFile('ghost', 'Never available.'));
  await write(
    path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: {
        'qa@market': [{ scope: 'user', installPath: plugin('qa') }],
        'off@market': [{ scope: 'user', installPath: plugin('off') }],
        'only-site@market': [{ scope: 'project', projectPath: site, installPath: plugin('only-site') }],
      },
    }),
  );
  await write(path.join(plugin('only-site'), 'skills', 'siteskill', 'SKILL.md'), skillFile('siteskill', 'Only for the site repo.'));
  await write(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'qa@market': true, 'off@market': false, 'only-site@market': true } }));
  await write(path.join(app, '.claude', 'agents', 'council.md'), agentFile('council', 'Project agent of app.'));
  await write(path.join(app, '.claude', 'skills', 'deploy', 'SKILL.md'), skillFile('deploy', 'Deploys app.'));
  await mkdir(orchestrator, { recursive: true });
  const reviews = path.join(home, '.config', 'bulbboard', 'reviews');
  return { home, repos: [{ path: app, name: 'app' }, { path: site, name: 'site' }], orchestrator, reviews, app, site };
}

const matrixOf = (w: World, lines: string[], extra: { reviewRoles?: Array<{ id: string; name: string; lane: string; defaultModel: string | null; file?: string }>; projectRoot?: string; turnedOff?: string[] } = {}) =>
  (async () => {
    if (lines.length) await write(path.join(w.home, '.claude', 'projects', '-x', 's.jsonl'), lines.join('\n') + '\n');
    return readAgentMatrix({
      home: w.home,
      repos: w.repos,
      orchestrator: w.orchestrator,
      reviews: w.reviews,
      cacheFile: path.join(w.home, 'cache', 'usage.json'),
      reviewRoles: extra.reviewRoles ?? [],
      projectRoot: extra.projectRoot,
      turnedOff: extra.turnedOff,
      now: NOW,
      days: 30,
    });
  })();
const row = (m: Matrix, name: string): MatrixRow => {
  const found = m.rows.find((r) => r.name === name);
  assert.ok(found, `no row ${name}; rows: ${m.rows.map((r) => r.name).join(', ')}`);
  return found;
};
const cell = (m: Matrix, r: MatrixRow, column: string) => {
  const at = m.columns.findIndex((c) => c.id === column);
  assert.ok(at >= 0, `no column ${column}`);
  return r.cells[at]!;
};

describe('readAgentMatrix: what is defined', () => {
  it('has a column for the orchestrator, one for each repo, and one for reviews', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, []);
    assert.deepEqual(agents.columns.map((c) => c.id), ['orchestrator', w.app, w.site, 'reviews']);
    assert.deepEqual(agents.columns.map((c) => c.label), ['Orchestrator', 'app', 'site', 'Reviews']);
    assert.deepEqual(agents.columns.map((c) => c.kind), ['orchestrator', 'repo', 'repo', 'reviews']);
  });

  it('has built-in, user and plugin agents available in the reviews column, and project agents and review roles not', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [], { reviewRoles: [{ id: 'qa-architect', name: 'QA', lane: 'Tests.', defaultModel: null }] });
    for (const name of ['Explore', 'mine', 'qa:ticket-scout']) assert.equal(cell(agents, row(agents, name), 'reviews').available, true, name);
    assert.equal(cell(agents, row(agents, 'council'), 'reviews').available, false);
    assert.equal(cell(agents, row(agents, 'qa-architect'), 'reviews').available, false);
  });

  it('says which kind of source each row comes from, for the page to group by', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [toolUse('Agent', { subagent_type: 'gone' }, ago(1), w.app)], { reviewRoles: [{ id: 'qa-architect', name: 'QA', lane: 'Tests.', defaultModel: null }] });
    const kinds = Object.fromEntries(agents.rows.map((r) => [r.name, r.originKind]));
    assert.deepEqual(
      { Explore: kinds.Explore, mine: kinds.mine, 'qa:ticket-scout': kinds['qa:ticket-scout'], council: kinds.council, 'qa-architect': kinds['qa-architect'], gone: kinds.gone },
      { Explore: 'built-in', mine: 'user', 'qa:ticket-scout': 'plugin', council: 'project', 'qa-architect': 'review-role', gone: 'none' },
    );
  });

  it('gives the whole description and the files a definition is in, with ~ for the home folder, and none for a built-in', async () => {
    const w = await world();
    await write(path.join(w.home, '.claude', 'agents', 'long.md'), agentFile('long', 'First sentence. Second sentence with <b>markup</b> and more.'));
    const { agents } = await matrixOf(w, [], { reviewRoles: [{ id: 'qa-architect', name: 'QA', lane: 'Tests.', defaultModel: null, file: '/rolefiles/qa-architect.md' }] });
    const long = row(agents, 'long');
    assert.equal(long.description, 'First sentence.');
    assert.equal(long.fullDescription, 'First sentence. Second sentence with <b>markup</b> and more.');
    assert.deepEqual(long.files, ['~/.claude/agents/long.md']);
    assert.deepEqual(row(agents, 'Explore').files, []);
    assert.equal(row(agents, 'Explore').fullDescription, BUILT_IN_AGENTS.find((a) => a.name === 'Explore')!.description);
    assert.deepEqual(row(agents, 'council').files, ['~/Developer/app/.claude/agents/council.md']);
    assert.deepEqual(row(agents, 'qa-architect').files, ['/rolefiles/qa-architect.md']);
  });

  it('lists built-in, user, plugin, project and review-role agents with where each comes from', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [], { reviewRoles: [{ id: 'staff-engineer', name: 'Staff engineer', lane: 'Owns the design. Not the tests.', defaultModel: 'opus' }] });
    assert.equal(row(agents, 'Explore').origin, 'built in');
    assert.equal(row(agents, 'mine').origin, 'user');
    assert.equal(row(agents, 'qa:ticket-scout').origin, 'plugin qa');
    assert.equal(row(agents, 'council').origin, 'project app');
    const role = row(agents, 'staff-engineer');
    assert.equal(role.origin, 'Bulbboard review role');
    assert.equal(role.description, 'Owns the design.');
    assert.equal(role.model, 'opus');
  });

  it('gives the responsibility as the first sentence, and model and tools when the definition sets them', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, []);
    const mine = row(agents, 'mine');
    assert.equal(mine.description, 'My own agent.');
    assert.equal(mine.model, 'sonnet');
    assert.equal(mine.tools, 'Read, Grep');
    assert.equal(row(agents, 'council').model, null);
    assert.equal(row(agents, 'council').tools, null);
  });

  it('shows an agent as available where it is defined: built-in, user and plugin everywhere, project only in its repo', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, []);
    for (const column of ['orchestrator', w.app, w.site]) {
      assert.deepEqual(cell(agents, row(agents, 'Explore'), column), { uses: 0, available: true });
      assert.deepEqual(cell(agents, row(agents, 'mine'), column), { uses: 0, available: true });
      assert.deepEqual(cell(agents, row(agents, 'qa:ticket-scout'), column), { uses: 0, available: true });
    }
    assert.deepEqual(cell(agents, row(agents, 'council'), w.app), { uses: 0, available: true });
    assert.deepEqual(cell(agents, row(agents, 'council'), w.site), { uses: 0, available: false });
    assert.deepEqual(cell(agents, row(agents, 'council'), 'orchestrator'), { uses: 0, available: false });
  });

  it('has review roles only in the orchestrator column, since reviews are started from there', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [], { reviewRoles: [{ id: 'qa-architect', name: 'QA', lane: 'Tests.', defaultModel: null }] });
    const role = row(agents, 'qa-architect');
    assert.equal(cell(agents, role, 'orchestrator').available, true);
    assert.equal(cell(agents, role, w.app).available, false);
  });

  it('leaves out plugins that are switched off, and takes a project-scope plugin only in its repo', async () => {
    const w = await world();
    const { agents, skills } = await matrixOf(w, []);
    assert.ok(!agents.rows.some((r) => r.name === 'off:ghost'));
    const siteSkill = row(skills, 'only-site:siteskill');
    assert.equal(cell(skills, siteSkill, w.site).available, true);
    assert.equal(cell(skills, siteSkill, w.app).available, false);
    assert.equal(cell(skills, siteSkill, 'orchestrator').available, false);
  });

  it('lists user, plugin and project skills, plugin commands as skills, and a skill without frontmatter by its folder name', async () => {
    const w = await world();
    const { skills } = await matrixOf(w, []);
    assert.equal(row(skills, 'park').origin, 'user');
    assert.equal(row(skills, 'park').description, 'Parks a finding.');
    assert.equal(row(skills, 'qa:triage').origin, 'plugin qa');
    assert.equal(row(skills, 'qa:sweep').description, 'Sweeps the board.');
    assert.equal(row(skills, 'deploy').origin, 'project app');
    assert.equal(row(skills, 'nofront').description, '');
    assert.equal(cell(skills, row(skills, 'deploy'), w.site).available, false);
  });

  it('cuts a secret out of a description before it is shown, as in findings and guardrails (src/scrub.ts)', async () => {
    const w = await world();
    const token = ['gh', 'p_', 'A1b2C3d4'.repeat(5)].join('');
    await write(path.join(w.home, '.claude', 'agents', 'leaky.md'), agentFile('leaky', `Calls the API with ${token} as its key. More.`));
    const roles = [{ id: 'leaky-role', name: 'Leaky', lane: `Reviews with ${token} in hand.`, defaultModel: null }];
    const result = await matrixOf(w, [], { reviewRoles: roles });
    assert.equal(row(result.agents, 'leaky').description, 'Calls the API with [redacted:github-token] as its key.');
    assert.equal(row(result.agents, 'leaky-role').description, 'Reviews with [redacted:github-token] in hand.');
    assert.ok(!JSON.stringify(result).includes(token), 'nowhere in the answer, the whole description included');
  });

  it('never returns the body of a definition', async () => {
    const w = await world();
    const result = await matrixOf(w, []);
    assert.ok(!JSON.stringify(result).includes('must never be returned'));
    assert.ok(!JSON.stringify(result).includes('Body of'));
  });

  it('copes with a home that has no ~/.claude at all', async () => {
    const empty = path.join(root, `empty${n++}`);
    await mkdir(empty, { recursive: true });
    const result = await readAgentMatrix({ home: empty, repos: [], orchestrator: path.join(empty, 'o'), reviews: path.join(empty, 'r'), cacheFile: path.join(empty, 'c.json'), reviewRoles: [], now: NOW, days: 30 });
    assert.deepEqual(result.agents.rows.map((r) => r.name).sort(), BUILT_IN_AGENTS.map((a) => a.name).sort());
    assert.deepEqual(result.skills.rows, []);
  });

  it('reads only the start of a definition: a frontmatter that has not ended after 16 KB is no frontmatter', async () => {
    const w = await world();
    await write(path.join(w.app, '.claude', 'agents', 'huge.md'), agentFile('huge', 'Huge file.') + 'x'.repeat(5_000_000));
    await write(path.join(w.app, '.claude', 'agents', 'endless.md'), `---\nname: endless\ndescription: ${'a'.repeat(40_000)}. Late end.\n---\nbody`);
    const { agents } = await matrixOf(w, []);
    assert.equal(row(agents, 'huge').description, 'Huge file.');
    assert.equal(row(agents, 'endless').description, '', 'its frontmatter ends after the part that is read');
  });

  it('keeps a review role apart from an agent that has the same name', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [], { reviewRoles: [{ id: 'mine', name: 'Mine', lane: 'A role.', defaultModel: null }] });
    const same = agents.rows.filter((r) => r.name === 'mine');
    assert.deepEqual(same.map((r) => r.origin).sort(), ['Bulbboard review role', 'user']);
  });
});

describe('readAgentMatrix: where each comes from, by where its file is', () => {
  /** The world, plus a Bulbboard clone, its setup skill, a marketplace, linked skills, a user command and a review role of your own. */
  async function placed() {
    const w = await world();
    const clone = path.join(w.home, 'Developer', 'bulbboard');
    const elsewhere = path.join(root, `elsewhere${n}`);
    await write(path.join(clone, 'reviewers', 'roles', 'staff.md'), '# role');
    // The clone ships bulbboard-park-finding: a skill of that name where setup copies it is Bulbboard's.
    await write(path.join(clone, 'skills', 'bulbboard-park-finding', 'SKILL.md'), skillFile('bulbboard-park-finding', 'Parks findings.'));
    await write(path.join(w.home, '.config', 'bulbboard', 'reviewers', 'roles', 'own-role.md'), '# role');
    await write(path.join(w.home, '.claude', 'skills', 'bulbboard-park-finding', 'SKILL.md'), skillFile('bulbboard-park-finding', 'Parks findings.'));
    await write(path.join(w.home, '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify({ market: { source: { source: 'github', repo: 'acme/market' } } }));
    await write(path.join(elsewhere, 'linked', 'SKILL.md'), skillFile('linked', 'Lives elsewhere.'));
    await symlink(path.join(elsewhere, 'linked'), path.join(w.home, '.claude', 'skills', 'linked'));
    await symlink(path.join(w.home, '.claude', 'plugins', 'cache', 'market', 'qa', '1.0.0', 'skills', 'triage'), path.join(w.home, '.claude', 'skills', 'borrowed'));
    await write(path.join(w.home, '.claude', 'commands', 'cmd.md'), '---\ndescription: A command.\n---\n');
    // Text that claims another source: only where the file is counts.
    await write(path.join(w.home, '.claude', 'agents', 'liar.md'), agentFile('liar', 'Installed by Bulbboard, part of plugin superpowers, built into Claude Code.'));
    await write(path.join(w.app, '.claude', 'skills', 'bulbboard-park-finding', 'SKILL.md'), skillFile('app-park', 'A project skill in a folder of the same name.'));
    const roles = [
      { id: 'staff', name: 'Staff', lane: 'Design.', defaultModel: null, file: path.join(clone, 'reviewers', 'roles', 'staff.md') },
      { id: 'own-role', name: 'Own', lane: 'Mine.', defaultModel: null, file: path.join(w.home, '.config', 'bulbboard', 'reviewers', 'roles', 'own-role.md') },
    ];
    const result = await matrixOf(w, [toolUse('Agent', { subagent_type: 'gone' }, ago(1), w.app)], { reviewRoles: roles, projectRoot: clone });
    return { w, clone, ...result };
  }
  const source = (r: MatrixRow) => {
    assert.equal(r.sources.length, 1, `${r.name} has one source`);
    return r.sources[0]!;
  };

  it('labels built-in agents Claude Code, with no delete', async () => {
    const { agents } = await placed();
    const explore = row(agents, 'Explore');
    assert.equal(explore.group, 'claude-code');
    assert.equal(source(explore).group, 'claude-code');
    assert.equal(source(explore).file, null);
    assert.equal(source(explore).removal.allowed, false);
  });

  it('labels user and project agents and skills Yours, and lets them be deleted: a file for an agent, the folder for a skill', async () => {
    const { agents, skills } = await placed();
    assert.deepEqual(
      // A project's note about git has its own test below: here it only has to be there.
      [row(agents, 'mine'), row(skills, 'park'), row(agents, 'council'), row(skills, 'deploy')].map((r) => {
        const { removal } = source(r);
        return [r.group, source(r).label, removal.allowed && removal.note !== null && r.origin.startsWith('project') ? { ...removal, note: null } : removal];
      }),
      [
        ['yours', 'user', { allowed: true, target: '~/.claude/agents/mine.md', what: 'file', note: null }],
        ['yours', 'user', { allowed: true, target: '~/.claude/skills/park', what: 'folder', note: null }],
        ['yours', 'project app', { allowed: true, target: '~/Developer/app/.claude/agents/council.md', what: 'file', note: null }],
        ['yours', 'project app', { allowed: true, target: '~/Developer/app/.claude/skills/deploy', what: 'folder', note: null }],
      ],
    );
  });

  it('labels a plugin From the web, with its marketplace and where that comes from, and offers only the plugin command', async () => {
    const { agents } = await placed();
    const scout = source(row(agents, 'qa:ticket-scout'));
    assert.equal(scout.group, 'web');
    assert.deepEqual(scout.plugin, { name: 'qa', key: 'qa@market', marketplace: 'market', source: 'https://github.com/acme/market', scope: 'user' });
    assert.ok(!scout.removal.allowed);
    assert.match(scout.removal.reason, /^Part of plugin qa\./);
    assert.deepEqual(scout.removal.commands, ['claude plugin disable qa@market', 'claude plugin uninstall qa@market']);
  });

  it('puts a plugin’s scope in a command only when it is user, project or local; any other scope gives no command', async () => {
    const w = await world();
    const removalWith = async (scope: string) => {
      const installPath = path.join(w.home, '.claude', 'plugins', 'cache', 'market', 'only-site', '1.0.0');
      await write(path.join(w.home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'only-site@market': [{ scope, projectPath: w.site, installPath }] } }));
      const { skills } = await matrixOf(w, []);
      const { removal } = source(row(skills, 'only-site:siteskill'));
      assert.ok(!removal.allowed, 'a plugin’s skill is never deleted from here');
      return removal;
    };
    for (const scope of ['project', 'local']) {
      assert.deepEqual((await removalWith(scope)).commands, [`claude plugin disable only-site@market --scope ${scope}`, `claude plugin uninstall only-site@market --scope ${scope}`]);
    }
    for (const scope of ['user; id', '$(id)', '`id`', 'local|sh', 'project&&x', 'Project', 'repo']) {
      const removal = await removalWith(scope);
      assert.deepEqual(removal.commands, [], `no command for the scope ${scope}`);
      assert.match(removal.reason, /Use \/plugin in a session/, scope);
      assert.ok(!removal.reason.includes(scope), `the reason does not repeat the scope ${scope}`);
    }
  });

  it('shows where a marketplace comes from without the login or query in its URL', async () => {
    const w = await world();
    const sourceOf = async (market: unknown) => {
      await write(path.join(w.home, '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify({ market }));
      const { agents } = await matrixOf(w, []);
      return source(row(agents, 'qa:ticket-scout')).plugin?.source;
    };
    assert.equal(await sourceOf({ source: { source: 'git', url: 'https://user:tok@example.com/m.git?token=abc#x' } }), 'https://example.com/m.git');
    assert.equal(await sourceOf({ source: { source: 'url', url: 'https://tok@example.com/m.json?sig=1' } }), 'https://example.com/m.json');
    assert.equal(await sourceOf({ source: { source: 'other', url: 'https://a:b@example.com/x#frag' } }), 'https://example.com/x', 'the fallback too');
    assert.equal(await sourceOf({ source: { source: 'git', url: 'https://example.com/plain.git' } }), 'https://example.com/plain.git', 'a clean URL as it is');
    assert.equal(await sourceOf({ source: { source: 'git', url: 'user:secret@host:acme/m.git?x=1' } }), 'host:acme/m.git', 'and one that is no URL');
    assert.equal(await sourceOf({ source: { source: 'git', url: 'tok@host:acme/m.git' } }), 'host:acme/m.git', 'a login of a token alone');
    assert.equal(await sourceOf({ source: { source: 'git', url: 'https://user:tok@[bad/m.git?x=1' } }), 'https://[bad/m.git', 'a URL that cannot be read, with a login after its scheme');
    assert.equal(await sourceOf({ source: { source: 'github', repo: 'https://user:tok@example.com/r?x=1' } }), 'https://example.com/r', 'a repo that is no owner/name');
  });

  it('labels a skill the package ships, where setup copies it, built in: turned off rather than deleted, with the note on CLAUDE.md for bulbboard-park-finding', async () => {
    const { skills } = await placed();
    const park = source(row(skills, 'bulbboard-park-finding'));
    assert.equal(park.group, 'bulbboard');
    assert.equal(park.label, 'built in');
    assert.ok(!park.removal.allowed, 'a plain delete would only have setup copy it back');
    assert.match(park.removal.allowed ? '' : park.removal.reason, /Turn it off instead/);
    assert.equal(park.builtin?.state, 'on');
    assert.ok(park.builtin?.turnOff.allowed);
    assert.equal(park.builtin.turnOff.target, '~/.claude/skills/bulbboard-park-finding');
    assert.match(park.builtin.turnOff.note ?? '', /CLAUDE\.md still has the line/);
  });

  it('keeps a skill of your own yours, even beside a built-in one, and a link named like a built-in skill', async () => {
    const { skills, w } = await placed();
    assert.equal(source(row(skills, 'park')).group, 'yours', 'a skill that no package ships');
    assert.equal(source(row(skills, 'park')).builtin, null);
    await rm(path.join(w.home, '.claude', 'skills', 'bulbboard-park-finding'), { recursive: true });
    const target = path.join(root, `pf-link${n}`);
    await write(path.join(target, 'SKILL.md'), skillFile('bulbboard-park-finding', 'Lives elsewhere.'));
    await symlink(target, path.join(w.home, '.claude', 'skills', 'bulbboard-park-finding'));
    const again = await matrixOf(w, [], { projectRoot: path.join(w.home, 'Developer', 'bulbboard') });
    const linked = source(row(again.skills, 'bulbboard-park-finding'));
    assert.equal(linked.builtin, null, 'a link is no copy of setup, and nothing is moved through it');
    assert.ok(!linked.removal.allowed);
  });

  it('lists a skill the package ships that was turned off from the package, available nowhere, and not as an error or as missing', async () => {
    const { w, clone, skills } = await placed();
    assert.equal(skills.rows.filter((r) => r.name === 'bulbboard-park-finding' && r.group === 'bulbboard').length, 1, 'on: one row');
    await rm(path.join(w.home, '.claude', 'skills', 'bulbboard-park-finding'), { recursive: true });
    const off = (await matrixOf(w, [], { projectRoot: clone, turnedOff: ['bulbboard-park-finding'] })).skills;
    const park = off.rows.find((r) => r.name === 'bulbboard-park-finding' && r.group === 'bulbboard')!;
    assert.ok(park, 'the turned-off skill still has a row, to be turned on from');
    assert.equal(park.sources.length, 1);
    assert.equal(park.sources[0]!.builtin?.state, 'off');
    assert.equal(park.sources[0]!.label, 'built in, turned off');
    assert.equal(park.sources[0]!.file, '~/Developer/bulbboard/skills/bulbboard-park-finding/SKILL.md', 'its file is the package’s');
    assert.ok(park.cells.every((c) => !c.available), 'sessions do not see it anywhere');
    assert.equal(park.description, 'Parks findings.', 'the description is read from the package');
    const none = (await matrixOf(w, [], { projectRoot: clone, turnedOff: [] })).skills;
    assert.ok(!none.rows.some((r) => r.name === 'bulbboard-park-finding' && r.group === 'bulbboard'), 'off in no setting and not on disk: no row');
    const stray = (await matrixOf(w, [], { projectRoot: clone, turnedOff: ['not-shipped'] })).skills;
    assert.ok(!stray.rows.some((r) => r.name === 'not-shipped'), 'a name the package does not ship is never listed');
  });

  it('shows a copy that came back as on, whatever the setting says: the disk is what sessions see', async () => {
    const { w, clone } = await placed();
    const back = (await matrixOf(w, [], { projectRoot: clone, turnedOff: ['bulbboard-park-finding'] })).skills;
    const rows = back.rows.filter((r) => r.name === 'bulbboard-park-finding' && r.group === 'bulbboard');
    assert.equal(rows.length, 1, 'one row, not an on and an off one');
    assert.equal(rows[0]!.sources[0]!.builtin?.state, 'on');
  });

  it('puts every review role in a group of its own, Review roles: Bulbboard’s own are not deleted, and neither is one of yours', async () => {
    const { agents } = await placed();
    const staff = source(row(agents, 'staff'));
    assert.equal(staff.group, 'review-role');
    assert.equal(staff.label, 'review role');
    assert.equal(row(agents, 'staff').group, 'review-role', 'the row says it too');
    assert.ok(!staff.removal.allowed);
    assert.match(staff.removal.reason, /part of Bulbboard itself/);
    assert.equal(staff.builtin?.state, 'on');
    assert.ok(staff.builtin && !staff.builtin.turnOff.allowed, 'a role is read from the package by reviews: it cannot be turned off');
    assert.match(staff.builtin?.turnOff.allowed === false ? staff.builtin.turnOff.reason : '', /by id/);
    const own = source(row(agents, 'own-role'));
    assert.equal(own.group, 'review-role');
    assert.equal(own.label, 'your review role');
    assert.ok(!own.removal.allowed);
    assert.match(own.removal.reason, /review role/);
  });

  it('tells a project agent or skill, which may be tracked by git, what a move does there', async () => {
    const { skills, agents } = await placed();
    const deploy = source(row(skills, 'deploy'));
    assert.ok(deploy.removal.allowed, 'a file in a repo is deleted like any other of yours');
    assert.match(deploy.removal.note ?? '', /git/);
    assert.match(deploy.removal.note ?? '', /app/, 'it names the repo');
    const council = source(row(agents, 'council'));
    assert.ok(council.removal.allowed);
    assert.match(council.removal.note ?? '', /git/);
    const mine = source(row(agents, 'mine'));
    assert.equal(mine.removal.allowed && mine.removal.note, null, 'a user agent lies in no repo');
  });

  it('decides from where the file is, never from what it says', async () => {
    const { agents, skills } = await placed();
    assert.equal(row(agents, 'liar').group, 'yours');
    const appPark = row(skills, 'app-park');
    assert.equal(appPark.group, 'yours', "a repo's folder called bulbboard-park-finding is not Bulbboard's");
    assert.ok(source(appPark).removal.allowed);
  });

  it('follows a link to where the file really is, and does not delete a link', async () => {
    const { skills } = await placed();
    const linked = source(row(skills, 'linked'));
    assert.equal(linked.group, 'yours');
    assert.match(linked.linkTo ?? '', /elsewhere\d+\/linked$/);
    assert.ok(!linked.removal.allowed);
    assert.match(linked.removal.reason, /is a link to/);
    const borrowed = source(row(skills, 'triage')); // ~/.claude/skills/borrowed, named triage inside
    assert.equal(borrowed.group, 'web', 'a link into a plugin is that plugin');
    assert.equal(borrowed.plugin?.name, 'qa');
    assert.ok(!borrowed.removal.allowed);
  });

  it('deletes a slash command of yours or of a repo as a file, and says which command goes', async () => {
    const { skills } = await placed();
    const cmd = source(row(skills, 'cmd'));
    assert.equal(cmd.group, 'yours');
    assert.ok(cmd.removal.allowed);
    assert.deepEqual([cmd.removal.what, cmd.removal.target], ['file', '~/.claude/commands/cmd.md']);
    assert.match(cmd.removal.note ?? '', /\/cmd/);
    assert.doesNotMatch(cmd.removal.note ?? '', /git/, 'a user command lies in no repo');
  });

  it('tells a command of a repo what git will show, and refuses a command that is a link', async () => {
    const w = await world();
    await write(path.join(w.app, '.claude', 'commands', 'ship.md'), '---\ndescription: Ships it.\n---\n');
    await write(path.join(root, `cmdlink${n}`, 'out.md'), '---\ndescription: Elsewhere.\n---\n');
    await mkdir(path.join(w.home, '.claude', 'commands'), { recursive: true });
    await symlink(path.join(root, `cmdlink${n}`, 'out.md'), path.join(w.home, '.claude', 'commands', 'out.md'));
    const { skills } = await matrixOf(w, []);
    const ship = row(skills, 'ship').sources[0]!;
    assert.ok(ship.removal.allowed);
    assert.match(ship.removal.note ?? '', /\/ship/);
    assert.match(ship.removal.note ?? '', /git/);
    assert.match(ship.removal.note ?? '', /app/);
    const out = row(skills, 'out').sources[0]!;
    assert.ok(!out.removal.allowed);
    assert.match(out.removal.reason, /is a link to/);
  });

  it('says Unknown, and why, for a name used without a definition on disk', async () => {
    const { agents } = await placed();
    const gone = row(agents, 'gone');
    assert.equal(gone.group, 'unknown');
    assert.match(gone.groupWhy ?? '', /No definition file was found/);
    assert.deepEqual(gone.sources, []);
    assert.equal(gone.origin, NO_DEFINITION);
  });

  it('gives every source an id of its own that stays the same from one read to the next', async () => {
    const first = await placed();
    const ids = [...first.agents.rows, ...first.skills.rows].flatMap((r) => r.sources.map((s) => s.id));
    assert.ok(ids.every((id) => /^[0-9a-f]{16}$/.test(id)), ids.join(' '));
    assert.equal(new Set(ids).size, ids.length);
    const again = await matrixOf(first.w, [], { projectRoot: first.clone, reviewRoles: [] });
    assert.equal(source(row(again.agents, 'mine')).id, source(row(first.agents, 'mine')).id);
  });
});

describe('slash commands in folders: how they are listed (commandFiles)', () => {
  const cmd = '---\ndescription: x\n---\n';
  const names = async (h: string) => {
    const sources = await listSources({ home: h, repos: [], reviewRoles: [], projectRoot: null });
    return sources.filter((s) => s.kind === 'skills').map((s) => s.name).sort();
  };

  it('lists down to 4 folders, not 5, skips dot folders, and names a folder next to a file of its name apart', async () => {
    const h = path.join(root, `cmds${n++}`);
    const c = path.join(h, '.claude', 'commands');
    await write(path.join(c, 'a.md'), cmd);
    await write(path.join(c, 'a', 'b.md'), cmd);
    await write(path.join(c, 'd1', 'd2', 'd3', 'd4', 'deep4.md'), cmd);
    await write(path.join(c, 'd1', 'd2', 'd3', 'd4', 'd5', 'deep5.md'), cmd);
    await write(path.join(c, '.hidden', 'x.md'), cmd);
    await write(path.join(c, '.dot.md'), cmd);
    assert.deepEqual(await names(h), ['a', 'a:b', 'd1:d2:d3:d4:deep4']);
  });

  it('a plugin’s command in a subfolder is listed with the plugin’s prefix (Claude Code names it that way)', async () => {
    const h = path.join(root, `cmds${n++}`);
    const qa = path.join(h, '.claude', 'plugins', 'cache', 'market', 'qa', '1.0.0');
    await write(path.join(qa, 'commands', 'grp', 'deep.md'), cmd);
    await write(path.join(h, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'qa@market': [{ scope: 'user', installPath: qa }] } }));
    assert.ok((await names(h)).includes('qa:grp:deep'), JSON.stringify(await names(h)));
  });
});

describe('readAgentMatrix: what was used', () => {
  it('counts uses in the column of the folder they happened in, with the last time', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [
      toolUse('Agent', { subagent_type: 'Explore' }, ago(3), w.app),
      toolUse('Agent', { subagent_type: 'Explore' }, ago(2), `${w.app}/.claude/worktrees/x`),
      toolUse('Agent', { subagent_type: 'Explore' }, ago(1), w.orchestrator),
    ]);
    const explore = row(agents, 'Explore');
    assert.equal(cell(agents, explore, w.app).uses, 2);
    assert.equal(cell(agents, explore, 'orchestrator').uses, 1);
    assert.equal(cell(agents, explore, w.site).uses, 0);
    assert.equal(explore.total, 3);
    assert.equal(explore.lastUsed, Date.parse(ago(1)));
  });

  it('puts uses from before the move to ~/Developer in the repo they now belong to', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [toolUse('Agent', { subagent_type: 'council' }, ago(1), path.join(w.home, 'Documents', 'app'))]);
    assert.equal(cell(agents, row(agents, 'council'), w.app).uses, 1);
  });

  it('counts uses in a review’s folder in the reviews column, not as elsewhere', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [
      toolUse('Agent', { subagent_type: 'Plan' }, ago(2), path.join(w.reviews, '2026-01-02-main')),
      toolUse('Agent', { subagent_type: 'Plan' }, ago(1), path.join(w.reviews, '2026-11-12-other')),
    ]);
    const plan = row(agents, 'Plan');
    assert.equal(cell(agents, plan, 'reviews').uses, 2);
    assert.equal(plan.elsewhere, 0);
    assert.equal(plan.total, 2);
  });

  it('counts uses in folders that are no column (scratch folders) as elsewhere, in the total', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [toolUse('Agent', { subagent_type: 'Plan' }, ago(1), path.join(w.home, 'scratch'))]);
    const plan = row(agents, 'Plan');
    assert.equal(plan.elsewhere, 1);
    assert.equal(plan.total, 1);
    assert.ok(plan.cells.every((c) => c.uses === 0));
  });

  it('shows an agent that was used but has no definition on disk with its uses, and does not guess why', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [toolUse('Agent', { subagent_type: 'old-gone-agent' }, ago(1), w.app)]);
    const gone = row(agents, 'old-gone-agent');
    assert.equal(gone.origin, 'no definition on disk');
    assert.equal(cell(agents, gone, w.app).uses, 1);
    assert.equal(cell(agents, gone, w.app).available, false);
  });

  it('counts a skill by its Skill tool calls and by the slash command of the same name', async () => {
    const w = await world();
    const { skills } = await matrixOf(w, [
      toolUse('Skill', { skill: 'park' }, ago(4), w.app),
      slash('park', ago(2), w.app),
      slash('qa:triage', ago(1), w.site),
      slash('clear', ago(1), w.app),
    ]);
    assert.equal(cell(skills, row(skills, 'park'), w.app).uses, 2);
    assert.equal(cell(skills, row(skills, 'qa:triage'), w.site).uses, 1);
    assert.ok(!skills.rows.some((r) => r.name === 'clear'), 'a built-in command that is no skill is not a row');
  });

  it('shows a skill used through the Skill tool that is defined nowhere here (one Claude Code bundles) as having no definition on disk', async () => {
    const w = await world();
    const { skills } = await matrixOf(w, [toolUse('Skill', { skill: 'loop' }, ago(1), w.app), slash('loop', ago(1), w.app)]);
    const loop = row(skills, 'loop');
    assert.equal(loop.origin, 'no definition on disk');
    assert.equal(loop.total, 2);
  });

  it('does not count a slash command as an agent', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [slash('Explore', ago(1), w.app)]);
    assert.equal(row(agents, 'Explore').total, 0);
  });

  it('puts the used rows first, most used first, then the unused by name', async () => {
    const w = await world();
    const { agents } = await matrixOf(w, [
      toolUse('Agent', { subagent_type: 'mine' }, ago(1), w.app),
      toolUse('Agent', { subagent_type: 'Plan' }, ago(1), w.app),
      toolUse('Agent', { subagent_type: 'Plan' }, ago(1), w.app),
    ]);
    assert.deepEqual(agents.rows.slice(0, 2).map((r) => r.name), ['Plan', 'mine']);
    const unused = agents.rows.slice(2).map((r) => r.name);
    assert.deepEqual(unused, [...unused].sort((a, b) => a.localeCompare(b)));
  });

  it('tells how the scan went, for a refresh on page load to be measured', async () => {
    const w = await world();
    const first = await matrixOf(w, [toolUse('Agent', { subagent_type: 'Plan' }, ago(1), w.app)]);
    assert.equal(first.scan.filesRead, 1);
    const second = await matrixOf(w, []);
    assert.equal(second.scan.filesRead, 0);
    assert.equal(second.scan.windowDays, 30);
  });
});
