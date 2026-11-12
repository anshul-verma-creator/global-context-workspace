import { posix } from 'node:path';
import { ValidationError } from './errors.js';

/**
 * Resource paths: platform-independent normalisation of file/directory
 * references (optionally with a `#symbol` suffix) so that two agents spelling
 * the same path differently are detected as touching the same resource.
 *
 * Only `path.posix` is used and Windows drive paths are detected by pattern,
 * so results are identical on every host platform.
 */

export type ResourceRelation = 'same' | 'ancestor' | 'descendant' | 'sibling-symbol' | 'none';

export interface ParsedResource {
  path: string;
  symbol?: string;
}

const DRIVE_ABSOLUTE = /^[A-Za-z]:\//;

function isAbsolute(path: string): boolean {
  return path.startsWith('/') || DRIVE_ABSOLUTE.test(path);
}

/** Slash-convert, collapse `.`/`..` and drop any trailing slash. Empty becomes `.`. */
function cleanPath(path: string): string {
  let cleaned = posix.normalize(path.replace(/\\/g, '/'));
  if (cleaned.length > 1 && cleaned.endsWith('/')) {
    cleaned = cleaned.slice(0, -1);
  }
  return cleaned === '' ? '.' : cleaned;
}

function splitSymbol(value: string): ParsedResource {
  const idx = value.lastIndexOf('#');
  if (idx === -1) {
    return { path: value };
  }
  const symbol = value.slice(idx + 1);
  const path = value.slice(0, idx);
  return symbol === '' ? { path } : { path, symbol };
}

function join(path: string, symbol: string | undefined): string {
  return symbol === undefined ? path : `${path}#${symbol}`;
}

/**
 * Normalise a user/agent supplied resource reference to a canonical
 * repo-relative, forward-slash form. Absolute paths under `repoRoot` (compared
 * case-insensitively) become repo-relative; other absolute paths are kept.
 */
export function normalizeResource(input: string, repoRoot?: string): string {
  const trimmed = input.trim();
  if (trimmed === '') {
    throw new ValidationError('Resource path must not be empty', 'resource');
  }

  const { path: rawPath, symbol } = splitSymbol(trimmed);
  let path = cleanPath(rawPath);

  if (repoRoot !== undefined && isAbsolute(path)) {
    const root = cleanPath(repoRoot.trim());
    if (isAbsolute(root)) {
      const lowerPath = path.toLowerCase();
      const lowerRoot = root.toLowerCase();
      const prefix = lowerRoot.endsWith('/') ? lowerRoot : `${lowerRoot}/`;
      if (lowerPath === lowerRoot) {
        path = '.';
      } else if (lowerPath.startsWith(prefix)) {
        path = path.slice(prefix.length);
      }
    }
  }

  return join(path, symbol);
}

/** Split a normalised resource into its path and optional symbol (at the last `#`). */
export function parseResource(normalized: string): ParsedResource {
  return splitSymbol(normalized);
}

/** Comparison key: the path is lower-cased, the symbol keeps its case. */
export function resourceKey(normalized: string): string {
  const { path, symbol } = parseResource(normalized);
  return join(path.toLowerCase(), symbol);
}

function contains(container: string, inner: string): boolean {
  if (container === '.') {
    return !isAbsolute(inner);
  }
  return inner.startsWith(`${container}/`);
}

/**
 * How THEIR resource relates to MINE.
 * 'ancestor' = theirs contains mine; 'descendant' = mine contains theirs.
 */
export function relateResources(mine: string, theirs: string): ResourceRelation {
  const a = parseResource(resourceKey(mine));
  const b = parseResource(resourceKey(theirs));

  if (a.path === b.path) {
    if (a.symbol === b.symbol) return 'same';
    if (b.symbol === undefined) return 'ancestor';
    if (a.symbol === undefined) return 'descendant';
    return 'sibling-symbol';
  }
  // A path with a symbol is a leaf and cannot contain other paths.
  if (b.symbol === undefined && contains(b.path, a.path)) return 'ancestor';
  if (a.symbol === undefined && contains(a.path, b.path)) return 'descendant';
  return 'none';
}
