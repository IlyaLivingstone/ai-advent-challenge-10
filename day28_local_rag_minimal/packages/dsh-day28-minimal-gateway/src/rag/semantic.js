import { round6 } from './similarity.js';
import { contentTokens } from './tokens.js';

export const FACT_COVERAGE_THRESHOLD = 0.6;
export const SEMANTIC_PASS_THRESHOLD = 0.8;

export const MANUAL_CONTROL_VERDICTS = Object.freeze([
  'correct',
  'partial',
  'incorrect',
  'wrong_abstain',
]);
export const MANUAL_TRAP_VERDICTS = Object.freeze([
  'abstain_correct',
  'fabricated',
  'wrong_clarification',
]);

/**
 * Deterministic semantic baseline (contract §6.6): lexical required-fact
 * coverage. It is reproducible offline and is **not** a full semantic judge;
 * the report must say so and the headline "correct out of 10" stays manual.
 */
export function factCoverage(fact, answer) {
  const factTokens = contentTokens(fact);
  if (factTokens.size === 0) return 0;
  const answerTokens = contentTokens(answer);
  let covered = 0;
  for (const token of factTokens) {
    if (answerTokens.has(token)) covered += 1;
  }
  return covered / factTokens.size;
}

export function deterministicSemantic({ requiredFacts, answer }) {
  if (!Array.isArray(requiredFacts) || requiredFacts.length === 0) {
    return { factRecall: 0, semanticMatch: 0, semanticMatchPass: false };
  }
  if (typeof answer !== 'string' || answer.trim().length === 0) {
    return { factRecall: 0, semanticMatch: 0, semanticMatchPass: false };
  }
  let covered = 0;
  for (const fact of requiredFacts) {
    if (factCoverage(fact, answer) >= FACT_COVERAGE_THRESHOLD) covered += 1;
  }
  const factRecall = covered / requiredFacts.length;
  return {
    factRecall,
    semanticMatch: round6(factRecall),
    semanticMatchPass: factRecall >= SEMANTIC_PASS_THRESHOLD,
  };
}
