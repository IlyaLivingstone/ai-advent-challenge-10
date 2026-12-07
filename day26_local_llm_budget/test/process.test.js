import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ollamaReportedSize,
  parseFootprintBytes,
  parseOllamaPs,
} from '../src/lib/process.js';

const fixtures = path.join(import.meta.dirname, '..', 'fixtures');

test('parseFootprintBytes extracts exact bytes from footprint output', () => {
  const text = fs.readFileSync(path.join(fixtures, 'footprint.txt'), 'utf8');
  assert.equal(parseFootprintBytes(text), 1_981_440_000);
  assert.equal(parseFootprintBytes('no footprint here'), null);
});

test('parseOllamaPs reads PROCESSOR and model rows', () => {
  const text = fs.readFileSync(path.join(fixtures, 'ollama-ps.txt'), 'utf8');
  const parsed = parseOllamaPs(text);
  assert.equal(parsed.processor, '100% CPU');
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].name, 'qwen:1.8b');
  assert.equal(parsed.rows[0].size, '2.5 GB');
});

test('parseOllamaPs handles an empty table', () => {
  const parsed = parseOllamaPs('NAME    ID    SIZE    PROCESSOR    CONTEXT    UNTIL\n');
  assert.deepEqual(parsed.rows, []);
  assert.equal(parsed.processor, null);
});

test('ollamaReportedSize picks /api/ps size for a model', () => {
  assert.equal(ollamaReportedSize([{ name: 'qwen:1.8b', size: 2_550_000_000 }], 'qwen:1.8b'), 2_550_000_000);
  assert.equal(ollamaReportedSize([], 'qwen:1.8b'), null);
});
