window.__ModuleLoader__.load({
  id: "@ilyalivingstone/dsh-rerank-lab",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const React = require("react");

    const API = "/rerank-lab/api";
    const TAB_ID = "@ilyalivingstone/dsh-rerank-lab/panel";
    const TAB_KIND = "rerank-lab";
    const SESSION_RUN_KEY = "rerank-lab:session-run:v1";
    const VARIANT_IDS = [
      "vector",
      "vector-filter-rerank",
      "hybrid-bm25",
      "vector-rewrite",
    ];
    const VARIANT_LABELS = {
      "vector": "V1 · vector",
      "vector-filter-rerank": "V2 · filter + rerank",
      "hybrid-bm25": "V3 · hybrid BM25 (RRF)",
      "vector-rewrite": "V4 · query rewrite",
    };
    const INDEX_IDS = ["s1", "s2"];
    const TERMINAL = new Set(["completed", "failed", "cancelled"]);
    const ERROR_LABELS = {
      rewrite_failed: "rewrite не удался — элемент не оценён",
      rewrite_missing: "rewrite не был передан",
      query_invalid: "некорректный запрос",
      index_error: "ошибка индекса",
      service_error: "ошибка retrieval-сервиса",
      internal: "внутренняя ошибка",
    };
    function sessionKey(sessionId) {
      return `${SESSION_RUN_KEY}:${sessionId}`;
    }

    function readSessionRunId(sessionId) {
      try {
        const value = window.localStorage.getItem(sessionKey(sessionId));
        return value || null;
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
        const code = payload?.code || `http_${response.status}`;
        const message = payload?.error || `HTTP ${response.status}`;
        const error = new Error(`${code}: ${message}`);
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

    function variantRow(variant, index, aggregate) {
      const planned = aggregate?.planned ?? 0;
      return {
        key: `${variant}|${index}`,
        variant,
        index,
        hit: aggregate ? `${aggregate.hit_at_post_top_k}/${planned}` : "—",
        coverage: aggregate ? `${aggregate.coverage_at_post_top_k}/${planned}` : "—",
        mrr: aggregate && aggregate.evaluated > 0 ? formatNumber(aggregate.mrr) : "—",
        noise: aggregate
          ? `${aggregate.noise_count_total} (${formatNumber(aggregate.noise_ratio_mean)})`
          : "—",
        errors: aggregate ? String(aggregate.errors) : "—",
      };
    }

    function winnerLines(run) {
      const lines = ["ИТОГО:"];
      if (!run) {
        lines.push("    run не запущен");
        return lines;
      }
      const total = run?.progress?.totalItems ?? 0;
      const done = run?.progress?.completedItems ?? 0;
      lines.push(`    ПРОГРЕСС: ${done}/${total}`);
      if (run?.winner) {
        lines.push(`    S1 vs S2: ${run.winner.overall} — ${run.winner.reason}`);
        for (const variant of Object.keys(run.winner.by_variant || {})) {
          const entry = run.winner.by_variant[variant];
          lines.push(`    ${variant}: ${entry.winner} — ${entry.reason}`);
        }
        const strategy = run.winner.overall === "s1"
          ? "S1 (structured)"
          : "S2 (fixed)";
        lines.push(`    CHUNKING-СТРАТЕГИЯ: ${strategy}`);
      } else if (run && TERMINAL.has(run.status)) {
        const reason = run.status === "failed"
          ? "нет оценённых элементов"
          : "нет данных для сравнения";
        lines.push(`    ПОБЕДИТЕЛЬ: — (${reason})`);
      } else {
        lines.push("    ПОБЕДИТЕЛЬ: ожидание…");
      }
      if (run?.rewrite?.enabled) {
        lines.push(
          `    REWRITE: ${run.rewrite.completed} ok / ${run.rewrite.failed} failed`
            + ` (${run.rewrite.model || "—"})`,
        );
      }
      const codes = [...new Set((run?.errors || []).map((entry) => entry.code))];
      if (codes.length > 0) {
        lines.push(`    ОШИБКИ: ${codes.join(", ")}`);
      }
      return lines;
    }

    function errorSummary(run) {
      const counts = new Map();
      for (const entry of run?.errors || []) {
        counts.set(entry.code, (counts.get(entry.code) || 0) + 1);
      }
      return [...counts.entries()].map(([code, count]) => {
        const human = ERROR_LABELS[code] || code;
        return `${code} × ${count}: ${human}`;
      });
    }

    function statusText(entry) {
      if (!entry?.available) return "недоступен";
      return `${entry.chunks} чанков · ${entry.strategy || "?"} · ${entry.embedder || "?"} · dim ${entry.dim || "?"}`;
    }

    function RerankLabPanel({ sessionId, useTabInfo }) {
      const tabInfo = typeof useTabInfo === "function" ? useTabInfo() : null;
      const effectiveSessionId = sessionId || tabInfo?.tab?.id || "unknown";
      const [status, setStatus] = React.useState(null);
      const [draft, setDraft] = React.useState(null);
      const [run, setRun] = React.useState(null);
      const [activeRunId, setActiveRunId] = React.useState(null);
      const [error, setError] = React.useState("");
      const [busy, setBusy] = React.useState(false);
      const saveTimer = React.useRef(null);
      const runActive = isActiveRun(run);
      const livePermitted = status?.capabilities?.liveLlmPermitted === true;

      const refreshStatus = async (adoptConfig) => {
        try {
          const payload = await apiFetch("/status");
          setStatus(payload);
          if (adoptConfig) {
            setDraft((current) => current ?? payload.config);
          }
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
        (async () => {
          const payload = await refreshStatus(false);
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
        if (status?.warmup?.state !== "starting") return undefined;
        const timer = setInterval(() => {
          void refreshStatus(false);
        }, 1000);
        return () => clearInterval(timer);
      }, [status?.warmup?.state]);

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
              void refreshStatus(false);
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
          } catch (reason) {
            setError(`config: ${reason.message || reason}`);
          }
        }, 500);
      };

      const patchDraft = (patch) => {
        if (!draft) return;
        const next = { ...draft, ...patch };
        setDraft(next);
        scheduleSave(next);
      };

      const toggleVariant = (id) => {
        if (runActive || !draft) return;
        if (id === "vector-rewrite" && !livePermitted) return;
        const selected = draft.variants.includes(id)
          ? draft.variants.filter((value) => value !== id)
          : [...draft.variants, id];
        const variants = VARIANT_IDS.filter((value) => selected.includes(value));
        if (variants.length === 0) return;
        patchDraft({
          variants,
          rewriteEnabled: variants.includes("vector-rewrite"),
        });
      };

      const chooseIndexes = (value) => {
        if (runActive) return;
        const indexes = value === "both" ? [...INDEX_IDS] : [value];
        patchDraft({ indexes });
      };

      const startRun = async () => {
        if (!draft) return;
        setBusy(true);
        setError("");
        try {
          // Persist the effective controls first, then run exactly them.
          await apiFetch("/config", { method: "POST", body: draft });
          const payload = await apiFetch("/run", {
            method: "POST",
            body: { config: draft },
          });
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
              currentIndex: null,
              currentVariant: null,
            },
            rewrite: {
              enabled: payload.config.rewriteEnabled,
              provider: null,
              model: null,
              completed: 0,
              failed: 0,
            },
            service: null,
            aggregates: [],
            winner: null,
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

      const runConfig = run?.config || draft;
      const rows = [];
      if (runConfig) {
        const aggMap = new Map(
          (run?.aggregates || []).map((entry) => [`${entry.variant}|${entry.index}`, entry]),
        );
        for (const variant of VARIANT_IDS) {
          if (!runConfig.variants.includes(variant)) continue;
          for (const index of INDEX_IDS) {
            if (!runConfig.indexes.includes(index)) continue;
            rows.push(variantRow(
              variant,
              index,
              aggMap.get(`${variant}|${index}`),
            ));
          }
        }
      }

      const total = run?.progress?.totalItems ?? 0;
      const done = run?.progress?.completedItems ?? 0;
      const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
      const currentHint = runActive && run?.progress
        ? [run.progress.currentIndex, run.progress.currentVariant].filter(Boolean).join(" / ")
        : "";
      const errors = errorSummary(run);
      const indexValue = draft?.indexes?.length === 2 ? "both" : draft?.indexes?.[0] || "both";
      const filterEnabled = draft?.variants?.includes("vector-filter-rerank") === true;
      const thresholdOff = draft?.similarityThreshold === null;

      const header = React.createElement("div", { key: "header", style: styles.header }, [
        React.createElement("h2", { key: "title", style: styles.title }, "Rerank Lab"),
        React.createElement("span", { key: "badge", style: styles.badge }, "Day 23 / DSH"),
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
        React.createElement("div", { key: "rewrite", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "Live rewrite"),
          React.createElement("span", {
            key: "pill",
            style: {
              ...styles.pill,
              color: livePermitted ? palette.success : palette.muted,
            },
          }, livePermitted ? "разрешён" : "запрещён (RERANK_ALLOW_LIVE_LLM)"),
        ]),
        React.createElement("div", { key: "service", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "Сервис"),
          React.createElement("span", { key: "value", style: styles.hint },
            run?.service
              ? `тёплый: ${(run.service.indexes || []).join(", ")}`
              : status?.warmup?.state === "ready"
                ? `тёплый: ${(status.warmup.indexes || []).join(", ") || "—"}`
                : status?.warmup?.state === "starting"
                  ? "прогревается…"
                  : status?.warmup?.state === "failed"
                    ? `ошибка: ${String(status.warmup.error || "warm-up").slice(0, 140)}`
                    : status?.warmup?.state === "unavailable"
                      ? "нет доступных индексов"
                      : "не запущен"),
        ]),
        React.createElement("div", { key: "questions", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "Вопросов в наборе"),
          React.createElement("span", { key: "value", style: styles.hint },
            String(status?.questions?.count ?? 0)),
        ]),
      ]);

      const controlsDisabled = runActive || !draft;
      const controlCard = React.createElement("div", {
        key: "controls",
        style: { ...styles.card, ...(controlsDisabled ? styles.controlsDisabled : {}) },
      }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Матрица"),
        React.createElement("div", { key: "variants-label", style: styles.groupLabel }, "Варианты"),
        React.createElement("div", { key: "variants" }, VARIANT_IDS.map((id) => {
          const checked = draft?.variants?.includes(id) === true;
          // Without live permission V4 cannot be enabled, but an already saved
          // V4 selection must stay removable so the panel can never deadlock.
          const disabled = controlsDisabled
            || (id === "vector-rewrite" && !livePermitted && !checked);
          const hint = id === "vector-rewrite"
            ? (livePermitted ? "требует модель и сеть" : "нет разрешения на live LLM")
            : null;
          return React.createElement("label", { key: id, style: styles.checkRow }, [
            React.createElement("input", {
              key: "box",
              type: "checkbox",
              checked,
              disabled,
              onChange: () => toggleVariant(id),
            }),
            React.createElement("span", { key: "text", style: styles.checkLabel }, VARIANT_LABELS[id]),
            hint ? React.createElement("span", { key: "hint", style: styles.hint }, hint) : null,
          ]);
        })),
        React.createElement("div", { key: "indexes-label", style: styles.groupLabel }, "Индекс"),
        React.createElement("div", { key: "indexes", style: styles.radioRow }, [
          ["s1", "S1"], ["s2", "S2"], ["both", "both"],
        ].map(([value, label]) => React.createElement("label", { key: value, style: styles.checkRow }, [
          React.createElement("input", {
            key: "radio",
            type: "radio",
            name: `rerank-lab-index-${effectiveSessionId}`,
            checked: indexValue === value,
            disabled: controlsDisabled,
            onChange: () => chooseIndexes(value),
          }),
          React.createElement("span", { key: "text", style: styles.checkLabel }, label),
        ]))),
        React.createElement("div", { key: "topk-label", style: styles.groupLabel }, "Top-K"),
        React.createElement("div", { key: "pre", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "top-K до реранка"),
          React.createElement("input", {
            key: "input",
            type: "number",
            min: 1,
            max: 20,
            step: 1,
            style: styles.input,
            value: draft?.preTopK ?? 10,
            disabled: controlsDisabled,
            onChange: (event) => {
              const preTopK = clampInteger(event.target.value, 1, 20, draft?.preTopK ?? 10);
              const postTopK = Math.min(draft?.postTopK ?? 5, preTopK);
              const candidatePool = Math.max(draft?.candidatePool ?? 50, preTopK);
              patchDraft({ preTopK, postTopK, candidatePool });
            },
          }),
        ]),
        React.createElement("div", { key: "post", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "top-K в контексте"),
          React.createElement("input", {
            key: "input",
            type: "number",
            min: 1,
            max: 20,
            step: 1,
            style: styles.input,
            value: draft?.postTopK ?? 5,
            disabled: controlsDisabled,
            onChange: (event) => {
              const postTopK = clampInteger(event.target.value, 1, 20, draft?.postTopK ?? 5);
              patchDraft({
                postTopK,
                preTopK: Math.max(draft?.preTopK ?? 10, postTopK),
                candidatePool: Math.max(draft?.candidatePool ?? 50, postTopK),
              });
            },
          }),
        ]),
        React.createElement("details", { key: "advanced" }, [
          React.createElement("summary", { key: "summary", style: styles.groupLabel }, "advanced"),
          React.createElement("div", { key: "pool", style: styles.row }, [
            React.createElement("span", { key: "label", style: styles.label }, "candidatePool"),
            React.createElement("input", {
              key: "input",
              type: "number",
              min: 1,
              max: 200,
              step: 1,
              style: styles.input,
              value: draft?.candidatePool ?? 50,
              disabled: controlsDisabled,
              onChange: (event) => {
                const candidatePool = clampInteger(event.target.value, 1, 200, draft?.candidatePool ?? 50);
                patchDraft({
                  candidatePool,
                  preTopK: Math.min(draft?.preTopK ?? 10, candidatePool),
                  postTopK: Math.min(draft?.postTopK ?? 5, candidatePool),
                });
              },
            }),
          ]),
        ]),
        React.createElement("div", { key: "threshold-label", style: styles.groupLabel }, "similarityThreshold"),
        React.createElement("div", { key: "threshold", style: styles.row }, [
          React.createElement("input", {
            key: "range",
            type: "range",
            min: 0,
            max: 1,
            step: 0.05,
            style: { flex: 1 },
            value: thresholdOff ? 0 : (draft?.similarityThreshold ?? 0.35),
            disabled: controlsDisabled || !filterEnabled || thresholdOff,
            onChange: (event) => patchDraft({
              similarityThreshold: Number(event.target.value),
            }),
          }),
          React.createElement("span", { key: "value", style: styles.mono },
            thresholdOff ? "off" : formatNumber(draft?.similarityThreshold ?? 0.35)),
        ]),
        React.createElement("label", { key: "off", style: styles.checkRow }, [
          React.createElement("input", {
            key: "box",
            type: "checkbox",
            checked: thresholdOff,
            disabled: controlsDisabled || !filterEnabled,
            onChange: (event) => patchDraft({
              similarityThreshold: event.target.checked ? null : 0.35,
            }),
          }),
          React.createElement("span", { key: "text", style: styles.hint }, "выключить фильтр (null)"),
        ]),
        React.createElement("div", { key: "hint", style: styles.hint },
          "Фильтр и реранк применяются только к V2. rrfK=60 фиксирован."),
      ]);

      const chatCard = React.createElement("div", { key: "chat", style: styles.card }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Ручной чат"),
        React.createElement("label", { key: "variant", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "Вариант"),
          React.createElement("select", {
            key: "select",
            style: { ...styles.input, width: "190px" },
            value: draft?.chatVariant ?? "vector",
            disabled: controlsDisabled,
            onChange: (event) => patchDraft({ chatVariant: event.target.value }),
          }, VARIANT_IDS.map((id) => React.createElement("option", {
            key: id,
            value: id,
            disabled: id === "vector-rewrite" && !livePermitted,
          }, VARIANT_LABELS[id]))),
        ]),
        React.createElement("label", { key: "index", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "Индекс"),
          React.createElement("select", {
            key: "select",
            style: { ...styles.input, width: "190px" },
            value: draft?.chatIndex ?? "s1",
            disabled: controlsDisabled,
            onChange: (event) => patchDraft({ chatIndex: event.target.value }),
          }, INDEX_IDS.map((id) => React.createElement("option", {
            key: id,
            value: id,
          }, id === "s1" ? "S1 structured" : "S2 fixed"))),
        ]),
        React.createElement("label", { key: "query-mode", style: styles.row }, [
          React.createElement("span", { key: "label", style: styles.label }, "Запрос в tool"),
          React.createElement("select", {
            key: "select",
            style: { ...styles.input, width: "190px" },
            value: draft?.chatQueryMode ?? "agent",
            disabled: controlsDisabled,
            onChange: (event) => patchDraft({ chatQueryMode: event.target.value }),
          }, [
            React.createElement("option", { key: "agent", value: "agent" }, "аргумент модели"),
            React.createElement("option", { key: "original", value: "original" }, "исходный вопрос"),
          ]),
        ]),
        React.createElement("div", { key: "hint", style: styles.hint },
          "Схема tool обновляется автоматически из панели. В режиме «исходный вопрос» у tool нет аргумента query, retrieval получает последнее human-сообщение; в режиме «аргумент модели» доступен необязательный query."),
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
        }, "Запустить матрицу");

      const actionsCard = React.createElement("div", { key: "actions", style: styles.card }, [
        runButton,
        error ? React.createElement("div", { key: "error", style: styles.error }, error) : null,
        errors.length > 0 ? React.createElement("div", {
          key: "run-errors",
          style: styles.error,
        }, errors.join("\n")) : null,
        run?.status === "failed" ? React.createElement("div", {
          key: "failed",
          style: styles.notice,
        }, "Run завершился без оценённых элементов: проверьте retrieval-сервис, индексы и модель.") : null,
      ]);

      const progressCard = React.createElement("div", { key: "progress", style: styles.card }, [
        React.createElement("h3", { key: "title", style: styles.cardTitle }, "Сравнение"),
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
              React.createElement("th", { key: "v", style: styles.th }, "variant"),
              React.createElement("th", { key: "i", style: styles.th }, "index"),
              React.createElement("th", { key: "h", style: styles.th }, "hit@postK"),
              React.createElement("th", { key: "c", style: styles.th }, "cov@postK"),
              React.createElement("th", { key: "m", style: styles.th }, "MRR"),
              React.createElement("th", { key: "n", style: styles.th }, "noise"),
              React.createElement("th", { key: "e", style: styles.th }, "errors"),
            ])),
            React.createElement("tbody", { key: "body" }, rows.length > 0
              ? rows.map((row) => React.createElement("tr", { key: row.key }, [
                React.createElement("td", { key: "v", style: styles.td }, row.variant),
                React.createElement("td", { key: "i", style: styles.td }, row.index),
                React.createElement("td", { key: "h", style: styles.tdMono }, row.hit),
                React.createElement("td", { key: "c", style: styles.tdMono }, row.coverage),
                React.createElement("td", { key: "m", style: styles.tdMono }, row.mrr),
                React.createElement("td", { key: "n", style: styles.tdMono }, row.noise),
                React.createElement("td", { key: "e", style: styles.tdMono }, row.errors),
              ]))
              : React.createElement("tr", { key: "empty" }, React.createElement("td", {
                key: "empty",
                colSpan: 7,
                style: styles.td,
              }, "нет выбранной матрицы"))),
          ])),
        React.createElement("pre", { key: "totals", style: styles.pre },
          winnerLines(run).join("\n")),
      ]);

      return React.createElement("div", { style: styles.root, "data-rerank-lab-panel": true }, [
        header,
        statusCard,
        chatCard,
        controlCard,
        actionsCard,
        progressCard,
      ]);
    }

    function register(ctx) {
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: TAB_KIND,
        priority: "extension",
        title: () => "Rerank Lab",
        guide: [{
          id: "rerank-lab",
          order: 23,
          title: () => "Rerank Lab",
          description: () => "Матрица retrieval-вариантов и live-статистика",
        }],
      }), "rerank-lab: right sidebar type");

      ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
        name: "sidebar.right.pane.tab",
        key: TAB_ID,
      }, RerankLabPanel)), "rerank-lab: right sidebar body");
    }

    function apply(ctx) {
      register(ctx);
    }

    exports.apply = apply;
    exports.inject = ["slots", "sidebarRightTabs"];
    return module.exports;
  },
});
