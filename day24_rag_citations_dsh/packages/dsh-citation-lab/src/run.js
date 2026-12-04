import { randomUUID } from 'node:crypto';

import { ApiError, ConfigError, QuestionsError, RetrievalError, TrapSetError } from './errors.js';
import {
  computeAggregates,
  computeGates,
  errorCodesOf,
  DEFAULT_PLAN,
} from './metrics.js';
import { emptyItem, publicItem } from './pipeline.js';
import { normalizeLlmDiagnostic } from './llm-diagnostics.js';
import { normalizeStructuredDiagnostic } from './structured-diagnostics.js';
import { cloneConfig, normalizeConfig, requiresLiveLlm } from './state.js';
import { TOTAL_ITEMS } from './questions.js';

export const RUN_STATUSES = Object.freeze([
  'starting',
  'running',
  'completed',
  'failed',
  'cancelled',
]);
export const TERMINAL_STATUSES = Object.freeze(['completed', 'failed', 'cancelled']);
export const RUN_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isTerminal(status) {
  return TERMINAL_STATUSES.includes(status);
}

function assertRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) {
    throw new ApiError(400, 'run_id_invalid', 'runId должен быть UUID');
  }
}

function emptyProgress(totalItems = TOTAL_ITEMS) {
  return {
    totalItems,
    completedItems: 0,
    currentQuestionId: null,
    currentKind: null,
  };
}

function cloneProgress(progress) {
  return {
    totalItems: progress.totalItems,
    completedItems: progress.completedItems,
    currentQuestionId: progress.currentQuestionId ?? null,
    currentKind: progress.currentKind ?? null,
  };
}

function cloneService(service) {
  if (!service) return null;
  return {
    index: service.index,
    chunks: service.chunks,
    startedAt: service.startedAt,
  };
}

function cloneDiagnostic(diagnostic) {
  if (!diagnostic || typeof diagnostic !== 'object') return null;
  if (Object.hasOwn(diagnostic, 'stage')
      || Object.hasOwn(diagnostic, 'shape')
      || Object.hasOwn(diagnostic, 'field')) {
    return normalizeStructuredDiagnostic(diagnostic);
  }
  return normalizeLlmDiagnostic(diagnostic);
}

function cloneErrors(errors) {
  return errors.map((entry) => ({
    questionId: entry.questionId,
    kind: entry.kind,
    code: entry.code,
    diagnostic: cloneDiagnostic(entry.diagnostic),
  }));
}

function itemDetail(question, item, privateData) {
  const structured = privateData?.structured ?? null;
  return {
    questionId: item.questionId,
    kind: item.kind,
    question: question.question,
    status: item.status,
    answer: structured?.answer ?? null,
    clarification: structured?.clarification ?? null,
    sources: structured?.sources ?? [],
    quotes: structured?.quotes ?? [],
    errorCode: item.errorCode ?? null,
    durationMs: item.durationMs ?? 0,
  };
}

/**
 * Owns the single active run: sequential 15-item evaluation, monotone progress,
 * cancellation, gates and the privacy-safe terminal summary. It never stores
 * question text, answers, quotes, prompts or chunk text.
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
    if (!options.pipeline) throw new Error('RunManager: pipeline обязателен');
    this.store = options.store;
    this.loadQuestions = options.loadQuestions;
    this.inspectIndexes = options.inspectIndexes;
    this.pipeline = options.pipeline;
    this.allowLiveLlm = options.allowLiveLlm ?? false;
    this.now = options.now ?? (() => new Date().toISOString());
    this.runIdFactory = options.runIdFactory ?? (() => randomUUID());
    this.persistRuns = options.persistRuns !== false;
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
      if (requiresLiveLlm(config) && !this.isLiveLlmPermitted()) {
        throw new ApiError(
          403,
          'llm_not_permitted',
          'generator/judge с LLM требует CITATION_ALLOW_LIVE_LLM=1 и разрешения капитана',
        );
      }

      let dataset;
      try {
        dataset = await this.loadQuestions();
      } catch (error) {
        if (error instanceof QuestionsError || error instanceof TrapSetError) throw error;
        throw new QuestionsError(`набор вопросов недоступен: ${error?.message ?? error}`);
      }

      const inspected = await this.inspectIndexes();
      if (inspected?.[config.index]?.available !== true) {
        const reason = inspected?.[config.index]?.reason ?? 'недоступен';
        throw new ApiError(
          400,
          'index_unavailable',
          `индекс ${config.index} недоступен: ${reason}`,
        );
      }

      const run = {
        runId: this.runIdFactory(),
        status: 'starting',
        startedAt: this.now(),
        finishedAt: null,
        config,
        progress: emptyProgress(TOTAL_ITEMS),
        service: null,
        items: [],
        // Raw question/answer text is kept only in process memory for the
        // panel detail view. It is never written to the run summary or disk.
        details: new Map(),
        aggregates: computeAggregates([], DEFAULT_PLAN),
        gates: null,
        errorCodes: [],
        cancelRequested: false,
        finalized: false,
      };
      this.activeRun = run;
      this.runs.set(run.runId, run);
      this.pruneRuns();
      void this.execute(run, dataset, inspected);
      return {
        runId: run.runId,
        status: 'starting',
        totalItems: run.progress.totalItems,
        config: cloneConfig(run.config),
      };
    } finally {
      this.pendingStart = false;
    }
  }

  async execute(run, dataset, inspected) {
    try {
      if (run.finalized || run.cancelRequested) {
        await this.finalize(run, 'cancelled');
        return;
      }
      await this.pipeline.ensureIndex(run.config);
      if (run.finalized) return;
      if (run.cancelRequested) {
        await this.finalize(run, 'cancelled');
        return;
      }
      run.service = {
        index: run.config.index,
        chunks: inspected?.[run.config.index]?.chunks ?? 0,
        startedAt: this.now(),
      };
      run.status = 'running';

      for (const question of dataset.plan) {
        if (run.finalized || run.cancelRequested) break;
        run.progress.currentQuestionId = question.id;
        run.progress.currentKind = question.kind;
        const { item, private: detail } = await this.pipeline.evaluateQuestion({
          question,
          config: run.config,
          withJudge: true,
        });
        if (run.finalized || run.cancelRequested) break;
        run.items.push(item);
        run.details.set(item.questionId, itemDetail(question, item, detail));
        run.progress.completedItems = run.items.length;
        if (item.status === 'error') {
          run.errorCodes.push({
            questionId: item.questionId,
            kind: item.kind,
            code: item.errorCode,
            diagnostic: item._errorDiagnostic ?? null,
          });
        }
      }

      await this.finalize(run, null);
    } catch (error) {
      if (run.finalized) return;
      const code = error instanceof RetrievalError ? 'service_error' : 'internal';
      this.fillUnprocessedErrors(run, dataset, code);
      run.progress.completedItems = run.items.length;
      await this.finalize(run, null);
    }
  }

  fillUnprocessedErrors(run, dataset, code) {
    const processed = new Set(run.items.map((item) => item.questionId));
    for (const question of dataset.plan) {
      if (processed.has(question.id)) continue;
      const item = emptyItem(question);
      item.status = 'error';
      item.errorCode = code;
      run.items.push(item);
      run.errorCodes.push({
        questionId: question.id,
        kind: question.kind,
        code,
        diagnostic: null,
      });
    }
    run.progress.currentQuestionId = null;
    run.progress.currentKind = null;
  }

  async finalize(run, statusOverride) {
    if (run.finalized) return;
    run.finalized = true;
    const aggregates = computeAggregates(run.items, DEFAULT_PLAN);
    let status = statusOverride;
    if (!status) {
      status = aggregates.evaluated > 0 ? 'completed' : 'failed';
    }
    if (run.cancelRequested) status = 'cancelled';
    run.status = status;
    run.finishedAt = this.now();
    run.progress.currentQuestionId = null;
    run.progress.currentKind = null;
    run.aggregates = aggregates;
    run.gates = computeGates(aggregates, {
      items: run.items,
      totalItems: run.progress.totalItems,
    });
    run.errorCodes = errorCodesOf(run.items);
    if (this.activeRun === run) this.activeRun = null;
    this.pruneRuns();
    if (this.persistRuns) {
      // Publish the promise before awaiting it: GET /run may see the terminal
      // status in the same tick and must not answer before the summary lands.
      const persistence = this.store.writeRunSummary(run.runId, this.summary(run))
        .catch(() => {
          // A disk failure must not turn a completed evaluation into a crash.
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
      items: run.items.map(publicItem),
      aggregates: run.aggregates,
      gates: run.gates,
      errorCodes: cloneErrors(run.errorCodes),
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
      service: cloneService(run.service),
      items: run.items.map(publicItem),
      aggregates: run.finalized
        ? run.aggregates
        : computeAggregates(run.items, DEFAULT_PLAN),
      gates: run.finalized ? run.gates : null,
      errors: cloneErrors(run.errorCodes),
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
    if (!summary || summary.runId !== runId) return null;
    let config;
    try {
      config = normalizeConfig(summary.config);
    } catch (_) {
      return null;
    }
    return {
      runId: summary.runId,
      status: TERMINAL_STATUSES.includes(summary.status) ? summary.status : 'cancelled',
      startedAt: summary.startedAt ?? null,
      finishedAt: summary.finishedAt ?? null,
      config,
      progress: summary.progress ?? emptyProgress(0),
      service: null,
      items: Array.isArray(summary.items) ? summary.items : [],
      aggregates: summary.aggregates ?? computeAggregates([], DEFAULT_PLAN),
      gates: summary.gates ?? null,
      errorCodes: Array.isArray(summary.errorCodes) ? summary.errorCodes : [],
      finalized: true,
      cancelRequested: false,
      restored: true,
    };
  }

  async getRun(runId) {
    const run = await this.lookupRun(runId);
    if (!run) {
      throw new ApiError(404, 'run_not_found', `run ${runId} не найден`);
    }
    if (run.persistPromise) await run.persistPromise;
    return this.snapshot(run);
  }

  /**
   * Ephemeral panel detail. Available only for a run still held in this
   * process; a run restored from the privacy-safe summary has no raw text.
   */
  async getItemDetail(runId, questionId) {
    const run = await this.lookupRun(runId);
    if (!run) {
      throw new ApiError(404, 'run_not_found', `run ${runId} не найден`);
    }
    if (!(run.details instanceof Map)) {
      throw new ApiError(
        404,
        'run_detail_unavailable',
        'детали доступны только для run текущего процесса; сохранённый summary не содержит вопросов и ответов',
      );
    }
    const detail = run.details.get(questionId);
    if (!detail) {
      throw new ApiError(404, 'run_item_not_found', `элемент ${questionId} не найден в run`);
    }
    return {
      ok: true,
      schemaVersion: 1,
      runId,
      ...detail,
      sources: detail.sources.map((entry) => ({ ...entry })),
      quotes: detail.quotes.map((entry) => ({ ...entry })),
    };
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
