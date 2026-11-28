import type { JsonObjectSchema, JsonPropertySchema } from './tool-definitions.js';

export type ArgCheck = { ok: true; value: Record<string, unknown> } | { ok: false; errors: string[] };

type PropertyCheck = { skip: true } | { skip?: false; value: unknown } | { error: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkString(name: string, schema: JsonPropertySchema, raw: unknown, required: boolean): PropertyCheck {
  if (typeof raw !== 'string') return { error: `${name} must be a string` };
  const value = raw.trim();
  if (value === '' && required) return { error: `${name} is required` };
  if (schema.enum && !schema.enum.includes(value)) {
    return { error: `${name} must be one of: ${schema.enum.join(', ')}` };
  }
  if (schema.minLength !== undefined && value.length < schema.minLength && !(value === '' && !required)) {
    return { error: `${name} must be at least ${String(schema.minLength)} characters` };
  }
  if (schema.maxLength !== undefined && value.length > schema.maxLength) {
    return { error: `${name} must be at most ${String(schema.maxLength)} characters` };
  }
  return { value };
}

function checkNumber(name: string, schema: JsonPropertySchema, raw: unknown): PropertyCheck {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return { error: `${name} must be a number` };
  if (schema.minimum !== undefined && raw < schema.minimum) return { error: `${name} must be at least ${String(schema.minimum)}` };
  if (schema.maximum !== undefined && raw > schema.maximum) return { error: `${name} must be at most ${String(schema.maximum)}` };
  return { value: raw };
}

function checkArray(name: string, schema: JsonPropertySchema, raw: unknown): PropertyCheck {
  if (!Array.isArray(raw) || (schema.items?.type === 'string' && !raw.every((item) => typeof item === 'string'))) {
    return { error: `${name} must be an array of strings` };
  }
  // String items are trimmed and the empty ones dropped before any count or length is checked.
  const items: unknown[] = schema.items?.type === 'string' ? raw.map((item: string) => item.trim()).filter((item) => item !== '') : raw;
  if (schema.maxItems !== undefined && items.length > schema.maxItems) {
    return { error: `${name} must have at most ${String(schema.maxItems)} items` };
  }
  const maxLength = schema.items?.maxLength;
  if (maxLength !== undefined && items.some((item) => typeof item === 'string' && item.length > maxLength)) {
    return { error: `${name} items must be at most ${String(maxLength)} characters` };
  }
  return { value: items };
}

function checkProperty(name: string, schema: JsonPropertySchema, raw: unknown, required: boolean): PropertyCheck {
  if (raw === undefined || raw === null) {
    return required ? { error: `${name} is required` } : { skip: true };
  }
  switch (schema.type) {
    case 'string':
      return checkString(name, schema, raw, required);
    case 'number':
      return checkNumber(name, schema, raw);
    case 'boolean':
      return typeof raw === 'boolean' ? { value: raw } : { error: `${name} must be a boolean` };
    case 'array':
      return checkArray(name, schema, raw);
  }
}

/**
 * Validates tool arguments against a schema. Unknown properties are dropped,
 * strings are trimmed, and every error is reported in schema property order.
 */
export function validateArgs(schema: JsonObjectSchema, args: unknown): ArgCheck {
  if (!isPlainObject(args)) return { ok: false, errors: ['arguments must be an object'] };

  const required = new Set(schema.required ?? []);
  const value: Record<string, unknown> = {};
  const errors: string[] = [];

  for (const [name, propSchema] of Object.entries(schema.properties)) {
    const result = checkProperty(name, propSchema, args[name], required.has(name));
    if ('error' in result) errors.push(result.error);
    else if (result.skip !== true) value[name] = result.value;
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value };
}
