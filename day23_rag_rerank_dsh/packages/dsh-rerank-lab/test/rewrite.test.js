import assert from 'node:assert/strict';
import test from 'node:test';

import { RewriteError } from '../src/errors.js';
import {
  REFUSAL_MARKERS,
  RewriteService,
  validateRewrite,
} from '../src/rewrite.js';

function fakeLlm(handler) {
  const calls = [];
  return {
    calls,
    stream(options) {
      calls.push(options);
      return (async function* generate() {
        yield* handler(options);
      })();
    },
  };
}

function textLlm(text, extraChunks = []) {
  return fakeLlm(function* generate() {
    yield { type: 'text-delta', index: 0, text };
    for (const chunk of extraChunks) yield chunk;
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}

test('validateRewrite normalizes quotes, fences and whitespace', () => {
  assert.equal(validateRewrite('  "поиск чанков"  '), 'поиск чанков');
  assert.equal(validateRewrite('```\nvector filter rerank\n```'), 'vector filter rerank');
  assert.equal(validateRewrite('`bm25   rrf`'), 'bm25 rrf');
  assert.equal(validateRewrite('  «не трогаем кавычки»  '), '«не трогаем кавычки»');
});

test('validateRewrite rejects empty, multiline, long and refusal answers', () => {
  assert.throws(() => validateRewrite('   '), RewriteError);
  assert.throws(() => validateRewrite('строка 1\nстрока 2'), /многострочный/);
  assert.throws(() => validateRewrite('x'.repeat(401)), /длиннее/);
  assert.throws(() => validateRewrite('Вот переформулированный запрос'), /отказа/);
  assert.throws(() => validateRewrite('запрос: как найти чанк'), /отказа/);
  assert.throws(() => validateRewrite('текст ```js``` хвост'), RewriteError);
  assert.throws(() => validateRewrite(null), RewriteError);
  assert.ok(REFUSAL_MARKERS.includes('не могу'));
});

test('RewriteService sends one pinned deepseek-flash call and returns the query', async () => {
  const llm = textLlm('поиск чанков vector filter rerank');
  const service = new RewriteService(llm);
  const result = await service.rewrite('исходный вопрос');

  assert.equal(result.query, 'поиск чанков vector filter rerank');
  assert.equal(result.provider, 'deepseek-official');
  assert.equal(result.model, 'deepseek-flash');
  assert.equal(typeof result.durationMs, 'number');
  assert.equal(llm.calls.length, 1);
  const [request] = llm.calls;
  assert.equal(request.temperature, 0);
  assert.equal(request.maxTokens, 300);
  assert.equal(request.provider, 'deepseek-official');
  assert.equal(request.model, 'deepseek-flash');
  assert.match(request.system, /ТОЛЬКО переформулированный запрос/);
  assert.match(request.system, /Не длиннее 300 символов/);
  assert.equal(request.messages.length, 1);
  assert.equal(request.messages[0].content[0].text, 'исходный вопрос');
});

test('RewriteService honours provider/model options', async () => {
  const llm = textLlm('q');
  const service = new RewriteService(llm, { provider: 'p1', model: 'm1' });
  const result = await service.rewrite('вопрос');
  assert.equal(result.provider, 'p1');
  assert.equal(result.model, 'm1');
  assert.equal(llm.calls[0].provider, 'p1');
  assert.equal(llm.calls[0].model, 'm1');
});

test('RewriteService rejects an empty answer without retrying', async () => {
  const llm = textLlm('   ');
  const service = new RewriteService(llm);
  await assert.rejects(() => service.rewrite('вопрос'), (error) => {
    assert.ok(error instanceof RewriteError);
    assert.match(error.message, /пустой/);
    return true;
  });
  assert.equal(llm.calls.length, 1);
});

test('RewriteService surfaces a non-stop finish reason', async () => {
  const llm = fakeLlm(function* generate() {
    yield { type: 'text-delta', index: 0, text: 'частичный' };
    yield {
      type: 'finish',
      reason: { kind: 'failure', failure: { code: 'AUTH', message: 'no key' } },
    };
  });
  const service = new RewriteService(llm);
  await assert.rejects(() => service.rewrite('вопрос'), /AUTH/);
  assert.equal(llm.calls.length, 1);
});

test('RewriteService maps a model timeout to rewrite_failed', async () => {
  const llm = fakeLlm(function* generate() {
    const error = new Error('aborted');
    error.name = 'TimeoutError';
    throw error;
  });
  const service = new RewriteService(llm);
  await assert.rejects(() => service.rewrite('вопрос'), (error) => {
    assert.ok(error instanceof RewriteError);
    assert.match(error.message, /время/);
    return true;
  });
});

test('RewriteService fails closed when ctx.llm is unavailable', async () => {
  const service = new RewriteService(null);
  assert.equal(service.available, false);
  await assert.rejects(() => service.rewrite('вопрос'), /llm service/);
});
