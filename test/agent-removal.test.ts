// Deleting an agent or skill from the Agents section (src/agentRemoval.ts): only by an id the server
// listed, only what the rules in src/agentOrigin.ts allow, only out of the agents and skills folders, never
// through a link, and always by a move into the archive that Undo can move back. Every file here lives in
// a scratch HOME; nothing reads or writes the real ~/.claude or ~/.config/bulbboard.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { listSources } from '../src/agentMatrix.ts';
import { agentRemover, putBack } from '../src/agentRemoval.ts';

let root: string;
let n = 0;
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'bulbboard-removal-'));
});
after(() => rm(root, { recursive: true, force: true }));

const write = async (file: string, text: string) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
};
const def = (name: string) => `---\nname: ${name}\ndescription: ${name} does its job.\n---\nbody\n`;
const exists = (p: string) =>
  lstat(p).then(
    () => true,
    () => false,
  );

async function world() {
  const home = path.join(root, `h${n++}`);
  const app = path.join(home, 'Developer', 'app');
  const clone = path.join(home, 'Developer', 'bulbboard');
  const archive = path.join(home, '.config', 'bulbboard', 'archive', 'agents-and-skills');
  await write(path.join(home, '.claude', 'agents', 'mine.md'), def('mine'));
  await write(path.join(home, '.claude', 'skills', 'park', 'SKILL.md'), def('park'));
  await write(path.join(home, '.claude', 'skills', 'park', 'notes.txt'), 'kept with the skill');
  await write(path.join(home, '.claude', 'skills', 'bulbboard-park-finding', 'SKILL.md'), def('bulbboard-park-finding'));
  await write(path.join(home, '.claude', 'commands', 'cmd.md'), def('cmd'));
  await write(path.join(home, '.claude', 'commands', 'team', 'review.md'), '---\ndescription: Reviews.\n---\nreview\n');
  await write(path.join(app, '.claude', 'commands', 'ops', 'deep', 'rollback.md'), '---\ndescription: Rolls back.\n---\nrollback\n');
  await write(path.join(app, '.claude', 'agents', 'council.md'), def('council'));
  await write(path.join(app, '.claude', 'commands', 'ship.md'), '---\ndescription: Ships it.\n---\nship\n');
  await write(path.join(app, '.claude', 'skills', 'deploy', 'SKILL.md'), def('deploy'));
  await write(path.join(clone, 'reviewers', 'roles', 'staff.md'), '# role');
  await write(path.join(clone, 'skills', 'bulbboard-park-finding', 'SKILL.md'), def('bulbboard-park-finding'));
  const qa = path.join(home, '.claude', 'plugins', 'cache', 'market', 'qa', '1.0.0');
  await write(path.join(qa, 'agents', 'scout.md'), def('scout'));
  await write(path.join(qa, 'commands', 'sweep.md'), '---\ndescription: Sweeps.\n---\nsweep\n');
  await write(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'qa@market': [{ scope: 'user', installPath: qa }] } }));
  await write(path.join(root, `outside${n}`, 'linked', 'SKILL.md'), def('linked'));
  await symlink(path.join(root, `outside${n}`, 'linked'), path.join(home, '.claude', 'skills', 'linked'));
  await write(path.join(root, `outside${n}`, 'linkedcmd.md'), '---\ndescription: Lives elsewhere.\n---\n');
  await symlink(path.join(root, `outside${n}`, 'linkedcmd.md'), path.join(home, '.claude', 'commands', 'linkedcmd.md'));
  const repos = [{ path: app, name: 'app' }];
  const reviewRoles = [{ id: 'staff', name: 'Staff', lane: 'Design.', defaultModel: null, file: path.join(clone, 'reviewers', 'roles', 'staff.md') }];
  const list = () => listSources({ home, repos, reviewRoles, projectRoot: clone });
  let changed = 0;
  const remover = agentRemover({ list, home, repos: () => repos, archiveDir: archive, now: () => Date.parse('2026-11-14T10:20:30Z'), changed: () => void changed++ });
  const idOf = async (name: string) => {
    const found = (await list()).find((s) => s.name === name);
    assert.ok(found, `no source ${name}`);
    return found.source.id;
  };
  return { home, app, archive, remover, idOf, list, changed: () => changed };
}

const refused = async (w: Awaited<ReturnType<typeof world>>, id: unknown, code: string, message: RegExp) => {
  const before = await readdir(w.archive).catch(() => []);
  const answer = await w.remover.remove(id);
  assert.equal(answer.ok, false, `${String(id)} was not refused`);
  if (!answer.ok) {
    assert.equal(answer.code, code);
    assert.match(answer.message, message);
  }
  assert.deepEqual(await readdir(w.archive).catch(() => []), before, 'nothing went into the archive');
  assert.equal(w.changed(), 0);
};

describe('agentRemover: what it moves, and where to', () => {
  it('moves a user agent file into the archive, says where, and Undo moves it back', async () => {
    const w = await world();
    const id = await w.idOf('mine');
    const done = await w.remover.remove(id);
    assert.ok(done.ok, JSON.stringify(done));
    const original = path.join(w.home, '.claude', 'agents', 'mine.md');
    assert.equal(await exists(original), false, 'gone from ~/.claude/agents');
    assert.equal(done.from, '~/.claude/agents/mine.md');
    assert.match(done.archived, /^~\/\.config\/bulbboard\/archive\/agents-and-skills\/20261114-102030-agents-mine-[0-9a-f]{6}\/mine\.md$/);
    const moved = path.join(w.home, done.archived.slice(2));
    assert.equal(await readFile(moved, 'utf8'), def('mine'), 'the same file, untouched');
    const note = JSON.parse(await readFile(path.join(path.dirname(moved), 'restore.json'), 'utf8')) as Record<string, unknown>;
    assert.deepEqual({ from: note.from, kind: note.kind, name: note.name }, { from: original, kind: 'agents', name: 'mine' });
    assert.equal(w.changed(), 1, 'the matrix is read again');

    const back = await w.remover.restore(done.undo);
    assert.ok(back.ok, JSON.stringify(back));
    assert.equal(await readFile(original, 'utf8'), def('mine'));
    assert.equal(await exists(path.dirname(moved)), false, 'its archive folder is gone again');
    assert.equal(w.changed(), 2);
    const twice = await w.remover.restore(done.undo);
    assert.equal(twice.ok, false, 'an Undo works once');
  });

  it('moves an agent of another repo that git tracks, as it does any file, and Undo puts it back as it was', async () => {
    const w = await world();
    // A real repo with the agent committed, in git's own scratch config: nothing of the person's is read.
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: w.app, env, encoding: 'utf8' });
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'agent');
    const source = (await w.list()).find((s) => s.name === 'council')!.source;
    assert.ok(source.removal.allowed, 'tracked by git is no reason to refuse');
    assert.match(source.removal.note ?? '', /git/, 'but the page says what git will show');
    const done = await w.remover.remove(source.id);
    assert.ok(done.ok, JSON.stringify(done));
    assert.match(git('status', '--porcelain'), /^ D \.claude\/agents\/council\.md$/m, 'git sees a deleted file, and nothing else is touched');
    const back = await w.remover.restore(done.undo);
    assert.ok(back.ok, JSON.stringify(back));
    assert.equal(git('status', '--porcelain').trim(), '', 'after Undo the repo is clean again');
  });

  it('moves a slash command of yours like an agent file, and Undo moves it back', async () => {
    const w = await world();
    const source = (await w.list()).find((s) => s.name === 'cmd')!.source;
    assert.ok(source.removal.allowed);
    assert.equal(source.removal.what, 'file', 'a command is one file, not a folder');
    assert.match(source.removal.note ?? '', /\/cmd/, 'the page says which slash command goes');
    const original = path.join(w.home, '.claude', 'commands', 'cmd.md');
    const done = await w.remover.remove(source.id);
    assert.ok(done.ok, JSON.stringify(done));
    assert.equal(done.from, '~/.claude/commands/cmd.md');
    assert.equal(await exists(original), false);
    const moved = path.join(w.home, done.archived.slice(2));
    assert.equal(await readFile(moved, 'utf8'), def('cmd'));
    const note = JSON.parse(await readFile(path.join(path.dirname(moved), 'restore.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(note.from, original);
    const back = await w.remover.restore(done.undo);
    assert.ok(back.ok, JSON.stringify(back));
    assert.equal(await readFile(original, 'utf8'), def('cmd'));
    assert.deepEqual(await readdir(w.archive), [], 'its archive folder is gone again');
  });

  it('moves a slash command of a repo that git tracks, and Undo leaves the repo clean', async () => {
    const w = await world();
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: w.app, env, encoding: 'utf8' });
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'command');
    const source = (await w.list()).find((s) => s.name === 'ship')!.source;
    assert.ok(source.removal.allowed, 'tracked by git is no reason to refuse');
    assert.match(source.removal.note ?? '', /git/);
    assert.match(source.removal.note ?? '', /\/ship/);
    const done = await w.remover.remove(source.id);
    assert.ok(done.ok, JSON.stringify(done));
    assert.equal(done.from, '~/Developer/app/.claude/commands/ship.md');
    assert.match(git('status', '--porcelain'), /^ D \.claude\/commands\/ship\.md$/m, 'git sees a deleted file, and nothing else is touched');
    const back = await w.remover.restore(done.undo);
    assert.ok(back.ok, JSON.stringify(back));
    assert.equal(git('status', '--porcelain').trim(), '', 'after Undo the repo is clean again');
  });

  it('moves a skill as its whole folder, and a project agent and skill out of the repo', async () => {
    const w = await world();
    const park = await w.remover.remove(await w.idOf('park'));
    assert.ok(park.ok, JSON.stringify(park));
    assert.equal(park.from, '~/.claude/skills/park');
    assert.equal(await readFile(path.join(w.home, park.archived.slice(2), 'notes.txt'), 'utf8'), 'kept with the skill');
    assert.equal(await exists(path.join(w.home, '.claude', 'skills', 'park')), false);
    for (const name of ['council', 'deploy']) {
      const done = await w.remover.remove(await w.idOf(name));
      assert.ok(done.ok, `${name}: ${JSON.stringify(done)}`);
      assert.match(done.from, /^~\/Developer\/app\/\.claude\/(agents\/council\.md|skills\/deploy)$/);
    }
  });

  it('Undo puts a skill back as its whole folder', async () => {
    const w = await world();
    const done = await w.remover.remove(await w.idOf('park'));
    assert.ok(done.ok, JSON.stringify(done));
    const back = await w.remover.restore(done.undo);
    assert.ok(back.ok, JSON.stringify(back));
    assert.equal(back.restored, '~/.claude/skills/park');
    assert.equal(await readFile(path.join(w.home, '.claude', 'skills', 'park', 'notes.txt'), 'utf8'), 'kept with the skill');
    assert.deepEqual(await readdir(w.archive), [], 'its archive folder is gone again');
  });

  it('turns off a skill the package ships: the same move as a delete, with no Undo, and a refusal of the plain delete', async () => {
    const w = await world();
    const id = await w.idOf('bulbboard-park-finding');
    await refused(w, id, 'forbidden', /Turn it off instead/);
    const done = await w.remover.remove(id, 'turn-off');
    assert.ok(done.ok, JSON.stringify(done));
    assert.equal(done.from, '~/.claude/skills/bulbboard-park-finding');
    assert.equal(await exists(path.join(w.home, '.claude', 'skills', 'bulbboard-park-finding')), false, 'out of ~/.claude/skills: sessions do not see it');
    assert.equal(done.undo, '', 'no Undo: turning it on again is a copy from the package');
    assert.match(done.archived, /\/\d{8}-\d{6}-skills-bulbboard-park-finding-[0-9a-f]{6}\/bulbboard-park-finding$/);
    assert.equal((await w.remover.restore('')).ok, false);
    assert.equal(w.changed(), 1);
  });

  it('turns off only what Bulbboard ships: not a skill of yours, a review role or a plugin’s agent', async () => {
    const w = await world();
    for (const [name, message] of [['park', /Only a skill that Bulbboard ships/], ['staff', /read from Bulbboard’s package/], ['qa:scout', /Only a skill that Bulbboard ships/], ['mine', /Only a skill that Bulbboard ships/]] as const) {
      const before = await readdir(w.archive).catch(() => []);
      const answer = await w.remover.remove(await w.idOf(name), 'turn-off');
      assert.equal(answer.ok, false, name);
      if (!answer.ok) {
        assert.equal(answer.code, 'forbidden');
        assert.match(answer.message, message, name);
      }
      assert.deepEqual(await readdir(w.archive).catch(() => []), before, `${name}: nothing moved`);
    }
    assert.equal(w.changed(), 0);
    assert.equal(await exists(path.join(w.home, '.claude', 'skills', 'park')), true);
  });
});

describe('agentRemover: what it refuses, leaving everything where it was', () => {

  it('a built-in Claude Code agent', async () => {
    const w = await world();
    await refused(w, await w.idOf('Explore'), 'forbidden', /Built into Claude Code/);
  });

  it('an agent of a plugin, naming the plugin', async () => {
    const w = await world();
    await refused(w, await w.idOf('qa:scout'), 'forbidden', /Part of plugin qa/);
    assert.equal(await exists(path.join(w.home, '.claude', 'plugins', 'cache', 'market', 'qa', '1.0.0', 'agents', 'scout.md')), true);
  });

  it("a review role in Bulbboard's clone", async () => {
    const w = await world();
    await refused(w, await w.idOf('staff'), 'forbidden', /part of Bulbboard itself/);
  });

  it('a slash command of a plugin, naming the plugin', async () => {
    const w = await world();
    await refused(w, await w.idOf('qa:sweep'), 'forbidden', /Part of plugin qa/);
    assert.equal(await exists(path.join(w.home, '.claude', 'plugins', 'cache', 'market', 'qa', '1.0.0', 'commands', 'sweep.md')), true);
  });

  it('a slash command that is a link to somewhere else, and what it points to stays', async () => {
    const w = await world();
    await refused(w, await w.idOf('linkedcmd'), 'forbidden', /is a link to/);
    assert.equal(await exists(path.join(root, `outside${n}`, 'linkedcmd.md')), true);
  });

  it('a slash command in a commands folder that is itself a link', async () => {
    const w = await world();
    const real = path.join(root, `dotfiles${n}`, 'commands');
    await write(path.join(real, 'dotcmd.md'), '---\ndescription: x\n---\n');
    await rm(path.join(w.home, '.claude', 'commands'), { recursive: true });
    await symlink(real, path.join(w.home, '.claude', 'commands'));
    await refused(w, await w.idOf('dotcmd'), 'forbidden', /\.claude\/commands is a link/);
    assert.equal(await exists(path.join(real, 'dotcmd.md')), true);
  });

  it('a slash command that became a link after the page listed it: the disk is asked again before the move', async () => {
    const w = await world();
    const id = await w.idOf('cmd');
    const file = path.join(w.home, '.claude', 'commands', 'cmd.md');
    const target = path.join(root, `precious-cmd${n}.md`);
    await write(target, 'precious');
    await rm(file);
    await symlink(target, file);
    await refused(w, id, 'forbidden', /link/);
    assert.equal(await readFile(target, 'utf8'), 'precious');
  });

  it('a skill that is a link to somewhere else, and what it points to stays', async () => {
    const w = await world();
    await refused(w, await w.idOf('linked'), 'forbidden', /is a link to/);
    assert.equal(await exists(path.join(w.home, '.claude', 'skills', 'linked')), true);
    assert.equal(await exists(path.join(root, `outside${n}`, 'linked', 'SKILL.md')), true);
  });

  it('anything in an agents folder that is itself a link', async () => {
    const w = await world();
    const real = path.join(root, `dotfiles${n}`, 'agents');
    await write(path.join(real, 'dot.md'), def('dot'));
    await rm(path.join(w.home, '.claude', 'agents'), { recursive: true });
    await symlink(real, path.join(w.home, '.claude', 'agents'));
    await refused(w, await w.idOf('dot'), 'forbidden', /\.claude\/agents is a link/);
    assert.equal(await exists(path.join(real, 'dot.md')), true);
  });

  it('a file that became a link after the page listed it: the disk is asked again before the move', async () => {
    const w = await world();
    const id = await w.idOf('mine');
    const file = path.join(w.home, '.claude', 'agents', 'mine.md');
    const target = path.join(root, `precious${n}.md`);
    await write(target, 'precious');
    await rm(file);
    await symlink(target, file);
    await refused(w, id, 'forbidden', /link/);
    assert.equal(await readFile(target, 'utf8'), 'precious');
  });

  it('an id it did not list, a path in place of an id, and no id at all', async () => {
    const w = await world();
    await refused(w, '0123456789abcdef', 'not-found', /No agent or skill/);
    await refused(w, path.join(w.home, '.claude', 'agents', 'mine.md'), 'invalid', /id/);
    await refused(w, '~/.claude/agents/mine.md', 'invalid', /id/);
    await refused(w, undefined, 'invalid', /id/);
    assert.equal(await exists(path.join(w.home, '.claude', 'agents', 'mine.md')), true);
  });

  it('an Undo when something new took the old place, or for an Undo it never gave', async () => {
    const w = await world();
    const done = await w.remover.remove(await w.idOf('mine'));
    assert.ok(done.ok);
    await write(path.join(w.home, '.claude', 'agents', 'mine.md'), 'a new one');
    const back = await w.remover.restore(done.undo);
    assert.equal(back.ok, false);
    if (!back.ok) assert.match(back.message, /already/);
    assert.equal(await readFile(path.join(w.home, '.claude', 'agents', 'mine.md'), 'utf8'), 'a new one', 'the new one is untouched');
    assert.equal(await exists(path.join(w.home, done.archived.slice(2))), true, 'the archived one stays in the archive');
    const unknown = await w.remover.restore('nope');
    assert.equal(unknown.ok, false);
  });

  it('a delete whose restore.json cannot be written: nothing moves, and the archive keeps no folder', async () => {
    const w = await world();
    const remover = agentRemover({
      list: w.list,
      home: w.home,
      repos: () => [{ path: w.app, name: 'app' }],
      archiveDir: w.archive,
      writeNote: async () => {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      },
    });
    const answer = await remover.remove(await w.idOf('mine'));
    assert.equal(answer.ok, false);
    if (!answer.ok) {
      assert.equal(answer.code, 'failed');
      assert.match(answer.message, /restore\.json.*ENOSPC.*Nothing changed/s);
    }
    assert.equal(await readFile(path.join(w.home, '.claude', 'agents', 'mine.md'), 'utf8'), def('mine'), 'the agent stays where it was');
    assert.deepEqual(await readdir(w.archive).catch(() => []), [], 'no folder left in the archive');
  });

  it('a delete whose move fails after restore.json was written: the note and its folder go again', async () => {
    const w = await world();
    const agents = path.join(w.home, '.claude', 'agents');
    await chmod(agents, 0o500); // a file cannot be moved out of a folder that cannot be written
    try {
      const answer = await w.remover.remove(await w.idOf('mine'));
      assert.equal(answer.ok, false);
      if (!answer.ok) assert.match(answer.message, /Could not move .*Nothing changed/);
    } finally {
      await chmod(agents, 0o700);
    }
    assert.equal(await exists(path.join(agents, 'mine.md')), true);
    assert.deepEqual(await readdir(w.archive).catch(() => []), [], 'no folder or note left in the archive');
  });

  it('a delete writes restore.json before it moves anything', async () => {
    const w = await world();
    const original = path.join(w.home, '.claude', 'agents', 'mine.md');
    let stillThere: boolean | null = null;
    const remover = agentRemover({
      list: w.list,
      home: w.home,
      repos: () => [{ path: w.app, name: 'app' }],
      archiveDir: w.archive,
      writeNote: async (file, text) => {
        stillThere = await exists(original);
        await writeFile(file, text, { flag: 'wx', mode: 0o600 });
      },
    });
    const done = await remover.remove(await w.idOf('mine'));
    assert.ok(done.ok, JSON.stringify(done));
    assert.equal(stillThere, true, 'the note was written while the agent was still in its place');
  });

  it('an Undo when the .claude above the old place became a link since: it does not move anything through it', async () => {
    const w = await world();
    const done = await w.remover.remove(await w.idOf('mine'));
    assert.ok(done.ok);
    const elsewhere = path.join(root, `swapped${n}`);
    await mkdir(path.join(elsewhere, 'agents'), { recursive: true });
    await rm(path.join(w.home, '.claude'), { recursive: true });
    await symlink(elsewhere, path.join(w.home, '.claude'));
    const back = await w.remover.restore(done.undo);
    assert.equal(back.ok, false);
    if (!back.ok) assert.match(back.message, /\.claude is a link/);
    assert.deepEqual(await readdir(path.join(elsewhere, 'agents')), [], 'nothing went through the link');
    assert.equal(await exists(path.join(w.home, done.archived.slice(2))), true, 'it stays in the archive');
  });
});

describe('agentRemover: slash commands, also in subfolders', () => {
  it('a user command is archived as a "command", and the page is told it is one', async () => {
    const w = await world();
    const source = (await w.list()).find((s) => s.name === 'cmd')!.source;
    assert.ok(source.removal.allowed && source.removal.command === true, 'the tile can say "command"');
    const done = await w.remover.remove(source.id);
    assert.ok(done.ok, JSON.stringify(done));
    assert.equal(done.kind, 'command');
    assert.match(done.archived, /\/\d{8}-\d{6}-command-cmd-[0-9a-f]{6}\/cmd\.md$/, 'the kind is in the archive folder name');
    const note = JSON.parse(await readFile(path.join(w.home, done.archived.slice(2).replace(/cmd\.md$/, 'restore.json')), 'utf8')) as Record<string, unknown>;
    assert.equal(note.kind, 'command');
  });

  it('a skill and an agent are no commands', async () => {
    const w = await world();
    for (const name of ['park', 'mine']) {
      const source = (await w.list()).find((s) => s.name === name)!.source;
      assert.ok(source.removal.allowed && !source.removal.command, name);
    }
  });

  it('a command of a repo, in a subfolder, is listed as /folder:name, moved, and Undo puts it back in its subfolder', async () => {
    const w = await world();
    const source = (await w.list()).find((s) => s.name === 'ops:deep:rollback')!.source;
    assert.ok(source.removal.allowed, JSON.stringify(source.removal));
    assert.match(source.removal.note ?? '', /\/ops:deep:rollback/);
    const original = path.join(w.app, '.claude', 'commands', 'ops', 'deep', 'rollback.md');
    const done = await w.remover.remove(source.id);
    assert.ok(done.ok, JSON.stringify(done));
    assert.equal(done.kind, 'command');
    assert.equal(await exists(original), false);
    assert.equal(await exists(path.join(w.app, '.claude', 'commands', 'ops', 'deep')), true, 'the subfolder itself stays');
    const back = await w.remover.restore(done.undo);
    assert.ok(back.ok, JSON.stringify(back));
    assert.match(await readFile(original, 'utf8'), /rollback/);
    assert.deepEqual(await readdir(w.archive), []);
  });

  it('a user command in a subfolder works too', async () => {
    const w = await world();
    const done = await w.remover.remove(await w.idOf('team:review'));
    assert.ok(done.ok, JSON.stringify(done));
    assert.equal(done.from, '~/.claude/commands/team/review.md');
  });

  it('a command that is a link, inside a subfolder: refused, the target stays', async () => {
    const w = await world();
    const target = path.join(root, `precious-sub${n}.md`);
    await write(target, 'precious');
    await symlink(target, path.join(w.home, '.claude', 'commands', 'team', 'linked.md'));
    await refused(w, await w.idOf('team:linked'), 'forbidden', /is a link to/);
    assert.equal(await readFile(target, 'utf8'), 'precious');
  });

  it('a subfolder that is a link is not followed: its commands are neither listed nor moved', async () => {
    const w = await world();
    const outside = path.join(root, `outside-dir${n}`);
    await write(path.join(outside, 'sneaky.md'), '---\ndescription: x\n---\n');
    await symlink(outside, path.join(w.home, '.claude', 'commands', 'via'));
    const listed = (await w.list()).map((s) => s.name);
    assert.ok(listed.includes('team:review'), 'the real subfolder is listed, so the check is not an empty listing');
    assert.equal(listed.some((name) => name.includes('sneaky')), false);
    assert.equal(await exists(path.join(outside, 'sneaky.md')), true);
  });

  it('a subfolder that became a link after the listing: refused before the move', async () => {
    const w = await world();
    const id = await w.idOf('team:review');
    const stale = await w.list(); // what the server read before the swap: the disk must be asked again
    const outside = path.join(root, `moved-team${n}`);
    await write(path.join(outside, 'review.md'), 'precious');
    await rm(path.join(w.home, '.claude', 'commands', 'team'), { recursive: true });
    await symlink(outside, path.join(w.home, '.claude', 'commands', 'team'));
    const remover = agentRemover({ list: async () => stale, home: w.home, repos: () => [{ path: w.app, name: 'app' }], archiveDir: w.archive });
    const answer = await remover.remove(id);
    assert.ok(!answer.ok && answer.code === 'forbidden' && /link/.test(answer.message), JSON.stringify(answer));
    assert.deepEqual(await readdir(w.archive).catch(() => []), []);
    assert.equal(await readFile(path.join(outside, 'review.md'), 'utf8'), 'precious');
  });

  it('a plugin command in a subfolder is refused', async () => {
    const w = await world();
    const qa = path.join(w.home, '.claude', 'plugins', 'cache', 'market', 'qa', '1.0.0');
    await write(path.join(qa, 'commands', 'grp', 'deep.md'), '---\ndescription: x\n---\n');
    await refused(w, await w.idOf('qa:grp:deep'), 'forbidden', /Part of plugin qa/);
    assert.equal(await exists(path.join(qa, 'commands', 'grp', 'deep.md')), true);
  });

  it('Undo refuses when something took the command’s place, and keeps both', async () => {
    const w = await world();
    const done = await w.remover.remove(await w.idOf('team:review'));
    assert.ok(done.ok, JSON.stringify(done));
    const original = path.join(w.home, '.claude', 'commands', 'team', 'review.md');
    await write(original, 'someone else');
    const back = await w.remover.restore(done.undo);
    assert.equal(back.ok, false);
    assert.equal(!back.ok && back.code, 'forbidden');
    assert.equal(await readFile(original, 'utf8'), 'someone else');
    assert.equal(await exists(path.join(w.home, done.archived.slice(2))), true, 'still in the archive');
  });

  it('Undo refuses when the subfolder became a link meanwhile', async () => {
    const w = await world();
    const done = await w.remover.remove(await w.idOf('team:review'));
    assert.ok(done.ok, JSON.stringify(done));
    const outside = path.join(root, `swap${n}`);
    await mkdir(outside, { recursive: true });
    const sub = path.join(w.home, '.claude', 'commands', 'team');
    await rm(sub, { recursive: true });
    await symlink(outside, sub);
    const back = await w.remover.restore(done.undo);
    assert.equal(back.ok, false);
    assert.deepEqual(await readdir(outside), [], 'nothing was put through the link');
  });
});

describe('putBack: Undo never takes a place something holds, even one taken after any check', () => {
  /** An archived agent file or skill folder, and the free place it came from. */
  async function archived(what: 'file' | 'folder') {
    const dir = path.join(root, `put${n++}`);
    const to = path.join(dir, 'archive', what === 'file' ? 'mine.md' : 'park');
    if (what === 'file') await write(to, 'archived');
    else {
      await write(path.join(to, 'SKILL.md'), 'archived');
      await write(path.join(to, 'notes.txt'), 'notes');
    }
    await mkdir(path.join(dir, 'place'), { recursive: true });
    return { to, from: path.join(dir, 'place', path.basename(to)) };
  }
  /** What is at a path, as text: a file's text, a folder's names, a link's target. */
  const state = async (p: string): Promise<string> => {
    const stats = await lstat(p);
    if (stats.isSymbolicLink()) return `link to ${await readlink(p)}`;
    if (stats.isDirectory()) return `folder of ${(await readdir(p)).sort().join(', ')}`;
    return `file: ${await readFile(p, 'utf8')}`;
  };
  const occupiers: Record<string, (p: string) => Promise<unknown>> = {
    'a file': (p) => writeFile(p, 'new'),
    'an empty folder': (p) => mkdir(p),
    'a folder with a file in it': (p) => write(path.join(p, 'new.txt'), 'new'),
    'a link to nowhere': (p) => symlink(path.join(root, 'nowhere'), p),
  };

  for (const what of ['file', 'folder'] as const) {
    it(`puts a ${what} back when its place is free, and nothing stays in the archive`, async () => {
      const { to, from } = await archived(what);
      const before = await state(to);
      await putBack(to, from, what);
      assert.equal(await state(from), before);
      assert.equal(await exists(to), false);
    });

    for (const [label, occupy] of Object.entries(occupiers)) {
      it(`refuses to put a ${what} back over ${label}, and leaves both as they were`, async () => {
        const { to, from } = await archived(what);
        await occupy(from);
        const there = await state(from);
        const kept = await state(to);
        await assert.rejects(putBack(to, from, what), { code: 'EEXIST' });
        assert.equal(await state(from), there, 'what holds the place is untouched');
        assert.equal(await state(to), kept, 'the archived one is untouched');
      });
    }
  }
});
