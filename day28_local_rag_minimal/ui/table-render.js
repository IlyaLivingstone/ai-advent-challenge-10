/**
 * Day 28 minimal — compact answer renderer (contract `docs/ui-rework-contract.md`).
 *
 * Pure functions only: no DOM, no fetch, no constants with result values. The
 * same module renders:
 *   - the server-rendered `GET /` dialog content (`ui/server-render.mjs`);
 *   - the browser refresh of `#results-content` (`ui/app.js`).
 *
 * Input is the additive `answers` block of `GET /day28-minimal/api/results`
 * (contract §9). Every number comes from that block; missing values are `n/a`
 * or `—`, never a fake zero.
 */

const NA = 'n/a';
const DASH = '—';

const VARIANT_ORDER = ['full', 'topk3', 'truncate', 'extractive'];
const SUMMARY_COLUMNS = ['mode', 'contextFit', 'format', 'abstain', 'retries', 'correct', 'latency'];
const SUMMARY_HEADERS = {
  mode: 'Режим',
  contextFit: 'Контекст, tok',
  format: 'Формат · цитаты',
  abstain: 'Abstain · фейк',
  retries: 'Ретраи · исч.',
  correct: 'Верно',
  latency: 'Время',
};
const VARIANT_HEADERS = {
  strategy: 'Стратегия',
  correct: 'Верно',
  lostVsFull: 'Потеряно vs full',
  gainedVsFull: 'Добавлено vs full',
  status: 'Статус',
};
const VARIANT_STATUS_LABEL = {
  complete: 'полный',
  partial: 'частично',
  cancelled: 'частично',
  not_run: 'не запускался',
};

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function attr(value) {
  return escapeHtml(value);
}

function isNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function fmtNum(value) {
  return isNum(value) ? String(Math.round(value)) : NA;
}

function fmtSeconds(ms) {
  if (!isNum(ms)) return NA;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} с`;
  return `${Math.round(ms / 1000)} с`;
}

function ratio(value, planned) {
  if (!isNum(value) || !isNum(planned)) return NA;
  return `${value}/${planned}`;
}

function idsOf(value) {
  return Array.isArray(value) ? value.filter((id) => typeof id === 'string' && id.length > 0) : [];
}

function isTrapId(id) {
  return /^tr/i.test(id);
}

function titleAttr(text) {
  if (text === undefined || text === null || text === '') return '';
  return ` title="${attr(text)}"`;
}

function td(column, content, { className = '', attrs = '', title = '' } = {}) {
  const cls = className ? ` class="${attr(className)}"` : '';
  return `<td data-col="${attr(column)}"${cls}${attrs}${titleAttr(title)}>${content}</td>`;
}

/* ------------------------------------------------------------------ */
/* provenance / empty state                                            */
/* ------------------------------------------------------------------ */

export function isImportedModel(model) {
  if (!model) return false;
  if (model.imported === true) return true;
  if (model.view === 'imported') return true;
  const kind = model.provenance?.kind;
  return typeof kind === 'string' && kind.startsWith('imported');
}

/** One-line provenance for `#results-provenance` (contract §5.4). */
export function renderProvenance(model) {
  if (!model) return 'Импорт Day 28 недоступен · нет данных';
  if (model.empty === true) return 'Нет данных · импорт Day 28 недоступен';
  const provenance = model.provenance ?? {};
  if (isImportedModel(model)) {
    const parts = ['Импортированные Day 28', 'historical'];
    if (provenance.importedAt) parts.push(String(provenance.importedAt));
    if (provenance.sourceReportSha256) {
      parts.push(`sha256 ${String(provenance.sourceReportSha256).slice(0, 8)}…`);
    }
    return parts.join(' · ');
  }
  return 'Live run · этот процесс';
}

export function renderEmptyState(message, { id = 'results-empty', provenance = '' } = {}) {
  const provenanceAttr = provenance ? ` data-provenance="${attr(provenance)}"` : '';
  return `<div class="empty-state" id="${attr(id)}"${provenanceAttr}>
      <p>${escapeHtml(message)}</p>
      <button type="button" class="secondary" data-action="import">Переимпортировать</button>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* summary table — answers to the task questions                       */
/* ------------------------------------------------------------------ */

function modeCell(row) {
  const label = row.label ?? `${row.side ?? NA} · ${row.scenario ?? NA}`;
  return td('mode', escapeHtml(label), {
    className: `mode mode-${row.side ?? 'unknown'}`,
    attrs: ' scope="row"',
  });
}

function contextCell(row, budget) {
  const fit = row.contextFit;
  if (!fit) return td('contextFit', NA, { className: 'na' });
  const pieces = [fit.ok === true && fit.fit === fit.planned ? 'да' : 'нет', `${fmtNum(fit.fit)}/${fmtNum(fit.planned)}`];
  if (isNum(fit.maxPromptTokens)) pieces.push(`≤${fmtNum(fit.maxPromptTokens)}/${fmtNum(budget)}`);
  const attrs = ` data-fit="${attr(fit.fit)}" data-planned="${attr(fit.planned)}"`
    + ` data-max-tokens="${attr(fit.maxPromptTokens ?? '')}" data-budget="${attr(budget ?? '')}"`;
  return td('contextFit', escapeHtml(pieces.join(' · ')), {
    className: fit.ok === true ? 'fit-yes' : 'fit-no',
    attrs,
  });
}

function formatCell(row) {
  const format = row.format;
  if (!format) return td('format', NA, { className: 'na' });
  const trap = row.scenario === 'trap';
  const text = trap
    ? `${fmtNum(format.ok)}/${fmtNum(format.evaluated)} ok`
    : `${fmtNum(format.ok)}/${fmtNum(format.evaluated)} ok · ${fmtNum(format.quotesVerified)}/${fmtNum(format.quotesDraft)}`;
  const attrs = ` data-format-ok="${attr(format.ok)}" data-format-evaluated="${attr(format.evaluated)}"`
    + ` data-quotes-verified="${attr(format.quotesVerified)}" data-quotes-draft="${attr(format.quotesDraft)}"`;
  return td('format', escapeHtml(text), {
    className: format.ok === format.evaluated ? 'fmt-yes' : 'fmt-no',
    attrs,
    title: `formatOk ${format.ok}/${format.evaluated}; quotes verified/draft ${format.quotesVerified}/${format.quotesDraft}`,
  });
}

function abstainCell(row) {
  if (row.scenario !== 'trap') {
    return td('abstain', DASH, { className: 'na', title: 'control: корректность — в колонке «Верно»' });
  }
  const abstain = row.abstain;
  if (!abstain) return td('abstain', NA, { className: 'na' });
  const text = `${fmtNum(abstain.correct)}/${fmtNum(abstain.planned)} · ${fmtNum(abstain.fabricated)}/${fmtNum(abstain.planned)}`;
  const attrs = ` data-abstain-correct="${attr(abstain.correct)}" data-fabricated="${attr(abstain.fabricated)}"`
    + ` data-abstain-planned="${attr(abstain.planned)}"`;
  return td('abstain', escapeHtml(text), {
    className: abstain.fabricated > 0 ? 'v-wrong' : 'v-correct',
    attrs,
    title: 'abstain correct/planned · fabricated/planned',
  });
}

function retryTitle(row, answers) {
  const codes = row.retries?.codes ?? {};
  const reasons = answers.conclusion?.reasons ?? [];
  const parts = [];
  for (const [code, count] of Object.entries(codes)) {
    const ids = reasons
      .filter((reason) => reason.side === row.side && reason.scenario === row.scenario && reason.code === code)
      .flatMap((reason) => idsOf(reason.ids));
    parts.push(`${code}${ids.length ? ` ${ids.join(', ')}` : ''} (${fmtNum(count)})`);
  }
  if (parts.length === 0) {
    return `retries ${fmtNum(row.retries?.total)} · items ${fmtNum(row.retries?.items)}`;
  }
  return parts.join('; ');
}

function retriesCell(row, answers) {
  const retries = row.retries;
  if (!retries) return td('retries', NA, { className: 'na' });
  const attrs = ` data-retries-total="${attr(retries.total)}" data-retry-items="${attr(retries.items)}"`
    + ` data-retries-exhausted="${attr(retries.exhausted)}"`;
  return td('retries', escapeHtml(`${fmtNum(retries.total)} · ${fmtNum(retries.exhausted)}`), {
    attrs,
    title: retryTitle(row, answers),
  });
}

function correctCell(row) {
  if (row.scenario !== 'control') {
    return td('correct', DASH, { className: 'na', title: 'traps: корректность — в колонке Abstain' });
  }
  const correct = row.correct;
  if (!correct) return td('correct', NA, { className: 'na' });
  const attrs = ` data-correct="${attr(correct.value)}" data-correct-planned="${attr(correct.planned)}"`;
  return td('correct', escapeHtml(ratio(correct.value, correct.planned)), {
    className: correct.value > 0 ? 'v-correct' : 'v-wrong',
    attrs,
    title: `basis ${correct.basis ?? NA}`,
  });
}

function latencyCell(row) {
  const latency = row.latency;
  if (!latency || !isNum(latency.meanMs)) return td('latency', NA, { className: 'na' });
  const attrs = ` data-latency-ms="${attr(Math.round(latency.meanMs))}" data-latency-sample="${attr(latency.sample)}"`;
  return td('latency', escapeHtml(fmtSeconds(latency.meanMs)), {
    attrs,
    title: `mean по ${fmtNum(latency.sample)} evaluated`,
  });
}

function summaryRow(row, answers) {
  const budget = answers.budget?.promptTokens;
  return `<tr data-row="${attr(row.id)}" data-side="${attr(row.side)}" data-scenario="${attr(row.scenario)}">
      ${modeCell(row)}
      ${contextCell(row, budget)}
      ${formatCell(row)}
      ${abstainCell(row)}
      ${retriesCell(row, answers)}
      ${correctCell(row)}
      ${latencyCell(row)}
    </tr>`;
}

export function renderSummaryTable(answers) {
  const rows = Array.isArray(answers?.rows) ? answers.rows : [];
  const body = rows.length > 0
    ? rows.map((row) => summaryRow(row, answers)).join('')
    : `<tr class="empty-row"><td colspan="${SUMMARY_COLUMNS.length}">${NA}: нет строк в answers</td></tr>`;
  const head = SUMMARY_COLUMNS
    .map((column) => `<th scope="col" data-col="${attr(column)}">${escapeHtml(SUMMARY_HEADERS[column])}</th>`)
    .join('');
  const budget = answers?.budget?.promptTokens;

  return `<div class="table-block" data-block="answers">
      <div class="table-wrap">
        <table id="summary-table" data-table="answers">
          <thead><tr>${head}</tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
      <p class="legend">fit — чанки+вопрос в бюджете ${fmtNum(budget)} tok; формат — schema+цитаты verified; исч. — ретраи исчерпаны; корректность traps — в колонке Abstain.</p>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* variants table — only loss/gain                                      */
/* ------------------------------------------------------------------ */

function variantCorrectCell(row) {
  const status = row.status ?? 'not_run';
  const correct = row.correct;
  const planned = row.planned;
  const attempted = row.attempted;
  const attrs = ` data-correct="${attr(correct ?? '')}" data-correct-planned="${attr(planned ?? '')}"`
    + ` data-attempted="${attr(attempted ?? '')}"`;
  if (status === 'not_run' || !isNum(correct)) {
    return td('correct', DASH, { className: 'na', attrs });
  }
  const partial = (status === 'partial' || status === 'cancelled') && isNum(attempted) && isNum(planned) && attempted < planned;
  const text = partial
    ? `${ratio(correct, planned)} (${fmtNum(attempted)} из ${fmtNum(planned)})`
    : ratio(correct, planned);
  return td('correct', escapeHtml(text), {
    className: correct > 0 ? 'v-correct' : 'v-wrong',
    attrs,
  });
}

function variantListCell(column, entry, { baseline = false, status = 'complete' } = {}) {
  const count = entry?.count;
  if (baseline) return td(column, DASH, { className: 'na', title: 'baseline' });
  if (status !== 'complete' || count === null || count === undefined) {
    return td(column, DASH, { className: 'na', title: 'сравнение неполное' });
  }
  const ids = idsOf(entry?.ids);
  return td(column, ids.length > 0 ? escapeHtml(ids.join(', ')) : DASH, {
    className: ids.length > 0 ? '' : 'na',
    attrs: ` data-count="${attr(count)}"`,
  });
}

function variantRow(row) {
  const status = row.status ?? 'not_run';
  const baseline = row.strategy === 'full';
  const label = baseline ? 'full · baseline' : String(row.strategy ?? '?');
  const statusLabel = VARIANT_STATUS_LABEL[status] ?? status;
  return `<tr data-strategy="${attr(row.strategy)}" data-status="${attr(status)}">
      <td data-col="strategy" scope="row" class="strategy">${escapeHtml(label)}</td>
      ${variantCorrectCell(row)}
      ${variantListCell('lostVsFull', row.lostVsFull, { baseline, status })}
      ${variantListCell('gainedVsFull', row.gainedVsFull, { baseline, status })}
      <td data-col="status" class="${status === 'complete' ? 'st-answered' : status === 'not_run' ? 'na' : 'st-pending'}">${escapeHtml(statusLabel)}</td>
    </tr>`;
}

export function renderVariantsTable(answers) {
  const source = Array.isArray(answers?.variants) ? answers.variants : [];
  const byName = new Map(source.map((row) => [row.strategy, row]));
  const rows = VARIANT_ORDER.map((strategy) => byName.get(strategy) ?? {
    strategy,
    status: 'not_run',
    attempted: 0,
    correct: null,
    planned: null,
    lostVsFull: { ids: [], count: null },
    gainedVsFull: { ids: [], count: null },
  });
  const head = Object.entries(VARIANT_HEADERS)
    .map(([column, label]) => `<th scope="col" data-col="${attr(column)}">${escapeHtml(label)}</th>`)
    .join('');
  return `<div class="table-block" data-block="variants">
      <div class="table-wrap">
        <table id="variants-table" data-table="variants">
          <thead><tr>${head}</tr></thead>
          <tbody>${rows.map(variantRow).join('')}</tbody>
        </table>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* computed conclusion                                                 */
/* ------------------------------------------------------------------ */

function hasAnswersData(answers) {
  return (answers?.rows ?? []).some((row) => row && (
    row.evaluated != null
    || row.contextFit
    || row.format
    || row.abstain
    || row.retries
    || row.correct
    || row.latency
  ));
}

function pair(object, key) {
  if (!object || !isNum(object[key]) || !isNum(object.planned)) return NA;
  return ratio(object[key], object.planned);
}

function reasonCount(reasons, code) {
  return reasons
    .filter((reason) => reason.code === code)
    .reduce((sum, reason) => sum + (isNum(reason.count) ? reason.count : idsOf(reason.ids).length), 0);
}

function russianPlural(count, one, few, many) {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 > 10 && mod100 < 20) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

function localEnoughText(conclusion) {
  const ids = idsOf(conclusion.localEnough);
  const total = fmtNum(conclusion.totalQuestions);
  if (ids.length === 0) return 'Local не закрыл ни одного вопроса.';
  const controlIds = ids.filter((id) => !isTrapId(id));
  const trapIds = ids.filter(isTrapId);
  const groups = [];
  if (controlIds.length > 0) groups.push(`${controlIds.join(', ')} — верные ответы`);
  if (trapIds.length > 0) groups.push(`${trapIds.join(', ')} — корректный abstain`);
  return `Local достаточно: ${groups.join('; ')}. ${ids.length} из ${total}.`;
}

function cloudNeededText(conclusion) {
  const comparison = conclusion.comparison ?? {};
  const controlLocal = comparison.control?.local;
  const controlCloud = comparison.control?.cloud;
  const trapsLocal = comparison.traps?.local;
  const trapsCloud = comparison.traps?.cloud;
  const cloudPresent = Boolean(controlCloud || trapsCloud);
  if (!cloudPresent) {
    return 'Cloud не запускался — сравнение недоступно; вывод только по local.';
  }
  const ids = idsOf(conclusion.cloudNeeded);
  const total = fmtNum(conclusion.totalQuestions);
  if (ids.length === 0) return 'Cloud не нужен: local закрывает все вопросы.';
  return `Cloud нужен: ${ids.join(', ')} — ${ids.length} из ${total};`
    + ` local ${pair(controlLocal, 'value')} против cloud ${pair(controlCloud, 'value')},`
    + ` traps ${pair(trapsLocal, 'correct')} против ${pair(trapsCloud, 'correct')}.`;
}

function causesText(conclusion) {
  const reasons = Array.isArray(conclusion.reasons) ? conclusion.reasons : [];
  const retries = conclusion.retries ?? {};
  const latency = conclusion.latency ?? {};
  const clauses = [];

  const retryValues = [retries.localControl, retries.localTraps, retries.cloud];
  if (retryValues.some(isNum)) {
    clauses.push(`ретраи ${retryValues.map((value) => (isNum(value) ? fmtNum(value) : NA)).join('/')};`);
  }

  const exhausted = reasonCount(reasons, 'retry_exhausted');
  const timeout = reasonCount(reasons, 'llm_timeout');
  const truncated = reasonCount(reasons, 'truncated');
  const failures = [];
  if (exhausted > 0) {
    failures.push(`${exhausted} ${russianPlural(exhausted, 'ответ', 'ответа', 'ответов')} упёрлись в лимит ретраев (schema/format)`);
  }
  if (timeout > 0) failures.push(`${timeout} — таймаут`);
  if (truncated > 0) {
    failures.push(`${truncated} cloud-${russianPlural(truncated, 'ответ', 'ответа', 'ответов')} обрезаны`);
  }
  if (failures.length > 0) clauses.push(`${failures.join(', ')};`);

  const localMean = latency.localControlMeanMs;
  const cloudMean = latency.cloudControlMeanMs;
  if (isNum(localMean) && isNum(cloudMean) && cloudMean > 0) {
    const value = isNum(latency.ratioLocalVsCloudControl)
      ? latency.ratioLocalVsCloudControl
      : localMean / cloudMean;
    clauses.push(`local ${fmtSeconds(localMean)} против ${fmtSeconds(cloudMean)} (×${Math.round(value)}).`);
  }

  if (clauses.length === 0) return 'Причины: нет данных о ретраях, ошибках и скорости.';
  return `Причины: ${clauses.join(' ')}`.replace(/;\s*$/, '.');
}

function profileText(conclusion, answers) {
  const cloudIds = idsOf(conclusion.cloudNeeded);
  const controlIds = cloudIds.filter((id) => !isTrapId(id));
  const trapIds = cloudIds.filter(isTrapId);
  if (controlIds.length === 0 || trapIds.length === 0) return '';
  const comparison = conclusion.comparison ?? {};
  const planned = comparison.traps?.cloud?.planned
    ?? comparison.traps?.local?.planned
    ?? (answers.rows ?? []).find((row) => row.scenario === 'trap' && isNum(row.planned))?.planned;
  const traps = `${trapIds.length} из ${fmtNum(planned)}`;
  return `Профиль: простые факты и abstain закрывает local; составные вопросы (несколько источников/PDF) и ${traps} traps — зона cloud.`;
}

function failuresText(conclusion) {
  const bothWrong = idsOf(conclusion.bothWrong);
  const bothError = idsOf(conclusion.bothError);
  if (bothWrong.length === 0 && bothError.length === 0) return '';
  const groups = [];
  if (bothWrong.length > 0) groups.push(bothWrong.join(', '));
  if (bothError.length > 0) groups.push(`ошибки: ${bothError.join(', ')}`);
  return `Ни одна сторона не справилась: ${groups.join('; ')}.`;
}

function conclusionItem(kind, text) {
  return `<li data-conclusion="${attr(kind)}">${escapeHtml(text)}</li>`;
}

function applicabilityTable(conclusion) {
  const rows = Array.isArray(conclusion.applicability) ? conclusion.applicability : [];
  if (rows.length === 0) {
    return '<p data-conclusion="applicability-empty">Нет данных о применимости режимов.</p>';
  }
  const body = rows.map((row) => `<tr data-applicability="${attr(row.id)}">
      <th scope="row">${escapeHtml(row.mode ?? row.id ?? '—')}</th>
      <td>${escapeHtml(row.fit ?? '—')}</td>
      <td>${escapeHtml(row.limits ?? '—')}</td>
    </tr>`).join('');
  return `<table id="applicability-table" class="applicability-table">
      <caption>Где уместна локальная модель, где облачная и где гибрид</caption>
      <thead><tr><th scope="col">Режим</th><th scope="col">Когда уместен</th><th scope="col">Ограничения</th></tr></thead>
      <tbody>${body}</tbody>
    </table>`;
}

function measurementText(conclusion) {
  const comparison = conclusion.comparison ?? {};
  const control = comparison.control ?? {};
  const traps = comparison.traps ?? {};
  const latency = conclusion.latency ?? {};
  const parts = [];
  if (control.local || control.cloud) {
    parts.push(`control: local ${pair(control.local, 'value')}, cloud ${pair(control.cloud, 'value')}`);
  }
  if (traps.local || traps.cloud) {
    parts.push(`traps: local ${pair(traps.local, 'correct')}, cloud ${pair(traps.cloud, 'correct')}`);
  }
  if (isNum(latency.localControlMeanMs) && isNum(latency.cloudControlMeanMs)) {
    parts.push(`задержка: local ${fmtSeconds(latency.localControlMeanMs)}, cloud ${fmtSeconds(latency.cloudControlMeanMs)}`);
  }
  if (parts.length === 0) return '';
  return `Замер: ${parts.join('; ')}. Это агрегаты, а не выбор режима для отдельного вопроса.`;
}

export function renderConclusion(answers) {
  const conclusion = answers?.conclusion;
  if (!conclusion || conclusion.computed !== true || !hasAnswersData(answers)) {
    return `<section id="conclusion" data-computed="true">
        <h3>Вывод</h3>
        <ul>${conclusionItem('empty', 'Нет данных для вывода.')}</ul>
      </section>`;
  }

  const items = [];
  const measured = measurementText(conclusion);
  if (measured) items.push(conclusionItem('measurement', measured));
  items.push(conclusionItem('causes', causesText(conclusion)));

  return `<section id="conclusion" data-computed="true">
      <h3>Вывод: применимость режимов</h3>
      ${applicabilityTable(conclusion)}
      <ul>${items.join('')}</ul>
    </section>`;
}

/* ------------------------------------------------------------------ */
/* full dialog content                                                 */
/* ------------------------------------------------------------------ */

export function renderResults(model, options = {}) {
  if (!model || model.ok === false) {
    const message = model?.error?.message ?? model?.message ?? 'Нет данных: /results недоступен.';
    return renderEmptyState(`API /results: ${message}`, { provenance: model?.view ?? '' });
  }
  if (model.empty === true) {
    return renderEmptyState('Нет данных: импорт Day 28 недоступен и live-прогонов нет.', {
      id: options.server === true ? 'results-empty-server' : 'results-empty',
    });
  }
  const answers = model.answers;
  if (!answers) {
    return renderEmptyState('Результаты недоступны: в ответе /results нет блока answers.', {
      id: 'results-empty',
    });
  }
  const rendered = options.server === true ? 'server' : 'client';
  const imported = isImportedModel(model);
  return `<div class="results-body" data-rendered="${rendered}" data-imported="${imported ? 'true' : 'false'}">
      ${renderSummaryTable(answers)}
      ${renderVariantsTable(answers)}
      ${renderConclusion(answers)}
    </div>`;
}

export default { renderResults, renderSummaryTable, renderVariantsTable, renderConclusion, renderProvenance };
