import { describe, it, expect } from 'vitest';
import { ContextCompiler } from '../src/compiler.js';
import { checkPromotion, DEFAULT_PROMOTION_RULES } from '../src/promotion.js';
import type { ContextObject } from '@context-workspace/protocol';
import { TokenBudgetExceededError } from '@context-workspace/shared';
import { parseStenoDocument, estimateTokens } from '@context-workspace/steno';
import type { TokenEstimator } from '@context-workspace/steno';
import type { ScoredCandidate } from '@context-workspace/retrieval';

const baseObj: Omit<ContextObject, 'id' | 'type' | 'content'> = {
  repositoryId: 'repo_1',
  scope: 'repository',
  status: 'active',
  authority: 'agent_explicit',
  visibility: 'repository',
  provenance: { sourceEventIds: [] },
  createdAt: Date.now(),
  updatedAt: Date.now(),
  version: 1,
};

function makeDecision(id: string, description: string): ContextObject {
  return {
    ...baseObj,
    id,
    type: 'DECISION',
    content: {
      kind: 'decision',
      description,
      requiresConfirmation: false,
    },
  };
}

function makeHandoff(id: string): ContextObject {
  return {
    ...baseObj,
    id,
    type: 'HANDOFF',
    content: {
      kind: 'handoff',
      summary: 'Queue retry implementation complete',
      completed: ['Implemented retry queue', 'Added error handling'],
      remaining: ['Integration test'],
      nextStep: 'Replace temporary timeout value',
      contextObjectIds: [],
    },
  };
}

function makePlaceholder(id: string, resource: string): ContextObject {
  return {
    ...baseObj,
    id,
    type: 'PLACEHOLDER',
    resource,
    content: {
      kind: 'placeholder',
      resource,
      description: 'Hardcoded timeout uses temporary value of 5000ms',
      detectionMethod: 'agent_declaration',
      placeholderStatus: 'active',
      intendedReplacement: 'Replace with configurable timeout',
    },
  };
}

describe('ContextCompiler', () => {
  const compiler = new ContextCompiler();

  it('compiles empty input', () => {
    const result = compiler.compile({
      required: [],
      candidates: [],
      maxTokens: 8000,
      scope: 'session_1',
    });
    expect(result.serialized).toContain('steno:v1');
    expect(result.includedObjectIds).toHaveLength(0);
    expect(result.omittedCount).toBe(0);
  });

  it('always includes required objects', () => {
    const required = [makeDecision('dec-1', 'Use queue-based retry')];
    const result = compiler.compile({
      required,
      candidates: [],
      maxTokens: 8000,
      scope: 'session_1',
    });

    expect(result.includedObjectIds).toContain('dec-1');
    expect(result.serialized).toContain('Use queue-based retry');
  });

  it('respects token budget', () => {
    const candidates = Array.from({ length: 50 }, (_, i) =>
      makeDecision(`dec-${i}`, `Decision number ${i} which is a fairly long description to consume tokens`),
    );

    const scoredCandidates = candidates.map((obj, i) => ({
      object: obj,
      score: 10 - i,
      stages: ['exact' as const],
    }));

    const result = compiler.compile({
      required: [],
      candidates: scoredCandidates,
      maxTokens: 200, // Tight budget
      scope: 'session_1',
    });

    expect(result.estimatedTokens).toBeLessThanOrEqual(300); // Some tolerance
    expect(result.omittedCount).toBeGreaterThan(0);
  });

  it('includes decisions and handoffs correctly', () => {
    const result = compiler.compile({
      required: [makeDecision('dec-1', 'Use queue retry'), makeHandoff('handoff-1')],
      candidates: [],
      maxTokens: 8000,
      scope: 'session_1',
    });

    expect(result.serialized).toContain('decision');
    expect(result.serialized).toContain('handoff');
    expect(result.serialized).toContain('Queue retry implementation complete');
  });

  it('includes placeholders with resource info', () => {
    const result = compiler.compile({
      required: [makePlaceholder('ph-1', 'src/config.ts')],
      candidates: [],
      maxTokens: 8000,
      scope: 'session_1',
    });

    expect(result.serialized).toContain('placeholder');
    expect(result.serialized).toContain('src/config.ts');
    expect(result.serialized).toContain('Hardcoded timeout');
  });

  it('serialized output is valid Steno', () => {
    const result = compiler.compile({
      required: [makeDecision('dec-1', 'Use queue-based retry'), makeHandoff('handoff-1')],
      candidates: [],
      maxTokens: 8000,
      scope: 'session_1',
    });

    const parsed = parseStenoDocument(result.serialized);
    expect(parsed.ok).toBe(true);
  });

  it('compileStrict throws when required exceeds budget', () => {
    const required = Array.from({ length: 100 }, (_, i) =>
      makeDecision(`dec-${i}`, `Decision ${i} with lots of text to ensure budget is exceeded`),
    );

    expect(() =>
      compiler.compileStrict({
        required,
        candidates: [],
        maxTokens: 10, // Impossibly small
        scope: 'session_1',
      }),
    ).toThrow(TokenBudgetExceededError);
  });

  it('higher scored candidates are included before lower scored ones', () => {
    const high = makeDecision('high-1', 'High priority decision about payment retry');
    const low = makeDecision('low-1', 'Low priority decision about logging format');

    const result = compiler.compile({
      required: [],
      candidates: [
        { object: low, score: 1, stages: ['exact'] },
        { object: high, score: 10, stages: ['exact'] },
      ],
      maxTokens: 8000,
      scope: 'session_1',
    });

    const highIdx = result.includedObjectIds.indexOf('high-1');
    const lowIdx = result.includedObjectIds.indexOf('low-1');
    if (highIdx >= 0 && lowIdx >= 0) {
      expect(highIdx).toBeLessThan(lowIdx);
    }
  });
});

describe('ContextCompiler - conflicts', () => {
  it('includes critical conflicts', () => {
    const compiler = new ContextCompiler();
    const result = compiler.compile({
      required: [],
      candidates: [],
      maxTokens: 8000,
      scope: 'session_1',
      conflicts: [
        { resource: 'src/payment/processor.ts', severity: 'critical', agentId: 'agent-2', message: 'Concurrent modification detected' },
      ],
    });

    expect(result.serialized).toContain('conflicts');
    expect(result.serialized).toContain('critical');
  });
});

describe('PromotionEngine', () => {
  it('promotes agent_inferred candidate with enough evidence', () => {
    const obj: ContextObject = {
      ...baseObj,
      id: 'obj-1',
      type: 'DECISION',
      authority: 'agent_inferred',
      status: 'candidate',
      content: { kind: 'decision', description: 'test', requiresConfirmation: false },
    };

    const result = checkPromotion(obj, 3, DEFAULT_PROMOTION_RULES);
    expect(result.eligible).toBe(true);
    expect(result.toStatus).toBe('active');
    expect(result.requiresConfirmation).toBe(false);
  });

  it('does not promote with insufficient evidence', () => {
    const obj: ContextObject = {
      ...baseObj,
      id: 'obj-1',
      type: 'DECISION',
      authority: 'agent_inferred',
      status: 'candidate',
      content: { kind: 'decision', description: 'test', requiresConfirmation: false },
    };

    const result = checkPromotion(obj, 1, DEFAULT_PROMOTION_RULES);
    expect(result.eligible).toBe(false);
  });

  it('promotes agent_explicit immediately', () => {
    const obj: ContextObject = {
      ...baseObj,
      id: 'obj-1',
      type: 'INTENT',
      authority: 'agent_explicit',
      status: 'candidate',
      content: { kind: 'intent', description: 'test' },
    };

    const result = checkPromotion(obj, 1, DEFAULT_PROMOTION_RULES);
    expect(result.eligible).toBe(true);
    expect(result.toStatus).toBe('active');
  });
});

function scored(object: ContextObject, score: number): ScoredCandidate {
  return { object, score, stages: ['exact'] };
}

function decision(description: string, rationale: string): ContextObject {
  return {
    ...baseObj,
    id: `dec-${description.replace(/\W+/g, '-')}`,
    type: 'DECISION',
    content: { kind: 'decision', description, rationale, requiresConfirmation: false },
  };
}

function intent(
  description: string,
  resources: string[],
  by: string,
  id = 'intent-1',
): ContextObject {
  return {
    ...baseObj,
    id,
    type: 'INTENT',
    provenance: { sourceEventIds: [], description: by },
    content: { kind: 'intent', description, resources },
  };
}

describe('ContextCompiler token budget', () => {
  it('never exceeds maxTokens when candidates are large (regression: 200 -> 251)', () => {
    const rationale = 'x'.repeat(40) + ' because ' + 'reason '.repeat(60);
    const candidates = Array.from({ length: 12 }, (_, i) =>
      scored(decision(`Decision ${i} about module ${i}`, rationale), 12 - i),
    );
    const out = new ContextCompiler().compile({ required: [], candidates, maxTokens: 200, scope: 's' });
    expect(estimateTokens(out.serialized)).toBeLessThanOrEqual(200);
    expect(out.estimatedTokens).toBe(estimateTokens(out.serialized));
    expect(out.omittedCount).toBeGreaterThan(0);
    expect(out.serialized).toContain(`omitted: ${out.omittedCount} lower-priority items`);
    expect(out.overBudget).toBe(false);
  });

  it('keeps the highest-scored candidate and drops the lowest first', () => {
    const out = new ContextCompiler().compile({
      required: [],
      candidates: [scored(decision('KEEP me', 'r'), 9), scored(decision('DROP me', 'r'.repeat(900)), 1)],
      maxTokens: 60,
      scope: 's',
    });
    expect(out.serialized).toContain('KEEP me');
    expect(out.serialized).not.toContain('DROP me');
  });

  it('required context is kept and overBudget is reported when it alone is too big', () => {
    const out = new ContextCompiler().compile({
      required: [decision('MUST', 'r'.repeat(2000))],
      candidates: [],
      maxTokens: 50,
      scope: 's',
    });
    expect(out.serialized).toContain('MUST');
    expect(out.overBudget).toBe(true);
  });

  it('intent block shows resources and author', () => {
    const out = new ContextCompiler().compile({
      required: [intent('queue retry', ['src/a.ts'], 'cursor (bob) #aaaa')],
      candidates: [],
      maxTokens: 500,
      scope: 's',
    });
    expect(out.serialized).toContain('src/a.ts');
    expect(out.serialized).toContain('by: cursor (bob) #aaaa');
  });

  it('stays within budget when blocks carry fields a bare preview would drop', () => {
    const candidates: ScoredCandidate[] = [];
    for (let i = 0; i < 30; i++) {
      const score = 100 - i;
      candidates.push(
        scored(
          intent(
            `queue retry ${i}`,
            [`src/module-${i}/file.ts`, 'src/shared/other.ts'],
            'cursor (bob) #aaaa',
            `intent-${i}-xxxxxxxx`,
          ),
          score,
        ),
      );
      candidates.push(
        scored(
          {
            ...baseObj,
            id: `decision-${i}-xxxxxxxx`,
            type: 'DECISION',
            status: 'confirmed',
            content: {
              kind: 'decision',
              description: `pick option ${i}`,
              resources: [`src/module-${i}/a.ts`, `src/module-${i}/b.ts`],
              requiresConfirmation: false,
            },
          },
          score - 0.5,
        ),
      );
      candidates.push(
        scored(
          {
            ...baseObj,
            id: `handoff-${i}-xxxxxxxx`,
            type: 'HANDOFF',
            provenance: { sourceEventIds: [], description: 'claude (amy) #bbbb' },
            content: {
              kind: 'handoff',
              summary: `handoff ${i}`,
              completed: ['one', 'two'],
              remaining: ['three'],
              contextObjectIds: [],
            },
          },
          score - 0.7,
        ),
      );
    }
    const out = new ContextCompiler().compile({ required: [], candidates, maxTokens: 200, scope: 's' });
    expect(estimateTokens(out.serialized)).toBeLessThanOrEqual(200);
    expect(out.estimatedTokens).toBe(estimateTokens(out.serialized));
    expect(out.omittedCount).toBeGreaterThan(0);
    expect(out.overBudget).toBe(false);
  });

  it('skips a large top-scored candidate and still includes a smaller lower-scored one', () => {
    const out = new ContextCompiler().compile({
      required: [],
      candidates: [
        scored(decision('HUGE top', 'r'.repeat(2000)), 9),
        scored(decision('SMALL low', 'r'), 1),
      ],
      maxTokens: 100,
      scope: 's',
    });
    expect(out.serialized).not.toContain('HUGE top');
    expect(out.serialized).toContain('SMALL low');
    expect(out.omittedCount).toBe(1);
  });
});

/** One token per character: makes the blank-line separators between blocks visible in the totals. */
const charEstimator: TokenEstimator = { provider: 'chars', estimate: (t) => t.length };

interface ConflictInput {
  resource: string;
  severity: 'low' | 'critical';
}

describe('ContextCompiler trimming (step 3)', () => {
  // Per-block costs are measured net of the empty document and omit the blank-line separators,
  // so a budget of (whole document - 1) lets every block pass the running check while the real
  // text overflows. The char estimator makes that overflow exact.
  const compiler = new ContextCompiler(charEstimator);
  const small = ['AAAA', 'BBBB', 'CCCC', 'DDDD'].map((t, i) =>
    scored({ ...decision(`${t} item`, 'r'), id: `dec-${t}` }, 10 - i),
  );
  const fullSize = (conflicts: ConflictInput[] = [], count = 4): number =>
    compiler.compile({
      required: [],
      candidates: small.slice(0, count),
      conflicts,
      maxTokens: 100_000,
      scope: 's',
    }).estimatedTokens;

  it('removes the lowest-scored candidates first and counts them with the skipped ones', () => {
    const budget = fullSize() - 1;
    const huge = scored({ ...decision('HUGE', 'r'.repeat(500)), id: 'dec-HUGE' }, 7.5);
    const out = compiler.compile({
      required: [],
      candidates: [small[2], huge, small[0], small[3], small[1]] as ScoredCandidate[],
      maxTokens: budget,
      scope: 's',
    });
    const order = ['dec-AAAA', 'dec-BBBB', 'dec-CCCC', 'dec-DDDD'];
    const kept = out.includedObjectIds;
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(4);
    expect(kept).toEqual(order.slice(0, kept.length));
    expect(out.serialized).not.toContain('HUGE');
    // one skipped at step 2 plus the rest removed at step 3
    expect(out.omittedCount).toBe(1 + (4 - kept.length));
    expect(out.serialized).toContain(`omitted: ${out.omittedCount} lower-priority items`);
    expect(out.estimatedTokens).toBe(out.serialized.length);
    expect(out.estimatedTokens).toBeLessThanOrEqual(budget);
    expect(out.overBudget).toBe(false);
  });

  it('removes low conflicts before any candidate and keeps critical conflicts', () => {
    const conflicts: ConflictInput[] = [
      { resource: 'src/crit.ts', severity: 'critical' },
      { resource: 'src/low-priority-noise.ts', severity: 'low' },
    ];
    const budget = fullSize(conflicts, 2) - 1;
    const out = compiler.compile({
      required: [],
      candidates: small.slice(0, 2),
      conflicts,
      maxTokens: budget,
      scope: 's',
    });
    expect(out.serialized).toContain('src/crit.ts');
    expect(out.serialized).not.toContain('src/low-priority-noise.ts');
    expect(out.includedObjectIds).toEqual(['dec-AAAA', 'dec-BBBB']);
    expect(out.omittedCount).toBe(0);
    expect(out.overBudget).toBe(false);
  });

  it('keeps critical conflicts and reports overBudget when nothing optional is left', () => {
    const out = compiler.compile({
      required: [],
      candidates: small,
      conflicts: [{ resource: `src/${'c'.repeat(300)}.ts`, severity: 'critical' }],
      maxTokens: 80,
      scope: 's',
    });
    expect(out.serialized).toContain('[critical]');
    expect(out.includedObjectIds).toEqual([]);
    expect(out.omittedCount).toBe(4);
    expect(out.overBudget).toBe(true);
  });
});
