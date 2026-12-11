/* Day 29 interactive report. Deterministic answers over the saved report only. */

const state = {
  report: null,
  selected: null,
  busy: false,
};

const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]));
const fmt = (value, digits = 0) => (
  value === null || value === undefined || !Number.isFinite(Number(value))
    ? '—'
    : Number(value).toFixed(digits)
);
const pct = (value, digits = 1) => (
  value === null || value === undefined || !Number.isFinite(Number(value))
    ? '—'
    : `${Number(value).toFixed(digits)}%`
);
const ci = (config) => (
  config?.interval
    ? `${config.interval.low.toFixed(3)}–${config.interval.high.toFixed(3)}`
    : '—'
);
const byId = (id) => state.report?.configs?.find(
  (config) => config.configId.toLowerCase() === String(id).toLowerCase(),
) ?? null;
const primaryId = () => state.report?.selection?.primary?.configId ?? 'C4';

function configLabel(config) {
  return `${config.modelTag} · ${config.quantization} · ctx ${config.numCtx} · ${config.promptId}`;
}

function configDecision(config) {
  if (config.decision === 'primary') return '<span class="badge primary">primary</span>';
  if (config.decision === 'excluded') return '<span class="badge excluded">excluded</span>';
  if (config.series === 'drift-check') return '<span class="badge">drift check</span>';
  return '<span class="badge">candidate</span>';
}

function addMessage(kind, text) {
  const box = document.createElement('div');
  box.className = `msg ${kind}`;
  box.textContent = text;
  $('messages').appendChild(box);
  $('messages').scrollTop = $('messages').scrollHeight;
  return box;
}

function setBusy(busy) {
  state.busy = busy;
  $('chat-send').disabled = busy;
  $('chat-input').disabled = busy;
}

function renderConfigs() {
  const list = $('config-list');
  list.innerHTML = '';
  for (const config of state.report.configs) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'config-button';
    button.dataset.config = config.configId;
    button.setAttribute('aria-pressed', config.configId === state.selected ? 'true' : 'false');
    button.innerHTML = `<span class="cid">${esc(config.configId)}</span>`
      + `<span class="clabel">${esc(config.modelTag)} · ${esc(config.quantization)} · ctx ${esc(config.numCtx)}</span>`
      + `<span class="cscore">${esc(config.correctManual)}/10</span>`;
    button.addEventListener('click', () => selectConfig(config.configId));
    list.appendChild(button);
  }
}

function renderMiniTable() {
  const rows = state.report.configs.map((config) => {
    const selected = config.configId === state.selected ? 'true' : 'false';
    const primary = config.configId === primaryId() ? 'true' : 'false';
    return `<tr data-config="${esc(config.configId)}" data-primary="${primary}" data-selected="${selected}">`
      + `<td>${esc(config.configId)}</td>`
      + `<td>${esc(config.correctManual)}/10</td>`
      + `<td>${fmt(config.vramPeakMib)}</td>`
      + `<td>${fmt(config.ttftP50Ms, 0)}</td>`
      + `<td>${fmt(config.genTpsMean, 1)}</td></tr>`;
  }).join('');
  $('mini-table').innerHTML = `<table>
    <thead><tr><th>config</th><th>corr</th><th>VRAM</th><th>TTFT</th><th>tok/s</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
  for (const row of $('mini-table').querySelectorAll('tr[data-config]')) {
    row.addEventListener('click', () => selectConfig(row.dataset.config));
  }
}

function renderDetail() {
  const config = byId(state.selected) ?? byId(primaryId());
  if (!config) return;
  const failed = Object.entries(config.gates ?? {})
    .filter(([, gate]) => gate.status === 'fail')
    .map(([name, gate]) => `${name}: ${gate.detail}`);
  const gateText = failed.length > 0
    ? `Не прошла: ${failed.join('; ')}`
    : 'G1–G5 pass';
  const budget = state.report.selection?.budget?.configId === config.configId
    ? '<span class="badge primary">budget</span>'
    : '';
  $('config-detail').innerHTML = `<h3>${esc(config.configId)} · ${configDecision(config)} ${budget}</h3>
    <div class="sub">${esc(configLabel(config))}</div>
    <div class="metric-grid">
      <div class="metric"><div class="k">correct_manual</div><div class="v">${esc(config.correctManual)}/10</div></div>
      <div class="metric"><div class="k">95% CI</div><div class="v">${esc(ci(config))}</div></div>
      <div class="metric"><div class="k">auto correct</div><div class="v">${esc(config.correctAuto)}/10</div></div>
      <div class="metric"><div class="k">format_ok</div><div class="v">${esc(config.formatOk)}/10</div></div>
      <div class="metric"><div class="k">VRAM peak</div><div class="v">${fmt(config.vramPeakMib)} MiB</div></div>
      <div class="metric"><div class="k">RSS peak</div><div class="v">${fmt(config.rssPeakMib)} MiB</div></div>
      <div class="metric"><div class="k">TTFT p50 / p95</div><div class="v">${fmt(config.ttftP50Ms, 0)} / ${fmt(config.ttftP95Ms, 0)} ms</div></div>
      <div class="metric"><div class="k">gen tok/s</div><div class="v">${fmt(config.genTpsMean, 2)}</div></div>
      <div class="metric"><div class="k">retries / rex</div><div class="v">${esc(config.retries)} / ${esc(config.retryExhausted)}</div></div>
      <div class="metric"><div class="k">errors / trunc</div><div class="v">${esc(config.errors)} / ${esc(config.contextTruncated)}</div></div>
    </div>
    <div class="gates">${esc(gateText)} · GPU offload ${pct(config.gpuOffloadPct)}</div>`;
}

function selectConfig(id) {
  if (!byId(id)) return;
  state.selected = id;
  renderConfigs();
  renderMiniTable();
  renderDetail();
  if (window.matchMedia?.('(max-width: 900px)').matches) {
    $('panel').dataset.open = 'true';
  }
}

function answerConfig(config) {
  return `${config.configId} — ${configLabel(config)}\n\n`
    + `correct_manual: ${config.correctManual}/10 (95% CI ${ci(config)})\n`
    + `auto: ${config.correctAuto}/10 · format_ok: ${config.formatOk}/10\n`
    + `VRAM: ${fmt(config.vramPeakMib)} MiB · RSS: ${fmt(config.rssPeakMib)} MiB\n`
    + `TTFT p50/p95: ${fmt(config.ttftP50Ms, 1)} / ${fmt(config.ttftP95Ms, 1)} ms\n`
    + `generation: ${fmt(config.genTpsMean, 2)} tok/s\n`
    + `retries: ${config.retries}, exhausted: ${config.retryExhausted}, errors: ${config.errors}, truncation: ${config.contextTruncated}\n\n`
    + `${config.decision === 'excluded' ? 'Исключена из выбора.' : 'Прошла основные гейты.'}`;
}

function answer(text) {
  const report = state.report;
  const q = text.toLowerCase();
  const selection = report.selection;
  const primary = byId(selection.primary.configId);
  const budget = byId(selection.budget.configId);
  const axis = selection.axisDecisions ?? {};

  if (/^(привет|здравствуй|hello)/.test(q)) {
    return 'Привет. Я отвечаю только по сохранённым результатам Day 29: 7 прогонов, 10 control-вопросов. Сценарии не перезапускаются. Спроси про C4, Q4/Q8, 2B, контекст, prompt, VRAM, TTFT или drift.';
  }
  if (/\bc1b\b|drift|дрейф/.test(q)) {
    const drift = report.driftCheck;
    return `Drift check C1b:\n`
      + `correct ${drift.correct.base}/10 → ${drift.correct.repeat}/10\n`
      + `gen tok/s ${fmt(drift.genTps.base, 2)} → ${fmt(drift.genTps.repeat, 2)} (${fmt(drift.genTps.deltaPct, 2)}%, допуск ±${drift.genTps.tolerancePct}%)\n`
      + `VRAM ${fmt(drift.vramPeakMib.base)} → ${fmt(drift.vramPeakMib.repeat)} MiB (${fmt(drift.vramPeakMib.deltaPct, 2)}%)\n\n${drift.detail}`;
  }
  if (/c4|почему.*выб|выбор|primary|лидер/.test(q)) {
    return `Выбрана ${primary.configId}: ${configLabel(primary)}.\n\n`
      + `correct_manual ${primary.correctManual}/10, auto ${primary.correctAuto}/10, CI ${ci(primary)}.\n`
      + `VRAM ${fmt(primary.vramPeakMib)} MiB, TTFT p50 ${fmt(primary.ttftP50Ms, 1)} ms, ${fmt(primary.genTpsMean, 2)} tok/s.\n`
      + `Budget pick — ${budget.configId} (${budget.configId === primary.configId ? 'та же конфигурация' : configLabel(budget)}).\n\n`
      + selection.rationale.slice(0, 3).join('\n');
  }
  if (/q8|q4|квант|quant/.test(q)) {
    const a = axis.quantization ?? {};
    return `Квантование: выбрано ${a.decision}.\n\n`
      + `C1 Q4_K_M: ${a.correctC1}/10; C2 Q8_0: ${a.correctC2}/10; Δ = ${a.qualityGainC2MinusC1}.\n`
      + `Q8 стоит +${fmt(a.vramDeltaMiB)} MiB VRAM и работает медленнее.\n\n`
      + `${a.reason}`;
  }
  if (/2b|2 b|меньш|размер|smaller/.test(q)) {
    const a = axis.smallerModel ?? {};
    return `Размер модели: ${a.decision}.\n\n`
      + `4B Q4: ${a.correctC1}/10, 2B Q4: ${a.correctC3}/10 (потеря ${a.lossC1MinusC3}).\n`
      + `VRAM 2B/4B: ${pct(a.vramRatioC3toC1 * 100)}.\n`
      + `2B Q4 не проходит G5: format 5/10. 2B Q8 — бюджетная альтернатива, но 5/10.\n\n`
      + `${a.reason}`;
  }
  if (/контекст|context|6144|8192/.test(q)) {
    const a = axis.contextWindow ?? {};
    return `Контекстное окно: выбрано ${a.decision}.\n\n`
      + `C4: ${a.correctC4}/10 против C1 ${a.correctC1}/10; truncation ${a.contextTruncatedC4}.\n`
      + `VRAM ${fmt(a.vramC4Mib)} против ${fmt(a.vramC1Mib)} MiB; TTFT p50 ${fmt(a.ttftP50C4Ms, 1)} против ${fmt(a.ttftP50C1Ms, 1)} ms.\n\n`
      + `${a.reason}`;
  }
  if (/prompt|промпт|compact/.test(q)) {
    const a = axis.prompt ?? {};
    return `Prompt: выбран ${a.decision}.\n\n`
      + `C1 strict-v1: ${a.correctC1}/10; C5 compact-v2: ${a.correctC5}/10.\n`
      + `TTFT p50 ${fmt(a.ttftP50C1Ms, 1)} против ${fmt(a.ttftP50C5Ms, 1)} ms; tok/s ${fmt(a.genTpsC1, 2)} против ${fmt(a.genTpsC5, 2)}.\n\n`
      + `${a.reason}`;
  }
  if (/vram|памят|ram|memory|сжать/.test(q)) {
    const a = axis.memoryTradeoff ?? {};
    return `Память: ${a.decision}.\n\n`
      + `4B Q4: ${a.correctC1}/10, ${fmt(a.vramC1Mib)} MiB.\n`
      + `2B Q4: ${a.correctC3}/10, ${fmt(a.vramC3Mib)} MiB.\n`
      + `2B Q8: ${a.correctC6}/10, ${fmt(a.vramC6Mib)} MiB.\n\n`
      + `${a.reason}`;
  }
  if (/ttft|скорост|токен|tok\/s|latency|время/.test(q)) {
    return `C4: TTFT p50/p95 ${fmt(primary.ttftP50Ms, 1)} / ${fmt(primary.ttftP95Ms, 1)} ms, generation ${fmt(primary.genTpsMean, 2)} tok/s, mean latency ${fmt(primary.latencyMeanMs, 0)} ms.\n\n`
      + `Для сравнения: 2B Q4 — ${fmt(byId('C3')?.genTpsMean, 2)} tok/s, 2B Q8 — ${fmt(byId('C6')?.genTpsMean, 2)} tok/s, Q8 4B — ${fmt(byId('C2')?.genTpsMean, 2)} tok/s.`;
  }
  if (/таблиц|сравн|все конфиг|matrix/.test(q)) {
    const rows = report.configs.map((config) => (
      `${config.configId}: ${config.correctManual}/10, ${fmt(config.vramPeakMib)} MiB, TTFT ${fmt(config.ttftP50Ms, 0)} ms, ${fmt(config.genTpsMean, 1)} tok/s`
    ));
    return `Сохранённые конфигурации:\n\n${rows.join('\n')}\n\nPrimary: ${selection.primary.configId}. Полная таблица — в панели и по кнопке «Полный отчёт».`;
  }
  if (/метрик|как счита|manual|auto|разметк/.test(q)) {
    return 'Headline — слепая ручная разметка correct_manual/10; auto — детерминированный прокси (strict schema + literal quotes + recall ≥ 0.8). '
      + 'Wilson 95% CI для n=10 широкий: один вопрос = 10 п.п. '
      + 'Все конфигурации используют одинаковый retrieval snapshot; реальные замеры — только GPU VPS A4000.';
  }
  const configMatch = q.match(/\bc([1-6]b?)\b/);
  if (configMatch) {
    const config = byId(`C${configMatch[1].toUpperCase()}`);
    if (config) return answerConfig(config);
  }
  return 'Я отвечаю только по сохранённым результатам Day 29, без новых прогонов. '
    + 'Спроси про C4, Q4/Q8, 2B, контекст 6144/8192, prompt, VRAM, TTFT или drift C1b. '
    + 'Можно нажать кнопку конфигурации справа.';
}

async function send(text) {
  if (state.busy) return;
  const question = String(text ?? '').trim();
  if (!question) return;
  $('chat-input').value = '';
  addMessage('user', question);
  setBusy(true);
  const pending = addMessage('assistant partial', 'Смотрю сохранённые результаты…');
  await new Promise((resolve) => setTimeout(resolve, 180));
  const configMatch = question.toLowerCase().match(/\bc([1-6]b?)\b/);
  if (configMatch) {
    const config = byId(`C${configMatch[1].toUpperCase()}`);
    if (config) selectConfig(config.configId);
  }
  pending.textContent = answer(question);
  pending.classList.remove('partial');
  setBusy(false);
  $('chat-input').focus();
}

async function init() {
  try {
    const response = await fetch('/api/report');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.report = await response.json();
    state.selected = primaryId();
    renderConfigs();
    renderMiniTable();
    renderDetail();
    const primary = byId(primaryId());
    addMessage('assistant', `Выбрана ${primary.configId}: ${configLabel(primary)}.\n`
      + `correct_manual ${primary.correctManual}/10, VRAM ${fmt(primary.vramPeakMib)} MiB, `
      + `TTFT ${fmt(primary.ttftP50Ms, 1)} ms, ${fmt(primary.genTpsMean, 2)} tok/s.\n\n`
      + 'Спроси про Q4/Q8, 2B, контекст, prompt, память или drift. Это ответы по сохранённым данным, без запуска моделей.');
  } catch (error) {
    addMessage('error', `Не удалось загрузить отчёт: ${String(error.message ?? error)}`);
    setBusy(true);
  }
}

$('chat-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void send($('chat-input').value);
});
$('chat-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void send($('chat-input').value);
  }
});
for (const button of document.querySelectorAll('[data-prompt]')) {
  button.addEventListener('click', () => void send(button.dataset.prompt));
}
$('chat-clear').addEventListener('click', () => {
  $('messages').innerHTML = '<div class="msg system">7 прогонов C1–C6 + C1b на NVIDIA RTX A4000. Источник — reports/day29-table.json. Сценарии не перезапускаются.</div>';
});
$('panel-toggle').addEventListener('click', () => {
  const open = $('panel').dataset.open === 'true';
  $('panel').dataset.open = open ? 'false' : 'true';
  $('panel-toggle').setAttribute('aria-expanded', open ? 'false' : 'true');
});
$('panel-close').addEventListener('click', () => {
  $('panel').dataset.open = 'false';
  $('panel-toggle').setAttribute('aria-expanded', 'false');
});
document.addEventListener('click', (event) => {
  if ($('panel').dataset.open !== 'true') return;
  if ($('panel').contains(event.target) || event.target.closest('#panel-toggle')) return;
  $('panel').dataset.open = 'false';
  $('panel-toggle').setAttribute('aria-expanded', 'false');
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && $('panel').dataset.open === 'true') {
    $('panel').dataset.open = 'false';
    $('panel-toggle').setAttribute('aria-expanded', 'false');
  }
});

void init();
