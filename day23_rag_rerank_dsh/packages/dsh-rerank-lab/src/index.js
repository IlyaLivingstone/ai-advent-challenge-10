import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApiHandler, API_ROOT } from './api.js';
import { createHostService } from './service.js';
import { RetrievalClient } from './retrieval.js';
import { RewriteService } from './rewrite.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, '../../..');

function resolvePath(value, base) {
  if (typeof value !== 'string' || value.length === 0) return null;
  return path.isAbsolute(value) ? value : path.resolve(base, value);
}

function resolveIndexDirs(projectRoot) {
  return {
    s1: resolvePath(process.env.RERANK_INDEX_DIR_S1, projectRoot)
      ?? path.join(projectRoot, 'data', 'index-s1'),
    s2: resolvePath(process.env.RERANK_INDEX_DIR_S2, projectRoot)
      ?? path.join(projectRoot, 'data', 'index-s2'),
  };
}

/** Host services this plugin needs before apply(). */
export const inject = ['webServer', 'llm'];

/**
 * Rerank Lab host half: config store, loopback matrix API, warm Java retrieval
 * service, and the optional query-rewrite path over `ctx.llm`.
 */
export function apply(ctx) {
  const home = resolvePath(process.env.DSH_HOME, PROJECT_ROOT)
    ?? path.join(PROJECT_ROOT, '.dsh-home');
  const runnerHome = resolvePath(process.env.RERANK_RUNNER_HOME, PROJECT_ROOT)
    ?? path.join(PROJECT_ROOT, 'runner');
  const questionsFile = resolvePath(process.env.RERANK_QUESTIONS_FILE, PROJECT_ROOT)
    ?? path.join(PROJECT_ROOT, 'runner', 'questions.json');
  const indexDirs = resolveIndexDirs(PROJECT_ROOT);
  const modelPath = resolvePath(process.env.EMBEDDING_MODEL_PATH, PROJECT_ROOT);
  const allowLiveLlm = process.env.RERANK_ALLOW_LIVE_LLM === '1';

  const rewrite = new RewriteService(ctx.llm);
  const retrieval = new RetrievalClient({
    runnerHome,
    indexDirs,
    modelPath,
  });
  const service = createHostService({
    home,
    projectRoot: PROJECT_ROOT,
    questionsFile,
    indexDirs,
    modelPath,
    allowLiveLlm,
    retrieval,
    rewrite,
  });
  const handler = createApiHandler(service);

  // Start the JVM/Lucene/bge-m3 warm-up immediately; do not block Web boot.
  void service.warmupNow();

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_ROOT,
    handler,
  }), 'rerank-lab: loopback matrix API');

  // Best-effort synchronous kill so a DSH exit never leaves the JVM behind.
  const killSync = () => retrieval.killSync();
  process.once('exit', killSync);
  ctx.effect(() => () => {
    process.off('exit', killSync);
    void service.shutdown().finally(() => retrieval.shutdown());
  }, 'rerank-lab: stop warm retrieval service');
}
