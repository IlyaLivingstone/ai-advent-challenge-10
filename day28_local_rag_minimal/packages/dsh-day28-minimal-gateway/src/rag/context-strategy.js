import {
  EXTRACTIVE_WINDOW_CHARS,
  MIN_QUOTE_CHARS,
  PINNED_TOP_K,
  TRUNCATE_CHARS,
} from './state.js';
import { contentTokens, intersectionSize } from './tokens.js';

export const STRATEGIES = Object.freeze(['full', 'topk3', 'truncate', 'extractive']);

const SENTENCE_PATTERN = /[^.!?]+[.!?]+|[^.!?]+$/g;

/** Top-K requested from retrieval for one strategy (`topk3` asks for 3). */
export function retrievalTopK(strategy) {
  return strategy === 'topk3' ? 3 : PINNED_TOP_K;
}

/**
 * Split text into sentences while keeping absolute offsets, so every window is
 * a contiguous substring of the original chunk (contract §5.5). Leading
 * whitespace is excluded; trailing whitespace is excluded but the punctuation
 * stays inside the span.
 */
export function splitSentencesWithOffsets(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const result = [];
  SENTENCE_PATTERN.lastIndex = 0;
  let match;
  while ((match = SENTENCE_PATTERN.exec(normalized)) !== null) {
    const raw = match[0];
    const leading = raw.length - raw.trimStart().length;
    const start = match.index + leading;
    const end = match.index + raw.length;
    const sentence = normalized.slice(start, end).trimEnd();
    if (sentence.length > 0) {
      result.push({ start, end: start + sentence.length, text: sentence });
    }
  }
  return result;
}

/**
 * Truncate one chunk to a prefix of at most 500 characters, cutting after the
 * last sentence terminator followed by whitespace or the window end. With no
 * terminator the prefix is hard-cut at 500; the result is always a contiguous
 * prefix of the chunk so literal quote verification stays valid.
 */
export function truncateChunkText(text) {
  if (typeof text !== 'string') return { text: '', changed: false, fallback: false };
  if (text.length <= TRUNCATE_CHARS) return { text, changed: false, fallback: false };
  const window = text.slice(0, TRUNCATE_CHARS);
  const boundary = /[.!?](?=\s|$)/g;
  let cut = -1;
  let match;
  while ((match = boundary.exec(window)) !== null) cut = match.index + 1;
  const candidate = (cut > 0 ? window.slice(0, cut) : window).trimEnd();
  if (candidate.length < MIN_QUOTE_CHARS) {
    return { text, changed: false, fallback: true };
  }
  return { text: candidate, changed: candidate !== text, fallback: false };
}

/**
 * Deterministic extractive compression (Day 9 idea adapted to RAG chunks):
 * choose the contiguous window of 1..3 adjacent sentences (length <= 600) with
 * the best question-token coverage. Ties: more matched tokens, then longer
 * window, then earlier start. No LLM, no paraphrase, no non-adjacent glue.
 */
export function extractChunkText(text, questionTokens) {
  if (typeof text !== 'string') {
    return { text: '', changed: false, fallback: false };
  }
  const sentences = splitSentencesWithOffsets(text);
  if (sentences.length === 0) {
    return { text, changed: false, fallback: true };
  }
  const candidates = [];
  for (let start = 0; start < sentences.length; start += 1) {
    for (let size = 1; size <= 3; size += 1) {
      const endIndex = start + size - 1;
      if (endIndex >= sentences.length) break;
      const windowStart = sentences[start].start;
      const windowEnd = sentences[endIndex].end;
      const length = windowEnd - windowStart;
      if (length > EXTRACTIVE_WINDOW_CHARS) break;
      const windowText = text.slice(windowStart, windowEnd).trimEnd();
      const tokens = contentTokens(windowText);
      const matched = intersectionSize(questionTokens, tokens);
      const score = questionTokens.size > 0 ? matched / questionTokens.size : 0;
      candidates.push({
        start: windowStart,
        end: windowEnd,
        length,
        matched,
        score,
        text: windowText,
      });
    }
  }
  if (candidates.length === 0) {
    // The first sentence itself is longer than the window: keep it entirely.
    const first = text.slice(sentences[0].start, sentences[0].end).trimEnd();
    return {
      text: first,
      changed: first !== text,
      fallback: first.length < MIN_QUOTE_CHARS,
    };
  }
  const maxScore = Math.max(...candidates.map((entry) => entry.score));
  let pool = candidates;
  if (maxScore === 0) {
    // No lexical overlap: take the first window that fits (enumerated from the
    // chunk start), so the choice is deterministic and contiguous.
    const firstFitting = candidates.filter((entry) => entry.length <= EXTRACTIVE_WINDOW_CHARS);
    pool = firstFitting.length > 0 ? firstFitting : candidates;
    pool.sort((left, right) => left.start - right.start || left.length - right.length);
    const chosen = pool[0];
    if (chosen.text.length < MIN_QUOTE_CHARS) {
      return { text, changed: false, fallback: true };
    }
    return { text: chosen.text, changed: chosen.text !== text, fallback: false };
  }
  pool = candidates.filter((entry) => entry.score === maxScore);
  pool.sort((left, right) => (
    right.matched - left.matched
    || right.length - left.length
    || left.start - right.start
  ));
  const chosen = pool[0];
  if (chosen.text.length < MIN_QUOTE_CHARS) {
    return { text, changed: false, fallback: true };
  }
  return { text: chosen.text, changed: chosen.text !== text, fallback: false };
}

/**
 * Apply one context strategy to retrieved hits. The full chunk text stays
 * available for literal quote verification; `effectiveText` is what enters the
 * prompt. Compression is always a contiguous substring of the full text.
 */
export function applyContextStrategy({ strategy, question, hits }) {
  if (!STRATEGIES.includes(strategy)) {
    throw new Error(`неизвестная context strategy: ${String(strategy)}`);
  }
  const questionTokens = strategy === 'extractive'
    ? contentTokens(question)
    : new Set();
  const chunks = [];
  let chunkChars = 0;
  let fullChars = 0;
  let chunksTruncated = 0;
  let compressionFallbackCount = 0;

  for (const hit of hits) {
    const fullText = typeof hit.text === 'string' ? hit.text : '';
    fullChars += fullText.length;
    let effectiveText = fullText;
    let changed = false;
    let fallback = false;
    if (strategy === 'truncate') {
      ({ text: effectiveText, changed, fallback } = truncateChunkText(fullText));
    } else if (strategy === 'extractive') {
      ({ text: effectiveText, changed, fallback } = extractChunkText(fullText, questionTokens));
    }
    if (fallback) compressionFallbackCount += 1;
    if (changed) chunksTruncated += 1;
    chunkChars += effectiveText.length;
    chunks.push({
      ...hit,
      effectiveText,
      effectiveChars: effectiveText.length,
      originalChars: fullText.length,
      truncated: changed,
      compressionFallback: fallback,
    });
  }

  return {
    strategy,
    chunks,
    chunkChars,
    fullChars,
    chunksRequested: retrievalTopK(strategy),
    chunksUsed: chunks.length,
    chunksDropped: strategy === 'topk3' ? Math.max(0, PINNED_TOP_K - chunks.length) : 0,
    chunksTruncated,
    compressionFallbackCount,
  };
}
