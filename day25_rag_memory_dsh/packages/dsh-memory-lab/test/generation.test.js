import assert from 'node:assert/strict';
import test from 'node:test';

import { createGenerators, extractiveDraft } from '../src/generation.js';
import { SchemaError } from '../src/errors.js';
import { verifyCitations } from '../src/quotes.js';
import { parseStructuredAnswer } from '../src/structured.js';
import { API, createFakeGenerators, createTestHost, invokeApi } from './helpers.js';

const HIT = {
  rank: 1,
  chunk_id: '0000000000000001',
  file: 'docs/fixture.md',
  section: 'Rules',
  lines: '1-2',
  vector_similarity: 0.7,
  text: 'Правило SftpFileDRInbound включается вручную через SQL в transport.sftp_rules.',
};

test('extractive generator returns structured answer with literal sources and quotes', () => {
  const draft = extractiveDraft({
    question: 'Как включить SftpFileDRInbound через SQL?',
    hits: [HIT],
  });
  assert.equal(draft.status, 'answered');
  const verification = verifyCitations({
    draftSources: draft.sources,
    draftQuotes: draft.quotes,
    hits: [HIT],
  });
  assert.equal(verification.quoteVerification, 'ok');
  assert.equal(verification.finalUnsupportedQuoteCount, 0);
  assert.ok(HIT.text.includes(verification.quotes[0].quote));
});

test('literal verification drops invented quotes and source mismatches', () => {
  const verification = verifyCitations({
    draftSources: [{ source: 'wrong', section: 'wrong', chunk_id: HIT.chunk_id }],
    draftQuotes: [
      { chunk_id: HIT.chunk_id, quote: 'Выдуманная цитата, которой нет в чанке.' },
      { chunk_id: HIT.chunk_id, quote: HIT.text },
    ],
    hits: [HIT],
  });
  assert.equal(verification.unsupportedQuoteCount, 1);
  assert.equal(verification.quoteCount, 1);
  assert.equal(verification.finalUnsupportedQuoteCount, 0);
  assert.equal(verification.sources[0].source, HIT.file);
});

test('answer schema failures expose a safe specific reason', () => {
  const base = {
    status: 'answered',
    answer: 'ok',
    clarification: null,
    sources: [{ source: 'docs/fixture.md', section: 'Fixture', chunk_id: HIT.chunk_id }],
    quotes: [{ chunk_id: HIT.chunk_id, quote: HIT.text }],
  };
  for (const [answer, reason] of [
    ['', 'answer_empty'],
    ['x'.repeat(1201), 'answer_too_long'],
    ['```text', 'answer_code_fence'],
    ['{"answer":"nested"}', 'answer_json_wrapper'],
  ]) {
    assert.throws(
      () => parseStructuredAnswer(JSON.stringify({ ...base, answer })),
      (error) => error.diagnostic?.reason === reason,
      reason,
    );
  }
});

test('memory-search returns verified structured answer instead of asking the agent to invent it', async () => {
  const ctx = await createTestHost();
  try {
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/memory-search`,
      body: {
        scenarioId: 'a',
        messageId: 'a01',
        originalQuestion: 'Разбери SftpFileDRInbound в fixture corpus.',
        history: [],
      },
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.json.structured.status, 'answered');
    assert.equal(response.json.structured.sources.length, 1);
    assert.equal(response.json.structured.quotes.length, 1);
    assert.equal(response.json.verification.finalUnsupportedQuoteCount, 0);
    assert.equal(response.json.generator.mode, 'extractive');
  } finally {
    await ctx.cleanup();
  }
});

test('memory-search converts a fully unsupported draft into abstain with no final quotes', async () => {
  const generators = createFakeGenerators({
    draft: {
      status: 'answered',
      answer: 'Выдуманный ответ.',
      clarification: null,
      sources: [{ source: 'wrong', section: 'wrong', chunk_id: '0000000000000001' }],
      quotes: [{ chunk_id: '0000000000000001', quote: 'Несуществующая дословная цитата.' }],
    },
  });
  const ctx = await createTestHost({ generators });
  try {
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/memory-search`,
      body: {
        scenarioId: 'a',
        messageId: 'a01',
        originalQuestion: 'Вопрос по fixture corpus.',
        history: [],
      },
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.json.structured.status, 'abstain');
    assert.deepEqual(response.json.structured.sources, []);
    assert.deepEqual(response.json.structured.quotes, []);
    assert.equal(response.json.verification.unsupportedQuoteCount, 1);
    assert.equal(response.json.verification.finalUnsupportedQuoteCount, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('schema failures expose only safe diagnostic and never model text', async () => {
  const ctx = await createTestHost({
    generators: createFakeGenerators({
      error: new SchemaError('SECRET_MODEL_OUTPUT', {
        stage: 'schema', shape: 'invalid_value', field: 'quotes', reason: 'quote_empty', count: 2,
      }),
    }),
  });
  try {
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/memory-search`,
      body: {
        scenarioId: 'a', messageId: 'a01', originalQuestion: 'Вопрос по fixture corpus.', history: [],
      },
    });
    assert.equal(response.status, 502);
    assert.equal(response.json.error, 'invalid_structured_answer');
    assert.match(response.json.message, /stage/);
    assert.match(response.json.message, /quote_empty/);
    assert.doesNotMatch(response.text, /SECRET_MODEL_OUTPUT/);
  } finally {
    await ctx.cleanup();
  }
});

test('allowed LLM generator streams strict JSON and returns verified structured answer', async () => {
  const draft = {
    status: 'answered',
    answer: 'Ответ по fixture corpus.',
    clarification: null,
    sources: [{ source: 'docs/fixture.md', section: 'Fixture', chunk_id: '0000000000000001' }],
    quotes: [{ chunk_id: '0000000000000001', quote: 'fixture chunk text for Fixture' }],
  };
  const ctx = await createTestHost({
    allowLiveLlm: true,
    llm: {
      stream: async function* () {
        yield { type: 'text-delta', text: JSON.stringify(draft) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
  });
  try {
    const config = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { generator: 'llm' },
    });
    assert.equal(config.status, 200, config.text);
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/memory-search`,
      body: {
        scenarioId: 'a',
        messageId: 'a01',
        originalQuestion: 'Вопрос по fixture corpus.',
        history: [],
      },
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.json.generator.mode, 'llm');
    assert.equal(response.json.structured.status, 'answered');
    assert.equal(response.json.verification.quoteVerification, 'ok');
    assert.equal(response.json.verification.finalUnsupportedQuoteCount, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('LLM generator is gated before a paid model call', async () => {
  let called = false;
  const ctx = await createTestHost({
    generators: createGenerators({
      stream: async function* () {
        called = true;
        yield { type: 'text-delta', text: '{}' };
      },
    }),
  });
  try {
    await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { generator: 'llm' },
    }).then((response) => assert.equal(response.status, 403));
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/memory-search`,
      body: {
        scenarioId: 'a',
        messageId: 'a01',
        originalQuestion: 'Вопрос по fixture corpus.',
        history: [],
      },
    });
    assert.equal(response.status, 200);
    assert.equal(called, false);
  } finally {
    await ctx.cleanup();
  }
});
