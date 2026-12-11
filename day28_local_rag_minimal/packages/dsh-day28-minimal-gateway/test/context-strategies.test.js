import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyContextStrategy,
  extractChunkText,
  retrievalTopK,
  splitSentencesWithOffsets,
  truncateChunkText,
} from '../src/rag/context-strategy.js';
import { PRIVATE_PROMPT } from './constants.js';
import { AnswerPipeline } from '../src/rag/pipeline.js';
import {
  createFakeGenerators,
  createFakeRetrieval,
  answeredDraft,
} from './helpers.js';

const LONG_TEXT = [
  'The retention policy keeps synthetic evidence for fourteen days.',
  'A filler sentence describes unrelated archival bookkeeping in detail.',
  'Operators may request a shorter retention window for test evidence.',
  'The archive window starts after ingestion and ends at the boundary.',
  'A final sentence confirms that no external knowledge is required here.',
  'Another archival paragraph adds bookkeeping detail that is not needed for the answer.',
  'The closing sentence keeps the chunk comfortably longer than the truncation window.',
].join(' ');

function multiHits(count = 5) {
  return Array.from({ length: count }, (_, index) => ({
    rank: index + 1,
    chunk_id: `00000000000000${String(index + 1).padStart(2, '0')}`,
    file: `docs/chunk-${index + 1}.md`,
    section: 'Retention',
    lines: `${index + 1}`,
    vector_score: (0.8 - index * 0.05 + 1) / 2,
    vector_similarity: 0.8 - index * 0.05,
    text: LONG_TEXT,
  }));
}

test('context-strategy: top-K per strategy is pinned', () => {
  assert.equal(retrievalTopK('full'), 5);
  assert.equal(retrievalTopK('truncate'), 5);
  assert.equal(retrievalTopK('extractive'), 5);
  assert.equal(retrievalTopK('topk3'), 3);
});

test('context-strategy: full leaves text unchanged and counts nothing', () => {
  const result = applyContextStrategy({
    strategy: 'full',
    question: 'retention window',
    hits: multiHits(5),
  });
  assert.equal(result.chunksUsed, 5);
  assert.equal(result.chunksDropped, 0);
  assert.equal(result.chunksTruncated, 0);
  assert.equal(result.chunkChars, LONG_TEXT.length * 5);
  assert.ok(result.chunks.every((chunk) => chunk.effectiveText === LONG_TEXT));
});

test('context-strategy: topk3 drops two chunks and asks retrieval for three', () => {
  const result = applyContextStrategy({
    strategy: 'topk3',
    question: 'retention window',
    hits: multiHits(3),
  });
  assert.equal(result.chunksUsed, 3);
  assert.equal(result.chunksDropped, 2);
  assert.equal(result.chunksRequested, 3);
  assert.equal(result.chunksTruncated, 0);
});

test('context-strategy: truncate is a <=500 prefix and a literal substring', () => {
  const chunk = {
    rank: 1,
    chunk_id: '0000000000000001',
    file: 'docs/long.md',
    section: 'Long',
    lines: '1',
    vector_score: 0.9,
    vector_similarity: 0.8,
    text: LONG_TEXT,
  };
  const result = applyContextStrategy({
    strategy: 'truncate',
    question: 'retention',
    hits: [chunk],
  });
  const effective = result.chunks[0].effectiveText;
  assert.ok(effective.length <= 500);
  assert.ok(chunk.text.includes(effective));
  assert.equal(result.chunksTruncated, 1);
  assert.ok(effective.endsWith('.'));
  const again = truncateChunkText(chunk.text);
  assert.deepEqual(again, {
    text: effective,
    changed: true,
    fallback: false,
  });
});

test('context-strategy: truncate falls back when the prefix is too short', () => {
  const text = `Hi. ${'x'.repeat(700)}`;
  const result = truncateChunkText(text);
  assert.equal(result.text, text);
  assert.equal(result.changed, false);
  assert.equal(result.fallback, true);
});

test('context-strategy: extractive picks a contiguous relevant window', () => {
  const chunk = {
    rank: 1,
    chunk_id: '0000000000000001',
    file: 'docs/long.md',
    section: 'Long',
    lines: '1',
    vector_score: 0.9,
    vector_similarity: 0.8,
    text: LONG_TEXT,
  };
  const result = applyContextStrategy({
    strategy: 'extractive',
    question: 'How long does the retention policy keep synthetic evidence?',
    hits: [chunk],
  });
  const effective = result.chunks[0].effectiveText;
  assert.ok(effective.length <= 600);
  assert.ok(chunk.text.includes(effective));
  assert.match(effective, /retention policy keeps synthetic evidence/);
  assert.equal(result.chunksTruncated, 1);
  const again = extractChunkText(chunk.text, new Set([
    'how', 'long', 'does', 'the', 'retention', 'policy', 'keep', 'synthetic', 'evidence',
  ]));
  assert.equal(again.text, effective);
});

test('context-strategy: extractive fallback and sentence offsets stay contiguous', () => {
  const tiny = `Tiny. ${'x'.repeat(700)}`;
  const result = extractChunkText(tiny, new Set(['unrelated']));
  assert.equal(result.text, tiny);
  assert.equal(result.fallback, true);
  const sentences = splitSentencesWithOffsets(LONG_TEXT);
  assert.equal(sentences[0].text, 'The retention policy keeps synthetic evidence for fourteen days.');
  const rebuilt = sentences.map((entry) => LONG_TEXT.slice(entry.start, entry.end)).join(' ');
  assert.equal(rebuilt, LONG_TEXT);
});

test('context-strategy: pipeline records strategy, dropped/truncated and budget fit', async () => {
  const retrieval = createFakeRetrieval({ hits: multiHits(5) });
  const generators = createFakeGenerators({
    localOptions: {
      draft: answeredDraft({
        chunkId: '0000000000000001',
        quote: 'The retention policy keeps synthetic evidence for fourteen days.',
        answer: 'Retention keeps synthetic evidence for fourteen days.',
      }),
    },
  });
  const pipeline = new AnswerPipeline({ retrieval, generators });
  const question = {
    id: 'q01',
    kind: 'control',
    question: 'How long does retention keep synthetic evidence?',
    expectedStatus: 'answered',
    requiredFacts: ['retention keeps synthetic evidence for fourteen days'],
  };
  const config = { index: 's1', abstainThreshold: 0.4, numCtx: 8192, maxTokens: 2048 };
  const item = (await pipeline.evaluateQuestion({
    question,
    config,
    scenario: 'context-variants',
    strategy: 'topk3',
    mode: 'local',
  })).item;
  assert.equal(item.itemId, 'topk3:q01');
  assert.equal(item.strategy, 'topk3');
  assert.equal(item.chunksRequested, 3);
  assert.equal(item.chunksUsed, 3);
  assert.equal(item.chunksDropped, 2);
  assert.equal(item.promptTokens, 1000);
  assert.equal(item.promptBudget, 6144);
  assert.equal(item.budgetFits, true);
  assert.equal(item.utilization, 0.162760);
  assert.equal(item.status, 'answered');
  assert.ok(!PRIVATE_PROMPT.test(JSON.stringify(item)));
});
