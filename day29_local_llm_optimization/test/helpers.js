import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PROJECT_DIR = path.resolve(import.meta.dirname, '..');

export async function tempDir(prefix = 'day29-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export function syntheticDataset() {
  const questions = Array.from({ length: 10 }, (_, index) => {
    const id = `q${String(index + 1).padStart(2, '0')}`;
    return {
      id,
      kind: 'control',
      type: 'synthetic',
      difficulty: 'easy',
      question: `Synthetic control question ${index + 1}: how many alpha tokens are described?`,
      expectedAnswer: 'There are three alpha tokens.',
      requiredFacts: ['three alpha tokens'],
      goldChunkIdsS1: ['0123456789abcdef'],
    };
  });
  return {
    id: 'synthetic-control-set',
    sha256: 'a'.repeat(64),
    file: '/synthetic/control-questions.json',
    questions,
    ids: questions.map((question) => question.id),
    textBearing: true,
  };
}

export function syntheticHit(overrides = {}) {
  return {
    rank: 1,
    chunk_id: '0123456789abcdef',
    file: 'docs/synthetic.md',
    section: 'Synthetic section',
    lines: '1-5',
    vectorScore: 0.8,
    vectorSimilarity: 0.6,
    text: 'The answer is three alpha tokens. A synthetic chunk used by the Day 29 harness tests.',
    ...overrides,
  };
}

export function syntheticHits(count = 3) {
  const hits = [syntheticHit()];
  for (let index = 2; index <= count; index += 1) {
    hits.push(syntheticHit({
      rank: index,
      chunk_id: String(index).repeat(16).slice(0, 16),
      vectorSimilarity: 0.6 - index * 0.01,
      text: `Synthetic chunk number ${index} with extra words for the prompt budget test.`,
    }));
  }
  return hits;
}

export function fakeRetrieval({ hits = null, retrievalMs = 50, contextSimilarity = null } = {}) {
  const chosenHits = hits ?? syntheticHits();
  return {
    calls: 0,
    async context() {
      this.calls += 1;
      return {
        hits: chosenHits,
        retrievalMs,
        contextSimilarity: contextSimilarity ?? Math.max(...chosenHits.map((hit) => hit.vectorSimilarity)),
        provenance: { mode: 'fake' },
      };
    },
    async stop() {},
  };
}

export function generationResult(overrides = {}) {
  const completionTokens = overrides.completionTokens ?? 50;
  const evalDurationMs = overrides.evalDurationMs ?? 2000;
  const promptTokens = overrides.promptTokens ?? 1200;
  const promptEvalDurationMs = overrides.promptEvalDurationMs ?? 500;
  return {
    text: '{"status":"answered","answer":"There are three alpha tokens.","clarification":null,'
      + '"sources":[{"source":"docs/synthetic.md","section":"Synthetic section","chunk_id":"0123456789abcdef"}],'
      + '"quotes":[{"chunk_id":"0123456789abcdef","quote":"The answer is three alpha tokens."}]}',
    ttftMs: 100,
    thinkingChars: 0,
    promptTokens,
    promptTokensSource: 'native',
    completionTokens,
    loadDurationMs: 0,
    totalDurationMs: 3000,
    promptEvalDurationMs,
    evalDurationMs,
    doneReason: 'stop',
    finishKind: 'stop',
    genTpsNative: Math.round((completionTokens / (evalDurationMs / 1000)) * 100) / 100,
    genTpsWall: Math.round((completionTokens / 2.5) * 100) / 100,
    promptEvalTps: Math.round((promptTokens / (promptEvalDurationMs / 1000)) * 100) / 100,
    genTpsDivergencePct: 0,
    ...overrides,
  };
}

export class FakeGenerator {
  constructor(responses) {
    this.responses = Array.isArray(responses) ? [...responses] : responses;
    this.calls = [];
  }

  async generate(request) {
    this.calls.push(request);
    const next = typeof this.responses === 'function'
      ? this.responses(this.calls.length, request)
      : this.responses.shift();
    if (!next) throw new Error(`FakeGenerator: нет ответа на вызов ${this.calls.length}`);
    if (next instanceof Error) throw next;
    return next;
  }
}

export function syntheticConfig(overrides = {}) {
  return {
    id: 'C1',
    series: 'main',
    axis: 'baseline',
    label: 'synthetic baseline',
    model_tag: 'qwen3.5:4b-q4_K_M',
    quantization: 'Q4_K_M',
    parameters_b: 4,
    num_ctx: 8192,
    num_predict: 2048,
    prompt_id: 'strict-v1',
    prompt_sha256: 'b'.repeat(64),
    ...overrides,
  };
}

export function syntheticPrompt(overrides = {}) {
  return {
    id: 'strict-v1',
    text: 'Synthetic system prompt for tests.',
    chars: 'Synthetic system prompt for tests.'.length,
    sha256: 'b'.repeat(64),
    ...overrides,
  };
}

export function makeItem(configId, questionId, overrides = {}) {
  const base = {
    configId,
    questionId,
    status: 'answered',
    forcedAbstain: false,
    abstainReason: null,
    contextSimilarity: 0.65,
    formatOk: true,
    schemaValid: true,
    clarificationPresent: false,
    sourceCount: 1,
    quoteCount: 1,
    draftQuoteCount: 1,
    verifiedQuoteCount: 1,
    unsupportedQuoteCount: 0,
    quoteVerification: 'ok',
    factRecall: 1,
    semanticMatch: 1,
    semanticMatchPass: true,
    autoCorrect: true,
    manualVerdict: null,
    retryExhausted: false,
    generatorFormatFailures: false,
    attempts: 1,
    retryCount: 0,
    retryCodes: [],
    contextTruncated: false,
    budgetExceeded: false,
    thinkingChars: 0,
    promptTokens: 1200,
    completionTokens: 50,
    promptTokensSource: 'native',
    finishKind: 'stop',
    doneReason: 'stop',
    numCtx: 8192,
    numPredict: 2048,
    promptBudgetTokens: 6144,
    promptHardLimitTokens: 8192,
    ttftMs: 300,
    genTpsNative: 25,
    genTpsWall: 24,
    genTpsDivergencePct: 4,
    promptEvalTps: 2400,
    e2eLatencyMs: 360,
    llmLatencyMs: 310,
    retrievalMs: 50,
    generationMs: 300,
    verifyMs: 10,
    errorCode: null,
    errorClass: null,
  };
  return { ...base, ...overrides };
}

export function makeRaw(config, options = {}) {
  const items = options.items
    ?? Array.from({ length: 10 }, (_, index) => makeItem(
      config.id,
      `q${String(index + 1).padStart(2, '0')}`,
      options.itemOverrides ?? {},
    ));
  return {
    schemaVersion: 1,
    id: 'day29-config-run-v1',
    runId: 'test-run',
    config,
    model: {
      tag: config.model_tag,
      present: true,
      digest: 'd'.repeat(64),
      expectedDigest: config.expected_manifest_sha256 ?? 'd'.repeat(64),
      digestMatches: true,
      sizeBytes: config.parameters_b * 700_000_000,
      templateSha256: 't'.repeat(64),
      parametersSha256: 'p'.repeat(64),
      nativeContextLength: 262144,
    },
    environment: {
      checkedAt: '2026-12-11T00:00:00.000Z',
      node: process.version,
      platform: 'linux',
      arch: 'x64',
      ollama: { available: true, version: '0.12.0', baseUrl: 'http://127.0.0.1:11434' },
      gpu: { available: true, name: 'NVIDIA RTX A4000', totalMiB: 16376, driver: '550.54.15' },
    },
    retrieval: { mode: 'snapshot', host: 'test-host', createdAt: '2026-12-11T00:00:00.000Z' },
    warmup: { ok: true, ttftMs: 80, loadDurationMs: 500, promptTokens: 60, completionTokens: 32 },
    unload: { before: { unloaded: true }, after: { unloaded: true } },
    offload: {
      samples: [{ offloadPct: 100 }, { offloadPct: 99.8 }],
      last: { offloadPct: 99.8 },
    },
    sampling: { protocol: 'test', baseline: {}, summary: options.memory ?? defaultMemory() },
    memory: options.memory ?? defaultMemory(),
    items,
    partial: options.partial ?? false,
    startedAt: '2026-12-11T00:00:00.000Z',
    finishedAt: '2026-12-11T00:10:00.000Z',
    durationMs: 600_000,
  };
}

export function defaultMemory(overrides = {}) {
  return {
    samples: 100,
    errors: 0,
    durationMs: 600_000,
    gpu: {
      available: true,
      name: 'NVIDIA RTX A4000',
      totalMiB: 16376,
      driver: '550.54.15',
      baselineUsedMiB: 400,
      peakUsedMiB: 5000,
      peakMiB: 4600,
      computePeakMiB: 4500,
      sampleCount: 100,
    },
    rss: { available: true, peakMiB: 4000, hwmMiB: 4100, sampleCount: 100, pidsMax: 1 },
    system: {
      available: true,
      totalGiB: 31.2,
      peakPct: 40,
      peakGiB: 12.5,
      swapDeltaBytes: 0,
      swapPeakBytes: 0,
      sampleCount: 100,
    },
    oomDetected: false,
    baseline: {},
    ...overrides,
  };
}

export function allCorrectVerdicts(configIds, itemIds, reviewer = 'test-evaluator') {
  const verdicts = [];
  for (const configId of configIds) {
    for (const itemId of itemIds) {
      verdicts.push({ configId, questionId: itemId, verdict: 'correct' });
    }
  }
  return { schemaVersion: 1, reviewer, verdicts };
}

export async function writeSyntheticSnapshot({
  dir,
  matrix,
  dataset,
  file = 'snapshot.json',
  hits = syntheticHits(),
}) {
  const results = dataset.questions.map((question) => ({
    questionId: question.id,
    retrievalMs: 50,
    contextSimilarity: Math.max(...hits.map((hit) => hit.vectorSimilarity)),
    hits,
  }));
  const { buildSnapshot } = await import('../src/lib/snapshot.js');
  const snapshot = buildSnapshot({
    retrieval: { provenance: { mode: 'synthetic', scoreSemantics: 'lucene-cosine' } },
    dataset,
    matrix,
    results,
    host: 'test-host',
  });
  const target = path.join(dir, file);
  await fs.writeFile(target, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  return target;
}

/** Fake Ollama transport: routes by path and returns queued responses. */
export function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const pathName = new URL(url).pathname;
    calls.push({ pathName, body: init.body ? JSON.parse(init.body) : null });
    const handler = routes[pathName];
    if (!handler) throw new Error(`fakeFetch: нет маршрута ${pathName}`);
    return handler(init, calls.length);
  };
  impl.calls = calls;
  return impl;
}

export function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function ndjsonResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/x-ndjson' },
  });
}
