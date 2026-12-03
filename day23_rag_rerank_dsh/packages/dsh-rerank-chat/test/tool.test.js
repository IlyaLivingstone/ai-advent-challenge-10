import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  apply,
  createRerankSearchTool,
  formatChatContext,
  latestHumanQuestion,
} from '../src/index.js';

test('rerank_search sends only the question and formats panel-scoped chunks', async () => {
  let request;
  const tool = createRerankSearchTool({
    baseUrl: 'http://127.0.0.1:3084',
    fetch: async (url, init) => {
      request = { url, init };
      return new Response(JSON.stringify({
        ok: true,
        index: 's2',
        variant: 'hybrid-bm25',
        rewritten: false,
        params: {
          candidatePool: 40,
          preTopK: 8,
          postTopK: 4,
          similarityThreshold: 0.65,
        },
        hits: [{
          rank: 1,
          chunk_id: '0000000000000001',
          file: 'docs/fixture.md',
          section: 'Fixture',
          lines: '1-3',
          text: 'synthetic context',
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const text = await tool.execute({ query: 'ручной synthetic вопрос' }, {});
  assert.equal(request.url, 'http://127.0.0.1:3084/rerank-lab/api/chat-search');
  assert.deepEqual(JSON.parse(request.init.body), { question: 'ручной synthetic вопрос' });
  assert.match(text, /index=s2, variant=hybrid-bm25/);
  assert.match(text, /candidatePool=40 preTopK=8 postTopK=4 threshold=0.65/);
  assert.match(text, /\[1\] chunk_id=0000000000000001/);
  assert.match(text, /synthetic context/);
});

test('rerank_search surfaces Host errors without inventing retrieval output', async () => {
  const tool = createRerankSearchTool({
    fetch: async () => new Response(JSON.stringify({
      ok: false,
      code: 'rewrite_not_permitted',
      error: 'rewrite запрещён',
    }), { status: 403, headers: { 'content-type': 'application/json' } }),
  });
  await assert.rejects(
    () => tool.execute({ query: 'q01' }, {}),
    /rewrite_not_permitted/,
  );
});

test('latestHumanQuestion skips synthetic context and returns the latest human text', () => {
  const session = {
    snapshotEvents: () => [
      {
        type: 'user/message',
        data: {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'исходный вопрос' }],
        },
      },
      {
        type: 'user/message',
        data: {
          role: 'user',
          source: { kind: 'agent-inject' },
          content: [{ type: 'text', text: 'synthetic context' }],
        },
      },
    ],
  };
  assert.equal(latestHumanQuestion({ session }), 'исходный вопрос');
});

test('rerank_search forwards the exact human question alongside optional model query', async () => {
  let body;
  const tool = createRerankSearchTool({
    fetch: async (_url, init) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({
        ok: true,
        index: 's1',
        variant: 'vector',
        rewritten: false,
        params: {},
        hits: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const agent = {
    session: {
      snapshotEvents: () => [{
        type: 'user/message',
        data: {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'исходный вопрос' }],
        },
      }],
    },
  };
  await tool.execute({ query: 'фокусный запрос модели' }, { agent });
  assert.deepEqual(body, {
    question: 'фокусный запрос модели',
    originalQuestion: 'исходный вопрос',
  });
});

test('rerank_search works without a query argument when the session has a human message', async () => {
  let body;
  const tool = createRerankSearchTool({
    fetch: async (_url, init) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({
        ok: true,
        index: 's1',
        variant: 'vector',
        rewritten: false,
        params: {},
        hits: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const agent = {
    session: {
      snapshotEvents: () => [{
        type: 'user/message',
        data: {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'вопрос без query' }],
        },
      }],
    },
  };
  await tool.execute({}, { agent });
  assert.deepEqual(body, {
    question: 'вопрос без query',
    originalQuestion: 'вопрос без query',
  });
});

test('original mode registers a tool without query and sends only originalQuestion', async () => {
  let body;
  const tool = createRerankSearchTool({
    allowQuery: false,
    fetch: async (_url, init) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({
        ok: true,
        index: 's1',
        variant: 'vector',
        rewritten: false,
        params: {},
        hits: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(tool.parameters.properties.query, undefined);
  const agent = {
    session: {
      snapshotEvents: () => [{
        type: 'user/message',
        data: {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'точный вопрос' }],
        },
      }],
    },
  };
  await tool.execute({}, { agent });
  assert.deepEqual(body, { originalQuestion: 'точный вопрос' });
});

test('apply follows chatQueryMode changes without a process restart', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'rerank-chat-schema-'));
  const configPath = path.join(home, 'rerank-lab', 'config.json');
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, JSON.stringify({ chatQueryMode: 'original' }), 'utf8');
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  let registered = null;
  let cleanup = null;
  try {
    apply({
      tools: {
        register(definition) {
          registered = definition;
          return () => {};
        },
      },
      effect(fn) {
        cleanup = fn();
      },
    });
    assert.equal(registered.parameters.properties.query, undefined);

    await fs.writeFile(configPath, JSON.stringify({ chatQueryMode: 'agent' }), 'utf8');
    await new Promise((resolve) => setTimeout(resolve, 650));
    assert.equal(registered.parameters.properties.query.type, 'string');
  } finally {
    if (cleanup) cleanup();
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('formatChatContext explicitly reports an empty context', () => {
  const text = formatChatContext({
    index: 's1',
    variant: 'vector',
    rewritten: false,
    params: {},
    hits: [],
  });
  assert.match(text, /Ничего не найдено/);
  assert.match(text, /контекста недостаточно/);
});
