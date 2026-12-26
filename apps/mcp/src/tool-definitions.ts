/**
 * Tool definitions for the local MCP server.
 *
 * Tool names use underscores only (some MCP clients reject dots). The schemas
 * returned by tools/list are valid JSON Schema and are also the single source
 * for argument validation (see arg-validation.ts).
 */

import { LEASE_DEFAULT_TTL_MS } from '@context-workspace/database';

export interface JsonPropertySchema {
  type: 'string' | 'number' | 'boolean' | 'array';
  description?: string;
  enum?: string[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  maxItems?: number;
  items?: { type: 'string'; maxLength?: number };
}

export interface JsonObjectSchema {
  type: 'object';
  properties: Record<string, JsonPropertySchema>;
  required?: string[];
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: JsonObjectSchema;
}

export const LOCAL_TOOLS: ToolDef[] = [
  {
    name: 'context_search',
    description:
      'Search shared project context when existing decisions, conventions, active tasks, prior agent work, or project history may affect the current task. Use before implementing non-trivial changes.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 500, description: 'Search term or keywords' },
        types: {
          type: 'array',
          items: { type: 'string', maxLength: 40 },
          maxItems: 14,
          description: 'Filter by object types: DECISION, TASK, CONSTRAINT, ERROR, PLACEHOLDER, etc.',
        },
        limit: { type: 'number', minimum: 1, maximum: 50, description: 'Maximum results to return (default: 10)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'context_get',
    description:
      'Retrieve full details of a specific context object by ID when referenced in search results, handoffs, or decision relationships.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, maxLength: 100, description: 'Context object ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'context_current',
    description:
      'Compile active shared project context at the beginning of a task or before modifying files to understand current decisions, constraints, ongoing work, work that an agent left unfinished, and repository state within token budget.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', maxLength: 500, description: 'Current active task title or description' },
        resource: { type: 'string', maxLength: 500, description: 'File path currently being worked on' },
        tokenBudget: {
          type: 'number',
          minimum: 200,
          maximum: 16000,
          description: 'Maximum token budget (default: 2000)',
        },
      },
    },
  },
  {
    name: 'context_handoff',
    description:
      'Get the latest handoff at the start of a session to understand recent progress, or record a new handoff after completing meaningful work to preserve context and next steps for subsequent agents. Creating a handoff releases your leases.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'create'], description: 'Action to perform' },
        summary: { type: 'string', maxLength: 2000, description: 'Handoff summary (for create)' },
        completed: {
          type: 'array',
          items: { type: 'string', maxLength: 1000 },
          maxItems: 50,
          description: 'Completed milestones (for create)',
        },
        remaining: { type: 'array', items: { type: 'string', maxLength: 1000 }, maxItems: 50, description: 'Remaining tasks (for create)' },
        blockers: { type: 'array', items: { type: 'string', maxLength: 1000 }, maxItems: 50, description: 'Active blockers (for create)' },
        known_issues: { type: 'array', items: { type: 'string', maxLength: 1000 }, maxItems: 50, description: 'Known issues (for create)' },
        next_step: { type: 'string', maxLength: 1000, description: 'Immediate next step (for create)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'context_report_decision',
    description:
      'Record an architectural, design, or implementation decision when making significant technical choices or superseding earlier decisions, keeping other agents and sessions aligned.',
    inputSchema: {
      type: 'object',
      properties: {
        decision: { type: 'string', minLength: 1, maxLength: 2000, description: 'The decision statement' },
        rationale: { type: 'string', maxLength: 4000, description: 'Why this decision was made' },
        resources: { type: 'array', items: { type: 'string', maxLength: 500 }, maxItems: 50, description: 'Files this decision applies to' },
        supersedesId: { type: 'string', maxLength: 100, description: 'ID of the earlier decision this replaces, as it is listed' },
        requiresConfirmation: {
          type: 'boolean',
          description: 'Whether the developer should confirm this decision before it takes effect',
        },
      },
      required: ['decision'],
    },
  },
  {
    name: 'context_report_intent',
    description:
      'Declare planned work and target files before editing shared code to notify other collaborating agents and avoid conflicting changes.',
    inputSchema: {
      type: 'object',
      properties: {
        intent: { type: 'string', minLength: 1, maxLength: 2000, description: 'Planned action description' },
        targetResources: {
          type: 'array',
          items: { type: 'string', maxLength: 500 },
          maxItems: 50,
          description: 'Files planned to touch',
        },
      },
      required: ['intent'],
    },
  },
  {
    name: 'context_report_placeholder',
    description:
      'Record a temporary mock, stub, or placeholder introduced during development with its intended replacement so other agents do not treat it as complete.',
    inputSchema: {
      type: 'object',
      properties: {
        resource: { type: 'string', minLength: 1, maxLength: 500, description: 'File path containing the placeholder' },
        description: { type: 'string', minLength: 1, maxLength: 2000, description: 'Description of the mock/stub' },
        intendedReplacement: {
          type: 'string',
          maxLength: 2000,
          description: 'What this should be replaced with',
        },
      },
      required: ['resource', 'description'],
    },
  },
  {
    name: 'context_report_question',
    description:
      'Record an unresolved technical question, ambiguity, or blocker that requires clarification before proceeding.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', minLength: 1, maxLength: 2000, description: 'The question or blocker' },
        context: { type: 'string', maxLength: 4000, description: 'Background context for the question' },
        blocking: { type: 'boolean', description: 'Whether this question blocks further progress' },
      },
      required: ['question'],
    },
  },
  {
    name: 'context_conflicts',
    description:
      'Check for active resource leases and concurrent edit conflicts before modifying files or starting work on shared modules.',
    inputSchema: {
      type: 'object',
      properties: {
        resource: { type: 'string', maxLength: 500, description: 'Optional specific file path to check' },
      },
    },
  },
  {
    name: 'context_lease',
    description:
      'Acquire, verify, or release exclusive resource leases before and after editing critical files to prevent concurrent editing collisions between agents. The lease belongs to this session automatically. If the result starts with CONFIRM, ask the developer before retrying with confirmed: true.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['acquire', 'release', 'check', 'renew'],
          description: 'Lease action',
        },
        resource: { type: 'string', maxLength: 500, description: 'Resource file path' },
        reason: { type: 'string', maxLength: 500, description: 'Why the lease is needed' },
        ttlMs: {
          type: 'number',
          minimum: 10000,
          maximum: 3600000,
          description: `Lease TTL in ms (default: ${String(LEASE_DEFAULT_TTL_MS)}, 15 minutes)`,
        },
        confirmed: { type: 'boolean', description: 'Set to true only after the developer has confirmed' },
      },
      required: ['action'],
    },
  },
  {
    name: 'context_resolve',
    description:
      'Mark a placeholder, question, intent or task as resolved once it no longer applies, so other agents stop seeing it as open. It also closes the unfinished work of an agent that is gone, by the id context_current lists it with, once you have finished it or nobody wants it any more.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, maxLength: 100, description: 'ID of the object, or of the unfinished work, to resolve' },
        resolution: { type: 'string', maxLength: 2000, description: 'How it was resolved' },
      },
      required: ['id'],
    },
  },
];

const TOOL_NAMES = new Set(LOCAL_TOOLS.map((t) => t.name));

/** Maps `context.search` or `context_search` to `context_search`; anything else is undefined. */
export function canonicalToolName(name: string): string | undefined {
  if (TOOL_NAMES.has(name)) return name;
  const dot = name.indexOf('.');
  if (dot === -1) return undefined;
  const candidate = `${name.slice(0, dot)}_${name.slice(dot + 1)}`;
  return TOOL_NAMES.has(candidate) ? candidate : undefined;
}

/** For a server that is not bound to one project, so that every call has to name one. */
export function withProject(tool: ToolDef): ToolDef {
  const project: JsonPropertySchema = {
    type: 'string',
    minLength: 1,
    maxLength: 1000,
    description: 'Absolute path of the top folder of the project, or of its git worktree, you are working in',
  };
  return {
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: { project, ...tool.inputSchema.properties },
      required: ['project', ...(tool.inputSchema.required ?? [])],
    },
  };
}

export const PROJECT_INSTRUCTIONS =
  'This server serves all projects of your app. Pass `project`, the absolute path of the top folder of the project you are working in, with every call. If you work in a git worktree of your own, pass the folder of that one: others then know where your files are.';

export const LOCAL_SERVER_INSTRUCTIONS = `When working on a repository connected to this Context Workspace MCP server, use the context tools as a standard part of normal development workflow:
- Before making substantial code changes or starting a new task, call context_current or context_search to retrieve shared project decisions, conventions, active tasks, and context left by other agents.
- When beginning work on shared files or modules, declare planned changes with context_report_intent, and check for concurrent work using context_conflicts or context_lease.
- When making non-trivial architectural, design, or implementation decisions, record them with context_report_decision (or supersede earlier decisions with supersedesId).
- When introducing temporary stubs, mocks, or placeholders, report them with context_report_placeholder, and mark them done with context_resolve once they no longer apply.
- Edit a shared file only while you hold its lease: call context_lease (action acquire) first, every time, even if you held it earlier in the session.
- When completing a milestone, session, or significant task, record progress and next steps with context_handoff. This releases your leases.
- When context_current or a notice names unfinished work of an agent that is gone and your task is to go on with it, start from its plan and its files, and close it with context_resolve when it is done.
- When a result or a notice shows that another agent plans, decided or is changing something your task needs, build on its work: do not make a second version of it. Work on your other parts first, then check again.
- If a tool result starts with BLOCKED:, do not edit that file. If it starts with CONFIRM:, ask the developer first before continuing.
These tools provide project memory across sessions and agents. Do not wait for the developer to explicitly say "use MCP" to call them.`;

/** Newest first. */
const LATEST_PROTOCOL_VERSION = '2025-06-18';
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [LATEST_PROTOCOL_VERSION, '2025-03-26', '2024-11-05'];

/** Returns the requested protocol version if supported, otherwise the newest supported one. */
export function negotiateProtocolVersion(requested: unknown): string {
  if (typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) return requested;
  return LATEST_PROTOCOL_VERSION;
}
