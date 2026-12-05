/**
 * Text helpers shared by history extraction, restore and task memory.
 *
 * Everything here is deterministic and offline. `normalizeForMatch` is used
 * for anchor groups and cited-source detection; `dedupeKey` implements the
 * contract §8.1 memory dedupe rule (NFC, lower case, collapsed spaces).
 */

export function nfcNormalize(text) {
  return String(text ?? '').normalize('NFC');
}

export function collapseSpaces(text) {
  return nfcNormalize(text).replace(/\s+/gu, ' ').trim();
}

export function normalizeWhitespace(text) {
  return collapseSpaces(text);
}

/**
 * Aggressive comparison form: lower case, `ё` folded to `е`, punctuation and
 * symbols removed. It is only used for matching, never for display/storage.
 */
export function normalizeForMatch(text) {
  return nfcNormalize(text)
    .toLowerCase()
    .replace(/ё/gu, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Contract §8.1 dedupe key: NFC + lower case + collapsed spaces. */
export function dedupeKey(text) {
  return collapseSpaces(text).toLowerCase();
}

export function truncateChars(text, maxChars) {
  const value = String(text ?? '');
  if (!Number.isInteger(maxChars) || maxChars < 0) return '';
  return value.length <= maxChars ? value : value.slice(0, maxChars).trimEnd();
}

export function wordCount(text) {
  return collapseSpaces(text).split(' ').filter(Boolean).length;
}

/** Split a prompt into sentence/semicolon clauses (commas are kept inside). */
export function splitClauses(text) {
  const value = collapseSpaces(text);
  if (value.length === 0) return [];
  return value
    .split(/(?<=[.!?;])\s+|\n+/u)
    .map((clause) => clause.trim().replace(/^[-*•]\s*/u, '').replace(/[.!?;]+$/u, '').trim())
    .filter((clause) => clause.length > 0);
}

/** First `.md`/`.bpmn`/`section`/`chunk_id`/explicit source mentioning token. */
const CITED_SOURCE_RE = /(?:chunk[_\s-]?id|(?<![\p{L}\p{N}])источник\p{L}*|(?<![\p{L}\p{N}])ссылк\p{L}*|(?<![\p{L}\p{N}])цитат\p{L}*|\.md\b|\.bpmn\b|\.pdf\b|\.java\b|\.json\b|(?<![\p{L}\p{N}])section(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])файл\p{L}*)/iu;

/**
 * Heuristic "final answer cites a source" check for goal retention (contract
 * §8.4). The goal-check endpoint receives assistant text only, so the check
 * looks for a chunk id / file / section / explicit source block. It is
 * documented as a heuristic and is not a substitute for the per-turn source
 * flags collected by the runner.
 */
export function detectCitedSource(answer) {
  const value = String(answer ?? '');
  if (value.trim().length === 0) return false;
  return CITED_SOURCE_RE.test(value);
}

export function capitalizeFirst(text) {
  const value = String(text ?? '');
  if (value.length === 0) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}
