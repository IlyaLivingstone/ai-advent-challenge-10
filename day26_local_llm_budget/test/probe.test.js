import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  extractContextLength,
  parseDfAvailableBytes,
  parseGpuInfo,
  parseOllamaVersion,
  parseSwVers,
  parseSysctlValues,
} from '../src/lib/probe.js';

const fixtures = path.join(import.meta.dirname, '..', 'fixtures');

test('parseOllamaVersion reads the CLI version line', () => {
  assert.equal(parseOllamaVersion('ollama version is 0.21.2\n'), '0.21.2');
  assert.equal(parseOllamaVersion('0.21.2'), '0.21.2');
  assert.equal(parseOllamaVersion('nonsense'), null);
});

test('parseSwVers builds the OS display string', () => {
  const parsed = parseSwVers('ProductName:\t\tmacOS\nProductVersion:\t\t26.6.2\nBuildVersion:\t\t25G83\n');
  assert.equal(parsed.productVersion, '26.6.2');
  assert.equal(parsed.buildVersion, '25G83');
  assert.equal(parsed.os, 'macOS 26.6.2 (25G83)');
});

test('parseSysctlValues maps lines to requested keys in order', () => {
  const keys = ['hw.model', 'machdep.cpu.brand_string', 'hw.physicalcpu', 'hw.logicalcpu', 'hw.memsize'];
  const parsed = parseSysctlValues(
    'MacBookPro16,1\nIntel Core i7-9750H\n6\n12\n17179869184\n',
    keys,
  );
  assert.equal(parsed['hw.model'], 'MacBookPro16,1');
  assert.equal(parsed['hw.memsize'], '17179869184');
});

test('parseDfAvailableBytes reads the 1 KiB block available column', () => {
  const text = 'Filesystem     1024-blocks      Used Available Capacity iused      ifree %iused  Mounted on\n' +
    '/dev/disk1s1s1   488245288  16212108 120384596    12%  458732 1203845960    0%   /\n';
  assert.equal(parseDfAvailableBytes(text), 120384596 * 1024);
});

test('parseGpuInfo prefers the discrete GPU and parses VRAM', () => {
  const gpu = parseGpuInfo(JSON.parse(fs.readFileSync(path.join(fixtures, 'gpu.json'), 'utf8')));
  assert.equal(gpu.model, 'AMD Radeon Pro 5300M');
  assert.equal(gpu.vramBytes, 4 * 1024 ** 3);
  assert.equal(gpu.gpus.length, 2);
});

test('extractContextLength reads the architecture context_length key', () => {
  assert.equal(
    extractContextLength({ model_info: { 'general.architecture': 'qwen2', 'qwen2.context_length': 32768 } }),
    32768,
  );
  assert.equal(extractContextLength({ model_info: {} }), null);
});
