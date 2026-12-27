// Puts the command, the server and what they need into one package. Run `pnpm build` in the repository first.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const apps = path.resolve(here, '../../apps');
const { version, dependencies } = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));

for (const made of ['dist', 'web', 'opencode', 'LICENSE', 'README.md']) fs.rmSync(path.join(here, made), { recursive: true, force: true });

await build({
  // Files are found relative to these, so they keep their places.
  entryPoints: { cli: `${apps}/cli/dist/cli.js`, 'live/server': `${apps}/cli/dist/live/server.js`, mcp: `${apps}/mcp/dist/cli.js` },
  outdir: path.join(here, 'dist'),
  bundle: true,
  splitting: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: Object.keys(dependencies),
  define: { 'process.env.CONTEXT_WORKSPACE_VERSION': JSON.stringify(version) },
  // The licence of smol-toml asks for its notice.
  legalComments: 'eof',
});

for (const file of ['live.css', 'live.html', 'live.js', 'viewport.js']) {
  fs.mkdirSync(path.join(here, 'web'), { recursive: true });
  fs.copyFileSync(path.join(apps, 'cli/web', file), path.join(here, 'web', file));
}
fs.mkdirSync(path.join(here, 'opencode'), { recursive: true });
fs.copyFileSync(path.join(apps, 'cli/opencode/plugin.js'), path.join(here, 'opencode/plugin.js'));
fs.copyFileSync(path.resolve(here, '../../LICENSE'), path.join(here, 'LICENSE'));

// npm shows the readme on its own page, where the pictures and links of the repository have to be complete.
const repository = 'anshul-verma-creator/global-context-workspace';
const readme = fs
  .readFileSync(path.resolve(here, '../../README.md'), 'utf8')
  .replace(/src="(docs\/)/g, `src="https://raw.githubusercontent.com/${repository}/main/$1`)
  // npm does not draw diagrams.
  .replace(/```mermaid[\s\S]*?```/, `[See how it works in a picture](https://github.com/${repository}#-how-it-works)`)
  .replace(/(href="|\]\()(docs\/|LICENSE|CONTRIBUTING)/g, `$1https://github.com/${repository}/blob/main/$2`);
fs.writeFileSync(path.join(here, 'README.md'), readme);
