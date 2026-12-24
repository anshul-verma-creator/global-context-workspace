import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { hasEnded, thisProcess } from '../src/server-process.js';

describe('hasEnded', () => {
  const mine = thisProcess();
  const system = mine.slice(0, mine.lastIndexOf(':') + 1);

  it('knows a process that runs from one that is gone', () => {
    expect(hasEnded(mine)).toBe(false);
    expect(hasEnded(`${system}${String(spawnSync(process.execPath, ['-e', '0']).pid)}`)).toBe(true);
  });

  it('does not judge a process of another system, or what it cannot read', () => {
    const gone = String(spawnSync(process.execPath, ['-e', '0']).pid);
    expect(hasEnded(`linux:another-container:${gone}`)).toBe(false);
    expect(hasEnded(`${system}?`)).toBe(false);
    expect(hasEnded('')).toBe(false);
  });
});
