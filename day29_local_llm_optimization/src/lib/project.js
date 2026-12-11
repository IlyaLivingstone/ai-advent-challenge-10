import path from 'node:path';

import { HarnessError } from './errors.js';
import { exists, readJson, sha256File, sha256Text } from './fsutil.js';
import { loadControlSet } from './dataset.js';
import { loadDay28Core } from './day28.js';
import {
  loadEvaluationFile,
  loadMatrixFile,
  promptRegistry,
  validateEvaluation,
  validateMatrix,
} from './matrix.js';
import { loadPrompts } from './prompts.js';
import { resolveDay28Paths, resolveProjectPaths } from './paths.js';

/**
 * Load and verify the frozen experiment inputs: matrix, evaluation rules,
 * read-only Day 28 dataset, prompt bytes and the public index metadata.
 *
 * Any mismatch is a hard error: every report must be traceable to exactly these
 * hashes. Day 21..Day 28 are only read.
 */
export async function openProject({ env = process.env, projectPaths = null } = {}) {
  const paths = projectPaths ?? resolveProjectPaths(env);
  const [{ matrix, sha256: matrixSha256, file: matrixFile }, {
    evaluation,
    sha256: evaluationSha256,
    file: evaluationFile,
  }] = await Promise.all([
    loadMatrixFile(paths.matrixFile),
    loadEvaluationFile(paths.evaluationFile),
  ]);

  const matrixCheck = validateMatrix(matrix);
  if (!matrixCheck.ok) {
    throw new HarnessError(
      'matrix_invalid',
      `matrix.json не прошёл валидацию: ${matrixCheck.errors.join('; ')}`,
      { errors: matrixCheck.errors },
    );
  }
  const evaluationCheck = validateEvaluation(evaluation);
  if (!evaluationCheck.ok) {
    throw new HarnessError(
      'evaluation_invalid',
      `evaluation.json не прошёл валидацию: ${evaluationCheck.errors.join('; ')}`,
      { errors: evaluationCheck.errors },
    );
  }

  const day28 = await resolveDay28Paths(env, paths.projectDir);
  const dataset = await loadControlSet({
    file: day28.controlFile,
    expectedSha256: matrix.dataset.sha256,
    expectedIds: matrix.dataset.questionIds,
  });
  const prompts = await loadPrompts(promptRegistry(matrix, paths.projectDir));
  const core = await loadDay28Core(env);

  // The frozen strict-v1 prompt must be byte-identical to the Day 28 module
  // constant; otherwise the "baseline" label would be a lie.
  const strictV1 = prompts.get('strict-v1');
  if (strictV1) {
    const moduleSha = core.modules.generation.LLM_SYSTEM_PROMPT;
    if (sha256Text(moduleSha) !== strictV1.sha256) {
      throw new HarnessError(
        'prompt_changed',
        'strict-v1 prompt не совпадает с замороженным LLM_SYSTEM_PROMPT Day 28',
      );
    }
  }

  return {
    paths,
    matrix,
    matrixSha256,
    matrixFile,
    evaluation,
    evaluationSha256,
    evaluationFile,
    day28,
    dataset,
    prompts,
    day28Modules: core.modules,
    matrixValidation: matrixCheck,
    evaluationValidation: evaluationCheck,
  };
}

/**
 * Verify that the read-only public index on disk is the one frozen in the
 * matrix: chunk count and chunks.jsonl hash. Never writes to the index.
 */
export async function inspectIndex({ matrix, day28 }) {
  const result = {
    index: matrix.corpusIndex.index,
    dir: day28.indexDirS1,
    expectedChunks: matrix.corpusIndex.chunks,
    expectedChunksSha256: matrix.corpusIndex.chunksSha256,
    actualChunks: null,
    actualChunksSha256: null,
    meta: null,
    errors: [],
    warnings: [],
  };
  if (!await exists(day28.indexMeta)) {
    result.errors.push(`index-meta.json не найден: ${day28.indexMeta}`);
    return result;
  }
  const meta = await readJson(day28.indexMeta, 'index-meta.json');
  result.meta = {
    chunks: Number.isInteger(meta.chunks) ? meta.chunks : null,
    chunksSha256: typeof meta.chunksSha256 === 'string' ? meta.chunksSha256 : null,
    embedder: meta.embedder ?? null,
    dim: meta.dim ?? null,
    strategy: meta.strategy ?? null,
    luceneVersion: meta.luceneVersion ?? null,
  };
  result.actualChunks = result.meta.chunks;
  if (result.meta.chunks !== matrix.corpusIndex.chunks) {
    result.errors.push(
      `index-s1: chunks=${result.meta.chunks}, в матрице ${matrix.corpusIndex.chunks}`,
    );
  }
  const chunksFile = path.join(
    day28.indexDirS1,
    typeof meta.chunksCopy === 'string' ? meta.chunksCopy : 'chunks.jsonl',
  );
  if (await exists(chunksFile)) {
    const sha = await sha256File(chunksFile);
    result.actualChunksSha256 = sha;
    if (sha !== matrix.corpusIndex.chunksSha256) {
      result.errors.push('index-s1: chunks.jsonl не совпадает с matrix.corpusIndex.chunksSha256');
    }
  } else {
    result.warnings.push(`chunks.jsonl не найден: ${chunksFile}`);
  }
  for (const file of ['vectors.bin', 'segments_1', '_0.cfs']) {
    if (!await exists(path.join(day28.indexDirS1, file))) {
      result.errors.push(`index-s1: нет ${file}`);
    }
  }
  return result;
}
