import { randomUUID } from 'node:crypto';

import { ApiError, ConfigError, QuestionsError, RetrievalError } from './errors.js';
import {
  emptyAggregate,
  computeWinner,
  mergeAggregates,
  aggregateKey,
} from './aggregate.js';
import {
  cloneConfig,
  normalizeConfig,
} from './state.js';
import { toBatchQuestion } from './questions.js';

export const RUN_STATUSES = Object.freeze([
  'starting',
  'running',
  'completed',
  'failed',
  'cancelled',
]);
export const TERMINAL_STATUSES = Object.freeze(['completed', 'failed', 'cancelled']);
export const ERROR_CODES = Object.freeze([
  'rewrite_failed',
  'rewrite_missing',
  'query_invalid',
  'index_error',
  'service_error',
  'internal',
]);
export const RUN_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_BATCH_QUESTIONS = 5;

export function isTerminal(status) {
  return TERMINAL_STATUSES.includes(status);
}

export function chunkQuestions(questions, size = MAX_BATCH_QUESTIONS) {
  const chunks = [];
  for (let offset = 0; offset < questions.length; offset += size) {
    chunks.push(questions.slice(offset, offset + size));
  }
  return chunks;
}

function assertRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) {
    throw new ApiError(400, 'run_id_invalid', 'runId должен быть UUID');
  }
}

function emptyProgress(totalItems) {
  return {
    totalItems,
    completedItems: 0,
    currentIndex: null,
    currentVariant: null,
  };
}

function createRunState({ runId, config, questionCount, startedAt, rewriteService, indexStrategies }) {
  const totalItems = questionCount * config.variants.length * config.indexes.length;
  const rewriteEnabled = config.variants.includes('vector-rewrite');
  const described = rewriteEnabled && rewriteService?.describe
    ? rewriteService.describe()
    : null;
  return {
    runId,
    status: 'starting',
    startedAt,
    finishedAt: null,
    config,
    totalQuestions: questionCount,
    progress: emptyProgress(totalItems),
    rewrite: {
      enabled: rewriteEnabled,
      provider: described?.provider ?? null,
      model: described?.model ?? null,
      completed: 0,
      failed: 0,
    },
    service: null,
    indexStrategies,
    aggregates: [],
    winner: null,
    errors: [],
    errorKeys: new Set(),
    cancelRequested: false,
    finalized: false,
    processedQuestions: new Set(),
    rewritten: new Map(),
    rewriteFailures: new Set(),
  };
}

function cloneProgress(progress) {
  return {
    totalItems: progress.totalItems,
    completedItems: progress.completedItems,
    currentIndex: progress.currentIndex,
    currentVariant: progress.currentVariant,
  };
}

function cloneErrors(errors) {
  return errors.map((entry) => ({
    question_id: entry.question_id,
    variant: entry.variant,
    index: entry.index,
    code: entry.code,
  }));
}

function cloneWinner(winner) {
  if (!winner) return null;
  return JSON.parse(JSON.stringify(winner));
}

function cloneAggregates(aggregates) {
  return aggregates.map((entry) => ({ ...entry }));
}

function errorKey(entry) {
  // One code per matrix element: the first terminal cause wins, so a later
  // fallback (service_error after rewrite_failed) cannot overwrite it.
  return `${entry.question_id ?? ''}\u0000${entry.variant ?? ''}\u0000${entry.index ?? ''}`;
}

/**
 * Owns the single active run: chunked Java batches, monotone progress, merged
 * aggregates, cancellation, winner selection, and terminal summary persistence.
 * It never stores chunk text, questions, or rewritten queries.
 */
export class RunManager {
  constructor(options = {}) {
    if (!options.store) throw new Error('RunManager: store обязателен');
    if (typeof options.loadQuestions !== 'function') {
      throw new Error('RunManager: loadQuestions обязателен');
    }
    if (typeof options.inspectIndexes !== 'function') {
      throw new Error('RunManager: inspectIndexes обязателен');
    }
    if (!options.retrieval) throw new Error('RunManager: retrieval обязателен');
    this.store = options.store;
    this.loadQuestions = options.loadQuestions;
    this.inspectIndexes = options.inspectIndexes;
    this.retrieval = options.retrieval;
    this.rewrite = options.rewrite ?? null;
    this.allowLiveLlm = options.allowLiveLlm ?? false;
    this.now = options.now ?? (() => new Date().toISOString());
    this.runIdFactory = options.runIdFactory ?? (() => randomUUID());
    this.persistRuns = options.persistRuns !== false;
    this.batchSize = options.batchSize ?? MAX_BATCH_QUESTIONS;
    this.recentLimit = Math.max(3, options.recentLimit ?? 5);
    this.activeRun = null;
    this.runs = new Map();
    this.pendingStart = false;
  }

  isLiveLlmPermitted() {
    return typeof this.allowLiveLlm === 'function'
      ? Boolean(this.allowLiveLlm())
      : Boolean(this.allowLiveLlm);
  }

  async start(configInput) {
    if (this.pendingStart || this.activeRun) {
      throw new ApiError(409, 'run_active', 'уже идёт run; дождитесь завершения или отмените его');
    }
    this.pendingStart = true;
    try {
      const base = await this.store.getConfigSafe();
      let config;
      if (configInput === undefined || configInput === null) {
        config = normalizeConfig(base);
      } else {
        if (typeof configInput !== 'object' || Array.isArray(configInput)) {
          throw new ConfigError('config_invalid', 'config должен быть JSON-объектом');
        }
        config = normalizeConfig({ ...base, ...configInput });
      }
      if (config.rewriteEnabled && !this.isLiveLlmPermitted()) {
        throw new ApiError(
          403,
          'rewrite_not_permitted',
          'query rewrite требует RERANK_ALLOW_LIVE_LLM=1 и разрешения капитана',
        );
      }

      let dataset;
      try {
        dataset = await this.loadQuestions();
      } catch (error) {
        if (error instanceof QuestionsError) throw error;
        throw new QuestionsError(`questions.json недоступен: ${error?.message ?? error}`);
      }

      const inspected = await this.inspectIndexes();
      const unavailable = config.indexes.filter((id) => inspected?.[id]?.available !== true);
      if (unavailable.length > 0) {
        const details = unavailable
          .map((id) => `${id}: ${inspected?.[id]?.reason ?? 'недоступен'}`)
          .join('; ');
        throw new ApiError(400, 'index_unavailable', `индекс недоступен — ${details}`);
      }

      const indexStrategies = {};
      for (const id of config.indexes) {
        indexStrategies[id] = inspected[id].strategy ?? null;
      }
      const run = createRunState({
        runId: this.runIdFactory(),
        config,
        questionCount: dataset.questions.length,
        startedAt: this.now(),
        rewriteService: this.rewrite,
        indexStrategies,
      });
      this.activeRun = run;
      this.runs.set(run.runId, run);
      this.pruneRuns();
      void this.execute(run, dataset);
      return {
        runId: run.runId,
        status: run.status,
        totalItems: run.progress.totalItems,
        config: cloneConfig(run.config),
      };
    } finally {
      this.pendingStart = false;
    }
  }

  async execute(run, dataset) {
    try {
      if (run.cancelRequested || run.finalized) {
        await this.finalize(run, 'cancelled');
        return;
      }
      const service = await this.retrieval.ensure([...run.config.indexes]);
      if (run.finalized) return;
      if (run.cancelRequested) {
        await this.finalize(run, 'cancelled');
        return;
      }
      run.service = {
        indexes: [...run.config.indexes],
        startedAt: service?.startedAt ?? this.now(),
      };
      run.status = 'running';

      if (run.rewrite.enabled) {
        if (!this.rewrite || typeof this.rewrite.rewrite !== 'function') {
          throw new RetrievalError('service_error', 'rewrite service недоступен');
        }
        run.progress.currentVariant = 'vector-rewrite';
        run.progress.currentIndex = null;
        for (const question of dataset.questions) {
          if (run.cancelRequested || run.finalized) break;
          try {
            const result = await this.rewrite.rewrite(question.question);
            if (run.finalized) return;
            run.rewritten.set(question.id, result.query);
            run.rewrite.completed += 1;
            if (result.provider) run.rewrite.provider = result.provider;
            if (result.model) run.rewrite.model = result.model;
          } catch (_) {
            if (run.finalized) return;
            run.rewrite.failed += 1;
            run.rewriteFailures.add(question.id);
            for (const index of run.config.indexes) {
              this.addError(run, {
                question_id: question.id,
                variant: 'vector-rewrite',
                index,
                code: 'rewrite_failed',
              });
            }
          }
        }
      }

      if (run.cancelRequested || run.finalized) {
        await this.finalize(run, 'cancelled');
        return;
      }

      const chunks = chunkQuestions(dataset.questions, this.batchSize);
      for (const chunk of chunks) {
        if (run.cancelRequested || run.finalized) break;
        run.progress.currentIndex = run.config.indexes[0];
        run.progress.currentVariant = run.config.variants[run.config.variants.length - 1];
        const payload = await this.retrieval.batch(this.buildBatchRequest(run, chunk));
        if (run.finalized) return;
        if (run.cancelRequested) break;
        this.absorbBatch(run, payload, chunk);
      }

      if (run.cancelRequested) {
        await this.finalize(run, 'cancelled');
      } else {
        await this.finalize(run, null);
      }
    } catch (error) {
      if (run.finalized) return;
      const code = error?.code === 'service_error' || error instanceof RetrievalError
        ? 'service_error'
        : 'internal';
      this.fillUnprocessedErrors(run, dataset, code);
      run.progress.completedItems = run.progress.totalItems;
      await this.finalize(run, run.cancelRequested ? 'cancelled' : null);
    }
  }

  buildBatchRequest(run, chunk) {
    const rewritten = {};
    if (run.config.variants.includes('vector-rewrite')) {
      for (const question of chunk) {
        const value = run.rewritten.get(question.id);
        if (typeof value === 'string') rewritten[question.id] = value;
      }
    }
    return {
      schema_version: 1,
      questions: chunk.map((question) => toBatchQuestion(question, run.config.indexes)),
      indexes: [...run.config.indexes],
      variants: [...run.config.variants],
      params: {
        candidatePool: run.config.candidatePool,
        preTopK: run.config.preTopK,
        postTopK: run.config.postTopK,
        similarityThreshold: run.config.similarityThreshold,
      },
      rewritten_queries: rewritten,
    };
  }

  absorbBatch(run, payload, chunk) {
    for (const question of chunk) {
      run.processedQuestions.add(question.id);
    }
    for (const item of payload.items) {
      if (!item || typeof item !== 'object') {
        throw new RetrievalError('service_error', 'batch: элемент без объекта');
      }
      if (!run.config.variants.includes(item.variant)
          || !run.config.indexes.includes(item.index)) {
        throw new RetrievalError('service_error', 'batch: элемент вне выбранной матрицы');
      }
      if (item.status === 'error') {
        let code = ERROR_CODES.includes(item.error_code) ? item.error_code : 'internal';
        if (code === 'rewrite_missing' && run.rewriteFailures.has(item.question_id)) {
          code = 'rewrite_failed';
        }
        this.addError(run, {
          question_id: item.question_id,
          variant: item.variant,
          index: item.index,
          code,
        });
      }
    }
    run.aggregates = mergeAggregates([...run.aggregates, ...payload.aggregates]);
    const processed = chunk.length * run.config.variants.length * run.config.indexes.length;
    run.progress.completedItems = Math.min(
      run.progress.totalItems,
      run.progress.completedItems + processed,
    );
  }

  addError(run, entry) {
    const key = errorKey(entry);
    if (run.errorKeys.has(key)) return;
    run.errorKeys.add(key);
    run.errors.push({
      question_id: entry.question_id,
      variant: entry.variant,
      index: entry.index,
      code: entry.code,
    });
  }

  fillUnprocessedErrors(run, dataset, code) {
    for (const question of dataset.questions) {
      if (run.processedQuestions.has(question.id)) continue;
      for (const variant of run.config.variants) {
        for (const index of run.config.indexes) {
          this.addError(run, {
            question_id: question.id,
            variant,
            index,
            code,
          });
        }
      }
    }
  }

  completeAggregates(run) {
    const present = new Map(run.aggregates.map((entry) => [aggregateKey(entry.variant, entry.index), entry]));
    const result = [];
    for (const variant of run.config.variants) {
      for (const index of run.config.indexes) {
        const key = aggregateKey(variant, index);
        const entry = present.get(key);
        if (entry) {
          result.push({ ...entry, planned: run.totalQuestions });
        } else {
          const planned = run.totalQuestions;
          result.push({
            ...emptyAggregate(variant, index, run.indexStrategies?.[index] ?? null, planned),
            errors: planned,
          });
        }
      }
    }
    return result;
  }

  async finalize(run, statusOverride) {
    if (run.finalized) return;
    run.finalized = true;
    const evaluated = run.aggregates.reduce((sum, entry) => sum + entry.evaluated, 0);
    let status = statusOverride;
    if (!status) {
      status = evaluated > 0 ? 'completed' : 'failed';
    }
    if (run.cancelRequested) status = 'cancelled';
    run.status = status;
    run.finishedAt = this.now();
    run.progress.currentIndex = null;
    run.progress.currentVariant = null;
    run.aggregates = this.completeAggregates(run);
    run.winner = evaluated > 0 && status !== 'failed'
      ? computeWinner(run.aggregates, {
        indexes: run.config.indexes,
        variants: run.config.variants,
      })
      : null;
    if (this.activeRun === run) this.activeRun = null;
    this.pruneRuns();
    if (this.persistRuns) {
      // Publish the promise before awaiting it: GET /run may see the terminal
      // status in the same tick and must not answer before the summary lands.
      const persistence = this.store.writeRunSummary(run.runId, this.summary(run))
        .catch(() => {
          // A disk failure must not turn a completed matrix into a crash.
        });
      run.persistPromise = persistence;
      await persistence;
    }
  }

  summary(run) {
    return {
      schemaVersion: 1,
      runId: run.runId,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      status: run.status,
      config: cloneConfig(run.config),
      progress: cloneProgress(run.progress),
      aggregates: cloneAggregates(run.aggregates),
      winner: cloneWinner(run.winner),
      rewrite: {
        enabled: run.rewrite.enabled,
        provider: run.rewrite.provider,
        model: run.rewrite.model,
        completed: run.rewrite.completed,
        failed: run.rewrite.failed,
      },
      errorCodes: cloneErrors(run.errors),
    };
  }

  snapshot(run) {
    return {
      ok: true,
      schemaVersion: 1,
      runId: run.runId,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      config: cloneConfig(run.config),
      progress: cloneProgress(run.progress),
      rewrite: {
        enabled: run.rewrite.enabled,
        provider: run.rewrite.provider,
        model: run.rewrite.model,
        completed: run.rewrite.completed,
        failed: run.rewrite.failed,
      },
      service: run.service
        ? { indexes: [...run.service.indexes], startedAt: run.service.startedAt }
        : null,
      aggregates: cloneAggregates(run.aggregates),
      winner: cloneWinner(run.winner),
      errors: cloneErrors(run.errors),
    };
  }

  async lookupRun(runId) {
    assertRunId(runId);
    const memory = this.runs.get(runId);
    if (memory) return memory;
    let summary;
    try {
      summary = await this.store.readRunSummary(runId);
    } catch (_) {
      return null;
    }
    if (!summary) return null;
    let config;
    try {
      config = normalizeConfig(summary.config);
    } catch (_) {
      return null;
    }
    const perItem = config.variants.length * config.indexes.length;
    const totalItems = Number.isInteger(summary.progress?.totalItems)
      ? summary.progress.totalItems
      : 0;
    return {
      runId: summary.runId,
      status: TERMINAL_STATUSES.includes(summary.status) ? summary.status : 'cancelled',
      startedAt: summary.startedAt,
      finishedAt: summary.finishedAt,
      config,
      totalQuestions: perItem > 0 ? Math.round(totalItems / perItem) : 0,
      progress: summary.progress ?? emptyProgress(0),
      rewrite: summary.rewrite
        ?? { enabled: false, provider: null, model: null, completed: 0, failed: 0 },
      service: summary.service ?? null,
      aggregates: Array.isArray(summary.aggregates) ? summary.aggregates : [],
      winner: summary.winner ?? null,
      errors: Array.isArray(summary.errorCodes) ? summary.errorCodes : [],
      finalized: true,
      cancelRequested: false,
    };
  }

  async getRun(runId) {
    const run = await this.lookupRun(runId);
    if (!run) {
      throw new ApiError(404, 'run_not_found', `run ${runId} не найден`);
    }
    if (run.persistPromise) {
      await run.persistPromise;
    }
    return this.snapshot(run);
  }

  async cancel(runId) {
    const run = await this.lookupRun(runId);
    if (!run) {
      throw new ApiError(404, 'run_not_found', `run ${runId} не найден`);
    }
    if (isTerminal(run.status)) {
      throw new ApiError(409, 'run_terminal', `run уже завершён (${run.status})`);
    }
    run.cancelRequested = true;
    await this.finalize(run, 'cancelled');
    return this.snapshot(run);
  }

  pruneRuns() {
    const terminal = [...this.runs.values()].filter((run) => run.finalized);
    let excess = terminal.length - this.recentLimit;
    if (excess <= 0) return;
    for (const run of terminal) {
      if (excess <= 0) break;
      if (run === this.activeRun) continue;
      if (this.runs.delete(run.runId)) excess -= 1;
    }
  }

  async shutdown() {
    const run = this.activeRun;
    if (run && !run.finalized) {
      run.cancelRequested = true;
      await this.finalize(run, 'cancelled');
    }
  }
}
