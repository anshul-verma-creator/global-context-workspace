import { describe, expect, it } from 'vitest';
import { pluginOf } from '../src/plugin-name.js';

const ID = '0c74669d-14fe-4186-b7c2-86b195c1704c';

describe('pluginOf', () => {
  it.each([
    ['a server that came with a plugin', 'mcp__plugin_bio-research_c-trials__search', {}, undefined, { name: 'bio-research', kind: 'plugin' }],
    ['a server of its own', 'mcp__context-workspace__context_lease', {}, undefined, { name: 'context-workspace', kind: 'connector' }],
    ['a claude.ai connector in the terminal', 'mcp__claude_ai_Google_Drive__search', {}, undefined, { name: 'Google Drive', kind: 'connector' }],
    ['a claude.ai connector in the app, by its name', `mcp__${ID}__search`, {}, 'vidIQ', { name: 'vidIQ', kind: 'connector' }],
    ['one whose name is not told', `mcp__${ID}__search`, {}, ID, { name: 'claude.ai connector', kind: 'connector' }],
    ['a skill of a plugin', 'Skill', { skill: 'superpowers:brainstorming' }, undefined, { name: 'superpowers', kind: 'plugin' }],
    ['a skill of no plugin', 'Skill', { skill: 'pdf' }, undefined, { name: 'pdf', kind: 'skill' }],
    ['an agent of a plugin', 'Agent', { subagent_type: 'impeccable:reviewer' }, undefined, { name: 'impeccable', kind: 'plugin' }],
  ])('names %s', (_case, tool, input, server, expected) => {
    expect(pluginOf(tool, input, server)).toEqual(expected);
  });

  it.each([['Bash', {}], ['Agent', { subagent_type: 'Explore' }], ['Agent', {}], ['Skill', {}], ['mcp__ccd_session__start', {}]])('has none for %s %j', (tool, input) => {
    expect(pluginOf(tool, input)).toBeUndefined();
  });
});
