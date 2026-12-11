import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { resolveDay28Paths } from './paths.js';

/**
 * The Day 29 harness treats Day 28 as a read-only library and data source:
 *
 *  - strict answer schema (`structured.js`),
 *  - literal quote verification (`quotes.js`),
 *  - deterministic required-fact coverage (`semantic.js`, `tokens.js`),
 *  - context similarity and weak-context rule (`similarity.js`),
 *  - deterministic user prompt and repair suffix (`generation.js`),
 *  - warm Java retrieval client (`retrieval.js`), imported only by the
 *    `retrieve` command.
 *
 * Importing the frozen modules instead of copying them guarantees that Day 29
 * scoring cannot drift from Day 28 semantics; nothing in Day 21..Day 28 is
 * written to.
 */
const MODULE_CACHE = new Map();

export function day28ModulePath(paths, name) {
  return path.join(paths.ragDir, `${name}.js`);
}

async function importModule(paths, name) {
  const file = day28ModulePath(paths, name);
  if (!MODULE_CACHE.has(file)) {
    MODULE_CACHE.set(file, import(pathToFileURL(file).href));
  }
  return MODULE_CACHE.get(file);
}

const REQUIRED_EXPORTS = Object.freeze({
  structured: ['extractStructuredObject', 'validateStructuredAnswer', 'canonicalAbstain', 'ABSTAIN_ANSWER'],
  quotes: ['verifyCitations'],
  semantic: ['deterministicSemantic'],
  tokens: ['contentTokens'],
  similarity: ['normalizeHits', 'contextSimilarity', 'isWeakContext', 'round6', 'WEAK_CONTEXT_CLARIFICATION'],
  generation: ['buildUserPrompt', 'buildRepairLine', 'LLM_SYSTEM_PROMPT', 'REPAIR_TEMPLATE'],
});

/** Core modules needed for generation, scoring and aggregation (no Java). */
export async function loadDay28Core(env = process.env) {
  const paths = await resolveDay28Paths(env);
  const loaded = {};
  for (const [name, exports] of Object.entries(REQUIRED_EXPORTS)) {
    // eslint-disable-next-line no-await-in-loop
    const module = await importModule(paths, name);
    for (const symbol of exports) {
      if (typeof module[symbol] === 'undefined') {
        const error = new Error(
          `Day 28 модуль ${name}.js не экспортирует ${symbol}; ожидалась замороженная версия`,
        );
        error.code = 'day28_incompatible';
        throw error;
      }
    }
    loaded[name] = module;
  }
  return { paths, modules: loaded };
}

/** The retrieval client is imported lazily so aggregation never needs Java. */
export async function loadDay28RetrievalClient(env = process.env) {
  const paths = await resolveDay28Paths(env);
  const module = await importModule(paths, 'retrieval');
  if (typeof module.RetrievalClient !== 'function') {
    const error = new Error('Day 28 retrieval.js не экспортирует RetrievalClient');
    error.code = 'day28_incompatible';
    throw error;
  }
  return { paths, RetrievalClient: module.RetrievalClient };
}
