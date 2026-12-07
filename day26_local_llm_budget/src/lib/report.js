import fs from 'node:fs';
import path from 'node:path';
import { SCHEMA_VERSION, GIB, MIB } from './constants.js';
import {
  formatGb,
  formatGib,
  formatMib,
  jsonSafe,
  round,
} from './util.js';

/** Characteristic prompt phrases: their presence in reports is a leak. */
export const FORBIDDEN_PROMPT_FRAGMENTS = Object.freeze([
  '17 * 23',
  'quick brown fox',
  'Local language models',
  'sky is blue',
  'Python function add',
]);

export const FORBIDDEN_RESULT_KEYS = Object.freeze([
  'promptText',
  'responseText',
  'response',
  'thinking',
  'thinkingText',
  'completion',
]);

function walk(value, visit, keyPath = '$') {
  visit(value, keyPath);
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, visit, `${keyPath}[${index}]`));
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) walk(item, visit, `${keyPath}.${key}`);
  }
}

function isInt(value) {
  return Number.isInteger(value);
}

/**
 * Validator for reports/day26-results.json. Enforces the contract's minimum
 * schema and — most importantly — the absence of prompt/response text.
 */
export function validateResults(results) {
  const errors = [];
  const require = (condition, message) => {
    if (!condition) errors.push(message);
  };

  require(results && typeof results === 'object' && !Array.isArray(results), 'results must be an object');
  if (!results || typeof results !== 'object') return { ok: false, errors };

  require(results.schemaVersion === SCHEMA_VERSION, `schemaVersion must be ${SCHEMA_VERSION}`);
  require(Number.isFinite(Date.parse(results.generatedAt)), 'generatedAt must be an ISO date');
  require(Number.isFinite(results.durationMs) && results.durationMs >= 0, 'durationMs must be >= 0');

  const env = results.environment ?? {};
  require(env && typeof env === 'object', 'environment is required');
  require(Number.isFinite(env.ramTotalBytes) && env.ramTotalBytes > 0, 'environment.ramTotalBytes must be positive');
  require(typeof env.nodeVersion === 'string', 'environment.nodeVersion is required');
  require(env.baseline && typeof env.baseline === 'object', 'environment.baseline is required');

  require(Array.isArray(results.models), 'models must be an array');
  for (const model of results.models ?? []) {
    require(typeof model.name === 'string' && model.name.length > 0, 'model.name is required');
    if (model.error) continue;
    require(model.disk && isInt(model.disk.weightsBytes) && model.disk.weightsBytes > 0, `model ${model.name}: weightsBytes must be positive`);
    require(isInt(model.disk?.uniqueTotalBytes) && model.disk.uniqueTotalBytes > 0, `model ${model.name}: uniqueTotalBytes must be positive`);
  }

  const scenarios = results.scenarios ?? {};
  for (const name of ['coldWarm', 'longPrompt', 'quality', 'contextSweep', 'promptLengthSweep', 'modelSweep']) {
    require(Array.isArray(scenarios[name]), `scenarios.${name} must be an array`);
  }
  for (const item of scenarios.coldWarm ?? []) {
    require(['ok', 'failed', 'aborted'].includes(item.status), `coldWarm ${item.model}: invalid status`);
    require(Number.isFinite(item.numCtx) && item.numCtx > 0, `coldWarm ${item.model}: numCtx`);
    require(Number.isFinite(item.numPredict) && item.numPredict > 0, `coldWarm ${item.model}: numPredict`);
    require(typeof item.promptHash === 'string' && item.promptHash.startsWith('sha256:'), `coldWarm ${item.model}: promptHash`);
  }
  for (const item of scenarios.contextSweep ?? []) {
    require(['ok', 'failed', 'aborted'].includes(item.status), `contextSweep ${item.model}@${item.numCtx}: invalid status`);
    require(Number.isFinite(item.numCtx) && item.numCtx > 0, `contextSweep ${item.model}: numCtx`);
  }
  for (const item of scenarios.quality ?? []) {
    require(['pass', 'fail', 'inconclusive'].includes(item.verdict), `quality ${item.model}/${item.promptId}: invalid verdict`);
  }

  const boundaries = results.boundaries ?? {};
  require(boundaries.context && typeof boundaries.context === 'object', 'boundaries.context is required');
  require(boundaries.modelSize && typeof boundaries.modelSize === 'object', 'boundaries.modelSize is required');
  require(['measured', 'extrapolated', 'not-measured'].includes(boundaries.context?.confidence), 'boundaries.context.confidence');
  require(['measured', 'extrapolated', 'not-measured'].includes(boundaries.modelSize?.confidence), 'boundaries.modelSize.confidence');

  require(results.drift && typeof results.drift === 'object', 'drift is required');
  require(results.cleanup && typeof results.cleanup === 'object', 'cleanup is required');
  require(Array.isArray(results.errors), 'errors must be an array');

  walk(results, (value, keyPath) => {
    if (typeof value === 'string') {
      for (const fragment of FORBIDDEN_PROMPT_FRAGMENTS) {
        if (value.includes(fragment)) errors.push(`prompt text leak at ${keyPath}`);
      }
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const key of Object.keys(value)) {
        if (FORBIDDEN_RESULT_KEYS.includes(key)) errors.push(`forbidden key ${key} at ${keyPath}`);
      }
    }
  });

  return { ok: errors.length === 0, errors };
}

function cell(value) {
  if (value === null || value === undefined || value === '') return '—';
  return String(value).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function table(headers, rows) {
  const head = `| ${headers.map(cell).join(' | ')} |`;
  const sep = `|${headers.map(() => '---').join('|')}|`;
  const body = rows.map((row) => `| ${row.map(cell).join(' | ')} |`).join('\n');
  return [head, sep, body].filter(Boolean).join('\n');
}

const num = (value, digits = 2) => (Number.isFinite(value) ? round(value, digits) : '—');
const medRange = (summary) =>
  summary && Number.isFinite(summary.median)
    ? `${num(summary.median)} [${num(summary.min)}–${num(summary.max)}]`
    : '—';
const gib = (bytes, digits = 2) => (Number.isFinite(bytes) ? round(bytes / GIB, digits) : '—');
const mib = (bytes, digits = 1) => (Number.isFinite(bytes) ? round(bytes / MIB, digits) : '—');
const hashShort = (hash) => (typeof hash === 'string' ? hash.replace(/^sha256:/, '').slice(0, 12) : '—');
const pctDelta = (from, to) =>
  Number.isFinite(from) && Number.isFinite(to) && from !== 0 ? `${round(((to - from) / from) * 100, 1)}%` : '—';

function environmentRows(env, store) {
  return [
    ['Дата прогона', env.probeAt ?? env.baseline?.capturedAt ?? '—'],
    ['Ollama (CLI / API)', `${env.ollamaVersion ?? '—'} / ${env.apiVersion ?? '—'}`],
    ['Node.js', env.nodeVersion ?? '—'],
    ['ОС', env.os ?? '—'],
    ['Хост', env.hostModel ?? '—'],
    ['CPU', env.cpu ?? '—'],
    ['Ядра (физ./лог.)', `${env.coresPhysical ?? '—'} / ${env.coresLogical ?? '—'}`],
    ['RAM', env.ramTotalBytes ? `${env.ramTotalBytes} B (${formatGib(env.ramTotalBytes, 1)})` : '—'],
    ['GPU', env.gpu?.model ? `${env.gpu.model} (${env.gpu.vramText ?? '—'}); usedByOllama=${env.gpu.usedByOllama ?? '—'}` : '—'],
    ['Ollama PROCESSOR', env.ollamaProcessor ?? '—'],
    ['Свободный диск', env.diskFreeBytes ? `${formatGib(env.diskFreeBytes, 1)}` : '—'],
    ['Swap baseline (used/total)', env.baseline ? `${formatMib(env.baseline.swapUsedBytes ?? null, 1)} / ${formatMib(env.baseline.swapTotalBytes ?? null, 1)}` : '—'],
    ['Occupied baseline', env.baseline ? `${formatGib(env.baseline.occupiedBytes ?? null, 2)}` : '—'],
    ['Memory free proxy', env.baseline ? `${num(env.baseline.memoryPressureFreePercent, 2)}% (${env.baseline.memoryPressureSource ?? '—'})` : '—'],
    ['Сервер был запущен до harness', env.serverPreexisting ?? '—'],
    ['Model store (уникальные blob)', store ? `${formatGib(store.uniqueBytes, 2)}; du: ${formatGib(store.duBlobsBytes, 2)}; расхождение ${num(store.duConvergencePct, 4)}%` : '—'],
  ];
}

export function renderBenchmarksMarkdown(results) {
  const env = results.environment ?? {};
  const store = results.store ?? null;
  const scenarios = results.scenarios ?? {};
  const boundaries = results.boundaries ?? {};
  const lines = [];

  lines.push('# Day 26 — локальная LLM и бюджет железа: замеры');
  lines.push('');
  lines.push(`Прогон начат: ${results.generatedAt}; длительность: ${num(results.durationMs / 60000, 1)} мин.`);
  lines.push('`generatedAt` — время старта прогона, а не время записи отчёта; границы могли быть пересчитаны через `revalidate` (см. раздел 14).');
  lines.push('Все числа получены на конкретной машине (см. таблицу 1); на других конфигурациях не воспроизводятся.');
  lines.push('');
  lines.push('## 1. Окружение');
  lines.push('');
  lines.push(table(['Параметр', 'Значение'], environmentRows(env, store)));
  lines.push('');
  lines.push('## 2. Размер файлов моделей');
  lines.push('');
  lines.push(
    table(
      ['model', 'parameters', 'quantization', 'ctx', 'weights B', 'aux B', 'unique total B', 'GiB', 'GB', 'ollama list', 'manifest path'],
      (results.models ?? []).map((model) => {
        if (model.error) return [model.name, '—', '—', '—', '—', '—', '—', '—', '—', `error: ${model.error}`, '—'];
        return [
          model.name,
          model.parameters,
          model.quantization,
          model.contextLength,
          model.disk.weightsBytes,
          model.disk.auxBytes,
          model.disk.uniqueTotalBytes,
          model.disk.gib,
          model.disk.gb,
          model.disk.ollamaListDisplay,
          model.disk.manifestPath,
        ];
      }),
    ),
  );
  lines.push('');
  lines.push('## 3. Cold vs warm');
  lines.push('');
  lines.push(
    table(
      [
        'model', 'prompt', 'prompt tokens', 'cold load ms', 'cold prompt tok/s', 'cold gen tok/s',
        'cold TTFT ms', 'warm prompt tok/s median [min–max]', 'warm gen tok/s median [min–max]',
        'warm TTFT ms', 'warm load ms', 'peak footprint MiB', 'occupied peak GiB (Δ)',
        'swap Δ MiB', 'status',
      ],
      (scenarios.coldWarm ?? []).map((item) => [
        item.model,
        item.promptId,
        item.promptTokens,
        item.cold?.loadDurationMs,
        num(item.cold?.promptEvalTps),
        num(item.cold?.genTps),
        item.cold?.ttftMs,
        medRange(item.warm?.promptEvalTps),
        medRange(item.warm?.genTps),
        medRange(item.warm?.ttftMs),
        item.warm?.loadDurationMsMedian,
        mib(item.peakModelFootprintBytes),
        `${gib(item.systemOccupiedPeakBytes)} (${gib(item.systemOccupiedDeltaBytes)})`,
        mib(item.swapDeltaBytes),
        item.status,
      ]),
    ),
  );
  lines.push('');
  lines.push('Warm prompt tok/s может быть завышен кэшем префикса Ollama: первый вызов считается cold, последующие — warm. Для сравнения длин промптов используйте cold-значения (таблицы 5 и 7).');
  lines.push('');
  lines.push('## 4. Качество ответов');
  lines.push('');
  lines.push(
    table(
      ['model', 'prompt ID', 'prompt hash (12)', 'tokens', 'completion tokens', 'done reason', 'verdict', 'note'],
      (scenarios.quality ?? []).map((item) => [
        item.model, item.promptId, hashShort(item.promptHash), item.promptTokens,
        item.completionTokens, item.doneReason, item.verdict, item.verdictNote,
      ]),
    ),
  );
  lines.push('');
  lines.push('## 5. Короткий vs длинный промпт');
  lines.push('');
  const longByModel = new Map((scenarios.longPrompt ?? []).map((item) => [item.model, item]));
  lines.push(
    table(
      ['model', 'S tokens', 'S prompt tok/s', 'S gen tok/s', 'L tokens', 'L prompt tok/s', 'L gen tok/s', 'Δ prompt %', 'Δ gen %', 'peak footprint'],
      (scenarios.coldWarm ?? []).map((item) => {
        const long = longByModel.get(item.model);
        return [
          item.model,
          item.promptTokens,
          num(item.cold?.promptEvalTps),
          num(item.warm?.genTps?.median),
          long?.promptTokens ?? '—',
          num(long?.cold?.promptEvalTps ?? long?.warm?.promptEvalTps?.median),
          num(long?.warm?.genTps?.median),
          pctDelta(item.cold?.promptEvalTps, long?.cold?.promptEvalTps),
          pctDelta(item.warm?.genTps?.median, long?.warm?.genTps?.median),
          mib(long?.peakModelFootprintBytes ?? item.peakModelFootprintBytes),
        ];
      }),
    ),
  );
  lines.push('');
  lines.push('Prompt tok/s для `L` взят из первого (cold) вызова этого промпта; warm-значения могут быть завышены кэшем префикса Ollama. Gen tok/s — медиана warm-прогонов.');
  lines.push('');
  lines.push('## 6. Context sweep (num_ctx)');
  lines.push('');
  lines.push(
    table(
      ['model', 'num_ctx', 'prompt tokens', 'load ms', 'footprint MiB', '/api/ps size MiB', 'occupied GiB (Δ)', 'swap Δ MiB', 'prompt tok/s', 'gen tok/s', 'TTFT ms', 'status', 'stop reason'],
      (scenarios.contextSweep ?? []).map((item) => [
        item.model, item.numCtx, item.promptTokens, item.loadDurationMs,
        mib(item.peakModelFootprintBytes), mib(item.ollamaReportedSizeBytes),
        `${gib(item.systemOccupiedPeakBytes)} (${gib(item.systemOccupiedDeltaBytes)})`,
        mib(item.swapDeltaBytes), num(item.promptEvalTps), num(item.genTps),
        item.ttftMs, item.status, item.stopReason,
      ]),
    ),
  );
  lines.push('');
  lines.push('## 7. Prompt-length sweep');
  lines.push('');
  lines.push(
    table(
      ['model', 'num_ctx', 'target tokens', 'actual tokens', 'TTFT ms', 'prompt tok/s', 'gen tok/s', 'footprint MiB', 'status'],
      (scenarios.promptLengthSweep ?? []).map((item) => [
        item.model, item.numCtx, item.targetPromptTokens, item.promptTokens, item.ttftMs,
        num(item.promptEvalTps), num(item.genTps), mib(item.peakModelFootprintBytes), item.status,
      ]),
    ),
  );
  lines.push('');
  lines.push('`—` в колонке footprint означает, что значение не подтверждено (`memorySource=footprint_unverified`) и в RAM-выводы не входит; сырое значение сохранено в JSON как `rawSampledFootprintBytes`.');
  lines.push('');
  lines.push('## 8. Model sweep');
  lines.push('');
  lines.push(
    table(
      ['model', 'weights GiB', 'cold load ms', 'footprint MiB', 'occupied peak GiB (Δ)', 'swap Δ MiB', 'gen tok/s', 'status', 'reason'],
      (scenarios.modelSweep ?? []).map((item) => [
        item.model, gib(item.weightsBytes), item.coldLoadMs, mib(item.peakModelFootprintBytes),
        `${gib(item.systemOccupiedPeakBytes)} (${gib(item.systemOccupiedDeltaBytes)})`,
        mib(item.swapDeltaBytes), num(item.genTps), item.status, item.failReason,
      ]),
    ),
  );
  const loadEvidenceRows = (scenarios.modelSweep ?? []).map(
    (item) =>
      `- ${item.model}: coldLoadMs=${Number.isFinite(item.coldLoadMs) ? item.coldLoadMs : 'null'}, ` +
      `footprint/weights=${Number.isFinite(item.footprintToWeightsRatio) ? `${round(item.footprintToWeightsRatio * 100, 1)}%` : '—'}, ` +
      `loadConfirmed=${item.loadConfirmed ?? '—'}`,
  );
  if (loadEvidenceRows.length > 0) {
    lines.push('');
    lines.push('Признаки загрузки модели (footprint против весов); `loadConfirmed=false` означает, что полная загрузка не подтверждена:');
    lines.push('');
    lines.push(...loadEvidenceRows);
  }
  lines.push('');
  lines.push('## 9. Границы');
  lines.push('');
  const contextModels = [...new Set((scenarios.contextSweep ?? []).map((item) => item.model))].join(', ') || '—';
  const promptLengthModels = [...new Set((scenarios.promptLengthSweep ?? []).map((item) => item.model))].join(', ') || '—';
  lines.push(
    table(
      ['dimension', 'model', 'threshold', 'evidence', 'confidence', 'comment'],
      [
        ['context num_ctx', contextModels, boundaries.context?.slowdownStartNumCtx ?? 'не достигнуто', 'таблица 6', boundaries.context?.confidence ?? '—', boundaries.context?.slowdownNote ?? ''],
        ['context num_ctx', contextModels, boundaries.context?.failureAtNumCtx ?? 'не достигнуто', 'таблица 6', boundaries.context?.confidence ?? '—', boundaries.context?.failureNote ?? ''],
        ['context num_ctx (extrapolation)', contextModels, boundaries.context?.estimatedFailureNumCtx ?? '—', 'прирост footprint на 1024 токена', boundaries.context?.estimatedFailureNumCtx ? 'extrapolated' : 'not-measured', boundaries.context?.extrapolationNote ?? ''],
        ['context prompt length', promptLengthModels, boundaries.context?.slowdownStartPromptTokens ?? 'не достигнуто', 'таблица 7', boundaries.context?.confidence ?? '—', ''],
        ['context prompt length', promptLengthModels, boundaries.context?.failureAtPromptTokens ?? 'не достигнуто', 'таблица 7', boundaries.context?.confidence ?? '—', ''],
        ['model size', boundaries.modelSize?.largestPassing?.model ?? '—', `weights ${formatGib(boundaries.modelSize?.largestPassing?.weightsBytes ?? null, 2)}`, 'таблица 8', boundaries.modelSize?.confidence ?? '—', 'largestPassing'],
        ['model size', boundaries.modelSize?.smallestFailing?.model ?? 'не достигнуто', boundaries.modelSize?.smallestFailing?.weightsBytes ? `weights ${formatGib(boundaries.modelSize.smallestFailing.weightsBytes, 2)}` : '—', 'таблица 8', boundaries.modelSize?.confidence ?? '—', `${boundaries.modelSize?.smallestFailing?.reason ?? 'smallestFailing'}${boundaries.modelSize?.smallestFailing?.loadConfirmed === false ? '; loadConfirmed=false' : ''}`],
        ['model size (extrapolation)', '—', Number.isFinite(boundaries.modelSize?.estimatedMaxWeightsBytes) ? `${boundaries.modelSize.estimatedMaxWeightsBytes} B (${round(boundaries.modelSize.estimatedMaxWeightsBytes / GIB, 2)} GiB)` : '—', 'формула', boundaries.modelSize?.confidence ?? '—', boundaries.modelSize?.note ?? ''],
      ],
    ),
  );
  lines.push('');
  lines.push('## 10. Скачивание модели');
  lines.push('');
  if ((results.downloads ?? []).length === 0) {
    lines.push('Дополнительные модели не скачивались.');
  } else {
    lines.push(
      table(
        ['model', 'command', 'started', 'duration s', 'weights B', 'unique total B', 'disk free before/after', 'digest'],
        results.downloads.map((item) => [
          item.name, item.command, item.startedAt, num(item.durationMs / 1000, 1),
          item.weightsBytes, item.sizeBytes, `${formatGib(item.diskFreeBeforeBytes, 1)} / ${formatGib(item.diskFreeAfterBytes, 1)}`,
          hashShort(item.digest),
        ]),
      ),
    );
  }
  lines.push('');
  lines.push('## 11. Выводы');
  lines.push('');
  const totalQuality = (scenarios.quality ?? []).length;
  const passedQuality = (scenarios.quality ?? []).filter((item) => item.verdict === 'pass').length;
  const okCold = (scenarios.coldWarm ?? []).filter((item) => item.status === 'ok').length;
  const conclusions = [
    `CLI и HTTP: ${results.checks?.cli?.ok ? 'CLI ответил' : 'CLI не ответил'}, ${results.checks?.http?.ok ? 'HTTP API ответил' : 'HTTP API не ответил'}; ответы не цитируются по условиям отчёта.`,
    `Cold/warm снят для ${okCold} из ${(scenarios.coldWarm ?? []).length} конфигураций; warm load_duration — медиана по 3 прогонам.`,
    `Качество: ${passedQuality} pass из ${totalQuality}; провалы и inconclusive перечислены в таблице 4 без подгонки.`,
    `Граница по контексту (num_ctx): slowdownStart = ${boundaries.context?.slowdownStartNumCtx ?? 'не достигнуто'}, failureAt = ${boundaries.context?.failureAtNumCtx ?? 'не достигнуто'}${boundaries.context?.estimatedFailureNumCtx ? `; экстраполяция ≈ ${boundaries.context.estimatedFailureNumCtx} (по приросту footprint, confidence: extrapolated)` : ''}.`,
    `Граница по длине промпта: slowdownStart = ${boundaries.context?.slowdownStartPromptTokens ?? 'не достигнуто'}, failureAt = ${boundaries.context?.failureAtPromptTokens ?? 'не достигнуто'}.`,
    `Граница по размеру модели: largestPassing = ${boundaries.modelSize?.largestPassing?.model ?? '—'}, smallestFailing = ${boundaries.modelSize?.smallestFailing?.model ?? 'не достигнуто'}; confidence = ${boundaries.modelSize?.confidence ?? '—'}${boundaries.modelSize?.smallestFailing?.loadConfirmed === false ? '; загрузка smallestFailing не подтверждена (loadConfirmed=false), это верхняя граница по весам, не доказанный OOM' : ''}.`,
    'Стоимость контекста видна в таблицах 6–7: footprint и TTFT растут с num_ctx/длиной промпта; сравнивать нужно внутри одного прогона. Warm prompt tok/s может быть завышен кэшем префикса Ollama — для длин промпта в таблицах 5 и 7 используются cold-значения.',
    'Ограничение методики: после выгрузки модели page cache ОС не сбрасывается без sudo, поэтому «cold» — это coldUnloaded, а не гарантированный cold-from-disk.',
    'CPU-only: Ollama в этой Intel-сборке показывает 100% CPU; GPU (если есть) не используется, поэтому числа зависят от CPU и памяти.',
    'Не проверено: другие машины, GPU-инференс, кванты кроме установленных, поведение при параллельных нагрузках.',
  ];
  for (const item of conclusions) lines.push(`- ${item}`);
  lines.push('');
  lines.push('## 12. Ограничения');
  lines.push('');
  lines.push('- Результаты специфичны для этой машины, этой версии Ollama и CPU-only режима.');
  lines.push('- Baseline памяти шумный (DSH и другие процессы); comparisons — внутри прогона, absolute occupied RAM не эталон.');
  lines.push('- Swap на macOS динамический; интерпретировать только Δ. Если `swap used` достигал ≥95% total, это записано предупреждением, а не отказом: baseline swap на этой машине уже высок; отказ определяется Δ > 2 GiB и safety guard.');
  lines.push('- Page cache может делать повторный cold быстрее; это помечено как coldUnloaded.');
  lines.push('- Возможен thermal drift i7-9750H; см. блок drift в JSON.');
  lines.push('');
  lines.push('## 13. Воспроизведение');
  lines.push('');
  lines.push('```bash');
  lines.push('npm test && npm run check');
  lines.push('npm run probe');
  lines.push('ollama run qwen:1.8b "<fixed prompt P1>"');
  lines.push('npm run ask -- --model qwen:1.8b --prompt "<fixed prompt P1>"');
  lines.push('npm run bench');
  lines.push('npm run cleanup');
  lines.push('```');
  lines.push('');
  lines.push('Подробная методика: `docs/day26-contract.md`.');
  lines.push('');
  return lines.join('\n');
}

/**
 * Write both artifacts. Validation happens before writing; the markdown is
 * generated from the same object so JSON and tables cannot diverge.
 */
export function writeReports(results, { outDir = 'reports', extraMarkdown = '' } = {}) {
  const safeResults = jsonSafe(results);
  const validation = validateResults(safeResults);
  if (!validation.ok) {
    throw new Error(`results validation failed: ${validation.errors.slice(0, 5).join('; ')}`);
  }
  let markdown = renderBenchmarksMarkdown(safeResults);
  if (extraMarkdown) markdown += `\n${String(extraMarkdown).trim()}\n`;
  for (const fragment of FORBIDDEN_PROMPT_FRAGMENTS) {
    if (markdown.includes(fragment)) {
      throw new Error(`markdown leaks a prompt fragment: ${fragment}`);
    }
  }
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'day26-results.json');
  const mdPath = path.join(outDir, 'day26-benchmarks.md');
  fs.writeFileSync(jsonPath, `${JSON.stringify(safeResults, null, 2)}\n`, 'utf8');
  fs.writeFileSync(mdPath, markdown, 'utf8');
  return { jsonPath, mdPath, validation };
}

export { formatGb, formatGib, formatMib };
