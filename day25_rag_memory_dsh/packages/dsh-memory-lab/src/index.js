import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApiHandler, API_ROOT } from './api.js';
import { RetrievalClient } from './retrieval.js';
import { createHostService } from './service.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, '../../..');

function resolvePath(value, base) {
  if (typeof value !== 'string' || value.length === 0) return null;
  return path.isAbsolute(value) ? value : path.resolve(base, value);
}

function envPath(name, fallback) {
  return resolvePath(process.env[name], PROJECT_ROOT) ?? fallback;
}

/** Host services this plugin needs before apply(). */
export const inject = ['webServer', 'llm'];

/**
 * Memory Lab host half: config store, loopback API, one warm Java retrieval
 * process, standalone-question restore, per-session task memory, run manager
 * and the privacy-safe summary store. It never generates a chat answer.
 */
export function apply(ctx) {
  const home = resolvePath(process.env.DSH_HOME, PROJECT_ROOT)
    ?? path.join(PROJECT_ROOT, '.dsh-home');
  const scenarioFiles = {
    a: envPath('MEMORY_SCENARIO_A_FILE', path.join(PROJECT_ROOT, 'datasets', 'scenario-a.json')),
    b: envPath('MEMORY_SCENARIO_B_FILE', path.join(PROJECT_ROOT, 'datasets', 'scenario-b.json')),
  };
  const indexDirs = {
    s1: envPath('MEMORY_INDEX_DIR_S1', path.join(PROJECT_ROOT, 'data', 'index-s1')),
    s2: envPath('MEMORY_INDEX_DIR_S2', path.join(PROJECT_ROOT, 'data', 'index-s2')),
  };
  const modelPath = resolvePath(process.env.EMBEDDING_MODEL_PATH, PROJECT_ROOT);
  const allowLiveLlm = process.env.MEMORY_ALLOW_LIVE_LLM === '1';

  const retrieval = new RetrievalClient({
    runnerHome: envPath('MEMORY_RUNNER_HOME', path.join(PROJECT_ROOT, 'runner')),
    indexDirs,
    modelPath,
  });
  const service = createHostService({
    home,
    projectRoot: PROJECT_ROOT,
    scenarioFiles,
    indexDirs,
    modelPath,
    allowLiveLlm,
    retrieval,
    llm: ctx.llm,
    llmProvider: process.env.MEMORY_LLM_PROVIDER,
    llmModel: process.env.MEMORY_LLM_MODEL,
  });
  const handler = createApiHandler(service);

  // Start the JVM/Lucene/bge-m3 warm-up immediately; do not block Web boot.
  void service.warmupNow();

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_ROOT,
    handler,
  }), 'memory-lab: loopback API');

  // Best-effort synchronous kill so a DSH exit never leaves the JVM behind.
  const killSync = () => retrieval.killSync();
  process.once('exit', killSync);
  ctx.effect(() => () => {
    process.off('exit', killSync);
    void service.shutdown().finally(() => retrieval.shutdown());
  }, 'memory-lab: stop warm retrieval service');
}

export { API_ROOT };
