#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';

import { openProject, inspectIndex } from './lib/project.js';
import {
  aggregateMatrix,
  indexVerdicts,
  MANUAL_VERDICTS,
} from './lib/aggregate.js';
import { HarnessError } from './lib/errors.js';
import { exists, listJsonFiles, readJson, readText, writeJson, writeText } from './lib/fsutil.js';
import { ChatGenerator } from './lib/generator.js';
import { OllamaClient } from './lib/ollama.js';
import { buildSnapshot, SnapshotRetrieval, validateSnapshot } from './lib/snapshot.js';
import {
  captureContext,
  createJavaRetrieval,
  ensureJavaHome,
  retrievalHost,
} from './lib/retrieval.js';
import { probeEnvironment, runMatrix } from './lib/run.js';
import { Scorer } from './lib/scoring.js';
import { checkPrivacy } from './lib/privacy.js';
import { buildTableModel, renderTable } from './lib/table.js';
import { buildConfigIndex, selectConfigs } from './lib/matrix.js';
import { resolveProjectPaths } from './lib/paths.js';

const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_USAGE = 2;

const HELP = `Day 29 harness — локальная LLM: квантование, размер, контекст, prompt.

Использование:
  node src/cli.js validate [--json]
  node src/cli.js preflight [--offline] [--json]
  node src/cli.js retrieve [--out reports/private/day29-context.json]
  node src/cli.js run (--all | --config C1 [--config C2 ...])
                        [--snapshot <file> | --retrieval java]
                        [--out-dir reports/raw] [--force] [--limit N]
                        [--reset-private|--append-private] [--skip-aggregate]
  node src/cli.js aggregate [--raw-dir reports/raw] [--verdicts <file>]
  node src/cli.js table [--matrix reports/day29-matrix.json]
                        [--items reports/day29-items.json] [--out reports/day29-table.md]
                        [--rebuild --raw-dir reports/raw --verdicts <file>]
  node src/cli.js verdict --config C1 --item q01 --verdict correct [--reviewer name]
  node src/cli.js verdict --import <file>
  node src/cli.js privacy [--phase dev|final]

Коды выхода: 0 — успех, 1 — ошибка/непройденная проверка, 2 — неверные аргументы.
Прогоны моделей выполняются только на GPU VPS (A4000 16 GB); Mac/CPU — только
validate/preflight/retrieve.
`;

function parseArgs(tokens) {
  const flags = new Map();
  const positional = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '--') {
      positional.push(...tokens.slice(index + 1));
      break;
    }
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    let key = token.slice(2);
    let value = true;
    const eq = key.indexOf('=');
    if (eq >= 0) {
      value = key.slice(eq + 1);
      key = key.slice(0, eq);
    } else if (index + 1 < tokens.length && !tokens[index + 1].startsWith('--')) {
      value = tokens[index + 1];
      index += 1;
    }
    if (key.length === 0) continue;
    const previous = flags.get(key);
    if (previous === undefined) flags.set(key, value);
    else if (Array.isArray(previous)) previous.push(value);
    else flags.set(key, [previous, value]);
  }
  return { flags, positional };
}

function flag(flags, key, fallback = null) {
  const value = flags.get(key);
  if (value === undefined) return fallback;
  if (Array.isArray(value)) return value[value.length - 1];
  return value;
}

function flagAll(flags, key) {
  const value = flags.get(key);
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function flagBool(flags, key) {
  return flags.get(key) === true || flags.get(key) === 'true';
}

function createLogger(quiet) {
  return (message) => {
    if (!quiet) process.stderr.write(`${message}\n`);
  };
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function describeError(error) {
  if (error instanceof HarnessError) return `${error.code}: ${error.message}`;
  return error?.message ?? String(error);
}

function relative(projectDir, file) {
  return path.relative(projectDir, file);
}

function summarizePrompts(prompts) {
  return [...prompts.values()].map((prompt) => ({
    id: prompt.id,
    sha256: prompt.sha256,
    chars: prompt.chars,
  }));
}

function summarizeConfigs(matrix) {
  const index = buildConfigIndex(matrix);
  return [...index.values()].map((config) => ({
    id: config.id,
    series: config.series,
    axis: config.axis,
    modelTag: config.model_tag,
    quantization: config.quantization,
    parametersB: config.parameters_b,
    numCtx: config.num_ctx,
    numPredict: config.num_predict,
    promptId: config.prompt_id,
    expectedDigest: config.expected_manifest_sha256,
    driftOf: config.driftOf ?? null,
  }));
}

async function requireProject(env) {
  try {
    return await openProject({ env });
  } catch (error) {
    if (error instanceof HarnessError) throw error;
    throw new HarnessError('project_invalid', error?.message ?? String(error));
  }
}

function projectPathsOf(project) {
  return project.paths;
}

async function commandValidate({ env, flags }) {
  const quiet = flagBool(flags, 'quiet');
  const log = createLogger(quiet || flagBool(flags, 'json'));
  const paths = resolveProjectPaths(env);
  const report = {
    ok: false,
    projectDir: paths.projectDir,
    day28: null,
    matrix: null,
    evaluation: null,
    dataset: null,
    prompts: null,
    configs: null,
    index: null,
    errors: [],
    warnings: [],
  };
  try {
    const project = await requireProject(env);
    report.day28 = {
      root: relative(paths.projectDir, project.day28.root),
      controlFile: relative(paths.projectDir, project.day28.controlFile),
      runnerHome: relative(paths.projectDir, project.day28.runnerHome),
      indexDirS1: relative(paths.projectDir, project.day28.indexDirS1),
      readOnly: true,
    };
    report.matrix = {
      file: relative(paths.projectDir, project.matrixFile),
      id: project.matrix.id,
      status: project.matrix.status,
      sha256: project.matrixSha256,
      configCount: project.matrix.configs.length,
      order: project.matrix.fixed.order,
    };
    report.evaluation = {
      file: relative(paths.projectDir, project.evaluationFile),
      id: project.evaluation.id,
      sha256: project.evaluationSha256,
    };
    report.dataset = {
      id: project.dataset.id,
      sha256: project.dataset.sha256,
      count: project.dataset.questions.length,
      ids: project.dataset.ids,
    };
    report.prompts = summarizePrompts(project.prompts);
    report.configs = summarizeConfigs(project.matrix);
    report.index = await inspectIndex({ matrix: project.matrix, day28: project.day28 });
    report.warnings.push(...project.matrixValidation.warnings, ...project.evaluationValidation.warnings);
    report.warnings.push(...report.index.warnings);
    report.errors.push(...report.index.errors);
    if (report.prompts.length === 0) report.errors.push('не загружен ни один prompt');
    report.ok = report.errors.length === 0;
    log(report.ok
      ? `[validate] ok: ${report.dataset.count} control, ${report.configs.length} configs, `
        + `${report.index.actualChunks} chunks`
      : `[validate] ${report.errors.length} ошибок`);
  } catch (error) {
    report.errors.push(describeError(error));
    log(`[validate] ${describeError(error)}`);
  }
  if (flagBool(flags, 'json')) printJson(report);
  return report.ok ? EXIT_OK : EXIT_FAIL;
}

async function commandPreflight({ env, flags }) {
  const quiet = flagBool(flags, 'quiet');
  const log = createLogger(quiet || flagBool(flags, 'json'));
  const offline = flagBool(flags, 'offline');
  const paths = resolveProjectPaths(env);
  const report = {
    ok: false,
    offline,
    projectDir: paths.projectDir,
    environment: null,
    models: [],
    retrieval: null,
    snapshot: null,
    matrix: null,
    errors: [],
    warnings: [],
  };
  try {
    const project = await requireProject(env);
    report.matrix = {
      id: project.matrix.id,
      sha256: project.matrixSha256,
      order: project.matrix.fixed.order,
      configCount: project.matrix.configs.length,
    };
    report.snapshot = {
      file: relative(paths.projectDir, paths.snapshotFile),
      exists: await exists(paths.snapshotFile),
    };
    if (report.snapshot.exists) {
      const snapshot = await readJson(paths.snapshotFile, 'context snapshot');
      const validation = validateSnapshot(snapshot, { matrix: project.matrix, dataset: project.dataset });
      report.snapshot = {
        ...report.snapshot,
        ok: validation.ok,
        createdAt: snapshot.createdAt ?? null,
        host: snapshot.host ?? null,
        goldAll: validation.allGold,
        errors: validation.errors,
        warnings: validation.warnings,
      };
      report.errors.push(...validation.errors);
    } else {
      report.warnings.push('context snapshot отсутствует: выполните retrieve перед run');
    }

    const client = new OllamaClient({
      baseUrl: flag(flags, 'base-url', env.DAY29_OLLAMA_BASE_URL ?? undefined),
    });
    const environment = await probeEnvironment({ client });
    report.environment = environment;
    if (!environment.ollama.available) {
      report.errors.push(`Ollama недоступна: ${environment.ollama.error ?? 'нет соединения'}`);
    }
    if (!environment.gpu?.available) {
      report.errors.push(`GPU не обнаружен (${environment.gpu?.reason ?? 'nvidia-smi'})`);
    }
    if (!offline) {
      let tags = [];
      try {
        tags = await client.tags();
      } catch (error) {
        report.errors.push(`/api/tags недоступен: ${error?.kind ?? 'error'}`);
      }
      const byTag = new Map(tags.map((entry) => [entry.name ?? entry.model, entry]));
      for (const config of project.matrix.configs) {
        const entry = byTag.get(config.model_tag) ?? null;
        const model = {
          configId: config.id,
          tag: config.model_tag,
          present: Boolean(entry),
          digest: entry?.digest ?? null,
          expectedDigest: config.expected_manifest_sha256,
          digestMatches: entry ? entry.digest === config.expected_manifest_sha256 : null,
          sizeBytes: entry?.size ?? null,
          quantization: entry?.details?.quantization_level ?? null,
        };
        report.models.push(model);
        if (!entry) {
          report.errors.push(
            `config ${config.id}: тег ${config.model_tag} отсутствует в Ollama (нужен ollama pull)`,
          );
        } else if (model.digestMatches === false) {
          report.warnings.push(
            `config ${config.id}: digest ${entry.digest} отличается от ожидаемого — будет зафиксировано в provenance`,
          );
        }
      }
    }

    // Retrieval readiness: Day 28 runner/Maven/bge-m3 paths must exist.
    let maven = { present: false, version: null };
    try {
      const output = execFileSync('mvn', ['-v'], { encoding: 'utf8', timeout: 20_000 });
      maven = {
        present: true,
        version: /Apache Maven ([0-9.]+)/.exec(output)?.[1] ?? null,
      };
    } catch (_) {
      maven = { present: false, version: null };
    }
    const retrieval = {
      runnerHome: relative(paths.projectDir, project.day28.runnerHome),
      runnerPresent: await exists(path.join(project.day28.runnerHome, 'pom.xml')),
      modelPath: project.day28.modelPath,
      modelPresent: await exists(project.day28.modelPath),
      maven,
      javaHome: env.JAVA_HOME ?? null,
      mavenRepo: project.day28.mavenRepo ? relative(paths.projectDir, project.day28.mavenRepo) : null,
    };
    report.retrieval = retrieval;
    if (!retrieval.runnerPresent) retrieval.errors = ['Day 28 runner/pom.xml не найден'];
    if (!maven.present) {
      report.warnings.push(
        'Maven не найден: retrieve на этой машине недоступен (run со snapshot работает без Java)',
      );
    }
    if (!retrieval.modelPresent) {
      report.warnings.push(
        `bge-m3 не найден по пути ${project.day28.modelPath}: retrieval можно выполнить на машине, где он есть`,
      );
    }
    report.ok = report.errors.length === 0;
    log(report.ok ? '[preflight] ok' : `[preflight] ${report.errors.length} ошибок`);
  } catch (error) {
    report.errors.push(describeError(error));
    log(`[preflight] ${describeError(error)}`);
  }
  if (flagBool(flags, 'json')) printJson(report);
  return report.ok ? EXIT_OK : EXIT_FAIL;
}

async function commandRetrieve({ env, flags }) {
  const quiet = flagBool(flags, 'quiet');
  const log = createLogger(quiet);
  const project = await requireProject(env);
  const outFile = flag(flags, 'out')
    ? path.resolve(process.cwd(), flag(flags, 'out'))
    : project.paths.snapshotFile;
  const fromFile = flag(flags, 'from-file');

  if (fromFile) {
    const file = path.resolve(process.cwd(), fromFile);
    const snapshot = await readJson(file, 'context snapshot');
    const validation = validateSnapshot(snapshot, {
      matrix: project.matrix,
      dataset: project.dataset,
    });
    if (!validation.ok) {
      throw new HarnessError('snapshot_invalid', `snapshot невалиден: ${validation.errors.join('; ')}`);
    }
    await writeJson(outFile, snapshot);
    log(`[retrieve] snapshot скопирован: ${outFile}`);
    printJson({
      ok: true,
      mode: 'copied',
      out: relative(project.paths.projectDir, outFile),
      createdAt: snapshot.createdAt ?? null,
      host: snapshot.host ?? null,
      goldResults: validation.goldResults,
      allGold: validation.allGold,
    });
    return EXIT_OK;
  }

  ensureJavaHome(env);
  const retrieval = await createJavaRetrieval({
    paths: project.day28,
    log,
  });
  try {
    const results = await captureContext({
      dataset: project.dataset,
      retrieval,
      log,
    });
    const snapshot = buildSnapshot({
      retrieval,
      dataset: project.dataset,
      matrix: project.matrix,
      results,
      host: retrievalHost(),
    });
    const validation = validateSnapshot(snapshot, {
      matrix: project.matrix,
      dataset: project.dataset,
    });
    if (!validation.ok) {
      throw new HarnessError(
        'snapshot_invalid',
        `только что снятый snapshot невалиден: ${validation.errors.join('; ')}`,
      );
    }
    const allGold = validation.allGold;
    if (!allGold && !flagBool(flags, 'allow-gold-miss')) {
      throw new HarnessError(
        'gold_missing',
        'gold-чанк найден не для всех control: retrieval не соответствует матрице '
          + '(используйте --allow-gold-miss, чтобы принять это осознанно)',
        { goldResults: validation.goldResults },
      );
    }
    await writeJson(outFile, snapshot);
    log(`[retrieve] snapshot записан: ${outFile}`);
    printJson({
      ok: true,
      mode: 'captured',
      out: relative(project.paths.projectDir, outFile),
      createdAt: snapshot.createdAt,
      host: snapshot.host,
      index: snapshot.index,
      topK: snapshot.topK,
      items: snapshot.items.length,
      goldAll: allGold,
      goldResults: validation.goldResults,
      similarities: snapshot.items.map((item) => ({
        questionId: item.questionId,
        contextSimilarity: item.contextSimilarity,
        retrievalMs: item.retrievalMs,
      })),
    });
    return EXIT_OK;
  } finally {
    await retrieval.stop().catch(() => {});
  }
}

function assertRawAbsent(rawDir, configs, force) {
  const existing = [];
  for (const config of configs) {
    const file = path.join(rawDir, `${config.id}.json`);
    if (!force && existsSync(file)) existing.push(config.id);
  }
  if (existing.length > 0) {
    throw new HarnessError(
      'raw_exists',
      `raw-файлы уже есть (${existing.join(', ')}): используйте --force для перезаписи`,
    );
  }
}

/**
 * Public corpus text (read-only Day 28 chunks) used by the privacy scan to
 * separate public data from model-generated private text. Missing corpus (for
 * example a synthetic test fixture) simply means "no public text known".
 */
async function loadPublicCorpusTexts(project) {
  const file = path.join(project.day28.indexDirS1, 'chunks.jsonl');
  try {
    const text = await readText(file, 'chunks.jsonl');
    const texts = [];
    for (const line of text.split('\n')) {
      if (line.trim().length === 0) continue;
      try {
        const chunk = JSON.parse(line);
        if (typeof chunk?.text === 'string' && chunk.text.length > 0) texts.push(chunk.text);
      } catch (_) {
        // A malformed chunk line only weakens the allowance, never the scan.
      }
    }
    return texts;
  } catch (_) {
    return [];
  }
}

async function buildReports({
  project,
  rawDir,
  verdictsFile,
  privacy = null,
  extraContents = [],
  log,
}) {
  const files = await listJsonFiles(rawDir);
  if (files.length === 0) {
    throw new HarnessError('no_runs', `в ${rawDir} нет raw-прогонов: сначала выполните run`);
  }
  const raws = [];
  for (const file of files) {
    // eslint-disable-next-line no-await-in-loop
    const raw = await readJson(file, 'raw run');
    if (raw?.id !== 'day29-config-run-v1' || !raw?.config?.id || !Array.isArray(raw.items)) {
      throw new HarnessError('run_invalid', `${file}: не похоже на Day 29 raw run`);
    }
    raws.push(raw);
  }
  const known = buildConfigIndex(project.matrix);
  for (const raw of raws) {
    if (!known.has(raw.config.id)) {
      throw new HarnessError('run_invalid', `raw run для неизвестной конфигурации ${raw.config.id}`);
    }
  }
  const publicTexts = await loadPublicCorpusTexts(project);
  const privacyResult = privacy ?? await checkPrivacy({
    paths: project.paths,
    dataset: project.dataset,
    phase: 'dev',
    extraContents,
    publicTexts,
  });
  if (extraContents.length > 0 && !privacyResult.ok) {
    throw new HarnessError(
      'privacy_failed',
      `privacy scan новых отчётов не пройден: ${privacyResult.errors.join('; ')}`,
    );
  }
  const retrievalProvenance = raws[0]?.retrieval ?? null;
  const matrixResult = aggregateMatrix({
    raws,
    matrix: project.matrix,
    evaluation: project.evaluation,
    verdictsFile,
    privacy: privacyResult,
    matrixSha256: project.matrixSha256,
    evaluationSha256: project.evaluationSha256,
    retrievalProvenance,
  });
  const items = raws.flatMap((raw) => raw.items.map((item) => ({
    ...item,
    manualVerdict: item.manualVerdict ?? null,
  })));
  const itemsPayload = {
    schemaVersion: 1,
    id: 'day29-items-v1',
    generatedAt: new Date().toISOString(),
    items,
  };
  await writeJson(project.paths.itemsFile, itemsPayload);
  await writeJson(project.paths.matrixOutFile, matrixResult);
  let finalPrivacy = privacyResult;
  if (!privacy) {
    // The matrix itself did not exist during the first scan; re-scan the
    // committed set so the embedded G6 evidence really covers every artifact.
    const diskPrivacy = await checkPrivacy({
      paths: project.paths,
      dataset: project.dataset,
      phase: 'dev',
      publicTexts,
    });
    if (!diskPrivacy.ok) {
      throw new HarnessError('privacy_failed', diskPrivacy.errors.join('; '));
    }
    matrixResult.privacy = diskPrivacy;
    await writeJson(project.paths.matrixOutFile, matrixResult);
    finalPrivacy = diskPrivacy;
  }
  log(`[reports] ${relative(project.paths.projectDir, project.paths.matrixOutFile)}: `
    + `${matrixResult.configs.length} configs, selection=${matrixResult.selection.status}`);
  return { raws, items, matrixResult, privacy: finalPrivacy };
}

async function commandRun({ env, flags }) {
  const quiet = flagBool(flags, 'quiet');
  const log = createLogger(quiet);
  const project = await requireProject(env);
  const all = flagBool(flags, 'all');
  const ids = flagAll(flags, 'config').flatMap((value) => String(value).split(',').map((v) => v.trim()))
    .filter(Boolean);
  const configs = selectConfigs(project.matrix, { ids, all });
  const outDir = flag(flags, 'out-dir')
    ? path.resolve(process.cwd(), flag(flags, 'out-dir'))
    : project.paths.rawDir;
  const force = flagBool(flags, 'force');
  assertRawAbsent(outDir, configs, force);

  const limit = flag(flags, 'limit') ? Number.parseInt(flag(flags, 'limit'), 10) : null;
  let dataset = project.dataset;
  if (limit !== null) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
      throw new HarnessError('usage', '--limit должен быть целым 1..10');
    }
    dataset = { ...dataset, questions: dataset.questions.slice(0, limit) };
    log(`[run] ВНИМАНИЕ: --limit ${limit} — частичный прогон, selection будет невозможен`);
  }

  const baseUrl = flag(flags, 'base-url') ?? env.DAY29_OLLAMA_BASE_URL ?? undefined;
  const client = new OllamaClient({ baseUrl });

  // Fail fast on missing tags before spending GPU time on warm-ups.
  for (const config of configs) {
    const generator = new ChatGenerator({
      client,
      modelTag: config.model_tag,
      numCtx: config.num_ctx,
      numPredict: config.num_predict,
    });
    // eslint-disable-next-line no-await-in-loop
    const model = await generator.describeModel(config.expected_manifest_sha256);
    if (!model.present) {
      throw new HarnessError(
        'model_missing',
        `Ollama не знает тег ${config.model_tag}; выполните ollama pull ${config.model_tag}`,
      );
    }
  }

  const retrievalMode = flag(flags, 'retrieval', 'snapshot');
  let retrieval;
  if (retrievalMode === 'java') {
    ensureJavaHome(env);
    retrieval = await createJavaRetrieval({ paths: project.day28, log });
  } else if (retrievalMode === 'snapshot') {
    const snapshotFile = flag(flags, 'snapshot')
      ? path.resolve(process.cwd(), flag(flags, 'snapshot'))
      : project.paths.snapshotFile;
    const loaded = await SnapshotRetrieval.load({
      file: snapshotFile,
      matrix: project.matrix,
      dataset: project.dataset,
    });
    retrieval = loaded.retrieval;
    log(`[run] retrieval snapshot: ${snapshotFile}`);
  } else {
    throw new HarnessError('usage', `--retrieval должен быть snapshot или java`);
  }

  const { scorer } = await Scorer.create();
  const controller = new AbortController();
  const onSigint = () => {
    log('[run] SIGINT: останавливаюсь после текущего item');
    controller.abort();
  };
  process.once('SIGINT', onSigint);

  const resetPrivate = flagBool(flags, 'reset-private')
    || (all && !flagBool(flags, 'append-private'));

  try {
    const result = await runMatrix({
      configs,
      dataset,
      prompts: project.prompts,
      matrix: project.matrix,
      evaluation: project.evaluation,
      retrieval,
      client,
      outDir,
      answersFile: flag(flags, 'answers')
        ? path.resolve(process.cwd(), flag(flags, 'answers'))
        : project.paths.answersFile,
      log,
      signal: controller.signal,
      resetPrivate,
      scorer,
    });
    if (flagBool(flags, 'skip-aggregate')) {
      printJson({
        ok: true,
        mode: 'run-only',
        configs: result.raws.map((raw) => ({
          configId: raw.config.id,
          items: raw.items.length,
          correctAuto: raw.aggregate.correctAuto,
          errors: raw.aggregate.errors,
        })),
      });
      return EXIT_OK;
    }
    const reports = await buildReports({
      project,
      rawDir: outDir,
      verdictsFile: null,
      log,
    });
    const tableText = renderTable({
      matrix: reports.matrixResult,
      items: reports.items,
      selection: reports.matrixResult.selection,
    });
    const tableModel = buildTableModel({
      matrix: reports.matrixResult,
      items: reports.items,
      selection: reports.matrixResult.selection,
    });
    const publicTexts = await loadPublicCorpusTexts(project);
    const finalPrivacy = await checkPrivacy({
      paths: project.paths,
      dataset: project.dataset,
      phase: 'dev',
      publicTexts,
      extraContents: [
        { name: relative(project.paths.projectDir, project.paths.tableFile), content: tableText },
        {
          name: relative(project.paths.projectDir, project.paths.tableModelFile),
          content: `${JSON.stringify(tableModel, null, 2)}\n`,
        },
      ],
    });
    if (!finalPrivacy.ok) {
      throw new HarnessError('privacy_failed', finalPrivacy.errors.join('; '));
    }
    await writeText(project.paths.tableFile, tableText);
    await writeJson(project.paths.tableModelFile, tableModel);
    // Fresh scan from disk, now that the table exists: the embedded G6 evidence
    // in the matrix must describe every committed artifact, not a stale subset.
    const diskPrivacy = await checkPrivacy({
      paths: project.paths,
      dataset: project.dataset,
      phase: 'dev',
      publicTexts,
    });
    if (!diskPrivacy.ok) {
      await rm(project.paths.tableFile, { force: true });
      await rm(project.paths.tableModelFile, { force: true });
      throw new HarnessError('privacy_failed', diskPrivacy.errors.join('; '));
    }
    reports.matrixResult.privacy = diskPrivacy;
    await writeJson(project.paths.matrixOutFile, reports.matrixResult);
    const summary = {
      ok: true,
      rawDir: relative(project.paths.projectDir, outDir),
      matrixFile: relative(project.paths.projectDir, project.paths.matrixOutFile),
      tableFile: relative(project.paths.projectDir, project.paths.tableFile),
      configs: result.raws.map((raw) => ({
        configId: raw.config.id,
        items: raw.items.length,
        correctAuto: raw.aggregate.correctAuto,
        formatOk: raw.aggregate.formatOk,
        errors: raw.aggregate.errors,
      })),
      selection: reports.matrixResult.selection.status,
    };
    printJson(summary);
    return EXIT_OK;
  } finally {
    process.removeListener('SIGINT', onSigint);
    await retrieval.stop?.().catch(() => {});
  }
}

async function commandAggregate({ env, flags }) {
  const quiet = flagBool(flags, 'quiet');
  const log = createLogger(quiet);
  const project = await requireProject(env);
  const rawDir = flag(flags, 'raw-dir')
    ? path.resolve(process.cwd(), flag(flags, 'raw-dir'))
    : project.paths.rawDir;
  let verdictsFile = null;
  if (flag(flags, 'verdicts')) {
    verdictsFile = await readJson(path.resolve(process.cwd(), flag(flags, 'verdicts')), 'verdicts');
    indexVerdicts(verdictsFile); // validate before aggregation
  }
  const reports = await buildReports({ project, rawDir, verdictsFile, log });
  printJson({
    ok: true,
    matrixFile: relative(project.paths.projectDir, project.paths.matrixOutFile),
    itemsFile: relative(project.paths.projectDir, project.paths.itemsFile),
    configs: reports.matrixResult.configs.map((config) => ({
      configId: config.configId,
      correctAuto: config.correctAuto,
      correctManual: config.correctManual,
      manualReviewed: config.manualReviewed,
      vramPeakMib: config.vramPeakMib,
      ttftP50Ms: config.ttftP50Ms,
      genTpsMean: config.genTpsMean,
      qualityGatesPass: config.qualityGatesPass,
      decision: config.decision,
    })),
    driftCheck: reports.matrixResult.driftCheck.status,
    matrixGates: reports.matrixResult.gates,
    selection: reports.matrixResult.selection,
    privacy: { ok: reports.privacy.ok, errors: reports.privacy.errors },
  });
  return EXIT_OK;
}

async function commandTable({ env, flags }) {
  const quiet = flagBool(flags, 'quiet');
  const log = createLogger(quiet);
  const project = await requireProject(env);
  const matrixFile = flag(flags, 'matrix')
    ? path.resolve(process.cwd(), flag(flags, 'matrix'))
    : project.paths.matrixOutFile;
  const itemsFile = flag(flags, 'items')
    ? path.resolve(process.cwd(), flag(flags, 'items'))
    : project.paths.itemsFile;
  const outFile = flag(flags, 'out')
    ? path.resolve(process.cwd(), flag(flags, 'out'))
    : project.paths.tableFile;
  const modelOut = flag(flags, 'model-out')
    ? path.resolve(process.cwd(), flag(flags, 'model-out'))
    : project.paths.tableModelFile;

  let matrixResult = null;
  let items = [];
  let privacy = null;
  if (flag(flags, 'verdicts') || flagBool(flags, 'rebuild')) {
    const rawDir = flag(flags, 'raw-dir')
      ? path.resolve(process.cwd(), flag(flags, 'raw-dir'))
      : project.paths.rawDir;
    const verdictsFile = flag(flags, 'verdicts')
      ? await readJson(path.resolve(process.cwd(), flag(flags, 'verdicts')), 'verdicts')
      : null;
    if (verdictsFile) indexVerdicts(verdictsFile);
    const reports = await buildReports({ project, rawDir, verdictsFile, log });
    matrixResult = reports.matrixResult;
    items = reports.items;
    privacy = reports.privacy;
  } else {
    matrixResult = await readJson(matrixFile, 'matrix results');
    const itemsPayload = await readJson(itemsFile, 'items');
    items = Array.isArray(itemsPayload?.items) ? itemsPayload.items : [];
    privacy = {
      ok: matrixResult.privacy?.ok === true,
      errors: matrixResult.privacy?.errors ?? [],
    };
    if (!privacy.ok) log('[table] WARNING: G6 не подтверждён, отчёт помечен');
  }

  const tableText = renderTable({
    matrix: matrixResult,
    items,
    selection: matrixResult.selection,
  });
  const tableModel = buildTableModel({
    matrix: matrixResult,
    items,
    selection: matrixResult.selection,
  });
  const publicTexts = await loadPublicCorpusTexts(project);
  const finalPrivacy = await checkPrivacy({
    paths: project.paths,
    dataset: project.dataset,
    phase: 'dev',
    publicTexts,
    extraContents: [
      { name: relative(project.paths.projectDir, outFile), content: tableText },
      { name: relative(project.paths.projectDir, modelOut), content: `${JSON.stringify(tableModel, null, 2)}\n` },
    ],
  });
  if (!finalPrivacy.ok) {
    throw new HarnessError('privacy_failed', finalPrivacy.errors.join('; '));
  }
  await writeText(outFile, tableText);
  await writeJson(modelOut, tableModel);
  const summary = {
    ok: true,
    tableFile: relative(project.paths.projectDir, outFile),
    modelFile: relative(project.paths.projectDir, modelOut),
    configs: matrixResult.configs?.length ?? 0,
    selection: matrixResult.selection?.status ?? 'missing',
    privacy: { ok: finalPrivacy.ok, errors: finalPrivacy.errors },
  };
  printJson(summary);
  return EXIT_OK;
}

async function commandVerdict({ env, flags }) {
  const project = await requireProject(env);
  const file = flag(flags, 'file')
    ? path.resolve(process.cwd(), flag(flags, 'file'))
    : project.paths.verdictsFile;
  let current = {
    schemaVersion: 1,
    reviewer: flag(flags, 'reviewer') ?? null,
    verdicts: [],
  };
  if (await exists(file)) {
    current = await readJson(file, 'verdicts');
    if (!Array.isArray(current.verdicts)) current.verdicts = [];
  }
  if (flag(flags, 'reviewer')) current.reviewer = flag(flags, 'reviewer');
  const byKey = new Map(current.verdicts.map((entry) => [
    `${entry.configId}\u0000${entry.questionId}`,
    entry,
  ]));

  const knownConfigs = buildConfigIndex(project.matrix);
  const upsert = (entry) => {
    if (!MANUAL_VERDICTS.includes(entry.verdict)) {
      throw new HarnessError(
        'usage',
        `verdict должен быть одним из ${MANUAL_VERDICTS.join(', ')}`,
      );
    }
    if (!knownConfigs.has(entry.configId)) {
      throw new HarnessError('usage', `неизвестная конфигурация ${entry.configId}`);
    }
    if (!project.dataset.ids.includes(entry.questionId)) {
      throw new HarnessError('usage', `неизвестный item ${entry.questionId}`);
    }
    const key = `${entry.configId}\u0000${entry.questionId}`;
    byKey.set(key, {
      configId: entry.configId,
      questionId: entry.questionId,
      verdict: entry.verdict,
      reviewer: entry.reviewer ?? current.reviewer ?? null,
      reviewedAt: entry.reviewedAt ?? new Date().toISOString(),
      method: entry.method ?? 'blind-manual',
    });
  };

  if (flag(flags, 'import')) {
    const importFile = path.resolve(process.cwd(), flag(flags, 'import'));
    const payload = await readJson(importFile, 'verdicts import');
    const rows = Array.isArray(payload) ? payload : payload.verdicts;
    if (!Array.isArray(rows)) {
      throw new HarnessError('verdicts_invalid', 'import-файл должен содержать массив verdicts');
    }
    for (const entry of rows) upsert(entry);
    if (payload && !Array.isArray(payload) && payload.reviewer) current.reviewer = payload.reviewer;
  } else {
    const configId = flag(flags, 'config');
    const questionId = flag(flags, 'item');
    const verdict = flag(flags, 'verdict');
    if (!configId || !questionId || !verdict) {
      throw new HarnessError(
        'usage',
        'нужны --config, --item и --verdict (или --import)',
      );
    }
    upsert({ configId, questionId, verdict });
  }

  current.verdicts = [...byKey.values()].sort(
    (left, right) => left.configId.localeCompare(right.configId)
      || left.questionId.localeCompare(right.questionId),
  );
  current.updatedAt = new Date().toISOString();
  await writeJson(file, current);
  printJson({
    ok: true,
    file: relative(project.paths.projectDir, file),
    reviewer: current.reviewer,
    total: current.verdicts.length,
    byConfig: Object.fromEntries(
      [...new Set(current.verdicts.map((entry) => entry.configId))]
        .map((configId) => [configId, current.verdicts.filter((entry) => entry.configId === configId).length]),
    ),
  });
  return EXIT_OK;
}

async function commandPrivacy({ env, flags }) {
  const project = await requireProject(env);
  const phase = flag(flags, 'phase', 'dev');
  if (!['dev', 'final'].includes(phase)) {
    throw new HarnessError('usage', '--phase должен быть dev или final');
  }
  const result = await checkPrivacy({
    paths: project.paths,
    dataset: project.dataset,
    phase,
    publicTexts: await loadPublicCorpusTexts(project),
  });
  printJson({
    ok: result.ok,
    phase: result.phase,
    checkedFiles: result.checkedFiles,
    privateArtifacts: result.privateArtifacts,
    errors: result.errors,
    note: result.note,
  });
  return result.ok ? EXIT_OK : EXIT_FAIL;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    process.stdout.write(HELP);
    return EXIT_OK;
  }
  const command = argv[0];
  const { flags, positional } = parseArgs(argv.slice(1));
  const env = process.env;
  if (positional.length > 0) {
    throw new HarnessError('usage', `лишние аргументы: ${positional.join(' ')}`);
  }
  switch (command) {
    case 'validate':
      return commandValidate({ env, flags });
    case 'preflight':
      return commandPreflight({ env, flags });
    case 'retrieve':
      return commandRetrieve({ env, flags });
    case 'run':
      return commandRun({ env, flags });
    case 'aggregate':
      return commandAggregate({ env, flags });
    case 'table':
      return commandTable({ env, flags });
    case 'verdict':
      return commandVerdict({ env, flags });
    case 'privacy':
      return commandPrivacy({ env, flags });
    default:
      process.stderr.write(`[day29] неизвестная команда ${command}\n\n${HELP}`);
      return EXIT_USAGE;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    if (error instanceof HarnessError && error.code === 'usage') {
      process.stderr.write(`[day29] usage: ${error.message}\n`);
      process.exitCode = EXIT_USAGE;
      return;
    }
    process.stderr.write(`[day29] ERROR ${describeError(error)}\n`);
    if (process.env.DAY29_DEBUG === '1' && error?.stack) {
      process.stderr.write(`${error.stack}\n`);
    }
    process.exitCode = EXIT_FAIL;
  });
