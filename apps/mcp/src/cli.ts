#!/usr/bin/env node
/**
 * MCP stdio transport entry-point.
 *
 * STDOUT CONTRACT: only newline-delimited JSON-RPC 2.0 messages are written to stdout.
 * All logs, structured output, and debug information go exclusively to stderr.
 *
 * This is required for compatibility with all MCP clients (Claude Desktop, Cursor,
 * VS Code extensions, Antigravity IDE, etc.) that read MCP messages from stdout.
 */
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isProjectFolder } from '@context-workspace/runtime';
import { LocalMcpServer } from './local-mcp-server.js';
import { openLocalAgentContext } from './local-agent-context.js';

/** Speaks on stdin and stdout until the client is gone. */
export function main(): void {
  const server = new LocalMcpServer(
    (clientName, projectDir) =>
      openLocalAgentContext({
        cwd: projectDir ?? process.cwd(),
        env: process.env,
        ...(clientName !== undefined ? { clientName } : {}),
      }),
    undefined,
    !isProjectFolder(process.cwd()),
  );

  // IMPORTANT: do NOT set `output` on readline — that would cause readline to
  // write prompt characters and echoed input to stdout, corrupting the MCP channel.
  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false, // non-interactive; never write prompts to stdout
  });

  const inFlight = new Set<Promise<void>>();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return; // ignore blank lines silently — do NOT write anything to stdout

    const task = server
      .handleMessage(trimmed)
      .then((response) => {
        // stdout receives ONLY valid JSON-RPC 2.0 response strings
        if (response !== null) process.stdout.write(response + '\n');
      })
      .catch((err: unknown) => {
        process.stderr.write(`[MCP] message handling failed: ${String(err)}\n`);
      });
    inFlight.add(task);
    void task.finally(() => inFlight.delete(task));
  });

  const shutdown = (): void => {
    server.close();
    process.exit(0);
  };

  // Stdin closed: let answers to requests already read go out before the session ends.
  rl.on('close', () => {
    void Promise.allSettled([...inFlight]).then(shutdown);
  });

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // The client went away without closing stdin: release leases rather than hold them until the TTL.
  process.stdout.on('error', shutdown);

  // Uncaught errors → stderr only, never stdout. Release leases on the way out; if even that fails
  // (or the process is killed outright), leases expire on their own TTL.
  process.on('uncaughtException', (err) => {
    process.stderr.write(`[MCP] uncaughtException: ${String(err)}\n`);
    try {
      server.close();
    } finally {
      process.exit(1);
    }
  });
  process.on('unhandledRejection', (reason) => {
    process.stderr.write(`[MCP] unhandledRejection: ${String(reason)}\n`);
  });
}

/** Whether Node was started with this file, whatever folder or link it was called through. */
function isStarted(): boolean {
  const [, script] = process.argv;
  try {
    return script !== undefined && fs.realpathSync(script) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isStarted()) {
  try {
    main();
  } catch (err) {
    // Fatal startup error → stderr only
    process.stderr.write(`[MCP] Fatal startup error: ${String(err)}\n`);
    process.exit(1);
  }
}
