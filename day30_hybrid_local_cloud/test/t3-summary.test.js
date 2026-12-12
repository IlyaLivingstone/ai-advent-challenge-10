import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { APP_ROOT, loadConfig } from '../src/config.js';
import { computeAblation } from '../src/metrics.js';

const config = loadConfig();
const summary = fs.readFileSync(path.join(APP_ROOT, 'reports/day30-t3-summary.md'), 'utf8');
const hybrid = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'reports/raw/hybrid.json'), 'utf8'));
const cloudOnly = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'reports/raw/cloud-only.json'), 'utf8'));

function summaryRow(threshold, isDefault) {
  const label = `${threshold}${isDefault ? ' (default)' : ''}`;
  const line = summary.split('\n').find((entry) => entry.startsWith(`| ${label} |`));
  assert.ok(line, `missing summary ablation row ${label}`);
  return line.split('|').slice(1, -1).map((cell) => cell.trim());
}

test('t3 summary: derived == live hybrid column is computed from mismatch_ids_vs_live', () => {
  const ablation = computeAblation({
    hybridRecords: hybrid.records,
    cloudOnlyRecords: cloudOnly.records,
    config,
  });
  assert.equal(ablation.available, true);
  assert.equal(ablation.consistency.valid, true);

  const expected = new Map([
    [0.5, 'no → ["q04","q10"]'],
    [0.6, 'no → ["q10"]'],
    [0.7, 'no → ["q10"]'],
    [0.75, 'yes'],
    [0.8, 'yes'],
    [0.9, 'no → ["q01","q02","q05","q12","q18"]'],
  ]);
  for (const row of ablation.rows) {
    const cells = summaryRow(row.threshold, row.is_default);
    const actual = cells[cells.length - 1];
    const mismatch = row.mismatch_ids_vs_live ?? [];
    const model = row.matches_live ? 'yes' : `no → ${JSON.stringify(mismatch)}`;
    assert.equal(actual, model, `summary/computeAblation mismatch at τ=${row.threshold}`);
    assert.equal(actual, expected.get(row.threshold), `unexpected mismatch at τ=${row.threshold}`);
  }

  // The historical bug printed "yes" for every threshold because it read a
  // non-existent field. Guard against a regression that silently drops ids.
  const yesRows = ablation.rows.filter((row) => row.matches_live).map((row) => row.threshold);
  assert.deepEqual(yesRows, [0.75, 0.8]);
  assert.deepEqual(ablation.rows.find((row) => row.threshold === 0.9).mismatch_ids_vs_live, [
    'q01', 'q02', 'q05', 'q12', 'q18',
  ]);
  assert.deepEqual(ablation.rows.find((row) => row.threshold === 0.5).mismatch_ids_vs_live, [
    'q04', 'q10',
  ]);
  assert.deepEqual(ablation.rows.find((row) => row.threshold === 0.6).mismatch_ids_vs_live, ['q10']);
  assert.deepEqual(ablation.rows.find((row) => row.threshold === 0.7).mismatch_ids_vs_live, ['q10']);
});
