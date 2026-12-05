/**
 * Day 25 memory core constants (contract §3.2, §7, §8).
 *
 * The numbers are part of the Day 25 contract. Changing them requires a new
 * contract version, not a code tweak.
 */

export const SCHEMA_VERSION = 1;

/** Conversation history handed to restore: last 12 messages / 6000 chars. */
export const HISTORY_MAX_MESSAGES = 12;
export const HISTORY_MAX_CHARS = 6000;

/** Question / restored-question limits (contract §3.2, §7.1). */
export const MIN_QUESTION_CHARS = 3;
export const MAX_QUESTION_CHARS = 1000;
export const MAX_RESTORED_CHARS = 1000;

/** Task memory limits (contract §8.1). */
export const MAX_GOAL_CHARS = 400;
export const MAX_CONSTRAINTS = 12;
export const MAX_CONSTRAINT_CHARS = 200;
export const MAX_CLARIFIED = 12;
export const MAX_CLARIFIED_CHARS = 300;

/** Gated live LLM defaults (contract §7.3, §8.3). */
export const DEFAULT_LLM_PROVIDER = 'deepseek-official';
export const DEFAULT_LLM_MODEL = 'deepseek-flash';
export const LLM_TIMEOUT_MS = 15_000;
export const LLM_MAX_TOKENS = 1000;

/** Restore reasons published by `POST /memory-search` and the panel. */
export const RESTORE_REASONS = Object.freeze([
  'standalone',
  'resolved_pronoun',
  'resolved_ellipsis',
  'resolved_reference',
  'hint_used',
  'fallback',
]);

/** Constraint kinds extracted from explicit user constraints (contract §8.2). */
export const CONSTRAINT_KINDS = Object.freeze([
  'corpus_only',
  'sources',
  'no_invention',
  'index',
  'topk',
  'interest',
  'retrieval_only',
]);
