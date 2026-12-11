/**
 * Day 28 minimal — browser controller: ordinary chat + RAG side panel.
 *
 * No framework, no build step, no result constants. Data comes only from the
 * gateway (`GET /results`, `GET /status`, SSE `/events`, POST run endpoints).
 * The results dialog is rendered from the additive `answers` block; updates
 * refresh only `#results-content` and never touch the chat state.
 */

import { renderEmptyState, renderProvenance, renderResults } from './table-render.js';

const API = '/day28-minimal/api';
const POLL_MS = 1000;
const DEBOUNCE_MS = 250;
const STATUS_EVERY_POLLS = 5;

const state = {
  model: null,
  answers: null,
  resultsKey: null,
  resultsSeq: 0,
  resultsDebounce: null,
  resultsOpen: false,
  resultsFresh: false,
  dialogFallback: false,
  status: null,
  scenarios: null,
  cloudGate: null,
  agentState: null,
  agentModel: null,
  runActive: false,
  runId: null,
  scenario: null,
  runStartedAt: null,
  lastRunError: null,
  progress: { active: false, phase: 'idle', completed: 0, total: 0, currentItemId: null },
  chatRunning: false,
  assistantEl: null,
  assistantText: '',
  ragChat: false,
  ragAbort: null,
  ragTimer: null,
  ragStartedAt: null,
  ragDraft: false,
  ragPrefillTokens: null,
  sseConnected: false,
  polling: null,
  pollTick: 0,
};

const $ = (id) => document.getElementById(id);
const dom = {};

/* ------------------------------------------------------------------ */
/* bootstrap                                                           */
/* ------------------------------------------------------------------ */

function cacheDom() {
  for (const id of [
    'panel-toggle', 'panel', 'panel-close', 'model-line',
    'messages', 'chat-form', 'chat-input', 'chat-send', 'chat-cancel', 'rag-toggle',
    'scenario-cloud', 'cancel-run', 'clear-live', 'run-progress', 'progress-fill',
    'progress-text', 'panel-error', 'open-results',
    'results-dialog', 'results-provenance', 'results-content', 'results-close',
  ]) {
    dom[id] = $(id);
  }
}

function init() {
  cacheDom();
  bindEvents();
  setPanelLine();
  updateRagToggle();
  updateRunControls();
  updateCloudUi();
  updateFresh();
  void initData();
  connectEvents();
  setInterval(() => {
    if (!state.polling && !document.hidden) void refreshStatus(false);
  }, 30_000);
}

async function initData() {
  await refreshStatus();
  await refreshScenarios();
  await refreshResults({ reason: 'initial' });
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

async function request(path, { method = 'GET', body, timeoutMs = 20_000, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abort = () => controller.abort();
  if (signal) signal.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
    }
    return { response, data };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', abort);
  }
}

function errorInfo(data, response) {
  const status = response?.status ?? 0;
  let code = '';
  let message = '';
  if (data && typeof data.error === 'object' && data.error !== null) {
    code = data.error.code ?? data.error.error ?? '';
    message = data.error.message ?? '';
  } else if (typeof data?.error === 'string') {
    code = data.error;
    message = data.message ?? '';
  } else if (data?.code || data?.message) {
    code = data.code ?? '';
    message = data.message ?? '';
  }
  if (!code) code = status ? `http_${status}` : 'network_error';
  if (!message) {
    if (status === 403) message = 'forbidden';
    else if (status === 409) message = 'conflict';
    else if (status === 503) message = 'service unavailable';
    else message = response?.statusText ?? '';
  }
  return { status, code, message: humanError(code, message, status) };
}

function humanError(code, message, status) {
  const known = {
    cloud_not_permitted: 'cloud gate закрыт: нужен DAY28_ALLOW_CLOUD=1',
    cloud_unavailable: 'cloud адаптер/credentials недоступны',
    run_active: 'уже есть активный run — дождитесь завершения или отмените его',
    smoke_active: 'уже есть активный smoke — дождитесь его завершения',
    run_not_found: 'run не найден в текущем процессе',
    loopback_only: 'gateway принимает только loopback-запросы',
    scenario_invalid: 'неизвестный сценарий',
    run_terminal: 'run уже завершён',
    config_invalid: 'некорректная конфигурация',
    import_unavailable: 'источник импорта Day 28 недоступен',
    import_invalid: 'источник импорта Day 28 повреждён',
    not_found: 'endpoint не найден',
  };
  if (known[code]) return known[code];
  if (status === 403) return 'доступ запрещён (cloud gate)';
  if (status === 409) return 'конфликт: уже есть активный run';
  if (status === 503) return 'сервис недоступен';
  return message || code;
}

/* ------------------------------------------------------------------ */
/* panel state line / cloud gate                                       */
/* ------------------------------------------------------------------ */

function gateOpen(value) {
  if (value === true) return true;
  if (value === false) return false;
  if (typeof value === 'string') {
    const v = value.toLowerCase();
    if (['open', 'allowed', 'permitted', 'enabled', '1', 'true', 'ok'].includes(v)) return true;
    if (['closed', 'denied', 'disabled', '0', 'false'].includes(v)) return false;
  }
  if (value && typeof value === 'object') {
    return gateOpen(value.open ?? value.allowed ?? value.permitted ?? value.enabled ?? value.available ?? value.state ?? value.gate);
  }
  return null;
}

function readCloudGate(status, scenarios) {
  const fromStatus = gateOpen(
    status?.cloud?.gate
    ?? status?.cloud?.gateOpen
    ?? status?.cloud?.allowed
    ?? status?.cloud?.permitted
    ?? status?.cloud?.enabled
    ?? status?.cloud
    ?? status?.cloudGate
    ?? status?.cloud_gate
    ?? status?.gates?.cloud,
  );
  if (fromStatus !== null) return fromStatus;
  const cloud = normalizeScenarios(scenarios).find((entry) => entry.id === 'cloud');
  if (cloud) {
    const value = gateOpen(cloud.available ?? cloud.enabled ?? cloud.gate ?? cloud.permitted);
    if (value !== null) return value;
  }
  return null;
}

function setPanelLine() {
  const el = dom['model-line'];
  if (!el) return;
  const status = state.status;
  const model = status?.rag?.model
    ?? status?.agent?.model
    ?? state.agentModel
    ?? '—';
  const agentState = state.agentState
    ?? status?.agent?.state
    ?? (status ? 'ready' : 'connecting…');
  const gate = state.cloudGate === true ? 'open' : state.cloudGate === false ? 'gated' : 'unknown';
  el.textContent = `${model} · ${agentState} · cloud: ${gate}`;

  const details = [];
  if (status?.port) details.push(`port ${status.port}`);
  const java = status?.rag?.java;
  if (java && typeof java === 'object') details.push(`java ${java.state ?? java.status ?? '—'}`);
  else if (java) details.push(`java ${java}`);
  const ollama = status?.rag?.ollama;
  if (ollama && typeof ollama === 'object') details.push(`ollama ${ollama.state ?? ollama.ready ?? '—'}`);
  else if (ollama) details.push(`ollama ${ollama}`);
  if (status?.import?.state) details.push(`import ${status.import.state}`);
  el.title = details.length > 0 ? details.join(' · ') : 'Local RAG';
}

function updateCloudUi() {
  const button = dom['scenario-cloud'];
  if (!button) return;
  const scenario = findScenario('cloud');
  const unavailable = scenario && (scenario.available === false || scenario.enabled === false || scenario.disabled === true);
  button.title = state.cloudGate === true
    ? (unavailable ? (scenario.reason ?? 'cloud scenario недоступен') : 'Запустить cloud baseline')
    : 'Cloud gate закрыт: нужен DAY28_ALLOW_CLOUD=1; imported cloud — исторический baseline';
  setPanelLine();
}

/* ------------------------------------------------------------------ */
/* status / scenarios                                                  */
/* ------------------------------------------------------------------ */

async function refreshStatus(showFailure = true) {
  try {
    const { response, data } = await request(`${API}/status`, { timeoutMs: 8000 });
    if (!response.ok) {
      if (showFailure) {
        const info = errorInfo(data, response);
        showPanelError(info.code, info.message);
      }
      return;
    }
    state.status = data;
    state.cloudGate = readCloudGate(data, state.scenarios) ?? state.cloudGate;
    setPanelLine();
    updateCloudUi();
    updateRunControls();
  } catch (error) {
    if (showFailure) {
      showPanelError('status_unavailable', `GET /status недоступен: ${String(error.message ?? error)}`);
    }
  }
}

function normalizeScenarios(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.scenarios)) return data.scenarios;
  if (data?.scenarios && typeof data.scenarios === 'object') {
    return Object.entries(data.scenarios).map(([id, value]) => ({ id, ...(value ?? {}) }));
  }
  if (data && typeof data === 'object') {
    const keys = ['local-control', 'local-traps', 'cloud', 'context-variants'];
    if (keys.some((key) => key in data)) {
      return keys.filter((key) => key in data).map((id) => ({ id, ...(data[id] ?? {}) }));
    }
  }
  return [];
}

function findScenario(id) {
  return normalizeScenarios(state.scenarios).find((entry) => (entry.id ?? entry.scenario ?? entry.name) === id);
}

async function refreshScenarios() {
  try {
    const { response, data } = await request(`${API}/scenarios`, { timeoutMs: 8000 });
    if (!response.ok) return;
    state.scenarios = data;
    state.cloudGate = readCloudGate(state.status, data) ?? state.cloudGate;
    updateCloudUi();
    updateRunControls();
  } catch {
    /* status gate remains the source */
  }
}

/* ------------------------------------------------------------------ */
/* results model / dialog                                              */
/* ------------------------------------------------------------------ */

async function refreshResults({ reason = 'manual' } = {}) {
  const seq = ++state.resultsSeq;
  try {
    // The canonical comparison table is the imported Day 28 benchmark. Live
    // scenario runs stay visible in the chat and progress lanes; a transient
    // live run must not replace the measured 10+5 table with n/a local rows.
    const view = state.status?.import?.imported === true ? 'imported' : 'auto';
    const { response, data } = await request(`${API}/results?view=${view}`, { timeoutMs: 20_000 });
    if (seq !== state.resultsSeq) return;
    if (!response.ok) {
      if (reason !== 'polling') {
        const info = errorInfo(data, response);
        showPanelError(info.code, info.message);
      }
      return;
    }
    applyResultsModel(data);
    if (reason === 'initial') updateRunControls();
  } catch (error) {
    if (seq !== state.resultsSeq) return;
    if (reason !== 'polling') {
      showPanelError('results_unavailable', `GET /results недоступен: ${String(error.message ?? error)}`);
    }
  }
}

function applyResultsModel(data) {
  const key = data?.answers ? JSON.stringify(data.answers) : '';
  const first = state.resultsKey === null;
  const changed = !first && key !== state.resultsKey;

  state.model = data;
  state.answers = data?.answers ?? null;
  state.resultsKey = key;

  updateDialogMeta();
  if (state.resultsOpen) {
    renderResultsContent();
  } else if (changed) {
    state.resultsFresh = true;
    updateFresh();
  }
  // A just-started run may not be visible in /results yet; do not let an idle
  // imported progress snapshot cancel the local run state. Also keep the last
  // terminal label (`готово`/`отменено`/`ошибка`) instead of reverting to idle.
  const remote = data?.progress;
  const terminal = ['completed', 'cancelled', 'failed', 'error'].includes(state.progress.phase);
  const staleIdle = state.runActive && remote && remote.active === false && remote.phase === 'idle';
  const keepTerminal = terminal && remote && remote.active === false && remote.phase === 'idle';
  if (!staleIdle && !keepTerminal) updateProgress(remote);
}

function updateDialogMeta() {
  const dialog = dom['results-dialog'];
  if (dialog) dialog.dataset.imported = isImported() ? 'true' : 'false';
  const provenance = dom['results-provenance'];
  if (provenance) provenance.textContent = renderProvenance(state.model);
}

function isImported() {
  if (!state.model) return false;
  if (state.model.imported === true) return true;
  if (state.model.view === 'imported') return true;
  return String(state.model.provenance?.kind ?? '').startsWith('imported');
}

function renderResultsContent() {
  const content = dom['results-content'];
  if (!content) return;
  const dialog = dom['results-dialog'];
  const scrollTop = dialog?.scrollTop ?? 0;

  if (state.model?.answers) {
    content.innerHTML = renderResults(state.model, { server: false });
  } else if (!content.innerHTML.includes('data-rendered="server"')) {
    // Keep the server-rendered dialog content if /results is still in flight.
    content.innerHTML = renderEmptyState('Загрузка результатов…', { id: 'results-loading' });
  }

  if (dialog) dialog.scrollTop = scrollTop;
}

function updateFresh() {
  const button = dom['open-results'];
  if (!button) return;
  button.dataset.fresh = state.resultsFresh ? 'true' : 'false';
}

function openResults() {
  const dialog = dom['results-dialog'];
  if (!dialog) return;
  state.resultsOpen = true;
  state.resultsFresh = false;
  updateFresh();
  renderResultsContent();
  document.body.classList.add('dialog-open');

  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
    state.dialogFallback = false;
  } else {
    dialog.setAttribute('open', '');
    dialog.classList.add('is-open');
    state.dialogFallback = true;
    document.addEventListener('keydown', focusTrapKeydown);
  }
  dom['results-close']?.focus?.();
}

function closeResults() {
  const dialog = dom['results-dialog'];
  if (!dialog) return;
  state.resultsOpen = false;
  if (typeof dialog.close === 'function' && dialog.open) {
    dialog.close();
  } else {
    dialog.removeAttribute('open');
    dialog.classList.remove('is-open');
  }
  document.body.classList.remove('dialog-open');
  document.removeEventListener('keydown', focusTrapKeydown);
  dom['open-results']?.focus?.();
}

function focusTrapKeydown(event) {
  const dialog = dom['results-dialog'];
  if (!dialog) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeResults();
    return;
  }
  if (event.key !== 'Tab') return;
  const focusables = [...dialog.querySelectorAll('button, [href], input, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((element) => !element.disabled);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus?.();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus?.();
  }
}

/* ------------------------------------------------------------------ */
/* progress / run controls                                             */
/* ------------------------------------------------------------------ */

function elapsedLabel() {
  if (!state.runStartedAt) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - state.runStartedAt) / 1000));
  const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  return ` · ${mm}:${ss}`;
}

function updateProgress(progress) {
  if (progress && typeof progress === 'object') {
    state.progress = { ...state.progress, ...progress };
    if (progress.runId) state.runId = progress.runId;
    if (progress.scenario) state.scenario = progress.scenario;
    if (progress.active === true) state.runActive = true;
    if (progress.active === false || ['completed', 'cancelled', 'failed', 'error', 'idle'].includes(progress.phase)) {
      state.runActive = false;
    }
    if (progress.active === true && !state.runStartedAt) state.runStartedAt = Date.now();
  }
  renderProgress();
}

function applyProgressEvent(data) {
  if (!data || typeof data !== 'object') return;
  const merged = {
    ...state.progress,
    ...data,
    completed: data.completed ?? data.completedItems ?? state.progress.completed,
    total: data.total ?? data.totalItems ?? state.progress.total,
    currentItemId: data.currentItemId ?? state.progress.currentItemId,
  };
  if (data.phase === 'running' || data.phase === 'starting') merged.active = true;
  if (['completed', 'cancelled', 'failed', 'error', 'idle'].includes(data.phase)) merged.active = false;
  state.progress = merged;
  if (data.runId) state.runId = data.runId;
  if (data.scenario) state.scenario = data.scenario;
  if (data.phase === 'starting' || data.phase === 'running') {
    state.runActive = true;
    if (!state.runStartedAt) state.runStartedAt = Date.now();
  }
  if (['completed', 'cancelled', 'failed', 'error'].includes(data.phase)) {
    state.runActive = false;
    if (data.errorCode) state.lastRunError = data.errorCode;
  }
  renderProgress();
}

function renderProgress() {
  const progress = state.progress ?? {};
  const active = progress.active === true;
  const completed = Number(progress.completed ?? 0);
  const total = Number(progress.total ?? 0);
  const percent = total > 0 ? Math.max(0, Math.min(100, (completed / total) * 100)) : active ? 8 : 0;

  if (dom['run-progress']) dom['run-progress'].dataset.active = active ? 'true' : 'false';
  if (dom['progress-fill']) dom['progress-fill'].style.width = `${percent.toFixed(1)}%`;
  if (dom['progress-text']) {
    let text = 'idle';
    if (active) {
      const current = progress.currentItemId ? ` · сейчас ${progress.currentItemId}` : '';
      text = `run ${progress.scenario ?? state.scenario ?? '—'} · готово ${completed}/${total}${current}${elapsedLabel()}`;
      if (completed === 0 && current) text += ' · ответ может идти 1–5 мин на CPU';
    } else if (progress.phase === 'completed') {
      text = `готово · ${completed}/${total}`;
    } else if (progress.phase === 'cancelled') {
      text = `отменено · ${completed}/${total}`;
    } else if (progress.phase === 'failed' || progress.phase === 'error') {
      text = `ошибка · ${state.lastRunError ?? progress.errorCode ?? progress.phase}`;
    }
    dom['progress-text'].textContent = text;
  }
  updateRunControls();
}

function updateRunControls() {
  const active = state.runActive;
  for (const button of document.querySelectorAll('[data-scenario]')) {
    const scenario = button.dataset.scenario;
    const entry = findScenario(scenario);
    const unavailable = entry && (entry.available === false || entry.enabled === false || entry.disabled === true);
    if (scenario === 'cloud') {
      button.disabled = state.cloudGate !== true || Boolean(unavailable) || active;
    } else {
      button.disabled = Boolean(unavailable) || active;
    }
  }
  if (dom['cancel-run']) dom['cancel-run'].disabled = !(active && state.runId);
  if (dom['clear-live']) dom['clear-live'].disabled = active;
  if (dom['chat-send']) dom['chat-send'].disabled = state.chatRunning;
  if (dom['chat-cancel']) dom['chat-cancel'].disabled = !state.chatRunning;
}

/* ------------------------------------------------------------------ */
/* actions                                                             */
/* ------------------------------------------------------------------ */

function isMobileNav() {
  return Boolean(window.matchMedia?.('(max-width: 900px)')?.matches);
}

function openPanelDrawer() {
  if (dom.panel) dom.panel.dataset.open = 'true';
  dom['panel-toggle']?.setAttribute('aria-expanded', 'true');
  if (isMobileNav()) dom['panel-close']?.focus?.();
}

function closePanelDrawer({ restoreFocus = true } = {}) {
  if (dom.panel) dom.panel.dataset.open = 'false';
  dom['panel-toggle']?.setAttribute('aria-expanded', 'false');
  if (restoreFocus && isMobileNav()) dom['panel-toggle']?.focus?.();
}

async function startScenario(scenario) {
  if (state.runActive) {
    showPanelError('run_active', humanError('run_active'));
    return;
  }
  if (scenario === 'cloud' && state.cloudGate !== true) {
    showPanelError('cloud_not_permitted', humanError('cloud_not_permitted'));
    return;
  }
  try {
    const { response, data } = await request(`${API}/runs`, {
      method: 'POST',
      body: { scenario },
      timeoutMs: 15_000,
    });
    if (!response.ok) {
      const info = errorInfo(data, response);
      showPanelError(info.code, info.message);
      return;
    }
    clearPanelError();
    closePanelDrawer();
    state.runActive = true;
    state.runId = data.runId ?? null;
    state.scenario = data.scenario ?? scenario;
    state.runStartedAt = Date.now();
    state.lastRunError = null;
    state.progress = {
      active: true,
      phase: 'starting',
      runId: state.runId,
      scenario: state.scenario,
      completed: 0,
      total: data.totalItems ?? 0,
      currentItemId: null,
    };
    renderProgress();
    await refreshResults({ reason: 'run-start' });
  } catch (error) {
    showPanelError('run_request_failed', `POST /runs: ${String(error.message ?? error)}`);
  }
}

async function cancelRun() {
  const runId = state.runId ?? state.model?.progress?.runId;
  if (!runId) {
    showPanelError('run_not_found', humanError('run_not_found'));
    return;
  }
  try {
    const { response, data } = await request(`${API}/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      body: {},
      timeoutMs: 10_000,
    });
    if (!response.ok) {
      const info = errorInfo(data, response);
      showPanelError(info.code, info.message);
      return;
    }
    clearPanelError();
    await refreshResults({ reason: 'cancel' });
    await refreshStatus(false);
  } catch (error) {
    showPanelError('cancel_failed', String(error.message ?? error));
  }
}

async function clearLive() {
  try {
    const { response, data } = await request(`${API}/clear`, { method: 'POST', body: {}, timeoutMs: 10_000 });
    if (!response.ok) {
      const info = errorInfo(data, response);
      showPanelError(info.code, info.message);
      return;
    }
    clearPanelError();
    state.runActive = false;
    state.runId = null;
    state.runStartedAt = null;
    state.lastRunError = null;
    state.progress = { active: false, phase: 'idle', completed: 0, total: 0, currentItemId: null };
    renderProgress();
    await refreshResults({ reason: 'clear' });
    await refreshStatus(false);
  } catch (error) {
    showPanelError('clear_failed', String(error.message ?? error));
  }
}

async function importBaseline() {
  try {
    const { response, data } = await request(`${API}/import`, {
      method: 'POST',
      body: { force: true },
      timeoutMs: 30_000,
    });
    if (!response.ok) {
      const info = errorInfo(data, response);
      showPanelError(info.code, info.message);
      return;
    }
    clearPanelError();
    await refreshStatus(false);
    await refreshResults({ reason: 'import' });
  } catch (error) {
    showPanelError('import_failed', String(error.message ?? error));
  }
}

function showPanelError(code, message) {
  const el = dom['panel-error'];
  if (!el) return;
  el.textContent = `${code ?? 'error'}: ${message ?? ''}`;
  el.hidden = false;
}

function clearPanelError() {
  const el = dom['panel-error'];
  if (!el) return;
  el.textContent = '';
  el.hidden = true;
}

/* ------------------------------------------------------------------ */
/* chat                                                                */
/* ------------------------------------------------------------------ */

function addMessage(kind, text) {
  if (!dom.messages) return null;
  const el = document.createElement('div');
  el.className = `msg ${kind}`;
  el.textContent = text;
  dom.messages.appendChild(el);
  dom.messages.scrollTop = dom.messages.scrollHeight;
  return el;
}

function scenarioAnswerText(detail) {
  if (!detail) return 'Ответ недоступен в текущем процессе.';
  if (detail.errorCode) return `Ошибка ${detail.errorCode}. Генерация не завершилась корректным ответом.`;
  const parts = [];
  if (detail.answer) parts.push(detail.answer);
  if (detail.clarification) parts.push(`Уточнение: ${detail.clarification}`);
  const sources = Array.isArray(detail.sources) ? detail.sources : [];
  if (sources.length > 0) {
    parts.push(`Источники:\n${sources.map((source, index) => {
      const file = source.file ?? source.source ?? '—';
      const section = source.section ? ` · ${source.section}` : '';
      const chunk = source.chunk_id ? ` (${source.chunk_id})` : '';
      return `${index + 1}. ${file}${section}${chunk}`;
    }).join('\n')}`);
  }
  return parts.join('\n\n') || 'Ответ не содержит текста.';
}

async function completeScenarioItem(data) {
  const el = [...(dom.messages?.querySelectorAll('[data-scenario-item]') ?? [])]
    .find((entry) => entry.dataset.scenarioItem === data.itemId);
  if (!el) return;
  el.classList.remove('partial');
  el.dataset.state = 'loading-detail';
  try {
    const runId = data.runId ?? state.runId;
    const { response, data: detail } = await request(
      `${API}/runs/${encodeURIComponent(runId)}/item/${encodeURIComponent(data.itemId)}`,
      { timeoutMs: 10_000 },
    );
    if (!response.ok) {
      el.textContent = `Ответ ${data.itemId}: ${errorInfo(detail, response).message}`;
      el.dataset.state = 'error';
      return;
    }
    el.textContent = scenarioAnswerText(detail);
    el.dataset.state = detail.status ?? 'done';
  } catch (error) {
    el.textContent = `Ответ ${data.itemId}: ${String(error.message ?? error)}`;
    el.dataset.state = 'error';
  }
}

function startScenarioItem(data) {
  const ordinal = `${(data.completed ?? 0) + 1}/${data.total ?? '—'}`;
  addMessage('system', `Сценарий ${data.scenario} · ${data.questionId} · ${ordinal}`);
  addMessage('user', data.question ?? data.questionId ?? '—');
  const pending = addMessage(
    'assistant partial',
    `Генерация ${data.questionId}… Локальная модель на CPU может отвечать 1–5 минут.`,
  );
  if (pending) {
    pending.dataset.scenarioItem = data.itemId;
    pending.dataset.state = 'running';
  }
}

function cancelScenarioItems() {
  for (const el of dom.messages?.querySelectorAll('[data-scenario-item][data-state="running"]') ?? []) {
    el.classList.remove('partial');
    el.dataset.state = 'cancelled';
    el.textContent = 'Генерация отменена до завершения ответа.';
  }
}

function setChatRunning(running) {
  state.chatRunning = running;
  updateRunControls();
}

function ensureAssistant() {
  if (state.assistantEl) return state.assistantEl;
  state.assistantEl = addMessage('assistant partial', '');
  state.assistantText = '';
  return state.assistantEl;
}

function applyDelta(text) {
  if (!text) return;
  const el = ensureAssistant();
  state.assistantText = `${state.assistantText ?? ''}${text}`;
  el.textContent = state.assistantText;
  if (dom.messages) dom.messages.scrollTop = dom.messages.scrollHeight;
}

function settleAssistant(finalText) {
  if (!state.assistantEl) return;
  if (typeof finalText === 'string' && finalText.length > 0) state.assistantText = finalText;
  state.assistantEl.textContent = state.assistantText ?? '';
  state.assistantEl.classList.remove('partial');
  state.assistantEl = null;
  state.assistantText = '';
}

function updateRagToggle() {
  const button = dom['rag-toggle'];
  if (!button) return;
  button.setAttribute('aria-pressed', state.ragChat ? 'true' : 'false');
  button.textContent = state.ragChat ? 'RAG: on' : 'RAG: off';
  button.title = state.ragChat
    ? 'RAG включён: вопрос идёт в retrieval + strict local answer'
    : 'RAG выключен: обычный чат без retrieval';
}

function ragChatText(data) {
  const parts = [];
  if (data?.status === 'error') {
    return `RAG · ошибка ${data.errorCode ?? 'llm_error'}`;
  }
  const answer = typeof data?.answer === 'string' && data.answer.trim().length > 0
    ? data.answer
    : 'Не знаю.';
  parts.push(`RAG · ${answer}`);
  if (data?.clarification) parts.push(`Уточнение: ${data.clarification}`);
  const sources = Array.isArray(data?.sources) ? data.sources : [];
  if (sources.length > 0) {
    parts.push(`Источники:\n${sources.map((source, index) => {
      const file = source.file ?? source.source ?? '—';
      const section = source.section ? ` · ${source.section}` : '';
      return `${index + 1}. ${file}${section}`;
    }).join('\n')}`);
  }
  const quotes = Array.isArray(data?.quotes) ? data.quotes : [];
  if (quotes.length > 0) {
    parts.push(`Цитаты:\n${quotes.slice(0, 3).map((quote) => {
      const text = String(quote.quote ?? '').replace(/\s+/g, ' ').trim();
      return `— ${text.length > 220 ? `${text.slice(0, 217)}…` : text}`;
    }).join('\n')}`);
  }
  if (Number.isFinite(data?.durationMs)) {
    parts.push(`⏱ ${(data.durationMs / 1000).toFixed(1)} с`);
  }
  return parts.join('\n\n');
}

function parseSseBlock(block) {
  let event = 'message';
  const dataLines = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return null;
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) };
  } catch {
    return null;
  }
}

function ragPhaseText(seconds, tokens = state.ragPrefillTokens) {
  return tokens
    ? `RAG · prefill ≈${tokens} токенов… ${seconds} с`
    : `RAG · retrieval + prefill… ${seconds} с`;
}

async function sendRagChat(text) {
  addMessage('user', text);
  setChatRunning(true);
  const pending = addMessage('assistant partial', ragPhaseText(0));
  state.ragStartedAt = Date.now();
  state.ragDraft = false;
  state.ragPrefillTokens = null;
  state.ragAbort = new AbortController();
  state.ragTimer = setInterval(() => {
    if (!pending || state.ragDraft) return;
    const seconds = Math.max(0, Math.round((Date.now() - state.ragStartedAt) / 1000));
    pending.textContent = ragPhaseText(seconds, state.ragPrefillTokens);
  }, 1000);
  let draft = '';
  let final = null;
  let streamError = null;
  try {
    const response = await fetch(`${API}/rag/ask/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: state.ragAbort.signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      const info = errorInfo(data, response);
      if (pending) {
        pending.classList.remove('partial');
        pending.textContent = `RAG · ${info.code}: ${info.message}`;
      }
      return;
    }
    if (!response.body) throw new Error('stream body отсутствует');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const parsed = parseSseBlock(block);
        if (parsed?.event === 'prefill') {
          state.ragPrefillTokens = Number(parsed.data?.tokens) || null;
          if (pending) pending.textContent = ragPhaseText(0, state.ragPrefillTokens);
        } else if (parsed?.event === 'draft-reset') {
          draft = '';
          state.ragDraft = false;
          if (pending) pending.textContent = ragPhaseText(0);
        } else if (parsed?.event === 'draft') {
          draft += String(parsed.data?.text ?? '');
          state.ragDraft = true;
          if (pending) {
            const preview = draft.length > 4000 ? `…${draft.slice(-4000)}` : draft;
            pending.textContent = `RAG · черновик (не проверено)\n\n${preview}`;
          }
        } else if (parsed?.event === 'final') {
          final = parsed.data;
        } else if (parsed?.event === 'error') {
          streamError = new Error(`${parsed.data?.code ?? 'stream_error'}: ${parsed.data?.message ?? ''}`);
        }
        boundary = buffer.indexOf('\n\n');
      }
      if (dom.messages) dom.messages.scrollTop = dom.messages.scrollHeight;
    }
    if (streamError) throw streamError;
    if (!final) throw new Error('поток завершился без финального ответа');
    if (pending) {
      pending.classList.remove('partial');
      pending.textContent = ragChatText(final);
    }
  } catch (error) {
    if (pending) {
      pending.classList.remove('partial');
      pending.textContent = error?.name === 'AbortError'
        ? 'RAG · ожидание остановлено на клиенте; сервер может ещё завершать генерацию.'
        : `RAG · ${String(error.message ?? error)}`;
    }
  } finally {
    if (state.ragTimer) clearInterval(state.ragTimer);
    state.ragTimer = null;
    state.ragAbort = null;
    state.ragStartedAt = null;
    state.ragDraft = false;
    state.ragPrefillTokens = null;
    setChatRunning(false);
    if (dom.messages) dom.messages.scrollTop = dom.messages.scrollHeight;
  }
}

async function sendChat() {
  const text = dom['chat-input']?.value.trim();
  if (!text || state.chatRunning) return;
  if (dom['chat-input']) dom['chat-input'].value = '';
  if (state.ragChat) {
    await sendRagChat(text);
    return;
  }
  addMessage('user', text);
  try {
    const { response, data } = await request('/agent/chat', {
      method: 'POST',
      body: { text },
      timeoutMs: 15_000,
    });
    if (!response.ok) {
      const info = errorInfo(data, response);
      addMessage('error', `${info.code}: ${info.message}`);
      return;
    }
    setChatRunning(true);
    state.assistantEl = null;
    state.assistantText = '';
  } catch (error) {
    addMessage('error', `network: ${String(error.message ?? error)}`);
  }
}

async function cancelChat() {
  if (state.ragAbort) {
    state.ragAbort.abort();
    return;
  }
  try {
    await request('/agent/cancel', { method: 'POST', body: {}, timeoutMs: 8000 });
  } catch (error) {
    addMessage('error', `cancel: ${String(error.message ?? error)}`);
  }
}

/* ------------------------------------------------------------------ */
/* SSE + polling fallback                                              */
/* ------------------------------------------------------------------ */

const EVENT_NAMES = [
  'hello', 'run-start', 'item-start', 'item', 'progress', 'run-complete', 'run-cancelled', 'import', 'error',
  'state', 'delta', 'done', 'cancelled', 'failure', 'ready', 'phase', 'agent-state', 'turn',
];

function connectEvents() {
  if (typeof EventSource === 'undefined') {
    startPolling('no EventSource');
    return;
  }
  const source = new EventSource('/events');
  state.eventSource = source;
  source.onopen = () => {
    state.sseConnected = true;
    stopPolling();
  };
  source.onerror = () => {
    state.sseConnected = false;
    startPolling('SSE error');
  };
  for (const name of EVENT_NAMES) {
    source.addEventListener(name, (event) => onEvent(name, event));
  }
}

function onEvent(name, event) {
  let data = {};
  try { data = JSON.parse(event.data); } catch { data = {}; }
  switch (name) {
    case 'hello':
      state.sseConnected = true;
      if (data.state) {
        state.agentState = data.state;
        setPanelLine();
      }
      if (data.activeRun) {
        const progress = data.activeRun.progress ?? {};
        applyProgressEvent({
          active: true,
          runId: data.activeRun.runId,
          scenario: data.activeRun.scenario,
          phase: progress.phase ?? data.activeRun.status ?? 'running',
          completed: progress.completedItems ?? 0,
          total: progress.totalItems ?? 0,
          currentItemId: progress.currentItemId ?? null,
        });
      }
      scheduleResults(0);
      break;
    case 'run-start':
      state.runActive = true;
      state.runId = data.runId ?? state.runId;
      state.scenario = data.scenario ?? state.scenario;
      state.runStartedAt = Date.now();
      state.lastRunError = null;
      applyProgressEvent({
        active: true,
        phase: 'running',
        runId: data.runId,
        scenario: data.scenario,
        completed: data.completed ?? 0,
        total: data.totalItems ?? state.progress.total ?? 0,
      });
      scheduleResults(0);
      break;
    case 'item-start':
      startScenarioItem(data);
      applyProgressEvent({
        active: true,
        phase: 'running',
        completed: data.completed ?? state.progress.completed,
        total: data.total ?? state.progress.total,
        currentItemId: data.itemId ?? state.progress.currentItemId,
      });
      break;
    case 'item':
      applyProgressEvent({
        active: true,
        phase: 'running',
        completed: data.completed ?? state.progress.completed,
        total: data.total ?? state.progress.total,
        currentItemId: data.itemId ?? state.progress.currentItemId,
      });
      void completeScenarioItem(data);
      scheduleResults();
      break;
    case 'progress':
      applyProgressEvent({ active: true, phase: 'running', ...data });
      scheduleResults();
      break;
    case 'run-complete':
    case 'run-cancelled': {
      const phase = name === 'run-cancelled' || data.status === 'cancelled'
        ? 'cancelled'
        : data.status === 'failed' ? 'failed' : 'completed';
      state.runActive = false;
      if (phase === 'cancelled') cancelScenarioItems();
      applyProgressEvent({
        ...state.progress,
        active: false,
        phase,
        completed: data.completed ?? state.progress.completed,
        total: data.total ?? state.progress.total,
        errorCode: data.errorCode ?? data.code,
      });
      if (data.errorCode || data.code) state.lastRunError = data.errorCode ?? data.code;
      scheduleResults(0);
      void refreshStatus(false);
      break;
    }
    case 'import':
      scheduleResults(0);
      void refreshStatus(false);
      break;
    case 'error':
      showPanelError(data.code ?? 'error', humanError(data.code ?? 'error', data.message ?? '', data.status));
      break;
    case 'state':
      state.agentState = data.state ?? state.agentState;
      setPanelLine();
      if (data.state === 'running') setChatRunning(true);
      if (data.state === 'idle' || data.state === 'error') setChatRunning(false);
      break;
    case 'delta':
      applyDelta(data.text);
      break;
    case 'done':
      settleAssistant(typeof data.text === 'string' ? data.text : undefined);
      setChatRunning(false);
      break;
    case 'cancelled':
      settleAssistant(typeof data.text === 'string' ? data.text : undefined);
      setChatRunning(false);
      addMessage('system', `генерация остановлена: ${data.reason === 'client-gone' ? 'клиент ушёл' : data.reason ?? 'пользователь'}`);
      break;
    case 'failure':
      settleAssistant();
      setChatRunning(false);
      addMessage('error', `${data.code ?? 'error'}: ${data.message ?? 'unknown'}`);
      break;
    case 'ready':
      state.agentState = 'idle';
      state.agentModel = data.model ?? state.agentModel;
      setPanelLine();
      break;
    case 'phase':
      if (data.phase === 'loading' || data.phase === 'streaming') setChatRunning(true);
      break;
    case 'agent-state':
      if (data.agent) {
        state.agentState = data.agent.state ?? state.agentState;
        state.agentModel = data.agent.model ?? state.agentModel;
        setPanelLine();
      }
      break;
    case 'turn':
      break;
    default:
      break;
  }
}

function scheduleResults(delay = DEBOUNCE_MS) {
  if (state.resultsDebounce) clearTimeout(state.resultsDebounce);
  state.resultsDebounce = setTimeout(() => {
    state.resultsDebounce = null;
    void refreshResults({ reason: 'event' });
  }, delay);
}

function startPolling(reason) {
  if (state.polling) return;
  state.polling = setInterval(() => {
    if (document.hidden) return;
    state.pollTick += 1;
    void refreshResults({ reason: 'polling' });
    if (state.pollTick % STATUS_EVERY_POLLS === 0) void refreshStatus(false);
  }, POLL_MS);
  state.pollReason = reason;
}

function stopPolling() {
  if (!state.polling) return;
  clearInterval(state.polling);
  state.polling = null;
  state.pollTick = 0;
}

/* ------------------------------------------------------------------ */
/* event bindings                                                      */
/* ------------------------------------------------------------------ */

function bindEvents() {
  for (const button of document.querySelectorAll('[data-scenario]')) {
    button.addEventListener('click', () => void startScenario(button.dataset.scenario));
  }

  dom['cancel-run']?.addEventListener('click', () => void cancelRun());
  dom['clear-live']?.addEventListener('click', () => void clearLive());
  dom['open-results']?.addEventListener('click', openResults);
  dom['results-close']?.addEventListener('click', closeResults);
  dom['panel-toggle']?.addEventListener('click', () => {
    if (dom.panel?.dataset.open === 'true') closePanelDrawer();
    else openPanelDrawer();
  });
  dom['panel-close']?.addEventListener('click', () => closePanelDrawer());

  dom['chat-form']?.addEventListener('submit', (event) => {
    event.preventDefault();
    void sendChat();
  });
  dom['chat-input']?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendChat();
    }
  });
  dom['chat-cancel']?.addEventListener('click', () => void cancelChat());
  dom['rag-toggle']?.addEventListener('click', () => {
    state.ragChat = !state.ragChat;
    updateRagToggle();
  });

  dom['results-dialog']?.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeResults();
  });
  dom['results-dialog']?.addEventListener('click', (event) => {
    if (event.target === dom['results-dialog']) closeResults();
  });

  document.addEventListener('click', (event) => {
    if (dom.panel?.dataset.open === 'true' && !state.resultsOpen) {
      const insidePanel = dom.panel.contains?.(event.target) === true;
      const onToggle = event.target.closest?.('#panel-toggle');
      if (!insidePanel && !onToggle) closePanelDrawer({ restoreFocus: false });
    }
    const action = event.target.closest?.('[data-action]')?.dataset.action;
    if (action === 'import') void importBaseline();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || state.resultsOpen) return;
    if (dom.panel?.dataset.open === 'true') closePanelDrawer();
  });

  window.addEventListener('pagehide', () => {
    if (state.ragAbort) state.ragAbort.abort();
    if (state.chatRunning) navigator.sendBeacon?.('/agent/cancel');
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !state.sseConnected) void refreshResults({ reason: 'visible' });
  });
}

init();
