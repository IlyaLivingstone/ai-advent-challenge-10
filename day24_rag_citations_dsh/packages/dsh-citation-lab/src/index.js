import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApiHandler, API_ROOT } from './api.js';
import { createHostService } from './service.js';
import { createGenerators } from './generation.js';
import { RetrievalClient } from './retrieval.js';
import { LlmJudge } from './semantic.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, '../../..');

function resolvePath(value, base) {
  if (typeof value !== 'string' || value.length === 0) return null;
  return path.isAbsolute(value) ? value : path.resolve(base, value);
}

function resolveIndexDirs(projectRoot) {
  return {
    s1: resolvePath(process.env.CITATION_INDEX_DIR_S1, projectRoot)
      ?? path.join(projectRoot, 'data', 'index-s1'),
    s2: resolvePath(process.env.CITATION_INDEX_DIR_S2, projectRoot)
      ?? path.join(projectRoot, 'data', 'index-s2'),
  };
}

/** Host services this plugin needs before apply(). */
export const inject = ['webServer', 'llm'];

/**
 * Citation Lab host half: config store, loopback API, one warm Java retrieval
 * process, strict structured answers with literal quote verification, the
 * optional gated LLM generator/judge, and the run manager.
 */
export function apply(ctx) {
  const home = resolvePath(process.env.DSH_HOME, PROJECT_ROOT)
    ?? path.join(PROJECT_ROOT, '.dsh-home');
  const runnerHome = resolvePath(process.env.CITATION_RUNNER_HOME, PROJECT_ROOT)
    ?? path.join(PROJECT_ROOT, 'runner');
  const controlFile = resolvePath(process.env.CITATION_CONTROL_FILE, PROJECT_ROOT)
    ?? path.join(PROJECT_ROOT, 'datasets', 'control-questions.json');
  const trapFile = resolvePath(process.env.CITATION_TRAP_FILE, PROJECT_ROOT)
    ?? path.join(PROJECT_ROOT, 'datasets', 'trap-questions.json');
  const indexDirs = resolveIndexDirs(PROJECT_ROOT);
  const modelPath = resolvePath(process.env.EMBEDDING_MODEL_PATH, PROJECT_ROOT);
  const allowLiveLlm = process.env.CITATION_ALLOW_LIVE_LLM === '1';

  const retrieval = new RetrievalClient({
    runnerHome,
    indexDirs,
    modelPath,
  });
  const generators = createGenerators(ctx.llm, {
    provider: process.env.CITATION_LLM_PROVIDER,
    model: process.env.CITATION_LLM_MODEL,
  });
  const judge = new LlmJudge(ctx.llm, {
    provider: process.env.CITATION_JUDGE_PROVIDER,
    model: process.env.CITATION_JUDGE_MODEL,
  });
  const service = createHostService({
    home,
    projectRoot: PROJECT_ROOT,
    controlFile,
    trapFile,
    indexDirs,
    modelPath,
    allowLiveLlm,
    retrieval,
    generators,
    judge,
  });
  const handler = createApiHandler(service);

  // Start the JVM/Lucene/bge-m3 warm-up immediately; do not block Web boot.
  void service.warmupNow();

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_ROOT,
    handler,
  }), 'citation-lab: loopback API');

  // Best-effort synchronous kill so a DSH exit never leaves the JVM behind.
  const killSync = () => retrieval.killSync();
  process.once('exit', killSync);
  ctx.effect(() => () => {
    process.off('exit', killSync);
    void service.shutdown().finally(() => retrieval.shutdown());
  }, 'citation-lab: stop warm retrieval service');
}

export { API_ROOT };
