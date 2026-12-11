import {
  MAX_QUOTE_CHARS,
  MAX_QUOTES,
  MIN_QUOTE_CHARS,
} from './state.js';

export const QUOTE_ERROR_CODES = Object.freeze([
  'invalid_unknown_chunk',
  'invalid_not_literal',
  'invalid_quote_without_source',
  'invalid_quote_length',
  'invalid_too_many_quotes',
  'invalid_duplicate_quote',
]);

/**
 * `chunkText`: Unicode NFC, `\r\n`/`\r` -> `\n`. No whitespace collapsing,
 * trimming, lower-casing or markdown removal (contract §9.1).
 */
export function normalizeChunkText(text) {
  if (typeof text !== 'string') return '';
  return text.normalize('NFC').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/**
 * The quote is trimmed at the edges and normalized identically to the chunk
 * text; everything inside must match character-by-character.
 */
export function normalizeQuoteText(text) {
  if (typeof text !== 'string') return '';
  return text.normalize('NFC').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

function verifyOne(entry, contextById, sourceIds) {
  const quote = normalizeQuoteText(entry.quote);
  const chunkId = entry.chunk_id;
  if (!contextById.has(chunkId)) {
    return { code: 'invalid_unknown_chunk' };
  }
  if (quote.length < MIN_QUOTE_CHARS || quote.length > MAX_QUOTE_CHARS) {
    return { code: 'invalid_quote_length' };
  }
  const hit = contextById.get(chunkId);
  const chunkText = normalizeChunkText(hit.text);
  if (!chunkText.includes(quote)) {
    return { code: 'invalid_not_literal' };
  }
  if (!sourceIds.has(chunkId)) {
    return { code: 'invalid_quote_without_source' };
  }
  return {
    verified: {
      chunk_id: chunkId,
      quote,
      rank: hit.rank,
      position: chunkText.indexOf(quote),
    },
  };
}

/**
 * Literal quote verification and cleanup (contract §9).
 *
 * Draft sources are canonicalized from the retrieved chunk record: the only
 * trusted key is `chunk_id`, while `source`/`section` are replaced by the
 * canonical `file`/`section`. A quote must be an exact substring of the NFC+LF
 * chunk text, 20..400 characters, and belong to a declared source. Quoteless
 * sources and sourceless quotes are dropped; the final answer is deterministic
 * for the same draft.
 */
export function verifyCitations({
  draftSources,
  draftQuotes,
  hits,
}) {
  const contextById = new Map();
  for (const hit of hits) {
    contextById.set(hit.chunk_id, hit);
  }

  const errors = [];
  const sourceMap = new Map();
  for (const entry of draftSources) {
    const hit = contextById.get(entry.chunk_id);
    if (!hit) {
      errors.push({ code: 'invalid_unknown_chunk', chunkId: entry.chunk_id });
      continue;
    }
    if (sourceMap.has(entry.chunk_id)) continue;
    sourceMap.set(entry.chunk_id, {
      source: hit.file ?? '',
      section: hit.section ?? '',
      chunk_id: entry.chunk_id,
      rank: hit.rank,
    });
  }

  const seenQuotes = new Set();
  const verified = [];
  let draftQuoteCount = 0;
  for (const entry of draftQuotes) {
    const key = `${entry.chunk_id}\u0000${normalizeQuoteText(entry.quote)}`;
    if (seenQuotes.has(key)) {
      errors.push({ code: 'invalid_duplicate_quote', chunkId: entry.chunk_id });
      continue;
    }
    seenQuotes.add(key);
    draftQuoteCount += 1;
    const result = verifyOne(entry, contextById, new Set(sourceMap.keys()));
    if (result.code) {
      errors.push({ code: result.code, chunkId: entry.chunk_id });
      continue;
    }
    verified.push(result.verified);
  }

  const capped = verified.slice(0, MAX_QUOTES);
  if (verified.length > MAX_QUOTES) {
    for (const extra of verified.slice(MAX_QUOTES)) {
      errors.push({ code: 'invalid_too_many_quotes', chunkId: extra.chunk_id });
    }
  }

  const quotedChunkIds = new Set(capped.map((entry) => entry.chunk_id));
  const sources = [...sourceMap.values()]
    .filter((entry) => quotedChunkIds.has(entry.chunk_id))
    .sort((left, right) => left.rank - right.rank || left.chunk_id.localeCompare(right.chunk_id))
    .map(({ rank, ...source }) => source);

  const quotes = [...capped]
    .sort((left, right) => {
      const rankDelta = rankOf(sourceMap, left.chunk_id) - rankOf(sourceMap, right.chunk_id);
      if (rankDelta !== 0) return rankDelta;
      return left.position - right.position;
    })
    .map(({ rank, position, ...quote }) => quote);

  const quoteCount = quotes.length;
  let quoteVerification = 'none';
  if (draftQuoteCount > 0) {
    if (quoteCount === draftQuoteCount) quoteVerification = 'ok';
    else if (quoteCount > 0) quoteVerification = 'partial';
    else quoteVerification = 'failed';
  }

  return {
    sources,
    quotes,
    draftQuoteCount,
    verifiedQuoteCount: verified.length,
    quoteCount,
    sourceCount: sources.length,
    unsupportedQuoteCount: Math.max(0, draftQuoteCount - verified.length),
    quoteVerification,
    errors,
    finalUnsupportedQuoteCount: 0,
  };
}

function rankOf(sourceMap, chunkId) {
  return sourceMap.get(chunkId)?.rank ?? Number.MAX_SAFE_INTEGER;
}
