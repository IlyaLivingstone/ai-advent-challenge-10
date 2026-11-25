/* Живая лента фонового планировщика в основном чате. Не входит в контекст модели. */
(() => {
  const seenKey = "day18-scheduler-chat-seen";
  let lastId = Number(localStorage.getItem(seenKey) || 0);
  let initialized = false;
  let loading = false;
  const tools = new Map();
  const requests = new Map();

  const sessionId = () => typeof window.currentAgentSessionId === "function"
    ? (window.currentAgentSessionId() || "") : "";
  const key = (event, id) => `${event.runId || event.taskId}:${id}`;
  const payload = event => event.payload || {};

  function notice(text) {
    if (!text) return;
    const node = appendSystemNotice(text);
    if (node) node.classList.add("scheduler-chat-note");
  }

  function agentMessage(text) {
    const node = appendMessage("agent", text || "");
    if (node) node.classList.add("scheduler-chat-message");
  }

  function render(event) {
    const p = payload(event);
    if (event.type === "run_started") {
      notice(`⏱ ${p.message || "Запуск фоновой задачи"}`);
    } else if (event.type === "report_started") {
      notice(`▦ ${p.message || "Сборка LLM-отчёта"}`);
    } else if (event.type === "llm_request") {
      const details = document.createElement("details");
      details.className = "api-step scheduler-api-step";
      const messages = Array.isArray(p.request?.messages) ? p.request.messages.length : 0;
      const count = p.toolCount ?? (Array.isArray(p.request?.tools) ? p.request.tools.length : 0);
      details.innerHTML = `<summary>Фон · API #${event.round || 1} ↑ запрос · ${messages} сообщений · ${count} tools</summary><pre>${escape(pretty(p.request || {}))}</pre>`;
      UI.messages.appendChild(details);
      requests.set(key(event, event.round || 1), details);
      scroll();
    } else if (event.type === "llm_response") {
      const details = requests.get(key(event, event.round || 1));
      if (details) details.insertAdjacentHTML("beforeend", `<pre>↓ ${escape(pretty(p.response || {}))}</pre>`);
    } else if (event.type === "tool_call") {
      const card = makeTool(p.id, p.name, p.arguments || {});
      if (card) card.classList.add("scheduler-chat-tool");
      tools.set(key(event, p.id), card);
    } else if (event.type === "tool_result") {
      const card = tools.get(key(event, p.id));
      if (card) setToolResult(card, p.ok ? p.result : {error: p.error}, Boolean(p.ok));
    } else if (event.type === "assistant") {
      agentMessage(p.content || "");
    } else if (event.type === "summary") {
      notice(`✓ ${p.message || "LLM-отчёт готов"}`);
      agentMessage(p.content || "");
    } else if (event.type === "journal_reset") {
      notice(p.message || "Журналы планировщика очищены");
    } else if (event.type === "run_finished") {
      const failed = p.status === "ERROR";
      if (failed) appendMessage("system-error", p.message || p.error || "Фоновый запуск завершился ошибкой");
      else notice(`✓ ${p.message || "Фоновая задача завершена"} · tool calls: ${p.toolCalls ?? 0}`);
    }
  }

  async function poll() {
    if (loading) return;
    loading = true;
    try {
      const sid = sessionId();
      if (!sid) return;
      const response = await fetch(`/api/scheduler/chat?after=${initialized ? lastId : 0}&limit=${initialized ? 200 : 0}&sessionId=${encodeURIComponent(sid)}`, {cache: "no-store"});
      if (!response.ok) return;
      const data = await response.json();
      if (!initialized) {
        // На первом открытии не выводим старые прогоны: показываем только новые события.
        lastId = Number(data.latestId || 0);
        initialized = true;
        localStorage.setItem(seenKey, String(lastId));
        return;
      }
      for (const event of data.events || []) {
        if (event.id <= lastId) continue;
        render(event);
        lastId = event.id;
      }
      localStorage.setItem(seenKey, String(lastId));
    } catch (_) {
      // Временная ошибка опроса не должна мешать обычному чату.
    } finally {
      loading = false;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    poll();
    window.setInterval(poll, 1500);
  });
})();
