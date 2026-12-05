import {
  HISTORY_MAX_CHARS,
  HISTORY_MAX_MESSAGES,
  MAX_QUESTION_CHARS,
  MIN_QUESTION_CHARS,
  MemoryError,
  RestoreError,
  collapseSpaces,
} from '../../dsh-memory-core/src/index.js';

import { ApiError, LlmError, RetrievalError, SchemaError } from './errors.js';
import { generatorInfo } from './generation.js';
import { verifyCitations } from './quotes.js';
import { WEAK_CONTEXT_CLARIFICATION } from './similarity.js';
import { canonicalAbstain } from './structured.js';

const MAX_SESSION_ID_CHARS = 200;
const MAX_HISTORY_ENTRIES = HISTORY_MAX_MESSAGES;
const MAX_HISTORY_CHARS = HISTORY_MAX_CHARS;

function requireObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(400, 'question_invalid', 'тело должно быть JSON-объектом');
  }
}

function normalizeHistory(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ApiError(400, 'history_invalid', 'history должен быть массивом');
  }
  if (value.length > MAX_HISTORY_ENTRIES) {
    throw new ApiError(400, 'history_invalid', `history: больше ${MAX_HISTORY_ENTRIES} сообщений`);
  }
  let total = 0;
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ApiError(400, 'history_invalid', 'history: элемент должен быть объектом');
    }
    if (entry.role !== 'user' && entry.role !== 'assistant') {
      throw new ApiError(400, 'history_invalid', 'history.role должен быть user|assistant');
    }
    if (typeof entry.text !== 'string' || entry.text.trim().length === 0) {
      throw new ApiError(400, 'history_invalid', 'history.text должен быть непустой строкой');
    }
    total += entry.text.length;
    if (total > MAX_HISTORY_CHARS) {
      throw new ApiError(400, 'history_invalid', `history: больше ${MAX_HISTORY_CHARS} символов`);
    }
    return { role: entry.role, text: entry.text };
  });
}

function normalizeHits(hits) {
  return (Array.isArray(hits) ? hits : []).map((hit) => ({
    rank: hit.rank,
    chunk_id: hit.chunk_id,
    file: hit.file ?? null,
    section: hit.section ?? null,
    lines: hit.lines ?? null,
    vector_similarity: typeof hit.vector_similarity === 'number' ? hit.vector_similarity : null,
    text: typeof hit.text === 'string' ? hit.text : '',
  }));
}

function restoredMetricsOf(hits, required, topK) {
  if (!Array.isArray(required) || required.length === 0) {
    return { requiredRanks: [], hitAtTopK: null, coverageAtTopK: null, mrr: null };
  }
  const ids = (Array.isArray(hits) ? hits : []).map((hit) => hit.chunk_id);
  const requiredRanks = required.map((chunkId) => {
    const index = ids.indexOf(chunkId);
    return index >= 0 && index < topK ? index + 1 : 0;
  });
  const found = requiredRanks.filter((rank) => rank > 0);
  const first = found.length > 0 ? Math.min(...found) : 0;
  return {
    requiredRanks,
    hitAtTopK: found.length > 0,
    coverageAtTopK: found.length === requiredRanks.length,
    mrr: first > 0 ? 1 / first : 0,
  };
}

function comparisonOf(messageId, compare) {
  if (!compare) return null;
  const raw = compare.raw ?? {};
  const restored = compare.restored ?? {};
  return {
    messageId,
    rawHitAtTopK: raw.hit_at_top_k ?? null,
    restoredHitAtTopK: restored.hit_at_top_k ?? null,
    rawCoverageAtTopK: raw.coverage_at_top_k ?? null,
    restoredCoverageAtTopK: restored.coverage_at_top_k ?? null,
    rawRequiredRanks: Array.isArray(raw.required_ranks) ? [...raw.required_ranks] : [],
    restoredRequiredRanks: Array.isArray(restored.required_ranks)
      ? [...restored.required_ranks]
      : [],
    rawMrr: typeof raw.mrr === 'number' ? raw.mrr : null,
    restoredMrr: typeof restored.mrr === 'number' ? restored.mrr : null,
  };
}

function emptyVerification() {
  return {
    draftQuoteCount: 0,
    verifiedQuoteCount: 0,
    quoteCount: 0,
    unsupportedQuoteCount: 0,
    quoteVerification: 'none',
    finalUnsupportedQuoteCount: 0,
  };
}

function diagnosticSuffix(error) {
  if (!error?.diagnostic || typeof error.diagnostic !== 'object') return '';
  // Closed-list diagnostic only: never include model output or field values.
  return ` (${JSON.stringify(error.diagnostic)})`;
}

async function generateStructured({ question, hits, weakContext, config, generators }) {
  if (weakContext) {
    return {
      structured: canonicalAbstain(WEAK_CONTEXT_CLARIFICATION),
      verification: emptyVerification(),
      generator: { mode: config.generator, provider: null, model: null },
    };
  }
  const generator = generators[config.generator];
  if (!generator || generator.available === false) {
    throw new ApiError(503, 'generator_unavailable', `генератор ${config.generator} недоступен`);
  }
  let draft;
  try {
    draft = await generator.generate({ question, hits });
  } catch (error) {
    if (error instanceof SchemaError) {
      throw new ApiError(
        502,
        'invalid_structured_answer',
        `генератор вернул ответ вне схемы${diagnosticSuffix(error)}`,
      );
    }
    if (error instanceof LlmError) {
      throw new ApiError(502, 'llm_error', `LLM-генератор завершился с ошибкой${diagnosticSuffix(error)}`);
    }
    throw error;
  }
  const metadata = generatorInfo(generator);
  if (draft?.status === 'abstain') {
    return {
      structured: canonicalAbstain(draft.clarification),
      verification: emptyVerification(),
      generator: metadata,
    };
  }
  if (draft?.status !== 'answered') {
    throw new ApiError(502, 'invalid_structured_answer', 'генератор вернул неизвестный статус');
  }
  const verification = verifyCitations({
    draftSources: draft.sources,
    draftQuotes: draft.quotes,
    hits,
  });
  if (verification.sources.length === 0 || verification.quotes.length === 0) {
    return {
      structured: canonicalAbstain(WEAK_CONTEXT_CLARIFICATION),
      verification,
      generator: metadata,
    };
  }
  return {
    structured: {
      status: 'answered',
      answer: draft.answer,
      clarification: null,
      sources: verification.sources,
      quotes: verification.quotes,
    },
    verification,
    generator: metadata,
  };
}

/**
 * Host-side `/memory-search`: restore the standalone question from visible
 * history, retrieve restored hits with text for the chat agent, run the
 * shadow raw/restored comparison for gold-bound follow-ups, and update task
 * memory after retrieval. The raw hit list never leaves this module.
 */
export function createMemorySearch(options = {}) {
  const store = options.store;
  const runManager = options.runManager;
  const retrieval = options.retrieval;
  const generators = options.generators;
  const memoryStore = options.memoryStore;
  const restoreService = options.restoreService;
  const memoryUpdater = options.memoryUpdater;
  const inspectIndexes = options.inspectIndexes;
  const allowLiveLlm = typeof options.allowLiveLlm === 'function'
    ? options.allowLiveLlm
    : () => Boolean(options.allowLiveLlm);
  const nowMs = options.nowMs ?? (() => Date.now());
  if (!store || !runManager || !retrieval || !generators || !memoryStore || !restoreService || !memoryUpdater) {
    throw new Error('createMemorySearch: неполные зависимости');
  }
  const manualTurns = new Map();

  function livePermitted() {
    return Boolean(allowLiveLlm());
  }

  function manualTurn(sessionId, question) {
    const previous = manualTurns.get(sessionId);
    if (previous && previous.question === question) return previous.turn;
    const turn = previous ? previous.turn + 1 : 1;
    manualTurns.set(sessionId, { turn, question });
    return turn;
  }

  return async function memorySearch(input) {
    const startedAt = nowMs();
    requireObject(input);
    const originalQuestion = typeof input.originalQuestion === 'string'
      ? collapseSpaces(input.originalQuestion)
      : '';
    if (originalQuestion.length < MIN_QUESTION_CHARS || originalQuestion.length > MAX_QUESTION_CHARS) {
      throw new ApiError(
        400,
        'question_invalid',
        `originalQuestion должен быть строкой ${MIN_QUESTION_CHARS}..${MAX_QUESTION_CHARS} символов`,
      );
    }
    const history = normalizeHistory(input.history);
    const sessionId = typeof input.sessionId === 'string' && input.sessionId.trim().length > 0
      ? input.sessionId
      : null;
    if (sessionId && sessionId.length > MAX_SESSION_ID_CHARS) {
      throw new ApiError(400, 'session_id_missing', 'sessionId слишком длинный');
    }
    let binding = null;
    let smoke = null;
    if (sessionId) {
      binding = runManager.resolveSession(sessionId);
    } else if (typeof input.scenarioId === 'string' && typeof input.messageId === 'string') {
      smoke = await runManager.resolveScenarioMessage(input.scenarioId, input.messageId);
      if (!smoke) {
        throw new ApiError(400, 'question_invalid', 'scenarioId/messageId не найдены');
      }
    } else {
      throw new ApiError(400, 'session_id_missing', 'нужен sessionId или scenarioId+messageId');
    }

    const config = await store.getConfigSafe();
    if (config.restoreMode === 'llm' && !livePermitted()) {
      throw new ApiError(403, 'llm_not_permitted', 'restoreMode=llm требует MEMORY_ALLOW_LIVE_LLM=1');
    }
    const memoryKey = sessionId ?? `smoke:${input.scenarioId}`;
    const memoryBefore = memoryStore.get(memoryKey);
    const hint = config.chatQueryMode === 'agent' && typeof input.questionHint === 'string'
      ? collapseSpaces(input.questionHint)
      : '';
    const questionHint = hint.length >= MIN_QUESTION_CHARS && hint.length <= MAX_QUESTION_CHARS
      ? hint
      : undefined;
    let restored;
    try {
      restored = await restoreService.restore({
        originalQuestion,
        history,
        memory: memoryBefore,
        ...(questionHint ? { questionHint } : {}),
        mode: config.restoreMode,
      });
    } catch (error) {
      if (error instanceof RestoreError && error.code === 'llm_not_permitted') {
        throw new ApiError(403, 'llm_not_permitted', 'restoreMode=llm требует MEMORY_ALLOW_LIVE_LLM=1');
      }
      if (error instanceof RestoreError) {
        throw new ApiError(500, 'internal', 'не удалось восстановить standalone-вопрос');
      }
      throw error;
    }

    const scenario = binding?.scenario ?? smoke?.scenario ?? null;
    const message = binding?.message ?? smoke?.message ?? null;
    let required = [];
    let chunkIds = [];
    if (scenario && message) {
      const gold = runManager.gold(scenario, message, config.index);
      required = gold.required;
      chunkIds = gold.chunkIds;
    }

    const inspected = await inspectIndexes();
    if (inspected?.[config.index]?.available !== true) {
      throw new ApiError(
        503,
        'retrieval_unavailable',
        `индекс ${config.index} недоступен: ${inspected?.[config.index]?.reason ?? 'недоступен'}`,
      );
    }
    try {
      await retrieval.ensure([config.index]);
    } catch (error) {
      if (error instanceof RetrievalError) {
        throw new ApiError(503, 'retrieval_unavailable', 'retrieval-сервис не готов');
      }
      throw error;
    }

    let contextPayload;
    let comparePayload = null;
    try {
      contextPayload = await retrieval.context({
        query: restored.question,
        index: config.index,
        top_k: config.topK,
      });
      if (message?.followup && required.length > 0) {
        comparePayload = await retrieval.compare({
          raw_query: originalQuestion,
          restored_query: restored.question,
          index: config.index,
          top_k: config.topK,
          required_chunk_ids: required,
          chunk_ids: chunkIds,
        });
      }
    } catch (error) {
      if (error instanceof RetrievalError) {
        throw new ApiError(503, 'retrieval_unavailable', 'retrieval-сервис вернул ошибку');
      }
      throw error;
    }

    const hits = Array.isArray(contextPayload.hits) ? contextPayload.hits : [];
    if (comparePayload) {
      const restoredIds = comparePayload.restored.hits.map((hit) => hit.chunk_id);
      const contextIds = hits.map((hit) => hit.chunk_id);
      if (restoredIds.length !== contextIds.length
          || restoredIds.some((id, index) => id !== contextIds[index])) {
        throw new ApiError(
          500,
          'retrieval_mismatch',
          'restored hits из /compare и /context расходятся',
        );
      }
    }
    const contextSimilarity = typeof contextPayload.context_similarity === 'number'
      ? contextPayload.context_similarity
      : 0;
    const emptyContext = hits.length === 0;
    const weakContext = emptyContext || contextSimilarity < config.abstainThreshold;
    const comparison = comparisonOf(message?.id ?? null, comparePayload);
    const restoredMetrics = restoredMetricsOf(hits, required, config.topK);
    const { structured, verification, generator } = await generateStructured({
      question: restored.question,
      hits,
      weakContext,
      config,
      generators,
    });
    const sources = structured.status === 'answered'
      ? structured.sources.map((entry) => ({
        file: entry.source,
        section: entry.section,
        chunk_id: entry.chunk_id,
      }))
      : [];

    const turn = message?.turn ?? (sessionId ? manualTurn(sessionId, originalQuestion) : 1);
    try {
      await memoryUpdater.update(memoryStore, {
        sessionId: memoryKey,
        turn,
        text: originalQuestion,
        mode: config.restoreMode === 'llm' ? 'llm' : 'deterministic',
      });
    } catch (error) {
      if (error instanceof MemoryError && error.code === 'llm_not_permitted') {
        throw new ApiError(403, 'llm_not_permitted', 'LLM-память требует MEMORY_ALLOW_LIVE_LLM=1');
      }
      throw error;
    }
    const memory = memoryStore.serialize(memoryKey);
    if (binding) {
      runManager.recordMemorySearch({
        scenarioId: binding.scenarioId,
        messageId: binding.message.id,
        comparison,
        weakContext,
        emptyContext,
        restore: {
          changed: restored.changed === true,
          reason: restored.reason ?? 'standalone',
          fallback: restored.fallback === true,
        },
        sources,
        restoredMetrics,
        ragCalls: 1,
        question: originalQuestion,
        restoredQuestion: restored.question,
        structured,
        verification,
      });
    }
    return {
      ok: true,
      schemaVersion: 1,
      sessionId: sessionId ?? null,
      restored: {
        question: restored.question,
        changed: restored.changed === true,
        reason: restored.reason ?? 'standalone',
        fallback: restored.fallback === true,
        insufficientHistory: restored.insufficientHistory === true,
      },
      memory,
      index: config.index,
      topK: config.topK,
      contextSimilarity,
      weakContext,
      emptyContext,
      hits: normalizeHits(hits),
      sources,
      structured,
      verification,
      generator,
      comparison,
      durationMs: Math.max(0, nowMs() - startedAt),
    };
  };
}
