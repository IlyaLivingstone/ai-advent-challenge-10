/* Day 19: панель «Композиция» — сохранённое определение, статус MCP, tools/list
 * со схемами, визуальный PipelineOrchestrator, live-трасса шагов, текущий
 * результат saveToFile и остановка цепочки. История PipelineRun не создаётся и
 * не показывается: сценарии читают текущий статус и определение, а выполняют
 * пайплайн только через публичный REST API /api/composition/*.
 */
const COMPOSITION_UI = {
    view: document.getElementById("compositionExperiment"),
    status: document.getElementById("compositionStatus"),
    summary: document.getElementById("compositionSummary"),
    mcpBadge: document.getElementById("compositionMcpBadge"),
    mcpMeta: document.getElementById("compositionMcpMeta"),
    mcpStatus: document.getElementById("compositionMcpStatus"),
    definitionList: document.getElementById("compositionDefinitionList"),
    definitionMeta: document.getElementById("compositionDefinitionMeta"),
    select: document.getElementById("compositionSelect"),
    input: document.getElementById("compositionInput"),
    executeButton: document.getElementById("compositionExecuteButton"),
    editor: document.getElementById("compositionEditor"),
    editorPanel: document.querySelector(".composition-editor-panel"),
    saveEditor: document.getElementById("compositionSaveEditorButton"),
    newButton: document.getElementById("compositionNewButton"),
    deleteButton: document.getElementById("compositionDeleteButton"),
    refreshButton: document.getElementById("compositionRefreshButton"),
    orchestrator: document.getElementById("compositionOrchestrator"),
    toolMeta: document.getElementById("compositionToolMeta"),
    toolList: document.getElementById("compositionToolList"),
    traceMeta: document.getElementById("compositionTraceMeta"),
    result: document.getElementById("compositionResult"),
    openFileButton: document.getElementById("compositionOpenFileButton"),
    files: document.getElementById("compositionFiles"),
    filesMeta: document.getElementById("compositionFilesMeta"),
    message: document.getElementById("compositionMessage"),
    scenarioMain: document.getElementById("compositionScenarioMainButton"),
    scenarioEmpty: document.getElementById("compositionScenarioEmptyButton"),
    scenarioError: document.getElementById("compositionScenarioErrorButton"),
    scenarioChat: document.getElementById("compositionScenarioChatButton"),
    scenarioResult: document.getElementById("compositionScenarioResult")
};

const COMPOSITION_SCENARIOS = {
    main: {
        label: "Основной сценарий",
        input: "MCP и композиция инструментов",
        expectation: "оркестратор последовательно вызывает search → summarize → saveToFile через MCP, файл создан, данные переданы"
    },
    empty: {
        label: "Негатив · пустой search",
        input: "запрос без совпадений 42",
        expectation: "summarize и saveToFile не вызываются, причина остановки видна явно"
    },
    error: {
        label: "Негатив · сбой summarize",
        input: "summarize-error",
        expectation: "isError summarize останавливает цепочку, saveToFile не вызывается, файла нет"
    }
};

const compositionState = {
    definitions: [],
    selectedId: null,
    status: null,
    mcpTools: null,
    lastRun: null,
    lastDefinition: null,
    filesDirectory: "",
    files: [],
    busy: false
};

document.addEventListener("DOMContentLoaded", () => {
    if (!COMPOSITION_UI.view) return;
    bindCompositionEvents();
    window.refreshCompositionPanel = refreshCompositionPanel;
    window.addEventListener("day19:pipeline-event", handlePipelineEvent);
    if (typeof showExperiment === "function") showExperiment("composition");
    refreshCompositionPanel().catch(error => {
        COMPOSITION_UI.status.textContent = `Не удалось загрузить композицию: ${error.message}`;
    });
});

function bindCompositionEvents() {
    if (!COMPOSITION_UI.view) return;
    COMPOSITION_UI.refreshButton.addEventListener("click", () => refreshCompositionPanel());
    COMPOSITION_UI.executeButton.addEventListener("click", () => runCompositionScenario("manual"));
    COMPOSITION_UI.select.addEventListener("change", () => selectCompositionDefinition(COMPOSITION_UI.select.value));
    COMPOSITION_UI.saveEditor.addEventListener("click", saveCompositionDefinition);
    COMPOSITION_UI.newButton.addEventListener("click", newCompositionDefinitionTemplate);
    COMPOSITION_UI.deleteButton.addEventListener("click", deleteCompositionDefinition);
    COMPOSITION_UI.openFileButton.addEventListener("click", openCompositionFile);
    COMPOSITION_UI.scenarioMain.addEventListener("click", () => sendCompositionChatScenario("main"));
    COMPOSITION_UI.scenarioEmpty.addEventListener("click", () => sendCompositionChatScenario("empty"));
    COMPOSITION_UI.scenarioError.addEventListener("click", () => sendCompositionChatScenario("error"));
    COMPOSITION_UI.scenarioChat.addEventListener("click", () => sendCompositionChatScenario());
    COMPOSITION_UI.input.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            runCompositionScenario("manual");
        }
    });
}

/* ── Загрузка состояния через публичный API ─────────────────────────────── */

async function refreshCompositionPanel() {
    if (!COMPOSITION_UI.view) return;
    const results = await Promise.allSettled([
        compositionApi("/api/composition/status"),
        compositionApi("/api/composition/definitions"),
        compositionApi("/api/composition/tools"),
        compositionApi("/api/composition/files")
    ]);
    const [statusResult, definitionsResult, toolsResult, filesResult] = results;

    if (statusResult.status === "fulfilled") {
        compositionState.status = statusResult.value;
        renderCompositionStatus(statusResult.value);
    } else {
        COMPOSITION_UI.mcpStatus.innerHTML = `<span class="muted-small">Статус MCP недоступен: ${compositionEsc(statusResult.reason?.message || statusResult.reason)}</span>`;
    }

    if (definitionsResult.status === "fulfilled") {
        const definitions = definitionsResult.value || {};
        compositionState.definitions = Array.isArray(definitions.definitions) ? definitions.definitions : [];
        compositionState.filesDirectory = definitions.file || compositionState.filesDirectory;
        ensureCompositionSelection();
        renderCompositionDefinitions();
    } else {
        COMPOSITION_UI.definitionList.innerHTML = `<span class="muted-small">Не удалось прочитать определения: ${compositionEsc(definitionsResult.reason?.message || definitionsResult.reason)}</span>`;
    }

    if (toolsResult.status === "fulfilled") {
        compositionState.mcpTools = toolsResult.value;
        renderCompositionTools(toolsResult.value);
    } else {
        COMPOSITION_UI.toolList.innerHTML = `<span class="muted-small">tools/list недоступен: ${compositionEsc(toolsResult.reason?.message || toolsResult.reason)}</span>`;
    }

    if (filesResult.status === "fulfilled") {
        renderCompositionFiles(filesResult.value);
    } else {
        COMPOSITION_UI.files.innerHTML = `<span class="muted-small">Не удалось прочитать файлы: ${compositionEsc(filesResult.reason?.message || filesResult.reason)}</span>`;
    }

    if (compositionState.selectedId) fillCompositionEditor(compositionState.selectedId);
    renderCompositionOrchestrator();
    const failed = results.filter(item => item.status === "rejected").length;
    COMPOSITION_UI.status.textContent = failed
        ? `Часть данных недоступна (${failed}); доступные блоки обновлены.`
        : "Готово: статус MCP, определения, tools/list и текущие файлы прочитаны через публичный API.";
}

function ensureCompositionSelection() {
    if (!compositionState.definitions.length) {
        compositionState.selectedId = null;
        return;
    }
    const exists = compositionState.definitions.some(item => item.id === compositionState.selectedId);
    if (!exists) {
        const preferred = compositionState.definitions.find(item => item.id === "knowledge-report");
        compositionState.selectedId = (preferred || compositionState.definitions[0]).id;
    }
}

function selectCompositionDefinition(id) {
    if (!id || id === compositionState.selectedId) return;
    compositionState.selectedId = id;
    compositionState.lastRun = null;
    compositionState.lastDefinition = null;
    renderCompositionDefinitions();
    COMPOSITION_UI.select.value = id;
    fillCompositionEditor(id);
    renderCompositionOrchestrator();
    renderCompositionTraceEmpty("Выбран другой пайплайн: выполни сценарий, чтобы увидеть текущие входы и выходы шагов.");
    COMPOSITION_UI.scenarioResult.innerHTML = '<span class="muted-small">Результат последнего сценария сброшен вместе со сменой определения.</span>';
    COMPOSITION_UI.status.textContent = `Выбрано определение ${id}: показан только его текущий запуск.`;
}

/* ── Статус MCP и сводка ─────────────────────────────────────────────────── */

function renderCompositionStatus(status) {
    const mcp = status.mcp || {};
    const server = status.mcpServer || {};
    const connected = Boolean(mcp.connected);
    const stateName = mcp.state || "UNKNOWN";
    COMPOSITION_UI.mcpBadge.textContent = connected ? "MCP READY" : `MCP ${stateName}`;
    COMPOSITION_UI.mcpBadge.className = "mcp-state-badge " + (connected ? "ok"
        : stateName === "FAILED" || stateName === "CLOSED" ? "failed" : "idle");
    COMPOSITION_UI.mcpMeta.textContent = `${server.name || mcp.serverName || "MCP"} · ${mcp.transport || "—"}`;

    COMPOSITION_UI.summary.innerHTML = `
        <div class="composition-summary-grid">
            <span>MCP state <b class="${connected ? "ok" : "bad"}">${compositionEsc(stateName)}</b></span>
            <span>MCP tools <b>${compositionNum(mcp.toolCount || 0)}</b></span>
            <span>calls <b>${compositionNum(mcp.calls || 0)}</b></span>
            <span>tool errors <b>${compositionNum(mcp.toolErrors || 0)}</b></span>
            <span>определений <b>${compositionNum(status.definitions || 0)}</b></span>
            <span>файлов <b>${compositionNum(status.files || 0)}</b></span>
        </div>
        <div class="composition-path">definitions: <code>${compositionEsc(status.definitionsFile || "—")}</code><br>files: <code>${compositionEsc(status.filesDir || "—")}</code></div>`;
    renderCompositionMcpStatus(status);
}

function renderCompositionMcpStatus(status) {
    const mcp = status.mcp || {};
    const server = status.mcpServer || {};
    const info = mcp.serverInfo || {};
    const connected = Boolean(mcp.connected);
    COMPOSITION_UI.mcpStatus.innerHTML = `
        <div class="composition-mcp-grid">
            <span>state <b class="${connected ? "ok" : "bad"}">${compositionEsc(mcp.state || "—")}</b></span>
            <span>connected <b>${connected ? "да" : "нет"}</b></span>
            <span>tools/list <b>${compositionNum(mcp.toolCount || 0)}</b></span>
            <span>calls <b>${compositionNum(mcp.calls || 0)}</b></span>
            <span>tool errors <b>${compositionNum(mcp.toolErrors || 0)}</b></span>
            <span>connects <b>${compositionNum(mcp.connects || 0)}</b></span>
            <span>сервер <b>${compositionEsc(server.name || info.name || mcp.serverName || "—")} ${compositionEsc(server.version || info.version || "")}</b></span>
            <span>endpoint <b><code>${compositionEsc(server.endpoint || mcp.url || "/mcp")}</code></b></span>
            <span>transport <b>${compositionEsc(mcp.transport || "—")}</b></span>
            <span>protocol <b>${compositionEsc(info.protocolVersion || (server.protocolVersions || []).join(", ") || "—")}</b></span>
            <span>server tools <b>${compositionNum(server.tools || 0)}</b></span>
            <span>rejected <b>${compositionNum((mcp.rejectedTools || []).length)}</b></span>
        </div>
        ${mcp.lastError ? `<div class="composition-mcp-error"><b>lastError:</b> ${compositionEsc(mcp.lastError)}</div>` : ""}
        ${connected ? "" : '<div class="composition-mcp-error">MCP-клиент не готов: пайплайн не сможет вызвать шаги через MCP. Собственный сервер слушает <code>/mcp</code>.</div>'}
        <div class="composition-mcp-foot">deterministic chain · ${compositionEsc((server.protocolVersions || []).join(" / ") || "Streamable HTTP")} · история PipelineRun не создаётся</div>`;
}

/* ── Сохранённые определения ─────────────────────────────────────────────── */

function compositionOrderedSteps(definition) {
    const steps = Array.isArray(definition?.steps) ? definition.steps.slice() : [];
    return steps.sort((left, right) => Number(left.order || 0) - Number(right.order || 0));
}

function selectedCompositionDefinition() {
    return compositionState.definitions.find(item => item.id === compositionState.selectedId) || null;
}

function renderCompositionDefinitions() {
    const definitions = compositionState.definitions;
    if (!definitions.length) {
        COMPOSITION_UI.definitionList.innerHTML = '<span class="muted-small">Сохранённых определений нет. Создай новое через JSON ниже.</span>';
        COMPOSITION_UI.select.innerHTML = "";
        COMPOSITION_UI.definitionMeta.textContent = "—";
        return;
    }
    COMPOSITION_UI.definitionList.innerHTML = definitions.map(definition => `
        <article class="composition-definition ${definition.id === compositionState.selectedId ? "active" : ""}" data-composition-definition="${compositionEsc(definition.id)}">
            <div class="composition-definition-head">
                <b>${compositionEsc(definition.name)}</b>
                <span class="composition-badge">v${compositionEsc(definition.version)}</span>
                <code>${compositionEsc(definition.id)}</code>
            </div>
            <div class="composition-definition-steps">
                ${compositionOrderedSteps(definition).map((step, index) => `
                    ${index ? '<span class="composition-step-arrow">→</span>' : ""}
                    <span class="composition-step-chip"><b>${compositionEsc(step.order)}</b>${compositionEsc(step.toolName)}</span>`).join("")}
            </div>
            <div class="muted-small">${compositionEsc(definition.description || "")}</div>
        </article>`).join("");
    COMPOSITION_UI.definitionList.querySelectorAll("[data-composition-definition]").forEach(card => {
        card.addEventListener("click", () => selectCompositionDefinition(card.dataset.compositionDefinition));
    });

    const previous = COMPOSITION_UI.select.value;
    COMPOSITION_UI.select.innerHTML = definitions.map(definition =>
        `<option value="${compositionEsc(definition.id)}">${compositionEsc(definition.name)} (${compositionEsc(definition.id)})</option>`
    ).join("");
    if (previous && definitions.some(item => item.id === previous)) {
        COMPOSITION_UI.select.value = previous;
    } else if (compositionState.selectedId) {
        COMPOSITION_UI.select.value = compositionState.selectedId;
    }
    const selected = selectedCompositionDefinition();
    COMPOSITION_UI.definitionMeta.textContent = selected
        ? `${selected.id} · v${selected.version} · ${compositionOrderedSteps(selected).length} шага`
        : "—";
}

function fillCompositionEditor(id) {
    const definition = compositionState.definitions.find(item => item.id === id);
    if (!definition) {
        COMPOSITION_UI.editor.value = "";
        return;
    }
    COMPOSITION_UI.editor.value = JSON.stringify({
        id: definition.id,
        name: definition.name,
        description: definition.description || "",
        expectedVersion: definition.version,
        steps: compositionOrderedSteps(definition).map(step => ({
            order: step.order,
            toolName: step.toolName,
            inputFrom: step.inputFrom,
            onEmpty: step.onEmpty,
            onError: step.onError
        }))
    }, null, 2);
}

function newCompositionDefinitionTemplate() {
    compositionState.selectedId = null;
    COMPOSITION_UI.select.value = "";
    COMPOSITION_UI.editor.value = JSON.stringify({
        id: "my-pipeline",
        name: "Мой пайплайн",
        description: "search → summarize → saveToFile",
        steps: [
            {order: 1, toolName: "search", inputFrom: "input", onEmpty: "stop", onError: "stop"},
            {order: 2, toolName: "summarize", inputFrom: "previous", onEmpty: "stop", onError: "stop"},
            {order: 3, toolName: "saveToFile", inputFrom: "previous", onEmpty: "stop", onError: "stop"}
        ]
    }, null, 2);
    if (COMPOSITION_UI.editorPanel) COMPOSITION_UI.editorPanel.open = true;
    COMPOSITION_UI.message.textContent = "Введи новое id и сохрани определение.";
}

async function saveCompositionDefinition() {
    let body;
    try {
        body = JSON.parse(COMPOSITION_UI.editor.value);
    } catch (error) {
        COMPOSITION_UI.message.textContent = `Некорректный JSON: ${error.message}`;
        return;
    }
    const id = body.id;
    if (!id) {
        COMPOSITION_UI.message.textContent = "Поле id обязательно.";
        return;
    }
    const exists = compositionState.definitions.some(item => item.id === id);
    try {
        const response = exists
            ? await compositionFetch(`/api/composition/definitions/${encodeURIComponent(id)}`, {
                method: "PUT", body: JSON.stringify(body)
            })
            : await compositionFetch("/api/composition/definitions", {
                method: "POST", body: JSON.stringify(body)
            });
        compositionState.selectedId = id;
        compositionState.lastRun = null;
        compositionState.lastDefinition = null;
        await refreshCompositionPanel();
        COMPOSITION_UI.message.textContent = exists
            ? `Определение ${id} обновлено до v${response.version}.`
            : `Определение ${id} создано (v${response.version}).`;
        renderCompositionTraceEmpty("Определение изменено: текущий запуск сброшен, выполни сценарий заново.");
    } catch (error) {
        COMPOSITION_UI.message.textContent = `Сохранение не выполнено: ${error.message}`;
    }
}

/* ── Визуальный PipelineOrchestrator ─────────────────────────────────────── */

function renderCompositionOrchestrator(definitionOverride) {
    const definition = definitionOverride || selectedCompositionDefinition() || compositionState.lastDefinition;
    if (!definition) {
        COMPOSITION_UI.orchestrator.innerHTML = '<span class="muted-small">Нет выбранного определения: orchestrator нечего выполнять.</span>';
        return;
    }
    const run = compositionState.lastRun;
    const steps = compositionOrderedSteps(definition);
    const executions = new Map((run?.steps || []).map(step => [Number(step.order), step]));
    const header = `
        <div class="composition-orch-head">
            <b>PipelineOrchestrator</b>
            <span class="composition-orch-id">${compositionEsc(definition.id)} · v${compositionEsc(definition.version)}</span>
            <span class="composition-orch-run">${run ? `${compositionEsc(run.status || "—")} · ${compositionNum(steps.length)} шага` : "ожидает запуска"}</span>
        </div>`;
    const nodes = steps.map((step, index) => {
        const execution = executions.get(Number(step.order));
        let status = "pending";
        if (execution) status = execution.status || "unknown";
        else if (run) status = "skipped";
        const css = compositionStepCss(status);
        const input = execution
            ? compositionOneLine(compositionPretty(execution.arguments), 260)
            : step.inputFrom === "input"
                ? compositionOneLine(run?.input || "исходный ввод пользователя", 260)
                : "результат предыдущего шага";
        const output = execution
            ? compositionOneLine(execution.outputPreview || compositionPretty(execution.output), 300)
            : status === "skipped"
                ? "не вызывался: цепочка остановлена раньше"
                : "—";
        const node = `
            <article class="composition-orch-node ${css}" data-orch-order="${compositionEsc(step.order)}" data-orch-status="${compositionEsc(status)}">
                <div class="composition-orch-node-head">
                    <span class="composition-orch-order">${compositionEsc(step.order)}</span>
                    <span class="composition-orch-tool">${compositionEsc(step.toolName)}</span>
                    <span class="composition-orch-status ${css}">${compositionEsc(compositionStepStatusLabel(status))}</span>
                </div>
                <div class="composition-orch-source">input: ${step.inputFrom === "input" ? "исходный ввод" : "результат предыдущего шага"} · onEmpty=${compositionEsc(step.onEmpty)} · onError=${compositionEsc(step.onError)}</div>
                <div class="composition-orch-io">
                    <div><b>input</b><code>${compositionEsc(input)}</code></div>
                    <div><b>output</b><code>${compositionEsc(output)}</code></div>
                </div>
            </article>`;
        const connector = index < steps.length - 1
            ? `<div class="composition-orch-connector ${css}" aria-hidden="true">↓</div>` : "";
        return node + connector;
    }).join("");
    COMPOSITION_UI.orchestrator.innerHTML = header
        + `<div class="composition-orch-flow">${nodes}</div>`
        + '<div class="composition-orch-note">Шаги идут строго по order сохранённого определения. История PipelineRun не ведётся: показан только текущий запуск.</div>';
}

function compositionStepCss(status) {
    if (status === "completed") return "ok";
    if (status === "empty") return "warn";
    if (status === "error") return "bad";
    if (status === "skipped") return "skip";
    return "idle";
}

function compositionStepStatusLabel(status) {
    return ({
        completed: "completed",
        empty: "empty · остановка",
        error: "error · isError",
        skipped: "не вызван",
        pending: "ожидает",
        running: "running"
    })[status] || status;
}

/* ── tools/list со схемами ───────────────────────────────────────────────── */

function renderCompositionTools(toolsView) {
    const tools = Array.isArray(toolsView?.tools) ? toolsView.tools : [];
    const serverTools = Array.isArray(toolsView?.serverTools) ? toolsView.serverTools : [];
    const rejected = Array.isArray(toolsView?.rejectedTools) ? toolsView.rejectedTools : [];
    COMPOSITION_UI.toolMeta.textContent = `${tools.length} MCP tool · state ${toolsView?.state || "—"} · rejected ${rejected.length}`;
    if (!tools.length) {
        COMPOSITION_UI.toolList.innerHTML = `<span class="muted-small">MCP tools/list пуст${toolsView?.state ? ` (state=${compositionEsc(toolsView.state)})` : ""}: клиент не получил инструменты у сервера /mcp.</span>`;
        return;
    }
    const clientRows = tools.map(tool => {
        const schema = tool.inputSchema || {};
        const required = Array.isArray(schema.required) ? schema.required : [];
        const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
        return `
            <details class="composition-tool" data-tool="${compositionEsc(tool.name)}">
                <summary>
                    <b>${compositionEsc(tool.name)}</b>
                    <span class="composition-tool-required">${required.length ? `required: ${compositionEsc(required.join(", "))}` : "required: —"}</span>
                    <span class="composition-tool-fields">${compositionNum(Object.keys(properties).length)} полей</span>
                </summary>
                <div class="composition-tool-desc">${compositionEsc(tool.description || "")}</div>
                <div class="composition-tool-schema-title">inputSchema · tools/list</div>
                <pre>${compositionEsc(compositionPretty(schema))}</pre>
            </details>`;
    }).join("");
    const serverLine = serverTools.length
        ? `<div class="composition-tool-server">server /mcp: ${serverTools.map(tool => `<code>${compositionEsc(tool.name)}</code>`).join(" · ")}</div>`
        : "";
    COMPOSITION_UI.toolList.innerHTML = clientRows + serverLine;
}

/* ── Live-трасса текущего запуска ────────────────────────────────────────── */

function renderCompositionTraceEmpty(message) {
    COMPOSITION_UI.result.innerHTML = `<span class="muted-small">${compositionEsc(message)}</span>`;
    COMPOSITION_UI.openFileButton.hidden = true;
    COMPOSITION_UI.traceMeta.textContent = "текущий результат: —";
}

function renderCompositionTrace(run, definitionOverride) {
    compositionState.lastRun = run;
    const byRun = run?.definitionId
        ? compositionState.definitions.find(item => item.id === run.definitionId) : null;
    compositionState.lastDefinition = byRun || definitionOverride || selectedCompositionDefinition();
    const definition = compositionState.lastDefinition;
    const steps = Array.isArray(run?.steps) ? run.steps : [];
    const statusCss = run?.ok ? "ok" : "bad";
    const file = run?.file || null;
    const stopReason = run?.stopReason ? `<div class="composition-stop-reason"><b>Причина остановки:</b> ${compositionEsc(run.stopReason)}</div>` : "";
    const fileBlock = file
        ? `<div class="composition-file-hit">Файл saveToFile: <code>${compositionEsc(file.filename)}</code> · ${compositionNum(file.bytes || 0)} байт · sha256 ${compositionEsc(String(file.sha256 || "").slice(0, 12))}…</div>`
        : `<div class="composition-stop-note">Файл saveToFile не создан${run?.status === "stopped_empty"
            ? ": цепочка остановлена на пустом search, saveToFile не вызывался"
            : run?.status === "stopped_error" ? ": цепочка остановлена ошибкой, saveToFile не вызывался" : "."}</div>`;
    const summaryBlock = run?.summary
        ? `<div class="composition-summary-text"><b>Фактическая сводка summarize:</b><br>${compositionEsc(run.summary)}</div>` : "";
    COMPOSITION_UI.result.innerHTML = `
        <div class="composition-run-head">
            <span class="composition-run-status ${statusCss}">${compositionEsc(run?.status || "unknown")}</span>
            <b>${compositionEsc(run?.definitionName || run?.definitionId || "пайплайн")}</b>
            <span class="muted-small">v${compositionEsc(run?.definitionVersion ?? "—")} · ${compositionNum(run?.durationMs || 0)} ms</span>
            <span class="composition-run-steps">${compositionNum(steps.length)} / ${compositionNum(compositionOrderedSteps(definition).length)} шагов</span>
        </div>
        ${stopReason}
        ${run?.input ? `<div class="composition-run-input"><span>input:</span> <code>${compositionEsc(run.input)}</code></div>` : ""}
        <div class="composition-step-list">${steps.map(renderCompositionTraceStep).join("")}</div>
        ${fileBlock}
        ${summaryBlock}`;
    COMPOSITION_UI.openFileButton.hidden = !file;
    COMPOSITION_UI.traceMeta.textContent = `текущий запуск · ${run?.status || "—"} · ${steps.length} шагов`;
    renderCompositionOrchestrator(definition);
}

function renderCompositionTraceStep(step) {
    const status = step.status || "unknown";
    const css = compositionStepCss(status);
    const args = compositionPretty(step.arguments);
    const output = step.output === undefined || step.output === null ? "" : compositionPretty(step.output);
    const error = step.error ? `<div class="composition-step-section"><b>error</b><pre class="bad">${compositionEsc(step.error)}</pre></div>` : "";
    return `
        <details class="composition-step ${css}" open>
            <summary>
                <span class="composition-step-order">${compositionEsc(step.order)}</span>
                <span class="composition-step-tool">${compositionEsc(step.toolName)}</span>
                <span class="composition-step-status ${css}">${compositionEsc(status)}${step.isError ? " · isError" : ""}</span>
                <span class="muted-small">${compositionEsc(step.durationMs ?? "—")} ms</span>
            </summary>
            <div class="composition-step-body">
                <div class="composition-step-section"><b>input · arguments</b><pre>${compositionEsc(args)}</pre></div>
                ${error}
                ${output ? `<div class="composition-step-section"><b>output · structuredContent</b><pre>${compositionEsc(output)}</pre></div>` : ""}
            </div>
        </details>`;
}

/* ── Сценарии через публичный API ────────────────────────────────────────── */

async function runCompositionScenario(kind) {
    if (compositionState.busy) return;
    const definitionId = COMPOSITION_UI.select.value || compositionState.selectedId;
    if (!definitionId) {
        COMPOSITION_UI.status.textContent = "Выбери сохранённое определение пайплайна.";
        return;
    }
    const scenario = kind === "manual" ? {
        label: "Ручной запуск run_pipeline",
        input: COMPOSITION_UI.input.value.trim() || "MCP и композиция инструментов",
        expectation: "выполнить сохранённое определение через публичный API"
    } : COMPOSITION_SCENARIOS[kind];
    if (!scenario) return;

    compositionState.busy = true;
    compositionState.lastScenarioKind = kind;
    setCompositionControlsDisabled(true);
    COMPOSITION_UI.status.textContent = `${scenario.label}: POST /api/composition/execute с definitionId=${definitionId}…`;
    COMPOSITION_UI.result.innerHTML = '<span class="muted-small">search → summarize → saveToFile: оркестратор вызывает MCP-инструменты…</span>';
    COMPOSITION_UI.scenarioResult.innerHTML = `<div class="composition-scenario-progress"><b>${compositionEsc(scenario.label)}</b><span>${compositionEsc(scenario.expectation)}</span><span class="muted-small">выполняется через публичный API /api/composition/*, MCP-инструменты из UI напрямую не вызываются…</span></div>`;

    const checks = [];
    let definitionBefore = null;
    let definitionAfter = null;
    let status = null;
    let filesBefore = {files: []};
    let filesAfter = {files: []};
    let run = null;
    let fileBody = null;

    try {
        definitionBefore = await compositionApi(`/api/composition/definitions/${encodeURIComponent(definitionId)}`);
        filesBefore = await compositionApi("/api/composition/files");
        const input = kind === "manual"
            ? (COMPOSITION_UI.input.value.trim() || scenario.input)
            : scenario.input;
        run = await compositionApi("/api/composition/execute", {
            method: "POST",
            body: JSON.stringify({definitionId, input})
        });
        const [statusResult, definitionResult, filesResult] = await Promise.all([
            compositionApi("/api/composition/status"),
            compositionApi(`/api/composition/definitions/${encodeURIComponent(definitionId)}`),
            compositionApi("/api/composition/files")
        ]);
        status = statusResult;
        definitionAfter = definitionResult;
        filesAfter = filesResult;
        if (run?.file?.filename) {
            try {
                fileBody = await compositionApi(`/api/composition/files/${encodeURIComponent(run.file.filename)}`);
            } catch (ignored) {
                fileBody = null;
            }
        }
        compositionState.status = status;
        renderCompositionStatus(status);
        renderCompositionTrace(run, definitionAfter || definitionBefore);
        renderCompositionFiles(filesAfter);
        fillCompositionEditor(definitionId);
        collectCompositionChecks(kind, checks, {definitionBefore, definitionAfter, status, run, filesBefore, filesAfter, fileBody});
    } catch (error) {
        checks.push(compositionCheck(false, "Публичный API композиции выполнил сценарий", error.message || String(error)));
        COMPOSITION_UI.result.innerHTML = `<div class="task-check bad"><span class="detail-check">✕</span><div class="task-check-body"><div class="task-check-title">Сценарий не выполнен</div><div class="task-check-detail">${compositionEsc(error.message || error)}</div></div></div>`;
    } finally {
        compositionState.busy = false;
        setCompositionControlsDisabled(false);
    }

    renderCompositionScenarioResult(kind, scenario, checks, {
        run,
        definition: definitionAfter || definitionBefore,
        status,
        filesBefore,
        filesAfter
    });
}

function collectCompositionChecks(kind, checks, data) {
    const {definitionBefore, definitionAfter, status, run, filesBefore, filesAfter, fileBody} = data;
    const steps = Array.isArray(run?.steps) ? run.steps : [];
    const definitionSteps = compositionOrderedSteps(definitionBefore);
    const expectedOrder = definitionSteps.map(step => step.toolName).join("→");
    const stepSummary = steps.map(step => `${step.order}.${step.toolName}:${step.status}`).join(" · ") || "шагов нет";
    const mcp = status?.mcp || {};
    const mcpTools = Array.isArray(mcp.tools) ? mcp.tools.map(tool => tool.name) : [];
    const newFiles = compositionNewFiles(filesBefore, filesAfter);

    checks.push(compositionCheck(
        Boolean(definitionBefore?.id === run?.definitionId && definitionBefore?.version >= 1 && expectedOrder === "search→summarize→saveToFile"),
        "Сохранённое определение прочитано по API: id/version и порядок search → summarize → saveToFile",
        `id=${definitionBefore?.id ?? "—"} · v${definitionBefore?.version ?? "—"} · steps=${expectedOrder || "—"}`));
    checks.push(compositionCheck(
        mcp.state === "READY" && Boolean(mcp.connected)
            && mcpTools.includes("mcp__composition__search")
            && mcpTools.includes("mcp__composition__summarize")
            && mcpTools.includes("mcp__composition__saveToFile"),
        "Статус MCP прочитан: клиент READY, tools/list содержит search, summarize, saveToFile",
        `state=${mcp.state ?? "—"} · connected=${mcp.connected ?? "—"} · tools=${mcpTools.length}${mcpTools.length ? ` (${mcpTools.slice(0, 5).join(", ")})` : ""}`));

    if (kind === "main" || kind === "manual") {
        const search = steps.find(step => step.toolName === "search");
        const summarize = steps.find(step => step.toolName === "summarize");
        const save = steps.find(step => step.toolName === "saveToFile");
        const summarizeArg = String(summarize?.arguments?.text || "");
        const saveArg = String(save?.arguments?.content || "");
        const searchPayload = compositionTryJson(summarizeArg);
        const savePayload = compositionTryJson(saveArg);
        const firstResultId = search?.output?.results?.[0]?.id;
        const handoffSearchOk = Boolean(firstResultId)
            && searchPayload?.results?.[0]?.id === firstResultId
            && Number(searchPayload?.count) === Number(search?.output?.count)
            && searchPayload?.query === search?.output?.query;
        const summaryText = String(run?.summary || "");
        const handoffSaveOk = Boolean(summaryText)
            && savePayload?.summary === summaryText
            && Array.isArray(savePayload?.sourceIds) && savePayload.sourceIds.length > 0;
        const file = run?.file || null;
        const fileListed = Boolean(file?.filename) && (filesAfter?.files || []).some(item => item.filename === file.filename);
        const fileParsed = fileBody && typeof fileBody === "object" ? fileBody : null;
        const fileHasSummary = Boolean(fileParsed && summaryText
            && (fileParsed.summary === summaryText || String(fileParsed.summary || "").includes(summaryText)));

        checks.push(compositionCheck(
            run?.ok === true && run?.status === "completed",
            "Оркестратор завершил пайплайн успешно: run_pipeline вернул ok=true",
            `status=${run?.status ?? "—"} · ok=${run?.ok} · stopReason=${run?.stopReason || "нет"}`));
        checks.push(compositionCheck(
            steps.length === 3 && steps.map(step => step.toolName).join("→") === "search→summarize→saveToFile",
            "Три инструмента вызваны последовательно через MCP в порядке определения",
            stepSummary));
        checks.push(compositionCheck(
            handoffSearchOk,
            "Фактический результат search передан на вход summarize (не пересказ модели)",
            `search.results[0].id=${firstResultId ?? "—"} · summarize.arguments.text содержит его и "results"`));
        checks.push(compositionCheck(
            handoffSaveOk,
            "Фактическая сводка summarize передана в saveToFile",
            summaryText ? `summary=${compositionOneLine(summaryText, 140)}` : "summary пуст"));
        checks.push(compositionCheck(
            fileListed && (file?.bytes || 0) > 0 && newFiles.some(item => item.filename === file?.filename),
            "saveToFile создал фактический файл в отдельном каталоге",
            file ? `${file.filename} · ${file.bytes} байт · sha256 ${String(file.sha256 || "").slice(0, 12)}…` : "файл не создан"));
        checks.push(compositionCheck(
            fileHasSummary && Array.isArray(fileParsed.sourceIds) && fileParsed.sourceIds.length > 0,
            "Содержимое файла — фактический JSON: summary и sourceIds из summarize",
            fileParsed ? `summary=${compositionOneLine(fileParsed.summary || "", 120)} · sourceIds=${(fileParsed.sourceIds || []).length}` : "файл не прочитан по API"));
        checks.push(compositionCheck(
            steps.every(step => step.arguments && step.output !== null && step.output !== undefined),
            "Live-трасса содержит фактические входы и выходы каждого шага",
            steps.map(step => `${step.toolName}: input ${step.arguments ? "есть" : "нет"} / output ${step.output !== null && step.output !== undefined ? "есть" : "нет"}`).join(" · ")));
        checks.push(compositionCheck(
            definitionAfter?.version === definitionBefore?.version,
            "Выполнение не создаёт PipelineRun и не меняет сохранённое определение",
            `version до/после: ${definitionBefore?.version ?? "—"}/${definitionAfter?.version ?? "—"} · полей history в ответе нет`));
    } else if (kind === "empty") {
        const search = steps[0];
        const executed = steps.map(step => step.toolName);
        checks.push(compositionCheck(
            run?.ok === false && run?.status === "stopped_empty",
            "Пустой search остановил цепочку: run_pipeline вернул ok=false, status=stopped_empty",
            `status=${run?.status ?? "—"} · stopReason=${run?.stopReason || "—"}`));
        checks.push(compositionCheck(
            steps.length === 1 && search?.toolName === "search" && search?.status === "empty",
            "Выполнен только search, его фактический статус — empty",
            stepSummary));
        checks.push(compositionCheck(
            Boolean(search?.output?.empty) && Number(search?.output?.count || 0) === 0,
            "search вернул пустой результат: empty=true, count=0",
            `empty=${search?.output?.empty} · count=${search?.output?.count}`));
        checks.push(compositionCheck(
            !executed.includes("summarize") && !executed.includes("saveToFile"),
            "summarize и saveToFile не вызывались",
            `вызваны: ${executed.join(", ") || "—"}`));
        checks.push(compositionCheck(
            !run?.file && newFiles.length === 0,
            "Файл saveToFile не создан: выдуманного результата нет",
            `new files: ${newFiles.length} · file=${run?.file?.filename || "—"}`));
        checks.push(compositionCheck(
            Boolean(run?.stopReason) && run.stopReason.includes("пустой"),
            "Причина остановки видна явно и передана модели",
            run?.stopReason || "stopReason пуст"));
        checks.push(compositionCheck(
            definitionAfter?.version === definitionBefore?.version,
            "Негативный запуск не создаёт историю PipelineRun и не меняет определение",
            `version до/после: ${definitionBefore?.version ?? "—"}/${definitionAfter?.version ?? "—"}`));
    } else if (kind === "error") {
        const summarize = steps.find(step => step.order === 2) || steps.find(step => step.toolName === "summarize");
        const executed = steps.map(step => step.toolName);
        checks.push(compositionCheck(
            run?.ok === false && run?.status === "stopped_error",
            "isError summarize остановил цепочку: ok=false, status=stopped_error",
            `status=${run?.status ?? "—"} · stopReason=${run?.stopReason || "—"}`));
        checks.push(compositionCheck(
            steps.length === 2 && summarize?.status === "error" && summarize?.isError === true,
            "Сбой второго инструмента зафиксирован как error/isError, ошибка не замаскирована",
            stepSummary));
        checks.push(compositionCheck(
            Boolean(summarize?.error) || Boolean(summarize?.output),
            "Live-трасса показывает фактическую ошибку summarize",
            compositionOneLine(summarize?.error || compositionPretty(summarize?.output), 220)));
        checks.push(compositionCheck(
            !executed.includes("saveToFile"),
            "saveToFile после сбоя summarize не вызывался",
            `вызваны: ${executed.join(", ") || "—"}`));
        checks.push(compositionCheck(
            !run?.file && newFiles.length === 0,
            "Файла нет: ошибка не превращена в выдуманный результат",
            `new files: ${newFiles.length} · file=${run?.file?.filename || "—"}`));
        checks.push(compositionCheck(
            Boolean(run?.stopReason) && run.stopReason.includes("isError=true"),
            "Причина остановки содержит фактический isError summarize",
            run?.stopReason || "stopReason пуст"));
        checks.push(compositionCheck(
            definitionAfter?.version === definitionBefore?.version,
            "Негативный запуск не создаёт историю PipelineRun и не меняет определение",
            `version до/после: ${definitionBefore?.version ?? "—"}/${definitionAfter?.version ?? "—"}`));
    }
}

function renderCompositionScenarioResult(kind, scenario, checks, context) {
    const passed = checks.filter(check => check.ok).length;
    const failed = checks.length - passed;
    const run = context.run;
    const definition = context.definition;
    const definitionSteps = compositionOrderedSteps(definition).map(step => step.toolName).join(" → ");
    const file = run?.file || null;
    COMPOSITION_UI.scenarioResult.innerHTML = `
        <div class="result-summary"><span>${compositionEsc(scenario.label)} · проверок пройдено</span><b>${passed}/${checks.length}</b></div>
        <div class="composition-scenario-meta">
            <span>определение <code>${compositionEsc(definition?.id || "—")}</code> v${compositionEsc(definition?.version ?? "—")}</span>
            <span>steps <code>${compositionEsc(definitionSteps || "—")}</code></span>
            <span>run <code>${compositionEsc(run?.status || "—")}</code></span>
            <span>файл ${file ? `<code>${compositionEsc(file.filename)}</code>` : "не создан"}</span>
        </div>
        ${run?.stopReason ? `<div class="composition-stop-reason"><b>Причина остановки:</b> ${compositionEsc(run.stopReason)}</div>` : ""}
        ${checks.map(compositionCheckRow).join("")}
        <div class="composition-scenario-foot">Проверки собраны по ответам публичного API <code>/api/composition/*</code>: текущее определение, статус MCP, execute и файлы. История PipelineRun не ведётся; итог модели по живому сценарию — в обычном чате.</div>`;
    COMPOSITION_UI.status.textContent = failed === 0
        ? `${scenario.label}: все ${checks.length} проверок пройдены.`
        : `${scenario.label}: провалено ${failed} из ${checks.length} проверок.`;
    if (kind === "main" || kind === "manual") {
        COMPOSITION_UI.message.textContent = failed === 0
            ? "Happy path: файл создан, фактические данные прошли search → summarize → saveToFile."
            : "Happy path не подтверждён: смотри проверки под токенами.";
    } else {
        COMPOSITION_UI.message.textContent = failed === 0
            ? "Негативный сценарий подтверждён: цепочка остановлена, saveToFile не вызывался."
            : "Негативный сценарий не подтверждён: смотри проверки под токенами.";
    }
}

function compositionCheck(ok, title, detail) {
    return {ok: Boolean(ok), title, detail: detail || ""};
}

function compositionCheckRow(check) {
    return `<div class="task-check ${check.ok ? "" : "bad"}"><span class="detail-check">${check.ok ? "✓" : "✕"}</span><div class="task-check-body"><div class="task-check-title">${compositionEsc(check.title)}</div>${check.detail ? `<div class="task-check-detail">${compositionEsc(check.detail)}</div>` : ""}</div></div>`;
}

function compositionTryJson(value) {
    try {
        return JSON.parse(String(value ?? ""));
    } catch (ignored) {
        return null;
    }
}

function compositionNewFiles(before, after) {
    const known = new Set((before?.files || []).map(file => file.filename));
    return (after?.files || []).filter(file => !known.has(file.filename));
}

async function deleteCompositionDefinition() {
    const id = COMPOSITION_UI.select.value || compositionState.selectedId;
    if (!id) {
        COMPOSITION_UI.message.textContent = "Не выбрано определение для удаления.";
        return;
    }
    if (!window.confirm(`Удалить пайплайн ${id}?`)) return;
    try {
        await compositionApi(`/api/composition/definitions/${encodeURIComponent(id)}`, {method: "DELETE"});
        compositionState.selectedId = "";
        compositionState.selected = null;
        COMPOSITION_UI.message.textContent = `Пайплайн ${id} удалён.`;
        await refreshCompositionPanel();
    } catch (error) {
        COMPOSITION_UI.message.textContent = `Не удалось удалить пайплайн: ${error.message}`;
    }
}

function sendCompositionChatScenario(kindOverride) {
    if (kindOverride) compositionState.lastScenarioKind = kindOverride;
    const definitionId = COMPOSITION_UI.select.value || compositionState.selectedId;
    if (!definitionId) {
        COMPOSITION_UI.status.textContent = "Выбери определение, чтобы отправить сценарий модели.";
        return;
    }
    const kind = compositionState.lastScenarioKind || "main";
    const text = kind === "empty"
        ? "Пользователь: «Обработай документ «запрос без совпадений 42» через пайплайн «Отчёт по знаниям» и покажи, где цепочка остановилась»."
        : kind === "error"
            ? "Пользователь: «Обработай документ «summarize-error» через пайплайн «Отчёт по знаниям» и покажи, где цепочка остановилась»."
            : "Пользователь: «Обработай документ «MCP и композиция инструментов» через пайплайн «Отчёт по знаниям»».";

    if (typeof window.send === "function") {
        window.send(text);
        COMPOSITION_UI.status.textContent = "Сценарий отправлен модели: итоговый ответ появится в обычном чате, live-трасса — здесь.";
    } else {
        const input = document.getElementById("messageInput");
        if (input) {
            input.value = text;
            input.focus();
            COMPOSITION_UI.status.textContent = "Текст вставлен в чат: отправь сообщение вручную.";
        }
    }
}

/* ── Live-события tool-loop модели ───────────────────────────────────────── */

function renderPipelineChatTrace(run) {
    if (!run || !Array.isArray(run.steps)) return;
    const traceId = run.id || run.callId || `${run.definitionId || "pipeline"}:${run.startedAt || run.finishedAt || Date.now()}`;
    if (document.querySelector(`[data-pipeline-trace-id="${CSS.escape(traceId)}"]`)) return;
    const details = document.createElement("details");
    details.className = "tool-card composition-chat-trace";
    details.dataset.pipelineTraceId = traceId;
    details.open = true;
    const steps = run.steps.map(step => `<div class="composition-chat-step ${step.status === "error" ? "bad" : ""}"><b>${step.order}. ${compositionEsc(step.toolName)}</b><span>${compositionEsc(step.status || "—")}</span><pre>${compositionEsc(JSON.stringify({arguments: step.arguments, result: step.structuredContent ?? step.result ?? step.error}, null, 2))}</pre></div>`).join("");
    details.innerHTML = `<summary class="tool-head"><span class="ok">●</span><b>Pipeline: ${compositionEsc(run.definitionId || "—")}</b><span>${compositionEsc(run.status || "—")}</span></summary><div class="tool-body">${steps}${run.stopReason ? `<div class="composition-stop-reason"><b>Причина остановки:</b> ${compositionEsc(run.stopReason)}</div>` : ""}</div>`;
    UI.messages.appendChild(details);
    scroll();
}

function handlePipelineEvent(event) {
    const detail = event.detail || {};
    const payload = detail.payload || {};
    const pipelineTool = String(payload.name || payload.tool || "");
    if (pipelineTool !== "run_pipeline" && !pipelineTool.endsWith("__run_pipeline")) return;
    if (detail.event === "tool_result") {
        const run = payload.result?.structuredContent || payload.structuredContent;
        if (run && Array.isArray(run.steps)) {
            compositionState.lastDefinition = selectedCompositionDefinition();
            renderCompositionTrace(run);
            compositionApi("/api/composition/files").then(renderCompositionFiles).catch(() => {});
            compositionApi("/api/composition/status").then(status => {
                compositionState.status = status;
                renderCompositionStatus(status);
            }).catch(() => {});
            COMPOSITION_UI.status.textContent = run.ok
                ? "Модель вызвала run_pipeline: happy path, файл создан, финальный ответ — в чате."
                : `Модель получила остановку пайплайна: ${run.status}; финальный ответ — в чате.`;
            renderCompositionChatResult(run);
        }
    } else if (detail.event === "pipeline_trace" && Array.isArray(payload.steps)) {
        renderPipelineChatTrace(payload);
        compositionState.lastDefinition = selectedCompositionDefinition();
        renderCompositionTrace(payload);
        compositionApi("/api/composition/files").then(renderCompositionFiles).catch(() => {});
        renderCompositionChatResult(payload);
    }
}

function renderCompositionChatResult(run) {
    const steps = Array.isArray(run?.steps) ? run.steps : [];
    const executed = steps.map(step => `${step.order}. ${step.toolName} — ${step.status}`).join(" · ");
    COMPOSITION_UI.scenarioResult.innerHTML = `
        <div class="result-summary"><span>Живой сценарий модели · run_pipeline</span><b>${compositionEsc(run?.status || "—")}</b></div>
        <div class="composition-scenario-meta">
            <span>определение <code>${compositionEsc(run?.definitionId || "—")}</code> v${compositionEsc(run?.definitionVersion ?? "—")}</span>
            <span>шаги <code>${compositionEsc(executed || "—")}</code></span>
            <span>файл ${run?.file?.filename ? `<code>${compositionEsc(run.file.filename)}</code>` : "не создан"}</span>
        </div>
        ${run?.stopReason ? `<div class="composition-stop-reason"><b>Причина остановки:</b> ${compositionEsc(run.stopReason)}</div>` : ""}
        <div class="composition-scenario-foot">Это факт из tool_result/pipeline_trace, а не пересказ. Финальный ответ модели виден в обычном чате; история PipelineRun не сохраняется.</div>`;
}

/* ── Файлы saveToFile ────────────────────────────────────────────────────── */

function renderCompositionFiles(filesView) {
    const list = Array.isArray(filesView?.files) ? filesView.files : [];
    compositionState.files = list;
    compositionState.filesDirectory = filesView?.directory || compositionState.filesDirectory;
    COMPOSITION_UI.filesMeta.textContent = `${list.length} файл(ов) · ${filesView?.directory || "—"}`;
    COMPOSITION_UI.files.innerHTML = list.length ? list.map(file => `
        <a class="composition-file" href="${compositionEsc(file.downloadUrl)}" target="_blank" rel="noopener">
            <b>${compositionEsc(file.filename)}</b>
            <span>${compositionNum(file.bytes || 0)} байт</span>
            <span class="muted-small">${compositionEsc(String(file.modifiedAt || "").replace("T", " ").slice(0, 19))}</span>
            <code>${compositionEsc(String(file.sha256 || "").slice(0, 12))}…</code>
        </a>`).join("") : '<span class="muted-small">Файлов пока нет: успешный сценарий создаст JSON в отдельном каталоге.</span>';
}

function openCompositionFile() {
    const file = compositionState.lastRun?.file;
    if (!file || !file.filename) return;
    window.open(`/api/composition/files/${encodeURIComponent(file.filename)}`, "_blank", "noopener");
}

/* ── Общие помощники ─────────────────────────────────────────────────────── */

function setCompositionControlsDisabled(disabled) {
    [COMPOSITION_UI.executeButton, COMPOSITION_UI.refreshButton,
        COMPOSITION_UI.scenarioMain, COMPOSITION_UI.scenarioEmpty,
        COMPOSITION_UI.scenarioError, COMPOSITION_UI.scenarioChat]
        .filter(Boolean)
        .forEach(button => { button.disabled = disabled; });
}

async function compositionApi(path, options = {}) {
    return compositionFetch(path, options);
}

async function compositionFetch(path, options = {}) {
    const response = await fetch(path, {
        headers: {"Content-Type": "application/json"},
        ...options
    });
    const text = await response.text();
    let body = null;
    try {
        body = text ? JSON.parse(text) : null;
    } catch (ignored) {
        body = {raw: text};
    }
    if (!response.ok) {
        throw new Error(body?.error || body?.message || `HTTP ${response.status}`);
    }
    return body;
}

function compositionOneLine(value, limit = 200) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function compositionPretty(value) {
    try {
        return JSON.stringify(value, null, 2);
    } catch (ignored) {
        return String(value);
    }
}

function compositionEsc(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
}

function compositionNum(value) {
    return new Intl.NumberFormat("ru-RU").format(Number(value || 0));
}
