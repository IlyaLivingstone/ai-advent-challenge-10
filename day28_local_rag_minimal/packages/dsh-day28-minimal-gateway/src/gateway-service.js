/**
 * Gateway facade: composes the copied Day 28 RAG host service, the Day 28
 * importer, the manual-review store, the table model and the short smoke.
 *
 * The HTTP layer only routes; every number on the page comes from
 * `GET /results` / `buildResultsModel`.
 */

import { createHostService } from './service.js';
import { Day28Importer } from './import-day28.js';
import { ManualReviewStore } from './manual-review.js';
import { buildResultsModel } from './table-model.js';
import { SmokeManager } from './smoke-manager.js';
import { ApiError } from './rag/errors.js';
import { CONTROL_COUNT, TRAP_COUNT } from './rag/questions.js';
import { CONTEXT_STRATEGIES } from './rag/state.js';

export const DEFAULT_PORT = 3096;
export const DEFAULT_HOST = '127.0.0.1';

function scenarioKey(scenario) {
  switch (scenario) {
    case 'local-control': return 'localControl';
    case 'local-traps': return 'localTraps';
    case 'cloud': return 'cloud';
    case 'context-variants': return 'contextVariants';
    default: return null;
  }
}

function isNewer(candidate, existing) {
  if (!existing) return true;
  return String(candidate?.startedAt ?? '') > String(existing?.startedAt ?? '');
}

function runToRunsEntry(run, scenario) {
  return {
    runId: run.runId,
    scenario,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt ?? null,
    items: Array.isArray(run.items) ? run.items : [],
    aggregates: run.aggregates ?? null,
    gates: run.gates ?? null,
    provenance: 'live',
  };
}

/** One SSE hub for run progress, import, smoke and the agent lane. */
export function createGatewayHub({ getHello = () => ({}) } = {}) {
  const clients = new Set();
  let sequence = 0;
  let heartbeat = null;
  let activeRunId = () => null;

  function frame(event, data) {
    sequence += 1;
    return `id: ${sequence}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  }

  function ensureHeartbeat() {
    if (heartbeat) return;
    heartbeat = setInterval(() => {
      for (const res of clients) {
        try {
          res.write(`: ping ${Date.now()}\n\n`);
        } catch (_) {
          clients.delete(res);
        }
      }
    }, 15_000);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();
  }

  return {
    get size() {
      return clients.size;
    },
    setActiveRunId(resolver) {
      activeRunId = typeof resolver === 'function' ? resolver : (() => null);
    },
    broadcast(event, data) {
      if (clients.size === 0) return;
      const payload = frame(event, data);
      for (const res of clients) {
        try {
          res.write(payload);
        } catch (_) {
          clients.delete(res);
        }
      }
    },
    attach(req, res) {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      let active = null;
      try {
        active = activeRunId() ?? null;
      } catch (_) {
        active = null;
      }
      let hello;
      try {
        hello = { schemaVersion: 1, activeRun: active, ...getHello() };
      } catch (_) {
        hello = { schemaVersion: 1, activeRun: active };
      }
      res.write(frame('hello', hello));
      clients.add(res);
      ensureHeartbeat();
      const cleanup = () => clients.delete(res);
      req.on('close', cleanup);
      req.on('error', cleanup);
      res.on('close', cleanup);
    },
    closeAll() {
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      for (const res of clients) {
        try {
          res.end();
        } catch (_) {
          // already closed
        }
      }
      clients.clear();
    },
  };
}

export function createGatewayService(options = {}) {
  const home = options.home;
  const projectRoot = options.projectRoot;
  if (typeof home !== 'string' || home.length === 0) throw new Error('createGatewayService: home обязателен');
  if (typeof projectRoot !== 'string' || projectRoot.length === 0) {
    throw new Error('createGatewayService: projectRoot обязателен');
  }
  const now = options.now ?? (() => new Date().toISOString());
  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? DEFAULT_HOST;

  const manualStore = options.manualStore ?? new ManualReviewStore(home, now);
  const importer = options.importer ?? new Day28Importer({
    home,
    projectRoot,
    reportPath: options.reportPath,
    runsDir: options.runsDir,
    fixturePath: options.fixturePath,
    now,
  });

  const hub = options.hub ?? createGatewayHub({
    getHello: () => ({
      state: agentStatus().state,
      agent: agentStatus(),
      import: importer.state,
    }),
  });

  const counters = {
    startedAt: now(),
    runsStarted: 0,
    runsCompleted: 0,
    smokesStarted: 0,
    imports: 0,
    manualReviews: 0,
    busyRejects: 0,
  };

  const rag = options.rag ?? createHostService({
    ...options,
    home,
    projectRoot,
    hub: {
      get size() {
        return hub.size;
      },
      setActiveRunId: (resolver) => hub.setActiveRunId(resolver),
      attach: (req, res) => hub.attach(req, res),
      closeAll: () => hub.closeAll(),
      broadcast: (event, data) => {
        const payload = event === 'run-start'
          ? { ...data, provenance: 'live' }
          : data;
        if (event === 'run-complete') {
          counters.runsCompleted += 1;
          hub.broadcast(event, payload);
          if (payload?.status === 'cancelled') {
            hub.broadcast('run-cancelled', {
              runId: payload.runId,
              status: payload.status,
              progress: payload.progress ?? null,
            });
          }
          return;
        }
        hub.broadcast(event, payload);
      },
    },
  });

  let agent = {
    state: 'starting',
    sessionId: null,
    provider: options.provider ?? 'ollama',
    model: options.model ?? 'qwen3.5:4b',
    busy: false,
    turn: null,
    error: null,
  };

  const smoke = options.smoke ?? new SmokeManager({
    pipeline: options.pipeline ?? rag.pipeline,
    loadQuestions: options.loadQuestions ?? rag.loadQuestions,
    store: rag.store,
    inspectIndexes: options.inspectIndexes ?? rag.inspectIndexes,
    inspectOllama: options.inspectOllama ?? rag.inspectOllama,
    now,
    emit: (event, data) => hub.broadcast(event, data),
  });

  let statusCache = { at: 0, value: null };
  const STATUS_CACHE_MS = 1500;

  function invalidateStatus() {
    statusCache = { at: 0, value: null };
  }

  function agentStatus() {
    return { ...agent };
  }

  function setAgentStatus(patch) {
    agent = { ...agent, ...patch };
    hub.broadcast('agent-state', agentStatus());
    return agentStatus();
  }

  async function collectLiveRuns() {
    const runs = {};
    const manager = rag.runManager;
    if (manager) {
      for (const run of manager.runs.values()) {
        if (!run.finalized) continue;
        const key = scenarioKey(run.scenario);
        if (!key) continue;
        if (isNewer(run, runs[key])) runs[key] = runToRunsEntry(run, run.scenario);
      }
      const active = manager.activeRun;
      if (active) {
        const key = scenarioKey(active.scenario);
        if (key) runs[key] = runToRunsEntry(active, active.scenario);
      }
    }
    // A restarted process still has privacy-safe summaries; they are live
    // provenance (no imported aggregate mixing) and detail is unavailable.
    let summaries = [];
    try {
      summaries = await rag.store.listRunSummaries();
    } catch (_) {
      summaries = [];
    }
    for (const summary of summaries) {
      const key = scenarioKey(summary.scenario);
      if (!key) continue;
      if (isNewer(summary, runs[key])) {
        runs[key] = {
          ...runToRunsEntry(summary, summary.scenario),
          provenance: 'live-restored',
        };
      }
    }
    const active = manager?.activeRun ?? null;
    return {
      runs,
      hasLive: Boolean(active) || Object.keys(runs).length > 0,
      active: active
        ? {
          runId: active.runId,
          scenario: active.scenario,
          status: active.status,
          progress: active.progress,
        }
        : null,
    };
  }

  async function status() {
    const current = Date.now();
    if (statusCache.value && current - statusCache.at < STATUS_CACHE_MS) return statusCache.value;
    const base = await rag.status();
    const importState = importer.state;
    const value = {
      ...base,
      app: 'dsh-day28-minimal-gateway',
      port,
      host,
      dshHome: home,
      agent: agentStatus(),
      import: importState,
      scenarios: {
        available: ['local-control', 'local-traps', 'cloud', 'context-variants'],
        counts: {
          'local-control': CONTROL_COUNT,
          'local-traps': TRAP_COUNT,
          cloud: CONTROL_COUNT + TRAP_COUNT,
          'context-variants': CONTROL_COUNT * CONTEXT_STRATEGIES.length,
        },
      },
      cloud: {
        ...base.cloud,
        overlay: options.cloudOverlay === true,
        liveAvailable: base.cloud?.permitted === true
          && rag?.pipeline?.generators?.cloud?.available === true,
        importedBaseline: {
          present: importState.imported === true,
          provenance: importState.provenance,
          importedAt: importState.importedAt,
          note: 'imported Day 28 cloud rows are historical, not a live cloud run',
        },
      },
      gateway: {
        plugin: '@ilyalivingstone/dsh-day28-minimal-gateway',
        features: ['agent-lane', 'rag-pipeline', 'sse', 'import', 'server-render', 'table-model'],
      },
    };
    statusCache = { at: current, value };
    return value;
  }

  async function health() {
    const current = await status();
    return {
      ok: true,
      state: agent.state === 'starting' ? 'starting' : 'ready',
      agent: agentStatus(),
      rag: {
        java: current.java,
        indexes: current.indexes,
        ollama: current.ollama,
        model: current.ollama?.model ?? null,
      },
      import: current.import,
      port,
      host,
      dshHome: home,
      cloud: { permitted: current.cloud?.permitted === true },
      uptimeMs: Math.max(0, Date.now() - Date.parse(counters.startedAt)),
    };
  }

  async function metrics() {
    const importState = importer.state;
    return {
      ok: true,
      schemaVersion: 1,
      startedAt: counters.startedAt,
      uptimeMs: Math.max(0, Date.now() - Date.parse(counters.startedAt)),
      port,
      host,
      agent: agentStatus(),
      runs: {
        started: counters.runsStarted,
        completed: counters.runsCompleted,
        active: rag.runManager?.activeRun?.runId ?? null,
      },
      smokes: {
        started: counters.smokesStarted,
        active: smoke.activeId,
      },
      imports: counters.imports,
      manualReviews: counters.manualReviews,
      busyRejects: counters.busyRejects,
      import: importState,
      sseClients: hub.size,
    };
  }

  return {
    home,
    projectRoot,
    port,
    host,
    rag,
    importer,
    manualStore,
    smoke,
    hub,
    counters,
    setAgentStatus,
    agentStatus,
    collectLiveRuns,

    async initialize() {
      const imported = await importer.importNow({});
      if (imported.imported) counters.imports += 1;
      invalidateStatus();
      return imported;
    },

    async warmupNow() {
      return rag.warmupNow();
    },

    async status() {
      return status();
    },

    async health() {
      return health();
    },

    async metrics() {
      return metrics();
    },

    async scenarios() {
      const current = await status();
      return {
        ok: true,
        schemaVersion: 1,
        scenarios: [
          {
            id: 'local-control',
            label: 'local control',
            total: CONTROL_COUNT,
            mode: 'local',
            available: current.ollama?.modelPresent === true,
            reason: current.ollama?.modelPresent === true ? null : 'модель qwen3.5:4b недоступна',
          },
          {
            id: 'local-traps',
            label: 'local traps',
            total: TRAP_COUNT,
            mode: 'local',
            available: current.ollama?.modelPresent === true,
            reason: current.ollama?.modelPresent === true ? null : 'модель qwen3.5:4b недоступна',
          },
          {
            id: 'cloud',
            label: 'cloud baseline (gated)',
            total: CONTROL_COUNT + TRAP_COUNT,
            mode: 'cloud',
            available: current.cloud?.permitted === true && current.cloud?.liveAvailable === true,
            reason: current.cloud?.permitted !== true
              ? 'требуется DAY28_ALLOW_CLOUD=1'
              : (current.cloud?.liveAvailable === true
                ? null
                : 'cloud overlay/credentials не подключены'),
          },
          {
            id: 'context-variants',
            label: 'context variants',
            total: CONTROL_COUNT * CONTEXT_STRATEGIES.length,
            mode: 'local',
            available: current.ollama?.modelPresent === true,
            reason: current.ollama?.modelPresent === true ? null : 'модель qwen3.5:4b недоступна',
          },
        ],
        cloud: current.cloud,
        importedBaseline: current.import,
      };
    },

    async results({ view = 'auto' } = {}) {
      if (!['auto', 'imported', 'live'].includes(view)) {
        throw new ApiError(400, 'config_invalid', `неизвестный view: ${String(view)}`);
      }
      const live = await collectLiveRuns();
      const manualReviews = await manualStore.list();
      return buildResultsModel({
        view,
        imported: importer.store,
        live,
        manualReviews,
        generatedAt: now(),
      });
    },

    async getConfig() {
      return rag.getConfig();
    },

    async saveConfig(patch) {
      const result = await rag.saveConfig(patch);
      invalidateStatus();
      return result;
    },

    async getQuestions() {
      return rag.getQuestions();
    },

    async startRun(body) {
      if (smoke.activeId) {
        throw new ApiError(409, 'smoke_active', 'уже идёт smoke; дождитесь завершения');
      }
      const result = await rag.startRun(body);
      counters.runsStarted += 1;
      invalidateStatus();
      return { ...result, provenance: 'live' };
    },

    async listRuns() {
      return rag.listRuns();
    },

    async getRun(runId) {
      return rag.getRun(runId);
    },

    async getRunItem(runId, itemId) {
      return rag.getRunItem(runId, itemId);
    },

    async cancelRun(runId) {
      return rag.cancelRun(runId);
    },

    async clear({ all = false } = {}) {
      const cleared = await rag.clear();
      invalidateStatus();
      let imported = 'preserved';
      if (all === true) {
        await importer.clearImported();
        await manualStore.clearAll?.();
        imported = 'cleared';
      }
      return { cleared, imported };
    },

    async importNow({ force = false } = {}) {
      const result = await importer.importNow({ force });
      if (result.imported) counters.imports += 1;
      invalidateStatus();
      hub.broadcast('import', {
        importId: importer.state.importId,
        provenance: importer.state.provenance,
        counts: importer.state.counts,
        importedAt: importer.state.importedAt,
        state: importer.state.state,
      });
      return {
        ok: true,
        schemaVersion: 1,
        import: importer.state,
        reused: result.reused === true,
      };
    },

    async manualReview({ runId, itemId, verdict, score = null } = {}) {
      let snapshot;
      try {
        snapshot = await rag.getRun(runId);
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(404, 'run_not_found', `run ${runId} не найден`);
      }
      const item = (snapshot.items ?? []).find((entry) => entry.itemId === itemId);
      if (!item) throw new ApiError(404, 'not_found', `элемент ${itemId} не найден в run`);
      let entry;
      try {
        entry = await manualStore.apply({ runId, itemId, verdict, score });
      } catch (error) {
        throw new ApiError(400, 'config_invalid', error.message);
      }
      counters.manualReviews += 1;
      hub.broadcast('manual-review', { runId, itemId, verdict: entry.verdict, score: entry.score });
      return {
        ok: true,
        schemaVersion: 1,
        runId,
        itemId,
        verdict: entry.verdict,
        score: entry.score,
        updatedAt: entry.updatedAt,
      };
    },

    async askRag(body) {
      if (smoke.activeId) {
        throw new ApiError(409, 'smoke_active', 'уже идёт smoke; дождитесь завершения');
      }
      return rag.askRag(body ?? {});
    },

    async startSmoke(body) {
      if (rag.runManager?.activeRun) {
        throw new ApiError(409, 'run_active', 'уже идёт run; дождитесь завершения или отмените его');
      }
      const result = await smoke.start(body);
      counters.smokesStarted += 1;
      invalidateStatus();
      return { ok: true, schemaVersion: 1, ...result };
    },

    async getSmoke(smokeId) {
      return smoke.get(smokeId);
    },

    async getSmokeDetail(smokeId) {
      return smoke.detail(smokeId);
    },

    async cancelSmoke() {
      return { ok: true, schemaVersion: 1, ...(await smoke.cancel()) };
    },

    attachEvents(req, res) {
      hub.attach(req, res);
    },

    async shutdown() {
      await smoke.shutdown();
      await rag.shutdown();
      hub.closeAll();
    },
  };
}
