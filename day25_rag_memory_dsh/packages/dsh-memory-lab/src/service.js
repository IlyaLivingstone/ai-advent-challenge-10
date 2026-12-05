import {
  MemoryStore,
  MemoryUpdater,
  RestoreService,
} from '../../dsh-memory-core/src/index.js';

import { ApiError, ConfigError, RetrievalError, ScenarioError } from './errors.js';
import { inspectIndexes as defaultInspectIndexes, publicIndexes } from './indexes.js';
import { createMemorySearch } from './memory-search.js';
import { createGenerators } from './generation.js';
import {
  CHAT_QUERY_MODES,
  cloneConfig,
  GENERATOR_MODES,
  INDEX_IDS,
  MemoryLabStore,
  mergeConfig,
  RESTORE_MODES,
  requiresLiveLlm,
} from './state.js';
import { RunManager } from './run.js';
import {
  loadScenarios,
  publicScenarioSummary,
  publicScenarios,
} from './scenarios.js';

/**
 * Host-facing facade: one place that composes config, scenario metadata, index
 * availability, the warm Java retrieval service, restore/task memory and the
 * run manager. The HTTP layer only performs routing and JSON framing.
 */
export function createHostService(options = {}) {
  if (typeof options.home !== 'string' || options.home.length === 0) {
    throw new Error('createHostService: DSH_HOME обязателен');
  }
  const now = options.now ?? (() => new Date().toISOString());
  const nowMs = options.nowMs ?? (() => Date.now());
  const home = options.home;
  const projectRoot = options.projectRoot ?? process.cwd();
  const store = options.store ?? new MemoryLabStore(home, now);
  const scenarioFiles = options.scenarioFiles ?? {};
  const loadScenarioSet = options.loadScenarios
    ?? (() => loadScenarios({ scenarioFiles }));
  const inspectIndexes = options.inspectIndexes
    ?? (() => defaultInspectIndexes({
      indexDirs: options.indexDirs ?? {},
      modelPath: options.modelPath ?? null,
    }));
  const retrieval = options.retrieval;
  if (!retrieval) {
    throw new Error('createHostService: retrieval обязателен');
  }
  const memoryStore = options.memoryStore ?? new MemoryStore({ now });
  const restoreService = options.restoreService ?? new RestoreService({
    llm: options.llm ?? null,
    allowLiveLlm: Boolean(options.allowLiveLlm),
    provider: options.llmProvider,
    model: options.llmModel,
  });
  const memoryUpdater = options.memoryUpdater ?? new MemoryUpdater({
    llm: options.llm ?? null,
    allowLiveLlm: Boolean(options.allowLiveLlm),
    provider: options.llmProvider,
    model: options.llmModel,
  });
  const isLiveLlmPermitted = typeof options.allowLiveLlm === 'function'
    ? options.allowLiveLlm
    : () => Boolean(options.allowLiveLlm);

  const runManager = options.runManager ?? new RunManager({
    store,
    loadScenarios: loadScenarioSet,
    inspectIndexes,
    memoryStore,
    allowLiveLlm: isLiveLlmPermitted,
    now,
    persistRuns: options.persistRuns,
  });
  const memorySearch = options.memorySearch ?? createMemorySearch({
    store,
    runManager,
    retrieval,
    generators: options.generators ?? createGenerators(options.llm ?? null),
    memoryStore,
    restoreService,
    memoryUpdater,
    inspectIndexes,
    allowLiveLlm: isLiveLlmPermitted,
    nowMs,
  });

  const startedAt = now();
  const warmup = {
    state: 'idle',
    indexes: [],
    startedAt: null,
    finishedAt: null,
    error: null,
  };
  let warmupPromise = null;

  function requireLivePermission() {
    if (!isLiveLlmPermitted()) {
      throw new ApiError(
        403,
        'llm_not_permitted',
        'LLM-режим требует MEMORY_ALLOW_LIVE_LLM=1 и разрешения капитана',
      );
    }
  }

  async function assertIndexAvailable(config) {
    const inspected = await inspectIndexes();
    if (inspected?.[config.index]?.available !== true) {
      throw new ApiError(
        400,
        'index_unavailable',
        `индекс ${config.index} недоступен: ${inspected?.[config.index]?.reason ?? 'недоступен'}`,
      );
    }
    return inspected;
  }

  async function scenarioSummary() {
    try {
      const dataset = await runManager.ensureDataset();
      return publicScenarioSummary(dataset);
    } catch (_) {
      return { total: 0 };
    }
  }

  return {
    startedAt,
    store,
    runManager,
    memoryStore,
    restoreService,
    memoryUpdater,

    /** Warm the Java service for the currently available indexes; never blocks boot. */
    async warmupNow() {
      if (warmupPromise) return warmupPromise;
      warmupPromise = (async () => {
        warmup.state = 'starting';
        warmup.startedAt = now();
        warmup.finishedAt = null;
        warmup.error = null;
        try {
          const inspected = await inspectIndexes();
          const available = INDEX_IDS.filter((id) => inspected?.[id]?.available === true);
          warmup.indexes = [...available];
          if (available.length === 0) {
            warmup.state = 'unavailable';
            warmup.error = 'нет доступного индекса';
            return { ...warmup };
          }
          await retrieval.ensure(available);
          warmup.state = 'ready';
          return { ...warmup };
        } catch (error) {
          warmup.state = 'failed';
          warmup.error = error instanceof RetrievalError
            ? 'retrieval-сервис не стартовал'
            : 'ошибка прогрева индекса';
          return { ...warmup };
        } finally {
          warmup.finishedAt = now();
          warmupPromise = null;
        }
      })();
      return warmupPromise;
    },

    async status() {
      const config = await store.getConfigSafe();
      let inspected = null;
      try {
        inspected = await inspectIndexes();
      } catch (_) {
        inspected = null;
      }
      const described = typeof retrieval.describe === 'function' ? retrieval.describe() : null;
      return {
        ok: true,
        app: 'dsh-memory-lab',
        schemaVersion: 1,
        startedAt,
        dshHome: home,
        workspace: projectRoot,
        config: cloneConfig(config),
        scenarios: await scenarioSummary(),
        indexes: publicIndexes(inspected),
        service: {
          state: warmup.state,
          indexes: described?.indexes ?? warmup.indexes,
          startedAt: described?.startedAt ?? warmup.startedAt,
          finishedAt: warmup.finishedAt,
          error: warmup.error,
        },
        capabilities: {
          retrieval: true,
          visibleChatSessions: true,
          restoreModes: [...RESTORE_MODES],
          chatQueryModes: [...CHAT_QUERY_MODES],
          generatorModes: [...GENERATOR_MODES],
          liveLlmPermitted: isLiveLlmPermitted(),
        },
        note: 'Day 25: visible DSH chat, mandatory RAG, standalone restore, task memory. Live chat/LLM requires MEMORY_ALLOW_LIVE_LLM=1.',
      };
    },

    async getConfig() {
      return { ok: true, schemaVersion: 1, config: await store.getConfigSafe() };
    },

    async saveConfig(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new ConfigError('config_invalid', 'patch должен быть JSON-объектом');
      }
      const current = await store.getConfigSafe();
      const next = mergeConfig(current, patch);
      if (requiresLiveLlm(next)) requireLivePermission();
      await assertIndexAvailable(next);
      const config = await store.saveConfig(patch);
      return { ok: true, schemaVersion: 1, config };
    },

    async getScenarios() {
      let dataset;
      try {
        dataset = await runManager.ensureDataset();
      } catch (error) {
        if (error instanceof ScenarioError) throw error;
        throw new ScenarioError('scenarios_unavailable', 'сценарии недоступны', 503);
      }
      return publicScenarios(dataset);
    },

    async startRun(body) {
      let input = body;
      if (input !== undefined && input !== null && typeof input !== 'object') {
        throw new ApiError(400, 'config_invalid', 'тело run должно быть JSON-объектом');
      }
      if (input === undefined || input === null) input = {};
      if (input.config && (typeof input.config !== 'object' || Array.isArray(input.config))) {
        throw new ApiError(400, 'config_invalid', 'config должен быть JSON-объектом');
      }
      const result = await runManager.start(input);
      return { ok: true, schemaVersion: 1, ...result };
    },

    async getRun(runId) {
      return runManager.getRun(runId);
    },

    async getRunItem(runId, messageId) {
      return runManager.getItemDetail(runId, messageId);
    },

    async bind(runId, body) {
      return runManager.bind(runId, body);
    },

    async turn(runId, body) {
      return runManager.turn(runId, body);
    },

    async goalCheck(runId, body) {
      return runManager.goalCheck(runId, body);
    },

    async cancelRun(runId) {
      return runManager.cancel(runId);
    },

    async interruptRun(runId) {
      return runManager.interrupt(runId);
    },

    async memorySearch(body) {
      const config = await store.getConfigSafe();
      if (config.restoreMode === 'llm' || config.generator === 'llm') requireLivePermission();
      return memorySearch(body);
    },

    async shutdown() {
      await runManager.shutdown();
    },
  };
}
