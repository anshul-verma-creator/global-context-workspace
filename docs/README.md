# Global Context Workspace — Documentation Set

This folder contains the complete build documentation.

## Documents

1. `01_ARCHITECTURE.md`
   - System architecture
   - hierarchy
   - storage
   - realtime
   - retrieval
   - security
   - interfaces

2. `02_WORKFLOW.md`
   - Runtime workflows
   - multi-agent collaboration
   - capture
   - synchronization
   - conflicts
   - retrieval
   - handoffs
   - placeholders

3. `03_TECHNICAL_SPECIFICATION.md`
   - Schemas
   - APIs
   - protocols
   - database structures
   - interfaces
   - retrieval implementation
   - testing requirements

4. `04_AI_AGENT_BUILD_PLAN.md`
   - Phase-by-phase implementation plan
   - acceptance criteria
   - testing gates
   - instructions for the coding AI

5. `BUILD_STATUS.md`
   - what is built, per phase, with the evidence for each status
   - test results pasted from commands
   - known issues, lint debt and next step

6. `DEPLOYMENT.md`
   - deployment guide
   - claims the code does not yet back are marked "Planned, not implemented"

7. `superpowers/plans/2026-11-12-loose-ends-roadmap.md`
   - audit of everything unfinished, with `LE-xx` ids and the milestone order (M0 to M6)

8. `superpowers/plans/2026-11-12-m0-m1-local-multi-agent.md`
   - step-level plan for M0 (tests, lint, CI and status tell the truth) and M1 (local multi-agent)

## Important

These documents represent the architecture decisions made before implementation.

The coding AI should read all four documents before starting.

The build plan is intentionally sequential. Complete one phase, test it, document it, and then proceed to the next.
