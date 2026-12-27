import { execFileSync } from 'node:child_process';

export interface ProcessInfo {
  pid: number;
  parent: number;
  name: string;
}

const WINDOWS_QUERY =
  'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }';

/** Every running process by its number. Takes about a second on Windows. Empty when the system does not say. */
function runningProcesses(): Map<number, ProcessInfo> {
  const [program, args] =
    process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_QUERY]]
      : ['ps', ['-A', '-o', 'pid=,ppid=,comm=']];
  try {
    const out = execFileSync(program, args, { encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return new Map(
      out.split('\n').flatMap((line) => {
        const [, pid, parent, name] = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line) ?? [];
        return name === undefined ? [] : [[Number(pid), { pid: Number(pid), parent: Number(parent), name }] as const];
      }),
    );
  } catch {
    return new Map();
  }
}

function upFrom(pid: number, running: Map<number, ProcessInfo>): ProcessInfo[] {
  const chain: ProcessInfo[] = [];
  for (let info = running.get(pid); info !== undefined && !chain.includes(info); info = running.get(info.parent)) chain.push(info);
  return chain;
}

/** The process and those that started it, the nearest first. */
export function ancestorsOf(pid: number): ProcessInfo[] {
  return upFrom(pid, runningProcesses());
}

/** Of these processes, one that started the other or was started by it, through others or not. */
export function relativeOf(pid: number, others: number[]): number | undefined {
  const running = runningProcesses();
  const isAbove = (upper: number, lower: number): boolean => upFrom(lower, running).some((info) => info.pid === upper);
  return others.find((other) => isAbove(other, pid) || isAbove(pid, other));
}
