/**
 * Day 28 minimal gateway plugin.
 *
 * One own Host plugin instead of the Day 27 minimal gateway:
 *  - own HTTP/SSE server on 127.0.0.1:3096 (no web-app bundle);
 *  - Day27-compatible agent lane (`agents.create/followup/cancel`);
 *  - RAG pipeline copied from Day 28 (Day21 indexes read-only, native Ollama
 *    qwen3.5:4b, strict schema, literal quotes, retry, four context strategies);
 *  - Day28 report import, `/results` table model and server-rendered tables;
 *  - cloud only behind `DAY28_ALLOW_CLOUD=1` and an explicit scenario.
 */

import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApiHandler } from './api.js';
import { createAgentLane } from './agent-lane.js';
import { createGatewayService } from './gateway-service.js';
import { createGatewayServer } from './server.js';
import { createGenerators, inspectOllama } from './rag/generation.js';
import { inspectIndexes } from './rag/indexes.js';
import { AnswerPipeline } from './rag/pipeline.js';
import { loadQuestionSet } from './rag/questions.js';
import { RetrievalClient } from './rag/retrieval.js';
import { NATIVE_CONTEXT_WINDOW, PINNED_NUM_CTX } from './rag/state.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(HERE, '..', '..', '..');

export const name = '@ilyalivingstone/dsh-day28-minimal-gateway';
export const inject = ['agents', 'llm'];

function resolvePath(value, base) {
  if (typeof value !== 'string' || value.length === 0) return null;
  return path.isAbsolute(value) ? value : path.resolve(base, value);
}

function resolveIndexDirs(projectRoot) {
  const publicIndex = path.join(projectRoot, 'public-index', 'data');
  return {
    s1: resolvePath(process.env.DAY28_INDEX_DIR_S1, projectRoot) ?? path.join(publicIndex, 'index-s1'),
    s2: resolvePath(process.env.DAY28_INDEX_DIR_S2, projectRoot) ?? path.join(publicIndex, 'index-s2'),
  };
}

function defaultModelPath(projectRoot) {
  return resolvePath(process.env.EMBEDDING_MODEL_PATH, projectRoot)
    ?? path.join(os.homedir(), 'project', 'sufler-rc-robot', 'models', 'bge-m3');
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console;
  const projectRoot = PROJECT_ROOT;
  const home = resolvePath(process.env.DSH_HOME, projectRoot) ?? path.join(projectRoot, '.dsh-home');
  const runnerHome = resolvePath(process.env.DAY28_RUNNER_HOME, projectRoot) ?? path.join(projectRoot, 'runner');
  const controlFile = resolvePath(process.env.DAY28_CONTROL_FILE, projectRoot)
    ?? path.join(projectRoot, 'public-index', 'datasets', 'control-questions.json');
  const trapFile = resolvePath(process.env.DAY28_TRAP_FILE, projectRoot)
    ?? path.join(projectRoot, 'public-index', 'datasets', 'trap-questions.json');
  const indexDirs = resolveIndexDirs(projectRoot);
  const modelPath = defaultModelPath(projectRoot);
  const allowCloud = process.env.DAY28_ALLOW_CLOUD === '1' || config.allowCloud === true;
  const cloudOverlay = process.env.DAY28_CLOUD_OVERLAY === '1' || config.cloudOverlay === true;
  const port = Number(
    process.env.DAY28_MINIMAL_PORT
      ?? process.env.PORT
      ?? config.port
      ?? 3096,
  );
  const host = config.host ?? '127.0.0.1';
  const provider = config.provider ?? 'ollama';
  const model = config.model ?? process.env.DAY28_LOCAL_MODEL ?? 'qwen3.5:4b';
  const localBaseUrl = process.env.DAY28_OLLAMA_BASE_URL;

  const loadQuestions = () => loadQuestionSet({ controlFile, trapFile });
  const inspectIndexesNow = () => inspectIndexes({ indexDirs, modelPath });
  const inspectOllamaNow = () => inspectOllama({ baseUrl: localBaseUrl, model });

  const retrieval = new RetrievalClient({
    runnerHome,
    indexDirs,
    modelPath,
    mavenRepo: process.env.DAY28_MAVEN_REPO,
  });
  const generators = createGenerators({
    llm: ctx.llm,
    local: { baseUrl: localBaseUrl, model },
    cloud: {
      provider: process.env.DAY28_CLOUD_PROVIDER,
      model: process.env.DAY28_CLOUD_MODEL,
      enabled: allowCloud && cloudOverlay,
    },
  });
  const pipeline = new AnswerPipeline({
    retrieval,
    generators,
    now: () => Date.now(),
  });

  const gateway = createGatewayService({
    home,
    projectRoot,
    port,
    host,
    provider,
    model,
    retrieval,
    generators,
    llm: ctx.llm,
    pipeline,
    controlFile,
    trapFile,
    indexDirs,
    modelPath,
    loadQuestions,
    inspectIndexes: inspectIndexesNow,
    inspectOllama: inspectOllamaNow,
    allowCloud: () => allowCloud,
    cloudOverlay,
    ollamaBaseUrl: localBaseUrl,
    localModel: model,
  });

  const agentLane = createAgentLane({
    ctx,
    hub: gateway.hub,
    config: { provider, model },
    logger,
  });

  const apiHandler = createApiHandler(gateway);
  const server = createGatewayServer({
    gateway,
    agentLane,
    apiHandler,
    logger,
  });

  // Best-effort synchronous kill so a DSH exit never leaves the JVM behind.
  const killSync = () => retrieval.killSync();
  process.once('exit', killSync);

  ctx.effect(() => {
    let disposed = false;
    const start = async () => {
      try {
        const imported = await gateway.initialize();
        if (!imported.imported) {
          logger.warn?.(`[day28-minimal] import unavailable: ${gateway.importer.state.error ?? 'unknown'}`);
        }
        gateway.setAgentStatus(agentLane.snapshot());
        if (disposed) return;
        server.listen(port, host, () => {
          logger.info?.(`[day28-minimal] http://${host}:${port} (DSH_HOME=${home})`);
          logger.info?.(
            `[day28-minimal] import=${gateway.importer.state.state}`
              + ` id=${gateway.importer.state.importId ?? 'n/a'}`
              + ` local=${gateway.importer.state.counts.localControl}`
              + ` traps=${gateway.importer.state.counts.localTraps}`
              + ` cloud=${gateway.importer.state.counts.cloud}`
              + ` variants=${gateway.importer.state.counts.contextVariants}`,
          );
        });
        // Warm the Java/bge-m3 retrieval process and the agent in the
        // background: /health is up first, RAG readiness is reported honestly.
        void gateway.warmupNow();
        void agentLane.ensureAgent().then(() => {
          if (!disposed) gateway.setAgentStatus(agentLane.snapshot());
        });
      } catch (error) {
        logger.error?.(`[day28-minimal] startup failed: ${error?.message ?? error}`);
      }
    };
    void start();
    return () => {
      disposed = true;
      process.off('exit', killSync);
      try {
        server.close();
      } catch (_) {
        // already closed
      }
      agentLane.dispose();
      void gateway.shutdown().finally(() => retrieval.killSync());
    };
  }, 'day28-minimal-gateway: http + rag + agent');
}

export { NATIVE_CONTEXT_WINDOW, PINNED_NUM_CTX };
