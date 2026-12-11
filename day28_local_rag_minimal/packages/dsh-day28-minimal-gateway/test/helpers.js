import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { RetrievalError } from '../src/rag/errors.js';
import { createHostService } from '../src/service.js';
import { AnswerPipeline } from '../src/rag/pipeline.js';
import { createApiHandler, API_ROOT } from '../src/api.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE_CONTROL = path.join(HERE, 'fixtures', 'control-questions.json');
export const FIXTURE_TRAP = path.join(HERE, 'fixtures', 'trap-questions.json');
export const TEST_STARTED_AT = '2026-12-09T00:00:00.000Z';
export const API = API_ROOT;

export const CHUNK_ONE_ID = '0000000000000001';
export const CHUNK_TWO_ID = '0000000000000002';

export const CHUNK_ONE_TEXT = [
  'The fixture corpus keeps raw evidence for 14 days.',
  'Retention applies to synthetic evidence only.',
  'The archive window starts after ingestion and ends at the retention boundary.',
  'Operators can request a shorter window for test evidence.',
].join(' ');

export const CHUNK_TWO_TEXT = [
  'The synthetic index stores 98 chunks in structured mode.',
  'The fixed index stores 99 chunks with a different chunker.',
  'Similarity is reported as cosine so weak context can be detected.',
].join(' ');

/** Two synthetic chunks with fixed cosine similarities. */
export function fixtureHits() {
  return [
    {
      rank: 1,
      chunk_id: CHUNK_ONE_ID,
      file: 'docs/fixture-guide.md',
      section: 'Retention',
      lines: '1-4',
      vector_score: 0.8,
      vector_similarity: 0.6,
      text: CHUNK_ONE_TEXT,
    },
    {
      rank: 2,
      chunk_id: CHUNK_TWO_ID,
      file: 'docs/fixture-index.md',
      section: 'Index',
      lines: '5-7',
      vector_score: 0.7,
      vector_similarity: 0.4,
      text: CHUNK_TWO_TEXT,
    },
    {
      rank: 3,
      chunk_id: '0000000000000003',
      file: 'docs/fixture-ops.md',
      section: 'Operations',
      lines: '8-10',
      vector_score: 0.65,
      vector_similarity: 0.3,
      text: 'Operations keep a synthetic audit trail for every fixture run.',
    },
    {
      rank: 4,
      chunk_id: '0000000000000004',
      file: 'docs/fixture-ops.md',
      section: 'Operations',
      lines: '11-13',
      vector_score: 0.6,
      vector_similarity: 0.2,
      text: 'The synthetic audit trail never contains real corpus documents.',
    },
    {
      rank: 5,
      chunk_id: '0000000000000005',
      file: 'docs/fixture-ops.md',
      section: 'Operations',
      lines: '14-16',
      vector_score: 0.55,
      vector_similarity: 0.1,
      text: 'Fixture document ids are stable and deterministic for tests.',
    },
  ];
}

export function weakHits() {
  return [{
    rank: 1,
    chunk_id: CHUNK_ONE_ID,
    file: 'docs/fixture-guide.md',
    section: 'Retention',
    lines: '1-4',
    vector_score: 0.6,
    vector_similarity: 0.2,
    text: CHUNK_ONE_TEXT,
  }];
}

export async function tempHome(prefix = 'day28-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function cleanupHome(home) {
  await fs.rm(home, { recursive: true, force: true });
}

export function fakeIndexes() {
  return {
    s1: {
      available: true,
      chunks: 98,
      strategy: 'structured',
      embedder: 'hash-256',
      dim: 8,
      normalize: 'l2',
      reason: null,
    },
    s2: {
      available: true,
      chunks: 99,
      strategy: 'fixed',
      embedder: 'hash-256',
      dim: 8,
      normalize: 'l2',
      reason: null,
    },
  };
}

export function fakeOllama(overrides = {}) {
  return {
    available: true,
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen3.5:4b',
    modelPresent: true,
    digest: 'd8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04',
    expectedDigest: 'd8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04',
    digestMatches: true,
    models: ['qwen3.5:4b', 'qwen2.5:14b'],
    loaded: false,
    nativeContextWindow: 262144,
    version: '0.40.21',
    ...overrides,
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
        details: [...indexes].map((id) => ({
          id,
          chunks: id === 's1' ? 98 : 99,
          strategy: id === 's1' ? 'structured' : 'fixed',
        })),
        scoreSemantics: 'lucene-cosine',
      };
    },
    describe() {
      if (state.ensured.length === 0) return null;
      const indexes = state.ensured.at(-1);
      return {
        indexes,
        startedAt: TEST_STARTED_AT,
        details: indexes.map((id) => ({ id, chunks: id === 's1' ? 98 : 99 })),
        scoreSemantics: 'lucene-cosine',
      };
    },
    async context(request) {
      state.contexts.push(request);
      if (options.contextError) throw options.contextError;
      const hits = typeof options.handler === 'function'
        ? options.handler(request)
        : (options.hits ?? fixtureHits());
      const limited = hits.slice(0, request.top_k);
      return {
        ok: true,
        schema_version: 1,
        generated_at: TEST_STARTED_AT,
        index: { id: request.index, chunks: 98, strategy: 'structured' },
        params: { top_k: request.top_k },
        hits: limited,
        duration_ms: 3,
      };
    },
    async search() {
      state.searches.push(1);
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
  chunkId = CHUNK_ONE_ID,
  quote = 'The fixture corpus keeps raw evidence for 14 days.',
  answer = 'Fixture corpus хранит raw evidence 14 дней.',
} = {}) {
  return {
    status: 'answered',
    answer,
    clarification: null,
    sources: [{
      source: 'docs/fixture-guide.md',
      section: 'Retention',
      chunk_id: chunkId,
    }],
    quotes: [{ chunk_id: chunkId, quote }],
  };
}

export function abstainDraft({
  clarification = 'Уточните, пожалуйста, о каком модуле, процессе или разделе корпуса идёт речь?',
} = {}) {
  return {
    status: 'abstain',
    answer: 'Не знаю.',
    clarification,
    sources: [],
    quotes: [],
  };
}

/**
 * Fake provider that returns raw model text plus native/usage style metrics.
 * `responses` is consumed in order; a function receives the generation input.
 */
export function createFakeGenerator(mode, options = {}) {
  const calls = [];
  const queue = Array.isArray(options.responses) ? [...options.responses] : [];
  return {
    mode,
    calls,
    available: options.available !== false,
    describe: () => ({
      mode,
      provider: mode === 'local' ? 'ollama' : 'deepseek-official',
      model: mode === 'local' ? 'qwen3.5:4b' : 'deepseek-flash',
      transport: mode === 'local' ? 'native' : 'ctx.llm',
      numCtx: 8192,
      maxTokens: 2048,
      think: false,
      temperature: 0,
    }),
    async generate(input) {
      calls.push(input);
      if (options.gate) await options.gate;
      if (options.error) throw options.error;
      let draft = options.draft ?? answeredDraft();
      if (queue.length > 0) draft = queue.shift();
      else if (typeof options.response === 'function') draft = options.response(input, calls.length);
      if (typeof draft === 'number') draft = null;
      if (draft && draft.__error) throw draft.__error;
      const text = typeof draft === 'string' ? draft : JSON.stringify(draft);
      return {
        text,
        promptTokens: options.promptTokens ?? 1000,
        completionTokens: options.completionTokens ?? 120,
        promptTokensSource: mode === 'local' ? 'native' : 'usage',
        finishKind: options.finishKind ?? 'stop',
        doneReason: options.doneReason ?? (mode === 'local' ? 'stop' : null),
        ttftMs: options.ttftMs ?? 25,
        reasoningDeltaChars: options.reasoningDeltaChars ?? 0,
        loadDurationMs: mode === 'local' ? 10 : null,
        transport: mode === 'local' ? 'native' : 'ctx.llm',
        provider: mode === 'local' ? 'ollama' : 'deepseek-official',
        model: mode === 'local' ? 'qwen3.5:4b' : 'deepseek-flash',
      };
    },
  };
}

export function createFakeGenerators(overrides = {}) {
  const local = overrides.local
    ?? createFakeGenerator('local', overrides.localOptions ?? {});
  const cloud = overrides.cloud
    ?? createFakeGenerator('cloud', overrides.cloudOptions ?? {});
  return { local, cloud };
}

export function createTestPipeline(overrides = {}) {
  const retrieval = overrides.retrieval ?? createFakeRetrieval(overrides.retrievalOptions);
  const generators = overrides.generators ?? createFakeGenerators(overrides.generatorOptions);
  return {
    retrieval,
    generators,
    pipeline: overrides.pipeline ?? new AnswerPipeline({
      retrieval,
      generators,
      now: overrides.pipelineNow ?? (() => Date.now()),
    }),
  };
}

export async function createTestHost(overrides = {}) {
  const home = overrides.home ?? await tempHome();
  const retrieval = overrides.retrieval ?? createFakeRetrieval(overrides.retrievalOptions);
  const generators = overrides.generators ?? createFakeGenerators(overrides.generatorOptions);
  const pipeline = overrides.pipeline ?? new AnswerPipeline({
    retrieval,
    generators,
    now: overrides.pipelineNow ?? (() => Date.now()),
  });
  const service = createHostService({
    home,
    projectRoot: overrides.projectRoot ?? home,
    controlFile: overrides.controlFile ?? FIXTURE_CONTROL,
    trapFile: overrides.trapFile ?? FIXTURE_TRAP,
    indexDirs: { s1: '/tmp/index-s1', s2: '/tmp/index-s2' },
    modelPath: overrides.modelPath ?? null,
    allowCloud: overrides.allowCloud ?? false,
    retrieval,
    generators,
    llm: overrides.llm ?? null,
    pipeline,
    loadQuestions: overrides.loadQuestions,
    inspectIndexes: overrides.inspectIndexes ?? (async () => overrides.indexes ?? fakeIndexes()),
    inspectOllama: overrides.inspectOllama ?? (async () => overrides.ollama ?? fakeOllama()),
    now: overrides.now ?? (() => TEST_STARTED_AT),
    persistRuns: overrides.persistRuns ?? false,
    hub: overrides.hub,
    store: overrides.store,
  });
  return {
    service,
    home,
    retrieval,
    generators,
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

/** Invoke an API handler without opening a socket. */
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
    write(chunk) {
      response.text += chunk?.toString?.() ?? String(chunk);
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

/** Attach a fake SSE client and return the captured frame buffer. */
export async function connectSse(handler, options = {}) {
  const req = new EventEmitter();
  req.method = 'GET';
  req.url = `${API_ROOT}/events`;
  req.headers = {};
  req.socket = { remoteAddress: options.remoteAddress ?? '127.0.0.1' };
  const res = new EventEmitter();
  const response = { statusCode: 200, headers: {}, text: '' };
  res.writeHead = (status, headers) => {
    response.statusCode = status;
    response.headers = { ...headers };
    return res;
  };
  res.write = (chunk) => {
    response.text += chunk?.toString?.() ?? String(chunk);
    return true;
  };
  res.end = (chunk) => {
    if (chunk) response.text += chunk.toString();
    res.emit('close');
    return res;
  };
  res.setHeader = () => {};
  await handler(req, res);
  return {
    req,
    res,
    response,
    close: () => {
      req.emit('close');
      res.emit('close');
    },
  };
}

export async function waitFor(predicate, options = {}) {
  const timeout = options.timeout ?? 4000;
  const interval = options.interval ?? 5;
  const startedAt = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - startedAt > timeout) throw new Error('waitFor: timeout');
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

export async function waitTerminal(handler, runId, options = {}) {
  return waitFor(async () => {
    const response = await invokeApi(handler, { url: `${API_ROOT}/runs/${runId}` });
    if (response.status !== 200) return null;
    return ['completed', 'failed', 'cancelled'].includes(response.json.status)
      ? response.json
      : null;
  }, options);
}

export function isTextLeaked(payload) {
  const text = JSON.stringify(payload);
  return text.includes(CHUNK_ONE_TEXT)
    || text.includes(CHUNK_TWO_TEXT)
    || text.includes('Fixture corpus хранит raw evidence')
    || text.includes('The fixture corpus keeps raw evidence for 14 days.');
}

export { RetrievalError };
