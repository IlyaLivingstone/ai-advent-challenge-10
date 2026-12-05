import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  apply,
  configuredQueryMode,
  createMemorySearchTool,
  formatMemorySearchResult,
  panelConfigPath,
} from '../src/index.js';

const A01 = 'Хочу разобраться с приёмом RC_DR в rc-robot-transport-srv. Объясни по корпусу, '
  + 'со ссылками на источники: что делает правило SftpFileDRInbound? Отвечай только по корпусу, '
  + 'без выдумок; используй индекс S1 и topK=5.';
const A03 = 'А как его включить? Уточняю: по умолчанию его нет, значит нужен ручной SQL.';

function events() {
  return [
    {
      type: 'user/message',
      data: { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: A01 }] } },
    },
    {
      type: 'assistant/message',
      data: {
        message: {
          role: 'assistant',
          source: { kind: 'agent' },
          content: [{ type: 'text', text: 'Правило SftpFileDRInbound ...' }],
        },
      },
    },
    {
      type: 'user/message',
      data: { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: A03 }] } },
    },
  ];
}

function agent(overrides = {}) {
  return {
    id: 'session-a',
    session: { id: 'session-a', snapshotEvents: () => events() },
    ...overrides,
  };
}

const PAYLOAD = {
  ok: true,
  schemaVersion: 1,
  sessionId: 'session-a',
  restored: {
    question: 'Как включить правило SftpFileDRInbound?',
    changed: true,
    reason: 'resolved_pronoun',
    fallback: false,
  },
  memory: {
    goal: 'Разобраться с приёмом RC_DR',
    constraints: ['только по корпусу', 'index S1'],
    clarified: ['по умолчанию правила нет'],
  },
  index: 's1',
  topK: 5,
  contextSimilarity: 0.61,
  weakContext: false,
  emptyContext: false,
  hits: [{
    rank: 1,
    chunk_id: '092d7b55e2839363',
    file: 'docs/articles/sftp-rules-dr.md',
    section: 'Как включить',
    lines: '36-73',
    vector_similarity: 0.61,
    text: 'SQL для включения правила',
  }],
  sources: [{
    file: 'docs/articles/sftp-rules-dr.md',
    section: 'Как включить',
    chunk_id: '092d7b55e2839363',
  }],
  comparison: {
    messageId: 'a03',
    rawHitAtTopK: false,
    restoredHitAtTopK: true,
    rawMrr: 0,
    restoredMrr: 1,
  },
  durationMs: 42,
};

function fakeFetch(payload = PAYLOAD, options = {}) {
  let calls = 0;
  let lastRequest = null;
  return {
    get calls() { return calls; },
    get lastRequest() { return lastRequest; },
    async fetch(url, request) {
      calls += 1;
      lastRequest = { url, ...request, body: JSON.parse(request.body) };
      if (options.error) throw options.error;
      return {
        ok: options.status ? options.status < 400 : true,
        status: options.status ?? 200,
        json: async () => payload,
      };
    },
  };
}

test('tool sends sessionId, originalQuestion, history and hint to the Host', async () => {
  const transport = fakeFetch();
  const tool = createMemorySearchTool({
    fetch: transport.fetch.bind(transport),
    baseUrl: 'http://127.0.0.1:3087',
    allowQuestion: true,
  });
  const result = await tool.execute({ question: 'как включить правило' }, { agent: agent() });

  assert.equal(tool.name, 'memory_search');
  assert.equal(tool.parameters.properties.question.type, 'string');
  assert.equal(transport.calls, 1);
  assert.equal(transport.lastRequest.url, 'http://127.0.0.1:3087/memory-lab/api/memory-search');
  assert.equal(transport.lastRequest.body.sessionId, 'session-a');
  assert.equal(transport.lastRequest.body.originalQuestion, A03);
  assert.equal(transport.lastRequest.body.questionHint, 'как включить правило');
  assert.deepEqual(transport.lastRequest.body.history, [
    { role: 'user', text: A01 },
    { role: 'assistant', text: 'Правило SftpFileDRInbound ...' },
    { role: 'user', text: A03 },
  ]);
  assert.match(result, /restoredQuestion: Как включить правило SftpFileDRInbound\?/u);
  assert.match(result, /memory:/u);
  assert.match(result, /goal:\n  - Разобраться с приёмом RC_DR/u);
  assert.match(result, /constraints:\n  - только по корпусу/u);
  assert.match(result, /chunk_id=092d7b55e2839363/u);
  assert.match(result, /SQL для включения правила/u);
});

test('restored-only formatting never exposes raw retrieval, gold or comparison', () => {
  const result = formatMemorySearchResult(PAYLOAD);
  assert.ok(!/comparison/iu.test(result));
  assert.ok(!/raw/iu.test(result));
  assert.ok(!/gold/iu.test(result));
  assert.ok(!/messageId/iu.test(result));
  assert.match(result, /weakContext: false/u);
});

test('weak context is surfaced as an explicit warning', () => {
  const result = formatMemorySearchResult({
    ...PAYLOAD,
    weakContext: true,
    contextSimilarity: 0.2,
    sources: [],
    hits: [],
  });
  assert.match(result, /weakContext: true/u);
  assert.match(result, /контекста недостаточно/u);
  assert.match(result, /sources: \(пусто\)/u);
  assert.match(result, /hits: \(пусто\)/u);
});

test('structured formatting returns verified answer and quotes without raw chunk text', () => {
  const result = formatMemorySearchResult({
    ...PAYLOAD,
    structured: {
      status: 'answered',
      answer: 'Правило включается через SQL.',
      clarification: null,
      sources: [{ source: 'docs/rule.md', section: 'Rules', chunk_id: '092d7b55e2839363' }],
      quotes: [{ chunk_id: '092d7b55e2839363', quote: 'SQL для включения правила' }],
    },
    verification: {
      quoteVerification: 'partial',
      draftQuoteCount: 2,
      verifiedQuoteCount: 1,
      quoteCount: 1,
      unsupportedQuoteCount: 1,
    },
    generator: { mode: 'llm' },
  });
  assert.match(result, /status: answered/u);
  assert.match(result, /answer: Правило включается через SQL\./u);
  assert.match(result, /quotes:/u);
  assert.match(result, /SQL для включения правила/u);
  assert.match(result, /verification: partial/u);
  assert.doesNotMatch(result, /hits:/u);
});

test('original chatQueryMode removes the question argument and hint', async () => {
  const transport = fakeFetch();
  const tool = createMemorySearchTool({
    fetch: transport.fetch.bind(transport),
    baseUrl: 'http://127.0.0.1:3087',
    allowQuestion: false,
  });
  assert.deepEqual(tool.parameters.properties, {});
  await tool.execute({ question: 'этот аргумент должен игнорироваться' }, { agent: agent() });
  assert.equal(transport.lastRequest.body.questionHint, undefined);
});

test('session id falls back to the owning session', async () => {
  const transport = fakeFetch();
  const tool = createMemorySearchTool({
    fetch: transport.fetch.bind(transport),
    baseUrl: 'http://127.0.0.1:3087',
  });
  const sessionAgent = {
    session: { id: 'session-b', snapshotEvents: () => events() },
  };
  await tool.execute({}, { agent: sessionAgent });
  assert.equal(transport.lastRequest.body.sessionId, 'session-b');
});

test('missing session id and missing human question are explicit errors', async () => {
  const transport = fakeFetch();
  const tool = createMemorySearchTool({
    fetch: transport.fetch.bind(transport),
    baseUrl: 'http://127.0.0.1:3087',
  });
  await assert.rejects(
    () => tool.execute({}, { agent: { session: { snapshotEvents: () => events() } } }),
    /session_id_missing/u,
  );
  await assert.rejects(
    () => tool.execute({}, {
      agent: { id: 's1', session: { snapshotEvents: () => [] } },
    }),
    /не найден видимый вопрос/u,
  );
  assert.equal(transport.calls, 0);
});

test('Host error payloads become tool errors with the contract code', async () => {
  const transport = fakeFetch({ ok: false, error: 'session_not_bound', message: 'run не привязан' }, { status: 409 });
  const tool = createMemorySearchTool({
    fetch: transport.fetch.bind(transport),
    baseUrl: 'http://127.0.0.1:3087',
  });
  await assert.rejects(
    () => tool.execute({}, { agent: agent() }),
    /memory_search: session_not_bound/u,
  );
});

test('tool timeout is reported without retry', async () => {
  const transport = fakeFetch(null, { error: Object.assign(new Error('aborted'), { name: 'TimeoutError' }) });
  const tool = createMemorySearchTool({
    fetch: transport.fetch.bind(transport),
    baseUrl: 'http://127.0.0.1:3087',
  });
  await assert.rejects(
    () => tool.execute({}, { agent: agent() }),
    /memory_search_timeout/u,
  );
  assert.equal(transport.calls, 1);
});

test('network failures are reported without leaking the URL body', async () => {
  const transport = fakeFetch(null, {
    error: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
  });
  const tool = createMemorySearchTool({
    fetch: transport.fetch.bind(transport),
    baseUrl: 'http://127.0.0.1:3087',
  });
  await assert.rejects(
    () => tool.execute({}, { agent: agent() }),
    /Host API недоступен \(ECONNREFUSED\)/u,
  );
});

test('configuredQueryMode reads the panel config and defaults to agent', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'memory-chat-config-'));
  const configPath = path.join(dir, 'config.json');
  try {
    assert.equal(configuredQueryMode({ configPath }), 'agent');
    writeFileSync(configPath, JSON.stringify({ chatQueryMode: 'original' }));
    assert.equal(configuredQueryMode({ configPath }), 'original');
    writeFileSync(configPath, JSON.stringify({ chatQueryMode: 'agent' }));
    assert.equal(configuredQueryMode({ configPath }), 'agent');
    writeFileSync(configPath, 'not json');
    assert.equal(configuredQueryMode({ configPath }), 'agent');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('panelConfigPath honours DSH_HOME', () => {
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = '/tmp/dsh-home-test';
  try {
    assert.equal(panelConfigPath(), '/tmp/dsh-home-test/memory-lab/config.json');
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  }
});

test('apply registers memory_search and follows live panel config changes', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'memory-chat-apply-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  try {
    const registrations = [];
    let disposed = 0;
    let cleanup = null;
    const ctx = {
      tools: {
        register(tool) {
          registrations.push(tool);
          return () => { disposed += 1; };
        },
      },
      effect(factory) {
        cleanup = factory();
      },
    };
    apply(ctx);
    assert.equal(registrations.length, 1);
    assert.equal(registrations[0].parameters.properties.question.type, 'string');

    const target = path.join(dir, 'memory-lab', 'config.json');
    // apply() reads $DSH_HOME/memory-lab/config.json; create it explicitly.
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify({ chatQueryMode: 'original' }));
    await new Promise((resolve) => setTimeout(resolve, 320));
    assert.ok(registrations.length >= 2);
    assert.deepEqual(registrations.at(-1).parameters.properties, {});
    assert.ok(disposed >= 1);
    assert.equal(typeof cleanup, 'function');
    cleanup();
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
