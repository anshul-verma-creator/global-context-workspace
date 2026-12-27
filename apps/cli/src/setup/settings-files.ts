import fs from 'node:fs';
import path from 'node:path';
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
  fs.writeFileSync(next, content, mode !== undefined ? { mode } : {});
  fs.renameSync(next, target);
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

/** The same for a table of a TOML file, with everything below it. The rest of the file stays as it is, to the letter. */
export function changeTable(file: string, table: string, content: string | undefined): boolean {
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const newline = before.includes('\r\n') ? '\r\n' : '\n';
  const kept: string[] = [];
  let isOurs = false;
  for (const line of before.split(/\r?\n/)) {
    const header = /^\s*\[\[?\s*([^\]]+?)\s*\]/.exec(line)?.[1]?.replace(/["']/g, '');
    if (header !== undefined) isOurs = header === table || header.startsWith(`${table}.`);
    if (!isOurs) kept.push(line);
  }
  const rest = kept.join(newline).trimEnd();
  const parts = [...(rest !== '' ? [rest] : []), ...(content !== undefined ? [`[${table}]${newline}${content.split('\n').join(newline)}`] : [])];
  const after = parts.length > 0 ? `${parts.join(newline + newline)}${newline}` : '';
  if (after === before || (content === undefined && kept.join(newline) === before)) return false;
  keepCopy(file);
  write(file, after);
  return true;
}
