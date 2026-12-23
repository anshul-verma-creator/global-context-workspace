import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openExistingRepoStore, resolveRepoIdentity } from '@context-workspace/runtime';
import type { RepoStore } from '@context-workspace/runtime';
import { liveState } from './live-state.js';
import { projectMap } from './project-map.js';
import type { ImportCache } from './project-map.js';

export const LIVE_PORT = 4620;
/** How many ports after the wanted one are tried, so that several projects can be watched at once. */
const PORT_TRIES = 20;

/** Everything the page consists of, by the path it is served at. */
const PAGE: Record<string, { file: string; type: string }> = {
  '/': { file: 'live.html', type: 'text/html' },
  '/live.css': { file: 'live.css', type: 'text/css' },
  '/live.js': { file: 'live.js', type: 'text/javascript' },
  '/layout.js': { file: 'layout.js', type: 'text/javascript' },
};

export interface LiveServer {
  url: string;
  close: () => Promise<void>;
}

function listen(server: http.Server, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const failed = (err: NodeJS.ErrnoException): void => {
      if (err.code === 'EADDRINUSE') resolve(false);
      else reject(err);
    };
    server.once('error', failed);
    // Loopback only: the page shows file names and what agents wrote.
    server.listen(port, '127.0.0.1', () => {
      server.off('error', failed);
      resolve(true);
    });
  });
}

/** Serves the live picture of the project at `cwd` to browsers on this computer. It only reads. */
export async function startLiveServer(input: { cwd: string; env: NodeJS.ProcessEnv; port: number }): Promise<LiveServer> {
  const repo = resolveRepoIdentity(input.cwd, input.env);
  let store: RepoStore | undefined;
  const seen: ImportCache = new Map();

  // A worktree's folder is often named after its branch; the repository's address names the project.
  const name = path.posix.basename(repo.remoteUrl ?? '') || path.basename(repo.rootPath);

  const api: Record<string, () => unknown> = {
    '/api/map': () => ({ name, ...projectMap(repo.rootPath, seen) }),
    '/api/state': () => {
      // Agents may open the repository for the first time while the page is already up.
      store ??= openExistingRepoStore(repo, input.env);
      const now = Date.now();
      return { now, ...(store === undefined ? { agents: [], work: [] } : liveState(store, now)) };
    },
  };

  const server = http.createServer((request, response) => {
    const send = (status: number, type: string, body: string | Buffer): void => {
      response.writeHead(status, {
        'content-type': `${type}; charset=utf-8`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy':
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
      response.end(body);
    };
    const { port } = server.address() as AddressInfo;
    // A web page elsewhere could point its own host name at 127.0.0.1 and read the answers.
    if (![`127.0.0.1:${String(port)}`, `localhost:${String(port)}`].includes(request.headers.host ?? '')) {
      send(403, 'text/plain', 'This page is only served to this computer.');
      return;
    }
    if (request.method !== 'GET') {
      send(405, 'text/plain', 'Only GET is answered.');
      return;
    }
    const pathname = (request.url ?? '/').split('?', 1)[0] ?? '/';
    const page = Object.hasOwn(PAGE, pathname) ? PAGE[pathname] : undefined;
    const answer = Object.hasOwn(api, pathname) ? api[pathname] : undefined;
    try {
      if (page !== undefined) {
        send(200, page.type, fs.readFileSync(fileURLToPath(new URL(`../../web/${page.file}`, import.meta.url))));
      } else if (answer !== undefined) {
        send(200, 'application/json', JSON.stringify(answer()));
      } else {
        send(404, 'text/plain', 'Not found.');
      }
    } catch (err) {
      send(500, 'text/plain', err instanceof Error ? err.message : String(err));
    }
  });

  let port = input.port;
  while (!(await listen(server, port))) {
    port += 1;
    if (port > input.port + PORT_TRIES) throw new Error(`ports ${String(input.port)} to ${String(port - 1)} are all in use`);
  }
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          store?.runtime.db.close();
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
