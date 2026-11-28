import { PlaceholderManager, HandoffManager } from '@context-workspace/runtime';
import { ValidationError, createLogger, nowMs } from '@context-workspace/shared';
import { validateArgs } from './arg-validation.js';
import { MCP_RESOURCES } from './legacy-cloud-mcp-server.js';
import type { JsonRpcRequest, JsonRpcResponse } from './legacy-cloud-mcp-server.js';
import type { LocalAgentContext } from './local-agent-context.js';
import { LOCAL_SERVER_INSTRUCTIONS, LOCAL_TOOLS, canonicalToolName, negotiateProtocolVersion } from './tool-definitions.js';
import { TOOL_HANDLERS } from './tool-handlers.js';
import type { ToolResult } from './tool-handlers.js';

const log = createLogger({ component: 'local-mcp-server' });

interface ContentItem {
  type: 'text';
  text: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorResponse(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * Stdio MCP server bound to one repository and one agent session.
 *
 * The agent context (database, identity, session) is opened lazily by
 * `initialize`, or by the first `tools/call` when a client skips it.
 */
export class LocalMcpServer {
  private ctx: LocalAgentContext | undefined;
  private closed = false;

  constructor(
    private readonly open: (clientName?: string) => LocalAgentContext,
    private readonly now: () => number = nowMs,
  ) {}

  async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    // Callers may hand over anything that parsed as a JSON object, so check the shape.
    const shape: Record<string, unknown> = { ...req };
    const method = typeof shape['method'] === 'string' ? shape['method'] : undefined;
    const isNotification = req.id === undefined || (method?.startsWith('notifications/') ?? false);
    const id = req.id ?? null;

    if (method === undefined || shape['jsonrpc'] !== '2.0') {
      if (isNotification) return null;
      return errorResponse(id, -32600, 'Invalid Request: "jsonrpc" must be "2.0" and "method" must be a string');
    }
    if (this.closed) {
      return isNotification ? null : errorResponse(id, -32603, 'Internal error: server is closed');
    }

    const params: Record<string, unknown> = req.params ?? {};

    try {
      switch (method) {
        case 'initialize':
          return isNotification ? null : this.initialize(id, params);

        case 'ping':
          return isNotification ? null : { jsonrpc: '2.0', id, result: {} };

        case 'tools/list':
          return isNotification ? null : { jsonrpc: '2.0', id, result: { tools: LOCAL_TOOLS } };

        case 'tools/call':
          return isNotification ? null : await this.callTool(id, params);

        case 'resources/list':
          return isNotification ? null : { jsonrpc: '2.0', id, result: { resources: MCP_RESOURCES } };

        case 'resources/read':
          return isNotification ? null : await this.readResource(id, params);

        case 'prompts/list':
          return isNotification ? null : { jsonrpc: '2.0', id, result: { prompts: [] } };

        case 'logging/setLevel':
          return isNotification ? null : { jsonrpc: '2.0', id, result: {} };

        default:
          // notifications/initialized and any other notification need no answer
          return isNotification ? null : errorResponse(id, -32601, `Method not found: ${method}`);
      }
    } catch (err) {
      log.error('MCP request error', { method, error: String(err) });
      return isNotification ? null : errorResponse(id, -32603, `Internal error: ${String(err)}`);
    }
  }

  /** One JSON-RPC message line in, one response line out (null when no response is due). */
  async handleMessage(raw: string): Promise<string | null> {
    const trimmed = raw.trim();
    if (trimmed === '') return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return JSON.stringify(errorResponse(null, -32700, 'Parse error: invalid JSON'));
    }
    if (!isRecord(parsed)) {
      return JSON.stringify(errorResponse(null, -32600, 'Invalid Request: expected JSON object'));
    }
    const response = await this.handleRequest(parsed as unknown as JsonRpcRequest);
    return response === null ? null : JSON.stringify(response);
  }

  /** Releases this agent's leases and closes its session. Safe to call more than once. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.ctx?.close();
  }

  private context(clientName?: string): LocalAgentContext {
    this.ctx ??= this.open(clientName);
    return this.ctx;
  }

  private initialize(id: string | number | null, params: Record<string, unknown>): JsonRpcResponse {
    const clientInfo = params['clientInfo'];
    const clientName = isRecord(clientInfo) && typeof clientInfo['name'] === 'string' ? clientInfo['name'] : undefined;
    this.context(clientName);
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: negotiateProtocolVersion(params['protocolVersion']),
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'global-context-workspace-mcp', version: '0.1.0' },
        instructions: LOCAL_SERVER_INSTRUCTIONS,
      },
    };
  }

  private toolResponse(id: string | number | null, text: string, isError: boolean, notices: string[]): JsonRpcResponse {
    const content: ContentItem[] = [{ type: 'text', text }];
    if (notices.length > 0) content.push({ type: 'text', text: `[workspace notices]\n${notices.join('\n')}` });
    return { jsonrpc: '2.0', id, result: { content, ...(isError ? { isError: true } : {}) } };
  }

  private async callTool(id: string | number | null, params: Record<string, unknown>): Promise<JsonRpcResponse> {
    const name = params['name'];
    if (typeof name !== 'string' || name === '') {
      return errorResponse(id, -32602, 'Invalid params: tool "name" is required');
    }
    const canonical = canonicalToolName(name);
    const tool = LOCAL_TOOLS.find((t) => t.name === canonical);
    const handler = canonical !== undefined ? TOOL_HANDLERS[canonical] : undefined;
    if (tool === undefined || handler === undefined) {
      return errorResponse(id, -32601, `Tool not found: ${name}`);
    }

    const checked = validateArgs(tool.inputSchema, params['arguments'] ?? {});
    if (!checked.ok) {
      return this.toolResponse(id, `Invalid arguments: ${checked.errors.join('; ')}`, true, []);
    }

    const ctx = this.context();
    let result: ToolResult;
    try {
      const now = this.now();
      // Before touching: a lease that lapsed while the agent was idle must be noticed, not revived silently.
      ctx.leaseWatch.check(now);
      ctx.runtime.leases.touchSession(ctx.repo.repositoryId, ctx.identity.sessionId, now);
      result = await handler(ctx, checked.value, now);
      ctx.leaseWatch.refresh(now);
    } catch (err) {
      if (err instanceof ValidationError) {
        return this.toolResponse(id, `Invalid arguments: ${err.message}`, true, []);
      }
      log.error('Tool handler failed', { tool: canonical ?? name, error: String(err) });
      const message = err instanceof Error ? err.message : String(err);
      return this.toolResponse(id, `Internal error: ${message}`, true, []);
    }

    return this.toolResponse(id, result.text, result.isError === true, [
      ...ctx.leaseWatch.drain(),
      ...this.collectNotices(ctx),
    ]);
  }

  private collectNotices(ctx: LocalAgentContext): string[] {
    try {
      return ctx.notices.collect(this.now());
    } catch (err) {
      log.warn('Could not collect notices', { error: String(err) });
      return [];
    }
  }

  private async readResource(id: string | number | null, params: Record<string, unknown>): Promise<JsonRpcResponse> {
    const uri = params['uri'];
    if (typeof uri !== 'string' || uri === '') {
      return errorResponse(id, -32602, 'Invalid params: resource "uri" is required');
    }
    const known = MCP_RESOURCES.find((r) => r.uri === uri);
    if (known === undefined) return errorResponse(id, -32602, `Resource not found: ${uri}`);

    const ctx = this.context();
    const { repositoryId } = ctx.repo;
    let text: string;
    try {
      switch (uri) {
        case 'context://current':
          text = (await TOOL_HANDLERS['context_current']?.(ctx, {}, this.now()))?.text ?? '';
          break;
        case 'context://decisions':
          text = JSON.stringify(ctx.runtime.objects.list({ repositoryId, types: ['DECISION'] }), null, 2);
          break;
        case 'context://handoff': {
          const handoffs = new HandoffManager(ctx.runtime.objects);
          const latest = handoffs.getLatestHandoff(repositoryId);
          text = JSON.stringify(latest ?? {}, null, 2);
          break;
        }
        default:
          text = JSON.stringify(new PlaceholderManager(ctx.runtime.objects).listActive(repositoryId), null, 2);
      }
    } catch (err) {
      return errorResponse(id, -32603, `Failed to read resource: ${String(err)}`);
    }
    return { jsonrpc: '2.0', id, result: { contents: [{ uri, mimeType: known.mimeType, text }] } };
  }
}
