import { describe, it, expect } from 'vitest';
import { normalizeResource, parseResource, resourceKey, relateResources } from '../src/resource-path.js';
import { ValidationError } from '../src/errors.js';

const N = 'src/payment/retry.ts';

describe('normalizeResource', () => {
  it.each([
    ['./src/payment/retry.ts', N],
    ['src\\payment\\retry.ts', N],
    ['src/a/../payment/retry.ts', N],
    ['src/payment/', 'src/payment'],
    ['  src/payment/retry.ts  ', N],
    ['src/x.ts#Foo.bar', 'src/x.ts#Foo.bar'],
    ['./', '.'],
  ])('normalizeResource(%j) -> %j', (input, expected) => {
    expect(normalizeResource(input)).toBe(expected);
  });

  it('makes absolute paths repo-relative on both platforms', () => {
    expect(normalizeResource('C:\\work\\repo\\src\\x.ts', 'c:/work/repo')).toBe('src/x.ts');
    expect(normalizeResource('/work/repo/src/x.ts', '/work/repo')).toBe('src/x.ts');
    expect(normalizeResource('/elsewhere/y.ts', '/work/repo')).toBe('/elsewhere/y.ts');
  });

  it('normalises repoRoot with backslashes, trailing slash and case', () => {
    expect(normalizeResource('C:/Work/Repo/src/x.ts', 'c:\\work\\repo\\')).toBe('src/x.ts');
    expect(normalizeResource('/work/repo', '/work/repo/')).toBe('.');
  });

  it('does not treat a sibling directory sharing the root prefix as inside the root', () => {
    expect(normalizeResource('/work/repo2/x.ts', '/work/repo')).toBe('/work/repo2/x.ts');
  });

  it('keeps the symbol when the path is made repo-relative', () => {
    expect(normalizeResource('/work/repo/a.ts#Foo', '/work/repo')).toBe('a.ts#Foo');
  });

  it('rejects empty input', () => {
    expect(() => normalizeResource('   ')).toThrow(ValidationError);
  });
});

describe('parseResource / resourceKey', () => {
  it('splits path and symbol at the last #', () => {
    expect(parseResource('a.ts#Foo.bar')).toEqual({ path: 'a.ts', symbol: 'Foo.bar' });
    expect(parseResource('a.ts')).toEqual({ path: 'a.ts' });
  });

  it('lower-cases the path but keeps symbol case', () => {
    expect(resourceKey('Src/A.ts#Foo')).toBe('src/a.ts#Foo');
    expect(resourceKey('Src/A.ts')).toBe('src/a.ts');
  });
});

describe('relateResources', () => {
  it.each([
    [N, N, 'same'],
    ['SRC/Payment/Retry.ts', N, 'same'],
    [N, 'src/payment', 'ancestor'],
    ['src/payment', N, 'descendant'],
    [N, 'src/pay', 'none'],
    [N, '.', 'ancestor'],
    ['a.ts#foo', 'a.ts#bar', 'sibling-symbol'],
    ['a.ts#foo', 'a.ts', 'ancestor'],
    ['a.ts', 'a.ts#foo', 'descendant'],
    ['a.ts#foo', 'a.ts#Foo', 'sibling-symbol'],
    [N, 'docs/readme.md', 'none'],
  ])('relateResources(%j, %j) -> %s', (mine, theirs, rel) => {
    expect(relateResources(mine, theirs)).toBe(rel);
  });

  it('treats the repo root as a descendant-of-nothing and ancestor of everything', () => {
    expect(relateResources('.', N)).toBe('descendant');
    expect(relateResources('.', '.')).toBe('same');
  });

  it('treats the repo root as an ancestor of absolute paths too', () => {
    expect(relateResources('/work/repo/src/x.ts', '.')).toBe('ancestor');
    expect(relateResources('.', '/work/repo/src/x.ts')).toBe('descendant');
    expect(relateResources('c:/elsewhere/y.ts', '.')).toBe('ancestor');
    expect(relateResources('.', 'c:/elsewhere/y.ts')).toBe('descendant');
  });
});
