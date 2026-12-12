/**
 * Full scenario runner: all 20 frozen requests in one mode.
 *
 * A run is one active heavy operation. Records are privacy-safe: ids, routes,
 * validator values, metrics and hashes; never question/answer/context text.
 */
import { RoutingError } from './router.js';

export const SCENARIOS = Object.freeze(['local-only', 'cloud-only', 'hybrid', 'offline']);

function internalErrorRecord({ frozen, mode, error }) {
  return {
    id: frozen.id,
    category: frozen.category,
    mode,
    route: 'none',
    reason: 'internal_error',
    degraded: false,
    privacy: { private: Boolean(frozen.private), source: 'unknown', rules: [] },
    validator: null,
    validator_source: null,
    attempts: [],
    metrics: {
      cloud_egress_bytes: 0,
      cloud_ingress_bytes: 0,
      device_retained_bytes: 0,
      cloud_cost_usd: 0,
      total_cost_usd: 0,
      answer_sha256: null,
      answer_chars: 0,
    },
    cloud_egress_bytes: 0,
    cloud_ingress_bytes: 0,
    device_retained_bytes: 0,
    cloud_cost_usd: 0,
    total_cost_usd: 0,
    answer_sha256: null,
    answer_chars: 0,
    context_truncated_for_local: false,
    context_sha256: frozen.context_sha256 ?? null,
    context_original_chars: null,
    context_kept_chars: null,
    finish_reason_source: null,
    prompt_estimate_tokens: null,
    threshold: null,
    fallback: false,
    privacy_blocks: 0,
    local_attempts: 0,
    cloud_attempts: 0,
    cloud_attempted: false,
    cancelled: false,
    error: { code: 'internal_error', message: error.message, http_status: 500 },
    finished_at: new Date().toISOString(),
  };
}

export function createScenarioRunner({ config, router, store }) {
  const allowedThresholds = new Set(config.routing.validator.ablation.thresholds);
  const defaultThreshold = config.routing.validator.default_threshold;

  async function execute(run) {
    try {
      for (const frozen of config.requests.requests) {
        if (run.cancelRequested) break;
        store.updateProgress(run, { current: frozen.id });
        const context = config.readContext(frozen);
        const request = {
          id: frozen.id,
          mode: run.mode,
          question: frozen.question,
          context,
          history: [],
          private: frozen.private === true,
          metadata: {
            ...frozen,
            private: frozen.private === true,
          },
        };
        let result;
        try {
          result = await router.route(request, {
            signal: run.abortController.signal,
            threshold: run.threshold,
          });
        } catch (error) {
          run.errors.push({
            request_id: frozen.id,
            code: error.code ?? 'internal_error',
            message: error.message,
          });
          run.records.push(internalErrorRecord({ frozen, mode: run.mode, error }));
          store.updateProgress(run, { completed: run.records.length });
          continue;
        }
        run.records.push(result.record);
        if (result.record.cancelled) run.cancelled = true;
        store.updateProgress(run, { completed: run.records.length });
        if (run.cancelRequested || run.cancelled) break;
      }
      const cancelled = run.cancelRequested || run.cancelled;
      const complete = run.records.length === config.requests.requests.length;
      const status = cancelled ? 'cancelled' : complete ? 'completed' : 'incomplete';
      store.finishRun(run, status, { cancelled });
    } catch (error) {
      run.errors.push({ request_id: null, code: 'run_failed', message: error.message });
      store.finishRun(run, 'failed', { cancelled: run.cancelRequested });
    }
  }

  function start({ scenario, threshold } = {}) {
    if (!SCENARIOS.includes(scenario)) {
      throw new RoutingError('invalid_request', `scenario must be one of ${SCENARIOS.join(', ')}`, 400);
    }
    const chosenThreshold = threshold ?? defaultThreshold;
    if (!allowedThresholds.has(chosenThreshold)) {
      throw new RoutingError(
        'invalid_request',
        `threshold must be one of the frozen ablation points: ${[...allowedThresholds].join(', ')}`,
        400,
      );
    }
    const run = store.createRun({
      scenario,
      mode: scenario,
      threshold: chosenThreshold,
      offline: scenario === 'offline' || router.providers.envOffline,
    });
    store.beginRun(run); // throws BusyError before any work starts
    void execute(run);
    return run;
  }

  function cancel(run) {
    if (!run) throw new RoutingError('invalid_request', 'run not found', 404);
    if (run.status !== 'running') return run;
    // Contract: cancel stops the scenario after the current call. The in-flight
    // provider request is allowed to finish (chat Stop aborts immediately).
    run.cancelRequested = true;
    store.updateProgress(run);
    return run;
  }

  return { start, cancel, execute };
}

export function proofFields(run) {
  const records = run.records;
  return {
    run_id: run.id,
    scenario: run.scenario,
    started_at: run.started_at,
    finished_at: run.finished_at,
    offline: run.offline,
    cloud_attempts: records.reduce((sum, record) => sum + (record.cloud_attempts ?? 0), 0),
    cloud_egress_bytes: records.reduce((sum, record) => sum + (record.cloud_egress_bytes ?? 0), 0),
    cloud_cost_usd: records.reduce((sum, record) => sum + (record.cloud_cost_usd ?? 0), 0),
    completed_local: records.filter((record) => record.route === 'local').length,
    completed_cloud: records.filter((record) => record.route === 'cloud').length,
    errors: records.filter((record) => record.error).length,
    records: records.length,
  };
}
