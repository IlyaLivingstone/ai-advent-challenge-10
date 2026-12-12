/* Day 30 UI: normal chat + right panel with full experiments.
 * No API key, no provider URL, no server-side metadata (required terms / expected
 * routes) is present in this bundle. All dynamic text is rendered with
 * textContent. */

const $ = (id) => document.getElementById(id);

const state = {
  status: null,
  history: [],
  streaming: false,
  chatAbort: null,
  activeRun: null,
  activeRunScenario: null,
  runId: null,
  lastRunId: null,
  lastScenario: null,
  eventSource: null,
  latestResults: null,
};

const CATEGORY_LABELS = {
  simple: 'simple',
  private: 'private',
  complex: 'complex',
  long_context: 'long-context',
  uncertain_precision: 'uncertain',
  chat: 'chat',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function fmtInt(value) {
  return Number.isFinite(value) ? new Intl.NumberFormat('ru-RU').format(value) : '—';
}

function fmtMs(value) {
  if (!Number.isFinite(value)) return '—';
  return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`;
}

function fmtUsd(value) {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '$0';
  return `$${value.toFixed(6)}`;
}

function fmtBytes(value) {
  if (!Number.isFinite(value)) return '—';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MiB`;
}

function fmtPct(value) {
  if (!Number.isFinite(value)) return '—';
  return `${value.toFixed(2)}%`;
}

function fmtScore(value) {
  return Number.isFinite(value) ? value.toFixed(4) : '—';
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    ...options,
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const error = new Error(data?.message || `HTTP ${response.status}`);
    error.status = response.status;
    error.code = data?.error || 'http_error';
    error.data = data;
    throw error;
  }
  return data;
}

function setPill(id, text, tone) {
  const node = $(id);
  if (!node) return;
  node.textContent = text;
  node.classList.remove('ok', 'warn', 'bad');
  if (tone) node.classList.add(tone);
}

function cloudReasonLabel(reason) {
  if (!reason) return 'доступен';
  if (reason === 'no_api_key') return 'нет ключа на сервере';
  if (reason === 'offline_env') return 'offline hard-gate';
  return reason;
}

function applyCloudAvailability() {
  const s = state.status;
  if (!s) return;
  const offline = Boolean(s.offline);
  const cloudAvailable = Boolean(s.providers?.cloud?.available);
  const cloudOption = document.querySelector('#mode-select option[value="cloud-only"]');
  const hybridOption = document.querySelector('#mode-select option[value="hybrid"]');
  if (cloudOption) cloudOption.disabled = !cloudAvailable || offline;
  if (hybridOption) hybridOption.disabled = offline;
  if ($('mode-select').value === 'cloud-only' && (!cloudAvailable || offline)) {
    $('mode-select').value = offline ? 'offline' : 'hybrid';
  }
  if (offline) {
    $('chat-note').textContent = 'Offline hard-gate: cloud-only и hybrid отключены; local работает, длинный контекст сокращается.';
  } else if (!cloudAvailable) {
    $('chat-note').textContent = `Cloud недоступен (${cloudReasonLabel(s.providers?.cloud?.reason)}). cloud-only отключён, hybrid работает как local-only.`;
  } else {
    $('chat-note').textContent = 'Default: hybrid. Смена режима не переиспользует прошлый маршрут.';
  }
}

function renderStatus() {
  const s = state.status;
  if (!s) return;
  setPill('status-offline', `offline: ${s.offline ? 'да' : 'нет'}`, s.offline ? 'warn' : 'ok');
  setPill('status-threshold', `threshold: ${s.threshold}`, '');
  setPill(
    'status-privacy',
    `privacy detector: on (${s.privacy_detector?.rule_ids?.length ?? 0} правил)`,
    'ok',
  );
  setPill('status-dataset', `${s.counts?.total ?? 20} запросов: ${s.counts?.simple ?? 0}/${s.counts?.private ?? 0}/${s.counts?.complex ?? 0}/${s.counts?.long_context ?? 0}/${s.counts?.uncertain_precision ?? 0}`);

  const local = s.providers?.local ?? {};
  const health = local.reachable === true
    ? `доступен${local.model_present === false ? ' · модель не найдена' : ''}`
    : `недоступен${local.error ? ` (${local.error})` : ''}`;
  $('status-local').textContent = health;
  $('status-cloud').textContent = s.providers?.cloud?.available
    ? 'доступен (server-side proxy)'
    : `недоступен: ${cloudReasonLabel(s.providers?.cloud?.reason)}`;
  $('status-model').textContent = local.model ?? '—';
  const expected = (local.expected_digest ?? '').slice(0, 12);
  const actual = (local.digest ?? '').slice(0, 12);
  $('status-digest').textContent = actual
    ? `${actual}${expected && actual !== expected ? ` (ожидался ${expected})` : ''}`
    : expected || '—';
  $('status-threshold-full').textContent = `${s.threshold} · ablation ${s.ablation_thresholds?.join(' / ')}`;
  $('status-privacy-full').textContent = `on · ${s.privacy_detector?.rule_ids?.join(', ') ?? ''}`;

  applyCloudAvailability();
  applyRunAvailability();
}

function applyRunAvailability() {
  const s = state.status;
  const busy = Boolean(state.activeRun);
  const offline = Boolean(s?.offline);
  const cloudAvailable = Boolean(s?.providers?.cloud?.available);
  const buttons = [...document.querySelectorAll('.run-button')];
  for (const button of buttons) {
    const scenario = button.dataset.scenario;
    let disabled = busy;
    if (scenario === 'cloud-only' && (!cloudAvailable || offline)) disabled = true;
    if (scenario === 'hybrid' && offline) disabled = true;
    button.disabled = disabled;
    button.classList.toggle('active', state.activeRunScenario === scenario);
  }
  $('run-cancel').disabled = !busy;
  $('send-button').disabled = state.streaming || busy;
  $('stop-button').disabled = !state.streaming;
  $('refresh-status').disabled = false;
}

async function refreshStatus() {
  try {
    state.status = await api('/api/status');
    renderStatus();
    if (state.status.active_run && !state.activeRun) {
      state.activeRun = state.status.active_run;
      state.activeRunScenario = state.status.active_run.scenario;
      attachToRun(state.status.active_run.id);
      renderRunProgress(state.status.active_run);
    }
  } catch (error) {
    setPill('status-offline', `gateway: ошибка (${error.message})`, 'bad');
  }
}

/* ------------------------------- Chat ---------------------------------- */

function appendBubble(role, text) {
  $('chat-empty')?.remove();
  const bubble = el('div', `bubble ${role}`);
  const textNode = el('div', 'text', text ?? '');
  const meta = el('div', 'meta');
  bubble.append(textNode, meta);
  $('messages').append(bubble);
  $('messages').scrollTop = $('messages').scrollHeight;
  return { bubble, textNode, meta };
}

function addBadge(meta, text, tone) {
  const badge = el('span', `badge${tone ? ` ${tone}` : ''}`, text);
  meta.append(badge);
}

function renderEnvelope(bubble, envelope) {
  bubble.bubble.classList.remove('error');
  bubble.textNode.textContent = envelope.answer ?? '(пустой ответ)';
  clear(bubble.meta);
  const attempts = envelope.attempts ?? [];
  const local = attempts.find((attempt) => attempt.provider === 'local');
  const cloud = attempts.find((attempt) => attempt.provider === 'cloud');
  addBadge(bubble.meta, `mode: ${envelope.mode}`, '');
  addBadge(bubble.meta, `route: ${envelope.route}`, envelope.route === 'cloud' ? 'cloud' : envelope.route === 'local' ? 'local' : 'bad');
  addBadge(bubble.meta, `reason: ${envelope.reason}`, String(envelope.reason).includes('fail') || envelope.degraded ? 'warn' : '');
  if (envelope.degraded) addBadge(bubble.meta, 'degraded', 'warn');
  if (envelope.privacy?.private) {
    const rules = envelope.privacy.rules?.length ? ` (${envelope.privacy.rules.join(', ')})` : '';
    addBadge(bubble.meta, `private${rules}`, 'warn');
  }
  if (local) {
    addBadge(bubble.meta, `local: ${fmtMs(local.latency_ms)} · ${fmtInt((local.prompt_tokens ?? 0) + (local.completion_tokens ?? 0))} tok`, 'local');
  }
  if (cloud) {
    addBadge(bubble.meta, `cloud: ${fmtMs(cloud.latency_ms)} · ${fmtInt((cloud.prompt_tokens ?? 0) + (cloud.completion_tokens ?? 0))} tok · ${fmtUsd(cloud.cost_usd)}`, 'cloud');
  }
  const totalCost = envelope.metrics?.cloud_cost_usd;
  if (Number.isFinite(totalCost) && totalCost > 0) addBadge(bubble.meta, `cost: ${fmtUsd(totalCost)}`, '');
  if (envelope.context_truncated_for_local) addBadge(bubble.meta, 'context truncated for local', 'warn');
  if (envelope.validator?.failure?.gate === 'preflight_context_overflow') {
    addBadge(bubble.meta, 'preflight: local не вызывался', 'warn');
  }
  if (envelope.cancelled) addBadge(bubble.meta, 'cancelled', 'warn');
  if (envelope.error) addBadge(bubble.meta, `error: ${envelope.error.code}`, 'bad');
}

function renderChatError(bubble, code, message) {
  bubble.bubble.classList.add('error');
  bubble.textNode.textContent = `Ошибка: ${code}${message ? ` — ${message}` : ''}`;
  clear(bubble.meta);
  addBadge(bubble.meta, code, 'bad');
}

function parseSseBlock(block, onEvent) {
  let eventName = 'message';
  const dataLines = [];
  for (const rawLine of block.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.startsWith('event:')) eventName = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return;
  let payload;
  try {
    payload = JSON.parse(dataLines.join('\n'));
  } catch {
    return;
  }
  onEvent(eventName, payload);
}

async function streamChat(payload, onEvent, signal) {
  const response = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!response.ok) {
    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    const error = new Error(data.message || `HTTP ${response.status}`);
    error.code = data.error || 'http_error';
    throw error;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      if (block.trim()) parseSseBlock(block, onEvent);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) parseSseBlock(buffer, onEvent);
}

async function sendMessage() {
  if (state.streaming) return;
  if (state.activeRun) {
    $('chat-note').textContent = 'Идёт полный прогон: дождитесь завершения или нажмите Cancel.';
    return;
  }
  const text = $('chat-input').value.trim();
  if (!text) return;
  const mode = $('mode-select').value;
  const isPrivate = $('private-toggle').checked;
  const history = state.history.slice(-8);
  $('chat-input').value = '';
  appendBubble('user', text);
  const bubble = appendBubble('assistant', '');
  bubble.textNode.classList.add('streaming');
  bubble.textNode.textContent = '…';
  state.streaming = true;
  state.chatAbort = new AbortController();
  applyRunAvailability();
  let finalEnvelope = null;
  let errorInfo = null;
  let cancelled = false;
  let streamed = '';
  const updateNote = (message) => {
    $('chat-note').textContent = message;
  };
  try {
    updateNote(`Отправлено: mode=${mode}${isPrivate ? ' · private' : ''}. Ожидаю маршрут…`);
    await streamChat(
      { mode, text, private: isPrivate, history },
      (event, data) => {
        if (event === 'routing') {
          updateNote(`route: ${data.private ? 'private → local' : data.mode}${data.offline ? ' · offline' : ''}${data.overflow ? ' · context overflow' : ''}`);
        } else if (event === 'local-start') {
          updateNote('local: запрос выполняется…');
        } else if (event === 'local-validation') {
          const v = data.validation;
          updateNote(`local: ${v?.valid ? 'валиден' : `fail ${v?.failure?.code ?? ''}`}${Number.isFinite(v?.score) ? ` · score ${v.score.toFixed(3)}` : ''}`);
        } else if (event === 'cloud-start') {
          updateNote('cloud fallback: запрос выполняется…');
        } else if (event === 'cloud-validation') {
          const v = data.validation;
          updateNote(`cloud: ${v?.valid ? 'валиден' : `fail ${v?.failure?.code ?? ''}`}`);
        } else if (event === 'delta') {
          streamed += data.text ?? '';
          bubble.textNode.textContent = streamed;
        } else if (event === 'final') {
          finalEnvelope = data;
        } else if (event === 'error') {
          errorInfo = data;
        } else if (event === 'cancelled') {
          cancelled = true;
        }
      },
      state.chatAbort.signal,
    );
    bubble.textNode.classList.remove('streaming');
    if (finalEnvelope) {
      renderEnvelope(bubble, finalEnvelope);
      state.history.push({ role: 'user', content: text });
      if (finalEnvelope.answer) {
        state.history.push({ role: 'assistant', content: finalEnvelope.answer });
      }
      state.history = state.history.slice(-8);
      updateNote(`Готово: route=${finalEnvelope.route}, reason=${finalEnvelope.reason}.`);
    } else if (errorInfo) {
      renderChatError(bubble, errorInfo.error ?? errorInfo.code ?? 'error', errorInfo.message);
      updateNote('Ошибка запроса.');
    } else if (cancelled) {
      bubble.textNode.textContent = streamed || '(остановлено)';
      clear(bubble.meta);
      addBadge(bubble.meta, 'cancelled by user', 'warn');
      updateNote('Запрос остановлен.');
    } else {
      renderChatError(bubble, 'stream_incomplete', 'поток завершился без final/error');
      updateNote('Поток завершился без итогового события.');
    }
  } catch (error) {
    bubble.textNode.classList.remove('streaming');
    if (error.name === 'AbortError') {
      bubble.textNode.textContent = streamed || '(остановлено)';
      clear(bubble.meta);
      addBadge(bubble.meta, 'cancelled by user', 'warn');
      updateNote('Запрос остановлен.');
    } else {
      renderChatError(bubble, error.code ?? 'network_error', error.message);
      updateNote('Ошибка сети или gateway.');
    }
  } finally {
    state.streaming = false;
    state.chatAbort = null;
    applyRunAvailability();
  }
}

/* --------------------------- Saved t3/t4 results ----------------------- */

function renderSavedResults(summary) {
  const empty = $('saved-results-empty');
  const wrap = $('saved-results-table-wrap');
  const tbody = document.querySelector('#saved-results-table tbody');
  const reportLink = $('saved-report-link');
  const videoLink = $('saved-video-link');
  clear(tbody);
  if (!summary || !Array.isArray(summary.comparison) || summary.comparison.length === 0) {
    empty.hidden = false;
    wrap.hidden = true;
    reportLink.hidden = true;
    videoLink.hidden = true;
    return;
  }
  empty.hidden = true;
  wrap.hidden = false;

  for (const row of summary.comparison) {
    const tr = el('tr');
    if (row.scenario === 'hybrid') tr.classList.add('is-local');
    const savings = row.savings_status === 'available'
      ? `${fmtUsd(row.savings_usd)} · ${fmtPct(row.savings_pct)}`
      : 'n/a';
    const cells = [
      row.scenario,
      `${row.routes.local}/${row.n} · ${fmtPct(row.local_share_pct)}`,
      row.fallbacks > 0 ? `${row.fallbacks}/${row.fallback_success}` : '—',
      fmtUsd(row.cloud_cost_usd),
      savings,
      fmtBytes(row.device_retained_bytes),
      fmtBytes(row.cloud_egress_bytes),
      fmtInt(row.errors.request_errors),
    ];
    for (const value of cells) tr.append(el('td', '', value));
    tbody.append(tr);
  }

  const baseline = summary.baseline;
  const savings = summary.savings;
  const privacy = summary.privacy;
  const failed = baseline?.failed_ids?.length ? `, failed ${baseline.failed_ids.join(', ')}` : '';
  const parts = [
    `baseline ${fmtUsd(baseline?.cloud_cost_usd)} (${baseline?.successful_count ?? '—'} ok / ${baseline?.failed_count ?? '—'} failed${failed})`,
    savings?.status === 'available'
      ? `savings ${fmtUsd(savings.usd)} · ${fmtPct(savings.pct)} на тех же ${savings.n} попытках`
      : 'savings n/a',
    `privacy holdout ${privacy?.holdout ?? 4}, egress ${fmtBytes(privacy?.private_cloud_egress_bytes)}`,
    `derived ablation: ${summary.ablation?.available ? 'consistency@0.75 valid' : 'n/a'}`,
    'источник: reports/raw/*.json (без текстов)',
  ];
  $('saved-results-note').textContent = parts.join(' · ');

  const report = summary.artifacts?.report_exists;
  const video = summary.artifacts?.video_exists;
  reportLink.hidden = !report;
  videoLink.hidden = !video;
  if (report) reportLink.href = '/report';
  if (video) videoLink.href = '/video';
}

async function loadSavedResults() {
  try {
    const summary = await api('/saved-results.json');
    renderSavedResults(summary);
  } catch {
    renderSavedResults(null);
  }
}

/* ------------------------------- Runs ---------------------------------- */

function renderRunProgress(run) {
  if (!run) return;
  const total = run.progress?.total ?? 20;
  const completed = run.progress?.completed ?? run.records_count ?? 0;
  if (run.status === 'running') {
    $('run-progress').textContent = `готово ${completed}/${total} · сейчас ${run.progress?.current ?? '…'}`;
  } else {
    const statusLabel = {
      completed: 'завершён',
      cancelled: 'отменён',
      incomplete: 'неполный',
      failed: 'ошибка',
    }[run.status] ?? run.status;
    $('run-progress').textContent = `${statusLabel}: ${completed}/${total} · ${run.scenario} · τ=${run.threshold} · ${run.errors_count ?? 0} ошибок`;
  }
  $('run-note').textContent = run.status === 'running'
    ? 'Один активный run. Cancel останавливает после текущего вызова.'
    : run.status === 'cancelled'
      ? 'Run отменён; частичные записи сохранены в памяти. Это не полный n=20.'
      : '';
}

function attachToRun(runId) {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  const source = new EventSource(`/api/runs/${encodeURIComponent(runId)}/events`);
  state.eventSource = source;
  source.addEventListener('snapshot', (event) => {
    const run = JSON.parse(event.data);
    state.activeRun = run;
    renderRunProgress(run);
    applyRunAvailability();
  });
  source.addEventListener('progress', (event) => {
    const run = JSON.parse(event.data);
    state.activeRun = run;
    renderRunProgress(run);
  });
  source.addEventListener('done', (event) => {
    const run = JSON.parse(event.data);
    source.close();
    state.eventSource = null;
    state.activeRun = null;
    state.runId = run.id;
    state.lastRunId = run.id;
    renderRunProgress(run);
    applyRunAvailability();
    loadResults(run.id);
    refreshStatus();
  });
  source.onerror = () => {
    if (state.eventSource === source && source.readyState === EventSource.CLOSED) {
      state.eventSource = null;
      state.activeRun = null;
      applyRunAvailability();
    }
  };
}

async function startRun(scenario) {
  if (state.activeRun) return;
  try {
    $('run-note').textContent = 'Запускаю полный прогон…';
    const data = await api('/api/runs', {
      method: 'POST',
      body: JSON.stringify({ scenario }),
    });
    state.activeRun = data.run;
    state.activeRunScenario = scenario;
    state.runId = data.run.id;
    state.lastRunId = data.run.id;
    state.lastScenario = scenario;
    renderRunProgress(data.run);
    applyRunAvailability();
    attachToRun(data.run.id);
  } catch (error) {
    $('run-note').textContent = `Не удалось запустить: ${error.code ?? ''} ${error.message}`;
    state.activeRun = null;
    applyRunAvailability();
  }
}

async function cancelRun() {
  if (!state.runId) return;
  try {
    const data = await api(`/api/runs/${encodeURIComponent(state.runId)}/cancel`, { method: 'POST' });
    renderRunProgress(data.run);
    $('run-note').textContent = data.note ?? 'Cancel запрошен.';
  } catch (error) {
    $('run-note').textContent = `Cancel не удался: ${error.message}`;
  }
}

function aggregateCard(label, value) {
  const card = el('div', 'aggregate');
  card.append(el('div', 'label', label), el('div', 'value', value));
  return card;
}

function renderAggregates(aggregate) {
  const container = $('aggregates');
  clear(container);
  const empty = $('aggregates-empty');
  if (!aggregate || !aggregate.n) {
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  $('aggregate-n').textContent = `n=${aggregate.n}`;
  container.append(
    aggregateCard('local share', `${aggregate.local_share.count}/${aggregate.local_share.n} · ${fmtPct(aggregate.local_share.pct)}`),
    aggregateCard('cloud share', `${aggregate.cloud_share.count}/${aggregate.cloud_share.n} · ${fmtPct(aggregate.cloud_share.pct)}`),
    aggregateCard('fallbacks / success', `${aggregate.fallbacks} / ${aggregate.fallback_success}`),
    aggregateCard('degraded', fmtInt(aggregate.degraded)),
    aggregateCard('privacy blocks', fmtInt(aggregate.privacy_blocks)),
    aggregateCard('errors (local/cloud)', `${aggregate.errors.local} / ${aggregate.errors.cloud}`),
    aggregateCard('device-retained', fmtBytes(aggregate.data.device_retained_bytes)),
    aggregateCard('cloud egress', fmtBytes(aggregate.data.cloud_egress_bytes)),
    aggregateCard('cloud cost', fmtUsd(aggregate.cost.cloud_usd)),
    aggregateCard('latency local mean', fmtMs(aggregate.latency.local.mean_ms)),
    aggregateCard('latency cloud mean', fmtMs(aggregate.latency.cloud.mean_ms)),
    aggregateCard('estimated token attempts', fmtInt(aggregate.tokens.estimated_token_attempts)),
  );

  const baseline = aggregate.all_cloud_baseline;
  if (baseline?.status === 'available') {
    const failed = baseline.failed_ids?.length ? ` (${baseline.failed_ids.join(', ')})` : '';
    $('all-cloud-baseline').textContent =
      `${fmtUsd(baseline.cloud_cost_usd)} · ${baseline.measured_count ?? baseline.n_non_private} попыток · `
      + `${baseline.successful_count ?? '—'} ok / ${baseline.failed_count ?? '—'} failed${failed}`;
  } else {
    $('all-cloud-baseline').textContent = `недоступен: ${baseline?.reason ?? 'нет cloud-only прогона'}`;
  }
  const savings = aggregate.savings;
  const failedAttempts = savings?.hybrid_failed_attempt_ids?.length
    ? ` · failed attempt: ${savings.hybrid_failed_attempt_ids.join(', ')}`
    : '';
  $('savings').textContent = savings?.status === 'available'
    ? `${fmtUsd(savings.usd)} · ${fmtPct(savings.pct)} (n=${savings.n})${failedAttempts}`
    : `n/a: ${savings?.reason ?? 'baseline недоступен'}`;
  $('privacy-holdout').textContent = `${baseline?.privacy_holdout ?? 4} (не отправлялись)`;
}

function renderResultsTable(records) {
  const tbody = document.querySelector('#results-table tbody');
  clear(tbody);
  const empty = $('results-empty');
  const wrap = $('results-table-wrap');
  if (!records || records.length === 0) {
    empty.hidden = false;
    wrap.hidden = true;
    $('results-n').textContent = '';
    return;
  }
  empty.hidden = true;
  wrap.hidden = false;
  $('results-n').textContent = `n=${records.length}`;
  for (const record of records) {
    const row = el('tr');
    const routeClass = record.route === 'local' ? 'is-local' : record.route === 'cloud' ? 'is-cloud' : null;
    if (routeClass) row.classList.add(routeClass);
    if (record.degraded) row.classList.add('is-degraded');
    if (record.privacy?.private) row.classList.add('is-private');

    const local = (record.attempts ?? []).find((attempt) => attempt.provider === 'local');
    const cloud = (record.attempts ?? []).find((attempt) => attempt.provider === 'cloud');
    const quality = record.validator?.quality?.score;
    const tokens = [
      local ? `L${fmtInt((local.prompt_tokens ?? 0) + (local.completion_tokens ?? 0))}` : '',
      cloud ? `C${fmtInt((cloud.prompt_tokens ?? 0) + (cloud.completion_tokens ?? 0))}` : '',
    ].filter(Boolean).join(' ');
    const cells = [
      ['id', record.id],
      ['cat', CATEGORY_LABELS[record.category] ?? record.category ?? '—'],
      ['route', record.route],
      ['reason', record.reason],
      ['quality', fmtScore(quality)],
      ['local ms', fmtMs(local?.latency_ms)],
      ['cloud ms', fmtMs(cloud?.latency_ms)],
      ['tokens', tokens || '—'],
      ['cost', fmtUsd(record.total_cost_usd)],
      ['egress B', fmtBytes(record.cloud_egress_bytes)],
      ['device B', fmtBytes(record.device_retained_bytes)],
      ['degraded', record.degraded ? 'yes' : 'no'],
      ['privacy', record.privacy?.private ? (record.privacy.rules?.join(', ') || 'flag') : '—'],
    ];
    for (const [className, value] of cells) {
      const td = el('td', className, value);
      if (['local ms', 'cloud ms', 'cost', 'egress B', 'device B'].includes(className)) td.classList.add('num');
      row.append(td);
    }
    tbody.append(row);
  }
}

function ablationReason(reason) {
  const labels = {
    hybrid_run_missing: 'нет hybrid-прогона',
    hybrid_run_incomplete: 'hybrid-прогон не завершён',
    cloud_only_run_missing: 'нет завершённого cloud-only прогона',
    cloud_only_run_incomplete: 'cloud-only прогон неполный',
    cloud_measurements_missing: 'в cloud-only прогоне не хватает измеренных попыток',
    not_hybrid: 'ablation считается только для hybrid',
    no_completed_runs: 'нет завершённых прогонов',
  };
  return labels[reason] ?? reason ?? 'недоступно';
}

function renderAblation(ablation) {
  const empty = $('ablation-empty');
  const wrap = $('ablation-table-wrap');
  const tbody = document.querySelector('#ablation-table tbody');
  clear(tbody);
  if (!ablation || !ablation.available) {
    empty.hidden = false;
    empty.textContent = `Ablation недоступен: ${ablationReason(ablation?.reason)}.`;
    wrap.hidden = true;
    return;
  }
  empty.hidden = true;
  wrap.hidden = false;
  for (const row of ablation.rows) {
    const tr = el('tr');
    if (row.is_default) tr.classList.add('default-row');
    const cells = [
      row.threshold.toFixed(2),
      `${row.local_count}/${row.n} · ${fmtPct(row.local_share_pct)}`,
      fmtInt(row.fallbacks),
      row.degraded_local_ids?.length ? row.degraded_local_ids.join(', ') : '—',
      row.cloud_cost_usd === null ? 'n/a' : fmtUsd(row.cloud_cost_usd),
      row.savings_usd === null ? 'n/a' : `${fmtUsd(row.savings_usd)}${row.savings_pct !== null ? ` · ${fmtPct(row.savings_pct)}` : ''}`,
      fmtScore(row.mean_local_score),
      fmtScore(row.min_local_score),
    ];
    for (const value of cells) tr.append(el('td', '', value));
    tbody.append(tr);
  }
  const consistency = ablation.consistency;
  const defaultRow = ablation.default_row;
  const parts = ['derived_from_saved_measurements', 'без новых вызовов'];
  if (consistency?.valid) {
    parts.push('τ=0.75: derived = live hybrid');
    if (defaultRow?.degraded_local_ids?.length) {
      parts.push(`degraded local: ${defaultRow.degraded_local_ids.join(', ')}`);
    }
    parts.push(`privacy floor ${defaultRow?.privacy_floor ?? 4}`);
  } else {
    parts.push(`НЕСОГЛАСОВАНО на τ=0.75: ${consistency?.mismatched_ids?.join(', ') ?? '—'}`);
  }
  const row90 = ablation.rows?.find((row) => row.threshold === 0.9);
  if (row90?.mismatch_ids_vs_live?.length) {
    parts.push(`τ=0.90 mismatch vs live: ${row90.mismatch_ids_vs_live.join(', ')} (counterfactual, not invalid)`);
  }
  $('ablation-note').textContent = parts.join(' · ');
}

async function fetchAblation(runId) {
  if (!runId) return;
  try {
    const ablation = await api(`/api/runs/${encodeURIComponent(runId)}/ablation`);
    renderAblation(ablation);
  } catch (error) {
    renderAblation({ available: false, reason: error.code ?? 'error' });
  }
}

async function loadResults(runId, knownRun = null) {
  if (!runId) return;
  try {
    const data = await api(`/api/runs/${encodeURIComponent(runId)}/results`);
    state.latestResults = data;
    state.lastRunId = runId;
    state.lastScenario = data.run?.scenario ?? null;
    if (knownRun) renderRunProgress(knownRun);
    else renderRunProgress(data.run);
    renderAggregates(data.aggregate);
    renderResultsTable(data.records);
    const jsonLink = $('export-json');
    const csvLink = $('export-csv');
    jsonLink.href = `/api/runs/${encodeURIComponent(runId)}/export?format=json`;
    csvLink.href = `/api/runs/${encodeURIComponent(runId)}/export?format=csv`;
    jsonLink.hidden = false;
    csvLink.hidden = false;
    if (data.run?.scenario === 'hybrid') {
      await fetchAblation(runId);
    } else {
      renderAblation({ available: false, reason: 'not_hybrid' });
    }
  } catch (error) {
    $('run-note').textContent = `Не удалось загрузить результаты: ${error.message}`;
  }
}

async function loadLatest() {
  try {
    const latest = await api('/api/results/latest');
    await loadResults(latest.run.id, latest.run);
  } catch (error) {
    if (error.status === 404) {
      renderAggregates(null);
      renderResultsTable([]);
      renderAblation({ available: false, reason: 'no_completed_runs' });
      return;
    }
    $('run-note').textContent = `Не удалось загрузить последний прогон: ${error.message}`;
  }
}

/* ------------------------------ Wiring --------------------------------- */

function wire() {
  $('chat-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void sendMessage();
  });
  $('chat-input').addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void sendMessage();
    }
  });
  $('stop-button').addEventListener('click', () => {
    if (state.chatAbort) state.chatAbort.abort();
  });
  for (const button of document.querySelectorAll('.run-button')) {
    button.addEventListener('click', () => void startRun(button.dataset.scenario));
  }
  $('run-cancel').addEventListener('click', () => void cancelRun());
  $('refresh-status').addEventListener('click', () => void refreshStatus());
  $('ablation-refresh').addEventListener('click', () => {
    if (state.lastScenario === 'hybrid' && state.lastRunId) {
      void fetchAblation(state.lastRunId);
    } else {
      renderAblation({ available: false, reason: 'hybrid_run_missing' });
    }
  });
}

async function boot() {
  wire();
  await refreshStatus();
  await loadSavedResults();
  await loadLatest();
  setInterval(() => {
    void refreshStatus();
  }, 30000);
}

void boot();
