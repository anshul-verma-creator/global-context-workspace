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
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}
