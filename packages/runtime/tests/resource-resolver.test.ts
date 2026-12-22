import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveResource } from '../src/resource-resolver.js';

let base: string;
let root: string;
let alias: string;

/** 'junction' needs no privileges on Windows and is an ordinary directory symlink elsewhere. */
function link(target: string, at: string): void {
  fs.symlinkSync(target, at, 'junction');
}

beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-resolver-')));
  root = path.join(base, 'repo');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(base, 'outside'));
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), '');
  alias = path.join(base, 'alias');
  link(root, alias);
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe('resolveResource', () => {
  it.each(['src/a.ts', './src/a.ts', 'src\\a.ts', '  src/a.ts  '])('keeps relative spellings repo-relative: %j', (input) => {
    expect(resolveResource(input, root)).toBe('src/a.ts');
  });

  it('maps an absolute path through another name for the repo root', () => {
    expect(resolveResource(path.join(root, 'src', 'a.ts'), root)).toBe('src/a.ts');
    expect(resolveResource(path.join(alias, 'src', 'a.ts'), root)).toBe('src/a.ts');
    expect(resolveResource(alias, root)).toBe('.');
  });

  it('does so for files and folders that do not exist yet', () => {
    expect(resolveResource(path.join(alias, 'new', 'deep', 'b.ts'), root)).toBe('new/deep/b.ts');
    expect(resolveResource('new/deep/b.ts', root)).toBe('new/deep/b.ts');
  });

  it('gives a folder and an in-repo link to it one name', () => {
    link(path.join(root, 'src'), path.join(root, 'linked'));
    expect(resolveResource('linked/a.ts', root)).toBe('src/a.ts');
    expect(resolveResource(path.join(alias, 'linked', 'a.ts'), root)).toBe('src/a.ts');
  });

  it('keeps the symbol and its case', () => {
    expect(resolveResource(`${path.join(alias, 'src', 'a.ts')}#Foo.bar`, root)).toBe('src/a.ts#Foo.bar');
  });

  it('keeps the given name when the real path is outside the repo', () => {
    link(path.join(base, 'outside'), path.join(root, 'out'));
    expect(resolveResource('out/x.ts', root)).toBe('out/x.ts');
    const outside = path.join(base, 'outside', 'x.ts');
    expect(resolveResource(outside, root)).toBe(outside.replace(/\\/g, '/'));
  });

  it('rejects an empty path', () => {
    expect(() => resolveResource('  ', root)).toThrow('must not be empty');
  });

  it.runIf(process.platform === 'win32')('accepts Git Bash drive paths', () => {
    const msys = root.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
    expect(resolveResource(`${msys}/src/a.ts`, root)).toBe('src/a.ts');
  });
});
