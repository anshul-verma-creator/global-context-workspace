import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface ProjectBlock {
  /** Folder, relative to the root. '.' holds the files of the root, '*' the folders too small to show. */
  id: string;
  files: string[];
  /** Files of this folder that are not in `files`. */
  hidden: number;
}

export interface ProjectMap {
  blocks: ProjectBlock[];
  /** [importing file, imported file]: positions in the files of all blocks, one after the other. */
  links: [number, number][];
}

/** What each file asked to import when it was last read, so that only changed files are read again. */
export type ImportCache = Map<string, { stamp: string; targets: string[] }>;

const MAX_FILES = 6000;
const MAX_BLOCKS = 40;
const MAX_BLOCK_FILES = 150;
const MAX_SOURCE_BYTES = 512 * 1024;
/** A folder is split when it holds more files than this, and more than this share of the project. */
const SPLIT_FILES = 20;
const SPLIT_SHARE = 0.35;
/** Only for a folder without git. Folders whose name starts with a dot are left out as well. */
const GENERATED = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'venv', '__pycache__', 'coverage']);

const SCRIPT = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const SCRIPT_IMPORT = /(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*(['"])([^'"\n]+)\1/g;
const PYTHON_IMPORT = /^[ \t]*(?:from[ \t]+(\.*[\w.]*)[ \t]+import|import[ \t]+([\w.]+))/gm;

function walk(root: string): string[] {
  const files: string[] = [];
  const folders = [''];
  for (let dir = folders.shift(); dir !== undefined && files.length < MAX_FILES; dir = folders.shift()) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch {
      continue; // not ours to read
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const name = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isFile()) files.push(name);
      else if (entry.isDirectory() && !GENERATED.has(entry.name)) folders.push(name);
    }
  }
  return files;
}

function listFiles(root: string): string[] {
  let files: string[];
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      timeout: 5000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    files = [...new Set(out.toString('utf8').split('\0'))].filter((file) => file !== '');
  } catch {
    files = walk(root);
  }
  return files
    .slice(0, MAX_FILES)
    .filter((file) => fs.existsSync(path.join(root, file)))
    .sort();
}

/** Block of each file: its top folder, or a deeper one where the top folder only groups or is very large. */
function groupByFolder(files: string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  const put = (id: string, members: string[]): void => {
    if (members.length > 0) groups.set(id, [...(groups.get(id) ?? []), ...members]);
  };
  const divide = (folder: string, members: string[]): void => {
    const direct: string[] = [];
    const inside = new Map<string, string[]>();
    const start = folder === '' ? 0 : folder.length + 1;
    for (const file of members) {
      const slash = file.indexOf('/', start);
      if (slash === -1) {
        direct.push(file);
        continue;
      }
      const child = file.slice(0, slash);
      const list = inside.get(child);
      if (list === undefined) inside.set(child, [file]);
      else list.push(file);
    }
    const onlyGroups = direct.length === 0;
    const large = members.length > Math.max(SPLIT_FILES, files.length * SPLIT_SHARE);
    if (folder !== '' && (inside.size < 2 || !(onlyGroups || large))) {
      put(folder, members);
      return;
    }
    put(folder === '' ? '.' : folder, direct);
    for (const [child, list] of inside) divide(child, list);
  };
  divide('', files);

  if (groups.size <= MAX_BLOCKS) return groups;
  const bySize = [...groups].sort((a, b) => b[1].length - a[1].length);
  const small = bySize.slice(MAX_BLOCKS - 1).flatMap(([, members]) => members);
  return new Map([...bySize.slice(0, MAX_BLOCKS - 1), ['*', small]]);
}

function read(root: string, file: string): string {
  try {
    const full = path.join(root, file);
    return fs.statSync(full).size > MAX_SOURCE_BYTES ? '' : fs.readFileSync(full, 'utf8');
  } catch {
    return '';
  }
}

function packageFolders(root: string, files: string[]): Map<string, string> {
  const folders = new Map<string, string>();
  for (const file of files) {
    if (path.posix.basename(file) !== 'package.json') continue;
    try {
      const { name } = JSON.parse(read(root, file)) as { name?: unknown };
      if (typeof name === 'string') folders.set(name, path.posix.dirname(file));
    } catch {
      // not a package anyone can import
    }
  }
  return folders;
}

/** Finds the project file an import means. Anything that is not a file of the project is ignored. */
function resolver(root: string, files: string[]): (from: string, target: string) => string | undefined {
  const known = new Set(files);
  const packages = packageFolders(root, files);
  const script = (base: string): string | undefined => {
    const bare = base.replace(/\.[cm]?jsx?$/, '');
    const endings = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte'];
    return [base, ...endings.map((e) => bare + e), ...endings.map((e) => `${base}/index${e}`)].find((name) => known.has(name));
  };
  return (from, target) => {
    if (target.startsWith('.')) return script(path.posix.join(path.posix.dirname(from), target));
    if (/^[@~]\//.test(target)) return script(`src/${target.slice(2)}`) ?? script(target.slice(2));
    const name = target.split('/', target.startsWith('@') ? 2 : 1).join('/');
    const folder = packages.get(name);
    if (folder === undefined) return undefined;
    const inside = target.slice(name.length + 1);
    const candidates = inside === '' ? ['src/index', 'index'] : [`src/${inside}`, inside, 'src/index', 'index'];
    for (const candidate of candidates) {
      const found = script(path.posix.join(folder, candidate));
      if (found !== undefined) return found;
    }
    return undefined;
  };
}

function resolvePython(known: Set<string>, from: string, target: string): string | undefined {
  const dots = /^\.*/.exec(target)?.[0].length ?? 0;
  const inside = target.slice(dots).replaceAll('.', '/');
  const here = path.posix.dirname(from);
  const bases = dots > 0 ? [path.posix.join(here, ...Array<string>(dots - 1).fill('..'))] : [here, '.', 'src'];
  return bases
    .map((base) => path.posix.join(base, inside))
    .flatMap((base) => [`${base}.py`, `${base}/__init__.py`])
    .find((name) => known.has(name) && name !== from);
}

/** The import targets as written in a file; none for a file whose language is not known. */
function targetsIn(root: string, file: string, seen: ImportCache): string[] {
  const pattern = SCRIPT.test(file) ? SCRIPT_IMPORT : file.endsWith('.py') ? PYTHON_IMPORT : undefined;
  if (pattern === undefined) return [];
  const stat = fs.statSync(path.join(root, file), { throwIfNoEntry: false });
  if (stat === undefined) return [];
  const stamp = `${String(stat.mtimeMs)} ${String(stat.size)}`;
  const before = seen.get(file);
  if (before?.stamp === stamp) return before.targets;
  const found = [...read(root, file).matchAll(pattern)];
  const targets = found.map((match) => (pattern === SCRIPT_IMPORT ? match[2] : (match[1] ?? match[2])) ?? '');
  seen.set(file, { stamp, targets });
  return targets;
}

function importsOf(root: string, files: string[], seen: ImportCache): [string, string][] {
  const known = new Set(files);
  const resolve = resolver(root, files);
  const links: [string, string][] = [];
  for (const file of files) {
    const targets = new Set(
      targetsIn(root, file, seen).map((target) => (file.endsWith('.py') ? resolvePython(known, file, target) : resolve(file, target))),
    );
    for (const target of targets) if (target !== undefined && target !== file) links.push([file, target]);
  }
  return links;
}

/** The folders and files of a project, and which file imports which. Reads the project; changes nothing. */
export function projectMap(root: string, seen: ImportCache = new Map()): ProjectMap {
  const files = listFiles(root);
  const imports = importsOf(root, files, seen);
  const linked = new Set(imports.flat());

  const blocks = [...groupByFolder(files)]
    .map(([id, members]) => {
      // Files with connections are the ones worth a place when there are too many.
      const shown = [...members].sort((a, b) => Number(linked.has(b)) - Number(linked.has(a))).slice(0, MAX_BLOCK_FILES);
      return { id, files: shown.sort(), hidden: members.length - shown.length };
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1));

  const position = new Map(blocks.flatMap((block) => block.files).map((file, index) => [file, index]));
  const links = imports.flatMap(([from, to]): [number, number][] => {
    const a = position.get(from);
    const b = position.get(to);
    return a === undefined || b === undefined ? [] : [[a, b]];
  });
  return { blocks, links };
}
