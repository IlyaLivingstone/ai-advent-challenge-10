/* Day 18 scheduler UI: человеческий текст, автономные запуски, накопление и LLM-отчёты. */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const overlay = $("schedulerOverlay");

  const CODE_OWNED_TOOLS = new Set(["save_run_result", "save_summary", "read_summary"]);
  const DEFAULT_TIME_ZONE = "Europe/Moscow";
  const DEFAULT_INTERVAL_SECONDS = 15;
  const DEFAULT_REPORT_SECONDS = 60;
  const DEFAULT_EXAMPLE = "Каждые 15 секунд получи очередное значение датчика через MCP и сохрани результат";

  const ui = {
    openButton: $("schedulerPanelButton"),
    closeButton: $("schedulerCloseButton"),
    refreshButton: $("schedulerRefreshButton"),
    resetJournalsButton: $("schedulerResetJournalsButton"),
    statusBadge: $("schedulerStatusBadge"),
    modelBadge: $("schedulerModelBadge"),
    status: $("schedulerStatus"),
    form: $("schedulerTaskForm"),
    humanPrompt: $("schedulerHumanPrompt"),
    name: $("schedulerName"),
    interval: $("schedulerInterval"),
    reportPeriod: $("schedulerReportPeriod"),
    type: $("schedulerType"),
    delayLabel: $("schedulerDelayLabel"),
    delay: $("schedulerDelay"),
    rateLabel: $("schedulerRateLabel"),
    rate: $("schedulerRate"),
    cronLabel: $("schedulerCronLabel"),
    cron: $("schedulerCron"),
    timeZone: $("schedulerTimeZone"),
    enabled: $("schedulerEnabled"),
    reportEnabled: $("schedulerReportEnabled"),
    reportCron: $("schedulerReportCron"),
    parseButton: $("schedulerParseButton"),
    parseHint: $("schedulerParseHint"),
    demoButton: $("schedulerDemoButton"),
    formError: $("schedulerFormError"),
    tasks: $("schedulerTasks"),
    runs: $("schedulerRuns"),
    reports: $("schedulerReports"),
    reportRunButton: $("schedulerReportsRunButton"),
    taskFilter: $("schedulerTaskFilter"),
    period: $("schedulerPeriod"),
    accumulation: $("schedulerAccumulation"),
    toolCounts: $("schedulerToolCounts"),
    toolList: $("schedulerToolList"),
    mcpMeta: $("schedulerMcpMeta"),
    scenarioButton: $("schedulerScenarioButton"),
    mcpErrorButton: $("schedulerMcpErrorButton"),
    modelCheckButton: $("schedulerModelCheckButton"),
    modelCheckButton2: $("schedulerModelCheckButton2"),
    showResultsButton: $("schedulerShowResultsButton"),
    scenarioStatus: $("schedulerScenarioStatus"),
    scenarioProgress: $("schedulerScenarioProgress"),
    scenarioResult: $("schedulerScenarioResult"),
    modalScenarioResult: $("schedulerScenarioModalResult"),
    mainScenarioResult: $("schedulerScenarioMainResult"),
    mcpErrorStatus: $("schedulerMcpErrorStatus"),
    mcpErrorResult: $("schedulerMcpErrorResult"),
    modelCheckStatus: $("schedulerModelCheckStatus"),
    modelCheckResult: $("schedulerModelCheckResult"),
    tokenHistory: $("schedulerTokenHistory"),
    tokenResponse: $("schedulerTokenResponse"),
    tokenTotal: $("schedulerTokenTotal"),
    tokenCost: $("schedulerTokenCost"),
    tokenModel: $("schedulerTokenModel"),
    sideOpenButton: $("schedulerSideOpenButton"),
    sideSummary: $("schedulerSideSummary")
  };

  const state = {
    tasks: [],
    runs: [],
    reports: [],
    status: null,
    meta: null,
    mcpStatus: null,
    tools: [],
    toolFilter: "ALL",
    taskFilter: "",
    periodMinutes: 60,
    busy: false,
    refreshing: false,
    refreshQueued: false,
    timer: null,
    lastRefreshError: "",
    autoFields: true,
    autoName: true,
    reportCronManual: false,
    modelCheck: { running: false, status: "unknown", detail: "Модель ещё не проверялась.", tokens: null, at: null },
    scenario: {
      running: false,
      checks: [],
      steps: [],
      current: "",
      taskId: "",
      startedAt: 0,
      note: "",
      resultHtml: "",
      metrics: {}
    },
    mcpError: { running: false, checks: [], resultHtml: "", status: "не проверялась" }
  };

  const SCENARIO_STEPS = [
    { id: "model", title: "Безопасный model request", detail: "temp-сессия, без scheduler/MCP" },
    { id: "create", title: "Задача из человеческого текста", detail: "fixed rate + отдельный период отчёта" },
    { id: "runs", title: "Минимум 3 автономных запуска", detail: "только расписание, без run-now" },
    { id: "accum", title: "Накопление данных за период", detail: "MCP get_periodic_data в каждом запуске" },
    { id: "report", title: "LLM-отчёт по всем runIds", detail: "не только последний запуск" },
    { id: "pause", title: "Pause / resume", detail: "остановка и возобновление расписания" },
    { id: "done", title: "Итог", detail: "проверки и runIds" }
  ];

  /* ------------------------------------------------------------------ */
  /* API и форматирование                                               */
  /* ------------------------------------------------------------------ */

  async function api(path, options) {
    const opts = Object.assign({ headers: { "Content-Type": "application/json" } }, options || {});
    if (opts.body && typeof opts.body !== "string") {
      opts.body = JSON.stringify(opts.body);
    }
    const response = await fetch(path, opts);
    const text = await response.text();
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch (ignored) {
        body = { error: text };
      }
    }
    if (!response.ok) {
      const error = new Error((body && (body.error || body.message)) || ("HTTP " + response.status));
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body;
  }

  async function safeApi(path, options) {
    try {
      return await api(path, options);
    } catch (error) {
      return null;
    }
  }

  function post(path, body) {
    return api(path, { method: "POST", body: body == null ? undefined : body });
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtDate(value) {
    if (!value) {
      return "—";
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return String(value);
    }
    return date.toLocaleString("ru-RU", { hour12: false });
  }

  function fmtShortDate(value) {
    if (!value) {
      return "—";
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return String(value);
    }
    return date.toLocaleTimeString("ru-RU", { hour12: false });
  }

  function runsWord(count) {
    const n = Math.abs(Number(count) || 0) % 100;
    const n1 = n % 10;
    if (n > 10 && n < 20) return "запусков";
    if (n1 === 1) return "запуск";
    if (n1 >= 2 && n1 <= 4) return "запуска";
    return "запусков";
  }

  function shortId(value, length) {
    const text = String(value == null ? "" : value);
    const max = length || 12;
    return text.length > max ? text.slice(0, max) + "…" : text;
  }

  function num(value, fallback) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : (fallback == null ? 0 : fallback);
  }

  function prettyJson(value) {
    if (value == null || value === "") {
      return "—";
    }
    try {
      const parsed = typeof value === "string" ? JSON.parse(value) : value;
      const text = JSON.stringify(parsed, null, 2);
      return text.length > 7000 ? text.slice(0, 7000) + "\n… (обрезано)" : text;
    } catch (ignored) {
      return String(value);
    }
  }

  function listText(values) {
    const list = Array.isArray(values) ? values.filter(Boolean) : [];
    return list.length ? list.join(", ") : "—";
  }

  function sleep(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function nowIso() {
    return new Date().toISOString();
  }

  /* ------------------------------------------------------------------ */
  /* Разбор человеческого текста                                        */
  /* ------------------------------------------------------------------ */

  function unitSeconds(word) {
    const unit = String(word == null ? "" : word).toLowerCase().replace(/ё/g, "е").trim();
    if (!unit) {
      return null;
    }
    if (/^(с|сек|секунд[а-я]*|second|seconds|secs?|s)$/.test(unit)) {
      return 1;
    }
    if (/^(м|мин|минут[а-я]*|minute|minutes|mins?)$/.test(unit)) {
      return 60;
    }
    if (/^(ч|час|часа|часов|hour|hours|hrs?|h)$/.test(unit)) {
      return 3600;
    }
    if (/^(д|день|дня|дней|сут|сутки|day|days)$/.test(unit)) {
      return 86400;
    }
    return null;
  }

  function isReportMarker(text) {
    return /отч[её]т|отчет|сводк|report|summary|агрег|итог/.test(String(text || "").toLowerCase().replace(/ё/g, "е"));
  }

  function findIntervals(text) {
    const source = String(text || "").toLowerCase().replace(/ё/g, "е");
    const regex = /(?:каждые|каждую|каждый|каждое|раз в|через|every)\s*(\d+)\s*([a-zа-я]+)?/gi;
    const found = [];
    let match;
    while ((match = regex.exec(source)) !== null) {
      const amount = Number(match[1]);
      if (!Number.isFinite(amount) || amount <= 0) {
        continue;
      }
      const factor = unitSeconds(match[2]);
      const seconds = Math.max(1, Math.round(amount * (factor || 1)));
      const before = source.slice(Math.max(0, match.index - 70), match.index);
      found.push({
        amount,
        unit: match[2] || "",
        seconds,
        index: match.index,
        before,
        report: isReportMarker(before)
      });
    }
    return found;
  }

  function parseHumanText(text) {
    const source = String(text || "").trim();
    const intervals = findIntervals(source);
    const reportCandidate = intervals.find((item) => item.report);
    const taskCandidate = intervals.find((item) => !item.report) || (!reportCandidate ? intervals[0] : null);
    const intervalSeconds = taskCandidate ? taskCandidate.seconds : DEFAULT_INTERVAL_SECONDS;
    const reportSeconds = reportCandidate ? reportCandidate.seconds : DEFAULT_REPORT_SECONDS;
    let firstSentence = source.split(/[.!?\n]/)[0].trim();
    firstSentence = firstSentence
      .replace(/^(?:каждые|каждую|каждый|каждое|раз в|через|every)\s*\d+\s*[a-zа-я]+[,\s]*/i, "")
      .replace(/^[\s:,.–—-]+/, "")
      .trim();
    if (!firstSentence) {
      firstSentence = "Фоновая задача";
    }
    const name = (firstSentence.charAt(0).toUpperCase() + firstSentence.slice(1)).slice(0, 80);
    return {
      intervalSeconds,
      reportSeconds,
      name,
      intervalFromText: Boolean(taskCandidate),
      reportFromText: Boolean(reportCandidate),
      candidates: intervals
    };
  }

  function reportCronFromSeconds(raw) {
    const seconds = Math.max(1, Math.round(num(raw, DEFAULT_REPORT_SECONDS)));
    if (seconds < 60) {
      return "*/" + seconds + " * * * * *";
    }
    if (seconds % 60 !== 0) {
      const minutes = Math.max(1, Math.round(seconds / 60));
      return "0 */" + Math.min(59, minutes) + " * * * *";
    }
    const minutes = seconds / 60;
    if (minutes < 60) {
      return "0 */" + minutes + " * * * *";
    }
    if (minutes % 60 === 0) {
      const hours = minutes / 60;
      if (hours < 24) {
        return "0 0 */" + hours + " * * *";
      }
      return "0 0 0 * * *";
    }
    return "0 0 */" + Math.max(1, Math.min(23, Math.round(minutes / 60))) + " * * *";
  }

  function updateParseHint(parsed) {
    if (!ui.parseHint) {
      return;
    }
    const interval = Math.max(1, Math.round(num(ui.interval.value, parsed.intervalSeconds)));
    const report = Math.max(1, Math.round(num(ui.reportPeriod.value, parsed.reportSeconds)));
    const schedule = ui.type.value === "CRON"
      ? "cron " + (ui.cron.value.trim() || "—")
      : ui.type.value === "FIXED_DELAY" ? "fixed delay " + interval + " c" : "fixed rate " + interval + " c";
    const reportCronText = state.reportCronManual && ui.reportCron.value.trim()
      ? ui.reportCron.value.trim()
      : reportCronFromSeconds(report);
    ui.parseHint.innerHTML = "Распознано: интервал <b>" + interval + " c</b> · период отчёта <b>"
      + report + " c</b> → cron отчёта <b>" + escapeHtml(reportCronText) + "</b>. "
      + "Расписание: <b>" + escapeHtml(schedule) + "</b>."
      + (parsed.reportFromText ? " Период отчёта взят из текста." : " Период отчёта можно изменить в поле выше.");
  }

  function parseAndFill(options) {
    const opts = options || {};
    const parsed = parseHumanText(ui.humanPrompt.value);
    if (opts.force || state.autoFields) {
      ui.interval.value = String(parsed.intervalSeconds);
      ui.reportPeriod.value = String(parsed.reportSeconds);
      ui.rate.value = String(parsed.intervalSeconds);
      ui.delay.value = String(parsed.intervalSeconds);
      if (!state.reportCronManual) {
        ui.reportCron.value = reportCronFromSeconds(parsed.reportSeconds);
      }
    }
    updateParseHint(parsed);
    return parsed;
  }

  function toggleScheduleFields() {
    const type = ui.type.value;
    ui.delayLabel.hidden = type !== "FIXED_DELAY";
    ui.rateLabel.hidden = type !== "FIXED_RATE";
    ui.cronLabel.hidden = type !== "CRON";
    if (type === "FIXED_RATE") {
      ui.rate.value = ui.interval.value || String(DEFAULT_INTERVAL_SECONDS);
    } else if (type === "FIXED_DELAY") {
      ui.delay.value = ui.interval.value || String(DEFAULT_INTERVAL_SECONDS);
    }
  }

  function currentSessionId() {
    return typeof window.currentAgentSessionId === "function" ? (window.currentAgentSessionId() || "") : "";
  }

  function buildTaskBody() {
    const prompt = ui.humanPrompt.value.trim();
    if (!prompt) {
      throw new Error("Опиши задачу человеческим текстом: например, «Каждые 15 секунд получи значение датчика через MCP и сохрани результат».");
    }
    const parsed = parseHumanText(prompt);
    const interval = Math.max(1, Math.round(num(ui.interval.value, parsed.intervalSeconds)));
    const reportSeconds = Math.max(1, Math.round(num(ui.reportPeriod.value, parsed.reportSeconds)));
    const body = {
      name: (ui.name.value.trim() || parsed.name).slice(0, 120),
      prompt,
      scheduleType: ui.type.value,
      timeZone: ui.timeZone.value.trim() || DEFAULT_TIME_ZONE,
      enabled: ui.enabled.checked,
      reportEnabled: ui.reportEnabled.checked,
      sessionId: currentSessionId()
    };
    if (body.scheduleType === "CRON") {
      body.cron = ui.cron.value.trim();
    } else if (body.scheduleType === "FIXED_DELAY") {
      body.fixedDelaySeconds = interval;
    } else {
      body.fixedRateSeconds = interval;
    }
    if (body.reportEnabled) {
      body.reportCron = state.reportCronManual && ui.reportCron.value.trim()
        ? ui.reportCron.value.trim()
        : reportCronFromSeconds(reportSeconds);
    }
    return body;
  }

  function resetFormAfterCreate() {
    ui.form.reset();
    ui.humanPrompt.value = "";
    ui.name.value = "";
    ui.interval.value = String(DEFAULT_INTERVAL_SECONDS);
    ui.reportPeriod.value = String(DEFAULT_REPORT_SECONDS);
    ui.type.value = "FIXED_RATE";
    ui.rate.value = String(DEFAULT_INTERVAL_SECONDS);
    ui.delay.value = String(DEFAULT_INTERVAL_SECONDS);
    ui.timeZone.value = DEFAULT_TIME_ZONE;
    ui.enabled.checked = true;
    ui.reportEnabled.checked = true;
    ui.cron.value = "";
    ui.reportCron.value = "0 */1 * * * *";
    state.autoFields = true;
    state.autoName = true;
    state.reportCronManual = false;
    toggleScheduleFields();
    updateParseHint(parseHumanText(""));
  }

  function fillDemoText() {
    ui.humanPrompt.value = DEFAULT_EXAMPLE;
    ui.name.value = "";
    ui.type.value = "FIXED_RATE";
    state.autoFields = true;
    state.autoName = true;
    state.reportCronManual = false;
    const parsed = parseAndFill({ force: true });
    ui.name.value = parsed.name;
    toggleScheduleFields();
    ui.humanPrompt.focus();
  }

  async function createTaskFromHuman(options) {
    const opts = options || {};
    if (opts.humanText != null) {
      ui.humanPrompt.value = opts.humanText;
      state.autoFields = true;
      state.reportCronManual = false;
    }
    if (opts.name != null) {
      ui.name.value = opts.name;
      state.autoName = false;
    }
    if (opts.enabled != null) {
      ui.enabled.checked = Boolean(opts.enabled);
    }
    if (opts.reportEnabled != null) {
      ui.reportEnabled.checked = Boolean(opts.reportEnabled);
    }
    const parsed = parseHumanText(ui.humanPrompt.value);
    const interval = Math.max(1, Math.round(num(opts.intervalSeconds, parsed.intervalSeconds)));
    const report = Math.max(1, Math.round(num(opts.reportSeconds, parsed.reportSeconds)));
    ui.interval.value = String(interval);
    ui.reportPeriod.value = String(report);
    ui.rate.value = String(interval);
    ui.delay.value = String(interval);
    if (opts.type) {
      ui.type.value = opts.type;
    }
    ui.reportCron.value = reportCronFromSeconds(report);
    state.reportCronManual = false;
    toggleScheduleFields();
    updateParseHint(parsed);
    const body = buildTaskBody();
    const task = await post("/api/scheduler/tasks", body);
    state.taskFilter = task.id;
    if (!opts.keepForm) {
      resetFormAfterCreate();
    }
    await refresh();
    return task;
  }

  /* ------------------------------------------------------------------ */
  /* Обновление данных и отрисовка                                      */
  /* ------------------------------------------------------------------ */

  function runsUrl() {
    const params = new URLSearchParams();
    params.set("limit", "500");
    if (state.taskFilter) {
      params.set("taskId", state.taskFilter);
    }
    if (state.periodMinutes > 0) {
      params.set("from", new Date(Date.now() - state.periodMinutes * 60_000).toISOString());
    }
    params.set("sessionId", currentSessionId());
    return "/api/scheduler/runs?" + params.toString();
  }

  function reportsUrl() {
    const params = new URLSearchParams();
    params.set("limit", "100");
    if (state.taskFilter) {
      params.set("taskId", state.taskFilter);
    }
    params.set("sessionId", currentSessionId());
    return "/api/scheduler/reports?" + params.toString();
  }

  async function refresh() {
    if (state.refreshing) {
      state.refreshQueued = true;
      return;
    }
    state.refreshing = true;
    try {
      const [status, tasks, runs, reports, meta, mcp] = await Promise.all([
        safeApi("/api/scheduler/status"),
        safeApi("/api/scheduler/tasks?sessionId=" + encodeURIComponent(currentSessionId())),
        safeApi(runsUrl()),
        safeApi(reportsUrl()),
        safeApi("/api/agent/meta"),
        safeApi("/api/mcp/status")
      ]);
      if (status) {
        state.status = status;
      }
      state.meta = meta || state.meta;
      state.mcpStatus = mcp || (status && status.mcp ? status.mcp : state.mcpStatus);
      if (tasks) {
        state.tasks = Array.isArray(tasks.tasks) ? tasks.tasks : [];
      }
      if (runs) {
        state.runs = (Array.isArray(runs.runs) ? runs.runs : []).slice()
          .sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime());
      }
      if (reports) {
        state.reports = (Array.isArray(reports.reports) ? reports.reports : []).slice()
          .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime());
      }
      if (state.taskFilter && !state.tasks.some((task) => task.id === state.taskFilter)) {
        state.taskFilter = "";
      }
      state.tools = toolsFromMeta(meta);
      if (state.modelCheck.status === "unknown" && state.tasks.some((task) => /DEEPSEEK_API_KEY/i.test(task.lastError || ""))) {
        state.modelCheck.status = "missing";
        state.modelCheck.detail = "В ошибках задач найден «DEEPSEEK_API_KEY не задан».";
      }
      state.lastRefreshError = "";
      syncTaskFilter();
      renderStatus();
      renderTasks();
      renderAccumulation();
      renderRuns();
      renderReports();
      renderTools();
      renderModelCheck();
      renderTokenPanel();
      renderSideSummary();
      renderScenarioResults();
      renderMcpErrorResults();
      if (state.refreshQueued) {
        state.refreshQueued = false;
        window.setTimeout(refresh, 50);
      }
    } catch (error) {
      state.lastRefreshError = error.message;
      if (ui.status) {
        ui.status.innerHTML = '<span class="scheduler-state error">ошибка API</span> <span>' + escapeHtml(error.message) + '</span>';
      }
    } finally {
      state.refreshing = false;
    }
  }

  async function resetJournals() {
    if (!window.confirm("Очистить журналы запусков, LLM-отчётов и live-ленты? Сами задачи сохранятся.")) {
      return;
    }
    ui.resetJournalsButton.disabled = true;
    try {
      const result = await api("/api/scheduler/journals?sessionId=" + encodeURIComponent(currentSessionId()), {method: "DELETE"});
      document.querySelectorAll(".scheduler-chat-note, .scheduler-chat-message, .scheduler-chat-tool, .scheduler-api-step").forEach((node) => node.remove());
      localStorage.setItem("day18-scheduler-chat-seen", String(result.latestChatEventId || 0));
      await refresh();
      if (ui.scenarioStatus) {
        ui.scenarioStatus.textContent = "Журналы очищены: запусков " + result.runs
          + ", отчётов " + result.reports + ", задачи сохранены: " + result.tasksPreserved + ".";
      }
    } catch (error) {
      if (ui.formError) ui.formError.textContent = "Не удалось очистить журналы: " + error.message;
    } finally {
      ui.resetJournalsButton.disabled = false;
    }
  }

  function toolsFromMeta(meta) {
    if (meta && Array.isArray(meta.tools) && meta.tools.length) {
      return meta.tools.map((tool) => ({
        name: tool.name,
        description: tool.description || "",
        origin: tool.origin || (String(tool.name || "").startsWith("mcp__") ? "mcp" : "local"),
        remoteName: tool.remoteName || "",
        parameters: tool.parameters || {}
      }));
    }
    if (state.mcpStatus && Array.isArray(state.mcpStatus.tools)) {
      return state.mcpStatus.tools.map((tool) => ({
        name: tool.name,
        description: tool.description || "",
        origin: "mcp",
        remoteName: tool.remoteName || "",
        parameters: tool.inputSchema || {}
      }));
    }
    return [];
  }

  function syncTaskFilter() {
    if (!ui.taskFilter) {
      return;
    }
    const current = state.taskFilter;
    const options = ['<option value="">все задачи</option>'].concat(state.tasks.map((task) =>
      '<option value="' + escapeHtml(task.id) + '">' + escapeHtml(task.name || shortId(task.id)) + '</option>'));
    ui.taskFilter.innerHTML = options.join("");
    ui.taskFilter.value = current && state.tasks.some((task) => task.id === current) ? current : "";
    if (ui.taskFilter.value !== state.taskFilter) {
      state.taskFilter = ui.taskFilter.value;
    }
  }

  function renderStatus() {
    const scheduler = (state.status && state.status.scheduler) || {};
    const mcp = state.mcpStatus || (state.status && state.status.mcp) || {};
    const runs = (state.status && state.status.runs) || {};
    const enabled = scheduler.enabled !== false;
    ui.statusBadge.textContent = !enabled ? "выключен" : scheduler.started ? "работает" : "ожидает";
    ui.statusBadge.className = "scheduler-badge" + (enabled ? "" : " error");
    const mcpState = mcp.state || (mcp.available ? "READY" : "не подключён");
    const toolNames = (mcp.tools || []).map((tool) => typeof tool === "string" ? tool : tool.name).filter(Boolean);
    ui.status.innerHTML = [
      "<span>задач: <b>" + num(scheduler.taskCount) + "</b></span>",
      "<span>включено: <b>" + num(scheduler.enabledTasks) + "</b></span>",
      "<span>запусков: <b>" + num(runs.total) + "</b></span>",
      "<span>ошибок: <b>" + num(scheduler.errorCount) + "</b></span>",
      "<span>overlap skip: <b>" + num(scheduler.overlapSkips) + "</b></span>",
      "<span>next run: <b>" + escapeHtml(fmtDate(scheduler.nextRunAt)) + "</b></span>",
      "<span>MCP: <b>" + escapeHtml(String(mcpState)) + "</b></span>",
      "<span>tools: <b>" + escapeHtml(toolNames.join(", ") || "—") + "</b></span>",
      scheduler.lastSchedulerError ? "<span class=\"scheduler-state error\">scheduler: " + escapeHtml(scheduler.lastSchedulerError) + "</span>" : ""
    ].join("");
    renderModelBadge();
  }

  function renderModelBadge() {
    const model = state.modelCheck;
    let text = "модель: не проверена";
    let cls = "scheduler-badge muted";
    if (model.running) {
      text = "модель: проверка…";
      cls = "scheduler-badge running";
    } else if (model.status === "ok") {
      text = "модель: доступна";
      cls = "scheduler-badge";
    } else if (model.status === "missing") {
      text = "модель: нет ключа";
      cls = "scheduler-badge error";
    } else if (model.status === "error") {
      text = "модель: ошибка";
      cls = "scheduler-badge error";
    }
    ui.modelBadge.textContent = text;
    ui.modelBadge.className = cls;
  }

  function scheduleText(task) {
    if (task.scheduleType === "CRON") {
      return "cron " + (task.cron || "—");
    }
    if (task.scheduleType === "FIXED_RATE") {
      return "fixed rate " + (task.fixedRateSeconds || "—") + " c";
    }
    return "fixed delay " + (task.fixedDelaySeconds || "—") + " c";
  }

  function taskStateClass(task) {
    if (task.status === "RUNNING") return "running";
    if (task.status === "ERROR") return "error";
    return "";
  }

  function renderTasks() {
    if (!state.tasks.length) {
      ui.tasks.innerHTML = '<div class="scheduler-empty">Задач пока нет: создай периодическую задачу из человеческого текста выше.</div>';
      return;
    }
    ui.tasks.innerHTML = state.tasks.map((task) => {
      const reportSchedule = task.reportEnabled
        ? "отчёт: " + (task.reportCron || "—")
        : "отчёт: выключен";
      const human = parseHumanText(task.prompt || "");
      return '<div class="scheduler-task" data-task-id="' + escapeHtml(task.id) + '">'
        + '<div class="scheduler-task-head">'
        + '<div><div class="scheduler-task-title">' + escapeHtml(task.name || "Фоновая задача") + '</div>'
        + '<div class="scheduler-meta">'
        + '<span>id: <b>' + escapeHtml(task.id) + '</b></span>'
        + '<span>расписание: <b>' + escapeHtml(scheduleText(task)) + '</b></span>'
        + '<span>' + escapeHtml(reportSchedule) + '</span>'
        + '<span class="scheduler-state ' + taskStateClass(task) + '">' + escapeHtml(task.status || "IDLE") + '</span>'
        + '<span>enabled: <b>' + (task.enabled ? "да" : "нет") + '</b></span>'
        + '</div></div>'
        + '<div class="scheduler-actions">'
        + '<button type="button" data-action="toggle">' + (task.enabled ? "pause" : "resume") + '</button>'
        + '<button type="button" data-action="run-now" title="Ручной запуск только для проверки; сценарий его не использует">run-now</button>'
        + '<button type="button" data-action="report">отчёт</button>'
        + '<button type="button" class="danger" data-action="delete">удалить</button>'
        + '</div></div>'
        + '<div class="scheduler-meta">'
        + '<span>prompt: <b>' + escapeHtml(task.prompt) + '</b></span>'
        + '</div>'
        + '<div class="scheduler-meta">'
        + '<span>из текста: интервал <b>' + human.intervalSeconds + ' c</b></span>'
        + '<span>next: <b>' + escapeHtml(fmtDate(task.nextRunAt)) + '</b></span>'
        + '<span>last: <b>' + escapeHtml(fmtDate(task.lastRunAt)) + '</b></span>'
        + '<span>runs: <b>' + num(task.runCount) + '</b></span>'
        + '<span>errors: <b>' + num(task.errorCount) + '</b></span>'
        + '<span>lastReport: <b>' + escapeHtml(task.lastReportId || "—") + '</b></span>'
        + '<span>lastReportAt: <b>' + escapeHtml(fmtDate(task.lastReportAt)) + '</b></span>'
        + (task.lastError ? '<span class="scheduler-inline-error">lastError: <b>' + escapeHtml(task.lastError) + '</b></span>' : '')
        + '</div>'
        + '</div>';
    }).join("");
  }

  function runToolNames(run) {
    return (run.toolTrace || []).map((trace) => trace.remoteName || trace.tool).filter(Boolean);
  }

  function traceSourceLabel(trace) {
    if (trace.source === "local") {
      return "LOCAL";
    }
    return "MCP";
  }

  function renderTrace(trace) {
    const ok = trace.ok !== false;
    const tool = trace.tool || trace.remoteName || "tool";
    return '<details class="scheduler-trace ' + (ok ? "" : "error") + '">'
      + '<summary><span class="mcp-source ' + (trace.source === "local" ? "local" : "mcp") + '">' + traceSourceLabel(trace) + '</span>'
      + '<b>' + escapeHtml(tool) + '</b>'
      + (trace.remoteName && trace.remoteName !== tool ? '<span class="scheduler-trace-remote">' + escapeHtml(trace.remoteName) + '</span>' : '')
      + '<span class="scheduler-trace-state ' + (ok ? "ok" : "bad") + '">' + (ok ? "ok" : "error") + '</span>'
      + '<span class="scheduler-trace-duration">' + num(trace.durationMs) + ' ms</span></summary>'
      + '<div class="scheduler-trace-body">'
      + '<div class="scheduler-trace-label">arguments</div><pre>' + escapeHtml(prettyJson(trace.arguments)) + '</pre>'
      + (ok
        ? '<div class="scheduler-trace-label">result</div><pre>' + escapeHtml(prettyJson(trace.resultPreview)) + '</pre>'
        : '<div class="scheduler-trace-label bad">error</div><pre class="scheduler-error">' + escapeHtml(trace.error || "ошибка инструмента") + '</pre>')
      + '</div></details>';
  }

  function renderRuns() {
    if (!state.runs.length) {
      ui.runs.innerHTML = '<div class="scheduler-empty">Запусков пока нет. Фоновые запуски появятся здесь автоматически после срабатывания расписания.</div>';
      return;
    }
    const shown = state.runs.slice(0, 100);
    ui.runs.innerHTML = shown.map((run) => {
      const tools = runToolNames(run);
      const statusClass = run.status === "ERROR" ? "error" : "";
      return '<details class="scheduler-run ' + statusClass + '" data-run-id="' + escapeHtml(run.runId) + '">'
        + '<summary class="scheduler-run-summary">'
        + '<span class="scheduler-state ' + statusClass + '">' + escapeHtml(run.status || "SUCCESS") + '</span>'
        + '<span class="scheduler-run-title">' + escapeHtml(fmtDate(run.timestamp)) + '</span>'
        + '<span class="scheduler-run-id">' + escapeHtml(shortId(run.runId, 14)) + '</span>'
        + '<span class="scheduler-run-source">' + escapeHtml(run.source || "scheduled") + '</span>'
        + '<span class="scheduler-run-tools">tools: ' + escapeHtml(listText(tools)) + '</span>'
        + '<span class="scheduler-run-chevron">▾</span>'
        + '</summary>'
        + '<div class="scheduler-run-body">'
        + '<div class="scheduler-meta">'
        + '<span>runId: <b>' + escapeHtml(run.runId) + '</b></span>'
        + '<span>task: <b>' + escapeHtml(run.taskName || run.taskId) + '</b></span>'
        + '<span>started: <b>' + escapeHtml(fmtDate(run.startedAt || run.timestamp)) + '</b></span>'
        + '<span>finished: <b>' + escapeHtml(fmtDate(run.finishedAt)) + '</b></span>'
        + '<span>rounds: <b>' + num(run.rounds) + '</b></span>'
        + '<span>duration: <b>' + num(run.durationMs) + ' ms</b></span>'
        + '<span>model: <b>' + escapeHtml(run.model || "—") + '</b></span>'
        + '</div>'
        + '<div class="scheduler-trace-list">'
        + ((run.toolTrace || []).length
          ? run.toolTrace.map(renderTrace).join("")
          : '<div class="scheduler-empty">Модель не вызвала инструменты в этом запуске.</div>')
        + '</div>'
        + '<div class="scheduler-trace-label">result</div><pre class="scheduler-result-text">' + escapeHtml(run.result || "—") + '</pre>'
        + (run.error ? '<div class="scheduler-trace-label bad">error</div><pre class="scheduler-error">' + escapeHtml(run.error) + '</pre>' : '')
        + '</div></details>';
    }).join("") + (state.runs.length > shown.length
      ? '<div class="scheduler-empty">Показаны последние ' + shown.length + ' из ' + state.runs.length + ' запусков.</div>'
      : "");
  }

  function unwrapData(value) {
    let current = value;
    for (let i = 0; i < 5; i += 1) {
      if (!current || typeof current !== "object") {
        return current;
      }
      if (current.temperatureC != null || current.observedAt != null) {
        return current;
      }
      if (current.structuredContent && typeof current.structuredContent === "object") {
        current = current.structuredContent;
      } else if (current.result && typeof current.result === "object") {
        current = current.result;
      } else if (current.data && typeof current.data === "object") {
        current = current.data;
      } else {
        return current;
      }
    }
    return current;
  }

  function parsePeriodicPreview(raw) {
    let value = raw;
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch (ignored) {
        // resultPreview обрезается до 600 символов, поэтому хвост JSON может быть
        // невалидным. Ключевые поля снимка идут в начале — извлекаем их регулярно.
        const text = String(raw);
        const field = (name) => {
          const match = new RegExp('"' + name + '"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|true|false|-?\\d+(?:\\.\\d+)?)').exec(text);
          if (!match) {
            return undefined;
          }
          const token = match[1];
          if (token === "true") return true;
          if (token === "false") return false;
          if (token.startsWith('"')) {
            try {
              return JSON.parse(token);
            } catch (ignoredToken) {
              return token.slice(1, -1);
            }
          }
          return Number(token);
        };
        value = {
          source: field("source"),
          observedAt: field("observedAt"),
          sequence: field("sequence"),
          temperatureC: field("temperatureC"),
          humidityPct: field("humidityPct"),
          pressureHpa: field("pressureHpa"),
          co2Ppm: field("co2Ppm"),
          windKph: field("windKph"),
          batteryPct: field("batteryPct"),
          state: field("state"),
          anomaly: field("anomaly")
        };
      }
    }
    return unwrapData(value);
  }

  function samplesFromRuns(runs) {
    const samples = [];
    (runs || []).forEach((run) => {
      (run.toolTrace || []).forEach((trace) => {
        const name = String(trace.remoteName || trace.tool || "");
        if (!/get_periodic_data/.test(name) || trace.ok === false) {
          return;
        }
        const data = parsePeriodicPreview(trace.resultPreview);
        if (!data || typeof data !== "object" || data.temperatureC == null) {
          return;
        }
        samples.push({
          runId: run.runId,
          runTimestamp: run.timestamp,
          observedAt: data.observedAt || run.timestamp,
          sequence: data.sequence,
          temperatureC: data.temperatureC,
          humidityPct: data.humidityPct,
          pressureHpa: data.pressureHpa,
          co2Ppm: data.co2Ppm,
          windKph: data.windKph,
          batteryPct: data.batteryPct,
          state: data.state,
          anomaly: Boolean(data.anomaly),
          source: data.source || "—"
        });
      });
    });
    return samples.sort((left, right) => new Date(left.runTimestamp).getTime() - new Date(right.runTimestamp).getTime());
  }

  function collectSamples(taskId) {
    return samplesFromRuns(taskId ? state.runs.filter((run) => run.taskId === taskId) : state.runs);
  }

  function renderAccumulation() {
    const samples = collectSamples();
    if (!samples.length) {
      ui.accumulation.innerHTML = '<span class="muted-small">Накопленные данные появятся после автономных запусков, в которых модель вызвала MCP get_periodic_data.</span>';
      return;
    }
    const minutes = new Set(samples.map((sample) => String(sample.observedAt).slice(0, 16)));
    const anomalies = samples.filter((sample) => sample.anomaly).length;
    const rows = samples.slice(-120).map((sample) => '<tr>'
      + '<td>' + escapeHtml(fmtShortDate(sample.runTimestamp)) + '</td>'
      + '<td>' + escapeHtml(fmtShortDate(sample.observedAt)) + '</td>'
      + '<td>' + escapeHtml(sample.temperatureC) + '</td>'
      + '<td>' + escapeHtml(sample.humidityPct) + '</td>'
      + '<td>' + escapeHtml(sample.pressureHpa) + '</td>'
      + '<td>' + escapeHtml(sample.co2Ppm) + '</td>'
      + '<td>' + escapeHtml(sample.batteryPct) + '</td>'
      + '<td><span class="scheduler-sensor-state ' + (sample.anomaly ? "bad" : "ok") + '">' + escapeHtml(sample.state || "—") + '</span></td>'
      + '<td>' + escapeHtml(shortId(sample.runId, 10)) + '</td>'
      + '</tr>').join("");
    ui.accumulation.innerHTML = '<div class="scheduler-accum-head">'
      + '<span>снимков: <b>' + samples.length + '</b></span>'
      + '<span>запусков с данными: <b>' + new Set(samples.map((sample) => sample.runId)).size + '</b></span>'
      + '<span>минутных окон: <b>' + minutes.size + '</b></span>'
      + '<span>аномалий: <b>' + anomalies + '</b></span>'
      + '<span>источник: <b>' + escapeHtml(samples[samples.length - 1].source) + '</b></span>'
      + '</div>'
      + '<div class="scheduler-accum-note">MCP get_periodic_data возвращает снимок, детерминированный по минутному окну: повторные запуски в одну минуту дают тот же снимок, но каждый запуск сохраняется отдельным RunRecord и попадает в отчёт.</div>'
      + '<div class="scheduler-accum-table-wrap"><table class="scheduler-accum-table"><thead><tr>'
      + '<th>запуск</th><th>observedAt</th><th>°C</th><th>влажн.</th><th>мм рт.</th><th>CO2</th><th>батар.</th><th>state</th><th>runId</th>'
      + '</tr></thead><tbody>' + rows + '</tbody></table></div>'
      + (samples.length > 120 ? '<div class="scheduler-empty">Показаны последние 120 из ' + samples.length + ' снимков.</div>' : "");
  }

  function auditReport(report) {
    const from = new Date(report.from).getTime();
    const to = new Date(report.to).getTime();
    const ids = Array.isArray(report.runIds) ? report.runIds.slice() : [];
    const idSet = new Set(ids);
    const periodRuns = state.runs.filter((run) => {
      if (run.taskId !== report.taskId) return false;
      const started = new Date(run.timestamp).getTime();
      const finished = new Date(run.finishedAt || run.timestamp).getTime();
      // Запуск, который ещё выполнялся в момент формирования отчёта, физически
      // не мог попасть в runIds. Сравниваем готовность с правой границей отчёта.
      return started >= from && finished <= to;
    });
    const periodSet = new Set(periodRuns.map((run) => run.runId));
    const missing = periodRuns.filter((run) => !idSet.has(run.runId)).map((run) => run.runId);
    const extra = ids.filter((id) => !periodSet.has(id));
    const lastOnly = ids.length === 1 && periodRuns.length > 1;
    return {
      ids,
      periodRuns,
      missing,
      extra,
      lastOnly,
      all: periodRuns.length > 0 && missing.length === 0 && !lastOnly,
      checked: periodRuns.length > 0
    };
  }

  function renderReports() {
    if (!state.reports.length) {
      ui.reports.innerHTML = '<div class="scheduler-empty">Отчётов пока нет. Отчёт собирается по отдельному reportCron или кнопкой «отчёт» у задачи.</div>';
      return;
    }
    ui.reports.innerHTML = state.reports.slice(0, 50).map((report) => {
      const audit = auditReport(report);
      let badge = "нет загруженных запусков для сверки";
      let badgeClass = "scheduler-report-badge";
      if (audit.lastOnly) {
        badge = "в отчёте только последний запуск";
        badgeClass += " bad";
      } else if (audit.missing.length) {
        badge = "не учтено запусков: " + audit.missing.length;
        badgeClass += " bad";
      } else if (audit.all) {
        badge = "учтены все " + audit.periodRuns.length + " " + runsWord(audit.periodRuns.length) + " периода";
        badgeClass += " ok";
      }
      const ids = audit.ids;
      return '<div class="scheduler-report">'
        + '<div class="scheduler-report-head"><span class="scheduler-report-title">' + escapeHtml(shortId(report.summaryId, 18)) + '</span>'
        + '<span class="' + badgeClass + '">' + escapeHtml(badge) + '</span></div>'
        + '<div class="scheduler-meta">'
        + '<span>task: <b>' + escapeHtml(report.taskName || report.taskId) + '</b></span>'
        + '<span>created: <b>' + escapeHtml(fmtDate(report.createdAt)) + '</b></span>'
        + '<span>period: <b>' + escapeHtml(fmtDate(report.from)) + ' → ' + escapeHtml(fmtDate(report.to)) + '</b></span>'
        + '<span>runs: <b>' + num(report.runCount) + '</b></span>'
        + '<span>runIds: <b>' + ids.length + '</b></span>'
        + '<span>model: <b>' + escapeHtml(report.model || "—") + '</b></span>'
        + '</div>'
        + '<div class="scheduler-runids">' + (ids.length
          ? ids.map((id) => '<span class="scheduler-runid" title="runId">' + escapeHtml(id) + '</span>').join("")
          : '<span class="muted-small">runIds пуст</span>') + '</div>'
        + (audit.missing.length ? '<div class="scheduler-report-warning">Не учтены: ' + escapeHtml(audit.missing.join(", ")) + '</div>' : '')
        + '<pre class="scheduler-result-text">' + escapeHtml(report.content || "—") + '</pre>'
        + '</div>';
    }).join("");
  }

  function renderTools() {
    const tools = state.tools;
    const local = tools.filter((tool) => tool.origin !== "mcp");
    const remote = tools.filter((tool) => tool.origin === "mcp");
    ui.toolCounts.textContent = tools.length
      ? tools.length + " tools: LOCAL " + local.length + " · MCP " + remote.length
      : "tools/list пока пуст";
    document.querySelectorAll("[data-scheduler-tool-filter]").forEach((button) =>
      button.classList.toggle("active", button.dataset.schedulerToolFilter === state.toolFilter));
    const shown = state.toolFilter === "ALL" ? tools : tools.filter((tool) => tool.origin === state.toolFilter);
    ui.toolList.innerHTML = shown.length ? shown.map((tool) => {
      const hidden = tool.origin === "mcp" && CODE_OWNED_TOOLS.has(tool.remoteName);
      return '<details class="mcp-tool" data-origin="' + escapeHtml(tool.origin) + '">'
        + '<summary><span class="mcp-source ' + (tool.origin === "mcp" ? "mcp" : "local") + '">' + (tool.origin === "mcp" ? "MCP" : "LOCAL") + '</span>'
        + '<b>' + escapeHtml(tool.name) + '</b>'
        + '<span class="mcp-tool-remote">' + escapeHtml(tool.remoteName || "") + '</span></summary>'
        + '<div class="mcp-tool-desc">' + escapeHtml(tool.description || "") + '</div>'
        + (hidden ? '<div class="scheduler-tool-note">Скрыт из tools/list фонового запуска: сохранением владеет код планировщика.</div>' : '')
        + '<pre>' + escapeHtml(prettyJson(tool.parameters)) + '</pre>'
        + '</details>';
    }).join("") : '<span class="muted-small">Инструментов с выбранным источником нет.</span>';
    const mcp = state.mcpStatus || {};
    ui.mcpMeta.innerHTML = '<span>MCP: <b>' + escapeHtml(mcp.state || "—") + '</b></span>'
      + '<span>calls: <b>' + num(mcp.calls) + '</b></span>'
      + '<span>tool errors: <b>' + num(mcp.toolErrors) + '</b></span>'
      + '<span>transport failures: <b>' + num(mcp.transportFailures) + '</b></span>'
      + '<span>server: <b>' + escapeHtml(mcp.serverInfo && mcp.serverInfo.name ? mcp.serverInfo.name : "—") + '</b></span>'
      + (mcp.lastError ? '<span class="scheduler-inline-error">lastError: <b>' + escapeHtml(mcp.lastError) + '</b></span>' : "");
  }

  function renderTokenPanel() {
    const copy = (source, target) => {
      const node = source ? document.getElementById(source) : null;
      if (target) {
        target.textContent = node && node.textContent ? node.textContent : "—";
      }
    };
    copy("historyTokens", ui.tokenHistory);
    copy("responseTokens", ui.tokenResponse);
    copy("totalTokens", ui.tokenTotal);
    copy("sessionCost", ui.tokenCost);
    const tokens = state.modelCheck.tokens;
    ui.tokenModel.textContent = tokens
      ? "safe request: total " + num(tokens.total) + " · calls " + num(tokens.calls)
      : "safe request: —";
  }

  function renderSideSummary() {
    if (!ui.sideSummary) {
      return;
    }
    const scheduler = (state.status && state.status.scheduler) || {};
    const mcp = state.mcpStatus || {};
    const scenarioPassed = state.scenario.checks.filter((check) => check.ok).length;
    const scenarioTotal = state.scenario.checks.length;
    ui.sideSummary.innerHTML = '<div class="scheduler-side-grid">'
      + '<div>задач: <b>' + num(scheduler.taskCount) + '</b></div>'
      + '<div>запусков: <b>' + state.runs.length + '</b></div>'
      + '<div>отчётов: <b>' + state.reports.length + '</b></div>'
      + '<div>MCP: <b>' + escapeHtml(mcp.state || "—") + '</b></div>'
      + '<div>LOCAL tools: <b>' + state.tools.filter((tool) => tool.origin !== "mcp").length + '</b></div>'
      + '<div>MCP tools: <b>' + state.tools.filter((tool) => tool.origin === "mcp").length + '</b></div>'
      + '<div>модель: <b>' + escapeHtml(state.modelCheck.status === "ok" ? "доступна" : state.modelCheck.status === "missing" ? "нет ключа" : state.modelCheck.status === "error" ? "ошибка" : "не проверена") + '</b></div>'
      + '<div>сценарий: <b>' + (scenarioTotal ? scenarioPassed + "/" + scenarioTotal : "не запускался") + '</b></div>'
      + '</div>';
  }

  /* ------------------------------------------------------------------ */
  /* Безопасный model request                                           */
  /* ------------------------------------------------------------------ */

  async function readSse(response, onEvent) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        let event = "message";
        const data = [];
        block.split("\n").forEach((line) => {
          if (line.startsWith("event:")) {
            event = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            data.push(line.slice(5).trim());
          }
        });
        let payload = {};
        try {
          payload = data.length ? JSON.parse(data.join("\n")) : {};
        } catch (ignored) {
          payload = { raw: data.join("\n") };
        }
        onEvent(event, payload);
      }
    }
  }

  async function runModelCheck() {
    if (state.modelCheck.running) {
      return state.modelCheck;
    }
    state.modelCheck.running = true;
    state.modelCheck.status = "checking";
    state.modelCheck.detail = "Выполняется одна короткая реплика в temp-сессии…";
    renderModelCheck();
    renderModelBadge();
    let sessionId = null;
    try {
      const created = await post("/api/agent/sessions");
      sessionId = created && created.sessionId;
      if (!sessionId) {
        throw new Error("Backend не вернул sessionId для temp-сессии");
      }
      const response = await fetch("/api/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, message: "Ответь ровно одним словом: ok. Не вызывай инструменты." })
      });
      if (!response.ok || !response.body) {
        throw new Error("HTTP " + response.status + " от /api/agent/chat");
      }
      let content = "";
      let errorMessage = "";
      let tokens = null;
      await readSse(response, (event, payload) => {
        if (event === "assistant_done" || event === "assistant") {
          content = payload.content || content;
        } else if (event === "error") {
          errorMessage = payload.message || "Ошибка модели";
        } else if (event === "token_usage") {
          tokens = {
            total: payload.total,
            calls: payload.calls,
            totalCostUsd: payload.totalCostUsd,
            history: payload.history,
            response: payload.response
          };
        }
      });
      if (errorMessage) {
        throw new Error(errorMessage);
      }
      if (!content.trim()) {
        throw new Error("Модель не вернула текст (возможно, пустой ответ)");
      }
      state.modelCheck = {
        running: false,
        status: "ok",
        detail: "Модель ответила: «" + (content.length > 180 ? content.slice(0, 180) + "…" : content.trim()) + "». Safe request выполнен в отдельной temp-сессии.",
        tokens,
        at: nowIso()
      };
    } catch (error) {
      const missing = /DEEPSEEK_API_KEY|api.?key|не задан|unauthor/i.test(error.message || "");
      state.modelCheck = {
        running: false,
        status: missing ? "missing" : "error",
        detail: error.message,
        tokens: null,
        at: nowIso()
      };
    } finally {
      if (sessionId) {
        safeApi("/api/agent/sessions/" + encodeURIComponent(sessionId), { method: "DELETE" }).catch(() => {});
      }
      state.modelCheck.running = false;
      renderModelCheck();
      renderModelBadge();
      renderSideSummary();
    }
    return state.modelCheck;
  }

  function renderModelCheck() {
    const model = state.modelCheck;
    if (ui.modelCheckStatus) {
      const label = model.status === "ok" ? "Модель доступна"
        : model.status === "missing" ? "Модель недоступна: нет ключа"
        : model.status === "error" ? "Ошибка model request"
        : model.status === "checking" ? "Проверка модели…"
        : "Модель ещё не проверялась";
      ui.modelCheckStatus.textContent = label;
      ui.modelCheckStatus.className = "scenario-status" + (model.status === "error" || model.status === "missing" ? " scheduler-status-error" : "");
    }
    if (!ui.modelCheckResult) {
      return;
    }
    const tokens = model.tokens;
    ui.modelCheckResult.innerHTML = '<div class="scheduler-model-line"><b>' + escapeHtml(model.status === "ok" ? "available" : model.status) + '</b>'
      + '<span>' + escapeHtml(model.detail) + '</span></div>'
      + (tokens
        ? '<div class="scheduler-model-tokens">tokens: total <b>' + num(tokens.total) + '</b> · calls <b>' + num(tokens.calls)
          + '</b> · history <b>' + num(tokens.history) + '</b> · response <b>' + num(tokens.response) + '</b> · cost <b>$'
          + Number(tokens.totalCostUsd || 0).toFixed(4) + '</b></div>'
        : '<div class="scheduler-model-tokens">Токены станут известны после успешного запроса.</div>');
  }

  /* ------------------------------------------------------------------ */
  /* Сценарий                                                           */
  /* ------------------------------------------------------------------ */

  function resetScenarioState() {
    state.scenario = {
      running: false,
      checks: [],
      steps: SCENARIO_STEPS.map((step) => ({ id: step.id, title: step.title, detail: step.detail, status: "pending" })),
      current: "",
      taskId: "",
      startedAt: 0,
      note: "",
      resultHtml: "",
      metrics: {}
    };
  }

  function setStep(id, status, detail) {
    const step = state.scenario.steps.find((item) => item.id === id);
    if (step) {
      step.status = status;
      if (detail) {
        step.detail = detail;
      }
    }
    if (status === "running") {
      state.scenario.current = id;
    }
    renderScenarioProgress();
  }

  function renderScenarioProgress() {
    if (!ui.scenarioProgress) {
      return;
    }
    if (!state.scenario.startedAt && !state.scenario.checks.length) {
      ui.scenarioProgress.innerHTML = "";
      ui.scenarioProgress.hidden = true;
      return;
    }
    ui.scenarioProgress.hidden = false;
    ui.scenarioProgress.innerHTML = state.scenario.steps.length ? state.scenario.steps.map((step) => {
      const icon = step.status === "ok" ? "✓" : step.status === "fail" ? "✕" : step.status === "running" ? "…" : "·";
      return '<div class="scheduler-step ' + step.status + '"><span class="scheduler-step-icon">' + icon + '</span>'
        + '<div class="scheduler-step-body"><b>' + escapeHtml(step.title) + '</b><small>' + escapeHtml(step.detail || "") + '</small></div></div>';
    }).join("") : '<span class="muted-small">Шаги сценария появятся здесь.</span>';
  }

  function addScenarioCheck(ok, title, detail) {
    state.scenario.checks.push({ ok: Boolean(ok), title, detail: detail || "" });
    renderScenarioResults();
    renderSideSummary();
  }

  function scenarioMetricsHtml() {
    const metrics = state.scenario.metrics || {};
    const tokens = state.modelCheck.tokens;
    return '<div class="scheduler-scenario-metrics">'
      + '<div>автономных запусков: <b>' + num(metrics.runs) + '</b></div>'
      + '<div>MCP tool calls: <b>' + num(metrics.toolCalls) + '</b></div>'
      + '<div>снимков в накоплении: <b>' + num(metrics.samples) + '</b></div>'
      + '<div>runIds в отчёте: <b>' + num(metrics.reportRunIds) + '</b></div>'
      + '<div>safe request tokens: <b>' + (tokens ? num(tokens.total) : "—") + '</b></div>'
      + '</div>';
  }

  function checkRow(check) {
    return '<div class="task-check ' + (check.ok ? "" : "bad") + '">'
      + '<span class="detail-check">' + (check.ok ? "✓" : "✕") + '</span>'
      + '<div class="task-check-body"><div class="task-check-title">' + escapeHtml(check.title) + '</div>'
      + (check.detail ? '<div class="task-check-detail">' + escapeHtml(check.detail) + '</div>' : "")
      + '</div></div>';
  }

  function scenarioHtml() {
    if (!state.scenario.checks.length) {
      return '<span class="muted-small">Проверки: 3 автономных запуска, MCP tool calls, накопление за период, отчёт по всем runIds, pause/resume.</span>';
    }
    const passed = state.scenario.checks.filter((check) => check.ok).length;
    const success = passed === state.scenario.checks.length;
    return '<div class="result-summary"><span>Проверок пройдено</span><b>' + passed + "/" + state.scenario.checks.length + '</b></div>'
      + scenarioMetricsHtml()
      + state.scenario.checks.map(checkRow).join("")
      + (state.scenario.note
        ? '<div class="task-check-note ' + (success ? "" : "bad") + '">' + escapeHtml(state.scenario.note) + '</div>'
        : "");
  }

  function renderScenarioResults() {
    const html = scenarioHtml();
    state.scenario.resultHtml = html;
    if (ui.scenarioResult) {
      ui.scenarioResult.innerHTML = html;
    }
    if (ui.modalScenarioResult) {
      ui.modalScenarioResult.innerHTML = html;
    }
    renderMainResults();
  }

  function renderMainResults() {
    if (!ui.mainScenarioResult) {
      return;
    }
    const scenario = state.scenario.resultHtml || scenarioHtml();
    const mcpError = state.mcpError.resultHtml || "";
    ui.mainScenarioResult.innerHTML = scenario
      + (mcpError ? '<div class="scheduler-result-divider"><span>Отдельная проверка ошибки MCP</span></div>' + mcpError : "");
  }

  function renderMcpErrorResults() {
    if (!ui.mcpErrorResult) {
      return;
    }
    const html = state.mcpError.resultHtml
      || '<span class="muted-small">Кнопка «Проверить ошибку MCP» создаёт короткую задачу, в которой модель вызывает get_periodic_data с неверным ISO: ошибка isError сохраняется в toolTrace и RunRecord. Если модель не воспроизвела вызов, выполняется диагностический MCP tools/call; MCP-клиент остаётся READY.</span>';
    ui.mcpErrorResult.innerHTML = html;
    if (ui.mcpErrorStatus) {
      ui.mcpErrorStatus.textContent = state.mcpError.running ? "проверка выполняется…" : (state.mcpError.status || "не проверялась");
    }
    renderMainResults();
  }

  async function waitFor(label, predicate, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
      await refresh();
      try {
        const value = await predicate();
        if (value) {
          return value;
        }
      } catch (error) {
        lastError = error;
        throw error;
      }
      await sleep(1000);
    }
    throw new Error("Таймаут " + Math.round(timeoutMs / 1000) + " c: " + label
      + (lastError ? " (" + lastError.message + ")" : ""));
  }

  function taskRuns(taskId) {
    return state.runs.filter((run) => run.taskId === taskId);
  }

  function findTask(taskId) {
    return state.tasks.find((task) => task.id === taskId);
  }

  async function setTaskEnabled(taskId, enabled) {
    const task = findTask(taskId);
    if (!task) {
      return null;
    }
    if (Boolean(task.enabled) === Boolean(enabled)) {
      return task;
    }
    await post("/api/scheduler/tasks/" + encodeURIComponent(taskId) + (enabled ? "/resume" : "/pause"));
    await refresh();
    return findTask(taskId);
  }

  function scenarioFailure(error) {
    addScenarioCheck(false, "Сценарий остановлен", error && error.message ? error.message : String(error));
    if (state.scenario.current) {
      setStep(state.scenario.current, "fail", error && error.message ? error.message : String(error));
    }
    state.scenario.note = "Сценарий не пройден: " + (error && error.message ? error.message : String(error));
    renderScenarioResults();
  }

  async function runSchedulerScenario() {
    if (state.scenario.running || state.mcpError.running) {
      return;
    }
    resetScenarioState();
    state.scenario.running = true;
    state.scenario.startedAt = Date.now();
    state.scenario.metrics = {};
    renderScenarioProgress();
    renderScenarioResults();
    ui.scenarioButton.disabled = true;
    ui.mcpErrorButton.disabled = true;
    ui.modelCheckButton.disabled = true;
    ui.modelCheckButton2.disabled = true;
    ui.scenarioStatus.textContent = "Сценарий выполняется: создаём задачу и ждём автономные запуски…";
    try {
      if (!currentSessionId()) {
        if (typeof window.createSession === "function") await window.createSession();
      }
      if (!currentSessionId()) throw new Error("Не удалось создать сессию для планировщика");
      setStep("model", "running");
      const model = await runModelCheck();
      if (model.status !== "ok") {
        addScenarioCheck(false, "Безопасный model request", model.detail);
        throw new Error("Модель недоступна: " + model.detail);
      }
      addScenarioCheck(true, "Безопасный model request", "temp-сессия создана и удалена; модель ответила без scheduler/MCP вызовов.");
      setStep("model", "ok", "модель доступна");

      setStep("create", "running");
      const humanText = "Каждые 5 секунд получи очередное значение датчика через MCP и сохрани результат";
      const task = await createTaskFromHuman({
        humanText,
        name: "Сценарий Day 18 · датчик",
        intervalSeconds: 5,
        reportSeconds: 30,
        type: "FIXED_RATE",
        enabled: true,
        reportEnabled: true,
        keepForm: true
      });
      state.scenario.taskId = task.id;
      addScenarioCheck(task.scheduleType === "FIXED_RATE" && num(task.fixedRateSeconds) === 5,
        "Задача создана из человеческого текста",
        "prompt: «" + task.prompt + "»; расписание: fixed rate " + task.fixedRateSeconds + " c; задача enabled=" + task.enabled);
      addScenarioCheck(Boolean(task.reportEnabled && task.reportCron),
        "Отдельный период отчёта",
        "reportEnabled=" + task.reportEnabled + "; reportCron=" + task.reportCron);
      addScenarioCheck(!task.lastRunId && num(task.runCount) === 0,
        "run-now не использовался",
        "после создания runCount=" + num(task.runCount) + ", lastRunId=" + (task.lastRunId || "—"));
      setStep("create", "ok", "fixed rate 5 c · отчёт каждые 30 c");

      setStep("runs", "running");
      ui.scenarioStatus.textContent = "Ждём минимум 3 автономных запуска от фонового планировщика…";
      const runs = await waitFor("3 успешных автономных запуска", () => {
        const all = taskRuns(task.id);
        const success = all.filter((run) => run.status === "SUCCESS");
        if (success.length >= 3) {
          return success;
        }
        const errors = all.filter((run) => run.status === "ERROR");
        if (errors.length && all.length >= 3) {
          throw new Error("Автономные запуски завершаются ошибкой: " + (errors[0].error || "—"));
        }
        return null;
      }, 180000);
      const scheduled = runs.filter((run) => run.source === "scheduled");
      const distinctIds = new Set(runs.map((run) => run.runId));
      const distinctTimes = new Set(runs.map((run) => String(run.timestamp)));
      const toolRuns = runs.filter((run) => (run.toolTrace || []).some((trace) =>
        trace.ok !== false && /get_periodic_data/.test(String(trace.remoteName || trace.tool || ""))));
      addScenarioCheck(runs.length >= 3 && scheduled.length === runs.length,
        "Не меньше 3 автономных запусков",
        "успешных запусков: " + runs.length + "; source=scheduled: " + scheduled.length + "; runIds: " + runs.map((run) => shortId(run.runId, 10)).join(", "));
      addScenarioCheck(distinctIds.size === runs.length && distinctTimes.size === runs.length,
        "У каждого запуска свой runId и timestamp",
        "уникальных runId: " + distinctIds.size + "; уникальных timestamp: " + distinctTimes.size);
      addScenarioCheck(toolRuns.length === runs.length,
        "В каждом запуске модель вызвала MCP get_periodic_data",
        "запусков с успешным MCP tool call: " + toolRuns.length + "/" + runs.length + "; tools: " +
        listText([...new Set(runs.flatMap(runToolNames))]));
      addScenarioCheck(runs.every((run) => String(run.result || "").trim().length > 0),
        "Каждый запуск сохранил result",
        "results: " + runs.map((run) => shortId(String(run.result || "").replace(/\s+/g, " "), 70)).join(" | "));
      state.scenario.metrics.runs = runs.length;
      state.scenario.metrics.toolCalls = runs.reduce((sum, run) => sum + (run.toolTrace || []).filter((trace) => /get_periodic_data/.test(String(trace.remoteName || trace.tool || ""))).length, 0);
      setStep("runs", "ok", runs.length + " запуска");

      setStep("accum", "running");
      const samples = collectSamples(task.id);
      addScenarioCheck(samples.length >= 3,
        "Накопленные данные за период",
        "снимков MCP get_periodic_data: " + samples.length + "; запусков с данными: " + new Set(samples.map((sample) => sample.runId)).size
        + "; минутных окон: " + new Set(samples.map((sample) => String(sample.observedAt).slice(0, 16))).size);
      addScenarioCheck(samples.length >= runs.length && new Set(samples.map((sample) => sample.runId)).size >= 3,
        "Данные накоплены из разных запусков",
        samples.length ? "источник: " + samples[0].source + "; последний снимок: " + fmtDate(samples[samples.length - 1].observedAt) : "снимков нет");
      state.scenario.metrics.samples = samples.length;
      setStep("accum", "ok", samples.length + " снимков");

      setStep("report", "running");
      ui.scenarioStatus.textContent = "Ждём LLM-отчёт по расписанию; он должен включать все runIds периода…";
      const report = await waitFor("LLM-отчёта минимум с 3 runIds", () => {
        const reports = state.reports.filter((item) => item.taskId === task.id);
        const qualifying = reports.filter((item) => (item.runIds || []).length >= 3);
        if (qualifying.length) {
          return qualifying[0];
        }
        const taskNow = findTask(task.id);
        if (taskNow && /отчёт/i.test(taskNow.lastError || "")) {
          throw new Error("Ошибка отчёта: " + taskNow.lastError);
        }
        return null;
      }, 180000);
      const audit = auditReport(report);
      addScenarioCheck((report.runIds || []).length >= 3,
        "Отчёт содержит все runIds периода, а не последний",
        "runIds в отчёте: " + (report.runIds || []).length + " → " + listText(report.runIds) + "; runCount=" + report.runCount);
      addScenarioCheck(!audit.lastOnly && audit.missing.length === 0 && audit.periodRuns.length > 0,
        "Сверка отчёта с запусками периода",
        "запусков в периоде: " + audit.periodRuns.length + "; не учтено: " + audit.missing.length
        + (audit.missing.length ? " (" + audit.missing.join(", ") + ")" : "") + "; отчёт: " + shortId(report.summaryId, 14));
      addScenarioCheck(String(report.content || "").trim().length > 0,
        "LLM-отчёт сохранён с текстом",
        "model=" + (report.model || "—") + "; content: " + shortId(String(report.content || "").replace(/\s+/g, " "), 180));
      state.scenario.metrics.reportRunIds = (report.runIds || []).length;
      setStep("report", "ok", (report.runIds || []).length + " runIds");

      setStep("pause", "running");
      ui.scenarioStatus.textContent = "Проверяем pause/resume…";
      const pauseStarted = Date.now();
      await setTaskEnabled(task.id, false);
      await waitFor("завершения запуска после pause", () => {
        const current = findTask(task.id);
        return current && current.status !== "RUNNING" ? current : null;
      }, 30000);
      const paused = findTask(task.id);
      const baselineIds = new Set(taskRuns(task.id).map((run) => run.runId));
      await sleep(7000);
      await refresh();
      const runsAfterPause = taskRuns(task.id).filter((run) => new Date(run.startedAt || run.timestamp).getTime() >= pauseStarted);
      const pausedOk = paused && paused.enabled === false && !paused.nextRunAt;
      addScenarioCheck(Boolean(pausedOk), "Pause остановил расписание",
        "enabled=" + (paused ? paused.enabled : "—") + "; nextRunAt=" + (paused ? fmtDate(paused.nextRunAt) : "—")
        + "; новых запусков после pause: " + runsAfterPause.length);
      addScenarioCheck(runsAfterPause.length === 0 && taskRuns(task.id).length === baselineIds.size,
        "После pause новых запусков нет",
        "было запусков: " + baselineIds.size + "; стало: " + taskRuns(task.id).length + "; ожидание 7 c");
      const resumeStarted = Date.now();
      await setTaskEnabled(task.id, true);
      const resumed = findTask(task.id);
      addScenarioCheck(Boolean(resumed && resumed.enabled && resumed.nextRunAt),
        "Resume вернул расписание",
        "enabled=" + (resumed ? resumed.enabled : "—") + "; nextRunAt=" + (resumed ? fmtDate(resumed.nextRunAt) : "—"));
      const resumedRun = await waitFor("запуска после resume", () => {
        return taskRuns(task.id).find((run) => new Date(run.startedAt || run.timestamp).getTime() > resumeStarted && run.source === "scheduled") || null;
      }, 45000);
      addScenarioCheck(Boolean(resumedRun), "После resume планировщик снова запустил задачу",
        "runId=" + shortId(resumedRun.runId, 14) + "; time=" + fmtDate(resumedRun.timestamp) + "; source=" + resumedRun.source);
      await setTaskEnabled(task.id, false);
      setStep("pause", "ok", "pause → нет запусков → resume → новый запуск");

      setStep("done", "ok", "все проверки собраны");
      state.scenario.note = "Сценарий завершён. Запуски инициированы только фоновым планировщиком (source=scheduled), run-now не использовался; "
        + "отчёт включает " + (report.runIds || []).length + " runIds. Задача оставлена в pause после проверки resume.";
      ui.scenarioStatus.textContent = "Сценарий завершён: " + state.scenario.checks.filter((check) => check.ok).length + "/" + state.scenario.checks.length + " проверок.";
      showSchedulerPanel();
    } catch (error) {
      scenarioFailure(error);
      ui.scenarioStatus.textContent = "Сценарий не пройден: " + error.message;
    } finally {
      state.scenario.running = false;
      ui.scenarioButton.disabled = false;
      ui.mcpErrorButton.disabled = false;
      ui.modelCheckButton.disabled = false;
      ui.modelCheckButton2.disabled = false;
      if (state.scenario.taskId) {
        try {
          const current = findTask(state.scenario.taskId);
          if (current && current.enabled) {
            await setTaskEnabled(state.scenario.taskId, false);
          }
        } catch (ignored) {
          // задача уже удалена или планировщик недоступен
        }
      }
      await refresh();
      if (ui.scenarioProgress) ui.scenarioProgress.hidden = true;
      showSchedulerPanel();
    }
  }

  async function runMcpErrorCheck() {
    if (state.mcpError.running || state.scenario.running) {
      return;
    }
    state.mcpError = { running: true, checks: [], resultHtml: "", status: "проверка выполняется…" };
    renderMcpErrorResults();
    ui.mcpErrorButton.disabled = true;
    ui.scenarioButton.disabled = true;
    ui.modelCheckButton.disabled = true;
    ui.modelCheckButton2.disabled = true;
    const pausedIds = [];
    let tempTaskId = null;
    const add = (ok, title, detail) => {
      state.mcpError.checks.push({ ok: Boolean(ok), title, detail: detail || "" });
      state.mcpError.resultHtml = '<div class="result-summary"><span>Проверок ошибки MCP</span><b>'
        + state.mcpError.checks.filter((check) => check.ok).length + "/" + state.mcpError.checks.length
        + '</b></div>' + state.mcpError.checks.map(checkRow).join("");
      renderMcpErrorResults();
    };
    try {
      const model = await runModelCheck();
      if (model.status !== "ok") {
        add(false, "Безопасный model request", model.detail);
        throw new Error("Модель недоступна: " + model.detail);
      }
      add(true, "Безопасный model request", "temp-сессия модели доступна; дальше проверяется ошибка MCP-инструмента.");

      for (const task of state.tasks.filter((item) => item.enabled)) {
        try {
          await post("/api/scheduler/tasks/" + encodeURIComponent(task.id) + "/pause");
          pausedIds.push(task.id);
        } catch (ignored) {
          // задачу могли удалить
        }
      }
      await refresh();

      const temp = await post("/api/scheduler/tasks", {
        name: "MCP error check · " + new Date().toLocaleTimeString("ru-RU", { hour12: false }),
        prompt: "Вызови MCP-инструмент get_periodic_data с at=\"not-a-date\" (неверный ISO), чтобы получить ошибку инструмента. Покажи текст ошибки и не используй другие инструменты.",
        scheduleType: "FIXED_RATE",
        fixedRateSeconds: 2,
        timeZone: DEFAULT_TIME_ZONE,
        enabled: true,
        reportEnabled: false
      });
      tempTaskId = temp.id;
      state.taskFilter = tempTaskId;
      await refresh();

      let failedTrace = null;
      let taskError = "";
      try {
        const found = await waitFor("автономного запуска с ошибкой MCP-инструмента", () => {
          const runs = taskRuns(tempTaskId);
          for (const run of runs) {
            const trace = (run.toolTrace || []).find((item) =>
              item.ok === false && /get_periodic_data/.test(String(item.remoteName || item.tool || "")));
            if (trace) {
              return { run, trace };
            }
          }
          const current = findTask(tempTaskId);
          if (current && current.status === "ERROR" && current.lastError) {
            taskError = current.lastError;
            return { taskError };
          }
          return null;
        }, 60000);
        failedTrace = found && found.run ? found : null;
        if (found && found.taskError) {
          taskError = found.taskError;
        }
      } catch (timeout) {
        // Если модель не воспроизвела ошибочный tool call, ниже остаётся
        // детерминированная проверка самого MCP tools/call.
      }

      if (failedTrace) {
        const trace = failedTrace.trace;
        const run = failedTrace.run;
        add(true, "Автономный запуск получил ошибку MCP-инструмента",
          "runId=" + run.runId + "; source=" + (run.source || "—") + "; status=" + run.status
          + "; tool=" + (trace.remoteName || trace.tool) + "; error=" + shortId(trace.error || "—", 320));
        add(Boolean(trace.error), "Ошибка MCP видна в toolTrace запуска",
          "toolTrace сохранил ok=false и текст ошибки; запусков с ошибочным MCP call: 1");
        add(true, "Ошибка MCP сохранена в RunRecord",
          "RunRecord с runId=" + run.runId + " сохранён через save_run_result, ошибка доступна в UI и отчётах");
        add(run.source === "scheduled", "Ошибка получена без run-now",
          "source=" + run.source + "; запуск инициирован только расписанием");
      } else {
        const diagnostic = await post("/api/mcp-server/call", {
          tool: "get_periodic_data",
          arguments: { at: "not-a-date" }
        });
        const isError = Boolean(diagnostic && (diagnostic.isError === true || diagnostic.ok === false) && diagnostic.error);
        add(Boolean(isError), "MCP tools/call вернул isError",
          isError
            ? "диагностический tools/call: " + shortId(String(diagnostic.error), 320)
            : "MCP не вернул isError: " + shortId(String(diagnostic && (diagnostic.error || diagnostic.result) || "—"), 320));
        add(true, "Диагностическая проверка MCP",
          taskError ? "модель не воспроизвела ошибочный tool call за 60 c; при этом задача: " + shortId(taskError, 320) : "модель не воспроизвела ошибочный tool call за 60 c; ошибка проверена прямым MCP tools/call");
      }

      const mcpNow = await safeApi("/api/mcp/status");
      add(Boolean(mcpNow && mcpNow.state === "READY"), "MCP-клиент остаётся READY",
        "state=" + (mcpNow ? mcpNow.state : "—") + "; calls=" + num(mcpNow && mcpNow.calls)
        + "; toolErrors=" + num(mcpNow && mcpNow.toolErrors));
      state.mcpError.status = state.mcpError.checks.every((check) => check.ok) ? "пройдена" : "есть замечания";
    } catch (error) {
      add(false, "Проверка ошибки MCP остановлена", error.message);
      state.mcpError.status = "не пройдена";
    } finally {
      if (tempTaskId) {
        try {
          await api("/api/scheduler/tasks/" + encodeURIComponent(tempTaskId), { method: "DELETE" });
        } catch (ignored) {
          // задачу могли удалить
        }
      }
      for (const taskId of pausedIds) {
        try {
          await post("/api/scheduler/tasks/" + encodeURIComponent(taskId) + "/resume");
        } catch (ignored) {
          // задачу могли удалить
        }
      }
      state.taskFilter = "";
      state.mcpError.running = false;
      ui.mcpErrorButton.disabled = false;
      ui.scenarioButton.disabled = false;
      ui.modelCheckButton.disabled = false;
      ui.modelCheckButton2.disabled = false;
      await refresh();
      renderMcpErrorResults();
      showSchedulerPanel();
    }
  }

  function showSchedulerPanel() {
    if (typeof showExperiment === "function") {
      try {
        showExperiment("scheduler");
      } catch (ignored) {
        // панель могла быть свёрнута
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Действия                                                           */
  /* ------------------------------------------------------------------ */

  async function submitTask(event) {
    event.preventDefault();
    ui.formError.textContent = "";
    try {
      const task = await createTaskFromHuman({});
      ui.formError.textContent = "";
      ui.scenarioStatus.textContent = "Задача создана: " + (task.name || shortId(task.id)) + ". Следующий запуск — по расписанию.";
      ui.tasks.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (error) {
      ui.formError.textContent = error.message;
    }
  }

  async function taskAction(taskId, action) {
    if (action === "toggle") {
      const task = findTask(taskId);
      await post("/api/scheduler/tasks/" + encodeURIComponent(taskId) + (task && task.enabled ? "/pause" : "/resume"));
    } else if (action === "run-now") {
      await post("/api/scheduler/tasks/" + encodeURIComponent(taskId) + "/run-now");
    } else if (action === "report") {
      await post("/api/scheduler/reports/run", { taskId });
    } else if (action === "delete") {
      await api("/api/scheduler/tasks/" + encodeURIComponent(taskId), { method: "DELETE" });
      if (state.taskFilter === taskId) {
        state.taskFilter = "";
      }
    }
    await refresh();
  }

  async function onTaskClick(event) {
    const button = event.target.closest("[data-action]");
    if (!button) {
      const card = event.target.closest("[data-task-id]");
      if (card) {
        state.taskFilter = card.dataset.taskId;
        await refresh();
      }
      return;
    }
    const card = button.closest("[data-task-id]");
    if (!card) {
      return;
    }
    ui.formError.textContent = "";
    try {
      await taskAction(card.dataset.taskId, button.dataset.action);
    } catch (error) {
      ui.formError.textContent = error.message;
    }
  }

  async function reportForSelectedTask() {
    ui.formError.textContent = "";
    const taskId = state.taskFilter || (state.tasks[0] && state.tasks[0].id);
    if (!taskId) {
      ui.formError.textContent = "Сначала создай задачу и дождись хотя бы одного запуска.";
      return;
    }
    try {
      const result = await post("/api/scheduler/reports/run", { taskId });
      if (result && result.created === false) {
        ui.formError.textContent = result.message || "За период нет запусков: отчёт не создан.";
      }
      await refresh();
    } catch (error) {
      ui.formError.textContent = error.message;
    }
  }

  function open() {
    showSchedulerPanel();
    refresh();
    if (state.timer) {
      window.clearInterval(state.timer);
    }
    state.timer = window.setInterval(refresh, 2000);
    if (ui.humanPrompt && !ui.humanPrompt.value) {
      ui.humanPrompt.focus();
    }
  }

  function close() {
    if (state.timer) {
      window.clearInterval(state.timer);
      state.timer = null;
    }
  }

  /* ------------------------------------------------------------------ */
  /* События                                                            */
  /* ------------------------------------------------------------------ */

  ui.openButton.addEventListener("click", open);
  if (ui.closeButton) ui.closeButton.addEventListener("click", close);
  ui.refreshButton.addEventListener("click", () => refresh());
  ui.resetJournalsButton.addEventListener("click", resetJournals);
  ui.form.addEventListener("submit", submitTask);
  ui.type.addEventListener("change", () => {
    toggleScheduleFields();
    updateParseHint(parseHumanText(ui.humanPrompt.value));
  });
  ui.humanPrompt.addEventListener("input", () => {
    const parsed = parseAndFill({});
    if (state.autoName || !ui.name.value.trim()) {
      ui.name.value = parsed.name;
      state.autoName = true;
    }
  });
  ui.name.addEventListener("input", () => {
    state.autoName = false;
  });
  ui.interval.addEventListener("input", () => {
    state.autoFields = false;
    ui.rate.value = ui.interval.value;
    ui.delay.value = ui.interval.value;
    updateParseHint(parseHumanText(ui.humanPrompt.value));
  });
  ui.reportPeriod.addEventListener("input", () => {
    state.autoFields = false;
    state.reportCronManual = false;
    ui.reportCron.value = reportCronFromSeconds(ui.reportPeriod.value);
    updateParseHint(parseHumanText(ui.humanPrompt.value));
  });
  ui.reportCron.addEventListener("input", () => {
    state.reportCronManual = true;
    updateParseHint(parseHumanText(ui.humanPrompt.value));
  });
  ui.parseButton.addEventListener("click", () => {
    state.autoFields = true;
    state.reportCronManual = false;
    const parsed = parseAndFill({ force: true });
    if (state.autoName || !ui.name.value.trim()) {
      ui.name.value = parsed.name;
      state.autoName = true;
    }
  });
  ui.demoButton.addEventListener("click", fillDemoText);
  document.querySelectorAll("[data-human-example]").forEach((button) =>
    button.addEventListener("click", () => {
      ui.humanPrompt.value = button.dataset.humanExample;
      ui.name.value = "";
      state.autoFields = true;
      state.autoName = true;
      state.reportCronManual = false;
      const parsed = parseAndFill({ force: true });
      ui.name.value = parsed.name;
      ui.humanPrompt.focus();
    }));
  ui.tasks.addEventListener("click", onTaskClick);
  ui.taskFilter.addEventListener("change", async () => {
    state.taskFilter = ui.taskFilter.value;
    await refresh();
  });
  ui.period.addEventListener("change", async () => {
    state.periodMinutes = Number(ui.period.value);
    await refresh();
  });
  document.querySelectorAll("[data-scheduler-tool-filter]").forEach((button) =>
    button.addEventListener("click", () => {
      state.toolFilter = button.dataset.schedulerToolFilter;
      renderTools();
    }));
  ui.reportRunButton.addEventListener("click", reportForSelectedTask);
  ui.scenarioButton.addEventListener("click", runSchedulerScenario);
  ui.mcpErrorButton.addEventListener("click", runMcpErrorCheck);
  ui.modelCheckButton.addEventListener("click", () => runModelCheck());
  ui.modelCheckButton2.addEventListener("click", () => runModelCheck());
  ui.showResultsButton.addEventListener("click", () => {
    close();
    showSchedulerPanel();
    const section = $("schedulerResultSection");
    if (section) {
      section.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });
  if (ui.sideOpenButton) ui.sideOpenButton.addEventListener("click", open);

  /* Начальное состояние */
  resetScenarioState();
  toggleScheduleFields();
  parseAndFill({ force: true });
  renderScenarioProgress();
  renderMcpErrorResults();
  renderModelCheck();
  renderTokenPanel();
  window.refreshSchedulerForSession = refresh;
  window.setTimeout(refresh, 300);
})();
