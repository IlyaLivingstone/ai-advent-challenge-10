import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { createHostService } from '../src/service.js';
import { loadQuestionSet } from '../src/questions.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE_QUESTIONS = path.join(HERE, 'fixtures', 'questions.json');
export const TEST_STARTED_AT = '2026-12-03T00:00:00.000Z';

export async function tempHome(prefix = 'rerank-lab-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function cleanupHome(home) {
  await fs.rm(home, { recursive: true, force: true });
}

export function fakeIndexes() {
  return {
    s1: {
      available: true,
      chunks: 2,
      strategy: 'structured',
      embedder: 'hash-256',
      dim: 8,
      reason: null,
    },
    s2: {
      available: true,
      chunks: 2,
      strategy: 'fixed',
      embedder: 'hash-256',
      dim: 8,
      reason: null,
    },
  };
}

/** Deterministic Java-batch stand-in; enough shape for Host aggregation. */
export function makeBatchResponse(request, overrides = {}) {
  const items = [];
  const aggregates = [];
  for (const variant of request.variants) {
    for (const index of request.indexes) {
      const planned = request.questions.length;
      const fail = overrides.failAll === true
        || overrides.failVariant === variant
        || overrides.failIndex === index;
      const strategy = index === 's1' ? 'structured' : 'fixed';
      const hit = fail ? 0 : planned;
      const coverage = fail ? 0 : Math.max(0, planned - 1);
      const mrrSum = fail ? 0 : planned * 0.5;
      for (const question of request.questions) {
        items.push({
          question_id: question.id,
          index,
          variant,
          status: fail ? 'error' : 'ok',
          error_code: fail ? 'index_error' : null,
          rewritten: variant === 'vector-rewrite',
          returned: [],
          required_ranks: [],
          first_required_rank: 0,
          hit_at_1: false,
          hit_at_3: false,
          hit_at_5: false,
          hit_at_post_top_k: false,
          coverage_at_1: false,
          coverage_at_3: false,
          coverage_at_5: false,
          coverage_at_post_top_k: false,
          noise_count: 0,
          noise_ratio: 0,
          filtered_out: 0,
          mrr_contribution: 0,
          duration_ms: 1,
        });
      }
      aggregates.push({
        variant,
        index,
        strategy,
        planned,
        evaluated: fail ? 0 : planned,
        errors: fail ? planned : 0,
        hit_at_1: hit,
        hit_at_3: hit,
        hit_at_5: hit,
        hit_at_post_top_k: hit,
        coverage_at_1: fail ? 0 : Math.max(0, planned - 2),
        coverage_at_3: coverage,
        coverage_at_5: coverage,
        coverage_at_post_top_k: coverage,
        mrr_sum: mrrSum,
        mrr: fail ? 0 : 0.5,
        noise_count_total: fail ? 0 : planned,
        noise_ratio_mean: fail ? 0 : 1,
        returned_mean: fail ? 0 : 5,
        filtered_out_mean: fail ? 0 : 1,
        duration_ms_total: planned,
      });
    }
  }
  return {
    ok: true,
    schema_version: 1,
    generated_at: TEST_STARTED_AT,
    params: { ...request.params, rrfK: 60 },
    indexes: request.indexes.map((id) => ({ id, strategy: id === 's1' ? 'structured' : 'fixed', chunks: 2 })),
    items,
    aggregates,
  };
}

export function createFakeRetrieval(options = {}) {
  const handler = options.handler ?? ((request) => makeBatchResponse(request, options));
  const state = {
    ensured: [],
    batches: [],
    contexts: [],
    stopped: 0,
  };
  return {
    state,
    async ensure(indexes) {
      state.ensured.push([...indexes]);
      if (options.ensureError) throw options.ensureError;
      return { indexes: [...indexes], startedAt: TEST_STARTED_AT };
    },
    async batch(request) {
      state.batches.push(request);
      return handler(request);
    },
    async context(request) {
      state.contexts.push(request);
      if (options.contextError) throw options.contextError;
      return {
        ok: true,
        schema_version: 1,
        variant: request.variant,
        index: { id: request.index },
        rewritten: request.variant === 'vector-rewrite',
        params: {
          candidatePool: request.candidatePool,
          preTopK: request.preTopK,
          postTopK: request.postTopK,
          similarityThreshold: request.similarityThreshold,
        },
        duration_ms: 1,
        hits: [{
          rank: 1,
          chunk_id: '0000000000000001',
          file: 'docs/fixture.md',
          section: 'Fixture',
          lines: '1-3',
          text: 'synthetic context',
        }],
      };
    },
    async stop() {
      state.stopped += 1;
    },
    async shutdown() {
      state.stopped += 1;
    },
  };
}

export function createFakeRewrite(options = {}) {
  const state = { calls: [], failures: options.failures ?? new Set() };
  return {
    state,
    available: true,
    describe: () => ({
      provider: options.provider ?? 'deepseek-official',
      model: options.model ?? 'deepseek-flash',
    }),
    async rewrite(question) {
      state.calls.push(question);
      const id = /q\d+/.exec(question)?.[0];
      if (id && state.failures.has(id)) {
        throw new Error('rewrite: тестовая ошибка');
      }
      return {
        query: `переформулировано ${question}`,
        provider: options.provider ?? 'deepseek-official',
        model: options.model ?? 'deepseek-flash',
        durationMs: 1,
      };
    },
  };
}

export async function createTestHost(overrides = {}) {
  const home = overrides.home ?? await tempHome();
  const retrieval = overrides.retrieval ?? createFakeRetrieval(overrides.retrievalOptions);
  const rewrite = overrides.rewrite ?? createFakeRewrite(overrides.rewriteOptions);
  const service = createHostService({
    home,
    projectRoot: overrides.projectRoot ?? home,
    questionsFile: overrides.questionsFile ?? FIXTURE_QUESTIONS,
    indexDirs: { s1: '/tmp/index-s1', s2: '/tmp/index-s2' },
    modelPath: overrides.modelPath ?? null,
    allowLiveLlm: overrides.allowLiveLlm ?? false,
    retrieval,
    rewrite,
    loadQuestions: overrides.loadQuestions ?? (() => loadQuestionSet(overrides.questionsFile ?? FIXTURE_QUESTIONS)),
    inspectIndexes: overrides.inspectIndexes ?? (async () => overrides.indexes ?? fakeIndexes()),
    now: overrides.now ?? (() => TEST_STARTED_AT),
    persistRuns: overrides.persistRuns ?? false,
    batchSize: overrides.batchSize,
  });
  return {
    service,
    home,
    retrieval,
    rewrite,
    cleanup: () => cleanupHome(home),
  };
}

function normalizeHeaders(headers, body) {
  const result = { ...headers };
  if (body !== undefined && result['content-type'] === undefined) {
    result['content-type'] = 'application/json';
  }
  if (body !== undefined && result['content-length'] === undefined) {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    result['content-length'] = String(Buffer.byteLength(text));
  }
  return result;
}

/**
 * Invoke an API handler without opening a socket. The fake response records
 * status/headers/body; the fake request is a readable stream with socket info.
 */
export async function invokeApi(handler, options = {}) {
  const {
    method = 'GET',
    url = '/rerank-lab/api/status',
    headers = {},
    body,
    remoteAddress = '127.0.0.1',
  } = options;
  const text = body === undefined
    ? null
    : (typeof body === 'string' ? body : JSON.stringify(body));
  const req = Readable.from(text === null ? [] : [Buffer.from(text)]);
  req.method = method;
  req.url = url;
  req.headers = normalizeHeaders(headers, body);
  req.socket = { remoteAddress };
  const response = { statusCode: 200, headers: {}, text: '', ended: false };
  const res = {
    writeHead(status, responseHeaders) {
      response.statusCode = status;
      response.headers = { ...response.headers, ...responseHeaders };
      return res;
    },
    setHeader(name, value) {
      response.headers[name] = value;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        response.text += chunk.toString();
      }
      response.ended = true;
    },
  };
  await handler(req, res);
  let json = null;
  try {
    json = JSON.parse(response.text);
  } catch (_) {
    json = null;
  }
  return {
    status: response.statusCode,
    headers: response.headers,
    text: response.text,
    json,
  };
}

export async function waitFor(predicate, options = {}) {
  const timeout = options.timeout ?? 3000;
  const interval = options.interval ?? 10;
  const started = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - started > timeout) {
      throw new Error('waitFor: timeout');
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}
