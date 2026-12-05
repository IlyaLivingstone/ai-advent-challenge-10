import { randomUUID } from 'node:crypto';

import { checkGoalRetention } from '../../dsh-memory-core/src/index.js';

import { ApiError, ScenarioError } from './errors.js';
import {
  computeAggregates,
  computeGates,
  computeScenarioMetrics,
  errorCodesOf,
} from './metrics.js';
import { goldFor, SCENARIO_IDS } from './scenarios.js';
import { cloneConfig, normalizeConfig, requiresLiveLlm } from './state.js';

export const RUN_STATUSES = Object.freeze([
  'starting',
  'awaiting_sessions',
  'running',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);
export const TERMINAL_STATUSES = Object.freeze(['completed', 'failed', 'cancelled', 'interrupted']);
export const RUN_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SESSION_ID_CHARS = 200;
const MAX_ASSISTANT_TEXT_CHARS = 20_000;
const MAX_SOURCES = 20;
const MAX_RAG_CALLS = 20;
const ERROR_CODE = /^[a-z0-9_]{1,64}$/;

export function isTerminal(status) {
  return TERMINAL_STATUSES.includes(status);
}

function assertRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) {
    throw new ApiError(400, 'run_id_invalid', 'runId должен быть UUID');
  }
}

function requireObject(value, code, message) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(400, code, message);
  }
}

function booleanOrNull(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') {
    throw new ApiError(400, 'turn_invalid', `${label} должен быть boolean`);
  }
  return value;
}

function integerOrZero(value, label, max) {
  if (value === undefined || value === null) return 0;
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new ApiError(400, 'turn_invalid', `${label} должен быть целым 0..${max}`);
  }
  return value;
}

function normalizeSources(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ApiError(400, 'turn_invalid', 'sources должен быть массивом');
  }
  if (value.length > MAX_SOURCES) {
    throw new ApiError(400, 'turn_invalid', `sources: больше ${MAX_SOURCES} элементов`);
  }
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ApiError(400, 'turn_invalid', 'sources: элемент должен быть объектом');
    }
    const pick = (field) => {
      const text = entry[field];
      if (typeof text !== 'string' || text.trim().length === 0 || text.length > 400) {
        throw new ApiError(400, 'turn_invalid', `sources.${field} должен быть строкой 1..400`);
      }
      return text;
    };
    return { file: pick('file'), section: pick('section'), chunk_id: pick('chunk_id') };
  });
}

function cloneSources(sources) {
  return (Array.isArray(sources) ? sources : []).map((entry) => ({ ...entry }));
}

function cloneComparison(comparison) {
  if (!comparison || typeof comparison !== 'object') return null;
  const clone = {};
  for (const key of [
    'messageId',
    'rawHitAtTopK',
    'restoredHitAtTopK',
    'rawCoverageAtTopK',
    'restoredCoverageAtTopK',
    'rawMrr',
    'restoredMrr',
  ]) {
    if (comparison[key] !== undefined) clone[key] = comparison[key];
  }
  if (Array.isArray(comparison.rawRequiredRanks)) {
    clone.rawRequiredRanks = [...comparison.rawRequiredRanks];
  }
  if (Array.isArray(comparison.restoredRequiredRanks)) {
    clone.restoredRequiredRanks = [...comparison.restoredRequiredRanks];
  }
  return clone;
}

function cloneRestore(restore) {
  return {
    changed: restore?.changed === true,
    reason: typeof restore?.reason === 'string' ? restore.reason : 'standalone',
    fallback: restore?.fallback === true,
  };
}

/**
 * Owns the single active run. The panel drives visible DSH chat sessions and
 * posts text-free turn flags; the Host records progress, retrieval comparison
 * flags (from `/memory-search`), task-memory counters, gates and the
 * privacy-safe terminal summary. It never stores question/answer text.
 */
export class RunManager {
  constructor(options = {}) {
    if (!options.store) throw new Error('RunManager: store обязателен');
    if (typeof options.loadScenarios !== 'function') {
      throw new Error('RunManager: loadScenarios обязателен');
    }
    if (typeof options.inspectIndexes !== 'function') {
      throw new Error('RunManager: inspectIndexes обязателен');
    }
    if (!options.memoryStore) throw new Error('RunManager: memoryStore обязателен');
    this.store = options.store;
    this.loadScenarios = options.loadScenarios;
    this.inspectIndexes = options.inspectIndexes;
    this.memoryStore = options.memoryStore;
    this.allowLiveLlm = options.allowLiveLlm ?? false;
    this.now = options.now ?? (() => new Date().toISOString());
    this.runIdFactory = options.runIdFactory ?? (() => randomUUID());
    this.persistRuns = options.persistRuns !== false;
    this.recentLimit = Math.max(3, options.recentLimit ?? 5);
    this.activeRun = null;
    this.runs = new Map();
    this.dataset = null;
    this.datasetPromise = null;
    this.pendingStart = false;
  }

  isLiveLlmPermitted() {
    return typeof this.allowLiveLlm === 'function'
      ? Boolean(this.allowLiveLlm())
      : Boolean(this.allowLiveLlm);
  }

  async ensureDataset() {
    if (this.dataset) return this.dataset;
    if (!this.datasetPromise) {
      this.datasetPromise = this.loadScenarios()
        .then((dataset) => {
          this.dataset = dataset;
          return dataset;
        })
        .finally(() => {
          this.datasetPromise = null;
        });
    }
    return this.datasetPromise;
  }

  /** `POST /run`: scenario a|b|both; requires the live-LLM gate (chat is live). */
  async start(body = {}) {
    if (this.pendingStart || this.activeRun) {
      throw new ApiError(409, 'run_active', 'уже идёт run; дождитесь завершения или отмените его');
    }
    this.pendingStart = true;
    try {
      requireObject(body ?? {}, 'config_invalid', 'тело run должно быть JSON-объектом');
      if (!this.isLiveLlmPermitted()) {
        throw new ApiError(
          403,
          'llm_not_permitted',
          'запуск видимого DSH-чата — это live LLM: нужен MEMORY_ALLOW_LIVE_LLM=1',
        );
      }
      const selection = body.scenario ?? 'both';
      if (selection !== 'both' && !SCENARIO_IDS.includes(selection)) {
        throw new ApiError(400, 'config_invalid', 'scenario должен быть a, b или both');
      }
      const base = await this.store.getConfigSafe();
      const config = body.config === undefined
        ? normalizeConfig(base)
        : normalizeConfig({ ...base, ...body.config });
      if (requiresLiveLlm(config) && !this.isLiveLlmPermitted()) {
        throw new ApiError(403, 'llm_not_permitted', 'restoreMode=llm требует MEMORY_ALLOW_LIVE_LLM=1');
      }
      let dataset;
      try {
        dataset = await this.ensureDataset();
      } catch (error) {
        if (error instanceof ScenarioError) throw error;
        throw new ScenarioError('scenarios_unavailable', 'сценарии недоступны', 503);
      }
      const inspected = await this.inspectIndexes();
      if (inspected?.[config.index]?.available !== true) {
        throw new ApiError(
          400,
          'index_unavailable',
          `индекс ${config.index} недоступен: ${inspected?.[config.index]?.reason ?? 'недоступен'}`,
        );
      }
      const ids = selection === 'both' ? [...SCENARIO_IDS] : [selection];
      const scenarios = new Map();
      for (const id of ids) {
        const definition = dataset.byId[id];
        if (!definition) {
          throw new ScenarioError('scenarios_unavailable', `сценарий ${id} недоступен`, 503);
        }
        scenarios.set(id, {
          id,
          definition,
          title: definition.title,
          sessionId: null,
          status: 'awaiting_session',
          items: [],
          goalCheck: null,
          memory: null,
          completed: false,
        });
      }
      const run = {
        runId: this.runIdFactory(),
        status: 'awaiting_sessions',
        startedAt: this.now(),
        finishedAt: null,
        config,
        scenarios,
        scenarioIds: ids,
        progress: {
          totalMessages: ids.reduce((total, id) => total + dataset.byId[id].messageCount, 0),
          completedMessages: 0,
          currentScenario: null,
          currentMessageId: null,
        },
        signals: new Map(),
        // Live-only question/answer/restored/memory detail for the panel. It is
        // never included in summary() and dies with the process.
        details: new Map(),
        errorCodes: [],
        cancelRequested: false,
        finalized: false,
      };
      this.activeRun = run;
      this.runs.set(run.runId, run);
      this.pruneRuns();
      return {
        runId: run.runId,
        status: run.status,
        scenarios: ids.map((id) => ({
          id,
          messageCount: dataset.byId[id].messageCount,
          followupCount: dataset.byId[id].followupCount,
          sessionId: null,
        })),
        config: cloneConfig(config),
      };
    } finally {
      this.pendingStart = false;
    }
  }

  async requireActive(runId) {
    assertRunId(runId);
    if (this.activeRun?.runId === runId) return this.activeRun;
    const recent = this.runs.get(runId);
    if (recent) {
      throw new ApiError(409, 'run_terminal', `run уже завершён (${recent.status})`);
    }
    const summary = await this.store.readRunSummary(runId).catch(() => null);
    if (summary?.runId === runId) {
      throw new ApiError(409, 'run_terminal', `run уже завершён (${summary.status})`);
    }
    throw new ApiError(404, 'run_not_found', `run ${runId} не найден`);
  }

  async bind(runId, body = {}) {
    const run = await this.requireActive(runId);
    requireObject(body, 'turn_invalid', 'тело bind должно быть JSON-объектом');
    const scenarioId = body.scenario;
    const state = run.scenarios.get(scenarioId);
    if (!state) {
      throw new ApiError(400, 'turn_invalid', 'scenario должен входить в run');
    }
    if (typeof body.sessionId !== 'string'
        || body.sessionId.trim().length === 0
        || body.sessionId.length > MAX_SESSION_ID_CHARS) {
      throw new ApiError(400, 'turn_invalid', 'sessionId обязателен');
    }
    const sessionId = body.sessionId;
    if (state.sessionId === sessionId) {
      return { ok: true, schemaVersion: 1, scenario: scenarioId, sessionId, status: run.status };
    }
    if (state.sessionId) {
      throw new ApiError(409, 'session_conflict', `сценарий ${scenarioId} уже привязан к сессии`);
    }
    for (const [id, other] of run.scenarios) {
      if (id !== scenarioId && other.sessionId === sessionId) {
        throw new ApiError(409, 'session_conflict', 'эта сессия уже привязана к другому сценарию');
      }
    }
    state.sessionId = sessionId;
    state.status = 'bound';
    const allBound = [...run.scenarios.values()].every((entry) => entry.sessionId);
    if (allBound) {
      run.status = 'running';
      for (const entry of run.scenarios.values()) entry.status = 'running';
    }
    return { ok: true, schemaVersion: 1, scenario: scenarioId, sessionId, status: run.status };
  }

  expectedMessage(scenarioState) {
    const index = scenarioState.items.length;
    return scenarioState.definition.messages[index] ?? null;
  }

  async turn(runId, body = {}) {
    const run = await this.requireActive(runId);
    requireObject(body, 'turn_invalid', 'тело turn должно быть JSON-объектом');
    const scenarioId = body.scenario;
    const scenarioState = run.scenarios.get(scenarioId);
    if (!scenarioState) {
      throw new ApiError(400, 'turn_invalid', 'scenario должен входить в run');
    }
    if (!scenarioState.sessionId) {
      throw new ApiError(409, 'session_not_bound', `сценарий ${scenarioId} ещё не привязан`);
    }
    if (typeof body.messageId !== 'string' || body.messageId.length === 0) {
      throw new ApiError(400, 'turn_invalid', 'messageId обязателен');
    }
    const messageId = body.messageId;
    if (scenarioState.items.some((item) => item.messageId === messageId)) {
      throw new ApiError(409, 'turn_already_completed', `сообщение ${messageId} уже завершено`);
    }
    const expected = this.expectedMessage(scenarioState);
    if (!expected) {
      throw new ApiError(409, 'turn_out_of_order', `сценарий ${scenarioId} уже завершён`);
    }
    if (expected.id !== messageId) {
      throw new ApiError(
        409,
        'turn_out_of_order',
        `ожидается ${expected.id}, получено ${messageId}`,
      );
    }
    const errorCode = body.errorCode === undefined || body.errorCode === null
      ? null
      : body.errorCode;
    if (errorCode !== null && (typeof errorCode !== 'string' || !ERROR_CODE.test(errorCode))) {
      throw new ApiError(400, 'turn_invalid', 'errorCode должен быть закрытым кодом');
    }
    const assistantText = body.assistantText === undefined || body.assistantText === null
      ? null
      : body.assistantText;
    if (assistantText !== null
        && (typeof assistantText !== 'string' || assistantText.length > MAX_ASSISTANT_TEXT_CHARS)) {
      throw new ApiError(400, 'turn_invalid', `assistantText должен быть строкой до ${MAX_ASSISTANT_TEXT_CHARS} символов`);
    }
    const key = `${scenarioId}:${messageId}`;
    const signals = run.signals.get(key) ?? {};
    const bodyRagCalls = integerOrZero(body.ragCalls, 'ragCalls', MAX_RAG_CALLS);
    const ragCalls = Math.max(bodyRagCalls, Number.isInteger(signals.ragCalls) ? signals.ragCalls : 0);
    const bodySources = normalizeSources(body.sources);
    const sources = bodySources.length > 0 ? bodySources : cloneSources(signals.sources);
    const durationMs = integerOrZero(body.durationMs, 'durationMs', 3_600_000);
    const bodyWeak = booleanOrNull(body.weakContext, 'weakContext');
    const bodyEmpty = booleanOrNull(body.emptyContext, 'emptyContext');
    const weakContext = bodyWeak === null ? signals.weakContext === true : bodyWeak;
    const emptyContext = bodyEmpty === null ? signals.emptyContext === true : bodyEmpty;
    const assistantCitedSource = booleanOrNull(body.assistantCitedSource, 'assistantCitedSource');
    const userSourceKindOk = booleanOrNull(body.userSourceKindOk, 'userSourceKindOk');
    const assistantEventsOk = booleanOrNull(body.assistantEventsOk, 'assistantEventsOk');
    const item = {
      messageId,
      scenario: scenarioId,
      turn: expected.turn,
      kind: expected.kind,
      status: errorCode === null ? 'completed' : 'error',
      followup: expected.followup === true,
      followupIndex: expected.followupIndex,
      ragCalls,
      sourceCount: sources.length,
      sources,
      assistantCitedSource: assistantCitedSource === true,
      weakContext: weakContext === true,
      emptyContext: emptyContext === true,
      restore: cloneRestore(signals.restore),
      comparison: cloneComparison(signals.comparison),
      restoredHitAtTopK: signals.restoredMetrics?.hitAtTopK ?? null,
      restoredCoverageAtTopK: signals.restoredMetrics?.coverageAtTopK ?? null,
      restoredRequiredRanks: Array.isArray(signals.restoredMetrics?.requiredRanks)
        ? [...signals.restoredMetrics.requiredRanks]
        : [],
      durationMs,
      errorCode,
      userSourceKindOk: userSourceKindOk !== false,
      assistantEventsOk: assistantEventsOk !== false,
    };
    scenarioState.items.push(item);
    if (assistantText !== null) {
      const key = `${scenarioId}:${messageId}`;
      run.details.set(key, {
        ...(run.details.get(key) ?? {}),
        scenarioId,
        messageId,
        assistantAnswer: assistantText,
      });
    }
    run.progress.completedMessages += 1;
    run.progress.currentScenario = scenarioId;
    run.progress.currentMessageId = messageId;
    scenarioState.memory = this.memorySummary(scenarioState);
    if (errorCode !== null) {
      run.errorCodes.push({ scenario: scenarioId, messageId, code: errorCode });
      scenarioState.status = 'failed';
      await this.finalize(run, 'failed');
      return { ok: true, schemaVersion: 1, runId, status: run.status, scenario: scenarioId, messageId };
    }
    if (scenarioState.items.length >= scenarioState.definition.messageCount) {
      scenarioState.completed = true;
      scenarioState.status = 'completed';
      scenarioState.goalCheck = run.signals.get(`goal:${scenarioId}`) ?? null;
      const allCompleted = [...run.scenarios.values()].every((entry) => entry.completed);
      if (allCompleted) await this.finalize(run, null);
    }
    return {
      ok: true,
      schemaVersion: 1,
      runId,
      status: run.status,
      scenario: scenarioId,
      messageId,
      completedMessages: run.progress.completedMessages,
      scenarioStatus: scenarioState.status,
    };
  }

  async goalCheck(runId, body = {}) {
    const run = await this.requireActive(runId);
    requireObject(body, 'turn_invalid', 'тело goal-check должно быть JSON-объектом');
    const scenarioState = run.scenarios.get(body.scenario);
    if (!scenarioState) {
      throw new ApiError(400, 'turn_invalid', 'scenario должен входить в run');
    }
    if (!scenarioState.sessionId) {
      throw new ApiError(409, 'session_not_bound', 'сессия сценария ещё не привязана');
    }
    const expected = this.expectedMessage(scenarioState);
    if (!expected || expected.id !== body.messageId || expected.kind !== 'goal_check') {
      throw new ApiError(400, 'turn_invalid', 'goal-check должен относиться к 15-му сообщению');
    }
    if (run.signals.has(`goal:${scenarioState.id}`)) {
      throw new ApiError(409, 'turn_already_completed', 'goal-check уже выполнен');
    }
    if (typeof body.assistantText !== 'string'
        || body.assistantText.trim().length === 0
        || body.assistantText.length > MAX_ASSISTANT_TEXT_CHARS) {
      throw new ApiError(400, 'turn_invalid', 'assistantText обязателен (только в память процесса)');
    }
    const memory = this.memoryStore.get(scenarioState.sessionId);
    const retention = scenarioState.definition.memory.goalRetention;
    const result = checkGoalRetention({
      memory,
      finalAnswer: body.assistantText,
      anchorGroups: retention.requiredAnchorGroups.map((group) => ({
        id: group.id,
        any_of: [...group.anyOf],
      })),
      mustCiteSource: retention.mustCiteSource,
    });
    const record = {
      messageId: expected.id,
      goalRetained: result.goalRetained === true,
      matchedGroups: [...result.matchedGroups],
      missingGroups: [...result.missingGroups],
      citedSource: result.citedSource === true,
    };
    run.signals.set(`goal:${scenarioState.id}`, record);
    scenarioState.goalCheck = record;
    return { ok: true, schemaVersion: 1, ...record };
  }

  /** Called by `/memory-search` for a bound run; stores comparison/flags for the next turn. */
  recordMemorySearch({
    scenarioId,
    messageId,
    comparison,
    weakContext,
    emptyContext,
    restore,
    sources,
    restoredMetrics,
    ragCalls,
    question,
    restoredQuestion,
    structured,
    verification,
  } = {}) {
    const run = this.activeRun;
    if (!run) return false;
    const scenarioState = run.scenarios.get(scenarioId);
    if (!scenarioState || !scenarioState.sessionId) return false;
    const key = `${scenarioId}:${messageId}`;
    const detail = run.details.get(key) ?? {};
    run.details.set(key, {
      ...detail,
      scenarioId,
      messageId,
      ...(typeof question === 'string' ? { question } : {}),
      ...(typeof restoredQuestion === 'string' ? { restoredQuestion } : {}),
      ...(structured && typeof structured === 'object' ? {
        generatedAnswer: structured.answer ?? null,
        clarification: structured.clarification ?? null,
        quotes: Array.isArray(structured.quotes) ? structured.quotes.map((entry) => ({ ...entry })) : [],
      } : {}),
      ...(verification && typeof verification === 'object' ? { verification } : {}),
      ...(Array.isArray(sources) ? { sources: cloneSources(sources) } : {}),
      memory: this.memoryDetails(scenarioState),
    });
    const signals = run.signals.get(key) ?? {};
    signals.comparison = cloneComparison(comparison);
    signals.weakContext = weakContext === true;
    signals.emptyContext = emptyContext === true;
    signals.restore = cloneRestore(restore);
    if (Array.isArray(sources)) signals.sources = cloneSources(sources);
    if (restoredMetrics && typeof restoredMetrics === 'object') {
      signals.restoredMetrics = {
        requiredRanks: Array.isArray(restoredMetrics.requiredRanks)
          ? [...restoredMetrics.requiredRanks]
          : [],
        hitAtTopK: restoredMetrics.hitAtTopK ?? null,
        coverageAtTopK: restoredMetrics.coverageAtTopK ?? null,
        mrr: restoredMetrics.mrr ?? null,
      };
    }
    signals.ragCalls = (signals.ragCalls ?? 0) + (Number.isInteger(ragCalls) ? ragCalls : 1);
    run.signals.set(key, signals);
    scenarioState.memory = this.memorySummary(scenarioState);
    return true;
  }

  memorySummary(scenarioState) {
    if (!scenarioState?.sessionId) return scenarioState?.memory ?? null;
    try {
      return this.memoryStore.summary(scenarioState.sessionId);
    } catch (_) {
      return scenarioState.memory ?? null;
    }
  }

  /** Full memory text for the live panel only; never used by summary(). */
  memoryDetails(scenarioState) {
    if (!scenarioState?.sessionId) {
      return { goal: null, constraints: [], clarified: [] };
    }
    try {
      const memory = this.memoryStore.get(scenarioState.sessionId);
      return {
        goal: typeof memory?.goal?.text === 'string' ? memory.goal.text : null,
        constraints: (memory?.constraints ?? []).map((entry) => entry.text),
        clarified: (memory?.clarified ?? []).map((entry) => entry.text),
      };
    } catch (_) {
      return { goal: null, constraints: [], clarified: [] };
    }
  }

  /** Session binding for the tool path: active run, scenario session, next message. */
  resolveSession(sessionId) {
    const run = this.activeRun;
    if (!run) return null;
    for (const scenarioState of run.scenarios.values()) {
      if (scenarioState.sessionId !== sessionId) continue;
      const message = this.expectedMessage(scenarioState);
      if (!message) return null;
      return {
        run,
        scenarioId: scenarioState.id,
        scenario: scenarioState.definition,
        message,
      };
    }
    return null;
  }

  /** Smoke path: scenarioId + messageId without a chat session. */
  async resolveScenarioMessage(scenarioId, messageId) {
    if (!SCENARIO_IDS.includes(scenarioId)) return null;
    const dataset = await this.ensureDataset();
    const scenario = dataset.byId[scenarioId];
    const message = scenario.byId.get(messageId);
    if (!message) return null;
    return { scenario, message };
  }

  gold(scenario, message, index) {
    return goldFor(scenario, index, message);
  }

  async finalize(run, statusOverride) {
    if (run.finalized) return;
    run.finalized = true;
    const scenarios = [...run.scenarios.values()];
    run.errorCodes = errorCodesOf(scenarios.flatMap((entry) => entry.items));
    const aggregates = computeAggregates(scenarios.map((entry) => ({
      id: entry.id,
      messageCount: entry.definition.messageCount,
      followupTotal: entry.definition.followupCount,
      items: entry.items,
      memory: this.memorySummary(entry),
      goalCheck: entry.goalCheck,
    })));
    const gates = computeGates(scenarios.map((entry) => ({
      id: entry.id,
      messageCount: entry.definition.messageCount,
      followupTotal: entry.definition.followupCount,
      items: entry.items,
      sessionId: entry.sessionId,
      memory: this.memorySummary(entry),
      goalCheck: entry.goalCheck,
    })), { totalMessages: run.progress.totalMessages, errorCodes: run.errorCodes });
    let status = statusOverride;
    if (!status) {
      if (run.errorCodes.length > 0) status = 'failed';
      else status = gates.pass === true ? 'completed' : 'failed';
    }
    run.status = status;
    run.finishedAt = this.now();
    run.progress.currentScenario = null;
    run.progress.currentMessageId = null;
    for (const entry of scenarios) {
      if (isTerminal(status)) entry.status = status;
      else entry.status = entry.completed ? 'completed' : 'failed';
    }
    run.aggregates = aggregates;
    run.gates = gates;
    if (this.activeRun === run) this.activeRun = null;
    this.pruneRuns();
    if (this.persistRuns) {
      const persistence = this.store.writeRunSummary(run.runId, this.summary(run))
        .catch(() => {
          // A disk failure must not turn a completed run into a crash.
        });
      run.persistPromise = persistence;
      await persistence;
    }
  }

  summary(run) {
    const scenarios = [...run.scenarios.values()];
    return {
      schemaVersion: 1,
      runId: run.runId,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      status: run.status,
      config: cloneConfig(run.config),
      progress: {
        totalMessages: run.progress.totalMessages,
        completedMessages: run.progress.completedMessages,
        currentScenario: run.progress.currentScenario,
        currentMessageId: run.progress.currentMessageId,
      },
      scenarios: scenarios.map((entry) => this.scenarioSnapshot(entry)),
      items: scenarios.flatMap((entry) => entry.items.map(publicItem)),
      aggregates: run.aggregates,
      gates: run.gates,
      errorCodes: run.errorCodes.map((entry) => ({ ...entry })),
    };
  }

  scenarioSnapshot(scenarioState, { includeMemoryText = false } = {}) {
    const memory = this.memorySummary(scenarioState);
    return {
      id: scenarioState.id,
      title: scenarioState.title,
      sessionId: scenarioState.sessionId,
      status: scenarioState.status,
      completed: scenarioState.items.length,
      total: scenarioState.definition.messageCount,
      followups: {
        total: scenarioState.definition.followupCount,
        completed: scenarioState.items.filter(
          (item) => item.followup === true && item.status === 'completed',
        ).length,
      },
      metrics: computeScenarioMetrics({
        items: scenarioState.items,
        memory,
        goalCheck: scenarioState.goalCheck,
      }),
      ...(includeMemoryText
        ? { memory: { ...memory, ...this.memoryDetails(scenarioState) } }
        : {}),
      goalCheck: scenarioState.goalCheck
        ? {
          messageId: scenarioState.goalCheck.messageId,
          goalRetained: scenarioState.goalCheck.goalRetained,
          matchedGroups: [...scenarioState.goalCheck.matchedGroups],
          missingGroups: [...scenarioState.goalCheck.missingGroups],
          citedSource: scenarioState.goalCheck.citedSource,
        }
        : null,
    };
  }

  snapshot(run) {
    const scenarios = [...run.scenarios.values()];
    return {
      ok: true,
      schemaVersion: 1,
      runId: run.runId,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      config: cloneConfig(run.config),
      progress: {
        totalMessages: run.progress.totalMessages,
        completedMessages: run.progress.completedMessages,
        currentScenario: run.progress.currentScenario,
        currentMessageId: run.progress.currentMessageId,
      },
      scenarios: scenarios.map((entry) => this.scenarioSnapshot(entry, {
        includeMemoryText: true,
      })),
      items: scenarios.flatMap((entry) => entry.items.map(publicItem)),
      aggregates: run.finalized
        ? run.aggregates
        : computeAggregates(scenarios.map((entry) => ({
          id: entry.id,
          messageCount: entry.definition.messageCount,
          followupTotal: entry.definition.followupCount,
          items: entry.items,
          memory: this.memorySummary(entry),
          goalCheck: entry.goalCheck,
        }))),
      gates: run.finalized ? run.gates : null,
      errors: run.errorCodes.map((entry) => ({ ...entry })),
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
    return summary;
  }

  async getRun(runId) {
    const run = await this.lookupRun(runId);
    if (!run) throw new ApiError(404, 'run_not_found', `run ${runId} не найден`);
    if (run instanceof Object && run.finalized !== undefined) {
      if (run.persistPromise) await run.persistPromise;
      return this.snapshot(run);
    }
    return {
      ok: true,
      schemaVersion: 1,
      runId: run.runId,
      status: isTerminal(run.status) ? run.status : 'interrupted',
      startedAt: run.startedAt ?? null,
      finishedAt: run.finishedAt ?? null,
      config: normalizeConfig(run.config),
      progress: run.progress,
      scenarios: Array.isArray(run.scenarios) ? run.scenarios : [],
      items: Array.isArray(run.items) ? run.items : [],
      aggregates: run.aggregates ?? null,
      gates: run.gates ?? null,
      errors: Array.isArray(run.errorCodes) ? run.errorCodes : [],
    };
  }

  async getItemDetail(runId, messageId) {
    const run = await this.lookupRun(runId);
    if (!run) throw new ApiError(404, 'run_not_found', `run ${runId} не найден`);
    if (!(run.details instanceof Map)) {
      throw new ApiError(
        404,
        'run_detail_unavailable',
        'детали доступны только для run текущего процесса; summary не содержит текста',
      );
    }
    for (const [key, detail] of run.details) {
      if (key.endsWith(`:${messageId}`)) {
        return {
          ok: true,
          schemaVersion: 1,
          runId,
          ...detail,
          sources: Array.isArray(detail.sources)
            ? detail.sources.map((entry) => ({ ...entry }))
            : [],
          quotes: Array.isArray(detail.quotes)
            ? detail.quotes.map((entry) => ({ ...entry }))
            : [],
        };
      }
    }
    throw new ApiError(404, 'run_item_not_found', `элемент ${messageId} не найден в run`);
  }

  async cancel(runId) {
    const run = await this.requireActive(runId);
    if (isTerminal(run.status)) {
      throw new ApiError(409, 'run_terminal', `run уже завершён (${run.status})`);
    }
    run.cancelRequested = true;
    await this.finalize(run, 'cancelled');
    return this.snapshot(run);
  }

  /** Reload/panel-loop loss: keep partial aggregates, never continue prompts. */
  async interrupt(runId) {
    const run = await this.requireActive(runId);
    if (isTerminal(run.status)) {
      throw new ApiError(409, 'run_terminal', `run уже завершён (${run.status})`);
    }
    run.cancelRequested = true;
    await this.finalize(run, 'interrupted');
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
      await this.finalize(run, 'interrupted');
    }
  }
}

function publicItem(item) {
  return {
    messageId: item.messageId,
    scenario: item.scenario,
    turn: item.turn,
    kind: item.kind,
    status: item.status,
    followup: item.followup,
    followupIndex: item.followupIndex,
    ragCalls: item.ragCalls,
    sourceCount: item.sourceCount,
    sources: cloneSources(item.sources),
    assistantCitedSource: item.assistantCitedSource,
    weakContext: item.weakContext,
    emptyContext: item.emptyContext,
    restore: cloneRestore(item.restore),
    comparison: cloneComparison(item.comparison),
    restoredHitAtTopK: item.restoredHitAtTopK ?? null,
    restoredCoverageAtTopK: item.restoredCoverageAtTopK ?? null,
    restoredRequiredRanks: Array.isArray(item.restoredRequiredRanks)
      ? [...item.restoredRequiredRanks]
      : [],
    durationMs: item.durationMs,
    errorCode: item.errorCode,
  };
}
