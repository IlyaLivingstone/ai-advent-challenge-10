/**
 * `@ilyalivingstone/dsh-memory-core` — deterministic history extraction,
 * standalone-question restore and task memory for Day 25 Memory Lab.
 *
 * The package is intentionally free of DSH/cordis imports: it can be unit
 * tested offline and can be reused by the Host plugin, the panel runner and
 * the scoped chat tool. Live LLM access is opt-in through the gated
 * `RestoreService` / `MemoryUpdater` classes and never happens by default.
 */

export {
  SCHEMA_VERSION,
  HISTORY_MAX_MESSAGES,
  HISTORY_MAX_CHARS,
  MIN_QUESTION_CHARS,
  MAX_QUESTION_CHARS,
  MAX_RESTORED_CHARS,
  MAX_GOAL_CHARS,
  MAX_CONSTRAINTS,
  MAX_CONSTRAINT_CHARS,
  MAX_CLARIFIED,
  MAX_CLARIFIED_CHARS,
  DEFAULT_LLM_PROVIDER,
  DEFAULT_LLM_MODEL,
  LLM_TIMEOUT_MS,
  LLM_MAX_TOKENS,
  RESTORE_REASONS,
  CONSTRAINT_KINDS,
} from './constants.js';

export { RestoreError, MemoryError } from './errors.js';

export {
  nfcNormalize,
  collapseSpaces,
  normalizeWhitespace,
  normalizeForMatch,
  dedupeKey,
  truncateChars,
  wordCount,
  splitClauses,
  detectCitedSource,
  capitalizeFirst,
} from './text.js';

export {
  EXCLUDED_ASSISTANT_SOURCES,
  messageText,
  historyEntryFromEvent,
  extractHistory,
  hasSessionSnapshot,
  extractAgentHistory,
  latestHumanQuestionFromEvents,
  latestHumanQuestion,
} from './history.js';

export {
  RESTORE_SYSTEM_PROMPT,
  deterministicRestore,
  findRuleEntity,
  findMetricEntity,
  findStudyEntity,
  genitivePhrase,
  memoryForRestorePrompt,
  buildRestorePrompt,
  RestoreService,
  LLM_RESTORE_REASONS,
} from './restore.js';

export {
  MemoryStore,
  MemoryUpdater,
  MEMORY_SYSTEM_PROMPT,
  extractConstraints,
  extractClarified,
  extractChangedGoal,
  matchAnchorGroups,
  checkGoalRetention,
  buildMemoryPrompt,
  parseMemoryResponse,
} from './memory.js';

export {
  STAGES,
  FINISH_KINDS,
  HTTP_CLASSES,
  normalizeDiagnostic,
  diagnosticFromFinish,
  diagnosticFromStreamError,
  sanitizeProviderCode,
  httpClassFromStatus,
} from './llm-diagnostics.js';
