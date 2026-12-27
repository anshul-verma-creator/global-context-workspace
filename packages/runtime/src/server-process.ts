import os from 'node:os';

/** Process numbers mean something only on the system that gave them: a container or WSL has its own. */
const SYSTEM = `${process.platform}:${os.hostname()}:`;

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 only asks whether the process exists
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A process of this system, as a session records which one it belongs to. */
export function processName(pid: number): string {
  return `${SYSTEM}${String(pid)}`;
}

export function thisProcess(): string {
  return processName(process.pid);
}

/** False for a container or WSL that shares the store: nobody here can ask about its processes. */
export function isOfThisSystem(serverProcess: string): boolean {
  return serverProcess.startsWith(SYSTEM);
}

/** True only when it is certain: a process of another system, or a number that is in use again, counts as running. */
export function hasEnded(serverProcess: string): boolean {
  if (!isOfThisSystem(serverProcess)) return false;
  const pid = Number(serverProcess.slice(SYSTEM.length));
  return Number.isInteger(pid) && pid > 0 && !isRunning(pid);
}
