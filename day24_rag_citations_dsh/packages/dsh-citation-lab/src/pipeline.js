import { ApiError, JudgeError, LlmError, RetrievalError, SchemaError } from './errors.js';
import { normalizeLlmDiagnostic } from './llm-diagnostics.js';
import { normalizeStructuredDiagnostic } from './structured-diagnostics.js';
import { deterministicSemantic } from './semantic.js';
import {
  contextSimilarity as computeContextSimilarity,
  isWeakContext,
  normalizeHits,
  WEAK_CONTEXT_CLARIFICATION,
} from './similarity.js';
import { canonicalAbstain, validateClarification } from './structured.js';
import { verifyCitations } from './quotes.js';
import { generatorInfo } from './generation.js';

export const ABSTAIN_REASONS = Object.freeze([
  'weak_context',
  'empty_context',
  'generator_abstain',
  'no_sources',
  'no_verified_quotes',
]);

export const RUN_ERROR_CODES = Object.freeze([
  'llm_error',
  'invalid_structured_answer',
  'judge_error',
  'service_error',
  'index_error',
  'question_invalid',
  'internal',
]);

/**
 * Map an evaluation exception to a closed-list run error code plus a
 * privacy-safe LLM diagnostic. Messages are deliberately dropped here.
 */
function normalizeDiagnostic(diagnostic) {
  if (!diagnostic || typeof diagnostic !== 'object') return null;
  if (Object.hasOwn(diagnostic, 'stage')
      || Object.hasOwn(diagnostic, 'shape')
      || Object.hasOwn(diagnostic, 'field')) {
    return normalizeStructuredDiagnostic(diagnostic);
  }
  return normalizeLlmDiagnostic(diagnostic);
}

function errorInfoOf(error) {
  if (error instanceof SchemaError) {
    return { code: 'invalid_structured_answer', diagnostic: error.diagnostic ?? null };
  }
  if (error instanceof JudgeError) {
    return { code: 'judge_error', diagnostic: error.diagnostic ?? null };
  }
  if (error instanceof LlmError) {
    return { code: 'llm_error', diagnostic: error.diagnostic ?? null };
  }
  if (error instanceof RetrievalError) {
    return {
      code: error.code === 'index_unknown' || error.code === 'unsupported_index_similarity'
        ? 'index_error'
        : 'service_error',
      diagnostic: null,
    };
  }
  if (typeof error?.code === 'string' && RUN_ERROR_CODES.includes(error.code)) {
    return { code: error.code, diagnostic: null };
  }
  return { code: 'internal', diagnostic: null };
}

export function emptyItem(question) {
  return {
    questionId: question?.id ?? null,
    kind: question?.kind ?? 'manual',
    status: 'error',
    expectedStatus: question?.expectedStatus ?? null,
    abstainReason: null,
    sourceCount: 0,
    draftQuoteCount: 0,
    verifiedQuoteCount: 0,
    quoteCount: 0,
    unsupportedQuoteCount: 0,
    quoteVerification: 'none',
    semanticMatch: null,
    semanticMatchPass: false,
    clarificationPresent: false,
    durationMs: 0,
    errorCode: null,
    // Private run-only fields; `_errorDiagnostic` is surfaced only through the
    // privacy-safe `errors` list, never through the item body.
    _errorDiagnostic: null,
    _factRecall: 0,
    _draftAnswered: false,
    _finalUnsupportedQuoteCount: 0,
  };
}

/** Snapshot item without text, private fields or draft details. */
export function publicItem(item) {
  return {
    questionId: item.questionId,
    kind: item.kind,
    status: item.status,
    expectedStatus: item.expectedStatus,
    abstainReason: item.abstainReason,
    sourceCount: item.sourceCount,
    draftQuoteCount: item.draftQuoteCount,
    verifiedQuoteCount: item.verifiedQuoteCount,
    quoteCount: item.quoteCount,
    unsupportedQuoteCount: item.unsupportedQuoteCount,
    quoteVerification: item.quoteVerification,
    semanticMatch: item.semanticMatch,
    semanticMatchPass: item.semanticMatchPass,
    clarificationPresent: item.clarificationPresent,
    durationMs: item.durationMs,
    errorCode: item.errorCode,
  };
}

function elapsed(startedAt, now) {
  const finished = now();
  return Math.max(0, finished - startedAt);
}

/**
 * One question through retrieval -> generation -> literal verification ->
 * metrics. The pipeline never exposes `answer`/`quotes`; only `POST /answer`
 * returns them, and only through {@link AnswerPipeline#answer}.
 */
export class AnswerPipeline {
  constructor(options = {}) {
    if (!options.retrieval) throw new Error('AnswerPipeline: retrieval обязателен');
    if (!options.generators) throw new Error('AnswerPipeline: generators обязательны');
    this.retrieval = options.retrieval;
    this.generators = options.generators;
    this.judge = options.judge ?? null;
    this.now = options.now ?? (() => Date.now());
  }

  async ensureIndex(config) {
    return this.retrieval.ensure([config.index]);
  }

  selectGenerator(config) {
    const generator = this.generators?.[config.generator] ?? null;
    if (!generator) throw new LlmError(`генератор ${config.generator} недоступен`);
    if (generator.available === false) {
      throw new LlmError(`генератор ${config.generator} недоступен`);
    }
    return generator;
  }

  async retrieve({ question, config }) {
    const payload = await this.retrieval.context({
      schema_version: 1,
      query: question,
      index: config.index,
      top_k: config.topK,
    });
    const hits = normalizeHits(payload.hits);
    return {
      hits,
      contextSimilarity: computeContextSimilarity(hits),
      durationMs: Number.isFinite(payload.duration_ms) ? payload.duration_ms : 0,
    };
  }

  /**
   * Evaluate one question for the matrix (control or trap) or for a manual
   * chat request (`kind=manual`, no metrics/judge). Returns the public item and
   * a private payload with the structured answer for `/answer` only.
   */
  async evaluateQuestion({
    question,
    config,
    withJudge = false,
    signal,
  }) {
    const startedAt = this.now();
    const item = emptyItem(question);
    const privateData = {
      structured: null,
      verification: null,
      contextSimilarity: 0,
      generator: null,
      draftAnswered: false,
      durationMs: 0,
    };

    const finishError = (code, diagnostic = null) => {
      item.status = 'error';
      item.errorCode = code;
      item._errorDiagnostic = normalizeDiagnostic(diagnostic);
      item.abstainReason = null;
      item.sourceCount = 0;
      item.draftQuoteCount = 0;
      item.verifiedQuoteCount = 0;
      item.quoteCount = 0;
      item.unsupportedQuoteCount = 0;
      item.quoteVerification = 'none';
      item.semanticMatch = null;
      item.semanticMatchPass = false;
      item.clarificationPresent = false;
      item._factRecall = 0;
      item._finalUnsupportedQuoteCount = 0;
      item.durationMs = elapsed(startedAt, this.now);
      privateData.durationMs = item.durationMs;
      return { item, private: privateData };
    };

    let hits;
    let similarity = 0;
    try {
      const retrieval = await this.retrieve({ question: question.question, config });
      hits = retrieval.hits;
      similarity = retrieval.contextSimilarity;
      privateData.contextSimilarity = similarity;
    } catch (error) {
      const info = errorInfoOf(error);
      return finishError(info.code, info.diagnostic);
    }

    const applyAbstain = (reason, clarification) => {
      item.status = 'abstain';
      item.abstainReason = reason;
      item.sourceCount = 0;
      item.quoteCount = 0;
      const structured = canonicalAbstain(clarification);
      item.clarificationPresent = validateClarification(structured.clarification) !== null;
      privateData.structured = structured;
      if (item.kind === 'control') {
        item.semanticMatch = 0;
        item.semanticMatchPass = false;
        item._factRecall = 0;
      }
      item.durationMs = elapsed(startedAt, this.now);
      privateData.durationMs = item.durationMs;
      return { item, private: privateData };
    };

    // The weak-context rule is separate, prior and generator-free (contract §8.1).
    if (hits.length === 0) {
      return applyAbstain('empty_context', WEAK_CONTEXT_CLARIFICATION);
    }
    if (isWeakContext(similarity, config.abstainThreshold)) {
      return applyAbstain('weak_context', WEAK_CONTEXT_CLARIFICATION);
    }

    let generator;
    try {
      generator = this.selectGenerator(config);
    } catch (error) {
      const info = errorInfoOf(error);
      return finishError(info.code, info.diagnostic);
    }
    privateData.generator = generatorInfo(generator);

    let draft;
    try {
      draft = await generator.generate({ question: question.question, hits, signal });
    } catch (error) {
      const info = errorInfoOf(error);
      return finishError(info.code, info.diagnostic);
    }
    // A generator is an internal component, but a malformed draft is still a
    // schema failure: it must never reach the citation layer as `answered`.
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)
        || (draft.status !== 'answered' && draft.status !== 'abstain')) {
      return finishError('invalid_structured_answer', {
        stage: 'schema',
        shape: 'generator_draft',
        field: null,
      });
    }

    if (draft.status === 'abstain') {
      return applyAbstain('generator_abstain', draft.clarification);
    }
    if (typeof draft.answer !== 'string'
        || !Array.isArray(draft.sources)
        || !Array.isArray(draft.quotes)) {
      return finishError('invalid_structured_answer', {
        stage: 'schema',
        shape: 'generator_draft',
        field: null,
      });
    }
    // The generator answered but declared nothing to cite: no answer is
    // allowed without a source (contract §6 rule 5).
    if (draft.sources.length === 0) {
      item._draftAnswered = true;
      item.quoteVerification = 'none';
      return applyAbstain('no_sources', WEAK_CONTEXT_CLARIFICATION);
    }

    // A draft answer is every generator's `answered`, even if verification or
    // cleanup later turns the final answer into abstain.
    item._draftAnswered = true;
    const verification = verifyCitations({
      draftSources: draft.sources,
      draftQuotes: draft.quotes,
      hits,
    });
    privateData.verification = verification;
    item.draftQuoteCount = verification.draftQuoteCount;
    item.verifiedQuoteCount = verification.verifiedQuoteCount;
    item.unsupportedQuoteCount = verification.unsupportedQuoteCount;
    item.quoteVerification = verification.quoteVerification;
    item._finalUnsupportedQuoteCount = verification.finalUnsupportedQuoteCount;

    // Contract §8.2 priority: no_sources is checked before no_verified_quotes.
    // With the §9 cleanup both can be empty (a sourceless/invalid quote drops
    // its source too), and that case is `no_sources`, not a quote-specific one.
    if (verification.sources.length === 0) {
      return applyAbstain('no_sources', WEAK_CONTEXT_CLARIFICATION);
    }
    if (verification.quotes.length === 0) {
      return applyAbstain('no_verified_quotes', WEAK_CONTEXT_CLARIFICATION);
    }

    const structured = {
      status: 'answered',
      answer: draft.answer,
      clarification: null,
      sources: verification.sources,
      quotes: verification.quotes,
    };
    item.status = 'answered';
    item.sourceCount = verification.sources.length;
    item.quoteCount = verification.quotes.length;
    item.clarificationPresent = false;
    privateData.structured = structured;

    if (item.kind === 'control') {
      if (withJudge && config.judgeMode === 'llm') {
        try {
          if (!this.judge || this.judge.available === false) {
            throw new JudgeError('judge: LLM service недоступен');
          }
          const judged = await this.judge.judge({
            question: question.question,
            expectedAnswer: question.expectedAnswer,
            requiredFacts: question.requiredFacts ?? [],
            answer: structured.answer,
            signal,
          });
          item.semanticMatch = judged.semanticMatch;
          item.semanticMatchPass = judged.semanticMatchPass;
          // `meanFactRecall` stays the deterministic lexical recall even in
          // the judge series; the judge verdict feeds `semanticMatch` only.
          item._factRecall = deterministicSemantic({
            requiredFacts: question.requiredFacts ?? [],
            answer: structured.answer,
          }).factRecall;
        } catch (error) {
          // Any judge failure is `judge_error`; it never falls back to the
          // deterministic score (contract §10.3).
          const diagnostic = error instanceof JudgeError
            ? error.diagnostic
            : null;
          return finishError('judge_error', diagnostic);
        }
      } else {
        const semantic = deterministicSemantic({
          requiredFacts: question.requiredFacts ?? [],
          answer: structured.answer,
        });
        item.semanticMatch = semantic.semanticMatch;
        item.semanticMatchPass = semantic.semanticMatchPass;
        item._factRecall = semantic.factRecall;
      }
    }

    item.durationMs = elapsed(startedAt, this.now);
    privateData.durationMs = item.durationMs;
    return { item, private: privateData };
  }

  /**
   * Manual chat answer (`POST /answer`): same retrieval/generation/verification
   * rules, no control/trap metrics and no judge. The structured answer is the
   * only text ever returned; nothing is persisted.
   */
  async answer({ question, config, signal }) {
    const manual = {
      id: null,
      kind: 'manual',
      question,
      expectedStatus: null,
      expectedAnswer: null,
      requiredFacts: [],
    };
    const { item, private: payload } = await this.evaluateQuestion({
      question: manual,
      config,
      withJudge: false,
      signal,
    });
    if (item.status === 'error') {
      // Retrieval not-ready/index failures are retryable service state, not an
      // internal answer failure (contract §12.7 uses 503 index_unavailable).
      if (item.errorCode === 'service_error' || item.errorCode === 'index_error') {
        throw new ApiError(
          503,
          'index_unavailable',
          'retrieval-сервис для выбранного индекса не готов',
        );
      }
      throw new ApiError(500, 'internal', 'не удалось сформировать ответ Citation Lab');
    }
    return {
      structured: payload.structured,
      verification: payload.verification
        ? {
          quoteVerification: payload.verification.quoteVerification,
          draftQuoteCount: payload.verification.draftQuoteCount,
          verifiedQuoteCount: payload.verification.verifiedQuoteCount,
          quoteCount: payload.verification.quoteCount,
          unsupportedQuoteCount: payload.verification.unsupportedQuoteCount,
          finalUnsupportedQuoteCount: payload.verification.finalUnsupportedQuoteCount,
        }
        : {
          quoteVerification: 'none',
          draftQuoteCount: 0,
          verifiedQuoteCount: 0,
          quoteCount: 0,
          unsupportedQuoteCount: 0,
          finalUnsupportedQuoteCount: 0,
        },
      retrieval: {
        index: config.index,
        topK: config.topK,
        contextSimilarity: payload.contextSimilarity,
      },
      generator: payload.generator ?? generatorInfo(this.generators?.[config.generator]),
      abstainReason: item.abstainReason,
      durationMs: payload.durationMs,
    };
  }
}
