import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FILLER_SENTENCE,
  PROMPTS,
  SHORT_PROMPT_TEXT,
  buildFillerPrompt,
  buildShortPrompt,
  estimatePromptTokens,
  evaluateQuality,
  isPromptWithinRange,
  promptDescriptor,
  promptHash,
} from '../src/lib/prompts.js';
import { sha256Hex } from '../src/lib/util.js';

test('fixed prompts are stable and hashed from exact UTF-8 text', () => {
  assert.equal(buildShortPrompt(), SHORT_PROMPT_TEXT);
  assert.equal(PROMPTS.P1.id, 'P1');
  assert.equal(promptHash(SHORT_PROMPT_TEXT), `sha256:${sha256Hex(SHORT_PROMPT_TEXT)}`);
  const descriptor = promptDescriptor('S', SHORT_PROMPT_TEXT);
  assert.equal(descriptor.promptId, 'S');
  assert.equal(descriptor.promptHash.startsWith('sha256:'), true);
  assert.equal(descriptor.promptChars, SHORT_PROMPT_TEXT.length);
});

test('buildFillerPrompt is deterministic and hits the estimated target length', () => {
  const first = buildFillerPrompt(1024);
  const second = buildFillerPrompt(1024);
  assert.equal(first, second);
  assert.equal(first.includes(FILLER_SENTENCE), true);
  // Estimate uses 4.45 chars/token; whole sentences are never cut, so ±15 tokens is expected.
  assert.ok(Math.abs(estimatePromptTokens(first) - 1024) <= 15);
  assert.equal(first.endsWith('Summarize the text above in one short sentence.'), true);
});

test('prompt token acceptance ranges', () => {
  assert.equal(isPromptWithinRange('S', 32), true);
  assert.equal(isPromptWithinRange('S', 61), false);
  assert.equal(isPromptWithinRange('L', 1024), true);
  assert.equal(isPromptWithinRange('L', 800), false);
});

test('quality heuristics pass, fail and mark thinking-budget inconclusive', () => {
  assert.equal(evaluateQuality('P1', { responseText: '391', doneReason: 'stop' }).verdict, 'pass');
  assert.equal(evaluateQuality('P1', { responseText: '390', doneReason: 'stop' }).verdict, 'fail');
  assert.equal(
    evaluateQuality('P1', { responseText: '', doneReason: 'length', numPredict: 512 }).verdict,
    'inconclusive',
  );
  assert.equal(
    evaluateQuality('P2', { responseText: '- one\n- two\n- three', doneReason: 'stop' }).verdict,
    'pass',
  );
  assert.equal(evaluateQuality('P2', { responseText: 'plain text', doneReason: 'stop' }).verdict, 'fail');
  assert.equal(
    evaluateQuality('P3', { responseText: '```python\ndef add(a, b):\n    return a + b\n```', doneReason: 'stop' }).verdict,
    'pass',
  );
  assert.equal(evaluateQuality('P3', { responseText: 'def add(a, b): pass', doneReason: 'stop' }).verdict, 'fail');
});
