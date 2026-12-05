import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createApiHandler, API_ROOT } from '../src/api.js';
import { RetrievalError } from '../src/errors.js';
import { normalizeScenario } from '../src/scenarios.js';
import { createHostService } from '../src/service.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(HERE, '../../..');
export const API = API_ROOT;
export const TEST_STARTED_AT = '2026-12-04T00:00:00.000Z';
export const GOLD_CHUNK = '0000000000000001';
export const OTHER_CHUNK = '0000000000000002';
export const RAW_CHUNK = '0000000000000009';
export const FOLLOWUP_TURNS = new Set([3, 5, 7, 9, 11]);

/**
 * Synthetic but contract-shaped scenario: 15 messages, follow-ups 1..5 at
 * authored positions, goal-check last, and gold ids that exist in the fake
 * retrieval fixture.
 */
export function rawFixtureScenario(id) {
  const messages = [];
  for (let turn = 1; turn <= 15; turn += 1) {
    const followup = FOLLOWUP_TURNS.has(turn);
    const messageId = `${id}${String(turn).padStart(2, '0')}`;
    let text;
    if (turn === 1) {
      text = 'Разбери SftpFileDRInbound в fixture corpus: только по корпусу, '
        + 'со ссылками на источники, без выдумок; index S1 и topK=5.';
    } else if (turn === 15) {
      text = 'Напомни задачу про SftpFileDRInbound и подтверди по источнику.';
    } else if (followup) {
      text = 'А как его включить?';
    } else if (turn === 2) {
      text = 'Уточняю: SftpFileDRInbound — интересует fixture corpus, не другие правила.';
    } else if (turn === 4) {
      text = 'Уточняю: нужен именно SftpFileDRInbound-режим, не общий.';
    } else {
      text = `Вопрос ${messageId}: что ещё важно про SftpFileDRInbound в fixture corpus?`;
    }
    messages.push({
      id: messageId,
      turn,
      kind: turn === 1 ? 'goal_question' : turn === 15 ? 'goal_check' : 'question',
      followup,
      followup_index: followup ? [3, 5, 7, 9, 11].indexOf(turn) + 1 : null,
      text,
      restore: {
        required: followup,
        depends_on: followup ? [`${id}01`] : [],
        missing: followup ? ['rule_entity', 'action'] : [],
        reference_standalone: followup
          ? 'Как включить правило SftpFileDRInbound для приёма RC_DR?'
          : null,
      },
      comparison: followup
        ? { raw_expectation: 'miss_preferred', restored_expectation: 'hit' }
        : null,
      gold: {
        s1: { required_chunk_ids: [GOLD_CHUNK], chunk_ids: [GOLD_CHUNK, OTHER_CHUNK] },
        s2: { required_chunk_ids: [GOLD_CHUNK], chunk_ids: [GOLD_CHUNK, OTHER_CHUNK] },
      },
      memory_update: { goal_set: turn === 1, constraints_add: [], clarified_add: [], goal_changed: false },
    });
  }
  return {
    schema_version: 1,
    id: `fixture-scenario-${id}`,
    scenario: id,
    title: `Fixture ${id.toUpperCase()}`,
    run: {
      message_count: 15,
      followup_count: 5,
      goal_check_message_id: `${id}15`,
      default_index: 's1',
      default_top_k: 5,
      default_abstain_threshold: 0.4,
    },
    memory: {
      goal: 'Проверить fixture corpus',
      constraints_expected: ['только по корпусу', 'со ссылками на источники'],
      clarified_expected: ['интересует fixture corpus'],
      goal_retention: {
        message_id: `${id}15`,
        must_cite_source: true,
        required_anchor_groups: [
          { id: 'topic', any_of: ['SftpFileDRInbound', 'fixture corpus'] },
          { id: 'citation', any_of: ['источник', 'chunk_id'] },
        ],
      },
    },
    messages,
  };
}

export function fixtureDataset() {
  const a = normalizeScenario(rawFixtureScenario('a'), 'a');
  const b = normalizeScenario(rawFixtureScenario('b'), 'b');
  return { a, b, byId: { a, b }, total: 2 };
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

function hit(chunkId, section, similarity = 0.6) {
  return {
    rank: 1,
    chunk_id: chunkId,
    file: 'docs/fixture.md',
    section,
    lines: '1-3',
    vector_score: (similarity + 1) / 2,
    vector_similarity: similarity,
    text: `fixture chunk text for ${section}`,
  };
}

/**
 * Deterministic Java stand-in. `/context` returns the gold chunk with text;
 * `/compare` returns a raw miss and a restored hit (the contract's preferred
 * shape) unless a test overrides it.
 */
export function createFakeRetrieval(options = {}) {
  const state = { ensured: [], contexts: [], compares: [], searches: [], stopped: 0 };
  const contextHits = () => (options.contextHits
    ? options.contextHits()
    : [hit(GOLD_CHUNK, 'Fixture', options.similarity ?? 0.6)]);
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
          chunks: 2,
          strategy: id === 's1' ? 'structured' : 'fixed',
        })),
        scoreSemantics: 'lucene-cosine',
      };
    },
    describe() {
      return { indexes: ['s1', 's2'], startedAt: TEST_STARTED_AT, details: [], scoreSemantics: 'lucene-cosine' };
    },
    async context(request) {
      state.contexts.push(request);
      if (options.contextError) throw new RetrievalError('service_error', 'context failed');
      const hits = contextHits();
      const similarity = hits.length > 0
        ? Math.max(...hits.map((entry) => entry.vector_similarity ?? 0))
        : 0;
      return {
        ok: true,
        schema_version: 1,
        generated_at: TEST_STARTED_AT,
        index: { id: request.index, chunks: 2, strategy: 'structured' },
        params: { top_k: request.top_k },
        context_similarity: similarity,
        hits,
        duration_ms: 1,
      };
    },
    async compare(request) {
      state.compares.push(request);
      if (options.compareError) throw new RetrievalError('service_error', 'compare failed');
      const raw = options.raw ?? {
        hits: [hit(RAW_CHUNK, 'Raw', 0.2)],
        required_ranks: [0],
        first_required_rank: 0,
        hit_at_top_k: false,
        coverage_at_top_k: false,
        mrr: 0,
        noise_count: 1,
        noise_ratio: 1,
      };
      const restored = options.restored ?? {
        hits: [hit(GOLD_CHUNK, 'Fixture', 0.6)],
        required_ranks: [1],
        first_required_rank: 1,
        hit_at_top_k: true,
        coverage_at_top_k: true,
        mrr: 1,
        noise_count: 0,
        noise_ratio: 0,
      };
      return {
        ok: true,
        schema_version: 1,
        index: { id: request.index, chunks: 2, strategy: 'structured' },
        params: { top_k: request.top_k },
        raw,
        restored,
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

export function createFakeGenerators(options = {}) {
  const make = (mode) => ({
    mode,
    available: true,
    describe: () => ({ mode, provider: mode === 'llm' ? 'fake' : null, model: mode === 'llm' ? 'fake-model' : null }),
    async generate({ hits }) {
      if (options.error) throw options.error;
      if (options.draft) return options.draft;
      const hit = hits[0];
      if (!hit) {
        return {
          status: 'abstain',
          answer: 'Не знаю.',
          clarification: 'Уточните раздел корпуса?',
          sources: [],
          quotes: [],
        };
      }
      return {
        status: 'answered',
        answer: 'Ответ по fixture corpus: SftpFileDRInbound.',
        clarification: null,
        sources: [{ source: hit.file, section: hit.section, chunk_id: hit.chunk_id }],
        quotes: [{ chunk_id: hit.chunk_id, quote: hit.text }],
      };
    },
  });
  return { extractive: make('extractive'), llm: make('llm') };
}

export async function tempHome(prefix = 'memory-lab-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function cleanupHome(home) {
  await fs.rm(home, { recursive: true, force: true });
}

export async function createTestHost(overrides = {}) {
  const home = overrides.home ?? await tempHome();
  const retrieval = overrides.retrieval ?? createFakeRetrieval(overrides.retrievalOptions);
  const dataset = overrides.dataset ?? fixtureDataset();
  const service = createHostService({
    home,
    projectRoot: overrides.projectRoot ?? PROJECT_ROOT,
    store: overrides.store,
    scenarioFiles: overrides.scenarioFiles,
    loadScenarios: overrides.loadScenarios ?? (async () => dataset),
    indexDirs: { s1: '/tmp/index-s1', s2: '/tmp/index-s2' },
    modelPath: overrides.modelPath ?? null,
    allowLiveLlm: overrides.allowLiveLlm ?? false,
    retrieval,
    generators: overrides.generators ?? createFakeGenerators(overrides.generatorOptions),
    llm: overrides.llm ?? null,
    inspectIndexes: overrides.inspectIndexes ?? (async () => overrides.indexes ?? fakeIndexes()),
    now: overrides.now ?? (() => TEST_STARTED_AT),
    nowMs: overrides.nowMs ?? (() => Date.parse(TEST_STARTED_AT)),
    persistRuns: overrides.persistRuns ?? false,
    memoryStore: overrides.memoryStore,
    restoreService: overrides.restoreService,
    memoryUpdater: overrides.memoryUpdater,
    memorySearch: overrides.memorySearch,
  });
  return {
    service,
    home,
    retrieval,
    dataset,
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
    end(chunk) {
      if (chunk !== undefined && chunk !== null) response.text += chunk.toString();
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
  return { status: response.statusCode, headers: response.headers, text: response.text, json };
}

export function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

let clientInternals = null;

/**
 * Load the real browser bundle in Node with a fake module loader and React.
 * The runner helpers exported as `__internals` are then tested directly.
 */
export async function loadClientInternals() {
  if (clientInternals) return clientInternals;
  let loaded = null;
  const fakeReact = {
    createElement: () => null,
    Fragment: Symbol('Fragment'),
    useState: () => [null, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const previousWindow = globalThis.window;
  globalThis.window = {
    __ModuleLoader__: {
      load: ({ factory }) => {
        loaded = factory((specifier) => {
          if (specifier === 'react') return fakeReact;
          throw new Error(`unexpected client require: ${specifier}`);
        });
      },
    },
    localStorage: memoryStorage(),
  };
  try {
    await import(pathToFileURL(path.join(HERE, '..', 'src', 'client.js')).href);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
  if (!loaded) throw new Error('client bundle did not load');
  clientInternals = loaded.__internals;
  return clientInternals;
}

export function toolResultText(overrides = {}) {
  return [
    `restoredQuestion: ${overrides.restoredQuestion ?? 'Как включить правило SftpFileDRInbound?'}`,
    'restoreChanged: true',
    'restoreReason: resolved_pronoun',
    'restoreFallback: false',
    'memory:',
    `  goal: ${overrides.goal ?? 'Разобраться с fixture corpus'}`,
    '  constraints:',
    '  - только по корпусу',
    '  - со ссылками на источники',
    '  clarified:',
    '  - интересует fixture corpus',
    'index: s1 topK: 5 contextSimilarity: 0.61',
    `weakContext: ${overrides.weakContext === true}`,
    `emptyContext: ${overrides.emptyContext === true}`,
    'sources:',
    '  [1] docs/fixture.md · Fixture (chunk_id=0000000000000001)',
    'hits:',
    '  [1] docs/fixture.md · Fixture (chunk_id=0000000000000001, similarity=0.61)',
    '      fixture chunk text',
  ].join('\n');
}

export function turnEntries(text = 'Ответ по источнику docs/fixture.md, chunk_id=0000000000000001.') {
  return [
    {
      type: 'event',
      event: {
        type: 'user/message',
        seq: 1,
        data: {
          message: {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'А как его включить?' }],
          },
        },
      },
    },
    {
      type: 'event',
      event: { type: 'tool/call', seq: 2, data: { callId: 'c1', name: 'memory_search', arguments: '{}' } },
    },
    {
      type: 'event',
      event: {
        type: 'tool/result',
        seq: 3,
        data: {
          message: {
            role: 'tool',
            toolCallId: 'c1',
            content: [{ type: 'text', text: toolResultText() }],
          },
        },
      },
    },
    {
      type: 'event',
      event: {
        type: 'assistant/message',
        seq: 4,
        data: {
          message: {
            role: 'assistant',
            source: { kind: 'agent' },
            content: [{ type: 'text', text }],
          },
        },
      },
    },
  ];
}

/** Minimal visible-session harness for the scenario runner. */
export function createFakeSessions(resolveTurn) {
  const state = { created: [], retained: [], released: 0, prompts: [], cancelled: 0 };
  const ctx = {
    sessions: {
      async create(options) {
        const id = `session-${state.created.length + 1}`;
        state.created.push({ id, options });
        return id;
      },
      retain(sessionId, options) {
        state.retained.push({ sessionId, options });
        let entries = [];
        const eventSource = {
          getSnapshot: () => ({ entries, hasMore: false, revision: 0 }),
        };
        const listeners = [];
        const session = {
          prompt: async (content) => {
            const text = content?.[0]?.text ?? '';
            state.prompts.push({ sessionId, text });
            const created = resolveTurn({ sessionId, text, entries, index: state.prompts.length });
            if (created?.entries) entries = created.entries;
            if (created?.error) {
              return { ok: false, error: { code: created.error, message: created.error } };
            }
            return { ok: true, value: { accepted: true } };
          },
          getSnapshot: () => ({ running: false, awaitingFirstTurn: false }),
          cancel: async () => { state.cancelled += 1; return { ok: true }; },
        };
        return {
          sessionId,
          ready: Promise.resolve({ sessionId, session, eventSource }),
          binding: { sessionId, session, eventSource, ctx: {} },
          release() { state.released += 1; },
        };
      },
      list: {
        getSnapshot: () => ({ ids: state.created.map((entry) => entry.id) }),
      },
      async refresh() {},
    },
    uiWorkspace: {
      openSession() {},
    },
  };
  return { ctx, state };
}
