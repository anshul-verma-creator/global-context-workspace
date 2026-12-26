import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../apps/mcp/dist/cli.js');
const REQUEST_TIMEOUT_MS = 8_000;
const STOP_TIMEOUT_MS = 5_000;

export interface SpawnAgentOptions {
  cwd: string;
  home: string;
  user: string;
  clientName: string;
  env?: NodeJS.ProcessEnv;
}

export interface CallResult {
  text: string;
  notices?: string;
  isError: boolean;
}

export interface StdioAgent {
  call(tool: string, args: Record<string, unknown>): Promise<CallResult>;
  /** Hard kill (SIGKILL); resolves nothing, use `exited` to wait. */
  kill(): void;
  /** End stdin and wait for the process to exit. */
  stop(): Promise<void>;
  /** Resolves when the child has exited. */
  exited: Promise<void>;
  nonJsonStdout: string[];
}

interface Pending {
  label: string;
  resolve(value: Record<string, unknown>): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

/** Spawns `node apps/mcp/dist/cli.js` as a separate OS process and speaks newline-delimited JSON-RPC to it. */
export async function spawnAgent(opts: SpawnAgentOptions): Promise<StdioAgent> {
  // cli.ts does not start when VITEST or NODE_ENV=test is set (so importing it in unit tests is safe);
  // a real client never has those, so the child must not inherit them from the test runner.
  const env: NodeJS.ProcessEnv = { ...process.env, CONTEXT_HOME: opts.home, CONTEXT_USER: opts.user, LOG_LEVEL: 'error' };
  for (const key of Object.keys(env)) {
    if (key === 'VITEST' || key.startsWith('VITEST_')) delete env[key];
  }
  if (env['NODE_ENV'] === 'test') delete env['NODE_ENV'];
  // The server must resolve its own database and repository; an ambient override would defeat that.
  // Nor may a test run from inside Claude Code pass on that session's id.
  for (const key of ['CONTEXT_DB_PATH', 'CONTEXT_REPOSITORY_ID', 'CONTEXT_WORKSPACE_ID', 'CLAUDE_CODE_SESSION_ID']) {
    delete env[key];
  }
  Object.assign(env, opts.env);
  const child = spawn(process.execPath, [CLI], {
    cwd: opts.cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env,
  });

  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });

  // One server of Antigravity serves all projects, so its agents name theirs with every call.
  const project = opts.clientName.startsWith('antigravity') ? { project: opts.cwd } : {};
  const nonJsonStdout: string[] = [];
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let exitedFlag = false;

  let resolveExited: () => void = () => undefined;
  const exited = new Promise<void>((resolve) => {
    resolveExited = resolve;
    child.once('exit', () => {
      exitedFlag = true;
      for (const [id, p] of pending) {
        clearTimeout(p.timer);
        pending.delete(id);
        p.reject(new Error(`${p.label}: process exited before answering\nstderr: ${stderr}`));
      }
      resolve();
    });
  });
  // A spawn failure never emits 'exit': mark the agent exited and fail pending requests at once.
  child.once('error', (err) => {
    stderr += `spawn error: ${String(err)}\n`;
    exitedFlag = true;
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      pending.delete(id);
      p.reject(new Error(`${p.label}: ${String(err)}\nstderr: ${stderr}`));
    }
    resolveExited();
  });
  // A write racing the child's exit raises EPIPE on stdin; record it instead of crashing the runner.
  child.stdin.on('error', (err) => {
    stderr += `stdin error: ${String(err)}\n`;
  });

  const rl = readline.createInterface({ input: child.stdout, terminal: false });
  rl.on('line', (line) => {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      nonJsonStdout.push(line);
      return;
    }
    if (typeof msg !== 'object' || msg === null || (msg as { jsonrpc?: unknown }).jsonrpc !== '2.0') {
      nonJsonStdout.push(line);
      return;
    }
    const id = (msg as { id?: unknown }).id;
    if (typeof id !== 'number') return;
    const p = pending.get(id);
    if (p === undefined) return;
    clearTimeout(p.timer);
    pending.delete(id);
    p.resolve(msg as Record<string, unknown>);
  });

  function request(label: string, method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (exitedFlag || child.stdin.destroyed || !child.stdin.writable) {
        reject(new Error(`${label}: process is not running\nstderr: ${stderr}`));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${label}: no answer within ${String(REQUEST_TIMEOUT_MS)} ms\nstderr: ${stderr}`));
      }, REQUEST_TIMEOUT_MS);
      pending.set(id, { label, resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (err) => {
        if (err) {
          clearTimeout(timer);
          pending.delete(id);
          reject(new Error(`${label}: write failed: ${String(err)}\nstderr: ${stderr}`));
        }
      });
    });
  }

  try {
    const init = await request('initialize', 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: opts.clientName, version: '1.0.0' },
    });
    if (init['error'] !== undefined) throw new Error(`initialize failed: ${JSON.stringify(init['error'])}\nstderr: ${stderr}`);
  } catch (err) {
    // The caller never receives the agent, so it cannot clean up: kill the child here.
    child.kill('SIGKILL');
    await exited;
    throw err;
  }

  return {
    nonJsonStdout,
    exited,
    async call(tool, args): Promise<CallResult> {
      const res = await request(tool, 'tools/call', { name: tool, arguments: { ...project, ...args } });
      if (res['error'] !== undefined) {
        throw new Error(`${tool}: JSON-RPC error ${JSON.stringify(res['error'])}\nstderr: ${stderr}`);
      }
      const result = res['result'] as { content?: { text?: string }[]; isError?: boolean };
      const notices = result.content?.[1]?.text;
      return {
        text: result.content?.[0]?.text ?? '',
        ...(notices !== undefined ? { notices } : {}),
        isError: result.isError === true,
      };
    },
    kill(): void {
      child.kill('SIGKILL');
    },
    async stop(): Promise<void> {
      if (exitedFlag) return;
      child.stdin.end();
      const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), STOP_TIMEOUT_MS).unref());
      if ((await Promise.race([exited.then(() => 'exit' as const), timeout])) === 'timeout') {
        child.kill('SIGKILL');
        await exited;
      }
    },
  };
}
