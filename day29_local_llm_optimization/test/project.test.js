import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { openProject, inspectIndex } from '../src/lib/project.js';
import {
  validateMatrix,
  validateEvaluation,
  buildConfigIndex,
  selectConfigs,
  promptRegistry,
} from '../src/lib/matrix.js';
import { loadControlSet } from '../src/lib/dataset.js';
import { loadPrompts } from '../src/lib/prompts.js';
import { sha256Text } from '../src/lib/fsutil.js';
import { loadMatrixFile, loadEvaluationFile } from '../src/lib/matrix.js';
import { PROJECT_DIR } from './helpers.js';

test('openProject: frozen matrix, dataset, prompts and Day28 modules are consistent', async () => {
  const project = await openProject();
  assert.equal(project.matrix.id, 'day29-local-llm-optimization-matrix-v1');
  assert.equal(project.dataset.questions.length, 10);
  assert.equal(project.prompts.size, 2);
  assert.equal(project.matrixValidation.ok, true);
  assert.equal(project.evaluationValidation.ok, true);
  assert.match(project.matrixSha256, /^[0-9a-f]{64}$/);
  assert.equal(
    sha256Text(project.day28Modules.generation.LLM_SYSTEM_PROMPT),
    project.prompts.get('strict-v1').sha256,
    'strict-v1 prompt must be byte-identical to the frozen Day 28 LLM_SYSTEM_PROMPT',
  );
  assert.equal(
    project.prompts.get('strict-v1').text,
    project.day28Modules.generation.LLM_SYSTEM_PROMPT,
  );
});

test('openProject: config index contains 6 main configs plus the C1b drift check', async () => {
  const project = await openProject();
  const index = buildConfigIndex(project.matrix);
  assert.deepEqual([...index.keys()], ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C1b']);
  const drift = index.get('C1b');
  assert.equal(drift.driftOf, 'C1');
  assert.equal(drift.model_tag, index.get('C1').model_tag);
  assert.equal(drift.num_ctx, index.get('C1').num_ctx);
  assert.equal(drift.prompt_sha256, index.get('C1').prompt_sha256);
});

test('selectConfigs: --all follows the frozen order, explicit ids are normalized', async () => {
  const project = await openProject();
  const all = selectConfigs(project.matrix, { all: true });
  assert.deepEqual(all.map((config) => config.id), ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C1b']);
  const subset = selectConfigs(project.matrix, { ids: ['C4', 'C1'] });
  assert.deepEqual(subset.map((config) => config.id), ['C1', 'C4']);
  assert.throws(
    () => selectConfigs(project.matrix, { ids: ['C9'] }),
    /неизвестная конфигурация C9/,
  );
  assert.throws(() => selectConfigs(project.matrix, {}), /--all/);
});

test('validateMatrix rejects a tampered frozen matrix', async () => {
  const { matrix } = await loadMatrixFile(path.join(PROJECT_DIR, 'config', 'matrix.json'));
  const broken = structuredClone(matrix);
  broken.configs[0].num_ctx = 4096;
  broken.configs[0].num_predict = 4096;
  const result = validateMatrix(broken);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes('num_predict должен быть меньше num_ctx')));

  const unknownPrompt = structuredClone(matrix);
  unknownPrompt.configs[0].prompt_sha256 = 'f'.repeat(64);
  const result2 = validateMatrix(unknownPrompt);
  assert.equal(result2.ok, false);
  assert.ok(result2.errors.some((message) => message.includes('prompt_sha256 не совпадает')));
});

test('validateEvaluation requires G1..G7 and selection rules', async () => {
  const { evaluation } = await loadEvaluationFile(
    path.join(PROJECT_DIR, 'config', 'evaluation.json'),
  );
  const broken = structuredClone(evaluation);
  broken.gates = broken.gates.filter((gate) => gate.id !== 'G7');
  delete broken.selection.budget_recommendation;
  const result = validateEvaluation(broken);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes('G7')));
  assert.ok(result.errors.some((message) => message.includes('budget_recommendation')));
});

test('loadControlSet rejects a dataset whose sha256 does not match the matrix', async () => {
  const project = await openProject();
  await assert.rejects(
    loadControlSet({
      file: project.day28.controlFile,
      expectedSha256: 'f'.repeat(64),
      expectedIds: project.matrix.dataset.questionIds,
    }),
    /контрольный dataset Day 28 изменился/,
  );
});

test('loadPrompts rejects a changed prompt file', async () => {
  const registry = new Map([[
    'strict-v1',
    {
      id: 'strict-v1',
      file: path.join(PROJECT_DIR, 'config', 'prompts', 'strict-v1.txt'),
      sha256: 'f'.repeat(64),
      chars: 989,
    },
  ]]);
  await assert.rejects(loadPrompts(registry), /prompt strict-v1 изменился/);
});

test('promptRegistry resolves the frozen prompt paths and hashes', async () => {
  const { matrix } = await loadMatrixFile(path.join(PROJECT_DIR, 'config', 'matrix.json'));
  const registry = promptRegistry(matrix, PROJECT_DIR);
  assert.equal(registry.get('strict-v1').sha256, matrix.prompts['strict-v1'].sha256);
  assert.equal(registry.size, 2);
});

test('inspectIndex verifies the read-only s1 index', async (t) => {
  const project = await openProject();
  const index = await inspectIndex({ matrix: project.matrix, day28: project.day28 });
  if (!index.actualChunks) {
    t.skip('публичный индекс s1 отсутствует в этом checkout (data/ gitignored)');
    return;
  }
  assert.deepEqual(index.errors, []);
  assert.equal(index.actualChunks, 139);
  assert.equal(index.actualChunksSha256, project.matrix.corpusIndex.chunksSha256);
});
