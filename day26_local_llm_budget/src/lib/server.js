import { spawn } from 'node:child_process';
import { BIN, CRITERIA } from './constants.js';
import { sleep, truncate } from './util.js';

/**
 * Ensure a local Ollama server on 127.0.0.1:11434.
 * - if it already answers, remember `serverPreexisting` and never stop it;
 * - otherwise start `ollama serve` ourselves and return the child for cleanup.
 */
export async function ensureServer({ client, timeoutMs = 30_000, log = () => {} } = {}) {
  const alreadyUp = await client
    .getVersion({ timeoutMs: 2_000 })
    .then(() => true)
    .catch(() => false);
  if (alreadyUp) {
    log('Ollama API already running; harness will not stop it');
    return { serverPreexisting: true, serverStartedByHarness: false, child: null };
  }

  const host = (() => {
    try {
      const url = new URL(client.baseUrl);
      return `${url.hostname}:${url.port || '11434'}`;
    } catch {
      return '127.0.0.1:11434';
    }
  })();

  log(`starting own Ollama server on ${host}`);
  const child = spawn(BIN.ollama, ['serve'], {
    env: { ...process.env, OLLAMA_HOST: host },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderrTail = '';
  let stdoutTail = '';
  child.stdout?.on('data', (chunk) => {
    stdoutTail = (stdoutTail + chunk.toString('utf8')).slice(-2_000);
  });
  child.stderr?.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2_000);
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`ollama serve exited early (code ${child.exitCode}): ${truncate(stderrTail, 200)}`);
    }
    const up = await client
      .getVersion({ timeoutMs: 2_000 })
      .then(() => true)
      .catch(() => false);
    if (up) {
      log('own Ollama server is ready');
      return { serverPreexisting: false, serverStartedByHarness: true, child };
    }
    await sleep(500);
  }

  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
  throw new Error(`ollama serve did not become ready in ${timeoutMs} ms: ${truncate(stderrTail, 200)}`);
}

function waitExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    const onExit = () => finish(true);
    child.once('exit', onExit);
  });
}

/** Stop only a server this harness started. A pre-existing server is untouched. */
export async function stopHarnessServer(child, { client, timeoutMs = 10_000, log = () => {} } = {}) {
  if (!child) return { stopped: false, portClosed: null };
  log('stopping own Ollama server');
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
  let exited = await waitExit(child, timeoutMs);
  if (!exited) {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
    exited = await waitExit(child, 5_000);
  }

  const deadline = Date.now() + 5_000;
  let portClosed = false;
  while (Date.now() < deadline) {
    const up = await client
      .getVersion({ timeoutMs: 1_000 })
      .then(() => true)
      .catch(() => false);
    if (!up) {
      portClosed = true;
      break;
    }
    await sleep(300);
  }
  return { stopped: exited, portClosed };
}

/** Port probe used by cleanup for :3080 / :3087 — GET only, nothing is sent. */
export async function isPortUp(port, { timeoutMs = 2_000, fetchImpl = globalThis.fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`http://127.0.0.1:${port}/`, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: '*/*' },
    });
    return { up: true, status: response.status };
  } catch {
    return { up: false, status: null };
  } finally {
    clearTimeout(timer);
  }
}

export const SERVER_TIMEOUT_MS = CRITERIA.requestTimeoutMs;
