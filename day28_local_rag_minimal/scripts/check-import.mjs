#!/usr/bin/env node
/**
 * End-to-end import check without running a model: read the read-only Day 28
 * report + runtime summaries, build the imported store and the `/results`
 * model, then assert the exact contract §7.6 acceptance values.
 */

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Day28Importer } from '../packages/dsh-day28-minimal-gateway/src/import-day28.js';
import { buildResultsModel, EXPECTED_IMPORTED } from '../packages/dsh-day28-minimal-gateway/src/table-model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'day28-minimal-import-'));
try {
  const importer = new Day28Importer({ home, projectRoot: ROOT });
  const result = await importer.importNow({});
  assert.equal(result.imported, true, `import failed: ${importer.state.error ?? ''}`);
  const model = buildResultsModel({
    view: 'imported',
    imported: importer.store,
    generatedAt: '2026-12-10T00:00:00.000Z',
  });
  assert.equal(model.consistency.ok, true, JSON.stringify(model.consistency.diffs, null, 2));
  assert.equal(model.control.rows.length, EXPECTED_IMPORTED.controlRows);
  assert.equal(model.traps.rows.length, EXPECTED_IMPORTED.trapRows);
  assert.equal(model.variants.rows.length, EXPECTED_IMPORTED.variantRows);
  assert.equal(model.headline.localControl.correct, EXPECTED_IMPORTED.localControlCorrect);
  assert.equal(model.headline.cloudControl.correct, EXPECTED_IMPORTED.cloudControlCorrect);
  assert.equal(model.headline.localTraps.abstainCorrect, EXPECTED_IMPORTED.localTrapsAbstainCorrect);
  assert.equal(model.headline.cloudTraps.abstainCorrect, EXPECTED_IMPORTED.cloudTrapsAbstainCorrect);
  assert.equal(model.headline.localTraps.fabricated, 0);
  assert.equal(model.headline.retries.localControl.total, EXPECTED_IMPORTED.localControlRetries);
  assert.equal(model.headline.retries.localControl.items, EXPECTED_IMPORTED.localControlRetryItems);
  assert.equal(model.headline.retries.localTraps.total, EXPECTED_IMPORTED.localTrapsRetries);
  assert.equal(model.headline.retries.cloud.total, EXPECTED_IMPORTED.cloudRetries);
  assert.equal(model.headline.contextFit.localControl.fit, 10);
  assert.equal(model.headline.contextFit.localTraps.fit, 5);
  assert.equal(model.headline.contextFit.cloud.fit, 15);
  assert.equal(model.headline.variants.full.correct, 3);
  assert.equal(model.headline.variants.topk3.correct, 1);
  assert.equal(model.headline.variants.truncate.status, 'partial');
  assert.equal(model.headline.variants.truncate.attempted, 2);
  assert.equal(model.headline.variants.extractive.status, 'not_run');
  const topk3 = model.variants.rows.find((row) => row.strategy === 'topk3');
  assert.deepEqual(topk3.lostVsFull.ids, ['q03', 'q08', 'q09']);
  assert.deepEqual(topk3.gainedVsFull.ids, ['q10']);
  const control = model.headline.comparisonCounts.control;
  assert.deepEqual(
    { localEnough: control.localEnough, cloudNeeded: control.cloudNeeded, bothWrong: control.bothWrong, bothError: control.bothError },
    { localEnough: 3, cloudNeeded: 4, bothWrong: 1, bothError: 2 },
  );
  const traps = model.headline.comparisonCounts.traps;
  assert.equal(traps.localEnough, 1);
  assert.equal(traps.cloudNeeded, 4);
  assert.equal(model.provenance.kind, importer.state.provenance);
  console.log('[check-import] ok');
  console.log(`  provenance=${model.provenance.kind} importId=${String(model.provenance.importId).slice(0, 12)}…`);
  console.log(`  control ${model.headline.localControl.correct}/${model.headline.localControl.planned} local,`
    + ` ${model.headline.cloudControl.correct}/${model.headline.cloudControl.planned} cloud`);
  console.log(`  traps ${model.headline.localTraps.abstainCorrect}/5 local, ${model.headline.cloudTraps.abstainCorrect}/5 cloud`);
  console.log(`  variants full=${model.headline.variants.full.correct}/10 topk3=${model.headline.variants.topk3.correct}/10`
    + ` lost=${topk3.lostVsFull.ids.join(',')} gained=${topk3.gainedVsFull.ids.join(',')}`);
} finally {
  await fs.rm(home, { recursive: true, force: true });
}
