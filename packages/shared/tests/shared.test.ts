import { describe, it, expect } from 'vitest';
import { generateId, derivedId } from '../src/id.js';
import { } from '../src/result.js';
import { sha256, contentHash } from '../src/hash.js';
import { nowMs, } from '../src/time.js';
import {
  ValidationError,
  NotFoundError,
  } from '../src/errors.js';
import { oneLine } from '../src/text.js';
import { } from '../src/config.js';

describe('id', () => {
  it('derivedId is stable, distinct per seed, and UUID-v4 shaped', () => {
    expect(derivedId('evt_1:0')).toBe(derivedId('evt_1:0'));
    expect(derivedId('evt_1:0')).not.toBe(derivedId('evt_1:1'));
    expect(derivedId('x')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('generates valid UUID v4', () => {
    const id = generateId();
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('generates unique IDs', () => {
    const ids = new Set(Array.from({ length: 1000 }, generateId));
    expect(ids.size).toBe(1000);
  });
});

describe('hash', () => {
  it('sha256 produces 64-char hex string', () => {
    const h = sha256('hello world');
    expect(h).toHaveLength(64);
    expect(h).toMatch(/^[0-9a-f]+$/);
  });

  it('sha256 is deterministic', () => {
    expect(sha256('test')).toBe(sha256('test'));
  });

  it('sha256 differs for different inputs', () => {
    expect(sha256('a')).not.toBe(sha256('b'));
  });

  it('contentHash produces 16-char string', () => {
    expect(contentHash('data')).toHaveLength(16);
  });
});

describe('time', () => {
  it('nowMs returns reasonable unix timestamp', () => {
    const t = nowMs();
    expect(t).toBeGreaterThan(1_700_000_000_000);
    expect(t).toBeLessThan(2_000_000_000_000);
  });
});

describe('errors', () => {
  it('ValidationError has correct code and status', () => {
    const e = new ValidationError('bad input', 'fieldName');
    expect(e.code).toBe('VALIDATION_ERROR');
    expect(e.statusCode).toBe(400);
    expect(e.field).toBe('fieldName');
    expect(e).toBeInstanceOf(Error);
  });

  it('NotFoundError has correct code and status', () => {
    const e = new NotFoundError('Capsule', 'cap_123');
    expect(e.code).toBe('NOT_FOUND');
    expect(e.statusCode).toBe(404);
    expect(e.message).toContain('cap_123');
  });
});

describe('oneLine', () => {
  it('turns line breaks and control characters into single spaces', () => {
    expect(oneLine('  a\r\n\n b\u2028c\u001b[2Jd\u0000 ', 100)).toBe('a b c [2Jd');
  });

  it('cuts the text to the length asked for', () => {
    expect(oneLine('abcdef', 3)).toBe('abc');
  });
});
