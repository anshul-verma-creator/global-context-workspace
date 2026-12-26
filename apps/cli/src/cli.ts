#!/usr/bin/env node
/**
 * The `context` command.
 *
 * STDOUT CONTRACT for `context hook`: only the JSON answer its caller reads, or nothing.
 */

// The runtime logs every store it opens; only problems are of interest here. Set before it is loaded.
process.env['LOG_LEVEL'] ??= 'error';

const USAGE = `Usage: context <command>

  status                     agents, leases and intents in this repository
  live [--port <number>]     show every project agents work in, live, in a browser
  install-hooks [--local | --user | --vscode | --opencode]
                             make Claude Code check every edit in this repository, and give
                             every new session its shared context;
                             --local writes .claude/settings.local.json, which is not shared;
                             --user covers every folder you use Claude Code in;
                             --vscode does the same for the Copilot agent of VS Code, in every folder;
                             --opencode for OpenCode, in every folder
  hook pre-tool-use          check an edit; run by Claude Code, which passes JSON on stdin
  hook session-start         print the shared context for a new session; also run by Claude Code
  hook tool-use              note which plugin a session uses, for the live view; also run by Claude Code
  hook shell-changes         hold the files a terminal command changed; also run by Claude Code
  hook turn                  note when a session gets work and is done, for the live view; also run by Claude Code
  hook copilot-...           the same for VS Code: pre-tool-use, session-start, turn-started, turn-ended
  hook opencode              the same for OpenCode; run by the plugin that install-hooks puts there
`;

/** Per hook event: its function in hooks/claude-code.ts, and what a failure meant for the user. */
const CLAUDE_HOOKS = {
  'pre-tool-use': { run: 'preToolUse', failure: "this edit was not checked against other agents' leases" },
  'session-start': { run: 'sessionStart', failure: 'this session started without the shared context' },
  // Only a picture misses it, so nobody is told.
  'tool-use': { run: 'toolUse', failure: undefined },
  'shell-changes': { run: 'shellChanges', failure: undefined },
  turn: { run: 'turn', failure: undefined },
} as const;

/** The same for the agent of VS Code: functions in hooks/copilot.ts. It has no way to show the user a failure. */
const COPILOT_HOOKS = {
  'copilot-pre-tool-use': 'preToolUse',
  'copilot-session-start': 'sessionStart',
  'copilot-turn-started': 'turnStarted',
  'copilot-turn-ended': 'turnEnded',
} as const;

/**
 * Never blocks an edit or a session because of its own failure. The modules are loaded inside the
 * `try` so that this also covers a missing build or a native module that does not load.
 */
async function hook(event: string | undefined): Promise<void> {
  if (event === undefined || !Object.hasOwn(CLAUDE_HOOKS, event)) return;
  const { run, failure } = CLAUDE_HOOKS[event as keyof typeof CLAUDE_HOOKS];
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

async function copilotHook(event: keyof typeof COPILOT_HOOKS): Promise<void> {
  try {
    const { readFileSync } = await import('node:fs');
    const hooks = await import('./hooks/copilot.js');
    process.stdout.write(await hooks[COPILOT_HOOKS[event]](readFileSync(0, 'utf8'), process.env, Date.now()));
  } catch (err) {
    process.stderr.write(`context-workspace: ${event} failed: ${String(err)}\n`);
  }
}

async function opencodeHook(): Promise<void> {
  try {
    const { readFileSync } = await import('node:fs');
    const { opencode } = await import('./hooks/opencode.js');
    process.stdout.write(await opencode(readFileSync(0, 'utf8'), process.env, Date.now()));
  } catch (err) {
    process.stderr.write(`context-workspace: ${String(err)}\n`);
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
  const { hookSettingsFile, installHooks, requireMainCheckout } = await import('./install-hooks.js');
  const cliPath = fileURLToPath(import.meta.url).replace(/\\/g, '/');
  if (options.length === 1 && options[0] === '--vscode') {
    const { installVscodeHooks, vscodeHooksFile } = await import('./install-vscode-hooks.js');
    requireMainCheckout(cliPath, '--vscode');
    const installed = installVscodeHooks({ file: vscodeHooksFile(process.env, homedir()), cliPath });
    process.stdout.write(`Hooks ${installed.outcome}: ${installed.file}\n`);
    return;
  }
  if (options.length === 1 && options[0] === '--opencode') {
    const { installOpencodePlugin, opencodePluginFile } = await import('./install-opencode-plugin.js');
    requireMainCheckout(cliPath, '--opencode');
    const installed = installOpencodePlugin({ file: opencodePluginFile(process.env, homedir()), cliPath });
    process.stdout.write(`Plugin ${installed.outcome}: ${installed.file}\n`);
    return;
  }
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
      if (args[1] !== undefined && Object.hasOwn(COPILOT_HOOKS, args[1])) await copilotHook(args[1] as keyof typeof COPILOT_HOOKS);
      else if (args[1] === 'opencode') await opencodeHook();
      else await hook(args[1]);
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
