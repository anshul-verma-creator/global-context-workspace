// Stands in for Antigravity: starts our server and runs its hooks through a shell, so that both have the same ancestor.
import { spawn } from 'node:child_process';

let server;
function start() {
  const started = spawn(process.execPath, [process.argv[2]], { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
  process.stdin.pipe(started.stdin);
  started.on('exit', (code) => {
    if (server === started) process.exit(code ?? 1);
  });
  server = started;
}
start();

function restart() {
  const old = server;
  server = undefined;
  process.stdin.unpipe(old.stdin);
  old.on('exit', () => {
    start();
    process.send({ restarted: true });
  });
  old.stdin.end();
}

function runHook({ id, command, cwd, stdin }) {
  const hook = spawn(command, { cwd, shell: true, windowsHide: true });
  let stdout = '';
  let stderr = '';
  hook.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
  hook.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  hook.on('close', (code) => process.send({ id, code, stdout, stderr }));
  hook.stdin.end(stdin);
}

process.on('message', (message) => {
  if (message.restart) restart();
  else runHook(message);
});
