import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const created: string[] = [];

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
}

/** os.tmpdir() lies inside a git repository on some machines, so every fixture is its own repository. */
export function makeRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-mcp-repo-'));
  created.push(dir);
  git(dir, ['-c', 'init.defaultBranch=main', 'init']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'init']);
  return dir;
}

export function makeHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-mcp-home-'));
  created.push(dir);
  return dir;
}

/** Call after every server has been closed: SQLite files cannot be deleted on Windows while open. */
export function removeFixtures(): void {
  for (const dir of created.splice(0)) removeDirWithRetry(dir);
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Removes a directory, retrying while Windows still holds handles on it. */
export function removeDirWithRetry(dir: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code !== 'EBUSY' && code !== 'EPERM') || attempt >= 8) throw err;
      sleepSync(150);
    }
  }
}

/** A separate directory (for a git worktree); its registration lives in the main repository. */
export function makeScratchDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}

export function gitIn(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
