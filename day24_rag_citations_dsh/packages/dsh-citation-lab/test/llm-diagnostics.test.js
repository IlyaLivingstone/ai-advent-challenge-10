import assert from 'node:assert/strict';
import test from 'node:test';

import { JudgeError, LlmError } from '../src/errors.js';
import { LlmGenerator } from '../src/generation.js';
import { LlmJudge } from '../src/semantic.js';
import {
  diagnosticFromFinish,
  diagnosticFromStreamError,
  httpClassFromStatus,
  normalizeLlmDiagnostic,
  sanitizeProviderCode,
} from '../src/llm-diagnostics.js';

const HITS = [{
  rank: 1,
  chunk_id: '0000000000000001',
  file: 'docs/fixture-guide.md',
  section: 'Retention',
  lines: '1-3',
  text: 'The fixture corpus keeps raw evidence for 14 days.',
}];

function fakeStream(reason, text = '{"status":"abstain"}') {
  return {
    async *stream() {
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'finish', reason };
    },
  };
}

async function generatorError(reason) {
  const generator = new LlmGenerator(fakeStream(reason));
  try {
    await generator.generate({ question: 'fixture evidence?', hits: HITS });
  } catch (error) {
    return error;
  }
  throw new Error('expected generator to fail');
}

async function judgeError(reason) {
  const judge = new LlmJudge(fakeStream(reason));
  try {
    await judge.judge({
      question: 'fixture evidence?',
      expectedAnswer: '14 days',
      requiredFacts: ['14 days'],
      answer: '14 days',
    });
  } catch (error) {
    return error;
  }
  throw new Error('expected judge to fail');
}

test('diagnostic keeps exactly finish/providerCode/httpClass and drops everything else', () => {
  const diagnostic = normalizeLlmDiagnostic({
    finish: 'max-tokens',
    providerCode: 'RATE_LIMIT',
    httpClass: '4xx',
    message: 'SECRET_PROVIDER_MESSAGE',
    prompt: 'SECRET_PROMPT',
    answer: 'SECRET_ANSWER',
  });
  assert.deepEqual(diagnostic, {
    finish: 'max-tokens',
    providerCode: 'RATE_LIMIT',
    httpClass: '4xx',
  });
  assert.deepEqual(Object.keys(diagnostic).sort(), ['finish', 'httpClass', 'providerCode']);
  assert.equal(JSON.stringify(diagnostic).includes('SECRET'), false);

  assert.deepEqual(normalizeLlmDiagnostic({
    finish: 'made-up',
    providerCode: 'bad code with spaces',
    httpClass: 'teapot',
  }), {
    finish: 'none',
    providerCode: null,
    httpClass: 'unknown',
  });
  assert.equal(normalizeLlmDiagnostic(null), null);
  assert.equal(normalizeLlmDiagnostic('nope'), null);
});

test('provider codes are machine-code-shaped or dropped', () => {
  assert.equal(sanitizeProviderCode('AUTH'), 'AUTH');
  assert.equal(sanitizeProviderCode('RATE_LIMIT'), 'RATE_LIMIT');
  assert.equal(sanitizeProviderCode('a.b-c_1'), 'a.b-c_1');
  assert.equal(sanitizeProviderCode('bad code'), null);
  assert.equal(sanitizeProviderCode('x'.repeat(65)), null);
  assert.equal(sanitizeProviderCode(''), null);
  assert.equal(sanitizeProviderCode(null), null);
});

test('HTTP status is reduced to a class', () => {
  assert.equal(httpClassFromStatus(200), '2xx');
  assert.equal(httpClassFromStatus(302), '3xx');
  assert.equal(httpClassFromStatus(401), '4xx');
  assert.equal(httpClassFromStatus(429), '4xx');
  assert.equal(httpClassFromStatus(503), '5xx');
  assert.equal(httpClassFromStatus(undefined), 'none');
  assert.equal(httpClassFromStatus(0), 'unknown');
  assert.equal(httpClassFromStatus(700), 'unknown');
});

test('finish reasons and provider failure codes become safe diagnostics', () => {
  assert.deepEqual(diagnosticFromFinish({ kind: 'max-tokens' }), {
    finish: 'max-tokens',
    providerCode: null,
    httpClass: 'none',
  });
  assert.deepEqual(diagnosticFromFinish({
    kind: 'error',
    failure: {
      code: 'RATE_LIMIT',
      status: 429,
      message: 'SECRET_PROVIDER_MESSAGE',
    },
  }), {
    finish: 'error',
    providerCode: 'RATE_LIMIT',
    httpClass: '4xx',
  });
  assert.deepEqual(diagnosticFromFinish({
    kind: 'aborted',
    failure: { code: 'AUTH', status: 401 },
  }), {
    finish: 'aborted',
    providerCode: 'AUTH',
    httpClass: '4xx',
  });
});

test('timeouts and transport failures get closed categories', () => {
  const timeout = Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  assert.deepEqual(diagnosticFromStreamError(timeout), {
    finish: 'none',
    providerCode: null,
    httpClass: 'timeout',
  });
  const reset = Object.assign(new Error('reset'), { code: 'ECONNRESET' });
  assert.equal(diagnosticFromStreamError(reset).httpClass, 'network');
  assert.equal(diagnosticFromStreamError({ name: 'TypeError' }).httpClass, 'network');
  assert.equal(diagnosticFromStreamError({ name: 'Error' }).httpClass, 'unknown');
});

test('a thrown DSH provider failure keeps only code and HTTP class', () => {
  const thrown = Object.assign(new Error('SECRET_PROVIDER_MESSAGE'), {
    name: 'LlmError',
    code: 'AUTH',
    failure: { code: 'AUTH', status: 401, message: 'SECRET_PROVIDER_MESSAGE' },
  });
  assert.deepEqual(diagnosticFromStreamError(thrown), {
    finish: 'none',
    providerCode: 'AUTH',
    httpClass: '4xx',
  });
  assert.equal(JSON.stringify(diagnosticFromStreamError(thrown)).includes('SECRET'), false);
});

test('LlmError normalizes the diagnostic and never carries the provider message', () => {
  const error = new LlmError('internal text', {
    finish: 'max-tokens',
    providerCode: 'RATE_LIMIT',
    httpClass: '4xx',
    message: 'SECRET_PROVIDER_MESSAGE',
  });
  assert.equal(error.code, 'llm_error');
  assert.deepEqual(error.diagnostic, {
    finish: 'max-tokens',
    providerCode: 'RATE_LIMIT',
    httpClass: '4xx',
  });
  assert.equal(JSON.stringify(error.diagnostic).includes('SECRET'), false);
});

test('LlmGenerator exposes finish=max-tokens on a truncated control answer', async () => {
  const error = await generatorError({ kind: 'max-tokens' });
  assert.ok(error instanceof LlmError);
  assert.equal(error.code, 'llm_error');
  assert.deepEqual(error.diagnostic, {
    finish: 'max-tokens',
    providerCode: null,
    httpClass: 'none',
  });
  assert.equal(String(error.message).includes('SECRET'), false);
});

test('LlmGenerator exposes provider code and HTTP class without provider text', async () => {
  const error = await generatorError({
    kind: 'error',
    failure: {
      code: 'RATE_LIMIT',
      status: 429,
      message: 'SECRET_PROVIDER_MESSAGE',
    },
  });
  assert.ok(error instanceof LlmError);
  assert.deepEqual(error.diagnostic, {
    finish: 'error',
    providerCode: 'RATE_LIMIT',
    httpClass: '4xx',
  });
  assert.equal(JSON.stringify(error.diagnostic).includes('SECRET'), false);
  assert.equal(String(error.message).includes('SECRET_PROVIDER_MESSAGE'), false);
});

test('LlmJudge uses the same safe diagnostics', async () => {
  const error = await judgeError({
    kind: 'error',
    failure: { code: 'AUTH', status: 401, message: 'SECRET_PROVIDER_MESSAGE' },
  });
  assert.ok(error instanceof JudgeError);
  assert.equal(error.code, 'judge_error');
  assert.deepEqual(error.diagnostic, {
    finish: 'error',
    providerCode: 'AUTH',
    httpClass: '4xx',
  });
  assert.equal(JSON.stringify(error.diagnostic).includes('SECRET'), false);
});
