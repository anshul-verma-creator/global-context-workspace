import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { readSettings } from '../install-hooks.js';
import { isRecord } from '../hooks/input.js';
import type { Json } from '../hooks/input.js';

const BACKUP = '.before-context-workspace';

/** Keeps the file as it was before the first change of ours. */
function keepCopy(file: string): void {
  if (fs.existsSync(file) && !fs.existsSync(file + BACKUP)) fs.copyFileSync(file, file + BACKUP);
}

/** All or nothing: the editor may read the file at the same moment. A link to a file elsewhere stays a link. */
function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const mode = fs.statSync(target, { throwIfNoEntry: false })?.mode;
  const next = `${target}.${String(process.pid)}.tmp`;
  try {
    fs.writeFileSync(next, content, mode !== undefined ? { mode } : {});
    fs.renameSync(next, target);
  } catch (err) {
    // It may hold what the user keeps private.
    fs.rmSync(next, { force: true });
    throw new Error(`${file} cannot be changed, it may be write-protected: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Lets another function change a file, and keeps a copy when it did. */
export function withCopy<T>(file: string, change: () => T): T {
  const mode = fs.statSync(file, { throwIfNoEntry: false })?.mode;
  const before = mode !== undefined ? fs.readFileSync(file, 'utf8') : undefined;
  const result = change();
  const isChanged = before !== undefined && before !== fs.readFileSync(file, 'utf8');
  if (isChanged && !fs.existsSync(file + BACKUP)) fs.writeFileSync(file + BACKUP, before, { mode });
  return result;
}

function indentOf(file: string): string {
  return fs.existsSync(file) ? /^\s*\{\r?\n([ \t]+)/.exec(fs.readFileSync(file, 'utf8'))?.[1] ?? '  ' : '  ';
}

/** Changes the entry with this name in one part of a JSON file. Without a new one it is removed. False when nothing changes. */
export function changeEntry(file: string, part: string, name: string, change: (before: Json | undefined) => Json | undefined): boolean {
  const settings = readSettings(file);
  const entries = settings[part] ?? {};
  if (!isRecord(entries)) throw new Error(`"${part}" in ${file} has a form this command does not know, so the file was left alone`);
  const before = entries[name];
  const after = change(isRecord(before) ? before : undefined);
  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  const others = Object.fromEntries(Object.entries(entries).filter(([key]) => key !== name));
  keepCopy(file);
  const next = { ...settings, [part]: after === undefined ? others : { ...entries, [name]: after } };
  write(file, `${JSON.stringify(next, null, indentOf(file))}\n`);
  return true;
}

const HEADER = /^\s*\[\[?\s*([^\]]+?)\s*\]/;

/** The lines of the table with this name, without the comments that belong to the next one, or undefined. */
function linesOf(lines: string[], isTable: (name: string) => boolean): { from: number; to: number } | undefined {
  const nameAt = (line: string): string | undefined => HEADER.exec(line)?.[1]?.replace(/["']/g, '');
  const from = lines.findIndex((line) => isTable(nameAt(line) ?? ''));
  if (from === -1) return undefined;
  let to = lines.findIndex((line, i) => i > from && nameAt(line) !== undefined);
  if (to === -1) return { from, to: lines.length };
  while (to > from + 1 && /^\s*(#.*)?$/.test(lines[to - 1] ?? '')) to -= 1;
  return { from, to };
}

function readToml(file: string, content: string): Json {
  try {
    return parseToml(content);
  } catch (err) {
    throw new Error(`${file} is not valid TOML, so it was left alone: ${String(err).split('\n')[0] ?? ''}`);
  }
}

/** With these values in the lines of a table: each takes the place of the old one, or comes right below the header. */
function withValues(lines: string[], values: Record<string, unknown>): string[] {
  const [header = '', ...rest] = lines;
  for (const key of Object.keys(values)) {
    const from = rest.findIndex((line) => new RegExp(`^\\s*${key}\\s*=`).test(line));
    if (from === -1) continue;
    let to = from + 1;
    // A list may go on over several lines.
    while (to < rest.length && !isComplete(rest.slice(from, to).join('\n'))) to += 1;
    rest.splice(from, to - from);
  }
  return [header, ...Object.entries(values).map(([key, value]) => `${key} = ${JSON.stringify(value)}`), ...rest];
}

function isComplete(toml: string): boolean {
  try {
    parseToml(toml);
    return true;
  } catch {
    return false;
  }
}

/**
 * The same for one server in a TOML file. Only our lines change; what the user added to our entry stays until it is
 * removed. The result is read again: when it is not exactly what was wanted, the file is left alone.
 */
export function changeTomlEntry(file: string, part: string, name: string, values: Record<string, unknown> | undefined): boolean {
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const settings = readToml(file, before);
  const entries = isRecord(settings[part]) ? settings[part] : {};
  const entry = isRecord(entries[name]) ? entries[name] : undefined;
  const wanted = values === undefined ? undefined : { ...entry, ...values };
  if (JSON.stringify(entry) === JSON.stringify(wanted)) return false;

  const newline = before.includes('\r\n') ? '\r\n' : '\n';
  const lines = before.split(/\r?\n/);
  const table = `${part}.${name}`;
  if (values !== undefined) {
    const ours = linesOf(lines, (other) => other === table);
    if (ours !== undefined) lines.splice(ours.from, ours.to - ours.from, ...withValues(lines.slice(ours.from, ours.to), values));
    else {
      while (lines.at(-1)?.trim() === '') lines.pop();
      lines.push(...(lines.length > 0 ? [''] : []), ...withValues([`[${table}]`], values), '');
    }
  } else {
    const isOurs = (other: string): boolean => other === table || other.startsWith(`${table}.`);
    for (let ours = linesOf(lines, isOurs); ours !== undefined; ours = linesOf(lines, isOurs)) {
      const isLast = ours.to === lines.length;
      lines.splice(ours.from, ours.to - ours.from);
      // The empty line that came with it.
      if (lines[ours.from - 1]?.trim() === '') lines.splice(ours.from - 1, 1);
      if (isLast) lines.push('');
    }
  }
  const after = lines.join(newline);

  const others = Object.fromEntries(Object.entries(entries).filter(([key]) => key !== name));
  const expected = { ...settings, [part]: wanted === undefined ? others : { ...entries, [name]: wanted } };
  const isEmpty = (value: unknown): boolean => isRecord(value) && Object.keys(value).length === 0;
  const plain = (value: Json): Json => JSON.parse(JSON.stringify(isEmpty(value[part]) ? { ...value, [part]: undefined } : value)) as Json;
  if (!isComplete(after) || !isDeepStrictEqual(plain(readToml(file, after)), plain(expected))) {
    throw new Error(`${file} has our entry in a form this command does not know, so it was left alone`);
  }
  keepCopy(file);
  write(file, after);
  return true;
}
