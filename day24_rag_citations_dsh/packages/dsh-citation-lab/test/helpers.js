import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { RetrievalError } from '../src/errors.js';
import { createHostService } from '../src/service.js';
import { AnswerPipeline } from '../src/pipeline.js';
import { extractiveDraft } from '../src/generation.js';
import { createApiHandler, API_ROOT } from '../src/api.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE_CONTROL = path.join(HERE, 'fixtures', 'control-questions.json');
export const FIXTURE_TRAP = path.join(HERE, 'fixtures', 'trap-questions.json');
export const TEST_STARTED_AT = '2026-12-03T00:00:00.000Z';
export const API = API_ROOT;

/**
 * Two synthetic chunks with a fixed cosine similarity:
 *  - `0000000000000001`: 2*0.8-1 = 0.6 context similarity (above 0.40);
 *  - `0000000000000002`: 2*0.7-1 = 0.4.
 */
export function fixtureHits() {
  return [
    {
      rank: 1,
      chunk_id: '0000000000000001',
      file: 'docs/fixture-guide.md',
      section: 'Retention',
      lines: '1-3',
      vector_score: 0.8,
      vector_similarity: 0.6,
      text: 'The fixture corpus keeps raw evidence for 14 days. Retention applies to synthetic evidence only.',
    },
    {
      rank: 2,
      chunk_id: '0000000000000002',
      file: 'docs/fixture-index.md',
      section: 'Index',
      lines: '4-6',
      vector_score: 0.7,
      vector_similarity: 0.4,
      text: 'The synthetic index stores 98 chunks in structured mode.',
    },
  ];
}

export async function tempHome(prefix = 'citation-lab-test-') {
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
      normalize: 'l2',
      reason: null,
    },
    s2: {
      available: true,
      chunks: 2,
      strategy: 'fixed',
      embedder: 'hash-256',
      dim: 8,
      normalize: 'l2',
      reason: null,
    },
  };
}

/**
 * Deterministic Java `/context` stand-in. `handler` may vary hits per request;
 * `contextError`/`ensureError` inject transport failures.
 */
export function createFakeRetrieval(options = {}) {
  const state = { ensured: [], contexts: [], searches: [], stopped: 0 };
  return {
    state,
    async ensure(indexes) {
      state.ensured.push([...indexes]);
      if (options.ensureError) throw options.ensureError;
      return {
        indexes: [...indexes],
        startedAt: TEST_STARTED_AT,
        details: [...indexes].map((id) => ({ id, chunks: 2, strategy: id === 's1' ? 'structured' : 'fixed' })),
        scoreSemantics: 'lucene-cosine',
      };
    },
    async context(request) {
      state.contexts.push(request);
      if (options.enforceEnsure && !(state.ensured.at(-1) ?? []).includes(request.index)) {
        throw new RetrievalError('service_error', 'index not warm');
      }
      if (options.contextError) throw options.contextError;
      const hits = typeof options.handler === 'function'
        ? options.handler(request)
        : (options.hits ?? fixtureHits());
      return {
        ok: true,
        schema_version: 1,
        generated_at: TEST_STARTED_AT,
        index: { id: request.index, chunks: 2, strategy: 'structured' },
        params: { top_k: request.top_k },
        hits,
        duration_ms: 1,
      };
    },
    async search(request) {
      state.searches.push(request);
      if (options.searchError) throw options.searchError;
      return { ok: true, schema_version: 1, hits: [] };
    },
    async stop() {
      state.stopped += 1;
    },
    async shutdown() {
      state.stopped += 1;
    },
  };
}

export function answeredDraft({
  chunkId = '0000000000000001',
  file = 'docs/fixture-guide.md',
  section = 'Retention',
  quote = 'The fixture corpus keeps raw evidence for 14 days.',
  answer = 'Fixture corpus хранит raw evidence 14 дней.',
} = {}) {
  return {
    status: 'answered',
    answer,
    clarification: null,
    sources: [{ source: file, section, chunk_id: chunkId }],
    quotes: [{ chunk_id: chunkId, quote }],
  };
}

export function createFakeGenerators(options = {}) {
  const state = { extractiveCalls: 0, llmCalls: [] };
  const extractive = options.extractive ?? {
    mode: 'extractive',
    available: true,
    describe: () => ({ mode: 'extractive', provider: null, model: null }),
    async generate({ question, hits }) {
      state.extractiveCalls += 1;
      return extractiveDraft({ question, hits });
    },
  };
  const llm = {
    mode: 'llm',
    available: options.llmAvailable !== false,
    describe: () => ({ mode: 'llm', provider: 'deepseek-official', model: 'deepseek-flash' }),
    async generate(input) {
      state.llmCalls.push(input);
      if (options.llmError) throw options.llmError;
      if (typeof options.llm === 'function') return options.llm(input);
      return options.llmDraft ?? answeredDraft();
    },
  };
  return { extractive, llm, state };
}

export function createFakeJudge(options = {}) {
  const state = { calls: [] };
  return {
    state,
    available: options.available !== false,
    describe: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }),
    async judge(input) {
      state.calls.push(input);
      if (options.error) throw options.error;
      return options.result ?? {
        verdict: 'correct',
        semanticMatch: 1,
        semanticMatchPass: true,
      };
    },
  };
}

export function createTestPipeline(overrides = {}) {
  const retrieval = overrides.retrieval ?? createFakeRetrieval(overrides.retrievalOptions);
  const generators = overrides.generators ?? createFakeGenerators(overrides.generatorOptions);
  const judge = overrides.judge ?? createFakeJudge(overrides.judgeOptions);
  return {
    retrieval,
    generators,
    judge,
    pipeline: overrides.pipeline ?? new AnswerPipeline({
      retrieval,
      generators,
      judge,
      now: overrides.pipelineNow ?? (() => Date.now()),
    }),
  };
}

export async function createTestHost(overrides = {}) {
  const home = overrides.home ?? await tempHome();
  const retrieval = overrides.retrieval ?? createFakeRetrieval(overrides.retrievalOptions);
  const generators = overrides.generators ?? createFakeGenerators(overrides.generatorOptions);
  const judge = overrides.judge ?? createFakeJudge(overrides.judgeOptions);
  const pipeline = overrides.pipeline ?? new AnswerPipeline({
    retrieval,
    generators,
    judge,
    now: overrides.pipelineNow ?? (() => Date.now()),
  });
  const service = createHostService({
    home,
    projectRoot: overrides.projectRoot ?? home,
    controlFile: overrides.controlFile ?? FIXTURE_CONTROL,
    trapFile: overrides.trapFile ?? FIXTURE_TRAP,
    indexDirs: { s1: '/tmp/index-s1', s2: '/tmp/index-s2' },
    modelPath: overrides.modelPath ?? null,
    allowLiveLlm: overrides.allowLiveLlm ?? false,
    retrieval,
    generators,
    judge,
    pipeline,
    loadQuestions: overrides.loadQuestions,
    inspectIndexes: overrides.inspectIndexes ?? (async () => overrides.indexes ?? fakeIndexes()),
    now: overrides.now ?? (() => TEST_STARTED_AT),
    persistRuns: overrides.persistRuns ?? false,
  });
  return {
    service,
    home,
    retrieval,
    generators,
    judge,
    handler: createApiHandler(service),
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
    url = `${API_ROOT}/status`,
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
  const timeout = options.timeout ?? 4000;
  const interval = options.interval ?? 10;
  const startedAt = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - startedAt > timeout) {
      throw new Error('waitFor: timeout');
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

export async function waitTerminal(handler, runId) {
  return waitFor(async () => {
    const response = await invokeApi(handler, { url: `${API_ROOT}/run/${runId}` });
    if (response.status !== 200) return null;
    return ['completed', 'failed', 'cancelled'].includes(response.json.status)
      ? response.json
      : null;
  });
}
