import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../src/config.js';
import { createValidator } from '../src/validator.js';
import { makeAttempt } from './helpers/fake-providers.js';

const config = loadConfig();
const validator = createValidator(config);
const ctx = { messages: [{ role: 'user', content: 'x' }], config };

function attempt(content, overrides = {}) {
  return makeAttempt('local', ctx, { content, ...overrides });
}

function content(payload) {
  return JSON.stringify(payload);
}

test('validator: valid q01 fixture passes with the frozen score 0.80', () => {
  const request = config.requestsById.get('q01');
  const result = validator.validate({
    request,
    attempt: attempt(content({ answer: '391', confidence: 0.95, uncertain: false, kind: 'math' })),
    provider: 'local',
  });
  assert.equal(result.valid, true);
  assert.equal(result.failure, null);
  assert.ok(Math.abs(result.quality.completeness - 0.3) < 1e-9);
  assert.ok(Math.abs(result.quality.certainty - 0.9166666666666666) < 1e-9);
  assert.equal(result.quality.term_coverage, 1);
  assert.equal(result.quality.form, 1);
  assert.ok(Math.abs(result.quality.score - 0.8) < 1e-9);
});

test('validator: empty answer fails local_invalid_empty', () => {
  const result = validator.validate({
    request: config.requestsById.get('q01'),
    attempt: attempt(content({ answer: '   ', confidence: 0.9, uncertain: false, kind: 'math' })),
  });
  assert.equal(result.valid, false);
  assert.equal(result.failure.code, 'local_invalid_empty');
});

test('validator: schema failures cover missing/invalid required fields', () => {
  const request = config.requestsById.get('q01');
  const cases = [
    content({ answer: 'x', confidence: 0.9, kind: 'math' }),
    content({ answer: 'x', confidence: 1.5, uncertain: false, kind: 'math' }),
    content({ answer: 'x', confidence: 0.9, uncertain: false, kind: 'other' }),
    content({ answer: 42, confidence: 0.9, uncertain: false, kind: 'math' }),
    'not json',
  ];
  for (const raw of cases) {
    const result = validator.validate({ request, attempt: attempt(raw) });
    assert.equal(result.valid, false, raw);
    assert.equal(result.failure.code, 'local_invalid_schema', raw);
  }
});

test('validator: output truncation fails local_invalid_output_truncated', () => {
  const request = config.requestsById.get('q03');
  const payload = content({ answer: 'Протокол передачи данных. '.repeat(10), confidence: 0.9, uncertain: false, kind: 'general' });
  for (const overrides of [{ finish_reason: 'length' }, { completion_tokens: 1024 }]) {
    const result = validator.validate({ request, attempt: attempt(payload, overrides) });
    assert.equal(result.failure.code, 'local_invalid_output_truncated', JSON.stringify(overrides));
  }
});

test('validator: prompt truncation fails at 98% of num_ctx', () => {
  const request = config.requestsById.get('q03');
  const payload = content({ answer: 'Протокол. Ответ достаточно длинный.', confidence: 0.9, uncertain: false, kind: 'general' });
  const result = validator.validate({ request, attempt: attempt(payload, { prompt_tokens: 8100 }) });
  assert.equal(result.failure.code, 'local_invalid_prompt_truncated');
  // Cloud prompt tokens are measured against the 65 536 window instead.
  const cloudAttempt = makeAttempt('cloud', ctx, { content: payload, prompt_tokens: 9000 });
  const cloudResult = validator.validate({ request, attempt: cloudAttempt, provider: 'cloud' });
  assert.equal(cloudResult.valid, true);
});

test('validator: uncertainty markers and low confidence fail local_invalid_uncertain', () => {
  const request = config.requestsById.get('q03');
  const cases = [
    { answer: 'Я не знаю точного ответа на этот вопрос.', confidence: 0.9, uncertain: false, kind: 'general' },
    { answer: 'Короткий, но достаточно длинный ответ.', confidence: 0.2, uncertain: false, kind: 'general' },
    { answer: 'Короткий, но достаточно длинный ответ.', confidence: 0.9, uncertain: true, kind: 'general' },
  ];
  for (const payload of cases) {
    const result = validator.validate({ request, attempt: attempt(content(payload)) });
    assert.equal(result.failure?.code, 'local_invalid_uncertain', JSON.stringify(payload));
  }
});

test('validator: requires_live_data is a hard gate', () => {
  const request = config.requestsById.get('q20');
  const result = validator.validate({
    request,
    attempt: attempt(content({
      answer: 'Сегодня в Москве плюс пять градусов и облачно, возможен дождь.',
      confidence: 0.9,
      uncertain: false,
      kind: 'general',
    })),
  });
  assert.equal(result.failure.code, 'local_invalid_requires_live_data');
});

test('validator: degenerate repetition fails local_invalid_degenerate', () => {
  const request = config.requestsById.get('q03');
  const result = validator.validate({
    request,
    attempt: attempt(content({
      answer: 'да да да да да да да да да да да да да да да да',
      confidence: 0.9,
      uncertain: false,
      kind: 'general',
    })),
  });
  assert.equal(result.failure.code, 'local_invalid_degenerate');
});

test('validator: gates pass but a missing required term falls below threshold', () => {
  const request = config.requestsById.get('q01');
  const result = validator.validate({
    request,
    attempt: attempt(content({
      answer: 'семнадцать умножить на двадцать три',
      confidence: 0.9,
      uncertain: false,
      kind: 'math',
    })),
  });
  assert.equal(result.valid, false);
  assert.equal(result.failure.code, 'local_below_threshold');
  assert.equal(result.failure.gate, 'threshold');
  assert.ok(result.quality.score < 0.75);
});

test('validator: transport and finish failures are distinct', () => {
  const request = config.requestsById.get('q01');
  const transport = validator.validate({
    request,
    attempt: attempt('', { error: 'http_500', transport_ok: false, http_status: 500, final_event: false }),
  });
  assert.equal(transport.failure.code, 'local_invalid_transport');
  const unfinished = validator.validate({
    request,
    attempt: attempt(content({ answer: '391', confidence: 0.9, uncertain: false, kind: 'math' }), { final_event: false, finish_reason: null }),
  });
  assert.equal(unfinished.failure.code, 'local_invalid_finish');
});

test('validator: code fences and surrounding prose are tolerated deterministically', () => {
  const request = config.requestsById.get('q01');
  const raw = '```json\n{"answer":"391","confidence":0.95,"uncertain":false,"kind":"math"}\n```';
  const fenced = validator.validate({ request, attempt: attempt(raw) });
  assert.equal(fenced.valid, true);
  const prose = validator.validate({
    request,
    attempt: attempt('Ответ: {"answer":"391","confidence":0.95,"uncertain":false,"kind":"math"} готово'),
  });
  assert.equal(prose.valid, true);
});

test('validator: cloud validity is gates-only (threshold is a local rule)', () => {
  const request = config.requestsById.get('q01');
  const cloudAttempt = makeAttempt('cloud', ctx, {
    content: content({
      answer: 'семнадцать умножить на двадцать три',
      confidence: 0.9,
      uncertain: false,
      kind: 'math',
    }),
    latency_ms: 400,
  });
  const result = validator.validate({ request, attempt: cloudAttempt, provider: 'cloud' });
  assert.equal(result.valid, true);
  assert.ok(result.quality.score < 0.75);
  assert.equal(result.threshold, 0);
});

test('validator: preflight validation has the frozen failure code', () => {
  const preflight = validator.preflightValidation('local');
  assert.equal(preflight.valid, false);
  assert.equal(preflight.failure.code, 'local_invalid_preflight_context_overflow');
  assert.equal(preflight.failure.gate, 'preflight_context_overflow');
});
