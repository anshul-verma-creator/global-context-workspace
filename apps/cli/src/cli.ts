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
  live [--port <number>]     show every project agents work in, live, in a browser
  install-hooks [--local | --user]
                             make Claude Code check every edit in this repository, and give
                             every new session its shared context;
                             --local writes .claude/settings.local.json, which is not shared;
                             --user covers every folder you use Claude Code in
  hook pre-tool-use          check an edit; run by Claude Code, which passes JSON on stdin
  hook session-start         print the shared context for a new session; also run by Claude Code
  hook tool-use              note which plugin a session uses, for the live view; also run by Claude Code
  hook shell-changes         hold the files a terminal command changed; also run by Claude Code
  hook turn                  note when a session gets work and is done, for the live view; also run by Claude Code
`;

/** Per hook event: its function in hooks/claude-code.ts, and what a failure meant for the user. */
const HOOKS = {
  'pre-tool-use': { run: 'preToolUse', failure: "this edit was not checked against other agents' leases" },
  'session-start': { run: 'sessionStart', failure: 'this session started without the shared context' },
  // Only a picture misses it, so nobody is told.
  'tool-use': { run: 'toolUse', failure: undefined },
  'shell-changes': { run: 'shellChanges', failure: undefined },
  turn: { run: 'turn', failure: undefined },
} as const;

/**
 * Never blocks an edit or a session because of its own failure. The modules are loaded inside the
 * `try` so that this also covers a missing build or a native module that does not load.
 */
async function hook(event: string | undefined): Promise<void> {
  if (event === undefined || !Object.hasOwn(HOOKS, event)) return;
  const { run, failure } = HOOKS[event as keyof typeof HOOKS];
  try {
    const { readFileSync } = await import('node:fs');
    const hooks = await import('./hooks/claude-code.js');
    process.stdout.write(await hooks[run](readFileSync(0, 'utf8'), process.env, Date.now()));
  } catch (err) {
    if (failure === undefined) return;
    const message = `context-workspace: ${failure}: ${String(err)}`;
    process.stderr.write(`${message}\n`);
    // Claude Code hides the stderr of a hook that exits 0, so the developer is told this way too.
    process.stdout.write(JSON.stringify({ systemMessage: message }));
  }
}

async function status(): Promise<void> {
  const { statusText } = await import('./status.js');
  process.stdout.write(statusText({ cwd: process.cwd(), env: process.env, now: Date.now() }));
}

async function live(options: string[]): Promise<void> {
  const { LIVE_PORT, startLiveServer } = await import('./live/server.js');
  const [option, value, ...rest] = options;
  const port = option === undefined ? LIVE_PORT : Number(value);
  if ((option !== undefined && option !== '--port') || rest.length > 0 || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('live takes nothing, or --port and a number');
  }
  const { url } = await startLiveServer({ env: process.env, port });
  process.stdout.write(`Live view: ${url}\nPress Ctrl+C to stop.\n`);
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
  process.stdout.write(`Hooks ${outcome}: ${file}\n`);
}

async function main(args: string[]): Promise<void> {
  switch (args[0]) {
    case 'hook':
      await hook(args[1]);
      return;
    case 'status':
      await status();
      return;
    case 'live':
      await live(args.slice(1));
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
