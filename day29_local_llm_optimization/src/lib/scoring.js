import { loadDay28Core } from './day28.js';

/**
 * Day 29 scoring uses the frozen Day 28 semantics directly:
 *  - strict five-key schema and canonical abstain (`structured.js`),
 *  - literal quote verification against the retrieved chunk text (`quotes.js`),
 *  - deterministic required-fact coverage (`semantic.js`).
 *
 * This class only adds the Day 29 retry classification and the manual-review
 * basis. It never repairs a model answer beyond what Day 28 allows.
 */
export class Scorer {
  constructor({ modules }) {
    this.structured = modules.structured;
    this.quotes = modules.quotes;
    this.semantic = modules.semantic;
    this.similarity = modules.similarity;
    this.generation = modules.generation;
  }

  static async create(env = process.env) {
    const { paths, modules } = await loadDay28Core(env);
    return { scorer: new Scorer({ modules }), day28Paths: paths, modules };
  }

  /** Deterministic Day 28 user prompt: question + citable chunk blocks. */
  buildUserPrompt({ question, chunks, promptSuffix = '' }) {
    return this.generation.buildUserPrompt({ question, chunks, promptSuffix });
  }

  buildRepairLine(codes) {
    return this.generation.buildRepairLine(codes);
  }

  /** Full-context strategy: every retrieved chunk enters the prompt verbatim. */
  prepareChunks(hits) {
    return hits.map((hit) => ({
      ...hit,
      effectiveText: hit.text,
      effectiveChars: hit.text.length,
      originalChars: hit.text.length,
      truncated: false,
    }));
  }

  contextSimilarity(hits) {
    return this.similarity.contextSimilarity(hits);
  }

  isWeakContext(similarity, threshold) {
    return this.similarity.isWeakContext(similarity, threshold);
  }

  factCoverage(requiredFacts, answer) {
    if (!Array.isArray(requiredFacts) || requiredFacts.length === 0) {
      return { factRecall: 0, semanticMatch: 0, semanticMatchPass: false };
    }
    return this.semantic.deterministicSemantic({ requiredFacts, answer });
  }

  /**
   * Evaluate one model output against the strict schema and the retrieved
   * chunks. Returns either a retry-worthy failure or an accepted answer.
   *
   * `chunks` must be the exact chunk records that were placed in the prompt
   * (including `text`), because quote verification is a literal-substring
   * check against that text.
   */
  evaluateAttempt({ question, chunks, text, finishKind }) {
    if (finishKind === 'length') {
      return { retryCode: 'finish_length', diagnostic: null };
    }
    let extraction;
    try {
      extraction = this.structured.extractStructuredObject(text);
    } catch (error) {
      const stage = error?.diagnostic?.stage ?? null;
      return {
        retryCode: stage === 'schema' ? 'schema_invalid' : 'invalid_json',
        diagnostic: error?.diagnostic ?? null,
      };
    }
    const raw = extraction.value;
    if (raw?.status === 'answered'
        && (typeof raw.answer !== 'string' || raw.answer.trim().length === 0)) {
      return { retryCode: 'empty_answer', diagnostic: null };
    }
    let parsed;
    try {
      parsed = this.structured.validateStructuredAnswer(raw);
    } catch (error) {
      return { retryCode: 'schema_invalid', diagnostic: error?.diagnostic ?? null };
    }
    if (parsed.status === 'abstain') {
      return {
        accepted: {
          status: 'abstain',
          answer: parsed.answer,
          clarification: parsed.clarification,
          sources: [],
          quotes: [],
          verification: null,
          answerText: parsed.answer,
          quoteTexts: [],
          semantic: { factRecall: 0, semanticMatch: 0, semanticMatchPass: false },
        },
      };
    }
    const verification = this.quotes.verifyCitations({
      draftSources: parsed.sources,
      draftQuotes: parsed.quotes,
      hits: chunks,
    });
    if (verification.sources.length === 0) {
      return { retryCode: 'answered_without_sources', verification };
    }
    if (verification.quotes.length === 0) {
      return { retryCode: 'answered_without_verified_quotes', verification };
    }
    return {
      accepted: {
        status: 'answered',
        answer: parsed.answer,
        clarification: null,
        sources: verification.sources,
        quotes: verification.quotes,
        verification,
        answerText: parsed.answer,
        quoteTexts: verification.quotes.map((quote) => quote.quote),
        semantic: this.factCoverage(question.requiredFacts, parsed.answer),
      },
    };
  }

  /** Canonical forced abstain (weak/empty context); no model call is made. */
  forcedAbstain(reason) {
    const clarification = this.similarity.WEAK_CONTEXT_CLARIFICATION;
    return {
      status: 'abstain',
      answer: this.structured.ABSTAIN_ANSWER,
      clarification,
      sources: [],
      quotes: [],
      verification: null,
      answerText: this.structured.ABSTAIN_ANSWER,
      quoteTexts: [],
      semantic: { factRecall: 0, semanticMatch: 0, semanticMatchPass: false },
      reason,
    };
  }
}
