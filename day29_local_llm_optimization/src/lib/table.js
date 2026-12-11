const DASH = '—';

function text(value) {
  if (value === null || value === undefined) return DASH;
  return String(value);
}

function num(value, digits = 0) {
  if (!Number.isFinite(value)) return DASH;
  return digits === 0 ? String(Math.round(value)) : value.toFixed(digits);
}

function pct(value, digits = 1) {
  return Number.isFinite(value) ? `${value.toFixed(digits)}%` : DASH;
}

function shortSha(value) {
  return typeof value === 'string' && value.length >= 12 ? value.slice(0, 12) : DASH;
}

function ci(interval) {
  if (!interval) return DASH;
  return `${interval.low}–${interval.high}`;
}

function gatesCell(aggregate) {
  const ids = ['G1', 'G2', 'G3', 'G4', 'G5'];
  const failed = ids.filter((id) => aggregate.gates?.[id]?.status === 'fail');
  if (failed.length === 0) return 'G1–G5 pass';
  return failed.map((id) => `${id} fail`).join(', ');
}

function manualCell(aggregate) {
  return aggregate.correctManual === null ? `pending ${aggregate.manualReviewed}/10` : `${aggregate.correctManual}/10`;
}

function modelLabel(aggregate) {
  return `${aggregate.modelTag} · ${aggregate.quantization}`;
}

function row(cells) {
  return `| ${cells.join(' | ')} |`;
}

function header(cells) {
  return `${row(cells)}\n|${cells.map(() => '---').join('|')}|`;
}

function itemCell(item) {
  const verdict = item.manualVerdict ?? 'pending';
  const attempts = item.attempts > 0 ? `${item.attempts}` : '0';
  const retries = item.retryCount > 0 ? `${item.retryCount}` : '0';
  const ttft = Number.isFinite(item.ttftMs) ? `${Math.round(item.ttftMs)}` : DASH;
  const tps = Number.isFinite(item.genTpsNative) ? item.genTpsNative.toFixed(1) : DASH;
  const fact = Number.isFinite(item.factRecall) ? item.factRecall.toFixed(2) : DASH;
  const auto = item.autoCorrect ? 'yes' : 'no';
  const trunc = item.contextTruncated ? 'yes' : 'no';
  return `${item.status} · ${verdict} · a${attempts}/r${retries} · ${ttft} ms · ${tps} tok/s · fact ${fact} · auto ${auto} · trunc ${trunc}`;
}

/**
 * Automatic comparison table: variant -> correct/RAM/TTFT/tok/s, gates, drift
 * check and the selection rationale. Contains ids, scores, timings and hashes
 * only; questions, answers, quotes and prompt text never appear here.
 */
export function renderTable({ matrix, items, selection = matrix.selection, generatedAt = null }) {
  const configs = matrix.configs ?? [];
  const main = configs.filter((entry) => entry.series !== 'drift-check');
  const driftConfig = configs.find((entry) => entry.series === 'drift-check') ?? null;
  const provenance = matrix.provenance ?? {};
  const lines = [];

  lines.push('# Day 29 — сравнение локальной LLM: квантование, размер, контекст, prompt');
  lines.push('');
  lines.push(
    'Автоматически сгенерированная таблица harness Day 29. Headline-метрика — '
      + '**correct_manual/10** (слепая ручная проверка); auto-колонка — детерминированный '
      + 'воспроизводимый прокси (strict format + required-fact recall), а не семантический судья.',
  );
  lines.push('');
  lines.push(`Дата отчёта: ${generatedAt ?? matrix.generatedAt ?? DASH}`);
  lines.push('');

  // Provenance.
  lines.push('## Provenance');
  lines.push('');
  lines.push(header(['Поле', 'Значение']));
  const gpu = provenance.environment?.gpu ?? {};
  const ollama = provenance.environment?.ollama ?? {};
  lines.push(row(['GPU', gpu.available
    ? `${text(gpu.name)} · ${num(gpu.totalMiB)} MiB · driver ${text(gpu.driver)}`
    : `не обнаружен (${text(gpu.reason)})`]));
  lines.push(row(['Ollama', `${text(ollama.version)} · base URL ${text(ollama.baseUrl)}`]));
  lines.push(row(['Node / OS', `${text(provenance.environment?.node)} · ${text(provenance.environment?.platform)} ${text(provenance.environment?.arch)}`]));
  lines.push(row(['Индекс', `${text(matrix.provenance?.corpusIndex?.index ?? 's1')} · ${text(provenance.chunksSha256 ? shortSha(provenance.chunksSha256) : null)} · ${num(matrix.provenance?.corpusIndex?.chunks)} chunks`]));
  lines.push(row(['Dataset sha256', shortSha(provenance.datasetSha256)]));
  lines.push(row(['Matrix sha256', shortSha(provenance.matrixSha256)]));
  lines.push(row(['Evaluation sha256', shortSha(provenance.evaluationSha256)]));
  const prompts = Object.entries(provenance.prompts ?? {})
    .map(([id, sha]) => `${id}: ${shortSha(sha)}`)
    .join(' · ');
  lines.push(row(['Prompts', prompts || DASH]));
  const retrieval = provenance.retrieval ?? {};
  lines.push(row([
    'Retrieval',
    `${text(retrieval.mode)}${retrieval.host ? ` · ${retrieval.host}` : ''}`
      + `${retrieval.createdAt ? ` · snapshot ${retrieval.createdAt}` : ''}`,
  ]));
  lines.push(row(['Порядок прогонов', (provenance.order ?? []).join(' → ') || DASH]));
  lines.push(row(['Пакетирование моделей', provenance.modelPackagingCheck?.ok === true
    ? 'template/parameters layer совпадают у всех тегов'
    : text(provenance.modelPackagingCheck?.note ?? DASH)]));
  lines.push('');
  if ((provenance.missingConfigs ?? []).length > 0) {
    lines.push(`> Внимание: в матрице нет прогонов ${provenance.missingConfigs.join(', ')}.`);
    lines.push('');
  }

  // Headline table.
  lines.push('## Итоговая таблица (вариант → quality / RAM / TTFT / tok/s)');
  lines.push('');
  lines.push(header([
    'Config',
    'Модель · квант',
    'ctx',
    'Prompt',
    'correct_manual/10',
    'correct_auto/10',
    'VRAM peak, MiB',
    'RSS peak, MiB',
    'TTFT p50, ms',
    'gen tok/s',
    'Гейты',
    'Решение',
  ]));
  for (const config of configs) {
    lines.push(row([
      config.configId,
      modelLabel(config),
      String(config.numCtx),
      config.promptId,
      manualCell(config),
      `${config.correctAuto}/10`,
      num(config.vramPeakMib),
      num(config.rssPeakMib),
      num(config.ttftP50Ms),
      num(config.genTpsMean, 2),
      config.series === 'drift-check' ? 'drift (вне выбора)' : gatesCell(config),
      text(config.decision ?? 'candidate'),
    ]));
  }
  lines.push('');
  lines.push(
    'Wilson 95% CI для correct_manual/10: '
      + main.map((config) => `${config.configId} ${ci(config.correctManualInterval)}`).join('; ')
      + '. n=10: один вопрос = 10 п.п., интервал не делает разницу в 1 вопрос значимой.',
  );
  lines.push('');

  // Full metric table (evaluation §table.config_columns).
  lines.push('## Полные метрики');
  lines.push('');
  lines.push(header([
    'config_id', 'model_tag', 'quant', 'num_ctx', 'prompt_id', 'correct_manual/10',
    'correct_auto/10', 'format_ok/10', 'abstain/10', 'retries', 'retry_exhausted',
    'errors/10', 'gpu_offload_pct', 'context_truncated/10', 'vram_peak_mib',
    'vram_delta_mib', 'rss_peak_mib', 'system_ram_peak_gib', 'ttft_p50_ms',
    'ttft_p95_ms', 'gen_tps_mean', 'prompt_eval_tps_mean', 'latency_mean_ms',
    'prompt_tokens_max', 'gates', 'decision',
  ]));
  for (const config of configs) {
    lines.push(row([
      config.configId,
      config.modelTag,
      config.quantization,
      String(config.numCtx),
      config.promptId,
      manualCell(config),
      `${config.correctAuto}/10`,
      `${config.formatOk}/10`,
      `${config.abstain}/10`,
      String(config.retries),
      String(config.retryExhausted),
      `${config.errors}/10`,
      pct(config.gpuOffloadPct),
      `${config.contextTruncated}/10`,
      num(config.vramPeakMib),
      num(config.vramPeakMib),
      num(config.rssPeakMib),
      num(config.systemRamPeakGib, 2),
      num(config.ttftP50Ms),
      num(config.ttftP95Ms),
      num(config.genTpsMean, 2),
      num(config.promptEvalTpsMean, 2),
      num(config.latencyMeanMs),
      num(config.promptTokensMax),
      config.series === 'drift-check' ? 'drift' : gatesCell(config),
      text(config.decision ?? 'candidate'),
    ]));
  }
  lines.push('');
  lines.push(
    '`vram_delta_mib` — прирост VRAM относительно baseline после unload (это и есть '
      + '`vram_peak_mib`); `gen_tps` — `eval_count / eval_duration` из финального native-чанка '
      + 'Ollama; `latency_mean_ms` включает replay-retrieval и все попытки.',
  );
  lines.push('');

  // Item matrix.
  lines.push('## Матрица по вопросам (privacy-safe)');
  lines.push('');
  lines.push(
    'Формат ячейки: `status · manual · a<попытки>/r<ретраи> · TTFT ms · gen tok/s · '
      + 'fact recall · auto · trunc`. Тексты вопросов, ответов и цитат в отчёте отсутствуют.',
  );
  lines.push('');
  for (const config of configs) {
    const configItems = items.filter((item) => item.configId === config.configId);
    if (configItems.length === 0) continue;
    lines.push(`### ${config.configId} — ${config.label}`);
    lines.push('');
    lines.push(header(['Item', 'Результат']));
    for (const item of configItems) {
      lines.push(row([item.questionId, itemCell(item)]));
    }
    lines.push('');
  }

  // Gates.
  lines.push('## Гейты');
  lines.push('');
  lines.push(header(['Config', 'G1 tag/digest', 'G2 context', 'G3 errors', 'G4 memory', 'G5 format', 'G6 privacy']));
  for (const config of configs.filter((entry) => entry.series !== 'drift-check')) {
    lines.push(row([
      config.configId,
      config.gates?.G1?.status ?? DASH,
      config.gates?.G2?.status ?? DASH,
      config.gates?.G3?.status ?? DASH,
      config.gates?.G4?.status ?? DASH,
      config.gates?.G5?.status ?? DASH,
      config.gates?.G6?.status ?? DASH,
    ]));
  }
  lines.push('');
  if (matrix.gates?.G7) {
    lines.push(`G7 (drift check): **${matrix.gates.G7.status}** — ${matrix.gates.G7.detail}`);
    lines.push('');
  }

  // Drift.
  const drift = matrix.driftCheck;
  if (drift?.available) {
    lines.push('## Drift check C1 vs C1b');
    lines.push('');
    lines.push(header(['Метрика', 'C1', 'C1b', 'Δ', 'Допуск', 'Статус']));
    lines.push(row([
      'correct_manual/10',
      text(drift.correct.base),
      text(drift.correct.repeat),
      drift.correct.equal === true ? 'равно' : text(drift.correct.equal === false ? 'различается' : null),
      'равенство',
      drift.correct.equal === true ? 'pass' : text(drift.correct.equal === false ? 'fail' : 'pending'),
    ]));
    lines.push(row([
      'gen tok/s, mean',
      num(drift.genTps.base, 2),
      num(drift.genTps.repeat, 2),
      drift.genTps.deltaPct === null ? DASH : `${drift.genTps.deltaPct >= 0 ? '+' : ''}${drift.genTps.deltaPct}%`,
      `±${drift.genTps.tolerancePct}%`,
      text(drift.genTps.ok === null ? 'pending' : (drift.genTps.ok ? 'pass' : 'fail')),
    ]));
    lines.push(row([
      'VRAM peak, MiB',
      num(drift.vramPeakMib.base),
      num(drift.vramPeakMib.repeat),
      drift.vramPeakMib.deltaPct === null ? DASH : `${drift.vramPeakMib.deltaPct >= 0 ? '+' : ''}${drift.vramPeakMib.deltaPct}%`,
      `±${drift.vramPeakMib.tolerancePct}%`,
      text(drift.vramPeakMib.ok === null ? 'pending' : (drift.vramPeakMib.ok ? 'pass' : 'fail')),
    ]));
    lines.push('');
    lines.push(`Итог drift check: **${drift.status}** — ${drift.detail}`);
    lines.push('');
    if (driftConfig) {
      lines.push(`C1b — ${driftConfig.label} (вне основной таблицы и выбора).`);
      lines.push('');
    }
  }

  // Selection.
  lines.push('## Выбор конфигурации');
  lines.push('');
  if (!selection || selection.status === 'pending_manual_review') {
    lines.push(
      '**Выбор ещё не сделан: ручная слепая разметка не завершена.** '
        + 'Headline-метрика по условиям эксперимента — correct_manual/10, поэтому '
        + 'конфигурация не выбирается автоматически по auto-метрике.',
    );
    lines.push('');
    if (selection?.rationale?.length) {
      for (const line of selection.rationale) lines.push(`- ${line}`);
      lines.push('');
    }
  } else {
    lines.push(`Статус выбора: **${selection.status}**`);
    lines.push('');
    if (selection.status !== 'decided') {
      lines.push(
        '> Выбор **предварительный**: гейт G6/G7 не подтверждён, поэтому рекомендация '
          + 'не считается финальным решением.',
      );
      lines.push('');
    }
    if (selection.primary) {
      const primary = selection.primary;
      lines.push(
        `**Рекомендация:** ${primary.configId} — ${primary.label}. `
          + `correct_manual ${primary.correctManual}/10 [95% CI ${ci(primary.interval)}], `
          + `correct_auto ${primary.correctAuto}/10, VRAM ${num(primary.vramPeakMib)} MiB, `
          + `TTFT p50 ${num(primary.ttftP50Ms)} мс, ${num(primary.genTpsMean, 2)} tok/s.`,
      );
      lines.push('');
    }
    if (selection.budget) {
      const budget = selection.budget;
      lines.push(
        `**Бюджетный выбор (в пределах 1 correct от лидера):** ${budget.configId} — `
          + `VRAM ${num(budget.vramPeakMib)} MiB, TTFT p50 ${num(budget.ttftP50Ms)} мс, `
          + `${num(budget.genTpsMean, 2)} tok/s.`,
      );
      lines.push('');
    }
    if (selection.axisDecisions) {
      lines.push('### Решения по осям');
      lines.push('');
      lines.push(header(['Ось', 'Решение', 'Цифры', 'Правило / причина']));
      for (const [axis, decision] of Object.entries(selection.axisDecisions)) {
        const figures = Object.entries(decision)
          .filter(([key, value]) => !['axis', 'decision', 'rule', 'reason', 'note'].includes(key)
            && (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' || value === null))
          .slice(0, 6)
          .map(([key, value]) => `${key}=${value === null ? 'n/a' : value}`)
          .join('; ');
        lines.push(row([
          axis,
          text(decision.decision ?? 'pending'),
          figures || DASH,
          `${decision.reason ?? DASH}${decision.note ? ` (${decision.note})` : ''}`,
        ]));
      }
      lines.push('');
    }
    lines.push('### Обоснование');
    lines.push('');
    for (const line of selection.rationale ?? []) lines.push(`- ${line}`);
    lines.push('');
    if (selection.excluded?.length) {
      lines.push('### Исключённые конфигурации');
      lines.push('');
      for (const entry of selection.excluded) lines.push(`- ${entry.configId}: ${entry.reason}`);
      lines.push('');
    }
  }

  // Method / limitations.
  lines.push('## Методика и ограничения');
  lines.push('');
  lines.push(
    '- Реальные прогоны выполняются только на GPU VPS (A4000 16 GB); CPU/Mac — только '
      + 'validate/preflight/retrieval, без измерения качества.',
  );
  lines.push(
    '- Одна переменная за конфигурацию: квантование (C2), размер модели (C3), '
      + '`num_ctx` (C4), system prompt (C5); C6 — supplementary trade-off (две переменные); '
      + 'C1b — drift check, вне основной таблицы.',
  );
  lines.push(
    '- Контекст retrieval одинаков для всех конфигураций (snapshot/replay), поэтому '
      + 'различия в TTFT и tok/s относятся к генерации, а не к поиску.',
  );
  lines.push(
    '- `correct_auto` — воспроизводимый прокси (strict schema + literal quotes + '
      + 'required-fact recall ≥ 0.8), он не заменяет ручную проверку; headline — manual.',
  );
  lines.push(
    '- Слепая разметка: порядок items рандомизирован по sha256(config_id + item_id), '
      + 'метки конфигураций скрыты до фиксации вердиктов.',
  );
  lines.push(
    '- Приватность: в этом отчёте нет текста вопросов, ответов, цитат, промптов и ключей; '
      + 'private-файлы существуют только на машине прогона и удаляются до финальной проверки.',
  );
  lines.push('');
  return `${lines.join('\n')}\n`;
}

/** Machine-readable, privacy-safe table model for the UI / README updates. */
export function buildTableModel({ matrix, items, selection = matrix.selection }) {
  const main = (matrix.configs ?? []).filter((entry) => entry.series !== 'drift-check');
  return {
    schemaVersion: 1,
    id: 'day29-table-model-v1',
    generatedAt: new Date().toISOString(),
    provenance: matrix.provenance,
    matrixGates: matrix.gates,
    configs: (matrix.configs ?? []).map((config) => ({
      configId: config.configId,
      series: config.series,
      axis: config.axis,
      label: config.label,
      modelTag: config.modelTag,
      quantization: config.quantization,
      numCtx: config.numCtx,
      promptId: config.promptId,
      correctManual: config.correctManual,
      correctAuto: config.correctAuto,
      interval: config.correctManualInterval,
      formatOk: config.formatOk,
      abstain: config.abstain,
      retries: config.retries,
      retryExhausted: config.retryExhausted,
      errors: config.errors,
      contextTruncated: config.contextTruncated,
      vramPeakMib: config.vramPeakMib,
      rssPeakMib: config.rssPeakMib,
      systemRamPeakGib: config.systemRamPeakGib,
      gpuOffloadPct: config.gpuOffloadPct,
      ttftP50Ms: config.ttftP50Ms,
      ttftP95Ms: config.ttftP95Ms,
      genTpsMean: config.genTpsMean,
      promptEvalTpsMean: config.promptEvalTpsMean,
      latencyMeanMs: config.latencyMeanMs,
      promptTokensMax: config.promptTokensMax,
      gates: config.gates,
      decision: config.decision,
    })),
    headline: main.map((config) => ({
      configId: config.configId,
      quant: config.quantization,
      numCtx: config.numCtx,
      promptId: config.promptId,
      correctManual: config.correctManual,
      correctAuto: config.correctAuto,
      vramPeakMib: config.vramPeakMib,
      ttftP50Ms: config.ttftP50Ms,
      genTpsMean: config.genTpsMean,
      decision: config.decision,
    })),
    items: items.map((item) => ({
      configId: item.configId,
      questionId: item.questionId,
      status: item.status,
      attempts: item.attempts,
      retryCount: item.retryCount,
      retryCodes: item.retryCodes,
      errorCode: item.errorCode,
      ttftMs: item.ttftMs,
      genTpsNative: item.genTpsNative,
      factRecall: item.factRecall,
      autoCorrect: item.autoCorrect,
      manualVerdict: item.manualVerdict,
      contextTruncated: item.contextTruncated,
    })),
    driftCheck: matrix.driftCheck,
    selection,
    limitations: [
      'n=10; 1 item = 10 percentage points; Wilson CI is reported, not used as a significance test',
      'headline is manual; auto metric is a deterministic lexical proxy',
      'retrieval is replayed identically for all configs',
      'real measurements are GPU-VPS only',
      'C1b is a drift check and is excluded from selection',
    ],
  };
}
