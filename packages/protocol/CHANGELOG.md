# Protocol changelog

The wire protocol is versioned by `PROTOCOL_VERSION` in `src/index.ts`. Each entry is one version.

- 1 â€” baseline as of 193c840
- 1 (additive, no version bump) — `DecisionDeclaredPayload.supersedesId?`; `ContextObjectProvenance.agentId?`, `.userId?`, `.deviceId?`; new event type `context.resolved` (`EventTypes.CONTEXT_RESOLVED`, durable) with payload `ContextResolvedPayload { kind: 'context.resolved'; objectId: string; resolution?: string }`
