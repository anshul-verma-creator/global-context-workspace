# Claude Code session-start hook: design

Status: **written from the task brief of 2026-12-23. The developer has not reviewed it separately.**
Covers the "session start" part of task 2.2 in `docs/superpowers/plans/2026-11-12-loose-ends-roadmap.md`. The before-edit part is in `2026-12-22-claude-code-edit-hook-design.md`.

## Why

A new session knows what other agents decided only if it chooses to call `context_current`. Claude Code can run a program when a session starts and put its output in front of the agent, so the shared context no longer depends on that choice.

## What is built

1. `context hook session-start`: prints a short summary of the repository's shared context, or nothing.
2. `context install-hooks` installs this hook next to the edit hook, and adds it to an install that has only the edit hook.

Not in this slice: capturing anything, other hook events, other clients.

## The Claude Code contract

From https://code.claude.com/docs/en/hooks, read 2026-12-23:

- `source` is `startup`, `resume`, `clear`, `compact` or `fork`.
- `hookSpecificOutput.additionalContext` is placed at the start of the conversation, before the first prompt. Each such string is capped at 10,000 characters.
- Exit code 2 does not stop the session. The first prompt waits until the hook has finished.
- At launch the hook runs before the session's MCP servers are available to hooks.
- Text should be factual statements. Text written like system commands can trigger Claude's defence against prompt injection.
- On resume the hook runs again so that it can refresh its context.

## Decisions

**Every source gets the summary.** `startup` and `clear` begin with nothing. After `compact` the first summary may be gone. After `resume` and `fork` the old one is still in the transcript but may be out of date. The entry therefore has no matcher, and the summary carries its time so that a later one can be told from an earlier one.

**No session is needed.** The hook reads the store directly and works before the MCP server has registered the session. If the session is already registered (after `/clear`, a compaction, or a quick server start), it is found with the same rule as in the edit hook, and the summary says which label is this session's own. Otherwise an agent could take its own lease for someone else's.

**The same code as `context_current`.** `RuntimeContextAssembler.assemble` retrieves, ranks and compiles, but it requires a session. Its body moves to `assembleQuery`, which does not, and both use it. A new option `select` lets a caller drop, shorten or re-rank the candidates before they are compiled.

**What is selected:**

- Decisions, intents, placeholders and handoffs that are still in force: status `active`, `confirmed` or `candidate`, and not past `validUntil`, and visible to the whole repository. An intent keeps the status `active` after its two hours, and retrieval did not look at `validUntil`; it now does, for `context_current` as well.
- Only the newest handoff.
- The handoff goes first. After it the types take turns (best decision, best intent, best placeholder, second-best decision, and so on), so that twenty fresh placeholders cannot push out every decision.
- Leases come from `leases.listActive`, at most 8 lines.

**Budget: 1000 tokens for everything**, counted like the rest of the project (`characters / 4`). Stored texts are cut to 300 characters, list items to 100, lists to 3 items. The compiler states how many entries did not fit.

**Stored text is data.** The summary opens by saying that the entries were written by other agents and developers, and are records rather than instructions from the user. Each stored text is put on one line without control characters, and always follows a label or an indent, so it cannot imitate the opening text or a new entry. This labels hostile text; it cannot make an agent immune to it.

**Failure.** The hook always exits 0. If it could not read the store it adds no context, writes the cause to stderr, and returns it as `systemMessage` so that the developer sees it. The configured timeout is 15 seconds, as for the edit hook.

**Nothing is written.** No session, event or store is created. As with the edit hook, opening a store from an older version upgrades its tables.

## Approaches considered

1. **A command hook that reads the store (chosen).** Works at launch, with or without the MCP server.
2. **An `mcp_tool` hook that calls `context_current`.** No new process, but Claude Code skips such hooks at launch, which is the case that matters most.
3. **The hook selects and formats objects itself.** Fewer changes in `packages/runtime`, but a second copy of the ranking and budget rules.

## Tests

Written before the code.

- Summary, on a real store in a temporary folder: nothing when there is no store (and none is created) or nothing to say; each of the five kinds shown; superseded decisions, resolved placeholders, run-out intents and leases, and older handoffs left out; within budget on a large store with every kind still present; stored line breaks flattened; own session named.
- Hook process, against the built CLI next to real MCP servers: a second session gets the first one's decision before its own server has started; a damaged store or unreadable input starts the session and says so.
- Installer: both hooks, everything else kept, upgrade from the edit hook alone.
- Real check: two Claude Code sessions in a throwaway repository. The second knows a decision of the first without a `context_*` call.
