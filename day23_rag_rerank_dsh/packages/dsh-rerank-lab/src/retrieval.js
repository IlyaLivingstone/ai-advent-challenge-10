import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { RetrievalError } from './errors.js';
import { INDEX_IDS } from './state.js';

export const READY_PREFIX = 'RERANK_SERVICE_READY ';
export const EXPECTED_SCORE_SEMANTICS = 'lucene-cosine';
export const START_TIMEOUT_MS = 120_000;
export const BATCH_TIMEOUT_MS = 180_000;
const KILL_GRACE_MS = 3_000;

function quoteArg(value) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

export function buildExecArgs({ indexes, token, modelPath }) {
  const args = ['serve'];
  for (const index of indexes) {
    args.push('--index', index);
  }
  args.push('--port', '0', '--token', token);
  if (modelPath) {
    args.push('--embedding-model', modelPath);
  }
  return args.map(quoteArg).join(' ');
}

function killChild(child, signal) {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill(signal);
  } catch (_) {
    // already gone
  }
}

function stopChild(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      killChild(child, 'SIGKILL');
      finish();
    }, KILL_GRACE_MS);
    child.once('close', finish);
    killChild(child, 'SIGTERM');
  });
}

/**
 * One warm Java retrieval process per sorted open-index set. The token is
 * generated per process and never logged or persisted; every request carries
 * it in `X-Rerank-Token`.
 */
export class RetrievalClient {
  constructor(options = {}) {
    if (typeof options.runnerHome !== 'string' || options.runnerHome.length === 0) {
      throw new Error('RetrievalClient: runnerHome обязателен');
    }
    this.runnerHome = options.runnerHome;
    this.indexDirs = options.indexDirs ?? {};
    this.modelPath = options.modelPath ?? null;
    this.spawnProcess = options.spawnProcess ?? nodeSpawn;
    this.startTimeoutMs = options.startTimeoutMs ?? START_TIMEOUT_MS;
    this.batchTimeoutMs = options.batchTimeoutMs ?? BATCH_TIMEOUT_MS;
    this.active = null;
    this.startQueue = Promise.resolve();
    this.stopped = false;
  }

  describe() {
    if (!this.active) return null;
    return {
      indexes: [...this.active.indexes],
      startedAt: this.active.startedAt,
      details: this.active.details.map((entry) => ({ ...entry })),
      scoreSemantics: this.active.scoreSemantics,
    };
  }

  async ensure(indexes) {
    if (this.stopped) {
      throw new RetrievalError('service_error', 'retrieval service остановлен');
    }
    const ids = [...new Set(indexes)].sort((a, b) => INDEX_IDS.indexOf(a) - INDEX_IDS.indexOf(b));
    for (const id of ids) {
      if (!INDEX_IDS.includes(id)) {
        throw new RetrievalError('service_error', `неизвестный индекс ${id}`);
      }
    }
    // A warm service opened with a superset (for example both indexes) can
    // serve a subset request without restarting and reloading bge-m3.
    const covers = (service) => Boolean(
      service
      && service.child.exitCode === null
      && ids.every((id) => service.indexes.includes(id)),
    );
    if (covers(this.active)) {
      return this.describe();
    }
    const task = this.startQueue.then(async () => {
      if (this.stopped) {
        throw new RetrievalError('service_error', 'retrieval service остановлен');
      }
      if (covers(this.active)) {
        return this.describe();
      }
      await this.stop();
      const service = await this.start(ids);
      if (this.stopped) {
        await stopChild(service.child);
        throw new RetrievalError('service_error', 'retrieval service остановлен');
      }
      this.active = service;
      return this.describe();
    });
    this.startQueue = task.catch(() => {});
    return task;
  }

  async start(ids) {
    const token = randomBytes(24).toString('hex');
    const env = {
      ...process.env,
      RERANK_INDEX_DIR_S1: this.indexDirs.s1,
      RERANK_INDEX_DIR_S2: this.indexDirs.s2,
    };
    if (this.modelPath) env.EMBEDDING_MODEL_PATH = this.modelPath;
    const execArgs = buildExecArgs({ indexes: ids, token, modelPath: this.modelPath });
    const mvn = process.platform === 'win32' ? 'mvn.cmd' : 'mvn';
    // A local Maven cache next to the runner keeps the first launch offline;
    // without one Maven falls back to its normal repository resolution.
    const localRepo = path.join(this.runnerHome, '.m2-local');
    const repoArgs = existsSync(localRepo)
      ? [`-Dmaven.repo.local=${localRepo}`]
      : [];
    const child = this.spawnProcess(
      mvn,
      ['-q', '-DskipTests', ...repoArgs, 'compile', 'exec:java', `-Dexec.args=${execArgs}`],
      { cwd: this.runnerHome, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    return await new Promise((resolve, reject) => {
      let stderr = '';
      let settled = false;
      const lines = createInterface({ input: child.stdout });
      const timer = setTimeout(() => {
        fail(new Error(`Java service не стартовал за ${this.startTimeoutMs / 1000} с`));
      }, this.startTimeoutMs);

      const fail = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        lines.close();
        killChild(child, 'SIGTERM');
        reject(new RetrievalError('service_error', error.message));
      };

      lines.on('line', (line) => {
        if (!line.startsWith(READY_PREFIX)) return;
        try {
          const payload = JSON.parse(line.slice(READY_PREFIX.length));
          const port = Number(payload.port);
          if (!Number.isInteger(port) || port < 1 || port > 65_535) {
            throw new Error(`неверный port в ready-line: ${payload.port}`);
          }
          if (payload.score_semantics !== EXPECTED_SCORE_SEMANTICS) {
            throw new Error(
              `score_semantics=${String(payload.score_semantics)}, ожидается ${EXPECTED_SCORE_SEMANTICS}`,
            );
          }
          const details = Array.isArray(payload.indexes) ? payload.indexes : [];
          const opened = new Set(details.map((entry) => entry?.id));
          for (const id of ids) {
            if (!opened.has(id)) {
              throw new Error(`ready-line не содержит индекс ${id}`);
            }
          }
          settled = true;
          clearTimeout(timer);
          resolve({
            child,
            token,
            port,
            indexes: ids,
            startedAt: new Date().toISOString(),
            details,
            scoreSemantics: payload.score_semantics,
          });
        } catch (error) {
          fail(new Error(`не удалось разобрать ready-line: ${error.message}`));
        }
      });

      child.stderr.on('data', (chunk) => {
        stderr = `${stderr}${chunk.toString()}`.slice(-8000);
      });
      child.on('error', (error) => {
        fail(new Error(`не удалось запустить Java service: ${error.message}`));
      });
      child.on('close', (code, signal) => {
        if (this.active?.child === child) this.active = null;
        if (!settled) {
          fail(new Error(
            `Java service завершился до готовности (code=${code}, signal=${signal})`
              + (stderr.trim() ? `\n${stderr.trim().slice(-2000)}` : ''),
          ));
        }
      });
    });
  }

  async request(pathName, request, options = {}) {
    const service = this.active;
    if (!service || service.child.exitCode !== null) {
      throw new RetrievalError('service_error', 'retrieval service не запущен');
    }
    const operation = pathName.slice(1);
    const timeout = AbortSignal.timeout(this.batchTimeoutMs);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;
    let response;
    try {
      response = await fetch(`http://127.0.0.1:${service.port}${pathName}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-rerank-token': service.token,
        },
        body: JSON.stringify(request),
        signal,
      });
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new RetrievalError('service_error', 'превышено время ожидания ${operation}');
      }
      throw new RetrievalError('service_error', `${operation}: ${error?.code ?? error?.name ?? 'network'}`);
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch (_) {
      throw new RetrievalError('service_error', `${operation}: HTTP ${response.status}, не JSON`);
    }
    if (!response.ok || payload?.ok !== true) {
      // Java returns {ok:false, error:{code,message}, error_code, message};
      // accept both that shape and a flat {code,error} host-style shape.
      const code = typeof payload?.error_code === 'string'
        ? payload.error_code
        : (typeof payload?.error?.code === 'string'
          ? payload.error.code
          : (typeof payload?.code === 'string' ? payload.code : 'service_error'));
      const message = typeof payload?.error?.message === 'string'
        ? payload.error.message
        : (typeof payload?.message === 'string'
          ? payload.message
          : (typeof payload?.error === 'string' ? payload.error : `${operation}: HTTP ${response.status}`));
      throw new RetrievalError(code, message);
    }
    if (payload.schema_version !== 1) {
      throw new RetrievalError('service_error', `${operation}: неизвестная schema_version`);
    }
    return payload;
  }

  async batch(request, options = {}) {
    const payload = await this.request('/batch', request, options);
    if (!Array.isArray(payload.items) || !Array.isArray(payload.aggregates)) {
      throw new RetrievalError('service_error', 'batch: ответ без items/aggregates');
    }
    return payload;
  }

  /** Manual-chat retrieval. Text is returned only by this token-protected route. */
  async context(request, options = {}) {
    const payload = await this.request('/context', request, options);
    if (!Array.isArray(payload.hits) || typeof payload.variant !== 'string') {
      throw new RetrievalError('service_error', 'context: ответ без hits/variant');
    }
    return payload;
  }

  async stop() {
    const service = this.active;
    this.active = null;
    if (!service) return;
    await stopChild(service.child);
  }

  /** Synchronous best-effort kill for process `exit` handlers. */
  killSync() {
    this.stopped = true;
    const service = this.active;
    this.active = null;
    if (service) killChild(service.child, 'SIGTERM');
  }

  async shutdown() {
    this.stopped = true;
    await this.stop();
  }
}
