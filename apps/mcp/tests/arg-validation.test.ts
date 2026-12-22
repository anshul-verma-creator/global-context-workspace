import { describe, it, expect } from 'vitest';
import { validateArgs } from '../src/arg-validation.js';
import { LOCAL_TOOLS } from '../src/tool-definitions.js';
import type { JsonObjectSchema } from '../src/tool-definitions.js';

function schemaOf(name: string): JsonObjectSchema {
  const tool = LOCAL_TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool.inputSchema;
}

describe('validateArgs', () => {
  const schema = schemaOf('context_report_decision');

  it('accepts a valid call and drops unknown keys', () => {
    expect(validateArgs(schema, { decision: ' use queue ', holderId: 'x' })).toEqual({
      ok: true,
      value: { decision: 'use queue' },
    });
  });

  it.each([
    [{}, 'decision is required'],
    [{ decision: '   ' }, 'decision is required'],
    [{ decision: 42 }, 'decision must be a string'],
    [{ decision: 'a'.repeat(2001) }, 'decision must be at most 2000 characters'],
    [{ decision: 'ok', resources: 'src/a.ts' }, 'resources must be an array of strings'],
    [{ decision: 'ok', requiresConfirmation: 'yes' }, 'requiresConfirmation must be a boolean'],
  ])('rejects %j', (args, message) => {
    const r = validateArgs(schema, args);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContain(message);
  });

  it('rejects an unknown enum value (regression: lease action "steal" acted as check)', () => {
    const r = validateArgs(schemaOf('context_lease'), { action: 'steal' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toBe('action must be one of: acquire, release, check, renew');
  });

  it('non-object arguments are rejected', () => {
    expect(validateArgs(schema, 'nope')).toEqual({ ok: false, errors: ['arguments must be an object'] });
    expect(validateArgs(schema, null)).toEqual({ ok: false, errors: ['arguments must be an object'] });
    expect(validateArgs(schema, [])).toEqual({ ok: false, errors: ['arguments must be an object'] });
  });

  it('checks numeric type and bounds', () => {
    const s = schemaOf('context_search');
    const run = (limit: unknown) => validateArgs(s, { query: 'q', limit });
    expect(run('5')).toEqual({ ok: false, errors: ['limit must be a number'] });
    expect(run(NaN)).toEqual({ ok: false, errors: ['limit must be a number'] });
    expect(run(Infinity)).toEqual({ ok: false, errors: ['limit must be a number'] });
    expect(run(0)).toEqual({ ok: false, errors: ['limit must be at least 1'] });
    expect(run(51)).toEqual({ ok: false, errors: ['limit must be at most 50'] });
    expect(run(10)).toEqual({ ok: true, value: { query: 'q', limit: 10 } });
  });

  it('checks minLength and maxItems', () => {
    const s: JsonObjectSchema = {
      type: 'object',
      properties: {
        a: { type: 'string', minLength: 3 },
        b: { type: 'array', items: { type: 'string' }, maxItems: 1 },
      },
    };
    expect(validateArgs(s, { a: 'xy', b: ['p', 'q'] })).toEqual({
      ok: false,
      errors: ['a must be at least 3 characters', 'b must have at most 1 items'],
    });
  });

  it('treats null and undefined as absent', () => {
    expect(validateArgs(schema, { decision: 'ok', rationale: null, resources: undefined })).toEqual({
      ok: true,
      value: { decision: 'ok' },
    });
    expect(validateArgs(schema, { decision: null })).toEqual({ ok: false, errors: ['decision is required'] });
  });

  it('collects all errors in schema property order', () => {
    expect(validateArgs(schemaOf('context_report_placeholder'), { description: 5 })).toEqual({
      ok: false,
      errors: ['resource is required', 'description must be a string'],
    });
  });

  it('rejects non-string array items', () => {
    expect(validateArgs(schema, { decision: 'ok', resources: ['a', 3] })).toEqual({
      ok: false,
      errors: ['resources must be an array of strings'],
    });
  });

  it('rejects an array item longer than its maxLength', () => {
    expect(validateArgs(schema, { decision: 'ok', resources: ['a'.repeat(501)] })).toEqual({
      ok: false,
      errors: ['resources items must be at most 500 characters'],
    });
    expect(validateArgs(schemaOf('context_handoff'), { action: 'create', completed: ['x'.repeat(1001)] })).toEqual({
      ok: false,
      errors: ['completed items must be at most 1000 characters'],
    });
  });

  it('trims array items and drops the empty ones', () => {
    expect(validateArgs(schema, { decision: 'ok', resources: ['  a.ts ', '', '   '] })).toEqual({
      ok: true,
      value: { decision: 'ok', resources: ['a.ts'] },
    });
  });

  it('rejects an over-long supersedesId', () => {
    expect(validateArgs(schema, { decision: 'ok', supersedesId: 'i'.repeat(101) })).toEqual({
      ok: false,
      errors: ['supersedesId must be at most 100 characters'],
    });
  });
});
