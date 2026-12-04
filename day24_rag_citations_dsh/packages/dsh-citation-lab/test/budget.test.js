import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { GENERATOR_MAX_TOKENS, LlmGenerator } from '../src/generation.js';
import { JUDGE_MAX_TOKENS, LlmJudge } from '../src/semantic.js';
import {
  MAX_ANSWER_CHARS,
  MAX_QUOTES,
  MAX_SOURCES,
  MAX_QUOTE_CHARS,
  MIN_QUOTE_CHARS,
} from '../src/state.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONTRACT = path.resolve(HERE, '../../../docs/day24-contract.md');

const VALID_ANSWER = {
  status: 'answered',
  answer: 'Fixture corpus хранит raw evidence 14 дней.',
  clarification: null,
  sources: [{ source: 'f', section: 's', chunk_id: '0000000000000001' }],
  quotes: [{ chunk_id: '0000000000000001', quote: 'The fixture corpus keeps raw evidence for 14 days.' }],
};

test('contract v7 generator 8000 and judge 4000 keep structured limits', () => {
  assert.equal(GENERATOR_MAX_TOKENS, 8000);
  assert.equal(new LlmGenerator(null).maxTokens, 8000);
  assert.equal(JUDGE_MAX_TOKENS, 4000);
  assert.equal(MAX_ANSWER_CHARS, 1200);
  assert.equal(MAX_QUOTES, 5);
  assert.equal(MAX_SOURCES, 5);
  assert.equal(MIN_QUOTE_CHARS, 20);
  assert.equal(MAX_QUOTE_CHARS, 400);
});

test('the generator sends maxTokens=8000 to the model', async () => {
  const seen = [];
  const llm = {
    async *stream(options) {
      seen.push(options);
      yield { type: 'text-delta', text: JSON.stringify(VALID_ANSWER) };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const generator = new LlmGenerator(llm);
  const draft = await generator.generate({ question: 'fixture evidence?', hits: [] });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].temperature, 0);
  assert.equal(seen[0].maxTokens, 8000);
  assert.equal(draft.status, 'answered');
});

test('the judge sends maxTokens=4000 to the model', async () => {
  const seen = [];
  const llm = {
    async *stream(options) {
      seen.push(options);
      yield {
        type: 'text-delta',
        text: JSON.stringify({
          verdict: 'correct',
          covered_facts: [1],
          contradicted_facts: [],
          reason: 'ok',
        }),
      };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const judge = new LlmJudge(llm);
  const result = await judge.judge({
    question: 'fixture evidence?',
    expectedAnswer: '14 days',
    requiredFacts: ['14 days'],
    answer: '14 days',
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].temperature, 0);
  assert.equal(seen[0].maxTokens, 4000);
  assert.equal(result.verdict, 'correct');
});

test('contract document records v9, max-tokens and maxQuotes cap rationale', async () => {
  const contract = await fs.readFile(CONTRACT, 'utf8');
  assert.match(contract, /Версия контракта: `9`/);
  assert.match(contract, /maxTokens: 8000/);
  assert.match(contract, /maxTokens: 4000/);
  assert.match(contract, /q07/);
  assert.match(contract, /q09/);
  assert.match(contract, /finish=max-tokens/);
  assert.match(contract, /maxQuotes=5/);
  assert.match(contract, /cap нормализации/);
  assert.match(contract, /threshold\/gold\/gates|Threshold, gold, gates/);
});
