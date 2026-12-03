import {
  ApiError,
  ConfigError,
  QuestionsError,
  RewriteError,
  RetrievalError,
} from './errors.js';
import { inspectIndexes as defaultInspectIndexes, publicIndexes } from './indexes.js';
import { loadQuestionSet, publicQuestionSet } from './questions.js';
import { INDEX_IDS, mergeConfig, cloneConfig, RerankStore } from './state.js';
import { RunManager } from './run.js';

/**
 * Host-facing facade: one place that composes config, questions, index
 * availability, the run manager, and the rewrite diagnostic. The HTTP layer
 * only performs routing and JSON framing.
 */
export function createHostService(options = {}) {
  if (typeof options.home !== 'string' || options.home.length === 0) {
    throw new ConfigError('config_invalid', 'DSH_HOME обязателен');
  }
  const now = options.now ?? (() => new Date().toISOString());
  const home = options.home;
  const projectRoot = options.projectRoot ?? process.cwd();
  const store = options.store ?? new RerankStore(home, now);
  const questionsFile = options.questionsFile ?? null;
  const loadQuestions = options.loadQuestions
    ?? (() => {
      if (!questionsFile) throw new QuestionsError('RERANK_QUESTIONS_FILE не задан');
      return loadQuestionSet(questionsFile);
    });
  const inspectIndexes = options.inspectIndexes
    ?? (() => defaultInspectIndexes({
      indexDirs: options.indexDirs ?? {},
      modelPath: options.modelPath ?? null,
    }));
  const retrieval = options.retrieval;
  if (!retrieval) {
    throw new Error('createHostService: retrieval обязателен');
  }
  const rewrite = options.rewrite ?? null;
  const isLiveLlmPermitted = typeof options.allowLiveLlm === 'function'
    ? options.allowLiveLlm
    : () => Boolean(options.allowLiveLlm);

  const runManager = options.runManager ?? new RunManager({
    store,
    loadQuestions,
    inspectIndexes,
    retrieval,
    rewrite,
    allowLiveLlm: isLiveLlmPermitted,
    now,
    persistRuns: options.persistRuns,
    batchSize: options.batchSize,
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
        'rewrite_not_permitted',
        'query rewrite требует RERANK_ALLOW_LIVE_LLM=1 и разрешения капитана',
      );
    }
  }

  return {
    startedAt,
    store,
    runManager,

    /** Open all available indexes once at DSH startup, before the first run. */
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
          if (available.length === 0) {
            warmup.state = 'unavailable';
            warmup.indexes = [];
            warmup.error = 'нет доступных индексов S1/S2';
            return { ...warmup, indexes: [] };
          }
          const service = await retrieval.ensure(available);
          warmup.indexes = [...(service?.indexes ?? available)];
          warmup.state = 'ready';
          return { ...warmup, indexes: [...warmup.indexes] };
        } catch (error) {
          warmup.state = 'failed';
          warmup.indexes = [];
          warmup.error = String(error?.message ?? error);
          return { ...warmup, indexes: [] };
        } finally {
          warmup.finishedAt = now();
          warmupPromise = null;
        }
      })();
      return warmupPromise;
    },

    async status() {
      const config = await store.getConfigSafe();
      let dataset = null;
      try {
        dataset = await loadQuestions();
      } catch (_) {
        dataset = null;
      }
      let inspected;
      try {
        inspected = await inspectIndexes();
      } catch (_) {
        inspected = null;
      }
      return {
        ok: true,
        app: 'dsh-rerank-lab',
        schemaVersion: 1,
        startedAt,
        dshHome: home,
        workspace: projectRoot,
        config: cloneConfig(config),
        questions: dataset
          ? { count: dataset.questions.length, ids: dataset.questions.map((q) => q.id) }
          : { count: 0, ids: [] },
        indexes: publicIndexes(inspected),
        warmup: { ...warmup, indexes: [...warmup.indexes] },
        capabilities: {
          retrieval: true,
          matrix: true,
          rewrite: true,
          chat: true,
          liveLlmPermitted: isLiveLlmPermitted(),
        },
        note: 'Day 23: retrieval-матрица и ручной chat-preset; rewrite требует модель и сеть.',
      };
    },

    async getConfig() {
      return { ok: true, schemaVersion: 1, config: await store.getConfigSafe() };
    },

    async saveConfig(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new ConfigError('config_invalid', 'patch должен быть JSON-объектом');
      }
      // Gate before writing: a rejected config must not reach disk.
      const current = await store.getConfigSafe();
      const next = mergeConfig(current, patch);
      if (next.rewriteEnabled) requireLivePermission();
      const config = await store.saveConfig(next);
      return { ok: true, schemaVersion: 1, config };
    },

    async getQuestions() {
      let dataset;
      try {
        dataset = await loadQuestions();
      } catch (error) {
        if (error instanceof QuestionsError) throw error;
        throw new QuestionsError(`questions.json недоступен: ${error?.message ?? error}`);
      }
      return { ok: true, schemaVersion: 1, ...publicQuestionSet(dataset) };
    },

    async startRun(body) {
      let configInput;
      if (body !== undefined && body !== null) {
        if (typeof body !== 'object' || Array.isArray(body)) {
          throw new ApiError(400, 'invalid_request', 'тело run должно быть JSON-объектом');
        }
        if (body.config !== undefined) {
          if (!body.config || typeof body.config !== 'object' || Array.isArray(body.config)) {
            throw new ConfigError('config_invalid', 'config должен быть JSON-объектом');
          }
          configInput = body.config;
        }
      }
      const result = await runManager.start(configInput);
      return { ok: true, schemaVersion: 1, ...result };
    },

    async getRun(runId) {
      return runManager.getRun(runId);
    },

    async cancelRun(runId) {
      return runManager.cancel(runId);
    },

    async rewriteQuestion(questionId) {
      requireLivePermission();
      let dataset;
      try {
        dataset = await loadQuestions();
      } catch (error) {
        if (error instanceof QuestionsError) throw error;
        throw new QuestionsError(`questions.json недоступен: ${error?.message ?? error}`);
      }
      if (typeof questionId !== 'string' || questionId.length === 0) {
        throw new ApiError(400, 'invalid_request', 'questionId обязателен');
      }
      const question = dataset.questions.find((entry) => entry.id === questionId);
      if (!question) {
        throw new ApiError(400, 'invalid_request', `вопрос ${questionId} не найден`);
      }
      if (!rewrite || typeof rewrite.rewrite !== 'function' || rewrite.available === false) {
        throw new ApiError(502, 'rewrite_failed', 'LLM service недоступен');
      }
      try {
        const result = await rewrite.rewrite(question.question);
        return {
          ok: true,
          schemaVersion: 1,
          questionId,
          rewrittenQuery: result.query,
          provider: result.provider,
          model: result.model,
          durationMs: result.durationMs,
        };
      } catch (error) {
        if (error instanceof RewriteError) {
          throw new ApiError(502, 'rewrite_failed', error.message);
        }
        throw new ApiError(502, 'rewrite_failed', 'rewrite завершился ошибкой');
      }
    },

    async chatSearch(input) {
      const body = typeof input === 'string' ? { question: input } : input;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ApiError(400, 'invalid_request', 'chat-search требует JSON-объект');
      }
      const config = await store.getConfigSafe();
      const question = config.chatQueryMode === 'original'
        ? body.originalQuestion
        : (body.question || body.originalQuestion);
      if (typeof question !== 'string' || question.trim().length === 0) {
        throw new ApiError(
          400,
          'invalid_request',
          config.chatQueryMode === 'original'
            ? 'originalQuestion должен быть непустой строкой'
            : 'question или originalQuestion должен быть непустой строкой',
        );
      }
      if (question.length > 4000) {
        throw new ApiError(400, 'invalid_request', 'question длиннее 4000 символов');
      }
      const inspected = await inspectIndexes();
      if (inspected?.[config.chatIndex]?.available !== true) {
        throw new ApiError(
          400,
          'index_unavailable',
          `индекс ${config.chatIndex} недоступен: ${inspected?.[config.chatIndex]?.reason ?? 'нет индекса'}`,
        );
      }

      let rewrittenQuery;
      let rewriteInfo = null;
      if (config.chatVariant === 'vector-rewrite') {
        requireLivePermission();
        if (!rewrite || typeof rewrite.rewrite !== 'function' || rewrite.available === false) {
          throw new ApiError(502, 'rewrite_failed', 'LLM service недоступен');
        }
        try {
          const result = await rewrite.rewrite(question);
          rewrittenQuery = result.query;
          rewriteInfo = { provider: result.provider, model: result.model };
        } catch (error) {
          if (error instanceof RewriteError) {
            throw new ApiError(502, 'rewrite_failed', error.message);
          }
          throw new ApiError(502, 'rewrite_failed', 'rewrite завершился ошибкой');
        }
      }

      try {
        await retrieval.ensure([config.chatIndex]);
        const result = await retrieval.context({
          schema_version: 1,
          query: question,
          index: config.chatIndex,
          variant: config.chatVariant,
          candidatePool: config.candidatePool,
          preTopK: config.preTopK,
          postTopK: config.postTopK,
          similarityThreshold: config.similarityThreshold,
          ...(rewrittenQuery ? { rewritten_query: rewrittenQuery } : {}),
          include_text: true,
        });
        return {
          ok: true,
          schemaVersion: 1,
          index: config.chatIndex,
          variant: config.chatVariant,
          rewritten: Boolean(rewrittenQuery),
          ...(rewriteInfo ?? {}),
          params: result.params,
          durationMs: result.duration_ms,
          hits: result.hits,
        };
      } catch (error) {
        if (error instanceof RetrievalError) {
          const clientError = ['invalid_request', 'rewrite_missing', 'index_unknown', 'query_invalid']
            .includes(error.code);
          throw new ApiError(clientError ? 400 : 502, error.code, error.message);
        }
        throw error;
      }
    },

    async shutdown() {
      await runManager.shutdown();
    },
  };
}
