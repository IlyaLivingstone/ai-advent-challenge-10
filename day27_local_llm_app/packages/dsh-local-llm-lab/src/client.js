/**
 * Day 27 — Local LLM lifecycle panel (client half).
 *
 * Right-sidebar page type `local-llm` for the DSH Web profile `day27-local`.
 * It shows one prompt's whole lifecycle on the local Ollama route:
 *
 *   idle → loading (weights into RAM / prefill) → streaming (live chunks)
 *        → done | aborted | error          (queue is a separate row)
 *
 * Sources of truth (contract docs/day27-contract.md §5–§10):
 *  - streaming: `assistant/live-chunk` transient events from the Session
 *    event source (the chat consumes the same rows; the final
 *    `assistant/message` alone would hide the incremental output);
 *  - loading phase, model-in-memory, queue and Host records:
 *    `GET /local-llm/api/status` (tolerant: absent API degrades to
 *    "Host API недоступен", it never leaves a spinner forever);
 *  - cancel: `binding.session.cancel()` (fast UI path) plus
 *    `POST /local-llm/api/cancel` and `navigator.sendBeacon` on
 *    pagehide/visibility change so a closed tab does not leave an orphan
 *    generation behind;
 *  - partial text is kept in the panel's own journal: DSH does not commit a
 *    partial assistant message after an aborted/failed stream (§2.3.5).
 *
 * The panel never talks to the cloud and never switches the provider: the
 * only route in this profile is `ollama` → http://127.0.0.1:11434/v1.
 */
window.__ModuleLoader__.load({
  id: "@ilyalivingstone/dsh-local-llm-lab",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const React = require("react");
    const h = React.createElement;

    // ── contract constants ────────────────────────────────────────────────
    const PACKAGE_ID = "@ilyalivingstone/dsh-local-llm-lab";
    const TAB_ID = `${PACKAGE_ID}/panel`;
    const TAB_KIND = "local-llm";
    const API_BASE = "/local-llm/api";
    const DEFAULT_MODEL = "qwen2.5-coder:3b";
    const STATES = ["idle", "loading", "streaming", "queue", "done", "aborted", "error"];
    const TERMINAL_STATES = new Set(["done", "aborted", "error"]);
    const ACTIVE_STATES = new Set(["loading", "streaming"]);
    const FIRST_TOKEN_WATCHDOG_MS = 90_000;
    const STREAM_IDLE_TIMEOUT_MS = 60_000;
    const TOTAL_TIMEOUT_MS = 300_000;
    const POLL_ACTIVE_MS = 500;
    const POLL_IDLE_MS = 2_000;
    const HEARTBEAT_MS = 15_000;
    const HISTORY_LIMIT = 8;
    const QUEUE_LIMIT = 5;
    const TEXT_PREVIEW_LIMIT = 280;

    const MODEL_HINTS = {
      "qwen2.5-coder:3b": {
        role: "default",
        text: "поддерживает tools · ~35 с на промпт DSH (быстрый lifecycle)",
      },
      "deepseek-r1:8b": {
        role: "quality",
        text: "quality-опция: связный ответ, но ~114 с на короткий промпт (thinking)",
      },
      "qwen:1.8b": {
        role: "unsupported",
        text: "не поддерживает tools — основной чат вернёт 400 «does not support tools»",
      },
    };

    const ABORT_LABELS = {
      user: "кнопка Стоп",
      "navigated-away": "уход из сессии",
      "tab-closed": "закрытие вкладки",
      "panel-closed": "закрытие панели",
      "page-hide": "уход со страницы",
      "client-gone": "клиент исчез",
      interrupted: "перезапуск сервера",
      superseded: "новый запрос",
      "watchdog-timeout": "таймаут",
      parent: "отмена родительской сессией",
      hook: "отмена хуком",
      disposed: "сессия закрыта",
      legacy: "отмена без причины",
    };

    const ERROR_LABELS = {
      model_missing: {
        title: "Модель не найдена",
        action: "Проверьте models[] в профиле и `ollama pull` (только с вашего разрешения).",
        human: ({ model }) =>
          `Модель ${model || "…"} не установлена или не описана в профиле. Панель не скачивает модели автоматически: ` +
          "если модели нет — `ollama pull` по вашему разрешению, затем повторите запрос.",
      },
      model_load_failed: {
        title: "Модель не загрузилась в память",
        action: "Проверьте свободную RAM и файл модели, затем «Выгрузить» и «Повторить».",
        human: ({ model }) =>
          `Модель ${model || "…"} не загрузилась в память (ошибка загрузчика/Ollama или watchdog 90 с без первого токена).`,
      },
      oom: {
        title: "Не хватило памяти на модель",
        action: "«Выгрузить модель» или выберите модель меньше (qwen2.5-coder:3b).",
        human: ({ model, details }) =>
          `Не хватило памяти на модель ${model || "…"}` +
          (details && details.ramGiB ? ` (RAM ${details.ramGiB} GiB)` : "") +
          ". Ollama-раннер не смог выделить память; модель выгружена.",
      },
      generation_failed_midstream: {
        title: "Генерация прервалась на середине ответа",
        action: "«Повторить». Частичный текст сохранён в журнале панели.",
        human: ({ chunks }) =>
          `Генерация прервалась после ${chunks || "нескольких"} чанков. Ответ неполный — сохранён фрагмент, пришедший до обрыва.`,
      },
      timeout: {
        title: "Провайдер не отвечает",
        action: "«Отменить» и «Повторить»; проверьте Ollama.",
        human: () =>
          "Провайдер молчит дольше 60 с (streamIdleTimeoutMs) или генерация превысила 300 с. Приложение не висит молча: запись помечена ошибкой.",
      },
      provider_unreachable: {
        title: "Ollama недоступна",
        action: "Проверьте, что сервис Ollama запущен на 127.0.0.1:11434.",
        human: () => "Нет соединения с Ollama на 127.0.0.1:11434 (TRANSPORT / Connection error).",
      },
      credentials_missing: {
        title: "Не настроен ключ маршрута",
        action: "Выставите dummy OLLAMA_API_KEY в scripts/dev.sh (Ollama его не проверяет).",
        human: () => "Не настроен dummy-ключ маршрута: OLLAMA_API_KEY не выставлен (MISSING_CREDENTIAL).",
      },
      unsupported_model: {
        title: "Модель не поддерживает инструменты",
        action: "Выберите qwen2.5-coder:3b или deepseek-r1:8b в селекторе модели чата.",
        human: ({ model }) =>
          `Модель ${model || "…"} не поддерживает tools: DSH всегда отправляет ростер инструментов (400 does not support tools).`,
      },
      cloud_blocked: {
        title: "Облачные провайдеры отключены",
        action: "Это защита профиля Day 27, а не баг: используйте локальную модель.",
        human: () => "Облачный провайдер в этом профиле отключён (NO_ADAPTER): маршрута в облако нет.",
      },
      queue_full: {
        title: "Очередь заполнена",
        action: "Дождитесь текущей генерации или уберите запись из очереди.",
        human: () => `Очередь заполнена (${QUEUE_LIMIT} записей): шестой запрос отклонён с queue_full.`,
      },
      cancelled: {
        title: "Отменено",
        action: null,
        human: () => "Генерация отменена пользователем.",
      },
      error_unknown: {
        title: "Неизвестная ошибка",
        action: "Сырой код и текст провайдера показаны ниже — это не глотается.",
        human: ({ details }) =>
          `Неизвестная ошибка${details && details.rawCode ? ` (${details.rawCode})` : ""}; сырой текст провайдера сохранён для диагностики.`,
      },
    };

    // ── small pure helpers ────────────────────────────────────────────────
    function clip(text, limit = TEXT_PREVIEW_LIMIT) {
      const value = String(text ?? "").replace(/\s+/g, " ").trim();
      if (value.length <= limit) return value;
      return `${value.slice(0, Math.max(0, limit - 1))}…`;
    }

    function truncate(text, limit = 80) {
      const value = String(text ?? "").replace(/\s+/g, " ").trim();
      if (value.length <= limit) return value;
      return `${value.slice(0, Math.max(0, limit - 1))}…`;
    }

    function toMs(value) {
      if (value == null) return null;
      if (typeof value === "number" && Number.isFinite(value)) return value;
      if (typeof value === "string") {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
      }
      return null;
    }

    function formatSeconds(ms, digits = 1) {
      if (ms == null || !Number.isFinite(ms)) return "—";
      return `${(Math.max(0, ms) / 1000).toFixed(digits)} с`;
    }

    function formatDuration(ms) {
      if (ms == null || !Number.isFinite(ms)) return "—";
      if (ms < 1000) return `${Math.round(Math.max(0, ms))} мс`;
      return `${(ms / 1000).toFixed(1)} с`;
    }

    function formatBytes(bytes) {
      if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return "—";
      return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
    }

    function formatUsage(usage) {
      if (!usage) return "n/a";
      const input = usage.inputTokens;
      const output = usage.outputTokens;
      if (!Number.isFinite(input) && !Number.isFinite(output)) return "n/a";
      return `${Number.isFinite(input) ? input : "?"} in / ${Number.isFinite(output) ? output : "?"} out`;
    }

    function formatClock(ms) {
      const value = toMs(ms);
      if (value == null) return "—";
      try {
        return new Date(value).toLocaleTimeString("ru-RU", { hour12: false });
      } catch (_) {
        return new Date(value).toISOString().slice(11, 19);
      }
    }

    function abortReasonLabel(reason) {
      return ABORT_LABELS[reason] ?? String(reason ?? "unknown");
    }

    function modelHint(model) {
      const key = String(model ?? "");
      return MODEL_HINTS[key] ?? null;
    }

    function textOfContent(content) {
      if (!Array.isArray(content)) return "";
      return content
        .filter((block) => block && block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("");
    }

    function isActive(record) {
      return Boolean(record) && ACTIVE_STATES.has(record.state);
    }

    function isTerminal(record) {
      return Boolean(record) && TERMINAL_STATES.has(record.state);
    }

    function createLifecycle(model = DEFAULT_MODEL) {
      return {
        state: "idle",
        model,
        provider: null,
        turn: null,
        step: null,
        attemptId: null,
        startedAt: null,
        firstChunkAt: null,
        lastChunkAt: null,
        finishedAt: null,
        chunks: 0,
        chars: 0,
        reasoningChars: 0,
        text: "",
        reasoning: "",
        partialText: "",
        usage: null,
        finishReason: null,
        retries: 0,
        error: null,
        abortReason: null,
        interrupted: false,
        incomplete: false,
        warm: false,
        phase: null,
        source: null,
        sessionId: null,
        durationMs: null,
        ttftMs: null,
        history: [],
        lastUserPrompt: null,
      };
    }

    function snapshotRecord(state) {
      const { history, ...record } = state;
      return record;
    }

    function startRecord(state, at, info = {}) {
      let history = state.history ?? [];
      if (state.state !== "idle") {
        history = [snapshotRecord(state), ...history].slice(0, HISTORY_LIMIT);
      }
      const record = createLifecycle(info.model || state.model || DEFAULT_MODEL);
      record.state = "loading";
      record.startedAt = at;
      record.turn = info.turn ?? null;
      record.step = info.step ?? null;
      record.warm = info.warm === true;
      record.provider = state.provider ?? null;
      record.lastUserPrompt = state.lastUserPrompt ?? null;
      record.history = history;
      return record;
    }

    function finalize(state, nextState, at, extra = {}) {
      const startedAt = state.startedAt ?? null;
      const firstChunkAt = state.firstChunkAt ?? null;
      const record = {
        ...state,
        state: nextState,
        finishedAt: at,
        ttftMs:
          state.ttftMs ??
          (firstChunkAt != null && startedAt != null ? Math.max(0, firstChunkAt - startedAt) : null),
        durationMs: startedAt != null ? Math.max(0, at - startedAt) : (state.durationMs ?? null),
        incomplete: nextState !== "done",
        partialText: state.text ?? "",
      };
      if (extra.error) record.error = extra.error;
      if (extra.abortReason) record.abortReason = extra.abortReason;
      if (extra.finishReason) record.finishReason = extra.finishReason;
      return record;
    }

    function abortRecord(state, at, reason = "user") {
      if (!isActive(state)) return state;
      return finalize(state, "aborted", at, { abortReason: reason });
    }

    function mergeText(current, incoming) {
      if (!incoming) return current ?? "";
      if (!current) return incoming;
      if (current === incoming || current.endsWith(incoming)) return current;
      if (incoming.startsWith(current)) return incoming;
      return `${current}\n\n${incoming}`;
    }

    function applyChunk(state, chunk, at) {
      if (!chunk || typeof chunk !== "object" || isTerminal(state)) return state;
      let base = state;
      if (!isActive(state) || state.startedAt == null) {
        const fresh = createLifecycle(state.model || DEFAULT_MODEL);
        fresh.history = state.history ?? [];
        fresh.lastUserPrompt = state.lastUserPrompt ?? null;
        fresh.provider = state.provider ?? null;
        fresh.turn = state.turn ?? null;
        fresh.step = state.step ?? null;
        fresh.startedAt = at;
        fresh.state = "streaming";
        base = fresh;
      }
      const record = { ...base };
      const mark = () => {
        if (record.firstChunkAt == null) record.firstChunkAt = at;
        record.lastChunkAt = at;
        record.chunks = (record.chunks ?? 0) + 1;
        record.state = "streaming";
      };
      switch (chunk.type) {
        case "text-delta": {
          const text = typeof chunk.text === "string" ? chunk.text : "";
          if (text !== "") {
            record.text = (record.text ?? "") + text;
            record.chars = record.text.length;
            mark();
          }
          break;
        }
        case "reasoning-delta": {
          const text = typeof chunk.text === "string" ? chunk.text : "";
          if (text !== "") {
            record.reasoning = (record.reasoning ?? "") + text;
            record.reasoningChars = record.reasoning.length;
            mark();
          }
          break;
        }
        case "tool-call-delta": {
          mark();
          break;
        }
        case "block-end": {
          const block = chunk.block ?? {};
          if (
            (block.type === "text" || block.type === "reasoning") &&
            typeof block.text === "string" &&
            block.text.trim() !== ""
          ) {
            mark();
          }
          break;
        }
        case "usage": {
          if (chunk.usage) record.usage = chunk.usage;
          break;
        }
        case "finish": {
          if (chunk.reason) record.finishReason = chunk.reason;
          break;
        }
        default:
          break;
      }
      return record;
    }

    function reconstructStream(stream) {
      let temp = createLifecycle(DEFAULT_MODEL);
      if (!Array.isArray(stream)) return temp;
      for (const record of stream) {
        if (!record || typeof record !== "object") continue;
        const at = toMs(record.time ?? record.time0) ?? 0;
        if (record.type === "text-chunks" && Array.isArray(record.texts)) {
          for (const text of record.texts) temp = applyChunk(temp, { type: "text-delta", text }, at);
        } else if (record.type === "reasoning-chunks" && Array.isArray(record.texts)) {
          for (const text of record.texts) temp = applyChunk(temp, { type: "reasoning-delta", text }, at);
        } else if (record.type === "chunk" && record.chunk) {
          temp = applyChunk(temp, record.chunk, at);
        }
      }
      return temp;
    }

    function errorView(errorCode, details = {}) {
      const label = ERROR_LABELS[errorCode] ?? ERROR_LABELS.error_unknown;
      const humanArgs = {
        model: details.model ?? null,
        chunks: Number(details.chunks ?? 0),
        details,
      };
      return {
        errorCode: errorCode in ERROR_LABELS ? errorCode : "error_unknown",
        title: label.title,
        human: typeof label.human === "function" ? label.human(humanArgs) : String(label.human ?? ""),
        action: label.action ?? null,
        providerCode: details.rawCode ?? details.code ?? null,
        providerText: clip(details.providerText ?? details.message ?? "", 300),
        phase: details.phase ?? "unknown",
        model: details.model ?? null,
        chunks: Number(details.chunks ?? 0),
        partial: Number(details.chunks ?? 0) > 0 || details.phase === "streaming",
      };
    }

    /**
     * Map a raw provider/transport failure to the single Day 27 errorCode that
     * the panel shows. Order matters: the concrete Ollama/DSH signatures from
     * the spike (S9–S16) win over generic transport fallbacks.
     */
    function classifyError(failure = {}) {
      const rawCode = String(failure.code ?? "UNKNOWN").toUpperCase();
      const message = String(failure.message ?? "");
      const lower = message.toLowerCase();
      const phase = failure.phase ?? "unknown";
      const chunks = Number(failure.chunks ?? 0);
      const status = Number(failure.status ?? 0);
      let errorCode = failure.forcedCode ?? null;

      if (errorCode == null) {
        if (rawCode === "NO_ADAPTER" || /no adapter registered/.test(lower)) {
          errorCode = "cloud_blocked";
        } else if (rawCode === "UNKNOWN_MODEL" || /no configured model/.test(lower)) {
          errorCode = "model_missing";
        } else if (
          rawCode === "MISSING_CREDENTIAL" ||
          /no api key for provider/.test(lower) ||
          (/api key/.test(lower) && /not set|missing|required/.test(lower))
        ) {
          errorCode = "credentials_missing";
        } else if (/does not support tools/.test(lower)) {
          errorCode = "unsupported_model";
        } else if (/failed to allocate|out of memory|not enough memory|cannot allocate|\boom\b/.test(lower)) {
          errorCode = "oom";
        } else if (
          /failed to load model|error loading model|unable to load model|invalid gguf|failed to load/.test(lower)
        ) {
          errorCode = "model_load_failed";
        } else if (/model .*not found|model not found/.test(lower) || (status === 404 && /model/.test(lower))) {
          errorCode = "model_missing";
        } else if (
          rawCode === "LLM_STREAM_IDLE_TIMEOUT" ||
          rawCode === "TIMEOUT" ||
          /idle timeout|timed out|timeout/.test(lower)
        ) {
          errorCode = "timeout";
        } else if (rawCode === "LOAD_STALLED") {
          errorCode = "model_load_failed";
        } else if (rawCode === "SESSION_INTERRUPTED" || rawCode === "INTERRUPTED") {
          errorCode = "generation_failed_midstream";
        } else if (
          rawCode === "TRANSPORT" ||
          /transport|connection error|econnrefused|fetch failed|socket hang up|terminated/.test(lower)
        ) {
          errorCode =
            chunks > 0 || phase === "streaming" ? "generation_failed_midstream" : "provider_unreachable";
        } else if (rawCode === "SERVER" || status >= 500) {
          errorCode = phase === "loading" ? "model_load_failed" : "generation_failed_midstream";
        } else if (rawCode === "QUEUE_FULL") {
          errorCode = "queue_full";
        } else if (chunks > 0) {
          errorCode = "generation_failed_midstream";
        } else {
          errorCode = "error_unknown";
        }
      } else if (!(errorCode in ERROR_LABELS)) {
        errorCode = "error_unknown";
      }

      return errorView(errorCode, {
        ...failure,
        code: errorCode,
        rawCode,
        providerText: message,
        phase,
        chunks,
      });
    }

    /**
     * Pure watchdog: no state may stay `loading`/`streaming` forever. Returns
     * the same object when healthy (cheap React state bail-out), otherwise a
     * finalized error record that keeps the partial journal.
     */
    function checkWatchdog(state, now = Date.now(), limits = {}) {
      if (!isActive(state) || state.startedAt == null) return state;
      const firstTokenMs = limits.firstTokenMs ?? FIRST_TOKEN_WATCHDOG_MS;
      const streamIdleMs = limits.streamIdleMs ?? STREAM_IDLE_TIMEOUT_MS;
      const totalMs = limits.totalMs ?? TOTAL_TIMEOUT_MS;
      const elapsed = now - state.startedAt;
      if (state.state === "loading" && (state.chunks ?? 0) === 0 && elapsed >= firstTokenMs) {
        return finalize(state, "error", now, {
          error: classifyError({
            code: "LOAD_STALLED",
            message: `model did not produce a first token within ${Math.round(firstTokenMs / 1000)}s`,
            phase: "loading",
            chunks: 0,
            model: state.model,
          }),
        });
      }
      if (
        state.state === "streaming" &&
        state.lastChunkAt != null &&
        now - state.lastChunkAt >= streamIdleMs
      ) {
        return finalize(state, "error", now, {
          error: classifyError({
            code: "LLM_STREAM_IDLE_TIMEOUT",
            message: `no chunks for ${Math.round(streamIdleMs / 1000)}s`,
            phase: "streaming",
            chunks: state.chunks,
            model: state.model,
          }),
        });
      }
      if (elapsed >= totalMs) {
        return finalize(state, "error", now, {
          error: classifyError({
            code: "TIMEOUT",
            message: `generation exceeded ${Math.round(totalMs / 1000)}s`,
            phase: state.state,
            chunks: state.chunks,
            model: state.model,
          }),
        });
      }
      return state;
    }

    /**
     * Fold one Session event-source entry into the lifecycle journal.
     * `entry.type` is `event` (durable) or `transient` (assistant/live-chunk).
     */
    function reduceEvent(state, entry, now = Date.now()) {
      let current = state ?? createLifecycle(DEFAULT_MODEL);
      if (!entry || !entry.event) return current;
      const event = entry.event;
      const time = Number.isFinite(event.time) ? event.time : now;
      switch (event.type) {
        case "request/context": {
          return {
            ...current,
            provider: event.data?.provider ?? current.provider,
            model: event.data?.model ?? current.model,
          };
        }
        case "request/header": {
          const config = event.data?.header?.config ?? {};
          return {
            ...current,
            provider: config.provider ?? current.provider,
            model: config.model ?? current.model,
          };
        }
        case "model/selection": {
          return {
            ...current,
            provider: event.data?.provider ?? current.provider,
            model: event.data?.model ?? current.model,
          };
        }
        case "user/message": {
          // DSH 0.2.1-rc.3 stores the UserMessage itself in `event.data`
          // ({id, role, source, content}); `data.message` is only a tolerated
          // legacy shape. Verified against a persisted .dsh-home session log
          // and the dsh-session SessionEventMap ('user/message': UserMessage).
          const message = event.data?.message && typeof event.data.message === "object"
            ? event.data.message
            : event.data;
          if (message?.source?.kind !== "user") return current;
          const prompt = textOfContent(message.content);
          return prompt ? { ...current, lastUserPrompt: prompt } : current;
        }
        case "turn/start": {
          const turn = event.data?.turn ?? null;
          if (current.state === "loading" && current.turn === turn) return current;
          return startRecord(current, time, { turn });
        }
        case "step/start": {
          const turn = event.data?.turn ?? current.turn;
          const step = event.data?.step ?? current.step;
          if (current.state === "loading" || current.state === "streaming") {
            return { ...current, turn, step };
          }
          return startRecord(current, time, { turn, step });
        }
        case "assistant/live-chunk": {
          if (isTerminal(current)) return current;
          return applyChunk(current, event.data?.chunk, time);
        }
        case "assistant/attempt": {
          if (isTerminal(current)) return current;
          const stream = event.data?.stream;
          if (!Array.isArray(stream) || current.chunks > 0 || current.text) return current;
          const recovered = reconstructStream(stream);
          if (!recovered.text && !recovered.reasoning) return current;
          return {
            ...current,
            text: recovered.text || current.text,
            reasoning: recovered.reasoning || current.reasoning,
            chunks: recovered.chunks,
            chars: (recovered.text || current.text).length,
            reasoningChars: recovered.reasoning.length,
            firstChunkAt: recovered.firstChunkAt ?? current.firstChunkAt,
            lastChunkAt: recovered.lastChunkAt ?? current.lastChunkAt,
            usage: recovered.usage ?? current.usage,
            finishReason: recovered.finishReason ?? current.finishReason,
          };
        }
        case "assistant/message": {
          if (isTerminal(current)) return current;
          const data = event.data ?? {};
          const text = textOfContent(data.message?.content);
          const next = { ...current };
          if (text) {
            next.text = mergeText(next.text, text);
            next.chars = next.text.length;
          }
          if (data.usage) next.usage = data.usage;
          if (data.interrupted === true) {
            next.interrupted = true;
            return finalize(next, "aborted", time, { abortReason: "interrupted" });
          }
          return next;
        }
        case "turn/end": {
          const turn = event.data?.turn ?? null;
          if (isTerminal(current) && (current.turn === turn || turn == null)) return current;
          if (!isActive(current)) return current;
          const reason = event.data?.reason ?? { kind: "completed" };
          switch (reason.kind) {
            case "completed":
              return finalize(current, "done", time, { finishReason: current.finishReason ?? "stop" });
            case "aborted":
              return finalize(current, "aborted", time, {
                abortReason: reason.reason?.kind ?? "user",
              });
            case "max-tokens":
              return finalize(current, "done", time, { finishReason: "length" });
            case "blocked":
              return finalize(current, "error", time, {
                error: classifyError({
                  code: "BLOCKED",
                  message: "turn blocked",
                  phase: current.state,
                  chunks: current.chunks,
                  model: current.model,
                }),
              });
            case "error":
              return finalize(current, "error", time, {
                error: classifyError({
                  code: reason.error?.code,
                  message: reason.error?.message,
                  status: reason.error?.status,
                  phase: current.state,
                  chunks: current.chunks,
                  model: current.model,
                }),
              });
            case "interrupted":
              return finalize(current, "error", time, {
                error: classifyError({
                  code: "SESSION_INTERRUPTED",
                  message: "session was interrupted before the turn ended (server restart)",
                  phase: current.state,
                  chunks: current.chunks,
                  model: current.model,
                  forcedCode: "generation_failed_midstream",
                }),
              });
            default:
              return finalize(current, "done", time, { finishReason: reason.kind });
          }
        }
        case "llm/retry": {
          return { ...current, retries: (current.retries ?? 0) + 1 };
        }
        default:
          return current;
      }
    }

    /**
     * Fold one event-window publication into the journal.
     *
     * `initial` marks the first snapshot after the panel mounts: the window
     * already carries the transient live chunks that arrived before the
     * subscription (a panel opened mid-stream), so the whole window must be
     * rebuilt instead of applying only its latest `append` delta. Later
     * `append` publications are the hot path; settlement/replacement changes
     * always rebuild, which is where `assistant/attempt` and
     * `assistant/message {interrupted}` recover the partial text after DSH
     * retires transient live rows.
     */
    function foldWindow(win, current, now = Date.now(), initial = false) {
      const base = current ?? createLifecycle(DEFAULT_MODEL);
      if (!win) return base;
      const change = win.change;
      if (!initial && change && change.kind === "append") {
        let next = base;
        for (const entry of change.entries ?? []) next = reduceEvent(next, entry, now);
        return next;
      }
      let next = createLifecycle(base.model || DEFAULT_MODEL);
      next.lastUserPrompt = base.lastUserPrompt ?? null;
      for (const entry of win.entries ?? []) next = reduceEvent(next, entry, now);
      return next;
    }

    /**
     * Fill the prefix the panel missed before it mounted from the Host journal
     * (`status.active.partialText`). The Host keeps the full chunk journal, so
     * when the local text is empty or is already a suffix of the Host text, the
     * Host prefix is authoritative. A longer local text (live chunks raced
     * ahead of the status snapshot) is kept as is.
     */
    function mergeHostPrefix(record, active) {
      if (!record || !isActive(record) || !active || typeof active.partialText !== "string") return record;
      if (active.state && !ACTIVE_STATES.has(active.state)) return record;
      const hostText = active.partialText;
      if (!hostText) return record;
      const localText = record.text ?? "";
      if (hostText.length <= localText.length) return record;
      if (localText && !hostText.endsWith(localText)) return record;
      return {
        ...record,
        text: hostText,
        chars: hostText.length,
        chunks: Math.max(record.chunks ?? 0, Number(active.chunks ?? 0)),
      };
    }

    function queueFromSnapshot(snapshot) {
      if (!snapshot || !Array.isArray(snapshot.pendingSubmissions)) return [];
      return snapshot.pendingSubmissions
        .filter((item) => item && item.placement === "queued" && typeof item.text === "string")
        .map((item, index) => ({
          position: index + 1,
          prompt: item.text,
          itemId: null,
          requestId: item.requestId ?? null,
          source: "dsh-chat",
        }));
    }

    function buildQueue(snapshot, hostQueue = []) {
      const items = [];
      const seen = new Set();
      for (const item of queueFromSnapshot(snapshot)) {
        items.push({ position: items.length + 1, prompt: item.prompt, itemId: null, source: "dsh-chat" });
      }
      if (Array.isArray(hostQueue)) {
        for (const item of hostQueue) {
          if (!item || typeof item !== "object") continue;
          const key = item.itemId ?? item.prompt;
          if (key == null || seen.has(key)) continue;
          seen.add(key);
          items.push({
            position: items.length + 1,
            prompt: String(item.prompt ?? ""),
            itemId: item.itemId ?? null,
            source: "host",
          });
        }
      }
      return items;
    }

    function hostToRecord(host) {
      if (!host || typeof host !== "object") return null;
      const record = createLifecycle(host.model ?? DEFAULT_MODEL);
      record.state = STATES.includes(host.state) ? host.state : "idle";
      record.model = host.model ?? DEFAULT_MODEL;
      record.provider = host.provider ?? null;
      record.startedAt = toMs(host.startedAtMs ?? host.startedAt);
      record.firstChunkAt = toMs(host.firstChunkAt);
      record.finishedAt = toMs(host.finishedAtMs ?? host.finishedAt);
      record.chunks = Number(host.chunks ?? 0);
      record.chars = Number(host.chars ?? 0);
      record.ttftMs = host.ttftMs ?? null;
      record.durationMs = host.durationMs ?? null;
      record.warm = host.warm === true;
      record.phase = host.phase ?? null;
      record.source = host.source ?? "host";
      record.sessionId = host.sessionId ?? null;
      record.errorCode = host.errorCode ?? null;
      record.error = host.errorCode
        ? errorView(host.errorCode, { ...host, rawCode: host.errorCode, providerText: host.errorMessage })
        : null;
      record.text = typeof host.partialText === "string" ? host.partialText : "";
      record.partialText = record.text;
      record.abortReason = host.cancelReason ?? host.abortReason ?? null;
      return record;
    }

    function normalizeHostRecord(entry) {
      if (!entry || typeof entry !== "object") return null;
      const state = STATES.includes(entry.state) ? entry.state : "error";
      const record = {
        state,
        model: entry.model ?? null,
        startedAt: toMs(entry.startedAtMs ?? entry.startedAt),
        finishedAt: toMs(entry.finishedAtMs ?? entry.finishedAt),
        durationMs: entry.durationMs ?? null,
        ttftMs: entry.ttftMs ?? null,
        chunks: Number(entry.chunks ?? 0),
        chars: Number(entry.chars ?? 0),
        errorCode: entry.errorCode ?? entry.error?.errorCode ?? null,
        error: null,
        abortReason: entry.cancelReason ?? entry.abortReason ?? null,
        source: entry.source ?? "host",
        partialText: typeof entry.partialText === "string" ? entry.partialText : "",
      };
      if (record.errorCode) {
        record.error = errorView(record.errorCode, {
          model: record.model,
          chunks: record.chunks,
          rawCode: record.errorCode,
          providerText: entry.errorMessage,
        });
      }
      return record;
    }

    function selectDisplayed(local, hostLifecycle) {
      const host = hostToRecord(hostLifecycle);
      if (isActive(local)) return { record: local, source: "dsh-chat" };
      if (isActive(host)) return { record: host, source: host.source ?? "host" };
      if (local && local.state !== "idle") return { record: local, source: "dsh-chat" };
      if (host && host.state !== "idle") return { record: host, source: host.source ?? "host" };
      return { record: local ?? host ?? createLifecycle(DEFAULT_MODEL), source: null };
    }

    /**
     * Whether the panel's Stop control owns the active generation. A foreign
     * session's chat (or an unattributed Host probe, sessionId null) must not
     * be cancelled from here: the Host API owns it.
     */
    function canStopRecord(local, memory = {}, sessionId = null) {
      if (isActive(local)) return true;
      const host = memory?.lifecycle;
      if (!host || !ACTIVE_STATES.has(host.state)) return false;
      if (host.sessionId == null) return false;
      return sessionId == null || host.sessionId === sessionId;
    }

    /** Whether the contract «Повторить» action has a prompt it can resend. */
    function canRetryRecord(record) {
      return Boolean(
        record
        && typeof record.lastUserPrompt === "string"
        && record.lastUserPrompt.trim().length > 0,
      );
    }

    function describeRecord(record, memory = {}, now = Date.now()) {
      const models = Array.isArray(memory.models) ? memory.models : [];
      const modelInfo = models.find((item) => item && item.id === record.model) ?? null;
      const inMemory = modelInfo?.inMemory ?? null;
      const sizeGiB = modelInfo?.sizeBytes ? modelInfo.sizeBytes / 1024 ** 3 : null;
      const elapsed =
        record.startedAt != null ? Math.max(0, (record.finishedAt ?? now) - record.startedAt) : null;
      const ttft =
        record.ttftMs ??
        (record.firstChunkAt != null && record.startedAt != null
          ? Math.max(0, record.firstChunkAt - record.startedAt)
          : null);

      switch (record.state) {
        case "loading": {
          const hostLifecycle =
            memory.lifecycle && memory.lifecycle.state === "loading" ? memory.lifecycle : null;
          const phase = record.phase ?? hostLifecycle?.phase ?? (inMemory === true ? "prefill" : "model-load");
          const loadDetectedMs = hostLifecycle?.loadDetectedMs ?? null;
          const estimate =
            sizeGiB != null
              ? `ожидаемо ~${sizeGiB.toFixed(1)} с (≈1 с на 1 GiB)`
              : "ожидаемо несколько секунд";
          if (phase === "prefill" || inMemory === true) {
            return {
              tone: "busy",
              title: `Модель ${record.model} в памяти — обрабатываю промпт`,
              detail: `${formatSeconds(elapsed)} · первый токен ещё не пришёл (prefill ≈2k токенов)`,
            };
          }
          return {
            tone: "busy",
            title: `Загружаю модель ${record.model} в память… ${formatSeconds(elapsed)}`,
            detail:
              loadDetectedMs != null
                ? `модель уже в памяти (${formatSeconds(loadDetectedMs)}), ждём первый токен`
                : `веса читаются в RAM; ${estimate}`,
          };
        }
        case "streaming": {
          const speed =
            elapsed != null && elapsed > 0 ? Number(record.chunks ?? 0) / (elapsed / 1000) : null;
          return {
            tone: "busy",
            title: `Стрим: ${record.chunks ?? 0} чанков · ${record.chars ?? 0} симв. · ${formatDuration(elapsed)}`,
            detail: `TTFT ${formatDuration(ttft)} · ${speed != null ? speed.toFixed(1) : "—"} чанк/с · модель ${record.model}`,
          };
        }
        case "done": {
          return {
            tone: "ok",
            title: `Готово за ${formatDuration(record.durationMs ?? elapsed)}`,
            detail: `TTFT ${formatDuration(record.ttftMs ?? ttft)} · ${record.chunks ?? 0} чанков · ${formatUsage(record.usage)} · модель ${record.model}`,
          };
        }
        case "aborted": {
          return {
            tone: "warn",
            title: `Отменено (${abortReasonLabel(record.abortReason)}) через ${formatDuration(record.durationMs ?? elapsed)}`,
            detail: `${record.chunks ?? 0} чанков получено · ответ неполный · модель ${record.model}`,
          };
        }
        case "error": {
          return {
            tone: "error",
            title: record.error?.title ?? "Ошибка генерации",
            detail: `${record.error?.human ?? "подробности ниже"} · ${record.error?.errorCode ?? "error_unknown"}`,
          };
        }
        case "queue":
          return {
            tone: "warn",
            title: "Запрос в очереди",
            detail: "Очередь FIFO: запрос запустится после текущей генерации (Ollama сериализует запросы к модели).",
          };
        default:
          return {
            tone: "idle",
            title: "Готов",
            detail:
              `Модель: ${record.model || DEFAULT_MODEL}` +
              (inMemory === true ? " · в памяти: да" : inMemory === false ? " · в памяти: нет" : " · в памяти: н/д") +
              " · последняя генерация: —",
          };
      }
    }

    function buildHistory(record, memory, limit = HISTORY_LIMIT) {
      const items = [];
      const seen = new Set();
      const add = (item) => {
        if (!item) return;
        const key = `${item.state}|${item.model}|${item.startedAt ?? ""}|${item.chunks ?? 0}`;
        if (seen.has(key)) return;
        seen.add(key);
        items.push(item);
      };
      for (const item of record?.history ?? []) add(item);
      for (const entry of memory?.history ?? []) {
        if (items.length >= limit) break;
        add(normalizeHostRecord(entry));
      }
      return items.slice(0, limit);
    }

    function normalizeMemory(payload) {
      if (!payload || payload.ok !== true) {
        return {
          available: false,
          error: payload?.error ?? payload?.code ?? "Host API недоступен",
          models: [],
          queue: [],
          history: [],
          lifecycle: null,
          active: null,
          ollama: null,
          model: DEFAULT_MODEL,
          baseURL: null,
        };
      }
      return {
        available: true,
        error: null,
        schemaVersion: payload.schemaVersion ?? null,
        provider: payload.provider ?? "ollama",
        baseURL: payload.baseURL ?? null,
        model: payload.model ?? DEFAULT_MODEL,
        models: Array.isArray(payload.models)
          ? payload.models.filter((model) => model && typeof model === "object")
          : [],
        ollama: payload.ollama && typeof payload.ollama === "object" ? payload.ollama : null,
        queue: Array.isArray(payload.queue) ? payload.queue : [],
        history: Array.isArray(payload.history) ? payload.history : [],
        lifecycle: payload.lifecycle && typeof payload.lifecycle === "object" ? payload.lifecycle : null,
        active: payload.active && typeof payload.active === "object" ? payload.active : null,
      };
    }

    // ── HTTP adapters (tolerant: 404/network never leaves a spinner) ──────
    async function fetchStatus(sessionId, signal) {
      const suffix = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
      try {
        const response = await fetch(`${API_BASE}/status${suffix}`, {
          credentials: "same-origin",
          headers: { accept: "application/json" },
          signal,
        });
        if (!response.ok) return normalizeMemory({ ok: false, error: `HTTP ${response.status}` });
        return normalizeMemory(await response.json());
      } catch (reason) {
        if (reason && reason.name === "AbortError") return null;
        return normalizeMemory({ ok: false, error: String(reason?.message ?? reason) });
      }
    }

    async function postJson(path, body) {
      try {
        const response = await fetch(`${API_BASE}${path}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body ?? {}),
        });
        let payload = null;
        try {
          payload = await response.json();
        } catch (_) {
          payload = null;
        }
        if (payload && typeof payload === "object") return payload;
        return { ok: response.ok };
      } catch (reason) {
        return { ok: false, error: String(reason?.message ?? reason) };
      }
    }

    function beaconCancel(sessionId, reason, clientId) {
      try {
        if (typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") return false;
        const payload = JSON.stringify({ sessionId: sessionId ?? null, reason, clientId: clientId ?? null });
        return navigator.sendBeacon(`${API_BASE}/cancel`, new Blob([payload], { type: "application/json" }));
      } catch (_) {
        return false;
      }
    }

    function createClientId() {
      try {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
          return `panel-${crypto.randomUUID()}`;
        }
      } catch (_) {
        // fall through
      }
      return `panel-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }

    function shortId(id) {
      if (!id) return "—";
      return String(id).slice(0, 8);
    }

    // ── presentation ──────────────────────────────────────────────────────
    const palette = {
      text: "var(--dsw-alias-label-primary, #1f2329)",
      muted: "var(--dsw-alias-label-tertiary, #6b7280)",
      border: "var(--dsw-alias-border-l2, #d9dde3)",
      layer: "var(--dsw-alias-bg-layer-2, #f6f7f9)",
      layer1: "var(--dsw-alias-bg-layer-1, #ffffff)",
      accent: "var(--dsw-alias-state-business-primary, #3867f4)",
      danger: "var(--dsw-alias-state-error-primary, #c53b3b)",
      success: "var(--dsw-alias-state-success-primary, #16803c)",
      warn: "var(--dsw-alias-state-warning-primary, #a16207)",
      mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    };

    const toneColor = {
      idle: palette.muted,
      busy: palette.accent,
      ok: palette.success,
      warn: palette.warn,
      error: palette.danger,
    };

    const styles = {
      root: {
        display: "flex",
        flexDirection: "column",
        gap: 10,
        padding: 12,
        fontSize: 12,
        color: palette.text,
        overflowY: "auto",
        height: "100%",
        boxSizing: "border-box",
      },
      header: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
      title: { fontSize: 14, fontWeight: 600 },
      subtitle: { color: palette.muted, fontSize: 11, marginTop: 2, wordBreak: "break-word" },
      badge: {
        fontSize: 10,
        textTransform: "uppercase",
        letterSpacing: 0.4,
        border: `1px solid ${palette.border}`,
        borderRadius: 999,
        padding: "2px 8px",
        color: palette.muted,
        whiteSpace: "nowrap",
      },
      card: {
        border: `1px solid ${palette.border}`,
        borderRadius: 8,
        background: palette.layer,
        padding: 10,
        display: "flex",
        flexDirection: "column",
        gap: 6,
      },
      cardTitle: { fontSize: 12, fontWeight: 600, margin: 0 },
      row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 },
      wrapRow: { display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" },
      label: { color: palette.muted, fontSize: 11 },
      mono: { fontFamily: palette.mono, fontSize: 11 },
      pre: {
        margin: 0,
        padding: 8,
        borderRadius: 6,
        background: palette.layer1,
        border: `1px solid ${palette.border}`,
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        maxHeight: 260,
        overflowY: "auto",
        fontFamily: palette.mono,
        fontSize: 11,
        lineHeight: 1.45,
      },
      hint: { color: palette.muted, fontSize: 11 },
      metrics: { display: "flex", flexWrap: "wrap", gap: 10, color: palette.muted, fontSize: 11 },
      pill: {
        display: "inline-block",
        borderRadius: 999,
        padding: "1px 8px",
        fontSize: 10,
        fontWeight: 600,
        letterSpacing: 0.2,
        whiteSpace: "nowrap",
      },
      button: {
        border: `1px solid ${palette.border}`,
        background: "transparent",
        borderRadius: 6,
        padding: "4px 9px",
        fontSize: 11,
        cursor: "pointer",
        color: palette.text,
      },
      dangerButton: {
        border: `1px solid ${palette.danger}`,
        background: "transparent",
        borderRadius: 6,
        padding: "4px 9px",
        fontSize: 11,
        cursor: "pointer",
        color: palette.danger,
      },
      disabled: { opacity: 0.45, cursor: "not-allowed" },
      table: { width: "100%", borderCollapse: "collapse", fontSize: 11 },
      th: {
        textAlign: "left",
        color: palette.muted,
        fontWeight: 500,
        padding: "2px 4px",
        borderBottom: `1px solid ${palette.border}`,
      },
      td: { padding: "3px 4px", borderBottom: `1px solid ${palette.border}`, verticalAlign: "top" },
      list: { display: "flex", flexDirection: "column", gap: 5, margin: 0, padding: 0, listStyle: "none" },
      listItem: { display: "flex", gap: 6, alignItems: "flex-start" },
      toast: {
        position: "sticky",
        bottom: 0,
        background: palette.layer1,
        border: `1px solid ${palette.border}`,
        borderRadius: 6,
        padding: "6px 8px",
        fontSize: 11,
      },
      codeBadge: {
        fontFamily: palette.mono,
        fontSize: 10,
        background: "rgba(197, 59, 59, 0.1)",
        color: palette.danger,
        borderRadius: 4,
        padding: "1px 6px",
      },
      tiny: { fontSize: 10, color: palette.muted },
      details: { margin: 0 },
      summary: { cursor: "pointer", color: palette.muted, fontSize: 11 },
    };

    function StatePill({ state }) {
      const color = toneColor[recordTone(state)] ?? palette.muted;
      return h(
        "span",
        {
          style: { ...styles.pill, color, border: `1px solid ${color}`, background: "transparent" },
          "data-local-llm-state": state,
        },
        String(state),
      );
    }

    function recordTone(state) {
      if (state === "streaming" || state === "loading") return "busy";
      if (state === "done") return "ok";
      if (state === "aborted" || state === "queue") return "warn";
      if (state === "error") return "error";
      return "idle";
    }

    function StatusCard({ record, description, memory, source, foreign, now }) {
      const color = toneColor[description.tone] ?? palette.muted;
      const elapsed = record.startedAt != null ? Math.max(0, (record.finishedAt ?? now) - record.startedAt) : null;
      const metrics = [
        `модель: ${record.model || DEFAULT_MODEL}`,
        `источник: ${source === "host" ? "Host API" : source === "dsh-chat" ? "чат DSH" : "—"}`,
        elapsed != null ? `elapsed: ${formatDuration(elapsed)}` : null,
        record.ttftMs != null ? `TTFT: ${formatDuration(record.ttftMs)}` : null,
        record.retries ? `ретраев: ${record.retries}` : null,
      ].filter(Boolean);

      return h("div", { key: "status-card", style: styles.card, "data-local-llm-status": true }, [
        h("div", { key: "row", style: styles.row }, [
          h("div", { key: "state", style: styles.wrapRow }, [
            h(StatePill, { key: "pill", state: record.state }),
            h("span", { key: "title", style: { fontWeight: 600, color } }, description.title),
          ]),
          record.warm ? h("span", { key: "warm", style: styles.tiny }, "warm") : null,
          record.incomplete ? h("span", { key: "incomplete", style: styles.tiny }, "ответ неполный") : null,
        ]),
        h("div", { key: "detail", style: styles.hint }, description.detail),
        h(
          "div",
          { key: "metrics", style: styles.metrics },
          metrics.map((metric, index) => h("span", { key: `m${index}` }, metric)),
        ),
        foreign
          ? h(
              "div",
              { key: "foreign", style: styles.hint },
              `Генерация идёт в другой сессии (${shortId(memory.lifecycle?.sessionId)}): Stop этой панели её не затрагивает.`,
            )
          : null,
        source === "host"
          ? h(
              "div",
              { key: "host-note", style: styles.hint },
              "Запись Host API: панель показывает её как источник истины по фазам, текст чанков приходит из событий сессии.",
            )
          : null,
      ]);
    }

    function ErrorCard({ record }) {
      const error = record.error;
      if (!error) return null;
      return h("div", { key: "error-card", style: styles.card, "data-local-llm-error": error.errorCode }, [
        h("div", { key: "row", style: styles.row }, [
          h("h3", { key: "title", style: styles.cardTitle }, error.title),
          h("code", { key: "code", style: styles.codeBadge }, error.errorCode),
        ]),
        h("div", { key: "human", style: styles.hint }, error.human),
        error.action ? h("div", { key: "action", style: styles.hint }, `Что делать: ${error.action}`) : null,
        error.providerText
          ? h("div", { key: "provider", style: styles.tiny }, `Провайдер: ${error.providerText}`)
          : null,
        h(
          "div",
          { key: "meta", style: styles.tiny },
          `фаза: ${error.phase} · модель: ${error.model ?? record.model ?? "—"} · чанков: ${error.chunks ?? 0} · время: ${formatClock(record.finishedAt)}`,
        ),
      ]);
    }

    function StreamCard({ record, now }) {
      const partial = record.state === "aborted" || record.state === "error" || record.interrupted;
      let emptyHint = "Здесь появится потоковый ответ: чанки по мере прихода.";
      if (record.state === "loading") {
        emptyHint = "Ожидаю первый токен — идёт загрузка/prefill (см. индикатор выше).";
      } else if (record.state === "error") {
        emptyHint = "Текст не успел прийти до ошибки.";
      } else if (record.state === "aborted") {
        emptyHint = "Генерация отменена до первого чанка.";
      }
      return h("div", { key: "stream-card", style: styles.card }, [
        h("div", { key: "row", style: styles.row }, [
          h("h3", { key: "title", style: styles.cardTitle }, "Ответ (стрим)"),
          h("span", { key: "state", style: styles.tiny },
            `${record.state} · ${record.chunks ?? 0} чанков · ${record.chars ?? 0} симв.`),
        ]),
        partial
          ? h("div", { key: "partial", style: { ...styles.tiny, color: palette.warn } },
              "Ответ неполный: показан фрагмент, сохранённый журналом панели (DSH не коммитит частичный текст в историю).")
          : null,
        record.text
          ? h("pre", { key: "text", style: styles.pre, "data-local-llm-stream": true }, record.text)
          : h("div", { key: "empty", style: styles.hint }, emptyHint),
        record.state === "streaming"
          ? h("div", { key: "cursor", style: styles.tiny }, `▍ поток идёт · последний чанк ${formatClock(record.lastChunkAt ?? now)}`)
          : null,
        h(
          "div",
          { key: "times", style: styles.tiny },
          `первый чанк: ${formatClock(record.firstChunkAt)} · последний: ${formatClock(record.lastChunkAt)} · TTFT ${formatDuration(
            record.ttftMs ??
              (record.firstChunkAt != null && record.startedAt != null
                ? record.firstChunkAt - record.startedAt
                : null),
          )}`,
        ),
        record.reasoning
          ? h("details", { key: "reasoning", style: styles.details }, [
              h("summary", { key: "summary", style: styles.summary }, `reasoning (${record.reasoningChars ?? record.reasoning.length} симв.)`),
              h("pre", { key: "rtext", style: styles.pre }, record.reasoning),
            ])
          : null,
      ]);
    }

    function QueueCard({ items, onRemove }) {
      return h("div", { key: "queue-card", style: styles.card }, [
        h("div", { key: "row", style: styles.row }, [
          h("h3", { key: "title", style: styles.cardTitle }, "Очередь"),
          h("span", { key: "count", style: styles.tiny }, `${items.length} / ${QUEUE_LIMIT}`),
        ]),
        items.length === 0
          ? h("div", { key: "empty", style: styles.hint },
              "Очередь пуста. Второй запрос во время генерации не теряется: он встаёт сюда с позицией (FIFO, не 409).")
          : h(
              "ul",
              { key: "list", style: styles.list },
              items.map((item) =>
                h(
                  "li",
                  { key: `${item.source}-${item.position}-${item.itemId ?? item.prompt}`, style: styles.listItem },
                  [
                    h("span", { key: "pos", style: styles.pill, "data-local-llm-queue-position": item.position }, `#${item.position}`),
                    h("span", { key: "prompt", style: { flex: 1, wordBreak: "break-word" } }, truncate(item.prompt, 80)),
                    h("span", { key: "src", style: styles.tiny }, item.source === "dsh-chat" ? "чат" : "host"),
                    item.itemId && onRemove
                      ? h("button", {
                          key: "remove",
                          type: "button",
                          style: styles.button,
                          onClick: () => onRemove(item),
                        }, "Убрать")
                      : null,
                  ],
                ),
              ),
            ),
        items.length >= QUEUE_LIMIT
          ? h("div", { key: "full", style: { ...styles.tiny, color: palette.danger } },
              `Очередь заполнена (${QUEUE_LIMIT}): следующий запрос получит queue_full.`)
          : null,
        h("div", { key: "policy", style: styles.tiny },
          "Политика: Ollama сериализует запросы к одной модели; очередь FIFO — ждать честнее, чем 409 с потерей промпта."),
      ]);
    }

    function MemoryCard({ memory, model, onUnload, onRefresh }) {
      const modelInfo = (memory.models ?? []).find((item) => item && item.id === model) ?? null;
      const inMemory = modelInfo?.inMemory === true;
      return h("div", { key: "memory-card", style: styles.card }, [
        h("div", { key: "row", style: styles.row }, [
          h("h3", { key: "title", style: styles.cardTitle }, "Модель и память"),
          h("span", { key: "base", style: styles.tiny }, memory.baseURL ?? "127.0.0.1:11434"),
        ]),
        memory.available
          ? h("div", { key: "ollama", style: styles.wrapRow }, [
              h("span", { key: "dot", style: { color: memory.ollama?.reachable ? palette.success : palette.danger, fontWeight: 700 } },
                memory.ollama?.reachable ? "●" : "○"),
              h("span", { key: "text", style: styles.hint },
                memory.ollama?.reachable
                  ? `Ollama ${memory.ollama?.version ?? ""} доступна`
                  : `Ollama недоступна${memory.ollama?.error ? `: ${clip(memory.ollama.error, 120)}` : ""}`),
            ])
          : h("div", { key: "unavailable", style: styles.hint },
              `Host API недоступен (${clip(memory.error, 140)}): состояние RAM и кнопка выгрузки скрыты, но стрим/отмена работают.`),
        memory.available
          ? h("div", { key: "table-wrap", style: { overflowX: "auto" } },
              h("table", { style: styles.table }, [
                h("thead", { key: "head" }, h("tr", null, [
                  h("th", { key: "id", style: styles.th }, "модель"),
                  h("th", { key: "mem", style: styles.th }, "RAM"),
                  h("th", { key: "size", style: styles.th }, "размер"),
                ])),
                h("tbody", { key: "body" }, (memory.models ?? []).map((item) =>
                  h("tr", { key: item.id, style: item.id === model ? { fontWeight: 600 } : undefined }, [
                    h("td", { key: "id", style: styles.td }, item.id),
                    h("td", { key: "mem", style: styles.td, "data-local-llm-in-memory": item.inMemory ? "yes" : "no" },
                      item.inMemory ? "в памяти" : "—"),
                    h("td", { key: "size", style: styles.td }, formatBytes(item.sizeBytes)),
                  ]),
                )),
              ]))
          : null,
        modelInfo
          ? h("div", { key: "info", style: styles.tiny },
              `${modelInfo.id} · context ${modelInfo.contextWindow ?? "?"} · tools ${modelInfo.tools === false ? "нет" : "да"}`)
          : null,
        h("div", { key: "actions", style: styles.wrapRow }, [
          h("button", { key: "refresh", type: "button", style: styles.button, onClick: onRefresh }, "Обновить"),
          h("button", {
            key: "unload",
            type: "button",
            style: { ...styles.button, ...(inMemory ? {} : styles.disabled) },
            disabled: !inMemory,
            onClick: onUnload,
            title: "POST /api/generate {keep_alive:0} — честная фаза loading на следующем запросе",
          }, "Выгрузить модель"),
        ]),
      ]);
    }

    function ControlsCard({ record, memory, onStop, onRetry, canStop, canRetry }) {
      const stopping = !canStop;
      return h("div", { key: "controls-card", style: styles.card }, [
        h("h3", { key: "title", style: styles.cardTitle }, "Управление"),
        h("div", { key: "buttons", style: styles.wrapRow }, [
          h("button", {
            key: "stop",
            type: "button",
            style: { ...styles.dangerButton, ...(stopping ? styles.disabled : {}) },
            disabled: stopping,
            onClick: onStop,
            "data-local-llm-stop": true,
          }, "Стоп / Abort"),
          h("button", {
            key: "retry",
            type: "button",
            style: { ...styles.button, ...(canRetry ? {} : styles.disabled) },
            disabled: !canRetry,
            onClick: onRetry,
            title: canRetry ? "Повторить последний промпт в чат (queue)" : "Панель не видела ни одного промпта",
            "data-local-llm-retry": canRetry ? "enabled" : "disabled",
          }, "Повторить"),
        ]),
        h("div", { key: "hint", style: styles.tiny },
          "Стоп → session.cancel + POST /cancel. Уход из сессии/закрытие вкладки/панели отменяет генерацию автоматически (beacon + cancel), статус aborted."),
        memory.available && !canStop && isActive(record)
          ? h("div", { key: "foreign", style: styles.tiny },
              "Активная генерация принадлежит другой сессии или Host-пробе — Stop недоступен.")
          : null,
      ]);
    }

    function HistoryCard({ items }) {
      return h("div", { key: "history-card", style: styles.card }, [
        h("div", { key: "row", style: styles.row }, [
          h("h3", { key: "title", style: styles.cardTitle }, "История"),
          h("span", { key: "count", style: styles.tiny }, `${items.length} записей`),
        ]),
        items.length === 0
          ? h("div", { key: "empty", style: styles.hint }, "История появится после первой генерации.")
          : h("div", { key: "table-wrap", style: { overflowX: "auto" } },
              h("table", { style: styles.table }, [
                h("thead", { key: "head" }, h("tr", null, [
                  h("th", { key: "state", style: styles.th }, "state"),
                  h("th", { key: "model", style: styles.th }, "модель"),
                  h("th", { key: "dur", style: styles.th }, "длит."),
                  h("th", { key: "chunks", style: styles.th }, "чанки"),
                  h("th", { key: "code", style: styles.th }, "код"),
                ])),
                h("tbody", { key: "body" }, items.map((item, index) =>
                  h("tr", { key: `h${index}`, "data-local-llm-history-state": item.state }, [
                    h("td", { key: "state", style: styles.td }, item.state),
                    h("td", { key: "model", style: styles.td }, item.model ?? "—"),
                    h("td", { key: "dur", style: styles.td }, formatDuration(item.durationMs)),
                    h("td", { key: "chunks", style: styles.td }, String(item.chunks ?? 0)),
                    h("td", { key: "code", style: styles.td, title: item.error?.human ?? "" }, item.errorCode ?? "—"),
                  ]),
                )),
              ])),
      ]);
    }

    function ModelHints({ model }) {
      const hint = modelHint(model);
      return h("div", { key: "hints", style: styles.card }, [
        h("h3", { key: "title", style: styles.cardTitle }, "Модель чата"),
        h("div", { key: "current", style: styles.row }, [
          h("code", { key: "model", style: styles.mono }, model || DEFAULT_MODEL),
          hint
            ? h("span", {
                key: "role",
                style: {
                  ...styles.pill,
                  color: hint.role === "unsupported" ? palette.danger : hint.role === "quality" ? palette.warn : palette.success,
                  border: `1px solid ${hint.role === "unsupported" ? palette.danger : hint.role === "quality" ? palette.warn : palette.success}`,
                },
              }, hint.role)
            : null,
        ]),
        hint ? h("div", { key: "text", style: styles.hint }, hint.text) : null,
        h("div", { key: "note", style: styles.tiny },
          "Профиль Day 27 держит единственный маршрут ollama → 127.0.0.1:11434/v1; облачных моделей здесь нет (NO_ADAPTER)."),
      ]);
    }

    function LocalLlmPanel(props) {
      const runtime = props.runtime ?? null;
      const tabInfo = typeof props.useTabInfo === "function" ? props.useTabInfo() : null;
      const effectiveSessionId = props.sessionId || null;
      const [ledger, setLedger] = React.useState(() => createLifecycle(DEFAULT_MODEL));
      const [sessionSnapshot, setSessionSnapshot] = React.useState(null);
      const [memory, setMemory] = React.useState(() => normalizeMemory({ ok: false, error: "загрузка статуса…" }));
      const [now, setNow] = React.useState(() => Date.now());
      const [toast, setToast] = React.useState(null);
      const [bindingReady, setBindingReady] = React.useState(false);
      const bindingRef = React.useRef(null);
      const ledgerRef = React.useRef(ledger);
      ledgerRef.current = ledger;
      const mountedAtRef = React.useRef(Date.now());
      const clientIdRef = React.useRef(createClientId());

      const markAborted = (reason) => {
        setLedger((current) => abortRecord(current, Date.now(), reason));
      };

      const cancelGeneration = (reason) => {
        markAborted(reason);
        const binding = bindingRef.current;
        if (binding) {
          try {
            const result = binding.session.cancel();
            if (result && typeof result.catch === "function") result.catch(() => {});
          } catch (_) {
            // Cancellation is best-effort; the beacon/API path below still fires.
          }
        }
        void postJson("/cancel", {
          sessionId: effectiveSessionId,
          reason,
          clientId: clientIdRef.current,
        });
      };

      // Session binding: live chunks + snapshot (native DSH queue, running).
      React.useEffect(() => {
        let disposed = false;
        let stopEvents = null;
        let stopSession = null;
        let retryTimer = null;
        let lastRevision = null;

        const attach = () => {
          if (disposed) return;
          let binding = null;
          try {
            binding = runtime && runtime.sessions && typeof runtime.sessions.binding === "function" && effectiveSessionId
              ? runtime.sessions.binding(effectiveSessionId)
              : null;
          } catch (_) {
            binding = null;
          }
          if (!binding) {
            retryTimer = setTimeout(attach, 500);
            return;
          }
          bindingRef.current = binding;
          setBindingReady(true);
          const source = binding.eventSource;
          const applyWindow = () => {
            const win = source.getSnapshot();
            if (!win || win.revision === lastRevision) return;
            const initial = lastRevision === null;
            lastRevision = win.revision;
            setLedger((current) => foldWindow(win, current, Date.now(), initial));
          };
          applyWindow();
          stopEvents = source.subscribe(applyWindow);
          const session = binding.session;
          if (session && typeof session.getSnapshot === "function" && typeof session.subscribe === "function") {
            const publish = () => setSessionSnapshot(session.getSnapshot());
            publish();
            stopSession = session.subscribe(publish);
          }
        };

        attach();
        return () => {
          disposed = true;
          if (retryTimer) clearTimeout(retryTimer);
          if (typeof stopEvents === "function") stopEvents();
          if (typeof stopSession === "function") stopSession();
          bindingRef.current = null;
        };
      }, [effectiveSessionId, runtime]);

      // Host status polling + first-token/stream-idle/total watchdog + heartbeat.
      React.useEffect(() => {
        let disposed = false;
        let timer = null;
        let controller = null;
        let lastHeartbeat = 0;

        const loop = async () => {
          if (disposed) return;
          controller = new AbortController();
          const tickNow = Date.now();
          setNow(tickNow);
          const current = ledgerRef.current;
          const next = checkWatchdog(current, tickNow);
          if (next !== current) {
            ledgerRef.current = next;
            setLedger(next);
            if (next.state === "error") cancelGeneration("watchdog-timeout");
          }

          const status = await fetchStatus(effectiveSessionId, controller.signal);
          if (disposed) return;
          if (status) {
            setMemory(status);
            // A panel opened mid-stream may only have the latest delta: fill the
            // earlier prefix from the Host's own chunk journal.
            if (status.active) setLedger((current) => mergeHostPrefix(current, status.active));
          }

          const activeNow =
            isActive(ledgerRef.current) ||
            Boolean(status && status.lifecycle && ACTIVE_STATES.has(status.lifecycle.state));
          if (activeNow && tickNow - lastHeartbeat >= HEARTBEAT_MS) {
            lastHeartbeat = tickNow;
            void postJson("/heartbeat", { clientId: clientIdRef.current, sessionId: effectiveSessionId });
          }
          timer = setTimeout(loop, activeNow ? POLL_ACTIVE_MS : POLL_IDLE_MS);
        };

        loop();
        return () => {
          disposed = true;
          if (timer) clearTimeout(timer);
          if (controller) controller.abort();
        };
      }, [effectiveSessionId]);

      // Page lifecycle: a closed/hidden tab must not leave an orphan generation.
      React.useEffect(() => {
        const onPageHide = () => {
          if (!isActive(ledgerRef.current)) return;
          beaconCancel(effectiveSessionId, "page-hide", clientIdRef.current);
          cancelGeneration("page-hide");
        };
        const onVisibility = () => {
          if (typeof document === "undefined" || document.visibilityState !== "hidden") return;
          if (!isActive(ledgerRef.current)) return;
          beaconCancel(effectiveSessionId, "tab-closed", clientIdRef.current);
        };
        if (typeof window !== "undefined") window.addEventListener("pagehide", onPageHide);
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
        return () => {
          if (typeof window !== "undefined") window.removeEventListener("pagehide", onPageHide);
          if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
        };
      }, [effectiveSessionId]);

      // The tab record disappearing (or plugin unload) ends the generation it owns.
      const tabSignal = tabInfo?.tab?.signal;
      React.useEffect(() => {
        if (!tabSignal) return;
        const onAbort = () => {
          if (isActive(ledgerRef.current)) cancelGeneration("tab-closed");
        };
        if (tabSignal.aborted) onAbort();
        else tabSignal.addEventListener("abort", onAbort, { once: true });
        return () => tabSignal.removeEventListener("abort", onAbort);
      }, [tabSignal]);

      // Unmount = leaving the session/closing the panel. Guarded against
      // StrictMode's immediate double-mount so a fresh panel is not cancelled.
      React.useEffect(
        () => () => {
          if (Date.now() - mountedAtRef.current < 1000) return;
          if (!isActive(ledgerRef.current)) return;
          const binding = bindingRef.current;
          if (binding) {
            try {
              const result = binding.session.cancel();
              if (result && typeof result.catch === "function") result.catch(() => {});
            } catch (_) {
              // ignore
            }
          }
          beaconCancel(effectiveSessionId, "panel-closed", clientIdRef.current);
          void postJson("/cancel", {
            sessionId: effectiveSessionId,
            reason: "navigated-away",
            clientId: clientIdRef.current,
          });
        },
        [effectiveSessionId],
      );

      // Refresh elapsed counters while a generation is active.
      React.useEffect(() => {
        if (!isActive(ledger)) return;
        const timer = setInterval(() => setNow(Date.now()), 250);
        return () => clearInterval(timer);
      }, [ledger.state]);

      React.useEffect(() => {
        if (!toast) return;
        const timer = setTimeout(() => setToast(null), 5000);
        return () => clearTimeout(timer);
      }, [toast]);

      const selected = selectDisplayed(ledger, memory.lifecycle);
      const record = selected.record ?? ledger;
      const description = describeRecord(record, memory, now);
      const queue = buildQueue(sessionSnapshot, memory.queue);
      const history = buildHistory(ledger, memory);
      const hostActive = isActive(hostToRecord(memory.lifecycle));
      const hostSessionId = memory.lifecycle?.sessionId ?? null;
      const foreign = Boolean(hostActive && hostSessionId && effectiveSessionId && hostSessionId !== effectiveSessionId);
      const canStop = canStopRecord(ledger, memory, effectiveSessionId);
      const canRetry = canRetryRecord(ledger);

      const handleStop = () => {
        if (!canStop) {
          setToast("Нет активной генерации, которой управляет эта панель");
          return;
        }
        cancelGeneration("user");
      };

      const handleRetry = async () => {
        const prompt = ledgerRef.current.lastUserPrompt;
        const binding = bindingRef.current;
        if (!prompt || !binding) {
          setToast("Нет сохранённого промпта для повтора");
          return;
        }
        setToast("Повторяю последний запрос…");
        const result = await binding.session.prompt([{ type: "text", text: prompt }], "queue");
        if (!result || result.ok !== true) {
          setToast(`Повтор не удался: ${result?.error?.message ?? result?.error?.code ?? "ошибка"}`);
        }
      };

      const handleUnload = async () => {
        const model = record.model || memory.model || DEFAULT_MODEL;
        const result = await postJson("/unload", { model });
        if (result && result.ok === false) {
          setToast(`Выгрузка не удалась: ${result.error ?? result.code ?? "ошибка"}`);
          return;
        }
        setToast(`Модель ${model} выгружена — следующий запрос покажет фазу loading`);
        const status = await fetchStatus(effectiveSessionId);
        if (status) setMemory(status);
      };

      const handleRefresh = async () => {
        const status = await fetchStatus(effectiveSessionId);
        if (status) setMemory(status);
      };

      const handleRemoveQueued = async (item) => {
        if (!item.itemId) {
          setToast("Очередью чата DSH управляет сам чат: удалите сообщение в очереди чата");
          return;
        }
        const result = await postJson("/queue/remove", { itemId: item.itemId });
        if (result && result.ok === false) {
          setToast(`Убрать не удалось: ${result.error ?? result.code ?? "ошибка"}`);
          return;
        }
        setToast(result?.removed === false ? "Запись уже запущена" : "Убрано из очереди");
        await handleRefresh();
      };

      const body = [
        h("div", { key: "header", style: styles.header }, [
          h("div", { key: "title-block" }, [
            h("div", { key: "title", style: styles.title }, "Local LLM · lifecycle"),
            h("div", { key: "sub", style: styles.subtitle },
              `Day 27 · только локальный провайдер · сессия ${shortId(effectiveSessionId)}`),
          ]),
          h("span", { key: "badge", style: styles.badge }, "ollama"),
        ]),
        !bindingReady
          ? h("div", { key: "binding", style: styles.tiny },
              effectiveSessionId
                ? "Подключаюсь к live-событиям сессии (assistant/live-chunk)…"
                : "Нет sessionId: live-события недоступны, но Host API и история работают.")
          : null,
        h(StatusCard, {
          key: "status",
          record,
          description,
          memory,
          source: selected.source,
          foreign,
          now,
        }),
        h(ErrorCard, { key: "error", record }),
        h(StreamCard, { key: "stream", record, now }),
        h(QueueCard, { key: "queue", items: queue, onRemove: handleRemoveQueued }),
        h(MemoryCard, {
          key: "memory",
          memory,
          model: record.model || memory.model || DEFAULT_MODEL,
          onUnload: handleUnload,
          onRefresh: handleRefresh,
        }),
        h(ControlsCard, {
          key: "controls",
          record,
          memory,
          onStop: handleStop,
          onRetry: handleRetry,
          canStop,
          canRetry,
        }),
        h(HistoryCard, { key: "history", items: history }),
        h(ModelHints, { key: "hints", model: record.model || memory.model || DEFAULT_MODEL }),
        toast ? h("div", { key: "toast", style: styles.toast, role: "status" }, toast) : null,
      ];

      return h("div", { style: styles.root, "data-local-llm-panel": true }, body);
    }

    // ── registration ──────────────────────────────────────────────────────
    function register(ctx) {
      ctx.effect(
        () =>
          ctx.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            priority: "extension",
            title: () => "Local LLM",
            guide: [
              {
                id: "local-llm",
                order: 27,
                title: () => "Local LLM",
                description: () => "Жизненный цикл локальной модели: loading → streaming → done/aborted/error",
              },
            ],
          }),
        "local-llm: right sidebar type",
      );

      ctx.effect(
        () =>
          ctx.slots.inject("sidebar.right.pane.tab", () =>
            ctx.slots.register(
              {
                name: "sidebar.right.pane.tab",
                key: TAB_ID,
              },
              (slotProps) => h(LocalLlmPanel, { ...slotProps, runtime: ctx }),
            ),
          ),
        "local-llm: right sidebar body",
      );
    }

    function apply(ctx) {
      register(ctx);
    }

    exports.apply = apply;
    exports.inject = ["slots", "sidebarRightTabs", "sessions"];

    // Pure surface used by test/panel.test.js (no React needed).
    exports.__internals = {
      PACKAGE_ID,
      TAB_ID,
      TAB_KIND,
      API_BASE,
      DEFAULT_MODEL,
      STATES,
      MODEL_HINTS,
      ERROR_LABELS,
      ABORT_LABELS,
      QUEUE_LIMIT,
      HISTORY_LIMIT,
      FIRST_TOKEN_WATCHDOG_MS,
      STREAM_IDLE_TIMEOUT_MS,
      TOTAL_TIMEOUT_MS,
      clip,
      truncate,
      toMs,
      formatSeconds,
      formatDuration,
      formatBytes,
      formatUsage,
      formatClock,
      abortReasonLabel,
      modelHint,
      textOfContent,
      isActive,
      isTerminal,
      recordTone,
      createLifecycle,
      startRecord,
      finalize,
      abortRecord,
      mergeText,
      applyChunk,
      reconstructStream,
      errorView,
      classifyError,
      checkWatchdog,
      reduceEvent,
      foldWindow,
      mergeHostPrefix,
      queueFromSnapshot,
      buildQueue,
      hostToRecord,
      normalizeHostRecord,
      selectDisplayed,
      canStopRecord,
      canRetryRecord,
      describeRecord,
      buildHistory,
      normalizeMemory,
      beaconCancel,
      createClientId,
      shortId,
    };

    return module.exports;
  },
});
