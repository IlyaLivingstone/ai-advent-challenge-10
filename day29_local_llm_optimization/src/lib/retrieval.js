import { execFileSync } from 'node:child_process';
import os from 'node:os';

import { HarnessError } from './errors.js';
import { loadDay28Core, loadDay28RetrievalClient } from './day28.js';

function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Java retrieval source: reuses the read-only Day 28 runner through the frozen
 * `RetrievalClient` (one warm JVM per open-index set, `/context` returns chunk
 * text over loopback with a per-process token). Only the `retrieve` command
 * constructs this; scoring and aggregation never need Java.
 */
export async function createJavaRetrieval({ paths, log = () => {}, timeoutContextMs } = {}) {
  const { modules } = await loadDay28Core();
  const { RetrievalClient } = await loadDay28RetrievalClient();
  const client = new RetrievalClient({
    runnerHome: paths.runnerHome,
    indexDirs: { s1: paths.indexDirS1, s2: paths.indexDirS1 },
    modelPath: paths.modelPath,
    mavenRepo: paths.mavenRepo ?? undefined,
    ...(Number.isInteger(timeoutContextMs) ? { contextTimeoutMs: timeoutContextMs } : {}),
  });
  log(`[retrieval] старт Day 28 runner: ${paths.runnerHome}`);
  await client.ensure(['s1']);
  const describe = client.describe();
  if (!describe) {
    throw new HarnessError('retrieval_unavailable', 'Day 28 retrieval service не стартовал');
  }
  log(`[retrieval] индекс s1 открыт, score_semantics=${describe.scoreSemantics}`);

  const provenance = {
    mode: 'java',
    index: 's1',
    scoreSemantics: describe.scoreSemantics,
    startedAt: describe.startedAt,
    modelPathConfigured: Boolean(paths.modelPath),
    runner: 'day28-local-rag-runner',
    indexes: describe.indexes,
  };

  return {
    provenance,
    async context({ question }) {
      if (typeof question !== 'string' || question.length === 0) {
        throw new HarnessError('retrieval_invalid', 'java retrieval: пустой вопрос');
      }
      const started = performance.now();
      const payload = await client.context({
        schema_version: 1,
        query: question,
        index: 's1',
        top_k: 5,
      });
      const hits = modules.similarity.normalizeHits(payload.hits);
      const providerMs = Number.isFinite(payload.duration_ms) ? payload.duration_ms : null;
      const retrievalMs = Math.max(
        0,
        Math.round(providerMs ?? (performance.now() - started)),
      );
      return {
        hits,
        retrievalMs,
        contextSimilarity: round6(modules.similarity.contextSimilarity(hits)),
      };
    },
    async stop() {
      await client.shutdown();
    },
    killSync() {
      client.killSync();
    },
  };
}

/**
 * Capture every control question once. The order is the frozen dataset order
 * (q01..q10); each item records the provider retrieval time.
 */
export async function captureContext({ dataset, retrieval, log = () => {} }) {
  const results = [];
  for (const question of dataset.questions) {
    log(`[retrieval] ${question.id}`);
    // eslint-disable-next-line no-await-in-loop
    const result = await retrieval.context({
      questionId: question.id,
      question: question.question,
    });
    results.push({
      questionId: question.id,
      retrievalMs: result.retrievalMs,
      contextSimilarity: result.contextSimilarity,
      hits: result.hits,
    });
  }
  return results;
}

/** Resolve Java 21 for the Maven-spawned Day 28 runner (macOS convenience). */
export function ensureJavaHome(env = process.env, platform = process.platform) {
  if (env.JAVA_HOME) return env.JAVA_HOME;
  if (platform !== 'darwin') return null;
  try {
    const detected = execFileSync('/usr/libexec/java_home', ['-v', '21'], {
      encoding: 'utf8',
      timeout: 5_000,
    }).trim();
    if (detected.length > 0) {
      env.JAVA_HOME = detected;
      return detected;
    }
  } catch (_) {
    // Fall through: the runner reports its own Java failure.
  }
  return null;
}

/**
 * A snapshot can be captured on another host and copied here. The retrieval
 * provenance then clearly states that retrieval timing is not host-local.
 */
export function retrievalHost() {
  return `${os.hostname()} (${os.platform()} ${os.release()})`;
}
