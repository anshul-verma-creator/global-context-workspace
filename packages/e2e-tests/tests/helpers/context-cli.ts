import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONTEXT_CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../apps/cli/dist/cli.js');

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `node apps/cli/dist/cli.js <args>` the way Claude Code runs a hook: JSON on stdin, answer on stdout. */
export function runContextCli(args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; stdin?: string }): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(env)) if (/^(CLAUDE|COPILOT|CONTEXT_|LOG_LEVEL)/.test(key)) delete env[key];
    const child = spawn(process.execPath, [CONTEXT_CLI, ...args], {
      cwd: opts.cwd,
      windowsHide: true,
      env: { ...env, ...opts.env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.once('error', reject);
    child.once('close', (code) => {
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(opts.stdin ?? '');
  });
}
