/**
 * Loads the frozen Day 30 contract from config/*.json and config/prompts/*.txt.
 *
 * The config files are the source of truth: routing rules, thresholds, weights,
 * provider parameters, privacy rules, the 20 frozen requests and the long-context
 * hashes all come from here. Code must not duplicate those values.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './text.js';

export const APP_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

function readJson(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new ConfigError(`cannot read ${file}: ${error.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new ConfigError(`invalid JSON in ${file}: ${error.message}`);
  }
}

/**
 * @param {{root?: string}} [options]
 */
export function loadConfig(options = {}) {
  const root = options.root ?? APP_ROOT;
  const routing = readJson(path.join(root, 'config/routing.json'));
  const requests = readJson(path.join(root, 'config/requests.json'));

  const promptPath = path.join(root, routing.prompt.path);
  let prompt;
  try {
    prompt = fs.readFileSync(promptPath, 'utf8');
  } catch (error) {
    throw new ConfigError(`cannot read system prompt ${promptPath}: ${error.message}`);
  }
  const promptSha256 = sha256(prompt);
  if (routing.prompt.sha256 !== promptSha256) {
    throw new ConfigError(
      `system prompt hash mismatch: routing.json says ${routing.prompt.sha256}, file has ${promptSha256}`,
    );
  }

  if (!Array.isArray(requests.requests) || requests.requests.length !== requests.counts?.total) {
    throw new ConfigError('requests.json: requests[] length does not match counts.total');
  }
  const requestsById = new Map(requests.requests.map((request) => [request.id, request]));
  if (requestsById.size !== requests.requests.length) {
    throw new ConfigError('requests.json: duplicate request ids');
  }

  const contextCache = new Map();
  const readContext = (request) => {
    if (!request.context_file) return null;
    if (contextCache.has(request.context_file)) return contextCache.get(request.context_file);
    const contextPath = path.join(root, request.context_file);
    let text;
    try {
      text = fs.readFileSync(contextPath, 'utf8');
    } catch (error) {
      throw new ConfigError(`cannot read context ${contextPath}: ${error.message}`);
    }
    const actual = sha256(text);
    if (request.context_sha256 && actual !== request.context_sha256) {
      throw new ConfigError(
        `context hash mismatch for ${request.context_file}: requests.json says ${request.context_sha256}, file has ${actual}`,
      );
    }
    contextCache.set(request.context_file, text);
    return text;
  };

  return {
    root,
    routing,
    requests,
    prompt,
    promptSha256,
    requestsById,
    /** Raw synthetic long context (verified against the frozen SHA-256). */
    readContext,
    /** Header data safe for the browser: never question text, terms or routes. */
    publicRequests: requests.requests.map((request) => ({
      id: request.id,
      category: request.category,
      label: request.label,
    })),
  };
}

/**
 * Some checks (and the UI labels) need a display name for a category without
 * revealing request text. These labels are descriptive, not part of the frozen
 * contract.
 */
export const CATEGORY_LABELS = Object.freeze({
  simple: 'простые',
  private: 'приватные',
  complex: 'сложные',
  long_context: 'длинный контекст',
  uncertain_precision: 'неуверенность/точность',
});
