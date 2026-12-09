/**
 * Offline tests for the Day 27 Local LLM right-sidebar client half.
 *
 * The client is a browser bundle loaded through `window.__ModuleLoader__`, so
 * there is no import of `src/client.js` itself. Instead the test materializes
 * the bundle factory with a fake loader and fake React, then exercises the pure
 * lifecycle surface exported as `__internals`. That keeps the real shipping
 * code under test (state machine, error mapping, watchdog, queue) without a
 * browser or DSH runtime.
 *
 * Run: node --test test/panel.test.js  (from packages/dsh-local-llm-lab)
 */
(async () => {
  const { test } = await import("node:test");
  const assert = (await import("node:assert/strict")).default;
  const fs = await import("node:fs/promises");
  const path = await import("node:path");

  const candidates = [
    path.resolve(process.cwd(), "src", "client.js"),
    path.resolve(process.cwd(), "packages", "dsh-local-llm-lab", "src", "client.js"),
    path.resolve(process.cwd(), "..", "..", "packages", "dsh-local-llm-lab", "src", "client.js"),
  ];
  let CLIENT_PATH = null;
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      CLIENT_PATH = candidate;
      break;
    } catch (_) {
      // try next
    }
  }
  assert.ok(CLIENT_PATH, `src/client.js not found from ${process.cwd()}`);
  const source = await fs.readFile(CLIENT_PATH, "utf8");

  function createFakeReact(initialStates = []) {
    let stateIndex = 0;
    return {
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      useState: (initial) => {
        const index = stateIndex;
        stateIndex += 1;
        const value = index < initialStates.length
          ? initialStates[index]
          : (typeof initial === "function" ? initial() : initial);
        return [value, () => {}];
      },
      useEffect: () => {},
      useLayoutEffect: () => {},
      useRef: (initial) => ({ current: initial }),
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
      useSyncExternalStore: () => undefined,
      reset: () => {
        stateIndex = 0;
      },
    };
  }

  function materialize(react = createFakeReact()) {
    const registrations = [];
    const fakeWindow = {
      __ModuleLoader__: {
        load: (registration) => registrations.push(registration),
      },
    };
    // The bundle is plain script text; `window` is the only global it touches
    // at load time, and `require("react")` is handed to the factory below.
    const load = new Function("window", source);
    load(fakeWindow);
    assert.equal(registrations.length, 1, "bundle must register exactly one module factory");
    const registration = registrations[0];
    const require = (spec) => {
      if (spec === "react") return react;
      throw new Error(`unexpected require(${JSON.stringify(spec)})`);
    };
    const exports = registration.factory(require);
    return { registration, exports, internals: exports.__internals };
  }

  /** Render a createElement tree to plain text without React or a DOM. */
  function renderText(node) {
    if (node == null || node === false || node === true) return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(renderText).join(" ");
    if (typeof node === "function") return renderText(node({}));
    if (typeof node.type === "function") {
      return renderText(node.type({ ...(node.props ?? {}), children: node.children }));
    }
    return (node.children ?? []).map(renderText).join(" ");
  }

  /** Flatten a createElement tree into host elements (props stay inspectable). */
  function collectNodes(node, result = []) {
    if (node == null || typeof node !== "object") return result;
    if (Array.isArray(node)) {
      for (const child of node) collectNodes(child, result);
      return result;
    }
    if (typeof node.type === "function") {
      collectNodes(node.type({ ...(node.props ?? {}), children: node.children }), result);
      return result;
    }
    result.push(node);
    collectNodes(node.children ?? [], result);
    return result;
  }

  /** Apply the bundle to a fake client context and capture the registrations. */
  function mountPanel(react, props = {}) {
    const captures = { tab: null, body: null };
    const fakeCtx = {
      effect: (fn) => {
        try {
          const disposer = fn();
          return typeof disposer === "function" ? disposer : () => {};
        } catch (_) {
          return () => {};
        }
      },
      sidebarRightTabs: {
        register: (definition) => {
          captures.tab = definition;
          return () => {};
        },
      },
      slots: {
        inject: (_name, factory) => factory(),
        register: (definition, component) => {
          captures.body = { definition, component };
          return () => {};
        },
      },
    };
    const loaded = materialize(react);
    loaded.exports.apply(fakeCtx);
    assert.ok(captures.tab, "apply must register the right-sidebar tab type");
    assert.ok(captures.body, "apply must register the right-sidebar tab body");
    const element = react.createElement(captures.body.component, {
      sessionId: "session-a",
      runtime: {},
      ...props,
    });
    return { ...captures, element, loaded, react, text: renderText(element) };
  }

  const { registration, exports, internals: api } = materialize();

  // ── helpers to build event-source entries ──────────────────────────────
  const T0 = 1_700_000_000_000;
  function durable(type, data, time) {
    return { type: "event", event: { type, seq: 0, time, data } };
  }
  function live(text, time) {
    return {
      type: "transient",
      event: {
        type: "assistant/live-chunk",
        seq: 0,
        time,
        data: { attemptId: "a1", turn: 1, step: 1, chunk: { type: "text-delta", index: 0, text } },
      },
    };
  }
  function streamingState() {
    let state = api.createLifecycle("qwen2.5-coder:3b");
    state = api.reduceEvent(state, durable("turn/start", { turn: 1 }, T0));
    state = api.reduceEvent(state, live("При", T0 + 1_200));
    state = api.reduceEvent(state, live("вет", T0 + 1_600));
    return state;
  }

  // ── registration / packaging ───────────────────────────────────────────
  test("bundle identity and right-sidebar registration match the Host patch", () => {
    assert.equal(registration.id, "@ilyalivingstone/dsh-local-llm-lab");
    assert.equal(api.PACKAGE_ID, "@ilyalivingstone/dsh-local-llm-lab");
    assert.equal(api.TAB_ID, "@ilyalivingstone/dsh-local-llm-lab/panel");
    assert.equal(api.TAB_KIND, "local-llm");
    assert.deepEqual(exports.inject, ["slots", "sidebarRightTabs", "sessions"]);
    assert.equal(typeof exports.apply, "function");
    assert.match(source, /ctx\.sidebarRightTabs\.register/);
    assert.match(source, /sidebar\.right\.pane\.tab/);
    assert.match(source, /kind: TAB_KIND/);
  });

  test("streaming is built on assistant/live-chunk from the session event source", () => {
    assert.match(source, /assistant\/live-chunk/);
    assert.match(source, /binding\.eventSource/);
    assert.match(source, /source\.subscribe\(applyWindow\)/);
    assert.match(source, /source\.getSnapshot\(\)/);
    // The panel keeps its own chunk journal instead of relying on the final
    // message, because DSH drops partial text after an aborted stream.
    assert.match(source, /partialText/);
    assert.match(source, /ответ неполный/);
  });

  test("right-sidebar tab uses the default local model and warns about quality/no-tools models", () => {
    assert.equal(api.DEFAULT_MODEL, "qwen2.5-coder:3b");
    assert.match(api.modelHint("deepseek-r1:8b").text, /114/);
    assert.equal(api.modelHint("qwen:1.8b").role, "unsupported");
    assert.match(api.modelHint("qwen:1.8b").text, /не поддерживает tools/);
    assert.equal(api.modelHint("unknown:1b"), null);
  });

  // ── state machine ─────────────────────────────────────────────────────
  test("idle → loading → streaming → done keeps timings and chunks", () => {
    let state = api.createLifecycle("qwen2.5-coder:3b");
    assert.equal(state.state, "idle");

    state = api.reduceEvent(state, durable("request/context", { provider: "ollama", model: "qwen2.5-coder:3b" }, T0));
    assert.equal(state.provider, "ollama");
    assert.equal(state.model, "qwen2.5-coder:3b");

    state = api.reduceEvent(state, durable("turn/start", { turn: 1 }, T0));
    assert.equal(state.state, "loading");
    assert.equal(state.startedAt, T0);

    state = api.reduceEvent(state, live("При", T0 + 1_200));
    assert.equal(state.state, "streaming");
    assert.equal(state.chunks, 1);
    assert.equal(state.text, "При");
    assert.equal(state.firstChunkAt, T0 + 1_200);

    state = api.reduceEvent(state, live("вет", T0 + 1_600));
    assert.equal(state.chunks, 2);
    assert.equal(state.text, "Привет");

    state = api.reduceEvent(state, durable("turn/end", { turn: 1, reason: { kind: "completed" } }, T0 + 4_600));
    assert.equal(state.state, "done");
    assert.equal(state.durationMs, 4_600);
    assert.equal(state.ttftMs, 1_200);
    assert.equal(state.incomplete, false);
    assert.equal(state.partialText, "Привет");
  });

  test("abort keeps the partial text and reports aborted (not error, not silent)", () => {
    let state = streamingState();
    state = api.reduceEvent(
      state,
      durable("turn/end", { turn: 1, reason: { kind: "aborted", reason: { kind: "user" } } }, T0 + 2_000),
    );
    assert.equal(state.state, "aborted");
    assert.equal(state.partialText, "Привет");
    assert.equal(state.incomplete, true);
    assert.equal(state.abortReason, "user");
    assert.match(api.abortReasonLabel(state.abortReason), /Стоп/);

    const view = api.describeRecord(state, {}, T0 + 2_000);
    assert.equal(view.tone, "warn");
    assert.match(view.title, /Отменено/);
    assert.match(view.detail, /ответ неполный/);
  });

  test("manual stop before the turn ends finalizes the journal immediately", () => {
    const state = streamingState();
    const stopped = api.abortRecord(state, T0 + 1_900, "panel-closed");
    assert.equal(stopped.state, "aborted");
    assert.equal(stopped.partialText, "Привет");
    assert.equal(stopped.abortReason, "panel-closed");
    // A late duplicate turn/end must not rewrite the journal.
    const late = api.reduceEvent(
      stopped,
      durable("turn/end", { turn: 1, reason: { kind: "aborted", reason: { kind: "user" } } }, T0 + 2_000),
    );
    assert.equal(late, stopped);
  });

  test("a failed turn surfaces a midstream error with its partial text preserved", () => {
    let state = streamingState();
    state = api.reduceEvent(
      state,
      durable(
        "turn/end",
        {
          turn: 1,
          reason: { kind: "error", error: { code: "TRANSPORT", message: "terminated", status: 0 } },
        },
        T0 + 3_000,
      ),
    );
    assert.equal(state.state, "error");
    assert.equal(state.error.errorCode, "generation_failed_midstream");
    assert.equal(state.error.partial, true);
    assert.equal(state.partialText, "Привет");
  });

  test("new turn pushes the previous record into history", () => {
    let state = streamingState();
    state = api.reduceEvent(state, durable("turn/end", { turn: 1, reason: { kind: "completed" } }, T0 + 2_000));
    state = api.reduceEvent(state, durable("turn/start", { turn: 2 }, T0 + 10_000));
    assert.equal(state.state, "loading");
    assert.equal(state.history.length, 1);
    assert.equal(state.history[0].state, "done");
    assert.equal(state.history[0].text, "Привет");
    assert.equal(state.history[0].history, undefined, "history snapshots must not nest");
  });

  test("window fold: append is the hot path for live chunks", () => {
    const state = api.foldWindow(
      {
        change: {
          kind: "append",
          entries: [durable("turn/start", { turn: 1 }, T0), live("A", T0 + 500), live("B", T0 + 900)],
        },
      },
      api.createLifecycle("qwen2.5-coder:3b"),
      T0 + 1_000,
    );
    assert.equal(state.state, "streaming");
    assert.equal(state.text, "AB");
    assert.equal(state.chunks, 2);
  });

  test("panel opened mid-stream folds the whole window instead of only the latest delta", () => {
    const entries = [
      durable("turn/start", { turn: 1 }, T0),
      live("При", T0 + 500),
      live("вет", T0 + 900),
      live("!", T0 + 1_200),
    ];
    const win = {
      revision: 7,
      entries,
      // A fresh subscriber sees the whole window but `change` only carries the
      // publication that woke it up. The first fold must rebuild from entries.
      change: { kind: "append", entries: [live("!", T0 + 1_200)] },
    };
    const full = api.foldWindow(win, null, T0 + 1_200, true);
    assert.equal(full.state, "streaming");
    assert.equal(full.text, "Привет!");
    assert.equal(full.chunks, 3);

    // The old delta-only behaviour is what dropped the prefix; keep it pinned
    // so a regression to that path fails this test.
    const deltaOnly = api.foldWindow(win, api.createLifecycle("qwen2.5-coder:3b"), T0 + 1_200, false);
    assert.equal(deltaOnly.text, "!");

    // Later appends still use the cheap delta path and keep the prefix.
    const appended = api.foldWindow(
      {
        revision: 8,
        entries: [],
        change: { kind: "append", entries: [live("?", T0 + 1_500)] },
      },
      full,
      T0 + 1_500,
      false,
    );
    assert.equal(appended.text, "Привет!?");
    assert.equal(appended.chunks, 4);

    // The panel wiring must pass the initial flag for the first snapshot and
    // ask the Host for the missed prefix on later status polls.
    assert.match(source, /const initial = lastRevision === null;/);
    assert.match(source, /foldWindow\(win, current, Date\.now\(\), initial\)/);
    assert.match(source, /mergeHostPrefix\(current, status\.active\)/);
  });

  test("user/message payload is read from event.data (real DSH shape), with legacy fallback", () => {
    // Sanitized minimal UserMessage copied from the persisted .dsh-home log
    // shape: data = {id, role, source, content}, no wrapping `message` field.
    const payload = {
      id: "msg-test-2",
      role: "user",
      source: { kind: "user" },
      content: [{ type: "text", text: "тестовый вопрос" }],
    };
    const direct = api.reduceEvent(api.createLifecycle("qwen2.5-coder:3b"), durable("user/message", payload, T0));
    assert.equal(direct.lastUserPrompt, "тестовый вопрос");
    assert.equal(api.canRetryRecord(direct), true);

    // Tolerated legacy/nested shape, in case a transport ever wraps it again.
    const nested = api.reduceEvent(
      api.createLifecycle("qwen2.5-coder:3b"),
      durable("user/message", { message: payload }, T0),
    );
    assert.equal(nested.lastUserPrompt, "тестовый вопрос");

    // No prompt captured yet → the contract retry button stays disabled.
    const idle = api.createLifecycle("qwen2.5-coder:3b");
    assert.equal(idle.lastUserPrompt, null);
    assert.equal(api.canRetryRecord(idle), false);
    assert.equal(api.canRetryRecord({ lastUserPrompt: "   " }), false);
    assert.equal(api.canRetryRecord({}), false);
  });

  test("settlement rebuild recovers partial text from assistant/attempt (never an empty abort)", () => {
    // Real DSH 0.2.1-rc.3 payload: the UserMessage itself lives in event.data
    // (persisted .dsh-home session log: data = {id, role, source, content}).
    const prompt = {
      id: "msg-test-1",
      role: "user",
      source: { kind: "user" },
      content: [{ type: "text", text: "вопрос" }],
    };
    let state = api.foldWindow(
      {
        change: {
          kind: "append",
          entries: [
            durable("user/message", prompt, T0),
            durable("turn/start", { turn: 1 }, T0),
            live("При", T0 + 1_200),
            live("вет", T0 + 1_600),
          ],
        },
      },
      api.createLifecycle("qwen2.5-coder:3b"),
      T0 + 1_600,
    );
    assert.equal(state.state, "streaming");
    assert.equal(state.lastUserPrompt, "вопрос");

    // DSH retires the transient rows and settles the failed attempt; the
    // durable assistant/attempt still carries the delivered prefix.
    const settled = api.foldWindow(
      {
        change: { kind: "settle-assistant", attemptId: "a1" },
        entries: [
          durable("user/message", prompt, T0),
          durable("turn/start", { turn: 1 }, T0),
          durable("step/start", { turn: 1, step: 1 }, T0 + 100),
          durable(
            "assistant/attempt",
            {
              turn: 1,
              step: 1,
              stream: [{ type: "text-chunks", time0: T0 + 1_200, index: 0, dt: [0, 400], texts: ["При", "вет"] }],
            },
            T0 + 2_000,
          ),
          durable(
            "turn/end",
            { turn: 1, reason: { kind: "error", error: { code: "TRANSPORT", message: "terminated" } } },
            T0 + 2_500,
          ),
        ],
      },
      state,
      T0 + 2_500,
    );
    assert.equal(settled.state, "error");
    assert.equal(settled.error.errorCode, "generation_failed_midstream");
    assert.equal(settled.text, "Привет");
    assert.equal(settled.partialText, "Привет");
    assert.equal(settled.lastUserPrompt, "вопрос");
    assert.equal(settled.chunks, 2);
  });

  test("settlement rebuild keeps an interrupted message's text as aborted", () => {
    const rebuilt = api.foldWindow(
      {
        change: { kind: "settle-assistant", attemptId: "a1" },
        entries: [
          durable("turn/start", { turn: 1 }, T0),
          durable("step/start", { turn: 1, step: 1 }, T0 + 100),
          durable(
            "assistant/message",
            {
              turn: 1,
              step: 1,
              interrupted: true,
              message: {
                role: "assistant",
                source: { kind: "model", provider: "ollama", model: "qwen2.5-coder:3b" },
                content: [{ type: "text", text: "Привет" }],
              },
            },
            T0 + 1_500,
          ),
          durable("turn/end", { turn: 1, reason: { kind: "aborted", reason: { kind: "user" } } }, T0 + 1_600),
        ],
      },
      null,
      T0 + 1_600,
    );
    assert.equal(rebuilt.state, "aborted");
    assert.equal(rebuilt.text, "Привет");
    assert.equal(rebuilt.partialText, "Привет");
  });

  // ── error mapping (contract §10) ──────────────────────────────────────
  test("provider failures map to the Day 27 errorCode matrix", () => {
    const cases = [
      [
        { code: "UNKNOWN_MODEL", message: 'pi-ai provider "ollama" has no configured model "llama3:8b"', phase: "loading" },
        "model_missing",
      ],
      [
        { code: "PI_AI_ERROR", status: 404, message: "model 'llama3:8b' not found", phase: "loading" },
        "model_missing",
      ],
      [
        { code: "PI_AI_ERROR", status: 500, message: "failed to load model: invalid gguf", phase: "loading" },
        "model_load_failed",
      ],
      [
        { code: "SERVER", status: 500, message: "failed to allocate memory for model", phase: "loading" },
        "oom",
      ],
      [
        { code: "TRANSPORT", message: "terminated", phase: "streaming", chunks: 3, model: "qwen2.5-coder:3b" },
        "generation_failed_midstream",
      ],
      [
        { code: "LLM_STREAM_IDLE_TIMEOUT", message: "stream idle timeout", phase: "streaming", chunks: 2 },
        "timeout",
      ],
      [
        { code: "TRANSPORT", message: "Connection error.", phase: "loading", chunks: 0 },
        "provider_unreachable",
      ],
      [
        { code: "MISSING_CREDENTIAL", message: "OLLAMA_API_KEY is not set", phase: "loading" },
        "credentials_missing",
      ],
      [
        {
          code: "INVALID_REQUEST",
          status: 400,
          message: "registry.ollama.ai/library/qwen:1.8b does not support tools",
          phase: "loading",
          model: "qwen:1.8b",
        },
        "unsupported_model",
      ],
      [
        {
          code: "NO_ADAPTER",
          message: 'no adapter registered for provider "deepseek-official"',
          phase: "loading",
        },
        "cloud_blocked",
      ],
      [{ code: "WEIRD", message: "something odd", phase: "loading" }, "error_unknown"],
    ];

    for (const [failure, expected] of cases) {
      const view = api.classifyError(failure);
      assert.equal(view.errorCode, expected, `${failure.code}/${failure.message} → ${expected}`);
      assert.ok(view.title.length > 0, `title for ${expected}`);
      assert.ok(view.human.length > 0, `human message for ${expected}`);
      assert.ok(view.providerText.length <= 300, `provider text clipped for ${expected}`);
    }
  });

  test("error rendering always contains code, human text and provider detail", () => {
    const error = api.classifyError({
      code: "PI_AI_ERROR",
      status: 500,
      message: "x".repeat(1_000),
      phase: "loading",
      model: "qwen2.5-coder:3b",
    });
    const record = api.finalize(api.createLifecycle("qwen2.5-coder:3b"), "error", T0 + 500, { error });
    const view = api.describeRecord(record, {}, T0 + 500);
    assert.equal(view.tone, "error");
    assert.match(view.detail, /model_load_failed/);
    assert.ok(error.providerText.length <= 300);
    assert.equal(error.errorCode, "model_load_failed");

    for (const code of ["model_missing", "model_load_failed", "oom", "generation_failed_midstream", "timeout"]) {
      assert.ok(api.ERROR_LABELS[code], `missing ERROR_LABELS entry for ${code}`);
      assert.ok(api.ERROR_LABELS[code].human({ model: "m", chunks: 1, details: {} }).length > 0);
    }
  });

  test("midstream error message mentions the number of received chunks", () => {
    const view = api.errorView("generation_failed_midstream", { chunks: 7, phase: "streaming", model: "m" });
    assert.match(view.human, /7/);
    assert.equal(view.partial, true);
  });

  // ── watchdog: no silent hangs ─────────────────────────────────────────
  test("loading cannot hang forever: the first-token watchdog surfaces an error", () => {
    const loading = api.startRecord(api.createLifecycle("qwen2.5-coder:3b"), T0, { turn: 1 });
    assert.equal(loading.state, "loading");
    // Healthy at 30 s.
    assert.equal(api.checkWatchdog(loading, T0 + 30_000), loading);
    // Past 90 s without a first token the panel reports model_load_failed.
    const dead = api.checkWatchdog(loading, T0 + 91_000);
    assert.notEqual(dead, loading);
    assert.equal(dead.state, "error");
    assert.equal(dead.error.errorCode, "model_load_failed");
    assert.ok(dead.error.human.length > 0);
    // And it is a terminal record: no spinner can survive.
    assert.equal(api.checkWatchdog(dead, T0 + 10_000_000), dead);
  });

  test("a silent stream is closed as timeout with the partial journal intact", () => {
    const state = streamingState(); // last chunk at T0 + 1_600
    assert.equal(api.checkWatchdog(state, T0 + 30_000), state);
    const timedOut = api.checkWatchdog(state, T0 + 1_600 + 61_000);
    assert.equal(timedOut.state, "error");
    assert.equal(timedOut.error.errorCode, "timeout");
    assert.equal(timedOut.partialText, "Привет");
    assert.equal(timedOut.incomplete, true);
  });

  test("total watchdog closes a generation that keeps running over 300 s", () => {
    const state = streamingState();
    const slow = { ...state, lastChunkAt: T0 + 290_000 };
    const closed = api.checkWatchdog(slow, T0 + 301_000);
    assert.equal(closed.state, "error");
    assert.equal(closed.error.errorCode, "timeout");
  });

  test("watchdog limits are injectable for tests and never fire early", () => {
    const loading = api.startRecord(api.createLifecycle("m"), T0, { turn: 1 });
    assert.equal(api.checkWatchdog(loading, T0 + 900, { firstTokenMs: 1_000 }), loading);
    const dead = api.checkWatchdog(loading, T0 + 1_100, { firstTokenMs: 1_000 });
    assert.equal(dead.state, "error");
  });

  // ── queue policy (§7) ─────────────────────────────────────────────────
  test("second prompt while streaming is shown as a FIFO queue position", () => {
    const snapshot = {
      running: true,
      pendingSubmissions: [
        { placement: "transcript", text: "первый", requestId: "r1" },
        { placement: "queued", text: "второй запрос", requestId: "r2" },
        { placement: "queued", text: "третий запрос", requestId: "r3" },
      ],
    };
    const queue = api.queueFromSnapshot(snapshot);
    assert.equal(queue.length, 2);
    assert.deepEqual(queue.map((item) => item.position), [1, 2]);
    assert.equal(queue[0].prompt, "второй запрос");
    assert.equal(queue[0].source, "dsh-chat");

    const merged = api.buildQueue(snapshot, [
      { position: 9, prompt: "host probe", itemId: "q-1" },
    ]);
    assert.equal(merged.length, 3);
    assert.deepEqual(merged.map((item) => item.position), [1, 2, 3]);
    assert.equal(merged[2].source, "host");
    assert.equal(merged[2].itemId, "q-1");
    assert.equal(api.QUEUE_LIMIT, 5);
    assert.match(source, /queue_full/);
  });

  // ── loading indicator ─────────────────────────────────────────────────
  test("loading indicator states what is happening and for how long", () => {
    const loading = api.startRecord(api.createLifecycle("qwen2.5-coder:3b"), T0, { turn: 1 });
    const cold = api.describeRecord(
      loading,
      {
        models: [{ id: "qwen2.5-coder:3b", inMemory: false, sizeBytes: 1_929_912_626 }],
        lifecycle: { state: "loading", phase: "model-load" },
      },
      T0 + 2_400,
    );
    assert.equal(cold.tone, "busy");
    assert.match(cold.title, /Загружаю модель qwen2\.5-coder:3b/);
    assert.match(cold.title, /2\.4 с/);
    assert.match(cold.detail, /GiB|ожидаемо/);

    const warm = api.describeRecord(
      loading,
      {
        models: [{ id: "qwen2.5-coder:3b", inMemory: true }],
        lifecycle: { state: "loading", phase: "prefill" },
      },
      T0 + 120,
    );
    assert.match(warm.title, /в памяти/);
    assert.match(warm.detail, /prefill/);
  });

  // ── host status adapter / tolerant degradation ────────────────────────
  test("Host API status is normalized and its absence degrades without a spinner", () => {
    const offline = api.normalizeMemory({ ok: false, error: "HTTP 404" });
    assert.equal(offline.available, false);
    assert.equal(offline.error, "HTTP 404");
    assert.deepEqual(offline.models, []);

    const online = api.normalizeMemory({
      ok: true,
      schemaVersion: 1,
      provider: "ollama",
      baseURL: "http://127.0.0.1:11434",
      model: "qwen2.5-coder:3b",
      models: [{ id: "qwen2.5-coder:3b", inMemory: true, sizeBytes: 123 }],
      ollama: { reachable: true, version: "0.40.21" },
      queue: [{ position: 1, prompt: "p", itemId: "q-1" }],
      history: [{ state: "done", model: "qwen2.5-coder:3b", chunks: 3 }],
      lifecycle: { state: "idle", phase: "idle", model: "qwen2.5-coder:3b" },
    });
    assert.equal(online.available, true);
    assert.equal(online.models[0].inMemory, true);
    assert.equal(online.queue[0].itemId, "q-1");
    assert.equal(online.history.length, 1);
    assert.equal(online.lifecycle.state, "idle");

    const hostRecord = api.hostToRecord({
      state: "loading",
      phase: "model-load",
      model: "qwen2.5-coder:3b",
      startedAtMs: T0,
      source: "dsh-chat",
      sessionId: "session-a",
    });
    assert.equal(hostRecord.state, "loading");
    assert.equal(hostRecord.startedAt, T0);
    assert.equal(hostRecord.source, "dsh-chat");

    // A local live stream wins over a stale idle Host projection.
    const local = streamingState();
    const selected = api.selectDisplayed(local, { state: "idle" });
    assert.equal(selected.source, "dsh-chat");
    assert.equal(selected.record.state, "streaming");
    const hostOnly = api.selectDisplayed(api.createLifecycle("qwen2.5-coder:3b"), {
      state: "streaming",
      phase: "generate",
      model: "qwen2.5-coder:3b",
      startedAtMs: T0,
      source: "dsh-chat",
    });
    assert.equal(hostOnly.source, "dsh-chat");
    assert.equal(hostOnly.record.state, "streaming");
  });

  test("mid-stream panel fills the missed prefix from the Host journal", () => {
    const local = api.reduceEvent(
      api.reduceEvent(api.createLifecycle("qwen2.5-coder:3b"), durable("turn/start", { turn: 1 }, T0)),
      live("вет", T0 + 1_000),
    );
    assert.equal(local.text, "вет");

    const merged = api.mergeHostPrefix(local, {
      state: "streaming",
      partialText: "Привет",
      chunks: 3,
    });
    assert.equal(merged.text, "Привет");
    assert.equal(merged.chars, 6);
    assert.equal(merged.chunks, 3);
    assert.notEqual(merged, local);

    // Local live chunks raced ahead of the status snapshot: keep them.
    const ahead = api.mergeHostPrefix(
      { ...local, text: "Привет!!", chunks: 5 },
      { state: "streaming", partialText: "Привет", chunks: 3 },
    );
    assert.equal(ahead.text, "Привет!!");

    // Unrelated text must never be glued on (would duplicate the answer).
    const mismatch = api.mergeHostPrefix(local, { state: "streaming", partialText: "Другое" });
    assert.equal(mismatch.text, "вет");

    // Only active records are eligible.
    assert.equal(api.mergeHostPrefix(local, { state: "done", partialText: "Привет" }), local);
    assert.equal(api.mergeHostPrefix(api.createLifecycle("qwen2.5-coder:3b"), { state: "streaming", partialText: "x" }).text, "");
  });

  test("status normalization carries the Host active record for prefix recovery", () => {
    const online = api.normalizeMemory({
      ok: true,
      lifecycle: { state: "streaming", id: "r1" },
      active: { id: "r1", state: "streaming", partialText: "При", chunks: 2 },
    });
    assert.equal(online.active.partialText, "При");
    assert.equal(online.active.chunks, 2);
    assert.equal(api.normalizeMemory({ ok: true }).active, null);
    assert.equal(api.normalizeMemory({ ok: false }).active, null);
  });

  // ── formatting and UI strings ─────────────────────────────────────────
  test("timings, bytes, usage and abort reasons format for the panel", () => {
    assert.equal(api.formatSeconds(3_806), "3.8 с");
    assert.equal(api.formatDuration(900), "900 мс");
    assert.equal(api.formatDuration(35_000), "35.0 с");
    assert.equal(api.formatBytes(1_929_912_626), "1.8 GiB");
    assert.equal(api.formatBytes(null), "—");
    assert.equal(api.formatUsage({ inputTokens: 2047, outputTokens: 60 }), "2047 in / 60 out");
    assert.equal(api.formatUsage(null), "n/a");
    assert.equal(api.abortReasonLabel("navigated-away"), "уход из сессии");
    assert.equal(api.abortReasonLabel("panel-closed"), "закрытие панели");
    assert.equal(api.abortReasonLabel("disposed"), "сессия закрыта");
    assert.equal(api.truncate("a".repeat(100), 10).length, 10);
    assert.equal(api.clip("a".repeat(300), 300).length, 300);
  });

  test("leaving/closing the session cancels generation through every available path", () => {
    assert.match(source, /pagehide/);
    assert.match(source, /visibilitychange/);
    assert.match(source, /sendBeacon/);
    assert.match(source, /session\.cancel/);
    assert.match(source, /navigated-away/);
    assert.match(source, /tab-closed/);
    assert.match(source, /panel-closed/);
    assert.match(source, /clientId/);
    assert.match(source, /\/heartbeat/);
    assert.match(source, /\/unload/);
    assert.match(source, /\/status/);
  });

  test("the panel never reaches the cloud and never switches provider", () => {
    assert.equal(source.includes("deepseek-official"), false);
    assert.equal(source.includes("api.deepseek.com"), false);
    assert.match(source, /local-llm\/api/);
    assert.match(source, /OLLAMA_API_KEY/);
  });

  // ── apply() + rendered markup ─────────────────────────────────────────
  test("apply() registers the Local LLM tab type and its body for the sidebar", () => {
    const mounted = mountPanel(createFakeReact());
    assert.equal(mounted.tab.id, "@ilyalivingstone/dsh-local-llm-lab/panel");
    assert.equal(mounted.tab.kind, "local-llm");
    assert.equal(mounted.tab.priority, "extension");
    assert.equal(mounted.tab.title(), "Local LLM");
    assert.equal(mounted.tab.guide[0].order, 27);
    assert.equal(mounted.tab.guide[0].title(), "Local LLM");
    assert.equal(mounted.body.definition.name, "sidebar.right.pane.tab");
    assert.equal(mounted.body.definition.key, "@ilyalivingstone/dsh-local-llm-lab/panel");
    assert.equal(typeof mounted.body.component, "function");
  });

  test("idle panel renders the lifecycle states, the local model and the controls", () => {
    const mounted = mountPanel(createFakeReact());
    for (const fragment of [
      "Local LLM · lifecycle",
      "только локальный провайдер",
      "Готов",
      "qwen2.5-coder:3b",
      "Host API недоступен",
      "Очередь",
      "Очередь пуста",
      "Политика: Ollama сериализует запросы",
      "Стоп / Abort",
      "Повторить",
      "Модель чата",
      "облачных моделей здесь нет",
    ]) {
      assert.ok(mounted.text.includes(fragment), `idle panel is missing "${fragment}"`);
    }
  });

  test("loading panel renders the model-load phase with elapsed seconds", () => {
    const loading = api.startRecord(api.createLifecycle("qwen2.5-coder:3b"), T0, { turn: 1 });
    const memory = api.normalizeMemory({
      ok: true,
      model: "qwen2.5-coder:3b",
      models: [{ id: "qwen2.5-coder:3b", inMemory: false, sizeBytes: 1_929_912_626 }],
      lifecycle: { state: "loading", phase: "model-load", model: "qwen2.5-coder:3b" },
    });
    const mounted = mountPanel(createFakeReact([loading, null, memory, T0 + 2_400, null]));
    for (const fragment of [
      "Загружаю модель qwen2.5-coder:3b в память",
      "2.4 с",
      "веса читаются в RAM",
      "Ожидаю первый токен",
    ]) {
      assert.ok(mounted.text.includes(fragment), `loading panel is missing "${fragment}"`);
    }
  });

  test("error panel renders the errorCode, human text, provider detail and partial answer", () => {
    let state = streamingState();
    state = api.reduceEvent(
      state,
      durable(
        "turn/end",
        { turn: 1, reason: { kind: "error", error: { code: "TRANSPORT", message: "terminated" } } },
        T0 + 3_000,
      ),
    );
    const mounted = mountPanel(
      createFakeReact([state, null, api.normalizeMemory({ ok: true, models: [], lifecycle: { state: "idle" } }), T0 + 3_000, null]),
    );
    for (const fragment of [
      "Генерация прервалась на середине ответа",
      "generation_failed_midstream",
      "Ответ неполный",
      "Привет",
      "Провайдер:",
    ]) {
      assert.ok(mounted.text.includes(fragment), `error panel is missing "${fragment}"`);
    }
  });

  test("aborted panel explains the cancellation reason and keeps the partial text", () => {
    let state = streamingState();
    state = api.abortRecord(state, T0 + 2_000, "user");
    const mounted = mountPanel(
      createFakeReact([state, null, api.normalizeMemory({ ok: true, models: [], lifecycle: { state: "idle" } }), T0 + 2_000, null]),
    );
    for (const fragment of ["Отменено (кнопка Стоп)", "ответ неполный", "Привет", "2 чанков"]) {
      assert.ok(mounted.text.includes(fragment), `aborted panel is missing "${fragment}"`);
    }
  });

  test("Stop is available only for a generation this panel owns", () => {
    const idle = api.createLifecycle("qwen2.5-coder:3b");
    const loading = api.startRecord(idle, T0, { turn: 1 });
    const idleMemory = api.normalizeMemory({ ok: true, lifecycle: { state: "idle" } });
    assert.equal(api.canStopRecord(idle, idleMemory, "session-a"), false);
    assert.equal(api.canStopRecord(loading, idleMemory, "session-a"), true);

    const sameSession = api.normalizeMemory({
      ok: true,
      lifecycle: { state: "streaming", sessionId: "session-a", source: "dsh-chat" },
    });
    assert.equal(api.canStopRecord(idle, sameSession, "session-a"), true);

    const foreignSession = api.normalizeMemory({
      ok: true,
      lifecycle: { state: "streaming", sessionId: "session-b", source: "dsh-chat" },
    });
    assert.equal(api.canStopRecord(idle, foreignSession, "session-a"), false);

    const hostProbe = api.normalizeMemory({
      ok: true,
      lifecycle: { state: "streaming", sessionId: null, source: "host" },
    });
    assert.equal(api.canStopRecord(idle, hostProbe, "session-a"), false);
  });

  test("«Повторить» is enabled only after a real user/message payload", () => {
    const offline = api.normalizeMemory({ ok: true, lifecycle: { state: "idle" } });
    const idle = api.createLifecycle("qwen2.5-coder:3b");

    const withoutPrompt = mountPanel(createFakeReact([idle, null, offline, T0, null, false]));
    withoutPrompt.react.reset();
    const disabledButton = collectNodes(withoutPrompt.element).find(
      (node) => node.props && node.props["data-local-llm-retry"] !== undefined,
    );
    assert.ok(disabledButton, "retry button must exist");
    assert.equal(disabledButton.props.disabled, true);
    assert.equal(disabledButton.props["data-local-llm-retry"], "disabled");

    const withPrompt = api.reduceEvent(
      idle,
      durable(
        "user/message",
        {
          id: "msg-test-3",
          role: "user",
          source: { kind: "user" },
          content: [{ type: "text", text: "тестовый вопрос" }],
        },
        T0,
      ),
    );
    assert.equal(withPrompt.lastUserPrompt, "тестовый вопрос");
    const enabled = mountPanel(createFakeReact([withPrompt, null, offline, T0, null, false]));
    enabled.react.reset();
    const enabledButton = collectNodes(enabled.element).find(
      (node) => node.props && node.props["data-local-llm-retry"] !== undefined,
    );
    assert.equal(enabledButton.props.disabled, false);
    assert.equal(enabledButton.props["data-local-llm-retry"], "enabled");
  });

  test("online panel renders model memory, sizes and both queue sources", () => {
    const memory = api.normalizeMemory({
      ok: true,
      provider: "ollama",
      baseURL: "http://127.0.0.1:11434",
      model: "qwen2.5-coder:3b",
      models: [
        {
          id: "qwen2.5-coder:3b",
          inMemory: true,
          sizeBytes: 1_929_912_626,
          contextWindow: 32768,
          tools: true,
        },
      ],
      ollama: { reachable: true, version: "0.40.21" },
      queue: [{ position: 1, prompt: "host probe", itemId: "q-1" }],
      lifecycle: { state: "idle", phase: "idle" },
      history: [],
    });
    const snapshot = {
      running: true,
      pendingSubmissions: [{ placement: "queued", text: "второй запрос", requestId: "r2" }],
    };
    const mounted = mountPanel(
      createFakeReact([api.createLifecycle("qwen2.5-coder:3b"), snapshot, memory, T0, null, true]),
    );
    for (const fragment of [
      "Ollama 0.40.21 доступна",
      "в памяти",
      "1.8 GiB",
      "context 32768",
      "второй запрос",
      "host probe",
      "чат",
      "host",
      "Убрать",
    ]) {
      assert.ok(mounted.text.includes(fragment), `online panel is missing "${fragment}"`);
    }
  });

  test("the model hint block warns about quality and no-tools models", () => {
    const offline = api.normalizeMemory({ ok: true, lifecycle: { state: "idle" } });
    const quality = mountPanel(
      createFakeReact([api.createLifecycle("deepseek-r1:8b"), null, offline, T0, null, false]),
    );
    assert.ok(quality.text.includes("~114 с"), "deepseek-r1 hint must warn about ~114 s");
    assert.ok(quality.text.includes("quality-опция"));

    const noTools = mountPanel(
      createFakeReact([api.createLifecycle("qwen:1.8b"), null, offline, T0, null, false]),
    );
    assert.ok(noTools.text.includes("не поддерживает tools"));
    assert.ok(noTools.text.includes("unsupported"));
  });
})();
