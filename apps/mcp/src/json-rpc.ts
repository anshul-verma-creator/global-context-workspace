export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface McpResource {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export const MCP_RESOURCES: McpResource[] = [
  {
    uri: 'context://current',
    name: 'Active Workspace Context',
    description: 'Current compiled active workspace context, tasks, and constraints',
    mimeType: 'text/markdown',
  },
  {
    uri: 'context://decisions',
    name: 'Architectural Decisions',
    description: 'Active and superseding architectural decisions',
    mimeType: 'application/json',
  },
  {
    uri: 'context://handoff',
    name: 'Agent Handoff',
    description: 'Latest structured handoff state between agents',
    mimeType: 'application/json',
  },
  {
    uri: 'context://placeholders',
    name: 'Placeholders & Stubs',
    description: 'Active placeholders, stubs, and mocks awaiting completion',
    mimeType: 'application/json',
  },
];
