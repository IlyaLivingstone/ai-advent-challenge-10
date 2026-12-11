/**
 * Public Day 29 API. The CLI (`src/cli.js`) is a thin wrapper around these
 * functions; tests and the UI use them directly.
 */
export {
  openProject,
  inspectIndex,
} from './lib/project.js';

export {
  resolveProjectPaths,
  resolveDay28Paths,
} from './lib/paths.js';

export {
  loadControlSet,
  publicControlSet,
} from './lib/dataset.js';

export {
  loadMatrixFile,
  loadEvaluationFile,
  validateMatrix,
  validateEvaluation,
  buildConfigIndex,
  orderedConfigIds,
  selectConfigs,
} from './lib/matrix.js';

export {
  loadPrompts,
  promptForConfig,
} from './lib/prompts.js';

export {
  loadDay28Core,
  loadDay28RetrievalClient,
} from './lib/day28.js';

export {
  OllamaClient,
  OllamaError,
  DEFAULT_BASE_URL,
} from './lib/ollama.js';

export {
  ChatGenerator,
  generationErrorCode,
} from './lib/generator.js';

export {
  MemorySampler,
  evaluateMemoryGate,
  SWAP_GATE_BYTES,
  VRAM_GATE_MIB,
  RAM_GATE_PCT,
  GPU_OFFLOAD_MIN_PCT,
} from './lib/memory.js';

export {
  Scorer,
} from './lib/scoring.js';

export {
  runItem,
  emptyItem,
  RETRYABLE_CODES,
  TERMINAL_ERROR_CODES,
  CORRECTNESS_BASIS,
} from './lib/pipeline.js';

export {
  runConfig,
  runMatrix,
  probeEnvironment,
  WARMUP_PROMPT,
} from './lib/run.js';

export {
  SnapshotRetrieval,
  validateSnapshot,
  buildSnapshot,
  readSnapshot,
  writeSnapshot,
} from './lib/snapshot.js';

export {
  createJavaRetrieval,
  captureContext,
} from './lib/retrieval.js';

export {
  aggregateMatrix,
  buildAggregate,
  summarizeItems,
  evaluateGates,
  computeDrift,
  computeAxisDecisions,
  selectConfiguration,
  indexVerdicts,
  percentile,
  mean,
  wilsonInterval,
  MANUAL_VERDICTS,
} from './lib/aggregate.js';

export {
  renderTable,
  buildTableModel,
} from './lib/table.js';

export {
  checkPrivacy,
  collectCommittedFiles,
  normalizeForScan,
} from './lib/privacy.js';
