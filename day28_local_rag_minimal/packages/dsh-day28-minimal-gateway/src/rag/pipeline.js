import {
  ApiError,
  LlmError,
  RetrievalError,
  SchemaError,
  normalizeAnyDiagnostic,
} from './errors.js';
import {
  buildUserPrompt,
  buildRepairLine,
  generatorInfo,
} from './generation.js';
import {
  applyContextStrategy,
  retrievalTopK,
} from './context-strategy.js';
import { deterministicSemantic } from './semantic.js';
import {
  contextSimilarity as computeContextSimilarity,
  isWeakContext,
  normalizeHits,
  round6,
  WEAK_CONTEXT_CLARIFICATION,
} from './similarity.js';
import {
  extractStructuredObject,
  validateStructuredAnswer,
  canonicalAbstain,
  validateClarification,
  ABSTAIN_ANSWER,
} from './structured.js';
import { verifyCitations } from './quotes.js';
import {
  CLOUD_CONTEXT_WINDOW,
  NATIVE_CONTEXT_WINDOW,
  PINNED_RETRY_MAX,
  PROMPT_BUDGET,
} from './state.js';

export const SCHEMA_VERSION = 1;

export const RETRYABLE_CODES = Object.freeze([
  'invalid_json',
  'schema_invalid',
  'empty_answer',
  'answered_without_sources',
  'answered_without_verified_quotes',
  'finish_length',
]);

export const ABSTAIN_REASONS = Object.freeze([
  'weak_context',
  'empty_context',
  'generator_abstain',
  'no_sources',
  'no_verified_quotes',
]);

export const RUN_ERROR_CODES = Object.freeze([
  'retry_exhausted',
  'truncated',
  'llm_error',
  'llm_timeout',
  'provider_error',
  'model_missing',
  'ollama_unavailable',
  'cloud_unavailable',
  'index_error',
  'service_error',
  'internal',
]);

function errorCodeOf(error) {
  if (error instanceof LlmError) {
    return error.kind === 'timeout' ? 'llm_timeout' : 'llm_error';
  }
  if (error instanceof RetrievalError) {
    return error.code === 'index_unknown' || error.code === 'unsupported_index_similarity'
      ? 'index_error'
      : 'service_error';
  }
  if (typeof error?.code === 'string' && RUN_ERROR_CODES.includes(error.code)) {
    return error.code;
  }
  return 'internal';
}

function diagnosticOf(error) {
  if (error instanceof SchemaError) return normalizeAnyDiagnostic(error.diagnostic);
  if (error instanceof LlmError) return normalizeAnyDiagnostic(error.diagnostic);
  return null;
}

export function emptyItem({ question, scenario, strategy }) {
  return {
    itemId: null,
    questionId: question?.id ?? null,
    kind: question?.kind ?? 'control',
    scenario,
    strategy,
    status: 'error',
    expectedStatus: question?.expectedStatus ?? null,
    abstainReason: null,
    contextSimilarity: null,
    sourceCount: 0,
    draftQuoteCount: 0,
    verifiedQuoteCount: 0,
    quoteCount: 0,
    unsupportedQuoteCount: 0,
    quoteVerification: 'none',
    schemaValid: false,
    formatOk: false,
    clarificationPresent: false,
    attempts: 0,
    retryCount: 0,
    retryCodes: [],
    retryRecovered: false,
    promptChars: 0,
    chunkChars: 0,
    chunksRequested: 0,
    chunksUsed: 0,
    chunksDropped: 0,
    chunksTruncated: 0,
    estimatedPromptTokens: 0,
    promptTokens: null,
    promptTokensSource: 'estimate',
    completionTokens: null,
    finishKind: 'none',
    doneReason: null,
    numCtx: null,
    promptBudget: PROMPT_BUDGET,
    budgetFits: null,
    utilization: null,
    headroomTokens: null,
    nativeContextWindow: null,
    runtimeFits: null,
    contextOverflow: false,
    truncatedChunkIds: [],
    compressedChunkIds: [],
    reasoningDeltaChars: 0,
    reasoningOff: true,
    retrievalMs: 0,
    generationMs: 0,
    durationMs: 0,
    ttftMs: null,
    tokensPerSecond: null,
    loadDurationMs: null,
    semanticMatch: null,
    semanticMatchPass: false,
    manualVerdict: null,
    manualCorrect: null,
    manualScore: null,
    errorCode: null,
    lastFormatError: null,
    generatorFormatFailures: false,
    // Private run-only fields; never part of a public snapshot.
    _factRecall: 0,
    _errorDiagnostic: null,
    _draftAnswered: false,
    _finalUnsupportedQuoteCount: 0,
  };
}

/** Snapshot item without text, private fields or draft details. */
export function publicItem(item) {
  return {
    itemId: item.itemId,
    questionId: item.questionId,
    kind: item.kind,
    scenario: item.scenario,
    strategy: item.strategy,
    status: item.status,
    expectedStatus: item.expectedStatus,
    abstainReason: item.abstainReason,
    contextSimilarity: item.contextSimilarity,
    sourceCount: item.sourceCount,
    draftQuoteCount: item.draftQuoteCount,
    verifiedQuoteCount: item.verifiedQuoteCount,
    quoteCount: item.quoteCount,
    unsupportedQuoteCount: item.unsupportedQuoteCount,
    quoteVerification: item.quoteVerification,
    schemaValid: item.schemaValid,
    formatOk: item.formatOk,
    clarificationPresent: item.clarificationPresent,
    attempts: item.attempts,
    retryCount: item.retryCount,
    retryCodes: [...item.retryCodes],
    retryRecovered: item.retryRecovered,
    generatorFormatFailures: item.generatorFormatFailures === true,
    promptChars: item.promptChars,
    chunkChars: item.chunkChars,
    chunksRequested: item.chunksRequested,
    chunksUsed: item.chunksUsed,
    chunksDropped: item.chunksDropped,
    chunksTruncated: item.chunksTruncated,
    estimatedPromptTokens: item.estimatedPromptTokens,
    promptTokens: item.promptTokens,
    promptTokensSource: item.promptTokensSource,
    completionTokens: item.completionTokens,
    finishKind: item.finishKind,
    doneReason: item.doneReason,
    numCtx: item.numCtx,
    promptBudget: item.promptBudget,
    budgetFits: item.budgetFits,
    utilization: item.utilization,
    headroomTokens: item.headroomTokens,
    nativeContextWindow: item.nativeContextWindow,
    runtimeFits: item.runtimeFits,
    contextOverflow: item.contextOverflow,
    reasoningDeltaChars: item.reasoningDeltaChars,
    reasoningOff: item.reasoningOff,
    retrievalMs: item.retrievalMs,
    generationMs: item.generationMs,
    durationMs: item.durationMs,
    ttftMs: item.ttftMs,
    tokensPerSecond: item.tokensPerSecond,
    loadDurationMs: item.loadDurationMs,
    semanticMatch: item.semanticMatch,
    semanticMatchPass: item.semanticMatchPass,
    manualVerdict: item.manualVerdict,
    manualCorrect: item.manualCorrect,
    manualScore: item.manualScore,
    errorCode: item.errorCode,
    lastFormatError: item.lastFormatError,
  };
}

function elapsed(startedAt, now) {
  return Math.max(0, now() - startedAt);
}

function answerPolicyOk(item, structured) {
  if (!structured) return false;
  if (structured.status === 'answered') {
    return item.sourceCount >= 1
      && item.verifiedQuoteCount >= 1
      && (item.quoteVerification === 'ok' || item.quoteVerification === 'partial')
      && typeof structured.answer === 'string'
      && structured.answer.trim().length > 0;
  }
  return structured.answer === ABSTAIN_ANSWER
    && structured.sources.length === 0
    && structured.quotes.length === 0
    && validateClarification(structured.clarification) !== null;
}

/**
 * One question through retrieval -> context assembly -> local/cloud generation
 * -> strict schema -> literal quote verification -> retry -> metrics.
 *
 * Text (question, answer, quotes, chunk text) stays in the returned private
 * payload only; the public item is text-free.
 */
export class AnswerPipeline {
  constructor(options = {}) {
    if (!options.retrieval) throw new Error('AnswerPipeline: retrieval обязателен');
    if (!options.generators) throw new Error('AnswerPipeline: generators обязательны');
    this.retrieval = options.retrieval;
    this.generators = options.generators;
    this.now = options.now ?? (() => Date.now());
    this.monotonic = options.monotonic ?? (() => performance.now());
  }

  async ensureIndex(config) {
    return this.retrieval.ensure([config.index]);
  }

  selectGenerator(mode) {
    const generator = this.generators?.[mode] ?? null;
    if (!generator || generator.available === false) {
      throw new LlmError(`генератор ${mode} недоступен`);
    }
    return generator;
  }

  async retrieve({ question, config, strategy }) {
    const topK = retrievalTopK(strategy);
    const started = this.monotonic();
    const payload = await this.retrieval.context({
      schema_version: 1,
      query: question,
      index: config.index,
      top_k: topK,
    });
    const hits = normalizeHits(payload.hits);
    return {
      hits,
      topK,
      contextSimilarity: computeContextSimilarity(hits),
      retrievalMs: Math.max(
        0,
        Math.round(Number.isFinite(payload.duration_ms) ? payload.duration_ms : this.monotonic() - started),
      ),
    };
  }

  /**
   * @param {object} input
   * @param {object} input.question normalized dataset question
   * @param {object} input.config validated Day 28 config
   * @param {string} input.scenario run scenario id
   * @param {string} input.strategy context strategy
   * @param {'local'|'cloud'} input.mode generator mode
   * @param {AbortSignal} [input.signal]
   */
  async evaluateQuestion({ question, config, scenario, strategy, mode, signal, onDelta, onAttempt, onPrefill }) {
    const startedAt = this.now();
    const item = emptyItem({ question, scenario, strategy });
    item.itemId = scenario === 'context-variants' ? `${strategy}:${question.id}` : question.id;
    const privateData = {
      structured: null,
      verification: null,
      contextSimilarity: 0,
      generator: null,
      chunkMeta: new Map(),
      detail: null,
    };
    const isLocal = mode === 'local';
    const numCtx = isLocal ? config.numCtx : CLOUD_CONTEXT_WINDOW;
    const nativeContextWindow = isLocal ? NATIVE_CONTEXT_WINDOW : CLOUD_CONTEXT_WINDOW;
    item.numCtx = numCtx;
    item.nativeContextWindow = nativeContextWindow;

    const finish = () => {
      item.durationMs = elapsed(startedAt, this.now);
      const tokens = item.promptTokens ?? item.estimatedPromptTokens;
      item.promptTokens = tokens;
      if (item.promptTokensSource === null) item.promptTokensSource = 'estimate';
      item.budgetFits = tokens <= PROMPT_BUDGET;
      item.contextOverflow = !item.budgetFits;
      item.utilization = round6(tokens / PROMPT_BUDGET);
      item.headroomTokens = PROMPT_BUDGET - tokens;
      item.runtimeFits = item.completionTokens !== null
        && tokens + item.completionTokens <= numCtx
        && item.finishKind !== 'length';
      item.reasoningOff = item.reasoningDeltaChars === 0;
      item.retryRecovered = item.retryCount > 0 && item.formatOk && item.status !== 'error';
      if (item.completionTokens !== null && item.generationMs > 0) {
        item.tokensPerSecond = round6(item.completionTokens / (item.generationMs / 1000));
      }
      return { item, private: privateData };
    };

    let retrieval;
    try {
      retrieval = await this.retrieve({ question: question.question, config, strategy });
    } catch (error) {
      item.status = 'error';
      item.errorCode = errorCodeOf(error);
      item._errorDiagnostic = diagnosticOf(error);
      return finish();
    }
    item.retrievalMs = retrieval.retrievalMs;
    item.contextSimilarity = retrieval.contextSimilarity;
    item.chunksRequested = retrieval.topK;
    privateData.contextSimilarity = retrieval.contextSimilarity;

    const assembled = applyContextStrategy({
      strategy,
      question: question.question,
      hits: retrieval.hits,
    });
    for (const chunk of assembled.chunks) {
      privateData.chunkMeta.set(chunk.chunk_id, {
        file: chunk.file ?? null,
        section: chunk.section ?? null,
        lines: chunk.lines ?? null,
        rank: chunk.rank ?? null,
      });
    }
    item.chunksUsed = assembled.chunksUsed;
    item.chunksDropped = assembled.chunksDropped;
    item.chunksTruncated = assembled.chunksTruncated;
    item.chunkChars = assembled.chunkChars;
    item.truncatedChunkIds = assembled.chunks
      .filter((chunk) => chunk.truncated && strategy !== 'extractive')
      .map((chunk) => chunk.chunk_id);
    item.compressedChunkIds = assembled.chunks
      .filter((chunk) => chunk.truncated && strategy === 'extractive')
      .map((chunk) => chunk.chunk_id);
    const basePrompt = buildUserPrompt({
      question: question.question,
      chunks: assembled.chunks,
    });
    item.promptChars = basePrompt.length;
    item.estimatedPromptTokens = Math.ceil(basePrompt.length / 3);

    const applyForcedAbstain = (reason) => {
      const structured = canonicalAbstain(WEAK_CONTEXT_CLARIFICATION);
      item.status = 'abstain';
      item.abstainReason = reason;
      item.schemaValid = true;
      item.formatOk = true;
      item.clarificationPresent = true;
      item.sourceCount = 0;
      item.quoteCount = 0;
      item.quoteVerification = 'none';
      privateData.structured = structured;
      privateData.detail = { reason };
      if (question.kind === 'control') {
        item.semanticMatch = 0;
        item.semanticMatchPass = false;
        item._factRecall = 0;
      }
      return finish();
    };

    if (retrieval.hits.length === 0) return applyForcedAbstain('empty_context');
    if (isWeakContext(retrieval.contextSimilarity, config.abstainThreshold)) {
      return applyForcedAbstain('weak_context');
    }
    onPrefill?.(Math.ceil(basePrompt.length / 3));

    let generator;
    try {
      generator = this.selectGenerator(mode);
    } catch (error) {
      item.status = 'error';
      item.errorCode = errorCodeOf(error);
      item._errorDiagnostic = diagnosticOf(error);
      return finish();
    }
    privateData.generator = generatorInfo(generator);

    let attempt = 0;
    const retryCodes = [];
    let lastParsed = null;
    let lastVerification = null;
    let lastPromptChars = basePrompt.length;
    let lastPromptTokens = null;
    let lastCompletionTokens = null;
    let lastFinishKind = 'none';
    let lastDoneReason = null;
    let lastSource = null;
    let lastTtft = null;
    let lastLoad = null;
    let lastReasoning = 0;
    let lastError = null; // { code, diagnostic }
    let accepted = null;

    while (attempt < PINNED_RETRY_MAX + 1) {
      attempt += 1;
      const promptSuffix = attempt === 1 ? '' : `\n\n${buildRepairLine(retryCodes)}`;
      const promptText = `${basePrompt}${promptSuffix}`;
      lastPromptChars = promptText.length;
      const generationStarted = this.monotonic();
      onAttempt?.(attempt);
      let result;
      try {
        result = await generator.generate({
          question: question.question,
          chunks: assembled.chunks,
          promptSuffix,
          signal,
          onDelta: (text) => onDelta?.(text, attempt),
        });
      } catch (error) {
        item.generationMs += Math.max(0, Math.round(this.monotonic() - generationStarted));
        item.attempts = attempt;
        item.retryCount = attempt - 1;
        item.retryCodes = [...retryCodes];
        item.lastFormatError = lastError?.code ?? null;
        item.status = 'error';
        item.errorCode = scenario === 'cloud'
          && error instanceof LlmError
          && error.kind === 'provider'
          ? 'cloud_unavailable'
          : errorCodeOf(error);
        item._errorDiagnostic = diagnosticOf(error);
        privateData.detail = { error: item.errorCode };
        return finish();
      }
      item.generationMs += Math.max(0, Math.round(this.monotonic() - generationStarted));
      item.attempts = attempt;
      item.retryCount = attempt - 1;
      item.retryCodes = [...retryCodes];
      lastPromptTokens = result.promptTokens;
      lastCompletionTokens = result.completionTokens;
      lastFinishKind = result.finishKind;
      lastDoneReason = result.doneReason;
      lastSource = result.promptTokensSource;
      lastTtft = result.ttftMs;
      lastLoad = result.loadDurationMs;
      lastReasoning = result.reasoningDeltaChars ?? 0;
      item.reasoningDeltaChars = lastReasoning;

      let retryCode = null;
      let diagnostic = null;
      let parsed = null;
      let verification = null;

      if (result.finishKind === 'length') {
        retryCode = 'finish_length';
      } else {
        try {
          const extraction = extractStructuredObject(result.text);
          const raw = extraction.value;
          if (raw?.status === 'answered'
              && (typeof raw.answer !== 'string' || raw.answer.trim().length === 0)) {
            retryCode = 'empty_answer';
          } else {
            parsed = validateStructuredAnswer(raw);
          }
        } catch (error) {
          retryCode = error instanceof SchemaError ? 'invalid_json' : 'invalid_json';
          diagnostic = diagnosticOf(error);
          // A parse failure whose diagnostic is a schema (not parse) shape is a
          // strict schema failure, not an unparseable JSON.
          if (error instanceof SchemaError && error.diagnostic?.stage === 'schema') {
            retryCode = 'schema_invalid';
          }
        }
      }

      if (!retryCode && parsed) {
        if (parsed.status === 'abstain') {
          accepted = { parsed, verification: null, abstain: 'generator_abstain' };
        } else {
          verification = verifyCitations({
            draftSources: parsed.sources,
            draftQuotes: parsed.quotes,
            hits: assembled.chunks,
          });
          lastVerification = verification;
          item.draftQuoteCount = verification.draftQuoteCount;
          item.verifiedQuoteCount = verification.verifiedQuoteCount;
          item.quoteCount = verification.quoteCount;
          item.unsupportedQuoteCount = verification.unsupportedQuoteCount;
          item.quoteVerification = verification.quoteVerification;
          item._finalUnsupportedQuoteCount = verification.finalUnsupportedQuoteCount;
          if (verification.sources.length === 0) {
            retryCode = 'answered_without_sources';
          } else if (verification.quotes.length === 0) {
            retryCode = 'answered_without_verified_quotes';
          } else {
            accepted = { parsed, verification, abstain: null };
          }
          lastParsed = parsed;
        }
      }

      if (accepted) break;
      if (!retryCode) retryCode = 'schema_invalid';
      retryCodes.push(retryCode);
      lastError = { code: retryCode, diagnostic };
      if (attempt >= PINNED_RETRY_MAX + 1) break;
    }

    item.promptChars = lastPromptChars;
    item.estimatedPromptTokens = Math.ceil(lastPromptChars / 3);
    item.promptTokens = lastPromptTokens;
    item.promptTokensSource = lastSource ?? (lastPromptTokens === null ? 'estimate' : 'native');
    item.completionTokens = lastCompletionTokens;
    item.finishKind = lastFinishKind;
    item.doneReason = lastDoneReason;
    item.ttftMs = lastTtft;
    item.loadDurationMs = lastLoad;
    item.reasoningDeltaChars = lastReasoning;
    item.reasoningOff = lastReasoning === 0;
    item.retryCodes = [...retryCodes];
    item.retryCount = Math.max(0, attempt - 1);

    if (accepted) {
      item.schemaValid = true;
      if (accepted.abstain) {
        item.status = 'abstain';
        item.abstainReason = 'generator_abstain';
        item.clarificationPresent = validateClarification(accepted.parsed.clarification) !== null;
        item.formatOk = answerPolicyOk(item, accepted.parsed);
        item.sourceCount = 0;
        item.quoteCount = 0;
        privateData.structured = accepted.parsed;
      } else {
        const { parsed, verification } = accepted;
        const structured = {
          status: 'answered',
          answer: parsed.answer,
          clarification: null,
          sources: verification.sources,
          quotes: verification.quotes,
        };
        item.status = 'answered';
        item.sourceCount = structured.sources.length;
        item.quoteCount = structured.quotes.length;
        item.verifiedQuoteCount = verification.verifiedQuoteCount;
        item.draftQuoteCount = verification.draftQuoteCount;
        item.unsupportedQuoteCount = verification.unsupportedQuoteCount;
        item.quoteVerification = verification.quoteVerification;
        item._finalUnsupportedQuoteCount = verification.finalUnsupportedQuoteCount;
        item.clarificationPresent = false;
        item.schemaValid = true;
        item.formatOk = answerPolicyOk(item, structured);
        privateData.structured = structured;
        privateData.verification = verification;
        if (question.kind === 'control') {
          const semantic = deterministicSemantic({
            requiredFacts: question.requiredFacts ?? [],
            answer: structured.answer,
          });
          item.semanticMatch = semantic.semanticMatch;
          item.semanticMatchPass = semantic.semanticMatchPass;
          item._factRecall = semantic.factRecall;
        }
      }
      return finish();
    }

    // Retry budget exhausted. Distinguish an invalid/truncated JSON failure
    // from an answered draft whose citations could not be verified.
    const answerLackedCitations = Boolean(
      lastParsed
      && lastVerification
      && (lastVerification.sources.length === 0 || lastVerification.quotes.length === 0),
    );
    if (answerLackedCitations) {
      const final = canonicalAbstain(WEAK_CONTEXT_CLARIFICATION);
      item.status = 'abstain';
      item.abstainReason = lastVerification.sources.length === 0
        ? 'no_sources'
        : 'no_verified_quotes';
      item.schemaValid = true;
      item.formatOk = true;
      item.clarificationPresent = true;
      item.generatorFormatFailures = true;
      item.sourceCount = 0;
      item.quoteCount = 0;
      item.quoteVerification = lastVerification.quoteVerification;
      item.draftQuoteCount = lastVerification.draftQuoteCount;
      item.verifiedQuoteCount = lastVerification.verifiedQuoteCount;
      item.unsupportedQuoteCount = lastVerification.unsupportedQuoteCount;
      item._finalUnsupportedQuoteCount = 0;
      if (question.kind === 'control') {
        item.semanticMatch = 0;
        item.semanticMatchPass = false;
        item._factRecall = 0;
      }
      privateData.structured = final;
      privateData.verification = lastVerification;
      return finish();
    }

    item.status = 'error';
    item.errorCode = lastFinishKind === 'length' ? 'truncated' : 'retry_exhausted';
    item.lastFormatError = lastError?.code ?? (lastFinishKind === 'length' ? 'finish_length' : null);
    item._errorDiagnostic = lastError?.diagnostic ?? null;
    item.formatOk = false;
    item.schemaValid = false;
    privateData.detail = { error: item.errorCode };
    return finish();
  }
}

/** API-safe error when the pipeline itself cannot produce an item. */
export function pipelineError(error) {
  if (error instanceof ApiError) return error;
  if (error instanceof RetrievalError) {
    return new ApiError(503, 'index_unavailable', 'retrieval-сервис не готов');
  }
  return new ApiError(500, 'internal', 'внутренняя ошибка Day 28 pipeline');
}
