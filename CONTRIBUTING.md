# Contributing

You need Node.js 22.14 or newer, [pnpm](https://pnpm.io) 10 and git.

```sh
pnpm install
pnpm build
pnpm test
pnpm lint
```

`pnpm build` comes first: the end-to-end tests start the built server and hooks as real processes.

Try your copy with your own editors: `node apps/cli/dist/cli.js setup`. It enters this folder, so keep it, or undo it with `--undo`.

## Where things are

| Folder | What it is |
|---|---|
| `apps/cli` | The `context` command, the hooks of each editor, `setup`, and the live view |
| `apps/mcp` | The server that gives the tools to an agent |
| `packages/runtime` | What both share: who is at work, who holds a file, unfinished work |
| `packages/database` | The SQLite store and its versions |
| `packages/events`, `protocol`, `retrieval`, `context-compiler`, `steno` | What is written down, and how the right part of it is found and shortened for an agent |
| `packages/security` | Takes passwords and keys out before anything is stored |
| `packages/shared` | Small things that all of them use, such as file names and errors |
| `packages/npm` | Puts it all into one package, installs that like a user, and tries it (`pnpm package`) |
| `packages/e2e-tests` | Tests with real servers and hooks, each in a process of its own |

The first idea of this project also had a server for several computers. It was never finished; its code and plans are in the branch [`archive/cloud-server-and-plans`](https://github.com/anshul-verma-creator/global-context-workspace/tree/archive/cloud-server-and-plans).

## Releases

Raise the version in `packages/npm/package.json` and, twice, in `server.json` (the entry in the [MCP registry](https://registry.modelcontextprotocol.io)), describe it in [CHANGELOG.md](CHANGELOG.md), and push a tag with the same number, such as `v0.1.1`. GitHub builds the package, tries it, and publishes it as a release.

## Rules

- A test first, for every fault. Lint and type checks have to pass.
- A hook must never stand in the way because of its own failure: when anything goes wrong, the edit goes through.
- Never try `setup` or a hook with somebody's real settings in a test. `packages/npm/smoke.mjs` shows how to use a folder of its own.
