/**
 * Short real smoke: exactly one question through the same retrieval →
 * context → native Ollama → strict schema → quotes → retry pipeline.
 *
 * It never writes a run summary and never changes `/results`; public output is
 * a `publicItem` (no text), private detail stays in this process only.
 */

import { randomUUID } from 'node:crypto';

import { ApiError } from './rag/errors.js';
import { publicItem } from './rag/pipeline.js';

const SMOKE_TIMEOUT_MS = 240_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SmokeManager {
  constructor(options = {}) {
    if (!options.pipeline) throw new Error('SmokeManager: pipeline обязателен');
    if (typeof options.loadQuestions !== 'function') throw new Error('SmokeManager: loadQuestions обязателен');
    this.pipeline = options.pipeline;
    this.loadQuestions = options.loadQuestions;
    this.store = options.store;
    this.inspectIndexes = options.inspectIndexes ?? (async () => ({}));
    this.inspectOllama = options.inspectOllama ?? (async () => ({ available: true, modelPresent: true }));
    this.now = options.now ?? (() => new Date().toISOString());
    this.timeoutMs = options.timeoutMs ?? SMOKE_TIMEOUT_MS;
    this.emit = options.emit ?? (() => {});
    this.active = null;
    this.pendingStart = false;
    this.results = new Map();
    this.history = [];
  }

  get activeId() {
    return this.active?.smokeId ?? null;
  }

  async start(body = {}) {
    if (this.pendingStart || this.active) {
      throw new ApiError(409, 'smoke_active', 'уже идёт smoke; дождитесь завершения');
    }
    this.pendingStart = true;
    try {
      if (body !== null && body !== undefined && (typeof body !== 'object' || Array.isArray(body))) {
        throw new ApiError(400, 'question_invalid', 'тело smoke должно быть JSON-объектом');
      }
      const questionId = body?.questionId ?? 'q03';
      if (typeof questionId !== 'string' || questionId.length === 0) {
        throw new ApiError(400, 'question_invalid', 'questionId обязателен');
      }
      let dataset;
      try {
        dataset = await this.loadQuestions();
      } catch (error) {
        throw new ApiError(503, 'questions_unavailable', `набор вопросов недоступен: ${error?.message ?? error}`);
      }
      const question = dataset.plan.find((entry) => entry.id === questionId);
      if (!question) throw new ApiError(400, 'question_invalid', `вопрос ${questionId} не найден`);

      const config = await this.store.getConfigSafe();
      const inspected = await this.inspectIndexes();
      if (inspected?.[config.index]?.available !== true) {
        throw new ApiError(400, 'index_unavailable', `индекс ${config.index} недоступен`);
      }
      const ollama = await this.inspectOllama();
      if (!ollama.available) throw new ApiError(503, 'ollama_unavailable', 'Ollama недоступна на loopback');
      if (!ollama.modelPresent) {
        throw new ApiError(503, 'model_missing', 'модель qwen3.5:4b не найдена; pull не выполняется');
      }

      const smokeId = randomUUID();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      const entry = {
        smokeId,
        questionId,
        status: 'running',
        startedAt: this.now(),
        finishedAt: null,
        controller,
        timer,
        item: null,
        detail: null,
        error: null,
      };
      this.active = entry;
      void this.execute(entry, question, config);
      return {
        smokeId,
        questionId,
        status: 'running',
        totalItems: 1,
        startedAt: entry.startedAt,
      };
    } finally {
      this.pendingStart = false;
    }
  }

  async execute(entry, question, config) {
    try {
      await this.pipeline.ensureIndex(config);
      const { item, private: detail } = await this.pipeline.evaluateQuestion({
        question,
        config,
        scenario: 'smoke',
        strategy: 'full',
        mode: 'local',
        signal: entry.controller.signal,
      });
      entry.item = publicItem(item);
      entry.detail = {
        smokeId: entry.smokeId,
        itemId: item.itemId,
        questionId: entry.questionId,
        kind: item.kind,
        strategy: item.strategy,
        question: question.question,
        expectedStatus: question.expectedStatus ?? null,
        expectedAnswer: question.kind === 'control' ? (question.expectedAnswer ?? null) : null,
        requiredFacts: question.kind === 'control' ? [...(question.requiredFacts ?? [])] : [],
        status: item.status,
        answer: detail?.structured?.answer ?? null,
        clarification: detail?.structured?.clarification ?? null,
        sources: (detail?.structured?.sources ?? []).map((source) => ({ ...source })),
        quotes: (detail?.structured?.quotes ?? []).map((quote) => ({ ...quote })),
        errorCode: item.errorCode ?? null,
        durationMs: item.durationMs ?? 0,
      };
      entry.status = 'completed';
    } catch (error) {
      entry.status = 'failed';
      entry.error = {
        code: error?.name === 'AbortError' ? 'smoke_timeout' : (error?.code ?? 'internal'),
        message: 'smoke не завершился',
      };
      entry.item = {
        itemId: entry.questionId,
        questionId: entry.questionId,
        status: 'error',
        errorCode: entry.error.code,
        durationMs: 0,
      };
      entry.detail = {
        smokeId: entry.smokeId,
        itemId: entry.questionId,
        questionId: entry.questionId,
        status: 'error',
        errorCode: entry.error.code,
      };
    } finally {
      clearTimeout(entry.timer);
      entry.finishedAt = this.now();
      this.active = null;
      this.results.set(entry.smokeId, entry);
      this.history.unshift(this.publicOf(entry));
      if (this.history.length > 10) this.history.length = 10;
      this.emit('smoke-complete', this.publicOf(entry));
    }
  }

  publicOf(entry) {
    return {
      ok: true,
      schemaVersion: 1,
      smokeId: entry.smokeId,
      questionId: entry.questionId,
      status: entry.status,
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt,
      item: entry.item,
      error: entry.error,
      provenance: 'live-smoke',
    };
  }

  assertId(smokeId) {
    if (typeof smokeId !== 'string' || !UUID.test(smokeId)) {
      throw new ApiError(400, 'smoke_id_invalid', 'smokeId должен быть UUID');
    }
  }

  async get(smokeId) {
    this.assertId(smokeId);
    if (this.active?.smokeId === smokeId) {
      return {
        ok: true,
        schemaVersion: 1,
        smokeId,
        questionId: this.active.questionId,
        status: 'running',
        startedAt: this.active.startedAt,
        finishedAt: null,
        item: null,
        error: null,
        provenance: 'live-smoke',
      };
    }
    const entry = this.results.get(smokeId);
    if (!entry) throw new ApiError(404, 'smoke_not_found', `smoke ${smokeId} не найден`);
    return this.publicOf(entry);
  }

  async detail(smokeId) {
    this.assertId(smokeId);
    if (this.active?.smokeId === smokeId) {
      throw new ApiError(404, 'not_found', 'smoke ещё выполняется; detail появится после завершения');
    }
    const entry = this.results.get(smokeId);
    if (!entry) throw new ApiError(404, 'smoke_not_found', `smoke ${smokeId} не найден`);
    return { ok: true, schemaVersion: 1, ...entry.detail };
  }

  async cancel() {
    if (!this.active) return { cancelled: false };
    this.active.controller.abort();
    return { cancelled: true, smokeId: this.active.smokeId };
  }

  async shutdown() {
    if (this.active) {
      this.active.controller.abort();
      clearTimeout(this.active.timer);
    }
  }
}
