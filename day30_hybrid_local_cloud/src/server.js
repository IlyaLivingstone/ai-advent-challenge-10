/**
 * Day 30 gateway: loopback HTTP + SSE.
 *
 * The browser talks only to this process. The DeepSeek key lives only in the
 * gateway environment; there is no browser-side cloud client and no proxy route
 * that forwards provider headers. Static UI is served from src/static.
 */
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { APP_ROOT, loadConfig } from './config.js';
import { createProviders } from './providers.js';
import { createRouter, MODES, RoutingError } from './router.js';
import { createStore, BusyError } from './store.js';
import { computeAblation, aggregateRecords } from './metrics.js';
import { createScenarioRunner, SCENARIOS, proofFields } from './scenarios.js';
import { rawRunDocument, recordsToCsv } from './export.js';
import { sanitizeErrorMessage } from './text.js';

const STATIC_DIR = fileURLToPath(new URL('./static/', import.meta.url));
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const CONTRACT_AMENDMENT = 'v1.1';

const STATIC_FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml' }],
]);

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, 'payload_too_large', 'request body exceeds 2 MiB');
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('body must be a JSON object');
    }
    return parsed;
  } catch (error) {
    throw new HttpError(400, 'invalid_request', `invalid JSON body: ${error.message}`);
  }
}

function sseStart(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'x-content-type-options': 'nosniff',
  });
  res.write(': day30 gateway stream\n\n');
}

function sseWrite(res, event, data) {
  if (res.writableEnded || res.destroyed) return false;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  return true;
}

function runPathMatch(pathname) {
  const match = pathname.match(/^\/api\/runs\/([^/]+)(?:\/(events|cancel|results|ablation|export))?$/u);
  if (!match) return null;
  return { id: decodeURIComponent(match[1]), action: match[2] ?? null };
}

function validateChatBody(body) {
  const text = typeof body.text === 'string' ? body.text : '';
  if (text.trim().length === 0) {
    throw new HttpError(400, 'invalid_request', 'text is required');
  }
  const mode = body.mode ?? 'hybrid';
  if (!MODES.includes(mode)) {
    throw new HttpError(400, 'invalid_request', `mode must be one of ${MODES.join(', ')}`);
  }
  if (body.private !== undefined && typeof body.private !== 'boolean') {
    throw new HttpError(400, 'invalid_request', 'private must be a boolean');
  }
  if (body.history !== undefined && !Array.isArray(body.history)) {
    throw new HttpError(400, 'invalid_request', 'history must be an array');
  }
  const history = (body.history ?? []).map((turn) => ({
    role: turn?.role,
    content: typeof turn?.content === 'string' ? turn.content : '',
  }));
  return {
    mode,
    question: text,
    context: typeof body.context === 'string' ? body.context : null,
    private: body.private === true,
    history,
  };
}

export function createGateway(options = {}) {
  const config = options.config ?? loadConfig();
  const providers = options.providers ?? createProviders({ config });
  const store = options.store ?? createStore();
  const clock = options.clock ?? (() => new Date());
  const logger = options.logger ?? console;
  const router = createRouter({ config, providers, clock });
  const runner = createScenarioRunner({ config, router, store });
  let healthCache = { at: 0, value: null, promise: null };

  async function localHealth(force = false) {
    const now = Date.now();
    if (!force && healthCache.value && now - healthCache.at < 5000) return healthCache.value;
    if (!force && healthCache.promise) return healthCache.promise;
    const probe = Promise.resolve(providers.local.health())
      .catch((error) => ({ reachable: false, error: sanitizeErrorMessage(error.message) }))
      .then((value) => {
        healthCache = { at: Date.now(), value, promise: null };
        return value;
      });
    healthCache.promise = probe;
    return probe;
  }

  function cloudStatus() {
    if (providers.envOffline) {
      return {
        configured: false,
        available: false,
        reason: 'offline_env',
        message: 'offline mode hard-closes the cloud transport',
        model: config.routing.providers.cloud.model,
      };
    }
    return {
      configured: providers.cloudConfigured,
      available: providers.cloud.available,
      reason: providers.cloud.available ? null : providers.cloud.unavailable_reason,
      message: providers.cloud.available ? null : providers.cloud.unavailable_message,
      model: config.routing.providers.cloud.model,
      expected_returned_model: config.routing.providers.cloud.expected_returned_model,
      rates: providers.cloud.rates ?? {
        input_usd_per_1m: config.routing.providers.cloud.cost_usd_per_1m_input,
        output_usd_per_1m: config.routing.providers.cloud.cost_usd_per_1m_output,
      },
    };
  }

  function latestCompletedByScenario(scenario) {
    return store
      .listRuns()
      .filter((run) => run.scenario === scenario && run.status === 'completed')
      .sort((a, b) => String(b.finished_at ?? '').localeCompare(String(a.finished_at ?? '')))[0] ?? null;
  }

  function baselineRecordsFor(run) {
    if (run.scenario === 'cloud-only') return run.records;
    return latestCompletedByScenario('cloud-only')?.records ?? null;
  }

  function aggregateFor(run) {
    return aggregateRecords(run.records, {
      config,
      baselineRecords: baselineRecordsFor(run),
    });
  }

  function ablationFor(run) {
    if (run.scenario !== 'hybrid') {
      return {
        available: false,
        reason: 'not_hybrid',
        thresholds: config.routing.validator.ablation.thresholds,
      };
    }
    if (run.status !== 'completed') {
      return {
        available: false,
        reason: 'hybrid_run_incomplete',
        thresholds: config.routing.validator.ablation.thresholds,
      };
    }
    const cloudRun = latestCompletedByScenario('cloud-only');
    if (!cloudRun) {
      return {
        available: false,
        reason: 'cloud_only_run_missing',
        thresholds: config.routing.validator.ablation.thresholds,
      };
    }
    return computeAblation({
      hybridRecords: run.records,
      cloudOnlyRecords: cloudRun.records,
      config,
    });
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const pathname = url.pathname;

    if ((req.method === 'GET' || req.method === 'HEAD') && STATIC_FILES.has(pathname)) {
      const entry = STATIC_FILES.get(pathname);
      try {
        const file = await fs.readFile(path.join(STATIC_DIR, entry.file));
        const csp = entry.file.endsWith('.html')
          ? "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
          : null;
        res.writeHead(200, {
          'content-type': entry.type,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          ...(csp ? { 'content-security-policy': csp } : {}),
        });
        res.end(req.method === 'HEAD' ? undefined : file);
      } catch {
        sendJson(res, 404, { error: 'not_found', message: `missing static file ${entry.file}` });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && pathname === '/health') {
      const local = await localHealth(url.searchParams.get('refresh') === '1');
      sendJson(res, 200, {
        ok: true,
        service: 'day30-hybrid-local-cloud',
        contract: config.routing.contract_id,
        contract_amendment: CONTRACT_AMENDMENT,
        version: config.routing.version,
        now: clock().toISOString(),
        offline: Boolean(providers.envOffline),
        local: {
          model: providers.local.model,
          expected_digest: providers.local.expectedDigest,
          base_url: providers.local.baseUrl,
          ...local,
        },
        cloud: cloudStatus(),
        threshold: router.defaultThreshold,
        active_run: store.snapshot(store.getActiveRun()),
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/status') {
      const local = await localHealth();
      sendJson(res, 200, {
        service: 'day30-hybrid-local-cloud',
        contract: config.routing.contract_id,
        contract_amendment: CONTRACT_AMENDMENT,
        version: config.routing.version,
        offline: Boolean(providers.envOffline),
        modes: SCENARIOS,
        default_mode: config.routing.routing.chat_default_mode,
        mode_table: config.routing.routing.modes,
        threshold: router.defaultThreshold,
        ablation_thresholds: config.routing.validator.ablation.thresholds,
        privacy_detector: {
          enabled: true,
          rule_ids: config.routing.privacy.detector.rules.map((rule) => rule.id),
          precedence: config.routing.privacy.precedence,
        },
        counts: config.requests.counts,
        requests_total: config.requests.requests.length,
        providers: {
          local: {
            model: providers.local.model,
            expected_digest: providers.local.expectedDigest,
            base_url: providers.local.baseUrl,
            ...local,
          },
          cloud: cloudStatus(),
        },
        active_run: store.snapshot(store.getActiveRun()),
        latest_run: store.snapshot(store.getLatestCompletedRun()),
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/requests') {
      sendJson(res, 200, {
        dataset_id: config.requests.dataset_id,
        version: config.requests.version,
        counts: config.requests.counts,
        requests: config.publicRequests,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/results/latest') {
      const run = store.getLatestCompletedRun();
      if (!run) {
        sendJson(res, 404, { error: 'no_completed_runs', message: 'no completed run yet' });
        return;
      }
      const aggregate = aggregateFor(run);
      sendJson(res, 200, {
        run: store.snapshot(run),
        aggregate,
        baseline: aggregate.all_cloud_baseline,
        savings: aggregate.savings,
        proof: proofFields(run),
        n: run.records.length,
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/chat') {
      const body = await readJsonBody(req);
      const chat = validateChatBody(body);
      const release = store.acquireChat();
      try {
        const result = await router.route({ ...chat, id: undefined });
        sendJson(res, result.httpStatus, result.envelope);
      } finally {
        release();
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/chat/stream') {
      const body = await readJsonBody(req);
      const chat = validateChatBody(body);
      const release = store.acquireChat();
      let released = false;
      const releaseOnce = () => {
        if (!released) {
          released = true;
          release();
        }
      };
      const abortController = new AbortController();
      let closed = false;
      const onClose = () => {
        if (!res.writableEnded) {
          closed = true;
          abortController.abort();
        }
      };
      res.on('close', onClose);
      const heartbeat = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
      }, 15000);
      try {
        sseStart(res);
        let sawFinal = false;
        let sawError = false;
        let sawCancelled = false;
        const result = await router.route(
          { ...chat, id: undefined },
          {
            signal: abortController.signal,
            onEvent: (event, data) => {
              if (closed) return;
              if (event === 'final') sawFinal = true;
              if (event === 'error') sawError = true;
              if (event === 'cancelled') sawCancelled = true;
              sseWrite(res, event, data);
            },
          },
        );
        if (!closed) {
          if (result.cancelled && !sawCancelled) {
            sseWrite(res, 'cancelled', { id: result.envelope.id, reason: 'cancelled' });
          } else if (!sawFinal && !sawError) {
            sseWrite(res, 'final', result.envelope);
          }
        }
      } catch (error) {
        if (!closed) {
          const status = error instanceof RoutingError ? error.httpStatus : 500;
          sseWrite(res, 'error', {
            error: error.code ?? 'internal_error',
            message: sanitizeErrorMessage(error.message),
            status,
          });
        }
      } finally {
        clearInterval(heartbeat);
        releaseOnce();
        res.off('close', onClose);
        if (!res.writableEnded) res.end();
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/runs') {
      const body = await readJsonBody(req);
      const run = runner.start({ scenario: body.scenario, threshold: body.threshold });
      sendJson(res, 202, {
        run: store.snapshot(run),
        events_url: `/api/runs/${run.id}/events`,
        results_url: `/api/runs/${run.id}/results`,
        ablation_url: `/api/runs/${run.id}/ablation`,
        export_url: `/api/runs/${run.id}/export`,
      });
      return;
    }

    const runPath = runPathMatch(pathname);
    if (runPath) {
      const run = store.getRun(runPath.id);
      if (!run) {
        sendJson(res, 404, { error: 'run_not_found', message: `unknown run ${runPath.id}` });
        return;
      }
      if (req.method === 'GET' && runPath.action === null) {
        sendJson(res, 200, { run: store.snapshot(run) });
        return;
      }
      if (req.method === 'GET' && runPath.action === 'events') {
        sseStart(res);
        sseWrite(res, 'snapshot', store.snapshot(run));
        if (run.status !== 'running') {
          sseWrite(res, 'done', store.snapshot(run));
          res.end();
          return;
        }
        const onProgress = (snapshot) => sseWrite(res, 'progress', snapshot);
        const onDone = (snapshot) => {
          sseWrite(res, 'done', snapshot);
          cleanup();
          if (!res.writableEnded) res.end();
        };
        const heartbeat = setInterval(() => {
          if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
        }, 15000);
        const cleanup = () => {
          clearInterval(heartbeat);
          run.emitter.off('progress', onProgress);
          run.emitter.off('done', onDone);
          res.off('close', onCloseEvents);
        };
        const onCloseEvents = () => cleanup();
        res.on('close', onCloseEvents);
        run.emitter.on('progress', onProgress);
        run.emitter.on('done', onDone);
        return;
      }
      if (req.method === 'POST' && runPath.action === 'cancel') {
        runner.cancel(run);
        sendJson(res, 200, {
          run: store.snapshot(run),
          note: run.status === 'running'
            ? 'cancel requested after the current call'
            : 'run already finished',
        });
        return;
      }
      if (req.method === 'GET' && runPath.action === 'results') {
        const aggregate = aggregateFor(run);
        sendJson(res, 200, {
          run: store.snapshot(run),
          threshold: run.threshold,
          n: run.records.length,
          complete: run.records.length === config.requests.requests.length,
          privacy_holdout: config.requests.private_ids.length,
          records: run.records,
          aggregate,
          baseline: aggregate.all_cloud_baseline,
          savings: aggregate.savings,
        });
        return;
      }
      if (req.method === 'GET' && runPath.action === 'ablation') {
        sendJson(res, 200, ablationFor(run));
        return;
      }
      if (req.method === 'GET' && runPath.action === 'export') {
        const format = (url.searchParams.get('format') ?? 'json').toLowerCase();
        if (format === 'csv') {
          const csv = recordsToCsv(run.records);
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'cache-control': 'no-store',
            'content-disposition': `attachment; filename="day30-${run.id}.csv"`,
            'x-content-type-options': 'nosniff',
          });
          res.end(csv);
          return;
        }
        if (format !== 'json') {
          throw new HttpError(400, 'invalid_request', 'format must be json or csv');
        }
        const document = rawRunDocument(run, {
          aggregate: aggregateFor(run),
          ablation: run.scenario === 'hybrid' ? ablationFor(run) : null,
        });
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-disposition': `attachment; filename="day30-${run.id}.json"`,
          'x-content-type-options': 'nosniff',
        });
        res.end(JSON.stringify(document, null, 2));
        return;
      }
      sendJson(res, 405, { error: 'method_not_allowed', message: `${req.method} not allowed here` });
      return;
    }

    // t4 artifacts: saved live measurements for the panel, the report and the
    // demo video. These are read-only project files, not API endpoints and not
    // part of the frozen config API surface.
    if (req.method === 'GET' && pathname === '/saved-results.json') {
      try {
        const file = await fs.readFile(path.join(APP_ROOT, 'reports/day30-t4-summary.json'));
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end(file);
      } catch {
        sendJson(res, 404, {
          error: 'summary_missing',
          message: 'run `npm run report:build` to generate reports/day30-t4-summary.json',
        });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/report') {
      try {
        const file = await fs.readFile(path.join(APP_ROOT, 'docs/day30-report.md'));
        res.writeHead(200, {
          'content-type': 'text/markdown; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'content-disposition': 'inline; filename="day30-report.md"',
        });
        res.end(file);
      } catch {
        sendJson(res, 404, { error: 'report_missing', message: 'docs/day30-report.md is not available' });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/video') {
      const file = path.join(APP_ROOT, 'Demo30.mov');
      let stat;
      try {
        stat = await fs.stat(file);
      } catch {
        sendJson(res, 404, { error: 'video_missing', message: 'Demo30.mov is not available' });
        return;
      }
      const range = req.headers.range;
      const baseHeaders = {
        'content-type': 'video/quicktime',
        'cache-control': 'no-store',
        'accept-ranges': 'bytes',
        'x-content-type-options': 'nosniff',
      };
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/u.exec(range);
        if (!match) {
          sendJson(res, 416, { error: 'invalid_range', message: 'range must be bytes=start-end' });
          return;
        }
        const start = match[1] === '' ? 0 : Number(match[1]);
        const end = match[2] === '' ? stat.size - 1 : Math.min(Number(match[2]), stat.size - 1);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
          res.writeHead(416, { 'content-range': `bytes */${stat.size}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          ...baseHeaders,
          'content-range': `bytes ${start}-${end}/${stat.size}`,
          'content-length': end - start + 1,
        });
        createReadStream(file, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, { ...baseHeaders, 'content-length': stat.size });
      createReadStream(file).pipe(res);
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'not_found', message: `unknown API route ${pathname}` });
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      const status = error instanceof BusyError
        ? 409
        : error instanceof RoutingError
          ? error.httpStatus
          : error instanceof HttpError
            ? error.status
            : 500;
      const code = error.code ?? 'internal_error';
      if (status >= 500) {
        logger.error(`[day30] ${req.method} ${req.url} -> ${status} ${code}: ${sanitizeErrorMessage(error.message)}`);
      }
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      sendJson(res, status, {
        error: code,
        message: sanitizeErrorMessage(error.message),
      });
    });
  });

  function start({ port = config.routing.app.port, host = config.routing.app.bind } = {}) {
    return new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      server.once('error', onError);
      server.listen(port, host, () => {
        server.off('error', onError);
        const address = server.address();
        resolve({
          port: address.port,
          host: typeof address === 'object' && address ? address.address : host,
          url: `http://${host}:${address.port}`,
        });
      });
    });
  }

  function close() {
    return new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      server.close(finish);
      // SSE streams and keep-alive connections must not keep shutdown hanging.
      server.closeIdleConnections?.();
      const force = setTimeout(() => {
        server.closeAllConnections?.();
        finish();
      }, 750);
      force.unref?.();
    });
  }

  return {
    server,
    start,
    close,
    config,
    providers,
    store,
    router,
    runner,
    localHealth,
    cloudStatus,
    aggregateFor,
    ablationFor,
  };
}
