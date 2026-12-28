// Installs the packed package as a user would, below a temporary folder, and tries it with settings of its own.
// node smoke.mjs <file.tgz>, or without an argument to pack first.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const isWindows = process.platform === 'win32';
const npm = (args, cwd) => execFileSync('npm', args, { cwd, encoding: 'utf8', shell: isWindows, stdio: ['ignore', 'pipe', 'inherit'] }).trim();

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'context smoke ')));
const home = path.join(tmp, 'home');
const prefix = path.join(tmp, 'global');
const shop = path.join(tmp, 'my shop');
for (const dir of [home, prefix, shop]) fs.mkdirSync(dir);

const quoted = (file) => (isWindows ? `"${file}"` : file);
const tarball = path.resolve(process.argv[2] ?? path.join(here, npm(['pack', '--ignore-scripts', '--silent'], here).split('\n').at(-1)));
npm(['install', '--global', '--prefix', quoted(prefix), '--no-audit', '--no-fund', quoted(tarball)], tmp);
const context = isWindows ? path.join(prefix, 'context.cmd') : path.join(prefix, 'bin', 'context');

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|CONTEXT_|COPILOT|CODEX|XDG_)/.test(name)));
Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming') });
const run = (...args) => {
  const result = spawnSync(quoted(context), args, { cwd: shop, env, encoding: 'utf8', shell: isWindows });
  assert.equal(result.status, 0, `context ${args.join(' ')}: ${result.stderr}${result.stdout}`);
  return result.stdout;
};
const read = (file) => JSON.parse(fs.readFileSync(path.join(home, file), 'utf8'));

const made = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
assert.equal(run('version').trim(), made.version);

// The registry of MCP servers compares these with the package, and starts it by its name.
const listed = JSON.parse(fs.readFileSync(path.resolve(here, '../../server.json'), 'utf8'));
assert.deepEqual([listed.name, listed.version, listed.packages[0].identifier, listed.packages[0].version], [made.mcpName, made.version, made.name, made.version]);
const started = spawnSync(quoted(context), listed.packages[0].packageArguments.map(({ value }) => value), {
  cwd: shop,
  env,
  encoding: 'utf8',
  shell: isWindows,
  input: '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}\n',
});
assert.equal(JSON.parse(started.stdout).result.tools.length, 11, started.stderr);

for (const folder of ['.claude', '.cursor', '.codex', '.gemini/config', '.config/opencode']) fs.mkdirSync(path.join(home, folder), { recursive: true });
const before = '{"mcpServers":{"mine":{"command":"mine"}}}';
fs.writeFileSync(path.join(home, '.claude.json'), before);
const told = run('setup');
for (const editor of ['Claude Code', 'Cursor', 'Codex', 'OpenCode', 'Antigravity']) assert.match(told, new RegExp(`${editor} +connected`));
assert.match(told, /VS Code +not found/);
assert.match(run('setup'), /Claude Code +was connected already/);
console.log(told);

// The server, started by exactly what Claude Code was told.
const { command, args } = read('.claude.json').mcpServers['context-workspace'];
const server = spawn(command, args, { cwd: shop, env, stdio: ['pipe', 'pipe', 'inherit'] });
const answers = new Map();
readline.createInterface({ input: server.stdout }).on('line', (line) => {
  const { id, result } = JSON.parse(line);
  answers.get(id)?.(result);
});
let nextId = 1;
const ask = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`no answer to ${method}`)), 20_000);
    answers.set(id, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cursor', version: '1' } });
assert.equal((await ask('tools/list', {})).tools.length, 11);
const held = await ask('tools/call', { name: 'context_lease', arguments: { action: 'acquire', resource: 'a.ts' } });
assert.match(held.content[0].text, /^Lease acquired/);

// The hook, started by exactly what Claude Code was told.
const hook = read('.claude/settings.json').hooks.PreToolUse[0].hooks[0];
const edit = { session_id: 'other', cwd: shop, tool_name: 'Edit', tool_input: { file_path: path.join(shop, 'a.ts') } };
const refused = spawnSync(hook.command, hook.args, { cwd: shop, env: { ...env, CLAUDE_PROJECT_DIR: shop }, input: JSON.stringify(edit), encoding: 'utf8' });
assert.match(refused.stdout, /"permissionDecision":"deny".*BLOCKED: cursor/, refused.stderr);
assert.match(run('status'), /a\.ts/);

const live = spawn(quoted(context), ['live', '--port', '0'], { cwd: shop, env, shell: isWindows, stdio: ['ignore', 'pipe', 'inherit'] });
const url = await new Promise((resolve) => live.stdout.on('data', (data) => /http:\S+/.exec(String(data)) && resolve(/http:\S+/.exec(String(data))[0])));
assert.match(await (await fetch(url)).text(), /live\.js/);
assert.equal((await (await fetch(`${url}live.js`)).text()).length > 1000, true);
assert.match(JSON.stringify(await (await fetch(`${url}api/state`)).json()), /my shop/);
if (isWindows) spawnSync('taskkill', ['/pid', String(live.pid), '/t', '/f']);
else live.kill();

server.stdin.end();
await new Promise((resolve) => server.on('exit', resolve));

assert.match(run('setup', '--undo'), /Claude Code +disconnected/);
assert.deepEqual(read('.claude.json'), JSON.parse(before));
assert.equal(fs.existsSync(path.join(home, '.gemini/config/hooks.json')), false);
assert.doesNotMatch(fs.readFileSync(path.join(home, '.codex/config.toml'), 'utf8'), /context-workspace/);
npm(['uninstall', '--global', '--prefix', quoted(prefix), 'context-workspace'], tmp);
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
console.log(`The package works on ${process.platform} ${process.arch} with Node ${process.versions.node}.`);
