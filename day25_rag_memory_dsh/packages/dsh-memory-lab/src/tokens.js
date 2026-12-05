/**
 * Fixed tokenization used by both the deterministic semantic baseline and the
 * extractive generator (contract §7.2 / §10.2). Kept in one module so the two
 * cannot drift: normalization is NFC + lower-case, everything except letters
 * and digits becomes a space, tokens shorter than 2 are dropped, duplicates
 * collapse. There is no stemming and no per-question stop list.
 */
export const STOP_TOKENS = Object.freeze(new Set([
  'и', 'в', 'во', 'не', 'на', 'с', 'со', 'а', 'но', 'или', 'для', 'по', 'из',
  'от', 'до', 'что', 'как', 'это', 'при', 'к', 'о', 'об', 'за', 'у', 'же',
  'бы', 'the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is',
  'are', 'be', 'by', 'with', 'as', 'at', 'from',
]));

export function normalizeText(text) {
  if (typeof text !== 'string') return '';
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ordered unique content tokens (length >= 2, no stop list words). */
export function tokenList(text) {
  const normalized = normalizeText(text);
  if (normalized.length === 0) return [];
  const result = [];
  const seen = new Set();
  for (const token of normalized.split(' ')) {
    if (token.length < 2) continue;
    if (STOP_TOKENS.has(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    result.push(token);
  }
  return result;
}

/** Set view of {@link tokenList}, convenient for coverage arithmetic. */
export function contentTokens(text) {
  return new Set(tokenList(text));
}

/** Count tokens present in both sets. */
export function intersectionSize(left, right) {
  let size = 0;
  for (const value of left) {
    if (right.has(value)) size += 1;
  }
  return size;
}
