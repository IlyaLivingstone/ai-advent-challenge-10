import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPORT = path.resolve(HERE, '../../../reports/day24-results.json');
const LLM_DIAGNOSTIC_KEYS = ['finish', 'httpClass', 'providerCode'];
const STRUCTURED_DIAGNOSTIC_KEYS = ['field', 'shape', 'stage'];
const STRUCTURED_OPTIONAL_KEYS = ['count', 'reason'];
const STRUCTURED_REASONS = [
  'max_quotes',
  'not_array',
  'entry_not_object',
  'chunk_id_not_string',
  'quote_empty',
];

function expectedKind(questionId) {
  if (questionId.startsWith('tr')) return 'trap';
  if (questionId.startsWith('q')) return 'control';
  return null;
}

function assertErrorShape(entry, label) {
  assert.equal(typeof entry.questionId, 'string', `${label}: questionId`);
  assert.equal(typeof entry.code, 'string', `${label}: code`);
  assert.equal(entry.kind, expectedKind(entry.questionId), `${label}: kind`);
  assert.ok(Object.hasOwn(entry, 'diagnostic'), `${label}: diagnostic field`);
  if (entry.diagnostic !== null) {
    const keys = Object.keys(entry.diagnostic).sort();
    if (keys.includes('stage')) {
      for (const required of STRUCTURED_DIAGNOSTIC_KEYS) {
        assert.ok(keys.includes(required), `${label}: structured key ${required}`);
      }
      for (const key of keys) {
        assert.ok(
          STRUCTURED_DIAGNOSTIC_KEYS.includes(key) || STRUCTURED_OPTIONAL_KEYS.includes(key),
          `${label}: unexpected structured key ${key}`,
        );
      }
      assert.ok(['parse', 'schema'].includes(entry.diagnostic.stage));
      assert.equal(typeof entry.diagnostic.shape, 'string');
      assert.ok(
        entry.diagnostic.field === null
          || typeof entry.diagnostic.field === 'string',
      );
      if (entry.diagnostic.reason !== undefined) {
        assert.ok(STRUCTURED_REASONS.includes(entry.diagnostic.reason), `${label}: reason`);
      }
      if (entry.diagnostic.count !== undefined) {
        assert.ok(Number.isInteger(entry.diagnostic.count) && entry.diagnostic.count >= 0,
          `${label}: count`);
      }
    } else {
      assert.deepEqual(keys, LLM_DIAGNOSTIC_KEYS, `${label}: LLM diagnostic keys`);
      assert.equal(typeof entry.diagnostic.finish, 'string');
      assert.equal(typeof entry.diagnostic.httpClass, 'string');
      assert.ok(
        entry.diagnostic.providerCode === null
          || typeof entry.diagnostic.providerCode === 'string',
      );
    }
  }
}

test('report runs[].errors preserve questionId, kind, code and diagnostic (R1)', async (t) => {
  let report;
  try {
    report = JSON.parse(await fs.readFile(REPORT, 'utf8'));
  } catch (error) {
    t.skip(`reports/day24-results.json отсутствует: ${error.code}`);
    return;
  }
  assert.ok(Array.isArray(report.runs) && report.runs.length >= 1);
  let errorEntries = 0;
  for (const [index, run] of report.runs.entries()) {
    assert.ok(Array.isArray(run.errors), `run ${index}: errors array`);
    for (const [entryIndex, entry] of run.errors.entries()) {
      assertErrorShape(entry, `run ${index} error ${entryIndex}`);
      errorEntries += 1;
    }
  }
  assert.ok(errorEntries > 0, 'report must contain the observed live errors');

  const liveT11 = report.runs.find((run) => /t11/i.test(run.series ?? ''));
  assert.ok(liveT11, 't11 live run is present');
  assert.equal(liveT11.errors.length, 8);
  for (const entry of liveT11.errors) {
    assert.equal(entry.kind, 'control');
    assert.equal(entry.code, 'llm_error');
    assert.deepEqual(entry.diagnostic, {
      finish: 'max-tokens',
      providerCode: null,
      httpClass: 'none',
    });
  }

  for (const [index, entry] of (report.liveLlm?.errorDiagnostics ?? []).entries()) {
    assertErrorShape(entry, `liveLlm.errorDiagnostics ${index}`);
  }
});

test('R2: the F6 recommendation matches the current generator budget', async (t) => {
  let report;
  try {
    report = JSON.parse(await fs.readFile(REPORT, 'utf8'));
  } catch (error) {
    t.skip(`reports/day24-results.json отсутствует: ${error.code}`);
    return;
  }
  const f6 = (report.findings ?? []).find((entry) => entry.id === 'F6');
  assert.ok(f6, 'F6 finding is present');
  assert.match(f6.recommendation, /generator maxTokens=8000/);
  assert.doesNotMatch(f6.recommendation, /generator maxTokens=4000/);
  assert.match(f6.recommendation, /judge maxTokens=4000/);
});
