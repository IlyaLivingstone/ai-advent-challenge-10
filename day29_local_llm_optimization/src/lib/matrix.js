import path from 'node:path';

import { HarnessError } from './errors.js';
import { readJson, sha256File } from './fsutil.js';

const SHA256 = /^[0-9a-f]{64}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0;
}

/**
 * Load the frozen Day 29 matrix plus its byte hash. The hash is provenance:
 * every report records which matrix produced it.
 */
export async function loadMatrixFile(file) {
  const [matrix, sha256] = await Promise.all([readJson(file, 'matrix.json'), sha256File(file)]);
  return { matrix, sha256, file };
}

export async function loadEvaluationFile(file) {
  const [evaluation, sha256] = await Promise.all([
    readJson(file, 'evaluation.json'),
    sha256File(file),
  ]);
  return { evaluation, sha256, file };
}

/** Structural validation of the frozen matrix; returns all problems at once. */
export function validateMatrix(matrix) {
  const errors = [];
  const warnings = [];
  const fail = (message) => errors.push(message);

  if (!isPlainObject(matrix)) {
    return { ok: false, errors: ['matrix.json: ожидается JSON-объект'], warnings };
  }
  if (matrix.schemaVersion !== 1) fail('matrix.json: schemaVersion должен быть 1');
  if (matrix.status !== 'frozen') {
    warnings.push(`matrix.json: status=${String(matrix.status)}, ожидался frozen`);
  }
  if (!isPlainObject(matrix.dataset)) {
    fail('matrix.json: нет dataset');
  } else {
    if (!SHA256.test(String(matrix.dataset.sha256 ?? ''))) {
      fail('matrix.json: dataset.sha256 должен быть sha256-hex');
    }
    if (!Array.isArray(matrix.dataset.questionIds) || matrix.dataset.questionIds.length !== 10) {
      fail('matrix.json: dataset.questionIds должен содержать ровно 10 id');
    }
  }
  if (!isPlainObject(matrix.corpusIndex)) {
    fail('matrix.json: нет corpusIndex');
  } else {
    if (matrix.corpusIndex.index !== 's1') {
      fail('matrix.json: corpusIndex.index должен быть s1 (другие индексы не входят в Day 29)');
    }
    if (!SHA256.test(String(matrix.corpusIndex.chunksSha256 ?? ''))) {
      fail('matrix.json: corpusIndex.chunksSha256 должен быть sha256-hex');
    }
    if (!isPositiveInt(matrix.corpusIndex.chunks)) {
      fail('matrix.json: corpusIndex.chunks должен быть положительным целым');
    }
    if (matrix.corpusIndex.readOnly !== true) {
      fail('matrix.json: corpusIndex.readOnly должен быть true');
    }
  }

  const prompts = matrix.prompts;
  if (!isPlainObject(prompts)) {
    fail('matrix.json: нет prompts');
  } else {
    for (const [id, prompt] of Object.entries(prompts)) {
      if (!isPlainObject(prompt)) {
        fail(`matrix.json: prompts.${id} должен быть объектом`);
        continue;
      }
      if (!SHA256.test(String(prompt.sha256 ?? ''))) {
        fail(`matrix.json: prompts.${id}.sha256 должен быть sha256-hex`);
      }
      if (!isPositiveInt(prompt.chars)) {
        fail(`matrix.json: prompts.${id}.chars должен быть положительным целым`);
      }
      if (typeof prompt.path !== 'string' || prompt.path.length === 0) {
        fail(`matrix.json: prompts.${id}.path должен быть непустой строкой`);
      }
    }
  }

  const configs = matrix.configs;
  if (!Array.isArray(configs) || configs.length < 2) {
    fail('matrix.json: configs должен содержать минимум 2 конфигурации');
  } else {
    const seen = new Set();
    for (const config of configs) {
      if (!isPlainObject(config)) {
        fail('matrix.json: каждая config должна быть объектом');
        continue;
      }
      const id = String(config.id ?? '');
      if (id.length === 0) fail('matrix.json: config без id');
      if (seen.has(id)) fail(`matrix.json: повторяющийся config id ${id}`);
      seen.add(id);
      for (const field of ['label', 'model_tag', 'quantization', 'prompt_id', 'series', 'axis']) {
        if (typeof config[field] !== 'string' || config[field].length === 0) {
          fail(`matrix.json: config ${id}: поле ${field} должно быть непустой строкой`);
        }
      }
      if (!Number.isFinite(config.parameters_b) || config.parameters_b <= 0) {
        fail(`matrix.json: config ${id}: parameters_b должен быть положительным числом`);
      }
      if (!isPositiveInt(config.num_ctx)) {
        fail(`matrix.json: config ${id}: num_ctx должен быть положительным целым`);
      }
      if (!isPositiveInt(config.num_predict)) {
        fail(`matrix.json: config ${id}: num_predict должен быть положительным целым`);
      }
      if (isPositiveInt(config.num_ctx) && isPositiveInt(config.num_predict)
          && config.num_predict >= config.num_ctx) {
        fail(`matrix.json: config ${id}: num_predict должен быть меньше num_ctx`);
      }
      if (!SHA256.test(String(config.prompt_sha256 ?? ''))) {
        fail(`matrix.json: config ${id}: prompt_sha256 должен быть sha256-hex`);
      } else if (isPlainObject(prompts)
          && isPlainObject(prompts[config.prompt_id])
          && prompts[config.prompt_id].sha256 !== config.prompt_sha256) {
        fail(`matrix.json: config ${id}: prompt_sha256 не совпадает с prompts.${config.prompt_id}`);
      }
      if (!SHA256.test(String(config.expected_manifest_sha256 ?? ''))) {
        fail(`matrix.json: config ${id}: expected_manifest_sha256 должен быть sha256-hex`);
      }
    }
  }

  if (!isPlainObject(matrix.fixed)) {
    fail('matrix.json: нет fixed');
  } else {
    const fixed = matrix.fixed;
    for (const field of ['temperature', 'top_p', 'seed', 'num_predict', 'top_k']) {
      if (!Number.isFinite(fixed[field])) fail(`matrix.json: fixed.${field} должен быть числом`);
    }
    if (fixed.think !== false) fail('matrix.json: fixed.think должен быть false');
    if (!Array.isArray(fixed.order) || fixed.order.length === 0) {
      fail('matrix.json: fixed.order должен быть непустым массивом');
    } else if (Array.isArray(configs)) {
      const known = new Set(configs.map((config) => config.id));
      const driftId = matrix.driftCheckConfig?.id;
      if (driftId) known.add(driftId);
      for (const id of fixed.order) {
        if (!known.has(id)) fail(`matrix.json: fixed.order ссылается на неизвестный config ${id}`);
      }
      for (const id of known) {
        if (!fixed.order.includes(id)) {
          warnings.push(`matrix.json: config ${id} отсутствует в fixed.order`);
        }
      }
    }
  }

  if (!isPlainObject(matrix.driftCheckConfig)) {
    fail('matrix.json: нет driftCheckConfig');
  } else if (!isPlainObject(matrix.driftCheckConfig.tolerance)) {
    fail('matrix.json: driftCheckConfig.tolerance должен быть объектом');
  }

  return { ok: errors.length === 0, errors, warnings };
}

/** Structural validation of the frozen evaluation rules (what the harness uses). */
export function validateEvaluation(evaluation) {
  const errors = [];
  const warnings = [];
  if (!isPlainObject(evaluation)) {
    return { ok: false, errors: ['evaluation.json: ожидается JSON-объект'], warnings };
  }
  if (evaluation.schemaVersion !== 1) errors.push('evaluation.json: schemaVersion должен быть 1');
  const gateIds = Array.isArray(evaluation.gates)
    ? evaluation.gates.map((gate) => gate?.id)
    : [];
  for (const id of ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7']) {
    if (!gateIds.includes(id)) errors.push(`evaluation.json: нет гейта ${id}`);
  }
  if (!isPlainObject(evaluation.selection)) {
    errors.push('evaluation.json: нет selection');
  } else {
    for (const field of ['primary_recommendation', 'budget_recommendation', 'axis_decisions']) {
      if (!isPlainObject(evaluation.selection)) break;
      if (evaluation.selection[field] === undefined) {
        errors.push(`evaluation.json: selection.${field} не задан`);
      }
    }
  }
  if (!isPlainObject(evaluation.metrics)) {
    errors.push('evaluation.json: нет metrics');
  } else {
    if (!Number.isFinite(evaluation.metrics.vram?.gate_mib)) {
      errors.push('evaluation.json: metrics.vram.gate_mib должен быть числом');
    }
    if (!Number.isFinite(evaluation.metrics.ram?.gate_pct)) {
      errors.push('evaluation.json: metrics.ram.gate_pct должен быть числом');
    }
  }
  if (!isPlainObject(evaluation.table) || !Array.isArray(evaluation.table.config_columns)) {
    errors.push('evaluation.json: table.config_columns должен быть массивом');
  }
  if (!isPlainObject(evaluation.privacy)) {
    warnings.push('evaluation.json: нет privacy (privacy-check всё равно выполняется)');
  }
  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Config lookup including the synthetic drift-check config (`C1b`), which is
 * defined by `driftCheckConfig.basedOn` and reuses the base config's model,
 * context and prompt. It is excluded from the main comparison table.
 */
export function buildConfigIndex(matrix) {
  const map = new Map();
  for (const config of matrix.configs ?? []) {
    map.set(config.id, {
      ...config,
      series: config.series ?? 'main',
      driftOf: null,
      partial: false,
    });
  }
  const drift = matrix.driftCheckConfig;
  if (isPlainObject(drift) && typeof drift.id === 'string') {
    if (map.has(drift.id)) {
      throw new HarnessError('matrix_invalid', `driftCheckConfig.id ${drift.id} совпадает с main config`);
    }
    const base = map.get(drift.basedOn);
    if (!base) {
      throw new HarnessError(
        'matrix_invalid',
        `driftCheckConfig.basedOn=${String(drift.basedOn)} не найден среди configs`,
      );
    }
    map.set(drift.id, {
      ...base,
      id: drift.id,
      basedOn: drift.basedOn,
      series: 'drift-check',
      axis: 'drift',
      label: `drift check · ${base.label}`,
      driftOf: base.id,
      role: drift.role ?? null,
      tolerance: drift.tolerance ?? null,
    });
  }
  return map;
}

/** Ordered run list (matrix `fixed.order`), including the drift check. */
export function orderedConfigIds(matrix) {
  const order = Array.isArray(matrix.fixed?.order) ? matrix.fixed.order : [];
  return [...order];
}

/**
 * Resolve `--all` / `--config` into an ordered list of config objects.
 * `--all` uses the pre-registered order; explicit ids are normalized to the
 * same order so a partial run can never look like a full matrix.
 */
export function selectConfigs(matrix, { ids = [], all = false } = {}) {
  const index = buildConfigIndex(matrix);
  const requested = all ? orderedConfigIds(matrix) : ids;
  if (requested.length === 0) {
    throw new HarnessError('usage', 'укажите конфигурации: --all или --config C1 --config C2');
  }
  const unique = [...new Set(requested)];
  for (const id of unique) {
    if (!index.has(id)) {
      throw new HarnessError(
        'config_unknown',
        `неизвестная конфигурация ${id}; доступны: ${[...index.keys()].join(', ')}`,
      );
    }
  }
  const order = orderedConfigIds(matrix).filter((id) => unique.includes(id));
  const sorted = [
    ...order,
    ...unique.filter((id) => !order.includes(id)).sort(),
  ];
  return sorted.map((id) => index.get(id));
}

/** A compact prompt registry: id -> {id, file, sha256, chars}. */
export function promptRegistry(matrix, projectDir) {
  // Matrix paths are repository-root-relative (e.g. day29_.../config/prompts/...).
  const repoRoot = path.resolve(projectDir, '..');
  const entries = new Map();
  for (const [id, prompt] of Object.entries(matrix.prompts ?? {})) {
    entries.set(id, {
      id,
      file: path.isAbsolute(prompt.path) ? prompt.path : path.resolve(repoRoot, prompt.path),
      sha256: prompt.sha256,
      chars: prompt.chars,
    });
  }
  return entries;
}
