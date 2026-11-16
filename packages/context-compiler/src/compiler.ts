import type { ContextObject } from '@context-workspace/protocol';
import type { ScoredCandidate } from '@context-workspace/retrieval';
import {
  serializeStenoDocument,
  estimateTokens,
  heuristicEstimator,
  AliasDictionaryManager,
} from '@context-workspace/steno';
import type { StenoBlock, StenoDocument } from '@context-workspace/steno';
import { TokenBudgetExceededError, createLogger } from '@context-workspace/shared';
import type { TokenEstimator } from '@context-workspace/steno';

const log = createLogger({ component: 'context-compiler' });

/**
 * Context compiler.
 *
 * Per spec §14 (Architecture) and §15 (Technical Specification):
 * 1. Hard-required context (cannot be dropped)
 * 2. Priority tiers
 * 3. Score candidates
 * 4. Token budget fill
 * 5. Redundancy removal
 * 6. Steno serialization
 *
 * The objective is minimum sufficient context, not maximum context.
 * Never dump the whole workspace into an AI.
 */

export interface CompilerInput {
  /** Hard-required objects — always included regardless of budget */
  required: ContextObject[];
  /** Scored candidates — included if budget allows */
  candidates: ScoredCandidate[];
  /** Token budget */
  maxTokens: number;
  /** Alias dictionary scope key */
  scope: string;
  /** Active conflicts to include */
  conflicts?: ActiveConflict[];
}

export interface ActiveConflict {
  resource: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  agentId?: string;
  message?: string;
}

export interface CompiledContext {
  /** Steno-serialized context string */
  serialized: string;
  /** Estimated token count */
  estimatedTokens: number;
  /** IDs of included objects */
  includedObjectIds: string[];
  /** Number of candidates dropped due to budget */
  omittedCount: number;
  /** True when the output still exceeds maxTokens after every optional block was dropped */
  overBudget: boolean;
  /** Generation timestamp */
  generatedAt: number;
}

export class ContextCompiler {
  private readonly estimator: TokenEstimator;

  constructor(estimator: TokenEstimator = heuristicEstimator) {
    this.estimator = estimator;
  }

  /**
   * Compile context from retrieved objects into a token-budgeted Steno string.
   *
   * Required objects and critical/high conflicts are always included. Candidates
   * are added by score while they fit, then the real serialised text is measured
   * and the lowest-scored optional blocks are removed until it fits. The result
   * exceeds maxTokens only when nothing optional is left (`overBudget`).
   */
  compile(input: CompilerInput): CompiledContext {
    const dictManager = new AliasDictionaryManager(input.scope);
    const conflicts = input.conflicts ?? [];
    const mustKeep: StenoBlock[] = [];
    const includedIds: string[] = [];
    const emptyCost = this.estimator.estimate(this._serialize([], dictManager));
    let running = emptyCost;

    // 1. Required context and critical/high conflicts: never dropped
    for (const obj of input.required) {
      const block = this._objectToBlock(obj);
      if (block === null) continue;
      mustKeep.push(block);
      includedIds.push(obj.id);
      running += this._blockCost(block, dictManager, emptyCost);
    }
    for (const conflict of conflicts) {
      if (conflict.severity === 'critical' || conflict.severity === 'high') {
        const block = this._conflictBlock(conflict);
        mustKeep.push(block);
        running += this._blockCost(block, dictManager, emptyCost);
      }
    }

    // 2. Candidates by descending score while the running estimate fits.
    // A candidate that does not fit is skipped and counted, not a stop: smaller lower-scored
    // candidates may still be added, so a large top candidate never leaves only the omitted line.
    const kept: { block: StenoBlock; id: string }[] = [];
    let skipped = 0;
    const sorted = [...input.candidates].sort((a, b) => b.score - a.score);
    for (const candidate of sorted) {
      if (includedIds.includes(candidate.object.id)) continue; // already required
      const block = this._objectToBlock(candidate.object);
      if (block === null) continue;
      const cost = this._blockCost(block, dictManager, emptyCost);
      if (running + cost <= input.maxTokens) {
        kept.push({ block, id: candidate.object.id });
        includedIds.push(candidate.object.id);
        running += cost;
      } else {
        skipped++;
        log.debug('Context budget: omitting candidate', {
          objectId: candidate.object.id,
          type: candidate.object.type,
          blockTokens: String(cost),
        });
      }
    }

    // Low/medium conflicts trail the document and are removed before candidates
    const minor: StenoBlock[] = [];
    for (const conflict of conflicts) {
      if (conflict.severity === 'critical' || conflict.severity === 'high') continue;
      const block = this._conflictBlock(conflict);
      const cost = this._blockCost(block, dictManager, emptyCost);
      if (running + cost <= input.maxTokens) {
        minor.push(block);
        running += cost;
      }
    }

    // 3. Measure the real serialised text; drop the lowest-scored optional blocks
    let removed = 0;
    const render = (): string => {
      const omitted = skipped + removed;
      const blocks: StenoBlock[] = [...mustKeep, ...kept.map((k) => k.block), ...minor];
      if (omitted > 0) {
        blocks.push({ label: 'text', text: `omitted: ${String(omitted)} lower-priority items (use context_search)` });
      }
      return this._serialize(blocks, dictManager);
    };

    let serialized = render();
    let finalTokens = estimateTokens(serialized, this.estimator);
    while (finalTokens > input.maxTokens && (minor.length > 0 || kept.length > 0)) {
      if (minor.length > 0) {
        minor.pop();
      } else {
        const dropped = kept.pop();
        if (dropped !== undefined) {
          includedIds.splice(includedIds.indexOf(dropped.id), 1);
          removed++;
        }
      }
      serialized = render();
      finalTokens = estimateTokens(serialized, this.estimator);
    }

    const omittedCount = skipped + removed;
    const overBudget = finalTokens > input.maxTokens;

    log.debug('Context compiled', {
      includedCount: String(includedIds.length),
      omittedCount: String(omittedCount),
      estimatedTokens: String(finalTokens),
      maxTokens: String(input.maxTokens),
    });

    return {
      serialized,
      estimatedTokens: finalTokens,
      includedObjectIds: includedIds,
      omittedCount,
      overBudget,
      generatedAt: Date.now(),
    };
  }

  /**
   * Compile with strict budget enforcement.
   * Throws if hard-required context alone exceeds budget.
   */
  compileStrict(input: CompilerInput): CompiledContext {
    const mgr = new AliasDictionaryManager(input.scope);
    const emptyCost = this.estimator.estimate(this._serialize([], mgr));
    let requiredTokens = 0;
    for (const obj of input.required) {
      const block = this._objectToBlock(obj);
      if (block !== null) requiredTokens += this._blockCost(block, mgr, emptyCost);
    }

    if (requiredTokens > input.maxTokens) {
      throw new TokenBudgetExceededError(input.maxTokens, requiredTokens);
    }

    return this.compile(input);
  }

  private _conflictBlock(conflict: ActiveConflict): StenoBlock {
    return {
      label: 'conflicts',
      resource: conflict.resource,
      severity: conflict.severity,
      ...(conflict.agentId !== undefined ? { agentId: conflict.agentId } : {}),
      ...(conflict.message !== undefined ? { message: conflict.message } : {}),
    };
  }

  private _serialize(blocks: StenoBlock[], dictManager: AliasDictionaryManager): string {
    const doc: StenoDocument = { version: 1, dictVersion: dictManager.version, blocks };
    return serializeStenoDocument(doc, dictManager.getEntries());
  }

  /** Token cost of one block as serialised, net of the empty document. */
  private _blockCost(block: StenoBlock, dictManager: AliasDictionaryManager, emptyCost: number): number {
    return Math.max(0, this.estimator.estimate(this._serialize([block], dictManager)) - emptyCost);
  }

  private _objectToBlock(obj: ContextObject): StenoBlock | null {
    const content = obj.content;

    /** Conditionally include optional key */
    function opt<K extends string, V>(key: K, value: V | undefined): Record<string, V> {
      return value !== undefined ? { [key]: value } : {};
    }

    switch (content.kind) {
      case 'task':
        return {
          label: 'task',
          id: obj.id.substring(0, 8),
          text: content.title + (content.description !== undefined ? `: ${content.description}` : ''),
          status: content.status,
          ...opt('resource', obj.resource),
        };

      case 'intent':
        return {
          label: 'intent',
          id: obj.id.substring(0, 8),
          text: content.description,
          ...opt(
            'resources',
            content.resources !== undefined && content.resources.length > 0 ? content.resources : undefined,
          ),
          ...opt('by', obj.provenance.description),
        };

      case 'decision': {
        const resources = content.resources ?? (obj.resource !== undefined ? [obj.resource] : undefined);
        return {
          label: 'decision',
          id: obj.id.substring(0, 8),
          text: content.description,
          status: content.confirmed === true ? 'confirmed' : obj.status,
          ...opt('why', content.rationale),
          ...opt('resources', resources),
        };
      }

      case 'constraint': {
        const resources = content.resources ?? (obj.resource !== undefined ? [obj.resource] : undefined);
        return {
          label: 'constraint',
          id: obj.id.substring(0, 8),
          text: content.description,
          ...opt('resources', resources),
        };
      }

      case 'assumption':
        return {
          label: 'assumption',
          id: obj.id.substring(0, 8),
          text: content.assumption,
          ...opt('basis', content.basis),
        };

      case 'error':
        return {
          label: 'error',
          id: obj.id.substring(0, 8),
          text: content.message,
          ...opt('resource', content.resource ?? obj.resource),
        };

      case 'test_result':
        return {
          label: 'test',
          id: obj.id.substring(0, 8),
          status: content.status,
          ...opt('testName', content.testName),
          ...opt('error', content.errorMessage),
        };

      case 'placeholder':
        return {
          label: 'placeholder',
          id: obj.id.substring(0, 8),
          resource: content.resource,
          text: content.description,
          status: content.placeholderStatus,
          ...opt('replacement', content.intendedReplacement),
        };

      case 'question':
        return {
          label: 'question',
          id: obj.id.substring(0, 8),
          text: content.question,
          blocking: content.blocking,
        };

      case 'handoff':
        return {
          label: 'handoff',
          id: obj.id.substring(0, 8),
          summary: content.summary,
          ...opt('done', content.completed),
          ...opt('remaining', content.remaining),
          ...opt('next', content.nextStep),
          ...opt('blockers', content.blockers),
          ...opt('issues', content.knownIssues),
          ...opt('by', obj.provenance.description),
        };

      case 'observation':
        return {
          label: 'obs',
          id: obj.id.substring(0, 8),
          text: content.description,
          ...opt('resource', content.resource ?? obj.resource),
        };

      case 'state':
        return {
          label: 'state',
          key: content.key,
          value: String(content.value),
          ...opt('resource', content.resource ?? obj.resource),
        };

      case 'code_reference':
        return {
          label: 'obs',
          id: obj.id.substring(0, 8),
          text: `Code reference: ${content.symbol ?? content.resource}${content.description !== undefined ? ` — ${content.description}` : ''}`,
          ...opt('resource', content.resource),
        };

      default:
        return null;
    }
  }
}
