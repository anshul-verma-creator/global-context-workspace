import type { StenoDocument, StenoBlock } from './grammar.js';
import { STENO_VERSION } from './grammar.js';

/**
 * Steno serializer — converts a StenoDocument to a compact string.
 *
 * Optimize tokens, not characters.
 * We use natural language with structural labels.
 */

export interface SerializerOptions {
  /** Maximum output length in characters (soft limit — will not truncate mid-block) */
  maxChars?: number;
  /** Whether to include block IDs */
  includeIds?: boolean;
}

/**
 * Serialize a StenoDocument to a compact string.
 */
export function serializeStenoDocument(
  doc: StenoDocument,
  options: SerializerOptions = {},
): string {
  const lines: string[] = [];

  // Header line
  lines.push(`steno:v${STENO_VERSION} dict:v${doc.dictVersion}`);

  for (const block of doc.blocks) {
    const blockLines = serializeBlock(block, options);
    lines.push(...blockLines);
    lines.push(''); // blank line between blocks
  }

  return lines.join('\n').trimEnd();
}

function serializeBlock(
  block: StenoBlock,
  options: SerializerOptions,
): string[] {
  const id = options.includeIds !== false && 'id' in block && block.id !== undefined
    ? ` [${block.id}]`
    : '';

  switch (block.label) {
    case 'task': {
      const lines = [`task${id}: ${block.text}`];
      if (block.status !== undefined) lines.push(`  status: ${block.status}`);
      if (block.resource !== undefined) lines.push(`  file: ${block.resource}`);
      return lines;
    }

    case 'intent': {
      const lines = [`intent${id}: ${block.text}`];
      if (block.resources !== undefined && block.resources.length > 0) {
        lines.push(`  files: ${block.resources.join(', ')}`);
      }
      if (block.by !== undefined) lines.push(`  by: ${block.by}`);
      return lines;
    }

    case 'decision': {
      const lines = [`decision${id}:`];
      lines.push(`  ${block.text}`);
      if (block.why !== undefined) lines.push(`  why: ${block.why}`);
      if (block.resources !== undefined && block.resources.length > 0) {
        lines.push(`  files: ${block.resources.join(', ')}`);
      }
      if (block.status !== undefined) lines.push(`  status: ${block.status}`);
      return lines;
    }

    case 'constraint': {
      const lines = [`constraint${id}: ${block.text}`];
      if (block.resources !== undefined && block.resources.length > 0) {
        lines.push(`  files: ${block.resources.join(', ')}`);
      }
      return lines;
    }

    case 'assumption': {
      const lines = [`assumption${id}: ${block.text}`];
      if (block.basis !== undefined) lines.push(`  basis: ${block.basis}`);
      return lines;
    }

    case 'error': {
      const lines = [`error${id}: ${block.text}`];
      if (block.resource !== undefined) lines.push(`  file: ${block.resource}`);
      return lines;
    }

    case 'test': {
      const lines = [`test${id}: ${block.status}`];
      if (block.testName !== undefined) lines.push(`  name: ${block.testName}`);
      if (block.error !== undefined) lines.push(`  error: ${block.error}`);
      return lines;
    }

    case 'placeholder': {
      const lines = [`placeholder${id}: ${block.resource}`];
      lines.push(`  desc: ${block.text}`);
      if (block.replacement !== undefined) {
        lines.push(`  intended: ${block.replacement}`);
      }
      if (block.status !== undefined) lines.push(`  status: ${block.status}`);
      return lines;
    }

    case 'question': {
      const lines = [`question${id}: ${block.text}`];
      if (block.blocking === true) lines.push(`  blocking: true`);
      return lines;
    }

    case 'handoff': {
      const lines = [`handoff${id}:`];
      lines.push(`  summary: ${block.summary}`);
      if (block.done !== undefined && block.done.length > 0) {
        lines.push(`  done:`);
        for (const item of block.done) lines.push(`    - ${item}`);
      }
      if (block.remaining !== undefined && block.remaining.length > 0) {
        lines.push(`  remaining:`);
        for (const item of block.remaining) lines.push(`    - ${item}`);
      }
      if (block.next !== undefined) lines.push(`  next: ${block.next}`);
      if (block.blockers !== undefined && block.blockers.length > 0) {
        lines.push(`  blockers:`);
        for (const b of block.blockers) lines.push(`    - ${b}`);
      }
      if (block.issues !== undefined && block.issues.length > 0) {
        lines.push(`  issues:`);
        for (const issue of block.issues) lines.push(`    - ${issue}`);
      }
      if (block.by !== undefined) lines.push(`  by: ${block.by}`);
      return lines;
    }

    case 'obs': {
      const lines = [`obs${id}: ${block.text}`];
      if (block.resource !== undefined) lines.push(`  file: ${block.resource}`);
      return lines;
    }

    case 'state': {
      return [`state: ${block.key}=${block.value}`];
    }

    case 'conflicts': {
      const lines = [`conflicts: ${block.resource} [${block.severity}]`];
      if (block.agentId !== undefined) lines.push(`  agent: ${block.agentId}`);
      if (block.message !== undefined) lines.push(`  msg: ${block.message}`);
      return lines;
    }

    case 'text': {
      return [block.text];
    }
  }
}
