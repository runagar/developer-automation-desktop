import { promises as fs } from 'fs';
import * as path from 'path';

const HEAD_REF = /^ref:\s*refs\/heads\/(.+)$/;
const GITDIR_POINTER = /^gitdir:\s*(.+)$/;

export function parseHeadBranch(content: string): string | null {
  const match = HEAD_REF.exec(content.trim());
  return match ? match[1].trim() : null;
}

export function parseGitdirPointer(content: string, workingDir: string): string | null {
  const match = GITDIR_POINTER.exec(content.trim());
  return match ? path.resolve(workingDir, match[1].trim()) : null;
}

async function resolveGitDir(workingDir: string): Promise<string | null> {
  const dotGit = path.join(workingDir, '.git');
  const stat = await fs.stat(dotGit);
  if (stat.isDirectory()) return dotGit;
  return parseGitdirPointer(await fs.readFile(dotGit, 'utf8'), workingDir);
}

export async function readCurrentBranch(workingDir: string): Promise<string | null> {
  try {
    const gitDir = await resolveGitDir(workingDir);
    if (!gitDir) return null;
    return parseHeadBranch(await fs.readFile(path.join(gitDir, 'HEAD'), 'utf8'));
  } catch {
    // A working directory that is not a git repository has no branch to record.
    return null;
  }
}
