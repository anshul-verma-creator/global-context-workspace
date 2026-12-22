import fs from 'node:fs';
import path from 'node:path';
import { normalizeResource, parseResource } from '@context-workspace/shared';

/** Real location of `target`. The part that does not exist yet is kept as given. */
function realLocation(target: string): string {
  const missing: string[] = [];
  let current = target;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...missing);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return target;
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Repo-relative name of a file or folder, the same for every name that reaches it:
 * Windows short names (`RUNNER~1`), directory links and Git Bash drive paths (`/c/...`).
 * `normalizeResource` compares text only, so it cannot tell that two such names are one file.
 * A path whose real location is outside `repoRoot` keeps its text form.
 *
 * @param repoRoot real path of the repository, as in `RepoIdentity.rootPath`
 */
export function resolveResource(input: string, repoRoot: string): string {
  const native = process.platform === 'win32' ? input.trim().replace(/^\/([a-z])(?=\/)/i, '$1:') : input;
  const textual = normalizeResource(native, repoRoot);
  const { path: resourcePath, symbol } = parseResource(textual);

  const relative = path.relative(repoRoot, realLocation(path.resolve(repoRoot, resourcePath)));
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return textual;

  const name = relative === '' ? '.' : relative.split(path.sep).join('/');
  return symbol === undefined ? name : `${name}#${symbol}`;
}
