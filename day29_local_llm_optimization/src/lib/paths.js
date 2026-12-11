import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HarnessError } from './errors.js';
import { exists } from './fsutil.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Absolute path of `day29_local_llm_optimization/` (this project). */
export const PROJECT_DIR = path.resolve(HERE, '..', '..');
/** Absolute path of the repository root that contains day21..day29. */
export const REPO_ROOT = path.resolve(PROJECT_DIR, '..');

function envValue(env, key) {
  const value = env?.[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function resolveFrom(base, value) {
  return path.isAbsolute(value) ? value : path.resolve(base, value);
}

/**
 * Day 29 project paths. `config/` is frozen input (t1); `reports/` is written
 * by this harness; `reports/private/` holds text-bearing artifacts and is
 * git-ignored.
 */
export function resolveProjectPaths(env = process.env, projectDir = PROJECT_DIR) {
  const reportsDir = envValue(env, 'DAY29_REPORTS_DIR')
    ? resolveFrom(projectDir, envValue(env, 'DAY29_REPORTS_DIR'))
    : path.join(projectDir, 'reports');
  return {
    projectDir,
    repoRoot: path.resolve(projectDir, '..'),
    configDir: path.join(projectDir, 'config'),
    matrixFile: envValue(env, 'DAY29_MATRIX_FILE')
      ? resolveFrom(projectDir, envValue(env, 'DAY29_MATRIX_FILE'))
      : path.join(projectDir, 'config', 'matrix.json'),
    evaluationFile: envValue(env, 'DAY29_EVALUATION_FILE')
      ? resolveFrom(projectDir, envValue(env, 'DAY29_EVALUATION_FILE'))
      : path.join(projectDir, 'config', 'evaluation.json'),
    promptsDir: path.join(projectDir, 'config', 'prompts'),
    reportsDir,
    rawDir: path.join(reportsDir, 'raw'),
    privateDir: path.join(reportsDir, 'private'),
    snapshotFile: path.join(reportsDir, 'private', 'day29-context.json'),
    answersFile: path.join(reportsDir, 'private', 'day29-answers.jsonl'),
    itemsFile: path.join(reportsDir, 'day29-items.json'),
    matrixOutFile: path.join(reportsDir, 'day29-matrix.json'),
    tableFile: path.join(reportsDir, 'day29-table.md'),
    tableModelFile: path.join(reportsDir, 'day29-table.json'),
    verdictsFile: path.join(reportsDir, 'day29-verdicts.json'),
    readmeFile: path.join(projectDir, 'README.md'),
    videoScriptFile: path.join(projectDir, 'VIDEO_SCRIPT.md'),
    videoFile: path.join(projectDir, 'Demo29.mov'),
    uiFile: path.join(projectDir, 'ui', 'index.html'),
  };
}

/**
 * Day 28 is the read-only substrate: public dataset, public index, Java
 * retrieval runner and the frozen strict-schema modules used for scoring.
 *
 * Resolution order:
 *  1. `DAY29_DAY28_ROOT` (explicit; required when day29 is not a sibling);
 *  2. repository root, if the workspace layout is intact;
 *  3. this project directory (for a flattened deployment).
 *
 * Individual paths can still be overridden with `DAY29_CONTROL_FILE`,
 * `DAY29_INDEX_DIR`, `DAY29_RUNNER_HOME`, `DAY29_EMBEDDING_MODEL_PATH` and
 * `DAY29_MAVEN_REPO`.
 */
export async function resolveDay28Paths(env = process.env, projectDir = PROJECT_DIR) {
  const explicitRoot = envValue(env, 'DAY29_DAY28_ROOT');
  const repoRoot = path.resolve(projectDir, '..');
  const candidates = [
    explicitRoot ? resolveFrom(projectDir, explicitRoot) : null,
    path.join(repoRoot, 'day28_local_rag_minimal'),
    projectDir,
  ].filter(Boolean);

  let root = null;
  for (const candidate of candidates) {
    const controlFile = path.join(candidate, 'public-index', 'datasets', 'control-questions.json');
    const ragDir = path.join(
      candidate,
      'packages',
      'dsh-day28-minimal-gateway',
      'src',
      'rag',
    );
    // eslint-disable-next-line no-await-in-loop
    if (await exists(controlFile) && await exists(path.join(ragDir, 'structured.js'))) {
      root = candidate;
      break;
    }
  }
  if (!root) {
    throw new HarnessError(
      'day28_not_found',
      'не найден read-only Day 28: нужен public-index/datasets/control-questions.json '
        + 'и packages/dsh-day28-minimal-gateway/src/rag. '
        + 'Задайте DAY29_DAY28_ROOT=<путь к day28_local_rag_minimal>.',
      { candidates },
    );
  }

  const publicIndex = path.join(root, 'public-index');
  const datasetsDir = path.join(publicIndex, 'datasets');
  const controlFile = envValue(env, 'DAY29_CONTROL_FILE')
    ? resolveFrom(projectDir, envValue(env, 'DAY29_CONTROL_FILE'))
    : path.join(datasetsDir, 'control-questions.json');
  const indexDirS1 = envValue(env, 'DAY29_INDEX_DIR')
    ? resolveFrom(projectDir, envValue(env, 'DAY29_INDEX_DIR'))
    : path.join(publicIndex, 'data', 'index-s1');
  const indexDirS2 = envValue(env, 'DAY29_INDEX_DIR_S2')
    ? resolveFrom(projectDir, envValue(env, 'DAY29_INDEX_DIR_S2'))
    : path.join(publicIndex, 'data', 'index-s2');
  const runnerHome = envValue(env, 'DAY29_RUNNER_HOME')
    ? resolveFrom(projectDir, envValue(env, 'DAY29_RUNNER_HOME'))
    : path.join(root, 'runner');
  const modelPath = envValue(env, 'DAY29_EMBEDDING_MODEL_PATH')
    ?? envValue(env, 'EMBEDDING_MODEL_PATH')
    ?? path.join(os.homedir(), 'project', 'sufler-rc-robot', 'models', 'bge-m3');
  const mavenRepo = envValue(env, 'DAY29_MAVEN_REPO')
    ?? envValue(env, 'DAY28_MAVEN_REPO')
    ?? pickExistingMavenRepo(root, repoRoot);

  return {
    root,
    publicIndex,
    datasetsDir,
    controlFile,
    indexDirS1,
    indexDirS2,
    gatewayDir: path.join(root, 'packages', 'dsh-day28-minimal-gateway'),
    ragDir: path.join(root, 'packages', 'dsh-day28-minimal-gateway', 'src', 'rag'),
    runnerHome,
    modelPath,
    mavenRepo,
    corpusManifest: path.join(publicIndex, 'corpus-public', 'manifest.json'),
    indexMeta: path.join(indexDirS1, 'index-meta.json'),
  };
}

function pickExistingMavenRepo(root, repoRoot) {
  // A synchronous existence check is enough for a default; a stale path only
  // makes Maven fall back to its own default repository.
  const candidates = [
    path.join(root, 'runner', '.m2-local'),
    path.join(repoRoot, 'day28_local_rag', 'runner', '.m2-local'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
