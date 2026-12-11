import { HarnessError } from './errors.js';
import { OllamaError } from './ollama.js';
import { sha256Text } from './fsutil.js';

function safeRatio(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return null;
  return Math.round((numerator / denominator) * 100) / 100;
}

/**
 * Ollama serves the very same params layer with a different line order per tag
 * (`presence_penalty/temperature/top_k/top_p` shuffled). Hashing a sorted line
 * list proves the generation settings are identical without depending on that
 * rendering order.
 */
export function normalizeParametersText(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .sort()
    .join('\n');
}

/**
 * Model + generation settings for one Day 29 configuration. The system prompt
 * is sent verbatim; the user prompt and repair suffix are built by the frozen
 * Day 28 functions, so only the system prompt text is a Day 29 variable.
 */
export class ChatGenerator {
  constructor({ client, modelTag, numCtx, numPredict, fixed = {} }) {
    if (!client) throw new HarnessError('usage', 'ChatGenerator: client обязателен');
    if (typeof modelTag !== 'string' || modelTag.length === 0) {
      throw new HarnessError('usage', 'ChatGenerator: modelTag обязателен');
    }
    this.client = client;
    this.modelTag = modelTag;
    this.numCtx = numCtx;
    this.numPredict = numPredict;
    this.fixed = fixed;
  }

  get options() {
    const fixed = this.fixed;
    return {
      temperature: Number.isFinite(fixed.temperature) ? fixed.temperature : 0,
      top_p: Number.isFinite(fixed.top_p) ? fixed.top_p : 1,
      seed: Number.isFinite(fixed.seed) ? fixed.seed : 42,
      repeat_penalty: Number.isFinite(fixed.repeat_penalty) ? fixed.repeat_penalty : 1,
      num_ctx: this.numCtx,
      num_predict: this.numPredict,
    };
  }

  /** One request; retries are handled by the pipeline. */
  async generate({ system, user, signal, onDelta, numPredict = null }) {
    const options = { ...this.options };
    if (Number.isInteger(numPredict) && numPredict > 0) options.num_predict = numPredict;
    const raw = await this.client.chatStream({
      model: this.modelTag,
      system,
      user,
      options,
      keepAlive: this.fixed.keep_alive ?? '5m',
      think: this.fixed.think === true,
      signal,
      onDelta,
    });
    const promptEvalTps = raw.promptTokens !== null
      ? safeRatio(raw.promptTokens, (raw.promptEvalDurationMs ?? 0) / 1000)
      : null;
    const genTpsNative = raw.completionTokens !== null
      ? safeRatio(raw.completionTokens, (raw.evalDurationMs ?? 0) / 1000)
      : null;
    const wallMs = [raw.totalDurationMs, raw.loadDurationMs, raw.promptEvalDurationMs]
      .every((value) => Number.isFinite(value))
      ? Math.max(0, raw.totalDurationMs - raw.loadDurationMs - raw.promptEvalDurationMs)
      : null;
    const genTpsWall = raw.completionTokens !== null && wallMs !== null
      ? safeRatio(raw.completionTokens, wallMs / 1000)
      : null;
    const divergence = genTpsNative !== null && genTpsWall !== null && genTpsNative > 0
      ? Math.round((1000 * Math.abs(genTpsWall - genTpsNative)) / genTpsNative) / 10
      : null;
    return {
      ...raw,
      genTpsNative,
      genTpsWall,
      promptEvalTps,
      genTpsDivergencePct: divergence,
    };
  }

  /** Resolve tag, digest, template/params hashes and native context length. */
  async describeModel(expectedDigest = null) {
    const tags = await this.client.tags();
    const entry = tags.find((item) => item.name === this.modelTag || item.model === this.modelTag);
    if (!entry) {
      return {
        tag: this.modelTag,
        present: false,
        digest: null,
        expectedDigest,
        digestMatches: null,
        sizeBytes: null,
        details: null,
        templateSha256: null,
        parametersSha256: null,
        parametersNormalizedSha256: null,
        nativeContextLength: null,
      };
    }
    let show = null;
    try {
      show = await this.client.show(this.modelTag);
    } catch (_) {
      show = null; // /api/show is provenance only; /api/tags already proved the tag
    }
    const nativeContextLength = show?.modelInfo
      ? Object.entries(show.modelInfo)
        .filter(([key]) => key === 'context_length' || key.endsWith('.context_length'))
        .map(([, value]) => value)
        .find((value) => Number.isInteger(value) && value > 0) ?? null
      : null;
    return {
      tag: this.modelTag,
      present: true,
      digest: entry.digest,
      expectedDigest,
      digestMatches: expectedDigest ? entry.digest === expectedDigest : null,
      sizeBytes: entry.size,
      details: entry.details,
      templateSha256: show?.template ? sha256Text(show.template) : null,
      parametersSha256: show?.parameters ? sha256Text(show.parameters) : null,
      parametersNormalizedSha256: show?.parameters
        ? sha256Text(normalizeParametersText(show.parameters))
        : null,
      nativeContextLength,
    };
  }

  async unload() {
    return this.client.unload(this.modelTag);
  }

  async psEntry() {
    return this.client.psEntry(this.modelTag);
  }
}

export function generationErrorCode(error) {
  if (!(error instanceof OllamaError)) return 'transport';
  if (error.kind === 'timeout') return 'timeout';
  if (error.kind === 'provider') return 'provider';
  if (error.kind === 'model_missing') return 'model_missing';
  if (error.kind === 'aborted') return 'aborted';
  return 'transport';
}
