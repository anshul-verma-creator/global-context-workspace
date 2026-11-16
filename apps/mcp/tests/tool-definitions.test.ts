import { describe, it, expect } from 'vitest';
import {
  LOCAL_TOOLS,
  LOCAL_SERVER_INSTRUCTIONS,
  SUPPORTED_PROTOCOL_VERSIONS,
  canonicalToolName,
  negotiateProtocolVersion,
} from '../src/tool-definitions.js';

describe('tool definitions', () => {
  it('every tool name is safe for strict clients', () => {
    for (const t of LOCAL_TOOLS) expect(t.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(LOCAL_TOOLS).toHaveLength(11);
  });

  it('dotted names resolve to the canonical name', () => {
    expect(canonicalToolName('context.report_decision')).toBe('context_report_decision');
    expect(canonicalToolName('context_report_decision')).toBe('context_report_decision');
    expect(canonicalToolName('context.search')).toBe('context_search');
    expect(canonicalToolName('nope')).toBeUndefined();
    expect(canonicalToolName('context.nope')).toBeUndefined();
    expect(canonicalToolName('context.report.decision')).toBeUndefined();
  });

  it('negotiates a supported protocol version (regression: echoed 2099-01-01)', () => {
    expect(negotiateProtocolVersion('2024-11-05')).toBe('2024-11-05');
    expect(negotiateProtocolVersion('2099-01-01')).toBe(SUPPORTED_PROTOCOL_VERSIONS[0]);
    expect(negotiateProtocolVersion(undefined)).toBe(SUPPORTED_PROTOCOL_VERSIONS[0]);
    expect(negotiateProtocolVersion(42)).toBe(SUPPORTED_PROTOCOL_VERSIONS[0]);
  });

  it('instructions name only real tools', () => {
    const names = [...LOCAL_SERVER_INSTRUCTIONS.matchAll(/context_[a-z_]+/g)];
    expect(names.length).toBeGreaterThan(0);
    for (const m of names) expect(canonicalToolName(m[0])).toBe(m[0]);
    expect(LOCAL_SERVER_INSTRUCTIONS).toContain('BLOCKED:');
    expect(LOCAL_SERVER_INSTRUCTIONS).toContain('CONFIRM:');
  });

  it('definitions do not mention removed arguments', () => {
    for (const t of LOCAL_TOOLS) {
      expect(JSON.stringify(t)).not.toMatch(/holderId|capsuleId|repositoryId/);
    }
  });

  it('every schema is an object schema whose required names exist', () => {
    for (const t of LOCAL_TOOLS) {
      expect(t.inputSchema.type).toBe('object');
      for (const r of t.inputSchema.required ?? []) expect(t.inputSchema.properties).toHaveProperty(r);
    }
  });
});
