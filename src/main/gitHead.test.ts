import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseGitdirPointer, parseHeadBranch, readCurrentBranch } from './gitHead';

describe('parseHeadBranch', () => {
  it.each([
    ['ref: refs/heads/main\n', 'main'],
    ['ref: refs/heads/feature/NRPCON-1-do-things\n', 'feature/NRPCON-1-do-things'],
    ['3f786850e387550fdab836ed7e6dc881de23001b\n', null],
    ['', null],
  ])('reads %j as %j', (content, expected) => {
    // When
    const branch = parseHeadBranch(content);

    // Then
    expect(branch).toBe(expected);
  });
});

describe('parseGitdirPointer', () => {
  it('resolves a relative pointer against the working directory', () => {
    // When
    const gitDir = parseGitdirPointer('gitdir: ../repo/.git/worktrees/x\n', '/work/wt');

    // Then
    expect(gitDir).toBe('/work/repo/.git/worktrees/x');
  });

  it('keeps an absolute pointer', () => {
    // When
    const gitDir = parseGitdirPointer('gitdir: /repo/.git/worktrees/x', '/work/wt');

    // Then
    expect(gitDir).toBe('/repo/.git/worktrees/x');
  });

  it('rejects anything else', () => {
    // When
    const gitDir = parseGitdirPointer('not a pointer', '/work/wt');

    // Then
    expect(gitDir).toBeNull();
  });
});

describe('readCurrentBranch', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'dad-githead-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('reads the branch of a plain repository', async () => {
    // Given
    await fs.mkdir(path.join(root, '.git'));
    await fs.writeFile(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/feature/x\n');

    // When
    const branch = await readCurrentBranch(root);

    // Then
    expect(branch).toBe('feature/x');
  });

  it('follows a .git file to a worktree', async () => {
    // Given
    const worktree = path.join(root, 'wt');
    const gitDir = path.join(root, 'repo', '.git', 'worktrees', 'wt');
    await fs.mkdir(worktree, { recursive: true });
    await fs.mkdir(gitDir, { recursive: true });
    await fs.writeFile(path.join(worktree, '.git'), 'gitdir: ../repo/.git/worktrees/wt\n');
    await fs.writeFile(path.join(gitDir, 'HEAD'), 'ref: refs/heads/spike\n');

    // When
    const branch = await readCurrentBranch(worktree);

    // Then
    expect(branch).toBe('spike');
  });

  it('answers null for a directory that is not a repository', async () => {
    // When
    const branch = await readCurrentBranch(root);

    // Then
    expect(branch).toBeNull();
  });
});
