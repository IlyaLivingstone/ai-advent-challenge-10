import test from 'node:test';
import assert from 'node:assert/strict';

import { PeakSampler } from '../src/lib/sampler.js';

const memory = {
  occupiedBytes: 1_000_000,
  availableBytes: 10_000_000,
  memoryPressureFreePercent: 50,
};
const swap = { usedBytes: 0 };

function makeSampler(overrides = {}) {
  return new PeakSampler({
    ramTotalBytes: 16 * 1024 ** 3,
    swapBaselineBytes: 0,
    intervalMs: 5,
    weightsDigest: 'sha256:aa',
    readMemory: async () => memory,
    readSwap: async () => swap,
    findPid: async () => [11],
    findModelPids: async () => [11],
    readFootprint: async () => 2_000_000,
    ...overrides,
  });
}

test('sampler accepts footprint only from a pid tied to the model blob', async () => {
  const sampler = makeSampler();
  await sampler.start();
  const summary = await sampler.stop();
  assert.equal(summary.pidVerified, true);
  assert.equal(summary.footprintVerified, true);
  assert.equal(summary.peakFootprintBytes, 2_000_000);
  assert.equal(summary.rawPeakFootprintBytes, 2_000_000);
});

test('sampler rejects an unrelated runner footprint (F3)', async () => {
  const sampler = makeSampler({
    findModelPids: async () => [],
    readFootprint: async () => 1_695_744,
    weightsBytes: 1_120_235_328,
  });
  await sampler.start();
  const summary = await sampler.stop();
  assert.equal(summary.pidVerified, false);
  assert.equal(summary.footprintVerified, false);
  assert.equal(summary.peakFootprintBytes, null);
  assert.equal(summary.unverifiedPeakFootprintBytes, 1_695_744);
  assert.ok(summary.unverifiedFootprintSamples >= 1);
});

test('sampler rejects an implausibly small footprint even for a verified pid', async () => {
  const sampler = makeSampler({
    weightsBytes: 1_120_235_328,
    readFootprint: async () => 1_695_744,
  });
  await sampler.start();
  const summary = await sampler.stop();
  assert.equal(summary.pidVerified, true);
  assert.equal(summary.footprintVerified, false);
  assert.equal(summary.peakFootprintBytes, null);
  assert.ok(summary.rejectedFootprintSamples >= 1);
});
