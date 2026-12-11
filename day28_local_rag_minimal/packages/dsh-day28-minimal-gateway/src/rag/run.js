import { randomUUID } from 'node:crypto';

import {
  ApiError,
  ConfigError,
  QuestionsError,
  RetrievalError,
  TrapSetError,
} from './errors.js';
import {
  computeAggregates,
  computeComparison,
  computeGates,
  computeVariants,
  errorCodesOf,
  planForScenario,
} from './metrics.js';
import { emptyItem, publicItem } from './pipeline.js';
import { normalizeAnyDiagnostic } from './errors.js';
import {
  cloneConfig,
  CONTEXT_STRATEGIES,
  normalizeConfig,
  SCENARIOS,
} from './state.js';
import { CONTROL_COUNT, TRAP_COUNT } from './questions.js';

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

function emptyProgress(totalItems) {
  return {
    totalItems,
    completedItems: 0,
    currentItemId: null,
    currentQuestionId: null,
    phase: 'starting',
  };
}

function cloneProgress(progress) {
  return {
    totalItems: progress.totalItems,
    completedItems: progress.completedItems,
    currentItemId: progress.currentItemId ?? null,
    currentQuestionId: progress.currentQuestionId ?? null,
    phase: progress.phase ?? 'running',
  };
}

/** Build the ordered item plan for one scenario (contract §8.1). */
export function buildScenarioPlan(dataset, scenario) {
  switch (scenario) {
    case 'local-control':
      return dataset.control.map((question) => ({
        question,
        strategy: 'full',
        mode: 'local',
        itemId: question.id,
      }));
    case 'local-traps':
      return dataset.trap.map((question) => ({
        question,
        strategy: 'full',
        mode: 'local',
        itemId: question.id,
      }));
    case 'cloud':
      return [...dataset.control, ...dataset.trap].map((question) => ({
        question,
        strategy: 'full',
        mode: 'cloud',
        itemId: question.id,
      }));
    case 'context-variants': {
      const plan = [];
      for (const strategy of CONTEXT_STRATEGIES) {
        for (const question of dataset.control) {
          plan.push({
            question,
            strategy,
            mode: 'local',
            itemId: `${strategy}:${question.id}`,
          });
        }
      }
      return plan;
    }
    default:
      throw new ApiError(400, 'scenario_invalid', `неизвестный сценарий: ${String(scenario)}`);
  }
}

function itemSummary(item) {
  return {
    runId: null,
    itemId: item.itemId,
    questionId: item.questionId,
    kind: item.kind,
    strategy: item.strategy,
    status: item.status,
    formatOk: item.formatOk,
    retryCount: item.retryCount,
    promptTokens: item.promptTokens,
    budgetFits: item.budgetFits,
    durationMs: item.durationMs,
  };
}

function sourceLines(entry, chunkMeta) {
  const meta = chunkMeta?.get(entry.chunk_id) ?? null;
  return {
    source: entry.source ?? meta?.file ?? '',
    file: meta?.file ?? entry.source ?? '',
    section: entry.section ?? meta?.section ?? '',
    chunk_id: entry.chunk_id,
    lines: meta?.lines ?? null,
  };
}

export function itemDetail(question, item, privateData) {
  const structured = privateData?.structured ?? null;
  const chunkMeta = privateData?.chunkMeta ?? new Map();
  return {
    itemId: item.itemId,
    questionId: item.questionId,
    kind: item.kind,
    strategy: item.strategy,
    question: question.question,
    expectedStatus: question.expectedStatus ?? null,
    expectedAnswer: question.kind === 'control' ? (question.expectedAnswer ?? null) : null,
    requiredFacts: question.kind === 'control' ? [...(question.requiredFacts ?? [])] : [],
    status: item.status,
    answer: structured?.answer ?? null,
    clarification: structured?.clarification ?? null,
    sources: (structured?.sources ?? []).map((entry) => sourceLines(entry, chunkMeta)),
    quotes: (structured?.quotes ?? []).map((entry) => ({ ...entry })),
    errorCode: item.errorCode ?? null,
    durationMs: item.durationMs ?? 0,
  };
}

function cloneDiagnostic(diagnostic) {
  return normalizeAnyDiagnostic(diagnostic);
}

function cloneErrors(errors) {
  return errors.map((entry) => ({
    itemId: entry.itemId,
    questionId: entry.questionId,
    kind: entry.kind,
    code: entry.code,
    diagnostic: cloneDiagnostic(entry.diagnostic),
  }));
}

function cloneAggregates(aggregates) {
  return JSON.parse(JSON.stringify(aggregates));
}

/**
 * Owns the single active Day 28 run: sequential scenario evaluation, progress,
 * cancellation, gates, variants/comparison and the privacy-safe terminal
 * summary. It never stores question text, answers, quotes, prompts or chunk
 * text; private detail lives in an in-memory Map only.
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
    if (typeof options.inspectOllama !== 'function') {
      throw new Error('RunManager: inspectOllama обязателен');
    }
    if (!options.pipeline) throw new Error('RunManager: pipeline обязателен');
    this.store = options.store;
    this.loadQuestions = options.loadQuestions;
    this.inspectIndexes = options.inspectIndexes;
    this.inspectOllama = options.inspectOllama;
    this.pipeline = options.pipeline;
    this.allowCloud = options.allowCloud ?? (() => false);
    this.emit = options.emit ?? (() => {});
    this.now = options.now ?? (() => new Date().toISOString());
    this.runIdFactory = options.runIdFactory ?? (() => randomUUID());
    this.persistRuns = options.persistRuns !== false;
    this.recentLimit = Math.max(3, options.recentLimit ?? 5);
    this.activeRun = null;
    this.runs = new Map();
    this.pendingStart = false;
  }

  isCloudPermitted() {
    return typeof this.allowCloud === 'function'
      ? Boolean(this.allowCloud())
      : Boolean(this.allowCloud);
  }

  async start(body) {
    if (this.pendingStart || this.activeRun) {
      throw new ApiError(409, 'run_active', 'уже идёт run; дождитесь завершения или отмените его');
    }
    this.pendingStart = true;
    try {
      if (body !== undefined && body !== null
          && (typeof body !== 'object' || Array.isArray(body))) {
        throw new ApiError(400, 'scenario_invalid', 'тело run должно быть JSON-объектом');
      }
      const scenario = body?.scenario;
      if (!SCENARIOS.includes(scenario)) {
        throw new ApiError(400, 'scenario_invalid', `неизвестный сценарий: ${String(scenario)}`);
      }
      const base = await this.store.getConfigSafe();
      let config;
      if (body?.config === undefined || body?.config === null) {
        config = normalizeConfig(base);
      } else {
        if (typeof body.config !== 'object' || Array.isArray(body.config)) {
          throw new ConfigError('config_invalid', 'config должен быть JSON-объектом');
        }
        config = normalizeConfig({ ...base, ...body.config });
      }

      if (scenario === 'context-variants' && config.index !== 's1') {
        throw new ConfigError(
          'config_invalid',
          'context-variants выполняется только на headline-индексе s1',
        );
      }

      if (scenario === 'cloud' && !this.isCloudPermitted()) {
        throw new ApiError(
          403,
          'cloud_not_permitted',
          'cloud baseline требует DAY28_ALLOW_CLOUD=1 и явного запуска cloud',
        );
      }

      let dataset;
      try {
        dataset = await this.loadQuestions();
      } catch (error) {
        if (error instanceof QuestionsError || error instanceof TrapSetError) throw error;
        throw new QuestionsError(`набор вопросов недоступен: ${error?.message ?? error}`);
      }
      if (scenario === 'local-traps' && dataset.trap.length !== TRAP_COUNT) {
        throw new TrapSetError('trap_set_invalid', `нужно ровно ${TRAP_COUNT} trap-вопросов`);
      }
      if ((scenario === 'local-control' || scenario === 'context-variants')
          && dataset.control.length !== CONTROL_COUNT) {
        throw new QuestionsError(`нужно ровно ${CONTROL_COUNT} control-вопросов`);
      }

      const inspected = await this.inspectIndexes();
      if (inspected?.[config.index]?.available !== true) {
        throw new ApiError(
          400,
          'index_unavailable',
          `индекс ${config.index} недоступен: ${inspected?.[config.index]?.reason ?? 'недоступен'}`,
        );
      }

      if (scenario !== 'cloud') {
        const ollama = await this.inspectOllama();
        if (!ollama.available) {
          throw new ApiError(503, 'ollama_unavailable', 'Ollama недоступна на loopback');
        }
        if (!ollama.modelPresent) {
          throw new ApiError(503, 'model_missing', 'модель qwen3.5:4b не найдена; pull не выполняется');
        }
      } else if (this.pipeline.generators.cloud?.available === false) {
        throw new ApiError(503, 'cloud_unavailable', 'облачный LLM provider недоступен');
      }

      const plan = buildScenarioPlan(dataset, scenario);
      const counts = planForScenario(scenario);
      const run = {
        runId: this.runIdFactory(),
        scenario,
        status: 'starting',
        startedAt: this.now(),
        finishedAt: null,
        config,
        plan,
        progress: emptyProgress(plan.length),
        service: null,
        items: [],
        details: new Map(),
        aggregates: computeAggregates([], counts),
        gates: null,
        comparison: null,
        variants: null,
        errorCodes: [],
        cancelRequested: false,
        finalized: false,
        finalizing: false,
      };
      this.activeRun = run;
      this.runs.set(run.runId, run);
      this.pruneRuns();
      this.emit('run-start', {
        runId: run.runId,
        scenario,
        totalItems: plan.length,
        config: cloneConfig(config),
      });
      void this.execute(run, inspected);
      return {
        runId: run.runId,
        scenario,
        status: 'starting',
        totalItems: plan.length,
        config: cloneConfig(run.config),
      };
    } finally {
      this.pendingStart = false;
    }
  }

  async execute(run, inspected) {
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
      run.progress.phase = 'running';

      for (const step of run.plan) {
        if (run.finalized || run.cancelRequested) break;
        run.progress.currentItemId = step.itemId;
        run.progress.currentQuestionId = step.question.id;
        // Transient UI event only: the current question is visible while a
        // slow local generation is running. It never enters run summaries or
        // reports; completed answers remain available through in-memory detail.
        this.emit('item-start', {
          runId: run.runId,
          scenario: run.scenario,
          itemId: step.itemId,
          questionId: step.question.id,
          kind: step.question.kind,
          strategy: step.strategy,
          question: step.question.question,
          completed: run.progress.completedItems,
          total: run.progress.totalItems,
        });
        const { item, private: detail } = await this.pipeline.evaluateQuestion({
          question: step.question,
          config: run.config,
          scenario: run.scenario,
          strategy: step.strategy,
          mode: step.mode,
        });
        if (run.finalized || run.cancelRequested) break;
        run.items.push(item);
        run.details.set(item.itemId, itemDetail(step.question, item, detail));
        run.progress.completedItems = run.items.length;
        if (item.status === 'error') {
          run.errorCodes.push({
            itemId: item.itemId,
            questionId: item.questionId,
            kind: item.kind,
            code: item.errorCode,
            diagnostic: item._errorDiagnostic ?? null,
          });
        }
        const summary = { ...itemSummary(item), runId: run.runId };
        this.emit('item', summary);
        this.emit('progress', {
          runId: run.runId,
          completed: run.progress.completedItems,
          total: run.progress.totalItems,
          currentItemId: run.progress.currentItemId,
          phase: run.progress.phase,
        });
      }

      await this.finalize(run, null);
    } catch (error) {
      if (run.finalized) return;
      console.error('[day28-minimal] run execute failed:', error?.name ?? 'Error', error?.message ?? '');
      const code = error instanceof RetrievalError ? 'service_error' : 'internal';
      this.fillUnprocessedErrors(run, code);
      await this.finalize(run, null);
    }
  }

  fillUnprocessedErrors(run, code) {
    const processed = new Set(run.items.map((item) => item.itemId));
    for (const step of run.plan) {
      if (processed.has(step.itemId)) continue;
      const item = emptyItem({
        question: step.question,
        scenario: run.scenario,
        strategy: step.strategy,
      });
      item.itemId = step.itemId;
      item.status = 'error';
      item.errorCode = code;
      run.items.push(item);
      run.errorCodes.push({
        itemId: step.itemId,
        questionId: step.question.id,
        kind: step.question.kind,
        code,
        diagnostic: null,
      });
    }
    run.progress.currentItemId = null;
    run.progress.currentQuestionId = null;
  }

  async latestItems(scenario) {
    let latest = null;
    for (const run of this.runs.values()) {
      if (run.scenario !== scenario || !run.finalized) continue;
      if (!latest || String(run.startedAt) > String(latest.startedAt)) latest = run;
    }
    if (latest) return { runId: latest.runId, items: latest.items, status: latest.status };
    const summaries = await this.store.listRunSummaries();
    const candidates = summaries
      .filter((summary) => summary.scenario === scenario)
      .sort((left, right) => String(right.startedAt ?? '').localeCompare(String(left.startedAt ?? '')));
    if (candidates.length === 0) return { runId: null, items: [], status: null };
    const summary = candidates[0];
    return {
      runId: summary.runId ?? null,
      items: Array.isArray(summary.items) ? summary.items : [],
      status: summary.status ?? null,
    };
  }

  async finalize(run, statusOverride) {
    if (run.finalized || run.finalizing) return;
    run.finalizing = true;
    try {
    const counts = planForScenario(run.scenario);
    const aggregates = computeAggregates(run.items, counts);
    let status = statusOverride;
    if (!status) status = aggregates.evaluated > 0 ? 'completed' : 'failed';
    if (run.cancelRequested) status = 'cancelled';
    run.status = status;
    run.finishedAt = this.now();
    run.progress.currentItemId = null;
    run.progress.currentQuestionId = null;
    run.progress.phase = status === 'cancelled'
      ? 'cancelled'
      : (status === 'failed' ? 'failed' : 'completed');
    run.aggregates = aggregates;
    run.gates = computeGates(run.scenario, aggregates, run.items);
    run.errorCodes = errorCodesOf(run.items);

    if (run.scenario === 'context-variants') {
      run.variants = computeVariants(run.items);
      run.aggregates.byStrategy = run.variants.strategies;
      run.aggregates.baselineStrategy = 'full';
    }
    if (run.scenario === 'cloud') {
      const localControl = await this.latestItems('local-control');
      const localTraps = await this.latestItems('local-traps');
      run.comparison = computeComparison({
        localControl: localControl.items,
        localTraps: localTraps.items,
        cloudItems: run.items,
      });
      run.comparison.localControlRunId = localControl.runId;
      run.comparison.localTrapsRunId = localTraps.runId;
    }

    if (this.activeRun === run) this.activeRun = null;
    this.pruneRuns();
    if (this.persistRuns) {
      const persistence = this.store.writeRunSummary(run.runId, this.summary(run))
        .catch(() => {
          // A disk failure must not turn a completed evaluation into a crash.
        });
      run.persistPromise = persistence;
      await persistence;
    }
    this.emit('run-complete', {
      runId: run.runId,
      status: run.status,
      gates: run.gates,
      aggregates: cloneAggregates(run.aggregates),
      comparison: run.comparison,
      variants: run.variants,
    });
    } finally {
      run.finalizing = false;
      run.finalized = true;
    }
  }

  summary(run) {
    return {
      schemaVersion: 1,
      runId: run.runId,
      scenario: run.scenario,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      status: run.status,
      config: cloneConfig(run.config),
      progress: cloneProgress(run.progress),
      items: run.items.map(publicItem),
      aggregates: cloneAggregates(run.aggregates),
      gates: run.gates,
      comparison: run.comparison,
      variants: run.variants,
      errorCodes: cloneErrors(run.errorCodes),
    };
  }

  snapshot(run) {
    return {
      ok: true,
      schemaVersion: 1,
      runId: run.runId,
      scenario: run.scenario,
      status: run.finalizing && !run.finalized ? 'running' : run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      config: cloneConfig(run.config),
      progress: cloneProgress(run.progress),
      service: run.service ? { ...run.service } : null,
      items: run.items.map(publicItem),
      aggregates: run.finalized
        ? cloneAggregates(run.aggregates)
        : cloneAggregates(computeAggregates(run.items, planForScenario(run.scenario))),
      gates: run.finalized ? run.gates : null,
      comparison: run.comparison,
      variants: run.variants,
      errors: cloneErrors(run.errorCodes),
    };
  }

  recentSummary(run) {
    return {
      runId: run.runId,
      scenario: run.scenario,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      progress: cloneProgress(run.progress),
      config: cloneConfig(run.config),
      aggregates: cloneAggregates(run.aggregates),
      gates: run.gates,
    };
  }

  async listRuns() {
    const memory = [...this.runs.values()]
      .sort((left, right) => String(right.startedAt).localeCompare(String(left.startedAt)))
      .map((run) => this.recentSummary(run));
    const seen = new Set(memory.map((entry) => entry.runId));
    const summaries = await this.store.listRunSummaries();
    for (const summary of summaries) {
      if (seen.has(summary.runId)) continue;
      memory.push({
        runId: summary.runId,
        scenario: summary.scenario ?? null,
        status: summary.status ?? null,
        startedAt: summary.startedAt ?? null,
        finishedAt: summary.finishedAt ?? null,
        progress: summary.progress ?? null,
        config: summary.config ?? null,
        aggregates: summary.aggregates ?? null,
        gates: summary.gates ?? null,
      });
    }
    return memory.slice(0, 10);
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
      scenario: summary.scenario ?? null,
      status: TERMINAL_STATUSES.includes(summary.status) ? summary.status : 'cancelled',
      startedAt: summary.startedAt ?? null,
      finishedAt: summary.finishedAt ?? null,
      config,
      progress: summary.progress ?? emptyProgress(0),
      service: null,
      items: Array.isArray(summary.items) ? summary.items : [],
      aggregates: summary.aggregates ?? computeAggregates([], planForScenario(summary.scenario)),
      gates: summary.gates ?? null,
      comparison: summary.comparison ?? null,
      variants: summary.variants ?? null,
      errorCodes: Array.isArray(summary.errorCodes) ? summary.errorCodes : [],
      finalized: true,
      cancelRequested: false,
      restored: true,
    };
  }

  async getRun(runId) {
    const run = await this.lookupRun(runId);
    if (!run) throw new ApiError(404, 'run_not_found', `run ${runId} не найден`);
    if (run.persistPromise) await run.persistPromise;
    return this.snapshot(run);
  }

  /**
   * Ephemeral panel detail. Available only for a run still held in this
   * process; a run restored from the privacy-safe summary has no raw text.
   */
  async getItemDetail(runId, itemId) {
    const run = await this.lookupRun(runId);
    if (!run) throw new ApiError(404, 'run_not_found', `run ${runId} не найден`);
    if (!(run.details instanceof Map)) {
      throw new ApiError(
        404,
        'run_detail_unavailable',
        'детали доступны только для run текущего процесса; сохранённый summary не содержит вопросов и ответов',
      );
    }
    const detail = run.details.get(itemId);
    if (!detail) {
      throw new ApiError(404, 'not_found', `элемент ${itemId} не найден в run`);
    }
    return { ok: true, schemaVersion: 1, runId, ...detail };
  }

  async cancel(runId) {
    const run = await this.lookupRun(runId);
    if (!run) throw new ApiError(404, 'run_not_found', `run ${runId} не найден`);
    if (isTerminal(run.status)) {
      throw new ApiError(409, 'run_terminal', `run уже завершён (${run.status})`);
    }
    run.cancelRequested = true;
    run.progress.phase = 'cancelling';
    if (run === this.activeRun && run.status === 'starting') {
      await this.finalize(run, 'cancelled');
    }
    return this.snapshot(run);
  }

  async clear() {
    if (this.activeRun) {
      throw new ApiError(409, 'run_active', 'нельзя очистить, пока идёт run');
    }
    for (const [runId, run] of this.runs.entries()) {
      if (run.finalized) this.runs.delete(runId);
    }
    const removed = await this.store.clearRunSummaries();
    return { runs: this.runs.size, summaries: removed };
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
