import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { ProjectWatcher } from './projects.js';

export const LIVE_PORT = 4620;
/** How many ports after the wanted one are tried. */
const PORT_TRIES = 20;

/** Everything the page consists of, by the path it is served at. */
const PAGE: Record<string, { file: string; type: string }> = {
  '/': { file: 'live.html', type: 'text/html' },
  '/live.css': { file: 'live.css', type: 'text/css' },
  '/live.js': { file: 'live.js', type: 'text/javascript' },
  '/viewport.js': { file: 'viewport.js', type: 'text/javascript' },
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

/** Serves the live picture of every project on this computer to its own browsers. It only reads. */
export async function startLiveServer(input: { env: NodeJS.ProcessEnv; port: number }): Promise<LiveServer> {
  const watcher = new ProjectWatcher(input.env);
  const state = (): unknown => {
    const now = Date.now();
    return { now, projects: watcher.look(now) };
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
    try {
      if (page !== undefined) {
        send(200, page.type, fs.readFileSync(fileURLToPath(new URL(`../../web/${page.file}`, import.meta.url))));
      } else if (pathname === '/api/state') {
        send(200, 'application/json', JSON.stringify(state()));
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
          watcher.close();
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
