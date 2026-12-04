import { ApiError, QuestionsError, RetrievalError } from './errors.js';
import { inspectIndexes as defaultInspectIndexes, publicIndexes } from './indexes.js';
import {
  loadQuestionSet,
  publicQuestionSet,
  publicQuestionSummary,
} from './questions.js';
import {
  CHAT_QUERY_MODES,
  cloneConfig,
  CitationStore,
  GENERATOR_MODES,
  JUDGE_MODES,
  MAX_QUESTION_CHARS,
  mergeConfig,
  requiresLiveLlm,
} from './state.js';
import { RunManager } from './run.js';
import { createGenerators } from './generation.js';
import { AnswerPipeline } from './pipeline.js';

/**
 * Host-facing facade: one place that composes config, question sets, index
 * availability, the warm Java service, the run manager and the manual answer
 * path. The HTTP layer only performs routing and JSON framing.
 */
export function createHostService(options = {}) {
  if (typeof options.home !== 'string' || options.home.length === 0) {
    throw new Error('createHostService: DSH_HOME обязателен');
  }
  const now = options.now ?? (() => new Date().toISOString());
  const home = options.home;
  const projectRoot = options.projectRoot ?? process.cwd();
  const store = options.store ?? new CitationStore(home, now);
  const controlFile = options.controlFile ?? null;
  const trapFile = options.trapFile ?? null;
  const loadQuestions = options.loadQuestions
    ?? (() => {
      if (!controlFile || !trapFile) {
        throw new QuestionsError('CITATION_CONTROL_FILE/CITATION_TRAP_FILE не заданы');
      }
      return loadQuestionSet({ controlFile, trapFile });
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
  const generators = options.generators ?? createGenerators(options.llm ?? null);
  const judge = options.judge ?? null;
  const pipeline = options.pipeline ?? new AnswerPipeline({
    retrieval,
    generators,
    judge,
    now: () => Date.now(),
  });
  const isLiveLlmPermitted = typeof options.allowLiveLlm === 'function'
    ? options.allowLiveLlm
    : () => Boolean(options.allowLiveLlm);

  const runManager = options.runManager ?? new RunManager({
    store,
    loadQuestions,
    inspectIndexes,
    pipeline,
    allowLiveLlm: isLiveLlmPermitted,
    now,
    persistRuns: options.persistRuns,
  });

  const startedAt = now();
  const warmup = {
    state: 'idle',
    index: null,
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
        'LLM generator/judge требует CITATION_ALLOW_LIVE_LLM=1 и разрешения капитана',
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

  return {
    startedAt,
    store,
    runManager,
    pipeline,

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
      let questions = { control: { count: 0, ids: [] }, trap: { count: 0, ids: [] }, total: 0 };
      try {
        questions = publicQuestionSummary(await loadQuestions());
      } catch (_) {
        questions = { control: { count: 0, ids: [] }, trap: { count: 0, ids: [] }, total: 0 };
      }
      let inspected = null;
      try {
        inspected = await inspectIndexes();
      } catch (_) {
        inspected = null;
      }
      return {
        ok: true,
        app: 'dsh-citation-lab',
        schemaVersion: 1,
        startedAt,
        dshHome: home,
        workspace: projectRoot,
        config: cloneConfig(config),
        questions,
        indexes: publicIndexes(inspected),
        service: {
          state: warmup.state,
          index: warmup.index,
          startedAt: warmup.startedAt,
          finishedAt: warmup.finishedAt,
          error: warmup.error,
        },
        capabilities: {
          retrieval: true,
          generation: true,
          judge: true,
          liveLlmPermitted: isLiveLlmPermitted(),
          generatorModes: [...GENERATOR_MODES],
          judgeModes: [...JUDGE_MODES],
          chatQueryModes: [...CHAT_QUERY_MODES],
        },
        note: 'Day 24: structured citations, literal quote verification, abstain on weak context. Live LLM requires CITATION_ALLOW_LIVE_LLM=1.',
      };
    },

    async getConfig() {
      return { ok: true, schemaVersion: 1, config: await store.getConfigSafe() };
    },

    async saveConfig(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new ApiError(400, 'config_invalid', 'patch должен быть JSON-объектом');
      }
      // Validate and gate before writing: a rejected config must not reach disk.
      const current = await store.getConfigSafe();
      const next = mergeConfig(current, patch);
      if (requiresLiveLlm(next)) requireLivePermission();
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
      let configInput;
      if (body !== undefined && body !== null) {
        if (typeof body !== 'object' || Array.isArray(body)) {
          throw new ApiError(400, 'config_invalid', 'тело run должно быть JSON-объектом');
        }
        if (body.config !== undefined) {
          if (!body.config || typeof body.config !== 'object' || Array.isArray(body.config)) {
            throw new ApiError(400, 'config_invalid', 'config должен быть JSON-объектом');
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

    async getRunItem(runId, questionId) {
      return runManager.getItemDetail(runId, questionId);
    },

    async cancelRun(runId) {
      return runManager.cancel(runId);
    },

    /** Manual chat path: same pipeline, saved config, no run and no persistence. */
    async answer(input) {
      const body = typeof input === 'string' ? { question: input } : input;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ApiError(400, 'question_invalid', 'требуется JSON-объект с question');
      }
      const suppliedQuestion = typeof body.question === 'string' ? body.question.trim() : '';
      const originalQuestion = typeof body.originalQuestion === 'string'
        ? body.originalQuestion.trim()
        : '';
      const question = suppliedQuestion || originalQuestion;
      if (question.length === 0 || question.length > MAX_QUESTION_CHARS) {
        throw new ApiError(
          400,
          'question_invalid',
          `question/originalQuestion должен быть непустой строкой до ${MAX_QUESTION_CHARS} символов`,
        );
      }
      const config = await store.getConfigSafe();
      if (config.generator === 'llm') requireLivePermission();
      const inspected = await inspectIndexes();
      if (inspected?.[config.index]?.available !== true) {
        throw new ApiError(
          503,
          'index_unavailable',
          `индекс ${config.index} недоступен: ${inspected?.[config.index]?.reason ?? 'недоступен'}`,
        );
      }
      // A manual chat answer follows the current saved panel settings, so it
      // must open/await the selected index just like a run does. Otherwise a
      // config switch (S1 -> S2) fails with a generic 500 until a run warms it.
      try {
        await pipeline.ensureIndex(config);
      } catch (error) {
        // Only retrieval/startup state is a retryable 503; a programming error
        // must stay a 500 so it is not hidden as "service not ready".
        if (error instanceof RetrievalError) {
          throw new ApiError(
            503,
            'index_unavailable',
            `retrieval-сервис для индекса ${config.index} не готов`,
          );
        }
        throw error;
      }
      try {
        const result = await pipeline.answer({ question, config });
        return {
          ok: true,
          schemaVersion: 1,
          structured: result.structured,
          verification: result.verification,
          retrieval: result.retrieval,
          generator: result.generator,
          durationMs: result.durationMs,
        };
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (error instanceof RetrievalError) {
          throw new ApiError(
            503,
            'index_unavailable',
            'retrieval для manual answer недоступен',
          );
        }
        throw new ApiError(500, 'internal', 'не удалось сформировать ответ Citation Lab');
      }
    },

    async shutdown() {
      await runManager.shutdown();
    },
  };
}
