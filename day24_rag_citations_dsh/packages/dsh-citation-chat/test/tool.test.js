import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  apply,
  configuredGenerator,
  configuredQueryMode,
  createCitationAnswerTool,
  formatStructuredAnswer,
  latestHumanQuestion,
} from '../src/index.js';

const ANSWER_PAYLOAD = {
  ok: true,
  schemaVersion: 1,
  structured: {
    status: 'answered',
    answer: 'Fixture corpus хранит raw evidence 14 дней.',
    clarification: null,
    sources: [{
      source: 'docs/fixture-guide.md',
      section: 'Retention',
      chunk_id: '0000000000000002',
    }],
    quotes: [{
      chunk_id: '0000000000000002',
      quote: 'The fixture corpus keeps raw evidence for 14 days.',
    }],
  },
  verification: {
    quoteVerification: 'ok',
    draftQuoteCount: 1,
    verifiedQuoteCount: 1,
    quoteCount: 1,
    unsupportedQuoteCount: 0,
    finalUnsupportedQuoteCount: 0,
  },
  retrieval: { index: 's1', topK: 5, contextSimilarity: 0.61 },
  generator: { mode: 'extractive', provider: null, model: null },
  durationMs: 12,
};

test('citation_answer posts the question and formats the structured answer', async () => {
  let request;
  const tool = createCitationAnswerTool({
    baseUrl: 'http://127.0.0.1:3086',
    fetch: async (url, init) => {
      request = { url, init };
      return new Response(JSON.stringify(ANSWER_PAYLOAD), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(tool.name, 'citation_answer');
  assert.equal(tool.parameters.required, undefined);
  assert.equal(tool.parameters.properties.question.type, 'string');
  assert.equal(tool.parameters.additionalProperties, false);

  const text = await tool.execute({ question: 'Сколько дней fixture corpus хранит raw evidence?' }, {});
  assert.equal(request.url, 'http://127.0.0.1:3086/citation-lab/api/answer');
  assert.deepEqual(JSON.parse(request.init.body), {
    question: 'Сколько дней fixture corpus хранит raw evidence?',
  });
  assert.match(text, /status: answered/);
  assert.match(text, /answer: Fixture corpus хранит raw evidence 14 дней\./);
  assert.match(text, /\[1\] docs\/fixture-guide\.md · Retention \(chunk_id=0000000000000002\)/);
  assert.match(text, /\[0000000000000002\] «The fixture corpus keeps raw evidence for 14 days\.»/);
  assert.match(text, /verification: ok \(draft=1 verified=1 final=1 unsupported=0\)/);
  assert.match(text, /retrieval: index=s1 topK=5 contextSimilarity=0\.61/);
});

test('citation_answer surfaces Host errors without inventing facts', async () => {
  const tool = createCitationAnswerTool({
    fetch: async () => new Response(JSON.stringify({
      ok: false,
      error: 'llm_not_permitted',
      message: 'LLM generator/judge требует CITATION_ALLOW_LIVE_LLM=1',
    }), { status: 403, headers: { 'content-type': 'application/json' } }),
  });
  await assert.rejects(
    () => tool.execute({ question: 'вопрос про корпус' }, {}),
    /citation_answer: llm_not_permitted/,
  );
});

test('citation_answer validates question bounds and fallback locally', async () => {
  let called = false;
  const tool = createCitationAnswerTool({
    fetch: async () => {
      called = true;
      return new Response('{}', { status: 200 });
    },
  });
  await assert.rejects(() => tool.execute({}, {}), /question/);
  await assert.rejects(() => tool.execute({ question: 'ab' }, {}), /question/);
  await assert.rejects(() => tool.execute({ question: 'x'.repeat(1001) }, {}), /question/);
  assert.equal(called, false);
});

function fakeAgentWithQuestion(text) {
  return {
    session: {
      snapshotEvents: () => [{
        type: 'user/message',
        data: {
          message: {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text }],
          },
        },
      }],
    },
  };
}

test('original query mode has no question argument and uses the human message', async () => {
  let request;
  const tool = createCitationAnswerTool({
    allowQuestion: false,
    fetch: async (url, init) => {
      request = { url, init };
      return new Response(JSON.stringify(ANSWER_PAYLOAD), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.deepEqual(tool.parameters.properties, {});
  assert.equal(tool.parameters.required, undefined);
  const exec = { agent: fakeAgentWithQuestion('исходный вопрос пользователя') };
  await tool.execute({}, exec);
  assert.deepEqual(JSON.parse(request.init.body), {
    originalQuestion: 'исходный вопрос пользователя',
  });
});

test('agent query mode prefers its argument and falls back to the human message', async () => {
  const bodies = [];
  const tool = createCitationAnswerTool({
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify(ANSWER_PAYLOAD), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const exec = { agent: fakeAgentWithQuestion('исходный вопрос пользователя') };
  await tool.execute({ question: 'уточнённый запрос' }, exec);
  await tool.execute({}, exec);
  assert.equal(bodies[0].question, 'уточнённый запрос');
  assert.equal(bodies[1].question, 'исходный вопрос пользователя');
});

test('latestHumanQuestion reads only the real user turn', () => {
  const agent = fakeAgentWithQuestion('вопрос');
  assert.equal(latestHumanQuestion(agent), 'вопрос');
  assert.equal(latestHumanQuestion(null), null);
});

test('an abstain answer formats the clarification and empty citations', () => {
  const text = formatStructuredAnswer({
    structured: {
      status: 'abstain',
      answer: 'Не знаю.',
      clarification: 'Уточните, пожалуйста, о каком модуле идёт речь?',
      sources: [],
      quotes: [],
    },
    verification: { quoteVerification: 'none' },
    retrieval: { index: 's1', topK: 5, contextSimilarity: 0.2 },
    generator: { mode: 'extractive', provider: null, model: null },
  });
  assert.match(text, /status: abstain/);
  assert.match(text, /clarification: Уточните, пожалуйста, о каком модуле идёт речь\?/);
  assert.match(text, /sources: \(пусто\)/);
  assert.match(text, /quotes: \(пусто\)/);
});

test('configuredGenerator reads the panel config from the isolated DSH_HOME', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'citation-chat-config-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    assert.equal(configuredGenerator(), null);
    assert.equal(configuredQueryMode(), 'agent');
    await fs.mkdir(path.join(home, 'citation-lab'), { recursive: true });
    await fs.writeFile(
      path.join(home, 'citation-lab', 'config.json'),
      JSON.stringify({ generator: 'llm', chatQueryMode: 'original' }),
      'utf8',
    );
    assert.equal(configuredGenerator(), 'llm');
    assert.equal(configuredQueryMode(), 'original');
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('apply registers exactly one scoped tool and disposes it', () => {
  const registered = [];
  let cleanup = null;
  apply({
    tools: {
      register(definition) {
        registered.push(definition);
        return () => { registered.pop(); };
      },
    },
    effect(fn) {
      cleanup = fn();
    },
  });
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, 'citation_answer');
  assert.equal(typeof cleanup, 'function');
  cleanup();
  assert.equal(registered.length, 0);
});
