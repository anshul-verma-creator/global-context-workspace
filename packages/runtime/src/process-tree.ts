import { execFileSync } from 'node:child_process';

export interface ProcessInfo {
  pid: number;
  parent: number;
  name: string;
  /** Undefined when the system does not say. */
  startedAt?: number;
}

const WINDOWS_QUERY =
  'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate | ForEach-Object { ' +
  '$age = if ($_.CreationDate) { [long]((Get-Date) - $_.CreationDate).TotalSeconds } else { "-" }; "$($_.ProcessId) $($_.ParentProcessId) $age $($_.Name)" }';

/** In seconds, from a number of them or the form of `ps`: [[days-]hours:]minutes:seconds. */
function ageOf(text: string): number | undefined {
  if (/^\d+$/.test(text)) return Number(text);
  const [, days = '0', hours = '0', minutes, seconds] = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text) ?? [];
  return minutes === undefined ? undefined : ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}

/** The first question after a start can take Windows long. Editors stop a hook of ours after 15 seconds. */
const PATIENCE_MS = 12_000;

/** Every running process by its number. Takes about a second on Windows. Empty when the system does not say. */
export function runningProcesses(): Map<number, ProcessInfo> {
  const [program, args] =
    process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_QUERY]]
      : ['ps', ['-A', '-o', 'pid=,ppid=,etime=,comm=']];
  try {
    const out = execFileSync(program, args, { encoding: 'utf8', timeout: PATIENCE_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const now = Date.now();
    return new Map(
      out.split('\n').flatMap((line) => {
        const [, pid, parent, age = '', name] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line) ?? [];
        if (name === undefined) return [];
        const seconds = ageOf(age);
        const info = { pid: Number(pid), parent: Number(parent), name, ...(seconds !== undefined ? { startedAt: now - seconds * 1000 } : {}) };
        return [[info.pid, info] as const];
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
