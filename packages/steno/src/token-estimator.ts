/**
 * Token estimator for Steno output.
 *
 * Token estimation must be provider-aware.
 * Hard maximum context budget.
 *
 * Design decision: We provide a heuristic estimator as the default
 * (approximately 4 chars per token for English text).
 * Provider-specific tokenizers can override the estimator when available.
 *
 * The earlier tokenizer experiments showed that character compression
 * does NOT guarantee token compression. We estimate tokens, not chars.
 */

export interface TokenEstimator {
  estimate(text: string): number;
  provider: string;
}

/**
 * Heuristic estimator — approximately 4 chars per token for English.
 * This is an approximation. For production, use a real tokenizer API.
 */
export const heuristicEstimator: TokenEstimator = {
  provider: 'heuristic',
  estimate(text: string): number {
    // Simple approximation: ~4 chars per token, minimum 1
    return Math.max(1, Math.ceil(text.length / 4));
  },
};

/**
 * Estimate token count for a Steno document string.
 */
export function estimateTokens(
  text: string,
  estimator: TokenEstimator = heuristicEstimator,
): number {
  return estimator.estimate(text);
}
