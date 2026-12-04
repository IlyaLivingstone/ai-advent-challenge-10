window.__ModuleLoader__.load({
  id: "@ilyalivingstone/dsh-citation-lab",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const React = require("react");

    const API = "/citation-lab/api";
    const TAB_ID = "@ilyalivingstone/dsh-citation-lab/panel";
    const TAB_KIND = "citation-lab";
    const SESSION_RUN_KEY = "citation-lab:session-run:v1";
    const INDEX_IDS = ["s1", "s2"];
    const TERMINAL = new Set(["completed", "failed", "cancelled"]);
    const ABSTAIN_REASONS = [
      "weak_context",
      "empty_context",
      "generator_abstain",
      "no_sources",
      "no_verified_quotes",
    ];
    const ERROR_LABELS = {
      llm_not_permitted: "LLM-режим запрещён без CITATION_ALLOW_LIVE_LLM=1",
      index_unavailable: "индекс недоступен — проверьте каталог, метаданные и модель",
      config_invalid: "некорректные настройки",
      questions_unavailable: "набор вопросов недоступен (control/trap JSON)",
      trap_set_invalid: "trap-набор не соответствует контракту (ровно 5 вопросов)",
      run_active: "уже идёт проверка — дождитесь завершения или остановите её",
      run_terminal: "проверка уже завершена",
      run_not_found: "run не найден",
      loopback_only: "API доступен только с loopback",
      service_error: "ошибка retrieval-сервиса",
      index_error: "ошибка индекса",
      llm_error: "ошибка модели",
      invalid_structured_answer: "модель вернула ответ вне обязательной схемы",
      judge_error: "ошибка semantic judge",
      question_invalid: "некорректный вопрос",
      body_too_large: "слишком большое тело запроса",
      unsupported_media_type: "нужен application/json",
      not_found: "неизвестный endpoint",
      internal: "внутренняя ошибка",
    };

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
      return Boolean(run && (run.status === "starting" || run.status === "running"));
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

    function formatRate(value) {
      return typeof value === "number" && Number.isFinite(value) ? formatNumber(value) : "n/a";
    }

    function statusLabel(status) {
      if (status === "answered") return "answered";
      if (status === "abstain") return "abstain";
      if (status === "error") return "error";
      return "—";
    }

    function statusText(entry) {
      if (!entry?.available) return "недоступен";
      return `${entry.chunks} чанков · ${entry.strategy || "?"} · ${entry.embedder || "?"} · dim ${entry.dim || "?"}`;
    }

    function serviceText(service) {
      if (!service) return "не запущен";
      if (service.state === "ready") return `тёплый: ${service.index || "—"}`;
      if (service.state === "starting") return "прогревается…";
      if (service.state === "failed") return `ошибка: ${String(service.error || "warm-up").slice(0, 140)}`;
      if (service.state === "unavailable") return "нет доступного индекса";
      return "не запущен";
    }

    function diagnosticLabel(diagnostic) {
      if (!diagnostic) return "";
      const parts = [];
      if (diagnostic.stage) parts.push(`stage=${diagnostic.stage}`);
      if (diagnostic.shape) parts.push(`shape=${diagnostic.shape}`);
      if (diagnostic.field) parts.push(`field=${diagnostic.field}`);
      if (diagnostic.reason) parts.push(`reason=${diagnostic.reason}`);
      if (Number.isInteger(diagnostic.count)) parts.push(`count=${diagnostic.count}`);
      if (diagnostic.finish) parts.push(`finish=${diagnostic.finish}`);
      if (diagnostic.httpClass) parts.push(`http=${diagnostic.httpClass}`);
      if (diagnostic.providerCode) parts.push(`provider=${diagnostic.providerCode}`);
      return parts.length > 0 ? ` [${parts.join(", ")}]` : "";
    }

    function errorSummary(run) {
      const counts = new Map();
      for (const entry of run?.errors || []) {
        const key = `${entry.code}|${JSON.stringify(entry.diagnostic || null)}`;
        const current = counts.get(key) || {
          code: entry.code,
          diagnostic: entry.diagnostic || null,
          count: 0,
        };
        current.count += 1;
        counts.set(key, current);
      }
      return [...counts.values()].map(({ code, diagnostic, count }) => {
        const human = ERROR_LABELS[code] || code;
        return `${code} × ${count}: ${human}${diagnosticLabel(diagnostic)}`;
      });
    }

    function controlRows(run, plannedIds) {
      const items = new Map((run?.items || []).map((item) => [item.questionId, item]));
      const ids = plannedIds && plannedIds.length > 0
        ? plannedIds
        : [...items.keys()].filter((id) => id.startsWith("q"));
      return ids.map((id) => {
        const item = items.get(id) || null;
        return {
          id,
          status: item ? statusLabel(item.status) : "—",
          sources: item ? String(item.sourceCount) : "—",
          quotes: item ? String(item.quoteCount) : "—",
          unsupported: item ? String(item.unsupportedQuoteCount) : "—",
          semantic: item && typeof item.semanticMatch === "number"
            ? formatNumber(item.semanticMatch)
            : (item && item.kind === "control" ? "0" : "—"),
          duration: item ? `${item.durationMs} мс` : "—",
          reason: item?.abstainReason || null,
        };
      });
    }

    function trapRows(run, plannedIds) {
      const items = new Map((run?.items || []).map((item) => [item.questionId, item]));
      const ids = plannedIds && plannedIds.length > 0
        ? plannedIds
        : [...items.keys()].filter((id) => id.startsWith("tr"));
      return ids.map((id) => {
        const item = items.get(id) || null;
        const outcome = !item
          ? "—"
          : item.status === "abstain"
            ? "abstain"
            : item.status === "answered"
              ? "FABRICATION"
              : "error";
        return {
          id,
          outcome,
          reason: item?.abstainReason || "—",
          clarification: item ? (item.clarificationPresent ? "да" : "нет") : "—",
        };
      });
    }

    function gateLines(run) {
      const gates = run?.gates;
      if (!gates) return ["ИТОГО: ожидание…"];
      const flag = (value) => (value === true ? "PASS" : value === false ? "FAIL" : "n/a");
      const lines = [
        `ИТОГО: ${gates.pass === true ? "PASS" : "FAIL"}`,
        `    allEvaluated=${flag(gates.allEvaluated)}`,
        `    sourcesPresentOnAnswered=${flag(gates.sourcesPresentOnAnswered)}`,
        `    quotesPresentOnAnswered=${flag(gates.quotesPresentOnAnswered)}`,
        `    finalUnsupportedQuotes=${gates.finalUnsupportedQuotes}`,
        `    trapAbstainRate=${formatRate(gates.trapAbstainRate)}`,
        `    trapFabricationRate=${formatRate(gates.trapFabricationRate)}`,
        `    clarificationPresent=${flag(gates.clarificationPresent)}`,
        `    semanticMatchPassRate=${formatRate(gates.semanticMatchPassRate)}`,
      ];
      const aggregates = run?.aggregates;
      if (aggregates) {
        lines.push(
          `    control: ${aggregates.control.answered} answered / ${aggregates.control.abstained} abstain`,
          `    control presence: sources=${formatRate(aggregates.control.sourcesPresenceRate)}`
            + ` quotes=${formatRate(aggregates.control.quotesPresenceRate)}`,
          `    trap: ${aggregates.trap.abstained} abstain / ${aggregates.trap.answered} answered`
            + ` (fabrication ${formatRate(aggregates.trap.trapFabricationRate)})`,
          `    quotes: draft ${aggregates.quotes.draftQuoteCount},`
            + ` unsupported ${aggregates.quotes.unsupportedDraftQuoteCount}`
            + ` (rate ${formatRate(aggregates.quotes.unsupportedQuoteRate)})`,
          `    clarification: ${formatRate(aggregates.clarification.clarificationPresenceRate)}`,
        );
        const reasons = ABSTAIN_REASONS
          .filter((reason) => (aggregates.abstainReasons?.[reason] || 0) > 0)
          .map((reason) => `${reason}=${aggregates.abstainReasons[reason]}`);
        if (reasons.length > 0) lines.push(`    abstainReasons: ${reasons.join(", ")}`);
      }
      return lines;
    }

    function CitationLabPanel({ sessionId, useTabInfo }) {
      const tabInfo = typeof useTabInfo === "function" ? useTabInfo() : null;
      const effectiveSessionId = sessionId || tabInfo?.tab?.id || "unknown";
      const [status, setStatus] = React.useState(null);
      const [draft, setDraft] = React.useState(null);
      const [run, setRun] = React.useState(null);
      const [activeRunId, setActiveRunId] = React.useState(null);
      const [error, setError] = React.useState("");
      const [busy, setBusy] = React.useState(false);
      const [detail, setDetail] = React.useState(null);
      const saveTimer = React.useRef(null);
      const detailRequest = React.useRef(0);
      const runActive = isActiveRun(run);
      const livePermitted = status?.capabilities?.liveLlmPermitted === true;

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
        // A session switch must never keep rendering the previous session's run.
        if (saveTimer.current) clearTimeout(saveTimer.current);
        setRun(null);
        setActiveRunId(null);
        setDetail(null);
        (async () => {
          const payload = await refreshStatus();
          if (cancelled || !payload) return;
          setDraft(payload.config);
          const stored = readSessionRunId(effectiveSessionId);
          if (!stored) return;
          try {
            const snapshot = await apiFetch(`/run/${encodeURIComponent(stored)}`);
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
            setStatus((current) => current ? { ...current, config: payload.config } : current);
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

      const toggleDetail = async (questionId) => {
        if (!run?.runId) return;
        if (detail?.questionId === questionId && !detail.loading) {
          setDetail(null);
          return;
        }
        const request = detailRequest.current + 1;
        detailRequest.current = request;
        setDetail({ questionId, loading: true });
        try {
          const payload = await apiFetch(
            `/run/${encodeURIComponent(run.runId)}/item/${encodeURIComponent(questionId)}`,
          );
          if (detailRequest.current === request) setDetail({ ...payload, loading: false });
        } catch (reason) {
          if (detailRequest.current === request) {
            setDetail({
              questionId,
              loading: false,
              error: String(reason.message || reason),
            });
          }
        }
      };

      const startRun = async () => {
        if (!draft) return;
        setBusy(true);
        setError("");
        setDetail(null);
        try {
          // Persist the effective controls first, then run exactly them.
          await apiFetch("/config", { method: "POST", body: draft });
          const payload = await apiFetch("/run", { method: "POST", body: { config: draft } });
          writeSessionRunId(effectiveSessionId, payload.runId);
          setRun({
            ok: true,
            runId: payload.runId,
            status: payload.status,
            startedAt: new Date().toISOString(),
            finishedAt: null,
            config: payload.config,
            progress: {
              totalItems: payload.totalItems,
              completedItems: 0,
              currentQuestionId: null,
              currentKind: null,
            },
            service: null,
            items: [],
            aggregates: null,
            gates: null,
            errors: [],
          });
          setActiveRunId(payload.runId);
        } catch (reason) {
          setError(String(reason.message || reason));
        } finally {
          setBusy(false);
        }
      };

      const stopRun = async () => {
        if (!activeRunId) return;
        setBusy(true);
        setError("");
        try {
          const snapshot = await apiFetch(
            `/run/${encodeURIComponent(activeRunId)}/cancel`,
            { method: "POST" },
          );
          setRun(snapshot);
        } catch (reason) {
          setError(String(reason.message || reason));
        } finally {
          setBusy(false);
        }
      };

      const total = run?.progress?.totalItems ?? status?.questions?.total ?? 15;
      const done = run?.progress?.completedItems ?? 0;
      const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
      const currentHint = runActive && run?.progress
        ? [run.progress.currentQuestionId, run.progress.currentKind].filter(Boolean).join(" / ")
        : "";
      const rows = controlRows(run, status?.questions?.control?.ids);
      const traps = trapRows(run, status?.questions?.trap?.ids);
      const errors = errorSummary(run);

      const renderDetailRow = (row, colSpan) => {
        if (detail?.questionId !== row.id) return null;
        const loading = detail.loading === true;
        const sources = Array.isArray(detail.sources) ? detail.sources : [];
        const quotes = Array.isArray(detail.quotes) ? detail.quotes : [];
        return React.createElement("tr", { key: `${row.id}-detail` }, [
          React.createElement("td", {
            key: "cell",
            colSpan,
            style: styles.detailCell,
          }, [
            React.createElement("div", { key: "q-label", style: styles.detailLabel }, "Вопрос"),
            React.createElement("div", { key: "q", style: styles.detailPre },
              loading ? "Загрузка…" : (detail.question ?? "—")),
            React.createElement("div", { key: "a-label", style: styles.detailLabel }, "Ответ"),
            React.createElement("div", {
              key: "a",
              style: {
                ...styles.detailPre,
                color: detail.error ? palette.danger : palette.text,
              },
            }, loading ? "Загрузка…"
              : detail.error ? detail.error
                : (detail.answer ?? `нет ответа (${detail.status ?? "error"})`)),
            detail.clarification ? React.createElement(React.Fragment, { key: "clar" }, [
              React.createElement("div", { key: "label", style: styles.detailLabel },
                "Уточнение"),
              React.createElement("div", { key: "text", style: styles.detailPre },
                detail.clarification),
            ]) : null,
            !loading && !detail.error ? React.createElement("div", {
              key: "s-label",
              style: styles.detailLabel,
            }, "Источники") : null,
            !loading && !detail.error ? React.createElement("ul", {
              key: "sources",
              style: styles.detailList,
            }, sources.length > 0 ? sources.map((source, index) => (
              React.createElement("li", { key: `${source.chunk_id}-${index}` },
                `${source.source} · ${source.section} (chunk_id=${source.chunk_id})`)
            )) : React.createElement("li", { key: "none" }, "—")) : null,
            !loading && !detail.error ? React.createElement("div", {
              key: "q-label2",
              style: styles.detailLabel,
            }, "Цитаты") : null,
            !loading && !detail.error ? React.createElement("ul", {
              key: "quotes",
              style: styles.detailList,
            }, quotes.length > 0 ? quotes.map((quote, index) => (
              React.createElement("li", { key: `${quote.chunk_id}-${index}` },
                `[${quote.chunk_id}] «${quote.quote}»`)
            )) : React.createElement("li", { key: "none" }, "—")) : null,
            !loading && !detail.error ? React.createElement("div", {
              key: "memory-note",
              style: { ...styles.hint, marginTop: "6px" },
            }, "Детали доступны только в памяти текущего процесса DSH.") : null,
          ]),
        ]);
      };
      const controlsDisabled = runActive || !draft;
      const threshold = draft?.abstainThreshold ?? 0.4;
      const generatorValue = draft?.generator ?? "extractive";
      const judgeValue = draft?.judgeMode ?? "deterministic";
      const chatQueryValue = draft?.chatQueryMode ?? "agent";
      const indexValue = draft?.index ?? "s1";

      const header = React.createElement("div", { key: "header", style: styles.header }, [
        React.createElement("h2", { key: "title", style: styles.title }, "Citation Lab"),
        React.createElement("span", { key: "badge", style: styles.badge }, "Day 24 / DSH"),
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
            style: {
              ...styles.pill,
              color: livePermitted ? palette.success : palette.muted,
            },
          }, livePermitted ? "разрешён" : "запрещён (CITATION_ALLOW_LIVE_LLM)"),
        ]),
        React.createElement("div", { key: "questions", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "Вопросов"),
          React.createElement("span", { key: "value", style: styles.hint },
            status
              ? `${status.questions?.control?.count ?? 0} control + ${status.questions?.trap?.count ?? 0} trap`
              : "загрузка…"),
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
              name: `citation-lab-index-${effectiveSessionId}`,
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
          "Слабое совпадение ниже порога → «Не знаю.» + уточнение. По умолчанию 0.40."),
        React.createElement("div", { key: "generator-label", style: styles.groupLabel }, "Генератор ответа"),
        React.createElement("div", { key: "generator", style: styles.toggleRow }, [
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
              ? "Ответ генерирует deepseek-flash по найденным чанкам"
              : "Требуется запуск с CITATION_ALLOW_LIVE_LLM=1",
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
            ? "Применяется к проверке и ручному чату. LLM: deepseek-flash по найденным чанкам."
            : "Применяется к проверке и ручному чату. LLM запрещён: запустите DSH с CITATION_ALLOW_LIVE_LLM=1."),
        React.createElement("div", { key: "judge", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "Semantic judge"),
          React.createElement("select", {
            key: "select",
            style: styles.select,
            value: judgeValue,
            disabled: controlsDisabled,
            onChange: (event) => patchDraft({ judgeMode: event.target.value }),
          }, [
            React.createElement("option", { key: "det", value: "deterministic" }, "deterministic"),
            React.createElement("option", {
              key: "llm",
              value: "llm",
              disabled: !livePermitted && judgeValue !== "llm",
            }, "llm judge"),
          ]),
        ]),
      ]);

      const chatCard = React.createElement("div", { key: "chat", style: styles.card }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Ручной чат"),
        React.createElement("div", { key: "hint", style: styles.hint },
          "Preset Citation Lab · chat. Панель не создаёт сессию и не показывает ответ — вопрос задаётся в DSH-чате."),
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
            ? "Сразу в retrieval: tool без аргумента question, берётся последнее сообщение пользователя."
            : "Через LLM: модель может передать уточнённый question; без него используется исходное сообщение."),
      ]);

      const runButton = runActive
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
          style: (busy || !draft || !status) ? { ...styles.button, ...styles.buttonDisabled } : styles.button,
          disabled: busy || !draft || !status,
          onClick: startRun,
        }, "Запустить проверку");

      const actionsCard = React.createElement("div", { key: "actions", style: styles.card }, [
        runButton,
        React.createElement("div", { key: "hint", style: styles.hint },
          "15 вопросов: 10 control + 5 trap. Панель не создаёт чаты и не показывает ответы."),
        error ? React.createElement("div", { key: "error", style: styles.error }, error) : null,
        errors.length > 0 ? React.createElement("div", {
          key: "run-errors",
          style: styles.error,
        }, errors.join("\n")) : null,
        run?.status === "failed" ? React.createElement("div", {
          key: "failed",
          style: styles.notice,
        }, "Run завершился без оценённых элементов: проверьте Java-сервис, индекс и модель.") : null,
      ]);

      const progressCard = React.createElement("div", { key: "progress", style: styles.card }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Live-статистика"),
        React.createElement("div", { key: "line", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label },
            run ? `${done}/${total}` : "run не запущен"),
          React.createElement("span", { key: "hint", style: styles.hint },
            run ? String(run.status) : "—"),
        ]),
        React.createElement("div", { key: "outer", style: styles.progressOuter },
          React.createElement("div", { key: "inner", style: { ...styles.progressInner, width: `${percent}%` } })),
        currentHint ? React.createElement("div", {
          key: "current",
          style: styles.hint,
        }, `сейчас: ${currentHint}`) : null,
        React.createElement("div", { key: "table-wrap", style: styles.tableWrap },
          React.createElement("table", { style: styles.table }, [
            React.createElement("thead", { key: "head" }, React.createElement("tr", null, [
              React.createElement("th", { key: "id", style: styles.th }, "id"),
              React.createElement("th", { key: "status", style: styles.th }, "status"),
              React.createElement("th", { key: "sources", style: styles.th }, "src"),
              React.createElement("th", { key: "quotes", style: styles.th }, "quotes"),
              React.createElement("th", { key: "unsupported", style: styles.th }, "unsup"),
              React.createElement("th", { key: "semantic", style: styles.th }, "semantic"),
              React.createElement("th", { key: "duration", style: styles.th }, "ms"),
            ])),
            React.createElement("tbody", { key: "body" }, rows.flatMap((row) => {
              const main = React.createElement("tr", {
                key: row.id,
                style: styles.clickableRow,
                onClick: () => toggleDetail(row.id),
                title: "Показать вопрос и ответ",
              }, [
                React.createElement("td", { key: "id", style: styles.idLink }, row.id),
                React.createElement("td", { key: "status", style: styles.td }, row.status),
                React.createElement("td", { key: "src", style: styles.tdMono }, row.sources),
                React.createElement("td", { key: "quotes", style: styles.tdMono }, row.quotes),
                React.createElement("td", { key: "unsup", style: styles.tdMono }, row.unsupported),
                React.createElement("td", { key: "semantic", style: styles.tdMono }, row.semantic),
                React.createElement("td", { key: "ms", style: styles.tdMono }, row.duration),
              ]);
              const detailRow = renderDetailRow(row, 7);
              return detailRow ? [main, detailRow] : [main];
            })),
          ])),
        React.createElement("div", { key: "trap-title", style: styles.groupLabel }, "Trap-вопросы (анти-галлюцинации)"),
        React.createElement("div", { key: "trap-table", style: styles.tableWrap },
          React.createElement("table", { style: styles.table }, [
            React.createElement("thead", { key: "head" }, React.createElement("tr", null, [
              React.createElement("th", { key: "id", style: styles.th }, "id"),
              React.createElement("th", { key: "outcome", style: styles.th }, "outcome"),
              React.createElement("th", { key: "reason", style: styles.th }, "reason"),
              React.createElement("th", { key: "clar", style: styles.th }, "clarification"),
            ])),
            React.createElement("tbody", { key: "body" }, traps.flatMap((row) => {
              const main = React.createElement("tr", {
                key: row.id,
                style: styles.clickableRow,
                onClick: () => toggleDetail(row.id),
                title: "Показать вопрос и ответ",
              }, [
                React.createElement("td", { key: "id", style: styles.idLink }, row.id),
                React.createElement("td", {
                  key: "outcome",
                  style: {
                    ...styles.td,
                    color: row.outcome === "FABRICATION" ? palette.danger : palette.text,
                  },
                }, row.outcome),
                React.createElement("td", { key: "reason", style: styles.td }, row.reason),
                React.createElement("td", { key: "clar", style: styles.td }, row.clarification),
              ]);
              const detailRow = renderDetailRow(row, 4);
              return detailRow ? [main, detailRow] : [main];
            })),
          ])),
        React.createElement("pre", { key: "totals", style: styles.pre }, gateLines(run).join("\n")),
      ]);

      return React.createElement("div", { style: styles.root, "data-citation-lab-panel": true }, [
        header,
        statusCard,
        settingsCard,
        chatCard,
        actionsCard,
        progressCard,
      ]);
    }

    function register(ctx) {
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: TAB_KIND,
        priority: "extension",
        title: () => "Citation Lab",
        guide: [{
          id: "citation-lab",
          order: 24,
          title: () => "Citation Lab",
          description: () => "Structured citations, literal quotes и анти-галлюцинации",
        }],
      }), "citation-lab: right sidebar type");

      ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
        name: "sidebar.right.pane.tab",
        key: TAB_ID,
      }, CitationLabPanel)), "citation-lab: right sidebar body");
    }

    function apply(ctx) {
      register(ctx);
    }

    exports.apply = apply;
    exports.inject = ["slots", "sidebarRightTabs"];
    return module.exports;
  },
});
