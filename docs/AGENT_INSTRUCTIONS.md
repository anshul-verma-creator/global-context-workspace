# Agent instructions

Paste the block below into your repository's `CLAUDE.md`, `AGENTS.md` or editor rules file (for example `.cursor/rules`), so every agent that works there uses the context tools the same way. Setup of the server itself is in `docs/LOCAL_SETUP.md`.

```markdown
## Shared context (MCP server: context-workspace)
- Start every task with `context_current`.
- Before editing, call `context_report_intent` (with `targetResources`), then `context_lease` (action `acquire`) on the file you are about to edit, not on its directory.
- A result starting `BLOCKED:` means another agent holds the file. Never edit it after that; work on something else or wait.
- A result starting `CONFIRM:` means ask the developer; retry with `confirmed: true` only after they agree.
- During a long edit, call `context_lease` with action `renew` at least every 10 minutes. If a result shows `LEASE LOST:`, stop editing that file.
- `WARNING:` and `NOTE:` lines describe other agents' work; read them.
- `Not stored:` means a write was refused (for example it contained a secret); fix it and retry.
- Record choices as they happen with `context_report_decision`, stubs and mocks with `context_report_placeholder`, open questions with `context_report_question`.
- When a placeholder or question you reported is dealt with, call `context_resolve` with its id.
- `Unfinished work` in the answer of `context_current` is from an agent that is gone. If your task is to go on with it, start from its plan and its files, and call `context_resolve` with its id when it is done.
- When done, call `context_handoff` (action `create`). It releases your leases, so take a new one before any further edit.
```

Two points for the person pasting it:

- Take the lease on the file you are about to edit, not on a whole directory, unless you mean the whole directory. A directory lease blocks every other agent from every file under it.
- Call `context_resolve` when a placeholder or question you reported is dealt with, otherwise other agents keep seeing it as open.

The server also sends these rules to the client when it connects; the block repeats them for clients that ignore server instructions.
