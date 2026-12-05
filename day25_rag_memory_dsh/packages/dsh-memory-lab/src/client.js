window.__ModuleLoader__.load({
  id: "@ilyalivingstone/dsh-memory-lab",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const React = require("react");

    const API = "/memory-lab/api";
    const TAB_ID = "@ilyalivingstone/dsh-memory-lab/panel";
    const TAB_KIND = "memory-lab";
    const SESSION_RUN_KEY = "memory-lab:session-run:v1";
    const INDEX_IDS = ["s1", "s2"];
    const AGENT_PRESET = "memory-chat";
    const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
    const ACTIVE = new Set(["starting", "awaiting_sessions", "running"]);
    const TURN_TIMEOUT_MS = 180000;
    const TURN_POLL_MS = 250;
    const STABLE_TICKS = 2;
    const ERROR_LABELS = {
      llm_not_permitted: "нужен запуск с MEMORY_ALLOW_LIVE_LLM=1 и разрешение капитана",
      index_unavailable: "индекс недоступен — проверьте каталог, метаданные и модель",
      config_invalid: "некорректные настройки",
      scenarios_unavailable: "сценарии Day 25 недоступны",
      run_active: "уже идёт run — дождитесь завершения или остановите его",
      run_terminal: "run уже завершён",
      run_not_found: "run не найден",
      loopback_only: "API доступен только с loopback",
      retrieval_unavailable: "retrieval-сервис или индекс недоступен",
      retrieval_mismatch: "restored hits из /compare и /context расходятся",
      session_conflict: "сессия уже привязана к другому сценарию",
      session_not_bound: "сессия сценария ещё не привязана",
      session_id_missing: "tool не передал sessionId",
      turn_out_of_order: "сообщение пришло не по порядку",
      turn_already_completed: "сообщение уже завершено",
      turn_invalid: "некорректные данные хода",
      question_invalid: "некорректный вопрос",
      history_invalid: "некорректная история",
      body_too_large: "слишком большое тело запроса",
      unsupported_media_type: "нужен application/json",
      not_found: "неизвестный endpoint",
      internal: "внутренняя ошибка Host",
      turn_timeout: "таймаут хода чата (180 с)",
      assistant_missing: "ассистент не ответил в видимой сессии",
      prompt_rejected: "DSH отклонил prompt",
      session_not_visible: "сессия не появилась в списке чатов DSH",
      cancelled: "run остановлен пользователем",
    };

    class RunnerError extends Error {
      constructor(code, message) {
        super(message || ERROR_LABELS[code] || code);
        this.name = "RunnerError";
        this.code = code;
      }
    }

    function sessionKey(sessionId) {
      return `${SESSION_RUN_KEY}:${sessionId}`;
    }

    function readSessionRunId(sessionId) {
      try {
        return window.localStorage.getItem(sessionKey(sessionId)) || null;
      } catch (_) {
        return null;
      }
    }

    function writeSessionRunId(sessionId, runId) {
      try {
        window.localStorage.setItem(sessionKey(sessionId), runId);
      } catch (_) {
        // Private-mode storage can be unavailable.
      }
    }

    function clearSessionRunId(sessionId, runId) {
      try {
        if (!runId || window.localStorage.getItem(sessionKey(sessionId)) === runId) {
          window.localStorage.removeItem(sessionKey(sessionId));
        }
      } catch (_) {
        // Private-mode storage can be unavailable.
      }
    }

    async function apiFetch(path, options = {}) {
      const init = {
        method: options.method || "GET",
        credentials: "same-origin",
        headers: {},
      };
      if (options.body !== undefined) {
        init.headers["content-type"] = "application/json";
        init.body = JSON.stringify(options.body);
      }
      let response;
      try {
        response = await fetch(`${API}${path}`, init);
      } catch (reason) {
        const error = new Error(`сеть: ${reason?.message || reason}`);
        error.status = 0;
        throw error;
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch (_) {
        payload = null;
      }
      if (!response.ok || payload?.ok !== true) {
        const code = payload?.error || payload?.code || `http_${response.status}`;
        const human = ERROR_LABELS[code] || payload?.message || `HTTP ${response.status}`;
        const error = new Error(`${code}: ${human}`);
        error.status = response.status;
        error.code = code;
        throw error;
      }
      return payload;
    }

    /* ------------------------------------------------------------------ *
     * Visible-session event helpers (pure; exported for offline tests)
     * ------------------------------------------------------------------ */

    function durableEvents(eventSource) {
      const entries = eventSource?.getSnapshot?.()?.entries;
      if (!Array.isArray(entries)) return [];
      const events = [];
      for (const entry of entries) {
        if (entry?.type === "event" && entry.event) events.push(entry.event);
      }
      return events;
    }

    function eventSeq(event) {
      return Number.isInteger(event?.seq) ? event.seq : 0;
    }

    function maxSeq(events) {
      let value = 0;
      for (const event of Array.isArray(events) ? events : []) {
        const seq = eventSeq(event);
        if (seq > value) value = seq;
      }
      return value;
    }

    function eventsAfter(events, markerSeq) {
      return (Array.isArray(events) ? events : [])
        .filter((event) => eventSeq(event) > markerSeq);
    }

    function blocksText(content) {
      if (typeof content === "string") return content;
      if (!Array.isArray(content)) return "";
      return content
        .filter((block) => block?.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("\n")
        .trim();
    }

    function messageOf(event) {
      // Session v4 user/assistant/tool events carry the message directly in
      // `data`; older fixtures/adapters may wrap it in `data.message`.
      return event?.data?.message ?? event?.data ?? null;
    }

    function extractUserTurn(events, afterSeq = 0) {
      for (const event of eventsAfter(events, afterSeq)) {
        if (event.type !== "user/message") continue;
        const message = messageOf(event);
        if (!message || message.role !== "user") continue;
        const text = blocksText(message.content);
        if (!text) continue;
        return {
          seq: eventSeq(event),
          text,
          sourceKind: message.source?.kind ?? null,
        };
      }
      return null;
    }

    function extractAssistantTurn(events, afterSeq = 0) {
      let found = null;
      for (const event of eventsAfter(events, afterSeq)) {
        if (event.type !== "assistant/message") continue;
        const message = messageOf(event);
        if (!message || message.role !== "assistant") continue;
        const text = blocksText(message.content);
        if (!text) continue;
        found = { seq: eventSeq(event), text, sourceKind: message.source?.kind ?? null };
      }
      return found;
    }

    function extractToolResults(events, afterSeq = 0) {
      const calls = new Map();
      const results = [];
      for (const event of eventsAfter(events, afterSeq)) {
        if (event.type === "tool/call") {
          const data = event.data ?? {};
          if (typeof data.callId === "string") calls.set(data.callId, data.name);
          continue;
        }
        if (event.type !== "tool/result") continue;
        const message = messageOf(event);
        if (!message || message.role !== "tool") continue;
        const callId = message.toolCallId ?? event.data?.callId ?? null;
        results.push({
          seq: eventSeq(event),
          callId,
          name: calls.get(callId) ?? null,
          isError: message.isError === true,
          text: blocksText(message.content),
        });
      }
      return results;
    }

    function parseMemorySearchResult(text) {
      const result = {
        restoredQuestion: null,
        memory: { goal: null, constraints: [], clarified: [] },
        sources: [],
        weakContext: false,
        emptyContext: false,
        contextSimilarity: null,
      };
      if (typeof text !== "string" || text.length === 0) return result;
      const lines = text.split("\n");
      let section = null;
      const pushMemory = (target, value) => {
        if (value && value !== "(пусто)") target.push(value);
      };
      for (const rawLine of lines) {
        const trimmed = rawLine.replace(/\r$/u, "").trim();
        if (trimmed.startsWith("restoredQuestion:")) {
          result.restoredQuestion = trimmed.slice("restoredQuestion:".length).trim() || null;
          section = null;
          continue;
        }
        if (trimmed.startsWith("weakContext:")) {
          result.weakContext = trimmed.endsWith("true");
          section = null;
          continue;
        }
        if (trimmed.startsWith("emptyContext:")) {
          result.emptyContext = trimmed.endsWith("true");
          section = null;
          continue;
        }
        if (trimmed.startsWith("index:")) {
          const match = trimmed.match(/contextSimilarity:\s*(-?\d+(?:\.\d+)?)/);
          if (match) result.contextSimilarity = Number(match[1]);
          section = null;
          continue;
        }
        if (trimmed === "memory:") {
          section = "memory";
          continue;
        }
        if (trimmed === "sources:") {
          section = "sources";
          continue;
        }
        if (trimmed === "hits:") {
          section = "hits";
          continue;
        }
        if (section === "sources") {
          const match = trimmed.match(/^\[\d+\]\s*(.*?)\s*·\s*(.*?)\s*\(chunk_id=(.*?)\)$/u);
          if (match) {
            result.sources.push({
              file: match[1].trim(),
              section: match[2].trim(),
              chunk_id: match[3].trim(),
            });
          }
          continue;
        }
        if (section === "memory" || section === "goal" || section === "constraints" || section === "clarified") {
          if (trimmed === "goal:" || trimmed.startsWith("goal:")) {
            const value = trimmed.slice("goal:".length).trim();
            if (value && value !== "(пусто)") result.memory.goal = value;
            section = "goal";
            continue;
          }
          if (trimmed === "constraints:") {
            section = "constraints";
            continue;
          }
          if (trimmed === "clarified:") {
            section = "clarified";
            continue;
          }
          if (trimmed.startsWith("- ")) {
            const value = trimmed.slice(2).trim();
            if (section === "goal") result.memory.goal = value;
            else if (section === "constraints") pushMemory(result.memory.constraints, value);
            else if (section === "clarified") pushMemory(result.memory.clarified, value);
            continue;
          }
          if (trimmed.length > 0 && trimmed !== "(пусто)") section = null;
        }
      }
      return result;
    }

    function citedSource(answerText, sources) {
      const text = String(answerText ?? "").toLocaleLowerCase("ru");
      if (text.trim().length === 0) return false;
      for (const source of Array.isArray(sources) ? sources : []) {
        if (source?.chunk_id && text.includes(String(source.chunk_id).toLowerCase())) return true;
        if (source?.file && text.includes(String(source.file).toLowerCase())) return true;
        if (source?.section && text.includes(String(source.section).toLowerCase())) return true;
      }
      if (/[0-9a-f]{16}/u.test(text)) return true;
      return /(источник|source|citations?|chunk[_ ]id|\[1\])/u.test(text);
    }

    function summarizeTurnEvents(events, { afterSeq = 0 } = {}) {
      const user = extractUserTurn(events, afterSeq);
      const assistant = extractAssistantTurn(events, afterSeq);
      const toolResults = extractToolResults(events, afterSeq);
      const memoryResults = toolResults.filter((entry) => entry.name === "memory_search");
      const lastResult = memoryResults.at(-1) ?? null;
      const parsed = parseMemorySearchResult(lastResult?.text ?? "");
      const sources = parsed.sources;
      // A failed attempt followed by a successful retry is not a failed turn:
      // only the final scoped tool result decides the run error.
      const failedTool = lastResult?.isError === true ? lastResult : null;
      const errorMatch = failedTool?.text?.match(/memory_search:\s*([a-z0-9_]+)/u);
      return {
        user,
        assistant,
        ragCalls: memoryResults.length,
        toolResult: lastResult,
        toolErrorCode: failedTool ? (errorMatch?.[1] ?? "tool_result_error") : null,
        restoredQuestion: parsed.restoredQuestion,
        memory: parsed.memory,
        weakContext: parsed.weakContext,
        emptyContext: parsed.emptyContext,
        contextSimilarity: parsed.contextSimilarity,
        sources,
        citedSource: assistant ? citedSource(assistant.text, sources) : false,
      };
    }

    function waitForAssistantTurn(options = {}) {
      const {
        eventSource,
        session,
        markerSeq = 0,
        timeoutMs = TURN_TIMEOUT_MS,
        pollMs = TURN_POLL_MS,
        stableTicks = STABLE_TICKS,
        now = () => Date.now(),
        sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        isCancelled = () => false,
      } = options;
      return (async () => {
        const startedAt = now();
        let stable = 0;
        for (;;) {
          if (isCancelled()) throw new RunnerError("cancelled");
          const events = durableEvents(eventSource);
          const assistant = extractAssistantTurn(events, markerSeq);
          const snapshot = typeof session?.getSnapshot === "function" ? session.getSnapshot() : null;
          const idle = !snapshot || (!snapshot.running && !snapshot.awaitingFirstTurn);
          stable = assistant && idle ? stable + 1 : 0;
          if (assistant && stable >= stableTicks) {
            return { events, assistant };
          }
          if (now() - startedAt > timeoutMs) {
            throw new RunnerError("turn_timeout", `ассистент не завершил ход за ${Math.round(timeoutMs / 1000)} с`);
          }
          await sleep(pollMs);
        }
      })();
    }

    /* ------------------------------------------------------------------ *
     * Visible DSH chat scenario runner (one session per scenario)
     * ------------------------------------------------------------------ */

    function createScenarioRunner(options = {}) {
      const {
        ctx,
        api,
        runId,
        scenario,
        status,
        onProgress = () => {},
        onDetail = () => {},
        runnerOptions = {},
      } = options;
      let sessionId = null;
      let reference = null;
      let cancelled = false;
      let bound = false;
      const createdSessionIds = [];

      async function attach() {
        sessionId = await ctx.sessions.create({
          cwd: status?.workspace,
          agentPreset: AGENT_PRESET,
        });
        if (typeof sessionId !== "string" || sessionId.length === 0) {
          throw new RunnerError("session_not_visible", "DSH не вернул sessionId");
        }
        createdSessionIds.push(sessionId);
        reference = ctx.sessions.retain(sessionId, { source: "gateway" });
        await reference.ready;
        if (!reference.binding) {
          throw new RunnerError("session_not_visible", "DSH не выдал binding сессии");
        }
        // The Host list can lag one tick behind create; poll briefly, but never
        // proceed with a session that is not visible in the DSH chat catalog.
        let visible = false;
        for (let attempt = 0; attempt < 10; attempt += 1) {
          try {
            await ctx.sessions.refresh?.();
          } catch (_) {
            // The catalog refresh is advisory; create already catalogued the session.
          }
          const list = ctx.sessions.list?.getSnapshot?.();
          if (!list || !Array.isArray(list.ids) || list.ids.includes(sessionId)) {
            visible = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!visible) {
          throw new RunnerError("session_not_visible", "сессии нет в каталоге чатов DSH");
        }
        await api.bind(runId, { scenario: scenario.id, sessionId });
        bound = true;
        onProgress({ phase: "bound", scenario: scenario.id, sessionId, runId });
        return sessionId;
      }

      async function postErrorTurn(message, error) {
        if (!bound || !message) return;
        const code = error?.code && /^[a-z0-9_]{1,64}$/u.test(error.code)
          ? error.code
          : "internal";
        try {
          await api.turn(runId, {
            scenario: scenario.id,
            messageId: message.id,
            ragCalls: 0,
            sources: [],
            assistantCitedSource: false,
            weakContext: false,
            emptyContext: false,
            durationMs: 0,
            errorCode: code,
            userSourceKindOk: false,
            assistantEventsOk: false,
          });
        } catch (_) {
          // The run may already be terminal; the UI reports the original error.
        }
      }

      async function runMessage(message, index) {
        if (cancelled) throw new RunnerError("cancelled");
        const binding = reference?.binding;
        if (!binding) throw new RunnerError("session_not_visible");
        const startedAt = Date.now();
        const markerSeq = maxSeq(durableEvents(binding.eventSource));
        let promptResult;
        try {
          promptResult = await binding.session.prompt([{ type: "text", text: message.text }], "queue");
        } catch (error) {
          throw new RunnerError("prompt_rejected", String(error?.message ?? error));
        }
        if (!promptResult?.ok) {
          throw new RunnerError(
            "prompt_rejected",
            promptResult?.error?.message || promptResult?.error?.code || "prompt отклонён",
          );
        }
        const { events } = await waitForAssistantTurn({
          eventSource: binding.eventSource,
          session: binding.session,
          markerSeq,
          isCancelled: () => cancelled,
          ...runnerOptions,
        });
        const summary = summarizeTurnEvents(events, { afterSeq: markerSeq });
        if (!summary.assistant) {
          throw new RunnerError("assistant_missing", "ассистент не ответил в видимой сессии");
        }
        if (cancelled) throw new RunnerError("cancelled");
        const userOk = Boolean(
          summary.user
          && summary.user.sourceKind === "user"
          && summary.user.text.trim() === message.text.trim(),
        );
        const isLast = index === scenario.messages.length - 1;
        if (isLast) {
          await api.goalCheck(runId, {
            scenario: scenario.id,
            messageId: message.id,
            assistantText: summary.assistant.text,
          });
        }
        const turnResult = await api.turn(runId, {
          scenario: scenario.id,
          messageId: message.id,
          userEventSeq: summary.user?.seq ?? null,
          assistantEventSeq: summary.assistant.seq,
          ragCalls: summary.ragCalls,
          sources: summary.sources,
          assistantCitedSource: summary.citedSource,
          weakContext: summary.weakContext,
          emptyContext: summary.emptyContext,
          durationMs: Math.max(0, Date.now() - startedAt),
          errorCode: summary.toolErrorCode,
          assistantText: summary.assistant.text,
          userSourceKindOk: userOk,
          assistantEventsOk: true,
        });
        onDetail({
          scenario: scenario.id,
          messageId: message.id,
          question: message.text,
          restoredQuestion: summary.restoredQuestion,
          answer: summary.assistant.text,
          sources: summary.sources,
          memory: summary.memory,
          weakContext: summary.weakContext,
          emptyContext: summary.emptyContext,
          citedSource: summary.citedSource,
        });
        onProgress({
          phase: "completed",
          scenario: scenario.id,
          messageId: message.id,
          index: index + 1,
          total: scenario.messages.length,
        });
        if (["failed", "cancelled", "interrupted"].includes(turnResult?.status)) {
          throw new RunnerError(
            "run_terminal",
            `run остановлен со статусом ${turnResult.status}; следующие prompt не отправляются`,
          );
        }
        if (turnResult?.status === "completed" && !isLast) {
          throw new RunnerError("run_terminal", "run завершился раньше сценария");
        }
      }

      async function run() {
        try {
          for (let index = 0; index < scenario.messages.length; index += 1) {
            const message = scenario.messages[index];
            onProgress({
              phase: "prompting",
              scenario: scenario.id,
              messageId: message.id,
              index: index + 1,
              total: scenario.messages.length,
            });
            try {
              await runMessage(message, index);
            } catch (error) {
              if (cancelled || error?.code === "cancelled") throw new RunnerError("cancelled");
              if (error?.code === "run_terminal") throw error;
              await postErrorTurn(message, error);
              throw error;
            }
          }
        } finally {
          try {
            reference?.release?.();
          } catch (_) {
            // releasing an already-ended generation is harmless
          }
        }
      }

      async function cancel() {
        cancelled = true;
        try {
          await reference?.binding?.session?.cancel?.();
        } catch (_) {
          // The Host run is cancelled separately; session cancel is best-effort.
        }
        try {
          reference?.release?.();
        } catch (_) {
          // already released by run()'s finally
        }
      }

      return {
        scenario,
        attach,
        run,
        cancel,
        get sessionId() { return sessionId; },
        get createdSessionIds() { return [...createdSessionIds]; },
      };
    }

    function createRunController(options = {}) {
      const { ctx, api, runId, status, scenarios, onProgress, onDetail, runnerOptions } = options;
      const runners = [];
      return {
        async run(payloadScenarios) {
          const definitions = payloadScenarios.map((entry) => {
            const definition = scenarios.find((scenario) => scenario.id === entry.id);
            if (!definition) throw new RunnerError("scenarios_unavailable");
            return definition;
          });
          try {
            // Bind every scenario first: the Host then moves the run to `running`.
            for (const definition of definitions) {
              const runner = createScenarioRunner({
                ctx, api, runId, scenario: definition, status, onProgress, onDetail, runnerOptions,
              });
              runners.push(runner);
              await runner.attach();
            }
            for (const runner of runners) {
              await runner.run();
            }
          } catch (error) {
            await Promise.all(runners.map((runner) => runner.cancel().catch(() => {})));
            throw error;
          }
        },
        async cancel() {
          await Promise.all(runners.map((runner) => runner.cancel().catch(() => {})));
        },
        get createdSessionIds() {
          return runners.flatMap((runner) => runner.createdSessionIds);
        },
      };
    }

    /* ------------------------------------------------------------------ *
     * Panel
     * ------------------------------------------------------------------ */

    const palette = {
      text: "var(--dsw-alias-label-primary, #1f2329)",
      muted: "var(--dsw-alias-label-tertiary, #6b7280)",
      border: "var(--dsw-alias-border-l2, #d9dde3)",
      layer: "var(--dsw-alias-bg-layer-2, #f6f7f9)",
      accent: "var(--dsw-alias-state-business-primary, #3867f4)",
      danger: "var(--dsw-alias-state-error-primary, #c53b3b)",
      success: "var(--dsw-alias-state-success-primary, #16803c)",
    };

    const styles = {
      root: {
        boxSizing: "border-box",
        height: "100%",
        overflowY: "auto",
        padding: "14px",
        color: palette.text,
        fontFamily: "inherit",
      },
      header: { display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "10px" },
      title: { margin: 0, fontSize: "16px", fontWeight: 600 },
      badge: { fontSize: "11px", color: palette.muted, whiteSpace: "nowrap" },
      card: {
        marginTop: "10px",
        padding: "11px",
        border: `0.5px solid ${palette.border}`,
        borderRadius: "10px",
        background: palette.layer,
      },
      cardTitle: { margin: "0 0 8px", fontSize: "12px", fontWeight: 600 },
      row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", margin: "7px 0" },
      label: { fontSize: "12px", color: palette.text },
      hint: { fontSize: "10px", color: palette.muted, lineHeight: 1.4 },
      groupLabel: { fontSize: "11px", color: palette.muted, margin: "10px 0 4px" },
      checkRow: { display: "flex", alignItems: "center", gap: "7px", margin: "6px 0", cursor: "pointer" },
      checkLabel: { fontSize: "12px", color: palette.text },
      radioRow: { display: "flex", alignItems: "center", gap: "12px", margin: "6px 0", fontSize: "12px" },
      input: {
        width: "64px",
        padding: "4px 6px",
        color: palette.text,
        background: "transparent",
        border: `0.5px solid ${palette.border}`,
        borderRadius: "7px",
        font: "inherit",
        fontSize: "12px",
      },
      select: {
        width: "160px",
        padding: "4px 6px",
        color: palette.text,
        background: "transparent",
        border: `0.5px solid ${palette.border}`,
        borderRadius: "7px",
        font: "inherit",
        fontSize: "12px",
      },
      toggleRow: { display: "flex", gap: "6px", margin: "6px 0" },
      toggleButton: {
        flex: 1,
        padding: "6px 8px",
        color: palette.text,
        background: "transparent",
        border: `0.5px solid ${palette.border}`,
        borderRadius: "7px",
        cursor: "pointer",
        font: "inherit",
        fontSize: "11px",
      },
      toggleButtonActive: {
        color: "#fff",
        background: palette.accent,
        borderColor: palette.accent,
      },
      toggleButtonDisabled: { opacity: 0.55, cursor: "default" },
      button: {
        padding: "7px 11px",
        color: "#fff",
        background: palette.accent,
        border: 0,
        borderRadius: "7px",
        cursor: "pointer",
        font: "inherit",
        fontSize: "12px",
      },
      dangerButton: {
        padding: "7px 11px",
        color: "#fff",
        background: palette.danger,
        border: 0,
        borderRadius: "7px",
        cursor: "pointer",
        font: "inherit",
        fontSize: "12px",
      },
      buttonDisabled: { opacity: 0.55, cursor: "default" },
      notice: { marginTop: "8px", fontSize: "11px", color: palette.muted, lineHeight: 1.45 },
      error: { marginTop: "8px", fontSize: "11px", color: palette.danger, whiteSpace: "pre-wrap", lineHeight: 1.45 },
      mono: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "10.5px" },
      tableWrap: { marginTop: "8px", overflowX: "auto" },
      table: { width: "100%", borderCollapse: "collapse", fontSize: "10.5px" },
      clickableRow: { cursor: "pointer" },
      idLink: {
        color: palette.accent,
        cursor: "pointer",
        textDecoration: "underline dotted",
        whiteSpace: "nowrap",
      },
      detailCell: {
        padding: "8px 9px",
        borderBottom: `0.5px solid ${palette.border}`,
        background: palette.layer,
      },
      detailLabel: { marginTop: "7px", fontSize: "10px", color: palette.muted },
      detailPre: {
        margin: "3px 0 0",
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        fontFamily: "inherit",
        fontSize: "11px",
        lineHeight: 1.45,
      },
      detailList: { margin: "3px 0 0", paddingLeft: "17px", fontSize: "10.5px", lineHeight: 1.5 },
      memoryBlock: { marginTop: "10px", paddingTop: "8px" },
      legend: {
        marginTop: "8px",
        padding: "7px 8px",
        borderRadius: "7px",
        background: palette.layer,
        color: palette.muted,
        fontSize: "10px",
        lineHeight: 1.55,
        whiteSpace: "pre-wrap",
      },
      th: {
        textAlign: "left",
        padding: "4px 5px",
        color: palette.muted,
        fontWeight: 500,
        borderBottom: `0.5px solid ${palette.border}`,
        whiteSpace: "nowrap",
      },
      td: {
        padding: "4px 5px",
        borderBottom: `0.5px solid ${palette.border}`,
        whiteSpace: "nowrap",
      },
      tdMono: {
        padding: "4px 5px",
        borderBottom: `0.5px solid ${palette.border}`,
        whiteSpace: "nowrap",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      },
      progressOuter: {
        height: "6px",
        marginTop: "8px",
        borderRadius: "999px",
        background: palette.border,
        overflow: "hidden",
      },
      progressInner: {
        height: "100%",
        background: palette.accent,
        transition: "width 240ms ease",
      },
      dot: { display: "inline-block", width: "7px", height: "7px", borderRadius: "50%", marginRight: "6px" },
      pill: {
        display: "inline-block",
        padding: "1px 6px",
        borderRadius: "999px",
        fontSize: "10px",
        border: `0.5px solid ${palette.border}`,
      },
      pre: {
        margin: "10px 0 0",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
        fontSize: "11px",
        lineHeight: 1.65,
        whiteSpace: "pre-wrap",
        color: palette.text,
        overflowX: "auto",
      },
      controlsDisabled: { opacity: 0.65 },
    };

    function isActiveRun(run) {
      return Boolean(run && ACTIVE.has(run.status));
    }

    function clampInteger(value, min, max, fallback) {
      const parsed = Number(value);
      if (!Number.isFinite(parsed)) return fallback;
      return Math.max(min, Math.min(max, Math.round(parsed)));
    }

    function formatNumber(value) {
      return typeof value === "number" && Number.isFinite(value)
        ? String(Math.round(value * 1000) / 1000)
        : "—";
    }

    function flag(value) {
      if (value === true) return "yes";
      if (value === false) return "no";
      return "—";
    }

    function statusText(entry) {
      if (!entry?.available) return "недоступен";
      return `${entry.chunks} чанков · ${entry.strategy || "?"} · ${entry.embedder || "?"} · dim ${entry.dim || "?"}`;
    }

    function serviceText(service) {
      if (!service) return "не запущен";
      if (service.state === "ready") {
        return `тёплый: ${(service.indexes || []).join(", ") || "—"}`;
      }
      if (service.state === "starting") return "прогревается…";
      if (service.state === "failed") return `ошибка: ${String(service.error || "warm-up").slice(0, 140)}`;
      if (service.state === "unavailable") return "нет доступного индекса";
      return "не запущен";
    }

    function gateLines(run) {
      const gates = run?.gates;
      if (!gates) return ["ИТОГО: ожидание…"];
      const pass = (value) => (value === true ? "PASS" : value === false ? "FAIL" : "n/a");
      const lines = [
        `ИТОГО: ${gates.pass === true ? "PASS" : "FAIL"}`,
        `    allMessagesCompleted=${pass(gates.allMessagesCompleted)}`,
        `    visibleSessions=${pass(gates.visibleSessions)}`,
        `    oneSessionPerScenario=${pass(gates.oneSessionPerScenario)}`,
        `    userSourceKind=${pass(gates.userSourceKind)}`,
        `    assistantEvents=${pass(gates.assistantEvents)}`,
        `    ragOnEveryTurn=${pass(gates.ragOnEveryTurn)}`,
        `    sourcesOnEveryTurn=${pass(gates.sourcesOnEveryTurn)}`,
        `    assistantCitations=${pass(gates.assistantCitations)}`,
        `    followups=${gates.followups}`,
        `    restoreOnFollowups=${pass(gates.restoreOnFollowups)}`,
        `    restoredFollowupHits=${gates.restoredFollowupHits}`,
        `    restoredFollowupCoverage=${gates.restoredFollowupCoverage}`,
        `    goalRetention=${pass(gates.goalRetention)}`,
        `    weakContextTurns=${gates.weakContextTurns}`,
        `    emptyContextTurns=${gates.emptyContextTurns}`,
        `    errors=${gates.errors}`,
      ];
      return lines;
    }

    function MemoryLabPanel({ sessionId, useTabInfo, runtime }) {
      const tabInfo = typeof useTabInfo === "function" ? useTabInfo() : null;
      const effectiveSessionId = sessionId || tabInfo?.tab?.id || "unknown";
      const [status, setStatus] = React.useState(null);
      const [draft, setDraft] = React.useState(null);
      const [run, setRun] = React.useState(null);
      const [activeRunId, setActiveRunId] = React.useState(null);
      const [scenarioPayload, setScenarioPayload] = React.useState(null);
      const [scenarioChoice, setScenarioChoice] = React.useState("both");
      const [error, setError] = React.useState("");
      const [busy, setBusy] = React.useState(false);
      const [local, setLocal] = React.useState(null);
      const [details, setDetails] = React.useState({});
      const [openDetail, setOpenDetail] = React.useState(null);
      const saveTimer = React.useRef(null);
      const controller = React.useRef(null);
      const runActive = isActiveRun(run);
      const livePermitted = status?.capabilities?.liveLlmPermitted === true;
      const runtimeReady = Boolean(
        runtime
        && runtime.sessions
        && typeof runtime.sessions.create === "function"
        && runtime.uiWorkspace
        && typeof runtime.uiWorkspace.openSession === "function",
      );

      const refreshStatus = async () => {
        try {
          const payload = await apiFetch("/status");
          setStatus(payload);
          return payload;
        } catch (reason) {
          setError(String(reason.message || reason));
          return null;
        }
      };

      React.useEffect(() => {
        let cancelled = false;
        if (saveTimer.current) clearTimeout(saveTimer.current);
        setRun(null);
        setActiveRunId(null);
        setDetails({});
        setOpenDetail(null);
        setLocal(null);
        (async () => {
          const payload = await refreshStatus();
          if (cancelled || !payload) return;
          setDraft(payload.config);
          try {
            const scenarios = await apiFetch("/scenarios");
            if (!cancelled) setScenarioPayload(scenarios);
          } catch (reason) {
            if (!cancelled) setError(String(reason.message || reason));
          }
          const stored = readSessionRunId(effectiveSessionId);
          if (!stored) return;
          try {
            let snapshot = await apiFetch(`/run/${encodeURIComponent(stored)}`);
            const scenarioView = Array.isArray(snapshot.scenarios)
              && snapshot.scenarios.some((scenario) => scenario.sessionId === effectiveSessionId);
            if (ACTIVE.has(snapshot.status) && !scenarioView) {
              // Only the control session owns the panel run loop. A visible
              // scenario chat is a read-only observer and must not interrupt
              // the still-running run merely by opening the same panel.
              snapshot = await apiFetch(`/run/${encodeURIComponent(stored)}/interrupt`, {
                method: "POST",
              });
              if (!cancelled) {
                setError("run был прерван: панель перезагрузилась. Видимые чаты сохранены.");
              }
            }
            if (cancelled) return;
            setRun(snapshot);
            setActiveRunId(stored);
          } catch (reason) {
            if (cancelled) return;
            if (reason.status === 404) {
              clearSessionRunId(effectiveSessionId, stored);
            } else {
              setError(String(reason.message || reason));
            }
          }
        })();
        return () => {
          cancelled = true;
        };
      }, [effectiveSessionId]);

      React.useEffect(() => {
        if (status?.service?.state !== "starting") return undefined;
        const timer = setInterval(() => {
          void refreshStatus();
        }, 1000);
        return () => clearInterval(timer);
      }, [status?.service?.state]);

      React.useEffect(() => {
        if (!activeRunId) return undefined;
        let cancelled = false;
        let timer = null;
        const tick = async () => {
          try {
            const snapshot = await apiFetch(`/run/${encodeURIComponent(activeRunId)}`);
            if (cancelled) return;
            setRun(snapshot);
            if (TERMINAL.has(snapshot.status)) {
              if (timer) clearInterval(timer);
              timer = null;
              setLocal(null);
              void refreshStatus();
            }
          } catch (reason) {
            if (cancelled) return;
            if (timer) clearInterval(timer);
            timer = null;
            if (reason.status === 404) {
              clearSessionRunId(effectiveSessionId, activeRunId);
              setActiveRunId(null);
              setRun(null);
            }
            setError(String(reason.message || reason));
          }
        };
        timer = setInterval(tick, 1000);
        void tick();
        return () => {
          cancelled = true;
          if (timer) clearInterval(timer);
        };
      }, [activeRunId, effectiveSessionId]);

      React.useEffect(() => () => {
        if (saveTimer.current) clearTimeout(saveTimer.current);
      }, []);

      const scheduleSave = (next) => {
        if (saveTimer.current) clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(async () => {
          try {
            const payload = await apiFetch("/config", { method: "POST", body: next });
            setStatus((current) => (current ? { ...current, config: payload.config } : current));
            setDraft(payload.config);
          } catch (reason) {
            setError(`Настройки: ${reason.message || reason}`);
          }
        }, 500);
      };

      const patchDraft = (patch) => {
        if (!draft) return;
        const next = { ...draft, ...patch };
        setDraft(next);
        scheduleSave(next);
      };

      const scenarioMessages = (id) => {
        const found = scenarioPayload?.scenarios?.find((scenario) => scenario.id === id);
        return found?.messages ?? [];
      };

      const onProgress = (event) => {
        if (event.phase === "bound" && event.sessionId && event.runId) {
          // Bind the same run to the visible scenario chat so the right panel
          // can be opened in that chat in read-only mode.
          writeSessionRunId(event.sessionId, event.runId);
        }
        setLocal((current) => {
          const next = current ? { ...current } : { currentScenario: null, currentMessageId: null };
          next.currentScenario = event.scenario;
          if (event.messageId) next.currentMessageId = event.messageId;
          next.runs = { ...(next.runs || {}) };
          next.runs[event.scenario] = {
            phase: event.phase,
            messageId: event.messageId,
            index: event.index ?? 0,
            total: event.total ?? 15,
            sessionId: event.sessionId ?? next.runs?.[event.scenario]?.sessionId ?? null,
          };
          return next;
        });
      };

      const onDetail = (detail) => {
        setDetails((current) => ({ ...current, [detail.messageId]: detail }));
      };

      const startRun = async () => {
        if (readOnlyScenario) return;
        if (!draft || !status || !livePermitted || !runtimeReady) return;
        setBusy(true);
        setError("");
        setDetails({});
        setOpenDetail(null);
        setLocal(null);
        let createdRunId = null;
        try {
          // Persist the effective controls first, then run exactly them.
          await apiFetch("/config", { method: "POST", body: draft });
          // Scenario definitions are needed before a session can be prompted.
          const scenariosPayload = scenarioPayload ?? await apiFetch("/scenarios");
          if (!scenarioPayload) setScenarioPayload(scenariosPayload);
          const payload = await apiFetch("/run", {
            method: "POST",
            body: { scenario: scenarioChoice, config: draft },
          });
          createdRunId = payload.runId;
          writeSessionRunId(effectiveSessionId, payload.runId);
          setActiveRunId(payload.runId);
          setRun({
            ok: true,
            schemaVersion: 1,
            runId: payload.runId,
            status: payload.status,
            startedAt: new Date().toISOString(),
            finishedAt: null,
            config: payload.config,
            progress: {
              totalMessages: payload.scenarios.reduce((total, scenario) => total + scenario.messageCount, 0),
              completedMessages: 0,
              currentScenario: null,
              currentMessageId: null,
            },
            scenarios: payload.scenarios.map((scenario) => ({
              ...scenario,
              status: "awaiting_session",
              completed: 0,
              total: scenario.messageCount,
              followups: { total: scenario.followupCount, completed: 0 },
              metrics: null,
              goalCheck: null,
            })),
            items: [],
            aggregates: null,
            gates: null,
            errors: [],
          });
          const api = {
            bind: (runId, body) => apiFetch(`/run/${encodeURIComponent(runId)}/bind`, {
              method: "POST",
              body,
            }),
            turn: (runId, body) => apiFetch(`/run/${encodeURIComponent(runId)}/turn`, {
              method: "POST",
              body,
            }),
            goalCheck: (runId, body) => apiFetch(`/run/${encodeURIComponent(runId)}/goal-check`, {
              method: "POST",
              body,
            }),
          };
          const activeController = createRunController({
            ctx: runtime,
            api,
            runId: payload.runId,
            status,
            scenarios: scenariosPayload.scenarios,
            onProgress,
            onDetail,
          });
          controller.current = activeController;
          await activeController.run(payload.scenarios);
        } catch (reason) {
          if (reason?.code === "cancelled" || String(reason?.message || "").includes("cancelled")) {
            setError("run остановлен пользователем.");
          } else {
            setError(String(reason.message || reason));
            if (createdRunId) {
              try {
                const snapshot = await apiFetch(`/run/${encodeURIComponent(createdRunId)}`);
                if (ACTIVE.has(snapshot.status)) {
                  setRun(await apiFetch(`/run/${encodeURIComponent(createdRunId)}/interrupt`, {
                    method: "POST",
                  }));
                } else {
                  setRun(snapshot);
                }
              } catch (_) {
                // The run may already be terminal or gone; keep the original error.
              }
            }
          }
        } finally {
          controller.current = null;
          setBusy(false);
        }
      };

      const stopRun = async () => {
        if (readOnlyScenario) return;
        if (!activeRunId) return;
        setBusy(true);
        setError("");
        try {
          const snapshot = await apiFetch(
            `/run/${encodeURIComponent(activeRunId)}/cancel`,
            { method: "POST" },
          );
          setRun(snapshot);
          await controller.current?.cancel();
        } catch (reason) {
          setError(String(reason.message || reason));
        } finally {
          setBusy(false);
        }
      };

      const openChat = (chatSessionId) => {
        try {
          runtime?.uiWorkspace?.openSession?.(chatSessionId);
        } catch (reason) {
          setError(`Не удалось открыть чат: ${reason?.message || reason}`);
        }
      };

      const toggleDetail = async (messageId) => {
        if (openDetail === messageId) {
          setOpenDetail(null);
          return;
        }
        setOpenDetail(messageId);
        if (details[messageId] || !activeRunId) return;
        try {
          const payload = await apiFetch(
            `/run/${encodeURIComponent(activeRunId)}/item/${encodeURIComponent(messageId)}`,
          );
          setDetails((current) => {
            const previous = current[messageId] ?? {};
            return {
              ...current,
              [messageId]: {
                ...previous,
                ...payload,
                answer: payload.assistantAnswer ?? payload.generatedAnswer ?? previous.answer ?? null,
              },
            };
          });
        } catch (reason) {
          setDetails((current) => ({
            ...current,
            [messageId]: {
              ...(current[messageId] ?? {}),
              detailError: String(reason.message || reason),
            },
          }));
        }
      };

      const total = run?.progress?.totalMessages ?? (scenarioChoice === "both" ? 30 : 15);
      const done = run?.progress?.completedMessages ?? 0;
      const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
      const currentHint = local?.currentMessageId
        ? `${local.currentScenario}: ${local.currentMessageId}`
        : (runActive && run?.progress?.currentMessageId
          ? `${run.progress.currentScenario}: ${run.progress.currentMessageId}`
          : "");
      const readOnlyScenario = Boolean(
        run
        && Array.isArray(run.scenarios)
        && run.scenarios.some((scenario) => scenario.sessionId === effectiveSessionId),
      );
      const controlsDisabled = runActive || !draft || busy || readOnlyScenario;
      const threshold = draft?.abstainThreshold ?? 0.4;
      const restoreValue = draft?.restoreMode ?? "deterministic";
      const generatorValue = draft?.generator ?? "extractive";
      const chatQueryValue = draft?.chatQueryMode ?? "agent";
      const indexValue = draft?.index ?? "s1";
      const followupTotal = run
        ? (run.scenarios || []).reduce((totalCount, scenario) => (
          totalCount + (scenario.followups?.total ?? 0)
        ), 0)
        : (scenarioChoice === "both" ? 10 : 5);

      const renderDetailRow = (messageId, colSpan) => {
        if (openDetail !== messageId) return null;
        const detail = details[messageId] ?? null;
        const item = (run?.items || []).find((entry) => entry.messageId === messageId) ?? null;
        const scenarioMessage = (scenarioPayload?.scenarios || [])
          .flatMap((entry) => entry.messages || [])
          .find((entry) => entry.id === messageId) ?? null;
        const sources = detail?.sources?.length > 0 ? detail.sources : (item?.sources ?? []);
        const memory = detail?.memory ?? null;
        return React.createElement("tr", { key: `${messageId}-detail` }, [
          React.createElement("td", { key: "cell", colSpan, style: styles.detailCell }, [
            React.createElement("div", { key: "q-label", style: styles.detailLabel }, "Вопрос"),
            React.createElement("div", { key: "q", style: styles.detailPre },
              detail?.question ?? scenarioMessage?.text ?? "—"),
            React.createElement("div", { key: "r-label", style: styles.detailLabel }, "Restored question"),
            React.createElement("div", { key: "r", style: styles.detailPre },
              detail?.restoredQuestion ?? "доступен в control-панели во время хода"),
            React.createElement("div", { key: "a-label", style: styles.detailLabel }, "Ответ"),
            React.createElement("div", { key: "a", style: styles.detailPre },
              detail?.answer ?? detail?.generatedAnswer ?? "смотри ответ ассистента в этом чате"),
            detail?.detailError ? React.createElement("div", {
              key: "detail-error",
              style: { ...styles.hint, color: palette.danger },
            }, detail.detailError) : null,
            Array.isArray(detail?.quotes) && detail.quotes.length > 0
              ? React.createElement(React.Fragment, { key: "quotes" }, [
                React.createElement("div", { key: "label", style: styles.detailLabel }, "Цитаты"),
                React.createElement("ul", { key: "list", style: styles.detailList },
                  detail.quotes.map((quote, index) => React.createElement(
                    "li",
                    { key: `${quote.chunk_id}-${index}` },
                    `[${quote.chunk_id}] «${quote.quote}»`,
                  ))),
              ])
              : null,
            React.createElement("div", { key: "s-label", style: styles.detailLabel }, "Источники"),
            React.createElement("ul", { key: "sources", style: styles.detailList },
              sources.length > 0
                ? sources.map((source, index) => React.createElement(
                  "li",
                  { key: `${source.chunk_id}-${index}` },
                  `${source.file ?? "—"} · ${source.section ?? "—"} (chunk_id=${source.chunk_id ?? "—"})`,
                ))
                : React.createElement("li", { key: "none" }, "—")),
            React.createElement("div", { key: "m-label", style: styles.detailLabel }, "Память задачи"),
            React.createElement("div", { key: "m", style: styles.detailPre }, memory
              ? [
                `goal: ${memory.goal ?? "—"}`,
                `constraints: ${(memory.constraints || []).join("; ") || "—"}`,
                `clarified: ${(memory.clarified || []).join("; ") || "—"}`,
              ].join("\n")
              : "—"),
            React.createElement("div", { key: "p", style: { ...styles.hint, marginTop: "6px" } },
              "Детали доступны только в памяти панели; в summary и localStorage текст не пишется."),
          ]),
        ]);
      };

      const header = React.createElement("div", { key: "header", style: styles.header }, [
        React.createElement("h2", { key: "title", style: styles.title }, "Memory Lab"),
        React.createElement("span", { key: "badge", style: styles.badge }, "Day 25 / DSH"),
      ]);

      const statusCard = React.createElement("div", { key: "status", style: styles.card }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Состояние"),
        React.createElement("div", { key: "s1", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, [
            React.createElement("span", {
              key: "dot",
              style: {
                ...styles.dot,
                background: status?.indexes?.s1?.available ? palette.success : palette.danger,
              },
            }),
            "S1 structured",
          ]),
          React.createElement("span", { key: "value", style: styles.hint },
            status ? statusText(status.indexes?.s1) : "загрузка…"),
        ]),
        React.createElement("div", { key: "s2", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, [
            React.createElement("span", {
              key: "dot",
              style: {
                ...styles.dot,
                background: status?.indexes?.s2?.available ? palette.success : palette.danger,
              },
            }),
            "S2 fixed",
          ]),
          React.createElement("span", { key: "value", style: styles.hint },
            status ? statusText(status.indexes?.s2) : "загрузка…"),
        ]),
        React.createElement("div", { key: "service", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "Java-сервис"),
          React.createElement("span", { key: "value", style: styles.hint },
            status ? serviceText(status.service) : "загрузка…"),
        ]),
        React.createElement("div", { key: "live", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "Live LLM"),
          React.createElement("span", {
            key: "pill",
            style: { ...styles.pill, color: livePermitted ? palette.success : palette.muted },
          }, livePermitted ? "разрешён" : "запрещён (MEMORY_ALLOW_LIVE_LLM)"),
        ]),
        React.createElement("div", { key: "restore", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "restoreMode"),
          React.createElement("span", { key: "value", style: styles.hint }, restoreValue),
        ]),
        React.createElement("div", { key: "scenarios", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "Сценарии"),
          React.createElement("span", { key: "value", style: styles.hint },
            status?.scenarios?.total === 2 ? "A + B · 15/5 каждый" : "сценарии недоступны"),
        ]),
      ]);

      const settingsCard = React.createElement("div", {
        key: "settings",
        style: { ...styles.card, ...(controlsDisabled ? styles.controlsDisabled : {}) },
      }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Настройки"),
        React.createElement("div", { key: "index-label", style: styles.groupLabel }, "Индекс"),
        React.createElement("div", { key: "indexes", style: styles.radioRow }, INDEX_IDS.map((id) => (
          React.createElement("label", { key: id, style: styles.checkRow }, [
            React.createElement("input", {
              key: "radio",
              type: "radio",
              name: `memory-lab-index-${effectiveSessionId}`,
              checked: indexValue === id,
              disabled: controlsDisabled,
              onChange: () => patchDraft({ index: id }),
            }),
            React.createElement("span", { key: "text", style: styles.checkLabel },
              id === "s1" ? "S1 structured" : "S2 fixed"),
          ])
        ))),
        React.createElement("div", { key: "topk", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "topK контекста"),
          React.createElement("input", {
            key: "input",
            type: "number",
            min: 1,
            max: 10,
            step: 1,
            style: styles.input,
            value: draft?.topK ?? 5,
            disabled: controlsDisabled,
            onChange: (event) => patchDraft({
              topK: clampInteger(event.target.value, 1, 10, draft?.topK ?? 5),
            }),
          }),
        ]),
        React.createElement("div", { key: "threshold", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "abstainThreshold"),
          React.createElement("span", { key: "value", style: styles.mono }, formatNumber(threshold)),
        ]),
        React.createElement("input", {
          key: "threshold-range",
          type: "range",
          min: 0.3,
          max: 0.7,
          step: 0.05,
          style: { width: "100%" },
          value: Math.max(0.3, Math.min(0.7, threshold)),
          disabled: controlsDisabled,
          onChange: (event) => patchDraft({ abstainThreshold: Number(event.target.value) }),
        }),
        React.createElement("div", { key: "threshold-hint", style: styles.hint },
          "contextSimilarity ниже порога → weakContext; агент обязан сказать о недостатке контекста. По умолчанию 0.40."),
        React.createElement("div", { key: "generator-label", style: styles.groupLabel }, "Генератор ответа"),
        React.createElement("div", { key: "generator-toggle", style: styles.toggleRow }, [
          React.createElement("button", {
            key: "extractive",
            type: "button",
            "data-generator-mode": "extractive",
            "aria-pressed": generatorValue === "extractive",
            style: {
              ...styles.toggleButton,
              ...(generatorValue === "extractive" ? styles.toggleButtonActive : {}),
              ...(controlsDisabled ? styles.toggleButtonDisabled : {}),
            },
            disabled: controlsDisabled,
            onClick: () => patchDraft({ generator: "extractive" }),
          }, "extractive"),
          React.createElement("button", {
            key: "llm",
            type: "button",
            "data-generator-mode": "llm",
            "aria-pressed": generatorValue === "llm",
            title: livePermitted
              ? "Structured answer через deepseek-flash с последующей literal verification"
              : "Требуется запуск с MEMORY_ALLOW_LIVE_LLM=1",
            style: {
              ...styles.toggleButton,
              ...(generatorValue === "llm" ? styles.toggleButtonActive : {}),
              ...((controlsDisabled || (!livePermitted && generatorValue !== "llm"))
                ? styles.toggleButtonDisabled : {}),
            },
            disabled: controlsDisabled || (!livePermitted && generatorValue !== "llm"),
            onClick: () => patchDraft({ generator: "llm" }),
          }, "LLM"),
        ]),
        React.createElement("div", { key: "generator-hint", style: styles.hint },
          livePermitted
            ? "Ответ генерируется в Node; sources и verbatim quotes проверяются до выдачи агенту."
            : "extractive работает offline. LLM-генератор требует MEMORY_ALLOW_LIVE_LLM=1."),
        React.createElement("div", { key: "query-label", style: styles.groupLabel }, "Запрос в retrieval"),
        React.createElement("div", { key: "query-toggle", style: styles.toggleRow }, [
          React.createElement("button", {
            key: "original",
            type: "button",
            "data-chat-query-mode": "original",
            "aria-pressed": chatQueryValue === "original",
            style: {
              ...styles.toggleButton,
              ...(chatQueryValue === "original" ? styles.toggleButtonActive : {}),
              ...(controlsDisabled ? styles.toggleButtonDisabled : {}),
            },
            disabled: controlsDisabled,
            onClick: () => patchDraft({ chatQueryMode: "original" }),
          }, "исходный вопрос"),
          React.createElement("button", {
            key: "agent",
            type: "button",
            "data-chat-query-mode": "agent",
            "aria-pressed": chatQueryValue === "agent",
            style: {
              ...styles.toggleButton,
              ...(chatQueryValue === "agent" ? styles.toggleButtonActive : {}),
              ...(controlsDisabled ? styles.toggleButtonDisabled : {}),
            },
            disabled: controlsDisabled,
            onClick: () => patchDraft({ chatQueryMode: "agent" }),
          }, "аргумент модели"),
        ]),
        React.createElement("div", { key: "query-hint", style: styles.hint },
          chatQueryValue === "original"
            ? "tool игнорирует question; restore всегда строится из истории видимой сессии."
            : "модель может передать question как подсказку; restore всё равно выполняется из истории."),
        React.createElement("div", { key: "restore-label", style: styles.groupLabel }, "Restore standalone"),
        React.createElement("div", { key: "restore-toggle", style: styles.toggleRow }, [
          React.createElement("button", {
            key: "det",
            type: "button",
            "data-restore-mode": "deterministic",
            "aria-pressed": restoreValue === "deterministic",
            style: {
              ...styles.toggleButton,
              ...(restoreValue === "deterministic" ? styles.toggleButtonActive : {}),
              ...(controlsDisabled ? styles.toggleButtonDisabled : {}),
            },
            disabled: controlsDisabled,
            onClick: () => patchDraft({ restoreMode: "deterministic" }),
          }, "deterministic"),
          React.createElement("button", {
            key: "llm",
            type: "button",
            "data-restore-mode": "llm",
            "aria-pressed": restoreValue === "llm",
            title: livePermitted
              ? "Восстановление вопроса через deepseek-flash (gated)"
              : "Требуется запуск с MEMORY_ALLOW_LIVE_LLM=1",
            style: {
              ...styles.toggleButton,
              ...(restoreValue === "llm" ? styles.toggleButtonActive : {}),
              ...((controlsDisabled || (!livePermitted && restoreValue !== "llm"))
                ? styles.toggleButtonDisabled : {}),
            },
            disabled: controlsDisabled || (!livePermitted && restoreValue !== "llm"),
            onClick: () => patchDraft({ restoreMode: "llm" }),
          }, "LLM"),
        ]),
        React.createElement("div", { key: "restore-hint", style: styles.hint },
          livePermitted
            ? "LLM restore: deepseek-flash, temperature=0, JSON-only; при ошибке — deterministic fallback."
            : "LLM restore запрещён: запустите DSH с MEMORY_ALLOW_LIVE_LLM=1."),
      ]);

      const scenarioButton = (id, label) => React.createElement("button", {
        key: id,
        type: "button",
        "data-scenario-mode": id,
        "aria-pressed": scenarioChoice === id,
        style: {
          ...styles.toggleButton,
          ...(scenarioChoice === id ? styles.toggleButtonActive : {}),
          ...(controlsDisabled ? styles.toggleButtonDisabled : {}),
        },
        disabled: controlsDisabled,
        onClick: () => setScenarioChoice(id),
      }, label);

      const runButton = readOnlyScenario
        ? React.createElement("button", {
          key: "readonly",
          type: "button",
          style: { ...styles.button, ...styles.buttonDisabled },
          disabled: true,
        }, "Только просмотр")
        : runActive
          ? React.createElement("button", {
            key: "stop",
            type: "button",
            style: busy ? { ...styles.dangerButton, ...styles.buttonDisabled } : styles.dangerButton,
            disabled: busy,
            onClick: stopRun,
          }, "Остановить")
          : React.createElement("button", {
            key: "start",
            type: "button",
            style: (busy || !draft || !status || !livePermitted || !runtimeReady)
              ? { ...styles.button, ...styles.buttonDisabled }
              : styles.button,
            disabled: busy || !draft || !status || !livePermitted || !runtimeReady,
            onClick: startRun,
          }, "Запустить сценарий");

      const actionsCard = React.createElement("div", { key: "actions", style: styles.card }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Сценарии"),
        React.createElement("div", { key: "scenario-toggle", style: styles.toggleRow }, [
          scenarioButton("a", "A"),
          scenarioButton("b", "B"),
          scenarioButton("both", "A+B"),
        ]),
        runButton,
        React.createElement("div", { key: "hint", style: styles.hint },
          "Один сценарий = одна видимая DSH chat session (preset memory-chat), 15 последовательных ходов; скрытых чатов нет. Панель не генерирует ответы."),
        readOnlyScenario ? React.createElement("div", {
          key: "readonly",
          style: styles.notice,
        }, "Панель открыта в scenario-сессии: доступен только просмотр. Запуск и настройки — в control-сессии.") : null,
        !livePermitted ? React.createElement("div", {
          key: "gate",
          style: styles.notice,
        }, "Запуск отключён: нужен MEMORY_ALLOW_LIVE_LLM=1 и разрешение капитана/пользователя.") : null,
        !runtimeReady ? React.createElement("div", {
          key: "runtime",
          style: styles.notice,
        }, "Запуск отключён: нет ctx.sessions/ctx.uiWorkspace для видимых сессий.") : null,
        error ? React.createElement("div", { key: "error", style: styles.error }, error) : null,
      ]);

      const sessionsCard = React.createElement("div", { key: "sessions", style: styles.card }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Видимые chat sessions"),
        (run?.scenarios || []).length === 0
          ? React.createElement("div", { key: "none", style: styles.hint }, "run не запущен")
          : (run.scenarios || []).map((scenario) => React.createElement("div", {
            key: scenario.id,
            style: styles.row,
          }, [
            React.createElement("span", { key: "label", style: styles.label },
              `${scenario.id.toUpperCase()} · ${scenario.sessionId ? "session" : "не привязана"}`),
            React.createElement("span", { key: "sid", style: { ...styles.hint, ...styles.mono } },
              scenario.sessionId ?? "—"),
            scenario.sessionId ? React.createElement("button", {
              key: "open",
              type: "button",
              style: styles.toggleButton,
              onClick: () => openChat(scenario.sessionId),
            }, "Открыть чат") : null,
          ])),
      ]);

      const progressCard = React.createElement("div", { key: "progress", style: styles.card }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Live-прогресс"),
        React.createElement("div", { key: "line", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label },
            run ? `${done}/${total}` : "run не запущен"),
          React.createElement("span", { key: "hint", style: styles.hint },
            run ? String(run.status) : "—"),
        ]),
        React.createElement("div", { key: "outer", style: styles.progressOuter },
          React.createElement("div", { key: "inner", style: { ...styles.progressInner, width: `${percent}%` } })),
        currentHint ? React.createElement("div", { key: "current", style: styles.hint },
          `сейчас: ${currentHint}`) : null,
        (run?.scenarios || []).map((scenario) => React.createElement("div", {
          key: scenario.id,
          style: styles.row,
        }, [
          React.createElement("span", { key: "label", style: styles.label },
            `${scenario.id.toUpperCase()} · ${scenario.completed}/${scenario.total}`),
          React.createElement("span", { key: "hint", style: styles.hint },
            scenario.status ?? "—"),
        ])),
      ]);

      const messageRows = [];
      for (const scenario of run?.scenarios || []) {
        const messages = scenarioMessages(scenario.id);
        const items = new Map((run?.items || [])
          .filter((item) => item.scenario === scenario.id)
          .map((item) => [item.messageId, item]));
        for (const message of messages) {
          const item = items.get(message.id) ?? null;
          const comparison = item?.comparison ?? null;
          const detail = details[message.id] ?? null;
          const row = React.createElement("tr", {
            key: message.id,
            style: styles.clickableRow,
            onClick: () => toggleDetail(message.id),
            title: "Показать вопрос, restored question, ответ, источники и память",
          }, [
            React.createElement("td", { key: "id", style: styles.idLink }, message.id),
            React.createElement("td", { key: "fu", style: styles.td },
              message.followup ? `#${message.followup_index}` : "—"),
            React.createElement("td", { key: "rag", style: styles.tdMono },
              item ? (item.ragCalls > 0 ? "yes" : "NO") : "—"),
            React.createElement("td", { key: "src", style: styles.tdMono },
              item ? String(item.sourceCount) : "—"),
            React.createElement("td", { key: "cit", style: styles.tdMono },
              item ? flag(item.assistantCitedSource) : "—"),
            React.createElement("td", { key: "weak", style: styles.tdMono },
              item ? `${item.weakContext ? "w" : ""}${item.emptyContext ? "e" : ""}` || "—" : "—"),
            React.createElement("td", { key: "raw", style: styles.tdMono },
              comparison
                ? flag(comparison.rawHitAtTopK)
                : (item ? flag(item.restoredHitAtTopK) : "—")),
            React.createElement("td", { key: "restored", style: styles.tdMono },
              comparison
                ? flag(comparison.restoredHitAtTopK)
                : (item ? flag(item.restoredHitAtTopK) : "—")),
            React.createElement("td", { key: "ranks", style: styles.tdMono },
              comparison && Array.isArray(comparison.restoredRequiredRanks)
                ? comparison.restoredRequiredRanks.join(",")
                : (item && Array.isArray(item.restoredRequiredRanks)
                  ? item.restoredRequiredRanks.join(",")
                  : "—")),
            React.createElement("td", { key: "ms", style: styles.tdMono },
              item ? `${item.durationMs} мс` : (detail ? "detail" : "—")),
          ]);
          messageRows.push(row);
          const detailRow = renderDetailRow(message.id, 10);
          if (detailRow) messageRows.push(detailRow);
        }
      }

      const aggregateCard = React.createElement("div", { key: "aggregate", style: styles.card }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Follow-up: raw vs restored"),
        React.createElement("div", { key: "line", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label },
            `rawHits ${run?.aggregates?.followups?.rawHits ?? 0}/${followupTotal}`),
          React.createElement("span", { key: "hint", style: styles.hint },
            `restoredHits ${run?.aggregates?.followups?.restoredHits ?? 0}/${followupTotal}`),
        ]),
        React.createElement("div", { key: "line2", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label },
            `hitGain ${run?.aggregates?.followups?.hitGain ?? 0}`),
          React.createElement("span", { key: "hint", style: styles.hint },
            `rawMiss→restoredHit ${run?.aggregates?.followups?.rawMissRestoredHit ?? 0}`),
        ]),
        React.createElement("div", { key: "line3", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label },
            `rawCoverage ${run?.aggregates?.followups?.rawCoverage ?? 0}/${followupTotal}`),
          React.createElement("span", { key: "hint", style: styles.hint },
            `restoredCoverage ${run?.aggregates?.followups?.restoredCoverage ?? 0}/${followupTotal}`),
        ]),
        React.createElement("div", { key: "line4", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label },
            `restoreApplied ${run?.aggregates?.followups?.restoreAppliedOnFollowups ?? 0}/${followupTotal}`),
          React.createElement("span", { key: "hint", style: styles.hint },
            `meanMrr raw ${formatNumber(run?.aggregates?.followups?.meanRawMrr)} / restored ${formatNumber(run?.aggregates?.followups?.meanRestoredMrr)}`),
        ]),
        React.createElement("div", { key: "legend", style: styles.legend },
          "Как читать таблицу:\n"
          + "fu — номер неполного follow-up (#1…5); «—» обычный вопрос.\n"
          + "rag — вызывался ли memory_search/RAG на ходе.\n"
          + "src — число источников в результате.\n"
          + "cited — сослался ли финальный ответ ассистента на источник.\n"
          + "w/e — weak/empty context: нехватка контекста.\n"
          + "raw — gold-чанк найден в top-K по исходному вопросу.\n"
          + "rest — gold-чанк найден после восстановления standalone-вопроса.\n"
          + "ranks — позиции обязательных gold-чанков в restored top-K; 0 — не найден.\n"
          + "ms — длительность хода."),
        React.createElement("div", { key: "table-wrap", style: styles.tableWrap },
          React.createElement("table", { style: styles.table }, [
            React.createElement("thead", { key: "head" }, React.createElement("tr", null, [
              React.createElement("th", { key: "id", style: styles.th }, "id"),
              React.createElement("th", { key: "fu", style: styles.th }, "fu"),
              React.createElement("th", { key: "rag", style: styles.th }, "rag"),
              React.createElement("th", { key: "src", style: styles.th }, "src"),
              React.createElement("th", { key: "cit", style: styles.th }, "cited"),
              React.createElement("th", { key: "weak", style: styles.th }, "w/e"),
              React.createElement("th", { key: "raw", style: styles.th }, "raw"),
              React.createElement("th", { key: "restored", style: styles.th }, "rest"),
              React.createElement("th", { key: "ranks", style: styles.th }, "ranks"),
              React.createElement("th", { key: "ms", style: styles.th }, "ms"),
            ])),
            React.createElement("tbody", { key: "body" }, messageRows),
          ])),
      ]);

      const memoryCard = React.createElement("div", { key: "memory", style: styles.card }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Память задачи"),
        (run?.scenarios || []).length === 0
          ? React.createElement("div", { key: "none", style: styles.hint }, "run не запущен")
          : (run.scenarios || []).map((scenario) => {
            const memory = scenario.memory ?? scenario.metrics?.memory ?? {};
            const constraints = Array.isArray(memory.constraints) ? memory.constraints : [];
            const clarified = Array.isArray(memory.clarified) ? memory.clarified : [];
            return React.createElement("div", {
              key: scenario.id,
              style: { ...styles.memoryBlock, borderTop: `0.5px solid ${palette.border}` },
            }, [
              React.createElement("div", { key: "head", style: styles.row }, [
                React.createElement("span", { key: "label", style: styles.label },
                  `${scenario.id.toUpperCase()} · constraints ${memory.constraintsCount ?? constraints.length}`
                    + ` · clarified ${memory.clarifiedCount ?? clarified.length}`
                    + ` · changed ${memory.goalChangedCount ?? 0}`),
                React.createElement("span", { key: "hint", style: styles.hint },
                  scenario.goalCheck
                    ? `goalRetained=${scenario.goalCheck.goalRetained}${scenario.goalCheck.missingGroups?.length ? ` missing=${scenario.goalCheck.missingGroups.join(",")}` : ""}`
                    : "goal-check на 15-м —"),
              ]),
              React.createElement("div", { key: "goal-label", style: styles.detailLabel }, "goal"),
              React.createElement("div", { key: "goal", style: styles.detailPre },
                memory.goal ?? "—"),
              React.createElement("div", { key: "constraints-label", style: styles.detailLabel }, "constraints"),
              React.createElement("ul", { key: "constraints", style: styles.detailList },
                constraints.length > 0
                  ? constraints.map((value, index) => React.createElement(
                    "li", { key: `c${index}` }, String(value),
                  ))
                  : React.createElement("li", { key: "none" }, "—")),
              React.createElement("div", { key: "clarified-label", style: styles.detailLabel }, "clarified"),
              React.createElement("ul", { key: "clarified", style: styles.detailList },
                clarified.length > 0
                  ? clarified.map((value, index) => React.createElement(
                    "li", { key: `q${index}` }, String(value),
                  ))
                  : React.createElement("li", { key: "none" }, "—")),
              !Array.isArray(memory.constraints)
                ? React.createElement("div", { key: "restored", style: styles.hint },
                  "Полное содержимое памяти доступно только в памяти текущего процесса DSH.")
                : null,
            ]);
          }),
      ]);

      const totalsCard = React.createElement("div", { key: "totals", style: styles.card }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "ИТОГО / gates"),
        React.createElement("pre", { key: "pre", style: styles.pre }, gateLines(run).join("\n")),
      ]);

      return React.createElement("div", { style: styles.root, "data-memory-lab-panel": true }, [
        header,
        statusCard,
        settingsCard,
        actionsCard,
        sessionsCard,
        progressCard,
        aggregateCard,
        memoryCard,
        totalsCard,
      ]);
    }

    function register(ctx) {
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: TAB_KIND,
        priority: "extension",
        title: () => "Memory Lab",
        guide: [{
          id: "memory-lab",
          order: 25,
          title: () => "Memory Lab",
          description: () => "RAG + память задачи в видимом DSH-чате",
        }],
      }), "memory-lab: right sidebar type");

      ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
        name: "sidebar.right.pane.tab",
        key: TAB_ID,
      }, (props) => React.createElement(MemoryLabPanel, { ...props, runtime: ctx }))), "memory-lab: right sidebar body");
    }

    function apply(ctx) {
      register(ctx);
    }

    exports.apply = apply;
    exports.inject = ["slots", "sidebarRightTabs", "sessions", "uiWorkspace"];
    exports.__internals = {
      RunnerError,
      apiFetch,
      durableEvents,
      maxSeq,
      eventsAfter,
      extractUserTurn,
      extractAssistantTurn,
      extractToolResults,
      parseMemorySearchResult,
      citedSource,
      summarizeTurnEvents,
      waitForAssistantTurn,
      createScenarioRunner,
      createRunController,
      isActiveRun,
      readSessionRunId,
      writeSessionRunId,
      clearSessionRunId,
      sessionKey,
    };
    return module.exports;
  },
});
