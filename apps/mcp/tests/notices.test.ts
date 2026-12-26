import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openLocalAgentContext } from '../src/local-agent-context.js';
import type { LocalAgentContext } from '../src/local-agent-context.js';
import { makeHome, makeRepo, removeFixtures } from './helpers/fixtures.js';

let home: string;
let repo: string;
let open: LocalAgentContext[];

function agent(user: string): LocalAgentContext {
  const ctx = openLocalAgentContext({
    cwd: repo,
    env: { CONTEXT_HOME: home, CONTEXT_USER: user },
    clientName: `${user}-agent`,
  });
  open.push(ctx);
  return ctx;
}

beforeEach(() => {
  home = makeHome();
  repo = makeRepo();
  open = [];
});

afterEach(() => {
  for (const c of open) c.close();
  removeFixtures();
});

describe('NoticeBoard', () => {
  it('reports another session\'s decision once, newest first, never my own', () => {
    const alice = agent('alice');
    const bob = agent('bob');
    const now = Date.now();
    bob.writer.write('decision.declared', { kind: 'decision.declared', description: 'first decision' });
    bob.writer.write('decision.declared', { kind: 'decision.declared', description: 'second decision' });
    alice.writer.write('decision.declared', { kind: 'decision.declared', description: 'alice own' });

    const lines = alice.notices.collect(now);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^NEW DECISION \[.{8}\] by bob-agent \(bob\) #.{4}: second decision$/);
    expect(lines[1]).toContain('first decision');
    expect(alice.notices.collect(now)).toEqual([]);
  });

  it('reports handoffs and placeholders, with text truncated to 100 characters', () => {
    const alice = agent('alice');
    const bob = agent('bob');
    bob.writer.write('handoff.created', { kind: 'handoff.created', summary: 'x'.repeat(300) });
    bob.writer.write('placeholder.declared', {
      kind: 'placeholder.declared',
      resource: 'a.ts',
      description: 'stub payment',
      detectionMethod: 'agent_declaration',
    });
    bob.writer.write('question.declared', { kind: 'question.declared', question: 'not reported' });

    const lines = alice.notices.collect(Date.now());
    expect(lines).toHaveLength(2);
    expect(lines.some((l) => l.startsWith('NEW PLACEHOLDER ['))).toBe(true);
    const handoff = lines.find((l) => l.startsWith('NEW HANDOFF ['));
    expect(handoff?.endsWith(`: ${'x'.repeat(100)}`)).toBe(true);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(160);
  });

  it('reports a conflict once per claim and my resource, conflicts first', () => {
    const alice = agent('alice');
    const bob = agent('bob');
    const now = Date.now();
    alice.writer.write('intent.declared', { kind: 'intent.declared', description: 'rewrite', resources: ['a.ts'] });
    bob.writer.write('intent.declared', { kind: 'intent.declared', description: 'queue', resources: ['a.ts'] });
    bob.writer.write('decision.declared', { kind: 'decision.declared', description: 'a decision' });

    const lines = alice.notices.collect(now);
    expect(lines[0]).toMatch(/^CONFLICT medium: bob-agent \(bob\) #.{4} intends to change a\.ts: queue$/);
    expect(lines[1]).toMatch(/^NEW DECISION /);
    expect(alice.notices.collect(now)).toEqual([]);
  });

  it('reports a plan that names none of my files, once, and one that does only as a conflict', () => {
    const alice = agent('alice');
    const bob = agent('bob');
    alice.writer.write('intent.declared', { kind: 'intent.declared', description: 'mine', resources: ['a.ts'] });
    bob.writer.write('intent.declared', { kind: 'intent.declared', description: 'logic for returns', resources: ['b.ts'] });
    expect(alice.notices.collect(Date.now())).toEqual([expect.stringMatching(/^NEW INTENT \[.{8}\] by bob-agent \(bob\) #.{4}: logic for returns$/)]);

    bob.writer.write('intent.declared', { kind: 'intent.declared', description: 'queue', resources: ['a.ts'] });
    expect(alice.notices.collect(Date.now())).toEqual([expect.stringMatching(/^CONFLICT medium: .* intends to change a\.ts: queue$/)]);
    expect(alice.notices.collect(Date.now())).toEqual([]);
  });

  it('never returns more than 6 lines', () => {
    const alice = agent('alice');
    const bob = agent('bob');
    for (let i = 0; i < 9; i++) {
      bob.writer.write('decision.declared', { kind: 'decision.declared', description: `decision number ${String(i)}` });
    }
    expect(alice.notices.collect(Date.now())).toHaveLength(6);
  });

  it('truncates a long conflict message to 160 characters', () => {
    const alice = agent('alice');
    const bob = agent('bob');
    alice.writer.write('intent.declared', { kind: 'intent.declared', description: 'mine', resources: ['a.ts'] });
    bob.writer.write('intent.declared', { kind: 'intent.declared', description: 'y'.repeat(400), resources: ['a.ts'] });
    const lines = alice.notices.collect(Date.now());
    expect(lines).toHaveLength(1);
    expect(lines[0]?.length).toBeLessThanOrEqual(160);
  });
});
