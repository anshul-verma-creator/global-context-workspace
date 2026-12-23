import type { PluginKind } from '@context-workspace/database';

const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

function readable(name: string): string {
  return name.replace(/^claude_ai_/, '').replace(/_/g, ' ').trim();
}

/** The plugin, connector or skill behind a Claude Code tool call; undefined for its built-in tools. */
export function pluginOf(tool: string, toolInput: Record<string, unknown>, serverName?: string): { name: string; kind: PluginKind } | undefined {
  if (tool === 'Skill' || tool === 'Agent') {
    const asked = toolInput[tool === 'Skill' ? 'skill' : 'subagent_type'];
    if (typeof asked !== 'string' || asked === '') return undefined;
    const colon = asked.indexOf(':');
    if (colon > 0) return UUID.test(asked.slice(0, colon)) ? undefined : { name: asked.slice(0, colon), kind: 'plugin' };
    // An agent type without a plugin is built in or the project's own.
    return tool === 'Skill' ? { name: asked, kind: 'skill' } : undefined;
  }

  const server = /^mcp__(.+?)__/.exec(tool)?.[1];
  // The desktop app's own controls arrive as servers of this name.
  if (server === undefined || server.startsWith('ccd_')) return undefined;
  const plugin = /^plugin_([^_]+)_/.exec(server)?.[1];
  if (plugin !== undefined) return { name: plugin, kind: 'plugin' };
  if (!UUID.test(server)) return { name: readable(server), kind: 'connector' };
  // Connectors of claude.ai are known to the app by an id only.
  const named = serverName !== undefined && serverName !== '' && !UUID.test(serverName);
  return { name: named ? readable(serverName) : 'claude.ai connector', kind: 'connector' };
}
