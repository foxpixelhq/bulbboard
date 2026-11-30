// How the page words a time, a token count and the folder a session works in (public/work.js): pure functions, tested without a browser.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { duration, folderBranch, folderOf, groupByFolder, tokenCount, workWords } from '../public/work.js';

describe('duration', () => {
  it('is seconds under a minute, minutes and seconds under an hour, then hours and minutes', () => {
    assert.deepEqual([0, 999, 59_999, 60_000, 1_720_000, 3_599_999, 3_600_000, 3_900_000].map(duration), ['0s', '0s', '59s', '1m 00s', '28m 40s', '59m 59s', '1h 00m', '1h 05m']);
  });

  it('never goes below zero when the clock of the page is behind the session', () => {
    assert.equal(duration(-5000), '0s');
  });
});

describe('tokenCount', () => {
  it('writes thousands with one decimal and millions with one decimal', () => {
    assert.deepEqual([0, 950, 999, 1000, 364_600, 999_949, 1_200_000].map(tokenCount), ['0', '950', '999', '1.0k', '364.6k', '999.9k', '1.2M']);
  });

  it('turns 999 950 into 1.0M, not "1000.0k"', () => {
    assert.equal(tokenCount(999_950), '1.0M');
    assert.equal(tokenCount(999_999), '1.0M');
  });
});

describe('workWords', () => {
  it('counts agents and shells, one and many, and is empty for none', () => {
    assert.deepEqual([workWords(1, 0), workWords(2, 1), workWords(0, 2), workWords(0, 0)], ['1 agent', '2 agents · 1 shell', '2 shells', '']);
  });
});

describe('folderOf', () => {
  const REPO = '/Users/ada/code/storefront';
  const where = (cwd: string, extra = {}) => folderOf({ cwd, ...extra }, REPO, (p: string) => p.replace('/Users/ada', '~'));

  it('names the repo\'s own folder, a worktree by its name without .claude/worktrees/, and says kind apart from name', () => {
    assert.deepEqual(where(REPO), { kind: 'repo', name: 'Repo folder', path: REPO });
    assert.deepEqual(where(`${REPO}/.claude/worktrees/checkout`), { kind: 'worktree', name: 'checkout', path: `${REPO}/.claude/worktrees/checkout` });
    assert.equal(where(`${REPO}/packages/ui`).name, 'packages/ui', 'a folder below the repo, but not a Claude Code worktree, keeps its path');
  });

  it('says "Parent folder" for a session started above the repo and writes any other folder as the page writes paths', () => {
    assert.equal(where('/Users/ada/code', { inParentFolder: true }).name, 'Parent folder');
    assert.deepEqual(where('/Users/ada/elsewhere'), { kind: 'worktree', name: '~/elsewhere', path: '/Users/ada/elsewhere' });
  });
});

describe('folderBranch', () => {
  const tree = { kind: 'worktree', name: 'checkout' };

  it('keeps a branch that says something the folder\'s name does not, and drops the same name and Claude Code\'s worktree- prefix', () => {
    assert.equal(folderBranch({ branch: 'checkout-v2' }, tree), 'checkout-v2');
    assert.equal(folderBranch({ branch: 'checkout' }, tree), null);
    assert.equal(folderBranch({ branch: 'worktree-checkout' }, tree), null);
    assert.equal(folderBranch({ branch: 'worktree-checkout-2' }, tree), 'worktree-checkout-2', 'only the whole name, not a prefix of it');
  });

  it('says nothing for the repo\'s own folder (its row shows the branch) or when the branch is not known', () => {
    assert.equal(folderBranch({ branch: 'main' }, { kind: 'repo', name: 'Repo folder' }), null);
    assert.equal(folderBranch({ branch: null }, tree), null);
    assert.equal(folderBranch({}, tree), null);
  });
});

describe('groupByFolder', () => {
  const REPO = '/code/storefront';
  const s = (name: string, cwd: string, branch?: string) => ({ name, cwd, branch });

  it('puts the repo\'s own folder first and the worktrees by name after it, each with the branch worth saying', () => {
    const groups = groupByFolder(
      [s('a', `${REPO}/.claude/worktrees/zeta`, 'worktree-zeta'), s('b', REPO), s('c', `${REPO}/.claude/worktrees/alpha`, 'other-branch'), s('d', `${REPO}/.claude/worktrees/alpha`)],
      REPO,
    );
    assert.deepEqual(groups.map((g: { folder: { name: string }; sessions: Array<{ name: string }>; branch: string | null }) => [g.folder.name, g.sessions.map((x) => x.name), g.branch]), [
      ['Repo folder', ['b'], null],
      ['alpha', ['c', 'd'], 'other-branch'],
      ['zeta', ['a'], null],
    ]);
  });
});
