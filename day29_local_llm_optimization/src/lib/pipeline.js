import { generationErrorCode } from './generator.js';

export const RETRYABLE_CODES = Object.freeze([
  'invalid_json',
  'schema_invalid',
  'empty_answer',
  'answered_without_sources',
  'answered_without_verified_quotes',
  'finish_length',
]);

/** Item failures that are counted as errors (evaluation §errors). */
export const TERMINAL_ERROR_CODES = Object.freeze([
  'timeout',
  'transport',
  'provider',
  'model_missing',
  'aborted',
  'retrieval',
  'context_truncated',
]);

/** Schema/format failure after the retry budget: incorrect, but not an error. */
export const FORMAT_EXHAUSTED_CODE = 'retry_exhausted';

export function isTerminalError(code) {
  return TERMINAL_ERROR_CODES.includes(code);
}

export function detectContextOverflowText(text) {
  if (typeof text !== 'string' || text.length === 0) return false;
  return /context (length|window)|input length exceeds|too many tokens|n_ctx/i.test(text);
}

export const CORRECTNESS_BASIS =
  'manual verdict on strict-format answer (headline); '
  + 'auto = strict format + status=answered + fact_recall>=0.8 + no context truncation';

function round2(value) {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

export function emptyItem({ config, question, itemIndex, topK = 5 }) {
  return {
    configId: config.id,
    questionId: question.id,
    itemIndex,
    kind: 'control',
    expectedStatus: 'answered',
    modelTag: config.model_tag,
    promptId: config.prompt_id,
    status: 'error',
    forcedAbstain: false,
    abstainReason: null,
    contextSimilarity: null,
    formatOk: false,
    schemaValid: false,
    clarificationPresent: false,
    sourceCount: 0,
    quoteCount: 0,
    draftQuoteCount: 0,
    verifiedQuoteCount: 0,
    unsupportedQuoteCount: 0,
    quoteVerification: 'none',
    factRecall: 0,
    semanticMatch: 0,
    semanticMatchPass: false,
    autoCorrect: false,
    manualVerdict: null,
    retryExhausted: false,
    generatorFormatFailures: false,
    attempts: 0,
    retryCount: 0,
    retryCodes: [],
    systemPromptChars: 0,
    userPromptChars: 0,
    promptChars: 0,
    chunkChars: 0,
    chunksRequested: topK,
    chunksUsed: 0,
    estimatedPromptTokens: 0,
    promptTokens: null,
    promptTokensSource: null,
    completionTokens: null,
    finishKind: 'none',
    doneReason: null,
    numCtx: config.num_ctx,
    numPredict: config.num_predict,
    promptBudgetTokens: config.num_ctx - config.num_predict,
    promptHardLimitTokens: config.num_ctx,
    budgetFits: null,
    budgetExceeded: false,
    headroomTokens: null,
    utilization: null,
    contextTruncated: false,
    truncationReason: null,
    thinkingChars: 0,
    retrievalMs: 0,
    generationMs: 0,
    verifyMs: 0,
    llmLatencyMs: 0,
    e2eLatencyMs: 0,
    ttftMs: null,
    genTpsNative: null,
    genTpsWall: null,
    genTpsDivergencePct: null,
    promptEvalTps: null,
    errorCode: null,
    errorClass: null,
    lastFormatError: null,
    attemptsDetail: [],
    correctnessBasis: CORRECTNESS_BASIS,
    startedAt: null,
    finishedAt: null,
  };
}

function applyTruncation(item, { promptTokens, estimated, numCtx }) {
  if (promptTokens !== null && promptTokens >= numCtx) {
    item.contextTruncated = true;
    item.truncationReason = 'prompt_eval_count_ge_num_ctx';
    return true;
  }
  if (promptTokens !== null && estimated > numCtx && promptTokens < 0.9 * estimated) {
    item.contextTruncated = true;
    item.truncationReason = 'estimated_prompt_tokens_exceed_native_count';
    return true;
  }
  return false;
}

/**
 * One control question for one configuration:
 * retrieval replay -> prompt assembly -> native generation with the frozen
 * retry budget -> strict validation -> metrics.
 *
 * Returns `{ item, privateAnswer }`. `item` is privacy-safe (ids, scores,
 * timings, counts, hashes); `privateAnswer` carries the text for the manual
 * review file only.
 */
export async function runItem({
  config,
  question,
  itemIndex,
  prompt,
  scorer,
  retrieval,
  generator,
  abstainThreshold,
  maxAttempts,
  topK = 5,
  signal,
  log = () => {},
}) {
  const item = emptyItem({ config, question, itemIndex, topK });
  const startedAt = Date.now();
  item.startedAt = new Date(startedAt).toISOString();
  const privateAnswer = {
    configId: config.id,
    questionId: question.id,
    question: question.question,
    expectedStatus: 'answered',
    status: null,
    answer: null,
    clarification: null,
    sources: [],
    quotes: [],
  };
  let verifyMs = 0;
  let generationMs = 0;
  let accepted = null;

  const finish = () => {
    item.finishedAt = new Date().toISOString();
    item.generationMs = Math.round(generationMs);
    item.verifyMs = Math.round(verifyMs);
    item.llmLatencyMs = Math.round(generationMs + verifyMs);
    item.e2eLatencyMs = Math.round(item.retrievalMs + generationMs + verifyMs);
    const budget = item.promptBudgetTokens;
    const tokens = item.promptTokens;
    item.budgetFits = tokens === null ? null : tokens <= budget;
    item.budgetExceeded = tokens !== null && tokens > budget;
    item.headroomTokens = tokens === null ? null : budget - tokens;
    item.utilization = tokens === null || budget <= 0 ? null : Math.round((tokens / budget) * 1e6) / 1e6;
    if (accepted) {
      item.status = accepted.status;
      item.abstainReason = accepted.status === 'abstain'
        ? (accepted.reason ?? 'generator_abstain')
        : null;
      item.formatOk = true;
      item.schemaValid = true;
      item.clarificationPresent = accepted.status === 'abstain';
      item.sourceCount = accepted.sources.length;
      item.quoteCount = accepted.quotes.length;
      item.draftQuoteCount = accepted.verification?.draftQuoteCount ?? 0;
      item.verifiedQuoteCount = accepted.verification?.verifiedQuoteCount ?? 0;
      item.unsupportedQuoteCount = accepted.verification?.unsupportedQuoteCount ?? 0;
      item.quoteVerification = accepted.verification?.quoteVerification ?? 'none';
      item.factRecall = round2(accepted.semantic.factRecall);
      item.semanticMatch = round2(accepted.semantic.semanticMatch);
      item.semanticMatchPass = accepted.semantic.semanticMatchPass === true;
      item.autoCorrect = accepted.status === 'answered'
        && item.formatOk
        && item.factRecall >= 0.8
        && item.contextTruncated === false;
      privateAnswer.status = accepted.status;
      privateAnswer.answer = accepted.answerText;
      privateAnswer.clarification = accepted.clarification;
      privateAnswer.sources = accepted.sources;
      privateAnswer.quotes = accepted.quotes;
    } else {
      item.status = 'error';
      item.errorClass = isTerminalError(item.errorCode) ? 'terminal' : 'format';
      item.autoCorrect = false;
    }
    return { item, privateAnswer };
  };

  // 1. Retrieval replay.
  let retrievalResult;
  try {
    retrievalResult = await retrieval.context({
      questionId: question.id,
      question: question.question,
    });
  } catch (error) {
    item.status = 'error';
    item.errorCode = 'retrieval';
    item.errorClass = 'terminal';
    return finish();
  }
  item.retrievalMs = Math.max(0, Math.round(retrievalResult.retrievalMs ?? 0));
  item.contextSimilarity = retrievalResult.contextSimilarity;
  const hits = retrievalResult.hits;
  item.chunksUsed = hits.length;
  item.chunkChars = hits.reduce((sum, hit) => sum + hit.text.length, 0);

  // 2. Forced abstain keeps the Day 28 weak-context rule: the model is not
  // called, the item is answerable in the dataset and counts as wrong_abstain.
  if (hits.length === 0) {
    accepted = scorer.forcedAbstain('empty_context');
    item.forcedAbstain = true;
    return finish();
  }
  if (scorer.isWeakContext(item.contextSimilarity, abstainThreshold)) {
    accepted = scorer.forcedAbstain('weak_context');
    item.forcedAbstain = true;
    return finish();
  }

  const chunks = scorer.prepareChunks(hits);
  const basePrompt = scorer.buildUserPrompt({ question: question.question, chunks });
  item.systemPromptChars = prompt.chars;
  item.userPromptChars = basePrompt.length;
  item.promptChars = prompt.chars + basePrompt.length;
  item.estimatedPromptTokens = Math.ceil(item.promptChars / 3);

  const retryCodes = [];
  let lastFormatError = null;
  let lastVerification = null;
  let lastLackedCitations = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (signal?.aborted) {
      item.status = 'error';
      item.errorCode = 'aborted';
      item.errorClass = 'terminal';
      break;
    }
    const suffix = attempt === 1 ? '' : `\n\n${scorer.buildRepairLine(retryCodes)}`;
    const userPrompt = `${basePrompt}${suffix}`;
    const estimatedAttempt = Math.ceil((prompt.chars + userPrompt.length) / 3);
    item.attempts = attempt;
    item.retryCount = attempt - 1;
    item.retryCodes = [...retryCodes];
    const wallStarted = performance.now();
    let result;
    try {
      // eslint-disable-next-line no-await-in-loop
      result = await generator.generate({
        system: prompt.text,
        user: userPrompt,
        signal,
      });
    } catch (error) {
      const wallMs = Math.max(0, performance.now() - wallStarted);
      generationMs += wallMs;
      const code = generationErrorCode(error);
      item.attemptsDetail.push({
        attempt,
        ttftMs: null,
        wallMs: Math.round(wallMs),
        promptTokens: null,
        completionTokens: null,
        finishKind: 'none',
        doneReason: null,
        retryCode: null,
        errorCode: code,
      });
      item.status = 'error';
      item.errorCode = error?.contextOverflow === true || detectContextOverflowText(error?.message)
        ? 'context_truncated'
        : code;
      item.errorClass = 'terminal';
      if (item.errorCode === 'context_truncated') {
        item.contextTruncated = true;
        item.truncationReason = 'ollama_context_error';
      }
      return finish();
    }
    const wallMs = Math.max(0, performance.now() - wallStarted);
    generationMs += wallMs;
    item.thinkingChars += result.thinkingChars ?? 0;
    const detail = {
      attempt,
      ttftMs: result.ttftMs === null ? null : Math.round(result.ttftMs),
      wallMs: Math.round(wallMs),
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      promptEvalDurationMs: result.promptEvalDurationMs,
      evalDurationMs: result.evalDurationMs,
      loadDurationMs: result.loadDurationMs,
      totalDurationMs: result.totalDurationMs,
      genTpsNative: result.genTpsNative,
      genTpsWall: result.genTpsWall,
      promptEvalTps: result.promptEvalTps,
      genTpsDivergencePct: result.genTpsDivergencePct,
      finishKind: result.finishKind,
      doneReason: result.doneReason,
      retryCode: null,
      errorCode: null,
    };
    item.attemptsDetail.push(detail);

    // Native token counts of the latest attempt are the metric of record.
    item.promptTokens = result.promptTokens;
    item.promptTokensSource = result.promptTokensSource;
    item.completionTokens = result.completionTokens;
    item.finishKind = result.finishKind;
    item.doneReason = result.doneReason;
    item.ttftMs = detail.ttftMs;
    item.genTpsNative = result.genTpsNative;
    item.genTpsWall = result.genTpsWall;
    item.genTpsDivergencePct = result.genTpsDivergencePct;
    item.promptEvalTps = result.promptEvalTps;

    // Hard context truncation is invalid for the deployment, not a retry.
    if (applyTruncation(item, {
      promptTokens: result.promptTokens,
      estimated: estimatedAttempt,
      numCtx: config.num_ctx,
    })) {
      item.status = 'error';
      item.errorCode = 'context_truncated';
      item.errorClass = 'terminal';
      detail.errorCode = 'context_truncated';
      return finish();
    }

    const evaluateStarted = performance.now();
    const evaluation = scorer.evaluateAttempt({
      question,
      chunks,
      text: result.text,
      finishKind: result.finishKind,
    });
    verifyMs += Math.max(0, performance.now() - evaluateStarted);

    if (evaluation.accepted) {
      accepted = evaluation.accepted;
      break;
    }
    const retryCode = evaluation.retryCode;
    retryCodes.push(retryCode);
    detail.retryCode = retryCode;
    item.retryCodes = [...retryCodes];
    lastFormatError = retryCode;
    if (retryCode === 'answered_without_sources' || retryCode === 'answered_without_verified_quotes') {
      lastLackedCitations = true;
      lastVerification = evaluation.verification ?? null;
    } else {
      lastLackedCitations = false;
      lastVerification = null;
    }
    log(`[item] ${config.id}/${question.id} попытка ${attempt}: ${retryCode}`);
  }

  item.retryCodes = [...retryCodes];
  item.lastFormatError = lastFormatError;

  if (!accepted) {
    if (item.status === 'error' && item.errorCode !== null) {
      // terminal error already recorded
      return finish();
    }
    if (lastLackedCitations) {
      // Day 28 semantics: an answered draft whose literal citations could not
      // be verified never becomes a public answer; it degrades to the canonical
      // abstain and is counted as wrong_abstain by the manual review.
      accepted = scorer.forcedAbstain(
        lastVerification?.sources.length === 0 ? 'no_sources' : 'no_verified_quotes',
      );
      item.forcedAbstain = false;
      item.generatorFormatFailures = true;
      item.retryExhausted = true;
      return finish();
    }
    item.status = 'error';
    item.errorCode = FORMAT_EXHAUSTED_CODE;
    item.errorClass = 'format';
    item.retryExhausted = true;
    return finish();
  }

  return finish();
}

/** Public counter helper used by aggregation and tests. */
export function itemTokenTotals(items) {
  return {
    promptTokens: items.reduce((sum, item) => sum + (item.promptTokens ?? 0), 0),
    completionTokens: items.reduce((sum, item) => sum + (item.completionTokens ?? 0), 0),
  };
}

export function errorCodeOfItem(item) {
  return item.errorCode ?? (item.status === 'error' ? 'internal' : null);
}
