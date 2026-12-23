#!/usr/bin/env node
/**
 * The `context` command.
 *
 * STDOUT CONTRACT for `context hook`: only the JSON answer Claude Code reads, or nothing.
 */

// The runtime logs every store it opens; only problems are of interest here. Set before it is loaded.
process.env['LOG_LEVEL'] ??= 'error';

const USAGE = `Usage: context <command>

  status                     agents, leases and intents in this repository
  install-hooks [--local | --user]
                             make Claude Code check every edit in this repository;
                             --local writes .claude/settings.local.json, which is not shared;
                             --user covers every folder you use Claude Code in
  hook pre-tool-use          check an edit; run by Claude Code, which passes JSON on stdin
`;

/**
 * Never blocks an edit because of its own failure. The modules are loaded inside the `try` so that
 * this also covers a missing build or a native module that does not load.
 */
async function hook(event: string | undefined): Promise<void> {
  if (event !== 'pre-tool-use') return;
  try {
    const { readFileSync } = await import('node:fs');
    const { preToolUse } = await import('./hooks/claude-code.js');
    process.stdout.write(preToolUse(readFileSync(0, 'utf8'), process.env, Date.now()));
  } catch (err) {
    const message = `context-workspace: this edit was not checked against other agents' leases: ${String(err)}`;
    process.stderr.write(`${message}\n`);
    // Claude Code hides the stderr of a hook that exits 0, so the developer is told this way too.
    process.stdout.write(JSON.stringify({ systemMessage: message }));
  }
}

async function status(): Promise<void> {
  const { statusText } = await import('./status.js');
  process.stdout.write(statusText({ cwd: process.cwd(), env: process.env, now: Date.now() }));
}

async function install(options: string[]): Promise<void> {
  const { homedir } = await import('node:os');
  const { fileURLToPath } = await import('node:url');
  const { resolveRepoIdentity } = await import('@context-workspace/runtime');
  const { hookSettingsFile, installHooks } = await import('./install-hooks.js');
  const cliPath = fileURLToPath(import.meta.url).replace(/\\/g, '/');
  const target = hookSettingsFile({
    options,
    cliPath,
    env: process.env,
    home: homedir(),
    repoRoot: () => resolveRepoIdentity(process.cwd(), process.env).rootPath,
  });
  const { file, outcome } = installHooks({ file: target, cliPath });
  process.stdout.write(`Edit hook ${outcome}: ${file}\n`);
}

async function main(args: string[]): Promise<void> {
  switch (args[0]) {
    case 'hook':
      await hook(args[1]);
      return;
    case 'status':
      await status();
      return;
    case 'install-hooks':
      await install(args.slice(1));
      return;
    default:
      process.stderr.write(USAGE);
      process.exitCode = 1;
  }
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`context: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
