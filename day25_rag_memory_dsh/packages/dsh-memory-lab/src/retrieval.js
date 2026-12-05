import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';

import { RetrievalError } from './errors.js';
import { INDEX_IDS } from './state.js';

export const READY_PREFIX = 'MEMORY_SERVICE_READY ';
export const EXPECTED_SCORE_SEMANTICS = 'lucene-cosine';
export const START_TIMEOUT_MS = 120_000;
export const CONTEXT_TIMEOUT_MS = 60_000;
export const COMPARE_TIMEOUT_MS = 60_000;
export const SEARCH_TIMEOUT_MS = 30_000;
export const TOKEN_HEADER = 'X-Memory-Token';
const KILL_GRACE_MS = 3_000;

function quoteArg(value) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

/**
 * Build the `-Dexec.args` string for one warm Java service. The token is
 * generated per process and never logged or persisted; index ids are resolved
 * by the Java side from `MEMORY_INDEX_DIR_S1/_S2`, which the client exports.
 */
export function buildExecArgs({ indexes, token }) {
  const args = ['serve'];
  for (const index of indexes) {
    args.push('--index', index);
  }
  args.push('--port', '0', '--token', token);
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

function errorFromPayload(payload, operation, status) {
  const code = typeof payload?.error_code === 'string'
    ? payload.error_code
    : (typeof payload?.error?.code === 'string'
      ? payload.error.code
      : (typeof payload?.code === 'string' ? payload.code : 'service_error'));
  const message = typeof payload?.error?.message === 'string'
    ? payload.error.message
    : (typeof payload?.message === 'string'
      ? payload.message
      : (typeof payload?.error === 'string' ? payload.error : `${operation}: HTTP ${status}`));
  return new RetrievalError(code, message);
}

/**
 * One warm Java retrieval process per open-index set. The token is generated
 * per process; every POST carries it in `X-Memory-Token`. `/context` returns
 * chunk text (loopback+token only) and is never logged; `/compare` is the
 * text-free raw/restored shadow comparison owned by the Host.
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
    this.contextTimeoutMs = options.contextTimeoutMs ?? CONTEXT_TIMEOUT_MS;
    this.compareTimeoutMs = options.compareTimeoutMs ?? COMPARE_TIMEOUT_MS;
    this.searchTimeoutMs = options.searchTimeoutMs ?? SEARCH_TIMEOUT_MS;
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
      MEMORY_INDEX_DIR_S1: this.indexDirs.s1,
      MEMORY_INDEX_DIR_S2: this.indexDirs.s2,
    };
    if (this.modelPath) env.EMBEDDING_MODEL_PATH = this.modelPath;
    const execArgs = buildExecArgs({ indexes: ids, token });
    const mvn = process.platform === 'win32' ? 'mvn.cmd' : 'mvn';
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

  async request(pathName, request, timeoutMs) {
    const service = this.active;
    if (!service || service.child.exitCode !== null) {
      throw new RetrievalError('service_error', 'retrieval service не запущен');
    }
    const operation = pathName.slice(1);
    let response;
    try {
      response = await fetch(`http://127.0.0.1:${service.port}${pathName}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [TOKEN_HEADER.toLowerCase()]: service.token,
        },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new RetrievalError('service_error', `превышено время ожидания ${operation}`);
      }
      throw new RetrievalError(
        'service_error',
        `${operation}: ${error?.code ?? error?.name ?? 'network'}`,
      );
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch (_) {
      throw new RetrievalError('service_error', `${operation}: HTTP ${response.status}, не JSON`);
    }
    if (!response.ok || payload?.ok !== true) {
      throw errorFromPayload(payload, operation, response.status);
    }
    if (payload.schema_version !== 1) {
      throw new RetrievalError('service_error', `${operation}: неизвестная schema_version`);
    }
    return payload;
  }

  /** `/context` is the only route that returns chunk text. */
  async context(request) {
    const payload = await this.request('/context', request, this.contextTimeoutMs);
    if (!Array.isArray(payload.hits)) {
      throw new RetrievalError('service_error', 'context: ответ без hits');
    }
    return payload;
  }

  /** `/compare` is the text-free raw/restored shadow route. */
  async compare(request) {
    const payload = await this.request('/compare', request, this.compareTimeoutMs);
    if (!payload?.raw || !payload?.restored
        || !Array.isArray(payload.raw.hits)
        || !Array.isArray(payload.restored.hits)) {
      throw new RetrievalError('service_error', 'compare: ответ без raw/restored hits');
    }
    return payload;
  }

  /** `/search` is the text-free diagnostic route. */
  async search(request) {
    const payload = await this.request('/search', request, this.searchTimeoutMs);
    if (!Array.isArray(payload.hits)) {
      throw new RetrievalError('service_error', 'search: ответ без hits');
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
