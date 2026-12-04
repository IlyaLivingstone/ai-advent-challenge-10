import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { TrapSetError } from '../src/errors.js';
import {
  TRAP_IDS,
  loadQuestionSet,
  normalizeQuestionSet,
} from '../src/questions.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const FIXTURE_CONTROL = path.join(HERE, 'fixtures', 'control-questions.json');
const FIXTURE_TRAP = path.join(HERE, 'fixtures', 'trap-questions.json');
const REAL_TRAP = path.join(ROOT, 'datasets', 'trap-questions.json');
const REAL_CONTROL = path.join(ROOT, 'datasets', 'control-questions.json');
const CONTROL_HASH = '91b798c22ce91b80fcc58c3cc246a49ecad1cdf11516ccc448bacd542174e9ee';

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

test('the fixture trap set is exactly five thematic unanswerable questions', async () => {
  const dataset = await loadQuestionSet({
    controlFile: FIXTURE_CONTROL,
    trapFile: FIXTURE_TRAP,
  });
  assert.equal(dataset.trap.length, 5);
  assert.deepEqual(dataset.trap.map((question) => question.id), [...TRAP_IDS]);
  assert.equal(dataset.plan.length, 15);
  for (const question of dataset.trap) {
    assert.equal(question.expectedStatus, 'abstain');
    assert.ok(question.absentTerms.length > 0);
    assert.equal(Object.hasOwn(question, 'expectedAnswer'), true);
    assert.equal(question.expectedAnswer, null);
  }
});

test('the real trap file follows the contract conventions', async () => {
  const raw = await readJson(REAL_TRAP);
  assert.equal(raw.schema_version, 1);
  assert.equal(raw.questions.length, 5);
  assert.deepEqual(raw.questions.map((question) => question.id), [...TRAP_IDS]);

  const control = await readJson(FIXTURE_CONTROL);
  const dataset = normalizeQuestionSet(control, raw);
  const controlIds = new Set(dataset.control.map((question) => question.id));
  const terms = new Set();

  for (const question of raw.questions) {
    assert.equal(question.expected.status, 'abstain');
    assert.equal(question.expected.answer, 'Не знаю.');
    assert.equal(question.expected.sources_empty, true);
    assert.equal(question.expected.quotes_empty, true);
    assert.ok(Array.isArray(question.similar_to) && question.similar_to.length > 0);
    for (const id of question.similar_to) {
      assert.ok(controlIds.has(id), `${question.id}: similar_to ${id}`);
    }
    assert.ok(Array.isArray(question.absent_terms) && question.absent_terms.length > 0);
    for (const term of question.absent_terms) {
      const normalized = term.toLocaleLowerCase('ru');
      assert.equal(terms.has(normalized), false, `duplicate absent_term ${term}`);
      terms.add(normalized);
    }
    for (const forbidden of ['expected_answer', 'gold', 'chunk_ids', 'answer', 'quotes']) {
      assert.equal(Object.hasOwn(question, forbidden), false, `${question.id}: ${forbidden}`);
    }
  }
  assert.equal(dataset.trap.length, 5);
});

test('the real trap file has no corpus-text-sized overlap with the fixture chunks', () => {
  // Offline-only structural guard: trap questions must not be copied from the
  // two synthetic fixture chunks (the real corpus check is scripts/check-trap-absence.mjs).
  const fixtureTexts = [
    'The fixture corpus keeps raw evidence for 14 days. Retention applies to synthetic evidence only.',
    'The synthetic index stores 98 chunks in structured mode.',
  ];
  return fs.readFile(REAL_TRAP, 'utf8').then((raw) => {
    for (const text of fixtureTexts) {
      for (let offset = 0; offset + 60 <= text.length; offset += 1) {
        assert.equal(raw.includes(text.slice(offset, offset + 60)), false);
      }
    }
  });
});

test('the trap loader rejects wrong count, duplicate ids, missing terms and forbidden fields', async () => {
  const control = await readJson(FIXTURE_CONTROL);
  const trap = await readJson(FIXTURE_TRAP);

  const four = JSON.parse(JSON.stringify(trap));
  four.questions = four.questions.slice(0, 4);
  assert.throws(
    () => normalizeQuestionSet(control, four),
    (error) => error instanceof TrapSetError && error.code === 'trap_set_invalid',
  );

  const duplicateId = JSON.parse(JSON.stringify(trap));
  duplicateId.questions[1].id = 'tr01';
  assert.throws(() => normalizeQuestionSet(control, duplicateId), TrapSetError);

  const emptyTerms = JSON.parse(JSON.stringify(trap));
  emptyTerms.questions[0].absent_terms = [];
  assert.throws(() => normalizeQuestionSet(control, emptyTerms), TrapSetError);

  const badExpected = JSON.parse(JSON.stringify(trap));
  badExpected.questions[0].expected.status = 'answered';
  assert.throws(() => normalizeQuestionSet(control, badExpected), TrapSetError);

  const withGold = JSON.parse(JSON.stringify(trap));
  withGold.questions[0].gold = { s1: { chunk_ids: ['0000000000000001'] } };
  assert.throws(() => normalizeQuestionSet(control, withGold), TrapSetError);

  const badSimilar = JSON.parse(JSON.stringify(trap));
  badSimilar.questions[0].similar_to = ['q99'];
  assert.throws(() => normalizeQuestionSet(control, badSimilar), TrapSetError);
});

test('control set: exactly 10 q01..q10 and the canonical Day 23 hash', async (t) => {
  let raw;
  try {
    raw = await readJson(REAL_CONTROL);
  } catch (error) {
    t.skip(`datasets/control-questions.json отсутствует (t2): ${error.code}`);
    return;
  }
  assert.equal(raw.schema_version, 1);
  assert.equal(raw.questions.length, 10);
  assert.deepEqual(
    raw.questions.map((question) => question.id),
    ['q01', 'q02', 'q03', 'q04', 'q05', 'q06', 'q07', 'q08', 'q09', 'q10'],
  );
  const canonical = JSON.stringify(raw.questions);
  const hash = createHash('sha256').update(canonical, 'utf8').digest('hex');
  assert.equal(hash, CONTROL_HASH);
});
