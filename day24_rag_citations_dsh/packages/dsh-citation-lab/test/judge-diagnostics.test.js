import assert from 'node:assert/strict';
import test from 'node:test';

import { JudgeError } from '../src/errors.js';
import { LlmJudge } from '../src/semantic.js';

function fakeJudge(text) {
  return {
    async *stream() {
      yield { type: 'text-delta', text };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
}

async function judgeDiagnostic(text, totalFacts = 3) {
  const judge = new LlmJudge(fakeJudge(text));
  try {
    await judge.judge({
      question: 'fixture question?',
      expectedAnswer: 'SECRET_EXPECTED',
      requiredFacts: ['f1', 'f2', 'f3'],
      answer: 'SECRET_CANDIDATE',
    });
  } catch (error) {
    assert.ok(error instanceof JudgeError);
    assert.equal(error.code, 'judge_error');
    return error.diagnostic;
  }
  throw new Error('expected judge to fail');
}

test('judge JSON failures keep closed parse diagnostics without model text', async () => {
  assert.deepEqual(await judgeDiagnostic('not json SECRET_MODEL_TEXT'), {
    stage: 'parse',
    shape: 'non_json',
    field: null,
  });
  assert.deepEqual(await judgeDiagnostic('{bad json SECRET_MODEL_TEXT}'), {
    stage: 'parse',
    shape: 'invalid_json',
    field: null,
  });
  assert.deepEqual(await judgeDiagnostic('   '), {
    stage: 'parse',
    shape: 'empty',
    field: null,
  });
  assert.deepEqual(await judgeDiagnostic('[]'), {
    stage: 'parse',
    shape: 'not_object',
    field: null,
  });
  const serialized = JSON.stringify(await judgeDiagnostic('SECRET_MODEL_TEXT'));
  assert.equal(serialized.includes('SECRET_MODEL_TEXT'), false);
  assert.equal(serialized.includes('SECRET_EXPECTED'), false);
  assert.equal(serialized.includes('SECRET_CANDIDATE'), false);
});

test('judge verdict/index/schema failures expose stage/shape/field', async () => {
  const wrongVerdict = JSON.stringify({
    verdict: 'perfect',
    covered_facts: [1],
    contradicted_facts: [],
    reason: 'ok',
  });
  assert.deepEqual(await judgeDiagnostic(wrongVerdict), {
    stage: 'schema',
    shape: 'invalid_value',
    field: 'verdict',
  });

  const coveredNotArray = JSON.stringify({
    verdict: 'correct',
    covered_facts: '1',
    contradicted_facts: [],
    reason: 'ok',
  });
  assert.deepEqual(await judgeDiagnostic(coveredNotArray), {
    stage: 'schema',
    shape: 'invalid_type',
    field: 'covered_facts',
  });

  const zeroIndex = JSON.stringify({
    verdict: 'correct',
    covered_facts: [0],
    contradicted_facts: [],
    reason: 'ok',
  });
  assert.deepEqual(await judgeDiagnostic(zeroIndex), {
    stage: 'schema',
    shape: 'invalid_value',
    field: 'covered_facts',
  });

  const outOfRange = JSON.stringify({
    verdict: 'correct',
    covered_facts: [4],
    contradicted_facts: [],
    reason: 'ok',
  });
  assert.deepEqual(await judgeDiagnostic(outOfRange), {
    stage: 'schema',
    shape: 'invalid_value',
    field: 'covered_facts',
  });

  const overlap = JSON.stringify({
    verdict: 'partial',
    covered_facts: [1],
    contradicted_facts: [1],
    reason: 'ok',
  });
  assert.deepEqual(await judgeDiagnostic(overlap), {
    stage: 'schema',
    shape: 'duplicate',
    field: 'contradicted_facts',
  });

  const longReason = JSON.stringify({
    verdict: 'correct',
    covered_facts: [1],
    contradicted_facts: [],
    reason: 'x'.repeat(301),
  });
  assert.deepEqual(await judgeDiagnostic(longReason), {
    stage: 'schema',
    shape: 'invalid_value',
    field: 'reason',
  });
});

test('a valid judge JSON, including one fenced answer, still passes', async () => {
  const payload = JSON.stringify({
    verdict: 'correct',
    covered_facts: [1, 2],
    contradicted_facts: [],
    reason: 'covered',
  });
  for (const text of [payload, `\`\`\`json\n${payload}\n\`\`\``]) {
    const judge = new LlmJudge(fakeJudge(text));
    const result = await judge.judge({
      question: 'fixture question?',
      expectedAnswer: 'expected',
      requiredFacts: ['f1', 'f2', 'f3'],
      answer: 'candidate',
    });
    assert.equal(result.verdict, 'correct');
    assert.equal(result.semanticMatch, 1);
  }
});
