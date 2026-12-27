import { afterEach, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeHome, removeFixtures } from './helpers/fixtures.js';

/** Several editors start at once in a project that has no store yet. Run `pnpm build` first. */

const DATABASE = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../database/dist/index.js')).href;
/** Waits for the given moment, so that all of them open the store together. */
const OPEN = `
  const { LocalDb } = await import(${JSON.stringify(DATABASE)});
  const [, file, at] = process.argv;
  while (Date.now() < Number(at));
  new LocalDb({ dbPath: file }).close();
`;

function open(file: string, at: number): Promise<string> {
  return new Promise((resolve) => {
    let stderr = '';
    const child = spawn(process.execPath, ['--input-type=module', '-e', OPEN, file, String(at)], { env: { ...process.env, LOG_LEVEL: 'error' }, windowsHide: true });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('close', (code) => {
      resolve(code === 0 ? 'opened' : stderr);
    });
  });
}

afterEach(removeFixtures);

it('opens a new store for all who come at the same moment', { timeout: 60_000 }, async () => {
  for (let round = 0; round < 6; round++) {
    const file = path.join(makeHome(), 'local.db');
    const at = Date.now() + 600;
    expect(await Promise.all(Array.from({ length: 6 }, () => open(file, at)))).toEqual(Array(6).fill('opened'));
  }
});
