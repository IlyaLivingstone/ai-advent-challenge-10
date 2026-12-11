import { ApiError, QuestionsError } from './rag/errors.js';
import { inspectIndexes as defaultInspectIndexes, publicIndexes } from './rag/indexes.js';
import {
  loadQuestionSet,
  publicQuestionSet,
  publicQuestionSummary,
} from './rag/questions.js';
import {
  CLOUD_CONTEXT_WINDOW,
  CLOUD_MODEL,
  CLOUD_PROVIDER,
  LOCAL_MODEL,
  LOCAL_PROVIDER,
  NATIVE_CONTEXT_WINDOW,
  PINNED_MAX_TOKENS,
  PINNED_NUM_CTX,
  PROMPT_BUDGET,
  SCENARIOS,
  cloneConfig,
  Day28Store,
  mergeConfig,
  publicConfig,
} from './rag/state.js';
import { RunManager, itemDetail } from './rag/run.js';
import { createGenerators, inspectOllama as defaultInspectOllama } from './rag/generation.js';
import { AnswerPipeline } from './rag/pipeline.js';

export const API_ROOT = '/day28-minimal/api';
const OLLAMA_CACHE_MS = 5_000;

function emptyQuestions() {
  return { control: { count: 0, ids: [] }, trap: { count: 0, ids: [] }, total: 0 };
}

/**
 * Host-facing facade: one place that composes config, question sets, index
 * availability, Ollama/Java status, the run manager and the SSE hub. The HTTP
 * layer only performs routing and JSON framing.
 */
export function createHostService(options = {}) {
  if (typeof options.home !== 'string' || options.home.length === 0) {
    throw new Error('createHostService: DSH_HOME обязателен');
  }
  const now = options.now ?? (() => new Date().toISOString());
  const home = options.home;
  const projectRoot = options.projectRoot ?? process.cwd();
  const store = options.store ?? new Day28Store(home, now);
  const controlFile = options.controlFile ?? null;
  const trapFile = options.trapFile ?? null;
  const loadQuestions = options.loadQuestions
    ?? (() => {
      if (!controlFile || !trapFile) {
        throw new QuestionsError('DAY28_CONTROL_FILE/DAY28_TRAP_FILE не заданы');
      }
      return loadQuestionSet({ controlFile, trapFile });
    });
  const inspectIndexes = options.inspectIndexes
    ?? (() => defaultInspectIndexes({
      indexDirs: options.indexDirs ?? {},
      modelPath: options.modelPath ?? null,
    }));
  const retrieval = options.retrieval;
  if (!retrieval) throw new Error('createHostService: retrieval обязателен');
  const llm = options.llm ?? null;
  const generators = options.generators ?? createGenerators({ llm });
  const inspectOllama = options.inspectOllama
    ?? (() => defaultInspectOllama({
      baseUrl: options.ollamaBaseUrl,
      model: options.localModel,
    }));
  const isCloudPermitted = typeof options.allowCloud === 'function'
    ? options.allowCloud
    : () => Boolean(options.allowCloud);
  const pipeline = options.pipeline ?? new AnswerPipeline({
    retrieval,
    generators,
    now: () => Date.now(),
  });

  const hub = options.hub ?? createEventHub();
  const runManager = options.runManager ?? new RunManager({
    store,
    loadQuestions,
    inspectIndexes,
    inspectOllama,
    pipeline,
    allowCloud: isCloudPermitted,
    emit: (event, data) => hub.broadcast(event, data),
    now,
    persistRuns: options.persistRuns,
  });

  hub.setActiveRunId?.(() => runManager.activeRun?.runId ?? null);
  const startedAt = now();
  const warmup = {
    state: 'idle',
    index: null,
    startedAt: null,
    finishedAt: null,
    error: null,
  };
  let warmupPromise = null;
  let ollamaCache = { at: 0, value: null };

  async function ollamaStatus(force = false) {
    const current = Date.now();
    if (!force && ollamaCache.value && current - ollamaCache.at < OLLAMA_CACHE_MS) {
      return ollamaCache.value;
    }
    let value;
    try {
      value = await inspectOllama();
    } catch (_) {
      value = {
        available: false,
        baseUrl: null,
        model: LOCAL_MODEL,
        modelPresent: false,
        digest: null,
        expectedDigest: null,
        digestMatches: null,
        models: [],
        loaded: false,
        nativeContextWindow: NATIVE_CONTEXT_WINDOW,
        version: null,
      };
    }
    ollamaCache = { at: current, value };
    return value;
  }

  function javaStatus() {
    const described = typeof retrieval.describe === 'function' ? retrieval.describe() : null;
    const state = described
      ? 'ready'
      : (warmup.state === 'starting' ? 'starting' : 'unavailable');
    return {
      state,
      indexes: described?.details?.map((entry) => ({
        id: entry.id ?? null,
        chunks: entry.chunks ?? 0,
      })) ?? [],
      scoreSemantics: described?.scoreSemantics ?? null,
      startedAt: described?.startedAt ?? null,
    };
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

  return {
    startedAt,
    store,
    runManager,
    pipeline,
    hub,
    loadQuestions,
    inspectIndexes,
    inspectOllama,

    /** Warm the index selected by the saved config, without blocking Web boot. */
    async warmupNow() {
      if (warmupPromise) return warmupPromise;
      warmupPromise = (async () => {
        warmup.state = 'starting';
        warmup.startedAt = now();
        warmup.finishedAt = null;
        warmup.error = null;
        try {
          const config = await store.getConfigSafe();
          warmup.index = config.index;
          const inspected = await inspectIndexes();
          if (inspected?.[config.index]?.available !== true) {
            warmup.state = 'unavailable';
            warmup.error = inspected?.[config.index]?.reason ?? 'нет доступного индекса';
            return { ...warmup };
          }
          await pipeline.ensureIndex(config);
          warmup.state = 'ready';
          return { ...warmup };
        } catch (error) {
          warmup.state = 'failed';
          warmup.error = String(error?.message ?? error);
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
      let questions = emptyQuestions();
      try {
        questions = publicQuestionSummary(await loadQuestions());
      } catch (_) {
        questions = emptyQuestions();
      }
      let inspected = null;
      try {
        inspected = await inspectIndexes();
      } catch (_) {
        inspected = null;
      }
      const ollama = await ollamaStatus();
      const permitted = isCloudPermitted();
      return {
        ok: true,
        schemaVersion: 1,
        app: 'dsh-day28-minimal-gateway',
        startedAt,
        dshHome: home,
        workspace: projectRoot,
        config: publicConfig(config),
        questions,
        indexes: publicIndexes(inspected),
        service: {
          state: warmup.state,
          index: warmup.index,
          startedAt: warmup.startedAt,
          finishedAt: warmup.finishedAt,
          error: warmup.error,
        },
        java: javaStatus(),
        ollama: {
          available: ollama.available === true,
          baseUrl: ollama.baseUrl ?? null,
          model: ollama.model ?? LOCAL_MODEL,
          modelPresent: ollama.modelPresent === true,
          digest: ollama.digest ?? null,
          expectedDigest: ollama.expectedDigest ?? null,
          digestMatches: ollama.digestMatches ?? null,
          models: Array.isArray(ollama.models) ? ollama.models : [],
          loaded: ollama.loaded === true,
          numCtx: PINNED_NUM_CTX,
          nativeContextWindow: ollama.nativeContextWindow ?? NATIVE_CONTEXT_WINDOW,
          version: ollama.version ?? null,
        },
        cloud: {
          permitted,
          gated: !permitted,
          provider: CLOUD_PROVIDER,
          model: CLOUD_MODEL,
          reason: permitted ? null : 'DAY28_ALLOW_CLOUD=1 не задан',
        },
        capabilities: {
          scenarios: [...SCENARIOS],
          nativeGeneration: true,
          cloudBaseline: true,
          localProvider: LOCAL_PROVIDER,
          localModel: options.localModel ?? LOCAL_MODEL,
          numCtx: PINNED_NUM_CTX,
          maxTokens: PINNED_MAX_TOKENS,
          promptBudget: PROMPT_BUDGET,
          cloudContextWindow: CLOUD_CONTEXT_WINDOW,
        },
        note: 'Day 28 minimal: fully local RAG via native Ollama; cloud is an explicit gated baseline.',
      };
    },

    async askRag({ text, onEvent } = {}) {
      const query = typeof text === 'string' ? text.trim() : '';
      if (query.length === 0) {
        throw new ApiError(400, 'question_empty', 'вопрос пустой');
      }
      if (query.length > 2000) {
        throw new ApiError(400, 'question_too_long', 'вопрос длиннее 2000 символов');
      }
      if (runManager.activeRun) {
        throw new ApiError(409, 'run_active', 'уже идёт сценарий; дождитесь завершения или отмените его');
      }
      const config = await store.getConfigSafe();
      await assertIndexAvailable(config);
      await pipeline.ensureIndex(config);
      const question = {
        id: 'chat',
        kind: 'control',
        type: 'freeform',
        difficulty: null,
        question: query,
        expectedStatus: 'answered',
        expectedAnswer: null,
        requiredFacts: [],
      };
      const { item, private: privateData } = await pipeline.evaluateQuestion({
        question,
        config,
        scenario: 'rag-chat',
        strategy: 'full',
        mode: 'local',
        onPrefill: (tokens) => onEvent?.({ type: 'prefill', tokens }),
        onAttempt: (attempt) => onEvent?.({ type: 'draft-reset', attempt }),
        onDelta: (text, attempt) => onEvent?.({ type: 'draft', text, attempt }),
      });
      const detail = itemDetail(question, item, privateData);
      return {
        ok: true,
        schemaVersion: 1,
        provenance: 'live',
        status: item.status,
        answer: detail.answer,
        clarification: detail.clarification,
        sources: detail.sources,
        quotes: detail.quotes,
        errorCode: detail.errorCode,
        durationMs: detail.durationMs,
        retrievalMs: item.retrievalMs,
        promptTokens: item.promptTokens,
        completionTokens: item.completionTokens,
        model: 'local',
      };
    },

    async getConfig() {
      return { ok: true, schemaVersion: 1, config: await store.getConfigSafe() };
    },

    async saveConfig(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new ApiError(400, 'config_invalid', 'patch должен быть JSON-объектом');
      }
      const current = await store.getConfigSafe();
      const next = mergeConfig(current, patch);
      await assertIndexAvailable(next);
      const config = await store.saveConfig(patch);
      return { ok: true, schemaVersion: 1, config };
    },

    async getQuestions() {
      let dataset;
      try {
        dataset = await loadQuestions();
      } catch (error) {
        if (error instanceof QuestionsError) throw error;
        throw new QuestionsError(`набор вопросов недоступен: ${error?.message ?? error}`);
      }
      return { ok: true, schemaVersion: 1, ...publicQuestionSet(dataset) };
    },

    async startRun(body) {
      const result = await runManager.start(body);
      return { ok: true, schemaVersion: 1, ...result };
    },

    async listRuns() {
      return { ok: true, schemaVersion: 1, runs: await runManager.listRuns() };
    },

    async getRun(runId) {
      return runManager.getRun(runId);
    },

    async getRunItem(runId, itemId) {
      return runManager.getItemDetail(runId, itemId);
    },

    async cancelRun(runId) {
      return runManager.cancel(runId);
    },

    async clear() {
      const cleared = await runManager.clear();
      ollamaCache = { at: 0, value: null };
      return { ok: true, schemaVersion: 1, cleared };
    },

    attachEvents(req, res) {
      hub.attach(req, res);
    },

    async shutdown() {
      await runManager.shutdown();
      hub.closeAll();
    },
  };
}

/**
 * Server-Sent Events hub: loopback-only, monotone `id:`, a `hello` frame per
 * connection and no textual payloads (question/answer/quotes/chunk text never
 * enter an event).
 */
export function createEventHub() {
  const clients = new Set();
  let sequence = 0;
  let heartbeat = null;
  let activeRunId = () => null;

  function frame(event, data) {
    sequence += 1;
    return `id: ${sequence}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  }

  function ensureHeartbeat() {
    if (heartbeat) return;
    heartbeat = setInterval(() => {
      for (const res of clients) {
        try {
          res.write(`: keep-alive ${Date.now()}\n\n`);
        } catch (_) {
          clients.delete(res);
        }
      }
    }, 20_000);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();
  }

  return {
    get size() {
      return clients.size;
    },
    setActiveRunId(resolver) {
      activeRunId = typeof resolver === 'function' ? resolver : (() => null);
    },
    broadcast(event, data) {
      if (clients.size === 0) return;
      const payload = frame(event, data);
      for (const res of clients) {
        try {
          res.write(payload);
        } catch (_) {
          clients.delete(res);
        }
      }
    },
    attach(req, res) {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      let runId = null;
      try {
        runId = activeRunId() ?? null;
      } catch (_) {
        runId = null;
      }
      res.write(frame('hello', { schemaVersion: 1, runId }));
      clients.add(res);
      ensureHeartbeat();
      const cleanup = () => clients.delete(res);
      req.on('close', cleanup);
      req.on('error', cleanup);
      res.on('close', cleanup);
    },
    closeAll() {
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      for (const res of clients) {
        try {
          res.end();
        } catch (_) {
          // already closed
        }
      }
      clients.clear();
    },
  };
}
