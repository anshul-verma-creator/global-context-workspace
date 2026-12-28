#!/usr/bin/env node
/**
 * The `context` command.
 *
 * STDOUT CONTRACT for `context hook`: only the JSON answer its caller reads, or nothing.
 */

// The runtime logs every store it opens; only problems are of interest here. Set before it is loaded.
process.env['LOG_LEVEL'] ??= 'error';

const USAGE = `Usage: context <command>

  setup [--undo]             connect every editor on this computer, or take that back
  live [--port <number>]     show every project agents work in, live, in a browser
  status                     agents, leases and intents in this repository
  version                    print the version
  mcp                        be the server that gives an agent the tools; for editors that start it by name

For a single editor, and for what the editors run themselves:
  install-hooks [--local | --user | --vscode | --opencode | --antigravity]
                             make Claude Code check every edit in this repository, and give
                             every new session its shared context;
                             --local writes .claude/settings.local.json, which is not shared;
                             --user covers every folder you use Claude Code in;
                             --vscode does the same for the Copilot agent of VS Code, in every folder;
                             --opencode for OpenCode, in every folder;
                             --antigravity for Antigravity, in every folder
  hook pre-tool-use          check an edit; run by Claude Code, which passes JSON on stdin
  hook shell-check           refuse git commands that would throw away what another agent is changing;
                             also run by Claude Code
  hook session-start         print the shared context for a new session; also run by Claude Code
  hook tool-use              note which plugin a session uses, for the live view; also run by Claude Code
  hook shell-changes         hold the files a terminal command changed; also run by Claude Code
  hook turn                  note when a session gets work and is done, for the live view; also run by Claude Code
  hook copilot-...           the same for VS Code: pre-tool-use, session-start, turn-started, turn-ended
  hook opencode              the same for OpenCode; run by the plugin that install-hooks puts there
  hook antigravity           the same for Antigravity
`;

/** Per hook event: its function in hooks/claude-code.ts, and what a failure meant for the user. */
const CLAUDE_HOOKS = {
  'pre-tool-use': { run: 'preToolUse', failure: "this edit was not checked against other agents' leases" },
  'shell-check': { run: 'shellCheck', failure: "this command was not checked against other agents' work" },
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

/** A hook answers one question, during which its repository stays the same. */
async function forOneQuestion<T>(load: () => Promise<T>): Promise<T> {
  const { rememberRepoIdentities } = await import('@context-workspace/runtime');
  rememberRepoIdentities();
  return load();
}

/** Of all terminal commands only a few git commands need more than a look at their words, which takes no time. */
async function isHarmless(command: unknown): Promise<boolean> {
  const { MAY_LOSE_WORK } = await import('./git-losses.js');
  return typeof command !== 'string' || !MAY_LOSE_WORK.test(command);
}

/**
 * Never blocks an edit or a session because of its own failure. The modules are loaded inside the
 * `try` so that this also covers a missing build or a native module that does not load.
 */
async function hook(event: string | undefined): Promise<void> {
  if (event === undefined || !Object.hasOwn(CLAUDE_HOOKS, event)) return;
  const { run, failure } = CLAUDE_HOOKS[event as keyof typeof CLAUDE_HOOKS];
  try {
    const { readFileSync } = await import('node:fs');
    const input = readFileSync(0, 'utf8');
    if (run === 'shellCheck' && (await isHarmless((JSON.parse(input) as { tool_input?: { command?: unknown } }).tool_input?.command))) return;
    const hooks = await forOneQuestion(() => import('./hooks/claude-code.js'));
    process.stdout.write(await hooks[run](input, process.env, Date.now()));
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
    const input = readFileSync(0, 'utf8');
    if (event === 'copilot-pre-tool-use') {
      const { toolName, toolArgs } = JSON.parse(input) as { toolName?: string; toolArgs?: { command?: unknown } };
      if ((toolName === 'bash' || toolName === 'powershell') && (await isHarmless(toolArgs?.command))) return;
    }
    const hooks = await forOneQuestion(() => import('./hooks/copilot.js'));
    process.stdout.write(await hooks[COPILOT_HOOKS[event]](input, process.env, Date.now()));
  } catch (err) {
    process.stderr.write(`context-workspace: ${event} failed: ${String(err)}\n`);
  }
}

async function opencodeHook(): Promise<void> {
  try {
    const { readFileSync } = await import('node:fs');
    const { opencode } = await forOneQuestion(() => import('./hooks/opencode.js'));
    process.stdout.write(await opencode(readFileSync(0, 'utf8'), process.env, Date.now()));
  } catch (err) {
    process.stderr.write(`context-workspace: ${String(err)}\n`);
  }
}

async function antigravityHook(): Promise<void> {
  try {
    const { readFileSync } = await import('node:fs');
    const input = readFileSync(0, 'utf8');
    // Every call to the model asks, and only the first one of a turn is of interest. The others must not wait.
    if (/"hookEventName":\s*"PreInvocation"/.test(input) && !/"invocationNum":\s*0\b/.test(input)) {
      process.stdout.write('{}');
      return;
    }
    const { antigravity } = await forOneQuestion(() => import('./hooks/antigravity.js'));
    process.stdout.write(await antigravity(input, process.env, Date.now()));
  } catch (err) {
    process.stderr.write(`context-workspace: ${String(err)}\n`);
    // Without an answer older versions refuse the tool call.
    process.stdout.write('{"decision":"allow"}');
  }
}

async function status(): Promise<void> {
  const { statusText } = await import('./status.js');
  process.stdout.write(statusText({ cwd: process.cwd(), env: process.env, now: Date.now() }));
}

async function runSetup(options: string[]): Promise<void> {
  const { homedir } = await import('node:os');
  if (options.length === 0) await requireStore();
  const { setup } = await import('./setup/setup.js');
  const place = { home: homedir(), env: process.env, platform: process.platform };
  process.stdout.write(setup({ options, cliPath: await ownPath(), place }));
}

/** The tools and the hooks fail quietly where the database does not run, so nobody should be connected there. */
async function requireStore(): Promise<void> {
  try {
    const { LocalDb } = await import('@context-workspace/database');
    new LocalDb({ dbPath: ':memory:' }).close();
  } catch (err) {
    const why = err instanceof Error ? err.message.split('\n')[0] : String(err);
    throw new Error(`the database does not run here, so nothing was changed. It needs Node 22.14 or newer (this is ${process.versions.node}) and, on Linux, glibc 2.34 or newer, as in Ubuntu 22.04 or Debian 12: ${why ?? ''}`);
  }
}

/** This file, as others can call it. */
async function ownPath(): Promise<string> {
  const { fileURLToPath } = await import('node:url');
  return fileURLToPath(import.meta.url).replace(/\\/g, '/');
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

/** The same server that `setup` enters, for whoever knows only the name of the package: `npx -y context-workspace mcp`. */
async function serve(): Promise<void> {
  const { pathToFileURL } = await import('node:url');
  const { serverPathOf } = await import('./setup/setup.js');
  const server = (await import(pathToFileURL(serverPathOf(await ownPath())).href)) as { main(): void };
  server.main();
}

async function install(options: string[]): Promise<void> {
  const { homedir } = await import('node:os');
  const { resolveRepoIdentity } = await import('@context-workspace/runtime');
  const { hookSettingsFile, installHooks, requireMainCheckout } = await import('./install-hooks.js');
  const cliPath = await ownPath();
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
  if (options.length === 1 && options[0] === '--antigravity') {
    const { antigravityHooksFile, installAntigravityHooks } = await import('./install-antigravity-hooks.js');
    requireMainCheckout(cliPath, '--antigravity');
    const installed = installAntigravityHooks({ file: antigravityHooksFile(homedir()), cliPath });
    process.stdout.write(`Hooks ${installed.outcome}: ${installed.file}\n`);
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
      else if (args[1] === 'antigravity') await antigravityHook();
      else await hook(args[1]);
      return;
    case 'setup':
      await runSetup(args.slice(1));
      return;
    case 'version':
    case '--version':
    case '-v':
      process.stdout.write(`${process.env['CONTEXT_WORKSPACE_VERSION'] ?? 'from the repository'}\n`);
      return;
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(USAGE);
      return;
    case 'status':
      await status();
      return;
    case 'live':
      await live(args.slice(1));
      return;
    case 'mcp':
      await serve();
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
