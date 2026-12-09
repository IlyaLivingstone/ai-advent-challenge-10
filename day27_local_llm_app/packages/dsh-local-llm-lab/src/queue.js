/**
 * FIFO prompt queue for Host-API lifecycle probes (contract §7).
 *
 * Policy: accept the second prompt, show its position, run it automatically
 * after the current generation, cap at `queueMax` (default 5) and reject the
 * next one with the visible `queue_full` error. Never run two prompts in
 * parallel — Ollama serializes calls to one model anyway (spike S8).
 */

import { QueueFullError, ValidationError, truncate } from './errors.js';

let fallbackCounter = 0;

function defaultIdFactory() {
  fallbackCounter += 1;
  return `q-${Date.now().toString(36)}-${fallbackCounter.toString(36)}`;
}

export class PromptQueue {
  /**
   * @param {object} [options]
   * @param {number} [options.max] maximum queued items
   * @param {() => number} [options.now] clock for deterministic tests
   * @param {() => string} [options.idFactory] item id factory
   * @param {number} [options.previewChars] prompt preview length
   */
  constructor(options = {}) {
    this.max = options.max ?? 5;
    this.now = options.now ?? (() => Date.now());
    this.idFactory = options.idFactory ?? defaultIdFactory;
    this.previewChars = options.previewChars ?? 80;
    /** @type {Array<{id:string,prompt:string,model:string,sessionId:string|null,clientId:string|null,source:string,enqueuedAtMs:number,enqueuedAt:string}>} */
    this.items = [];
  }

  get size() {
    return this.items.length;
  }

  get isFull() {
    return this.items.length >= this.max;
  }

  /**
   * Add one prompt. Throws `QueueFullError` when the FIFO is full — no silent
   * drop, no parallel execution.
   */
  enqueue({ prompt, model, sessionId = null, clientId = null, source = 'host' }) {
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      throw new ValidationError('prompt должен быть непустой строкой');
    }
    if (this.isFull) throw new QueueFullError(this.max);
    const enqueuedAtMs = this.now();
    const item = {
      id: this.idFactory(),
      prompt,
      model,
      sessionId,
      clientId,
      source,
      enqueuedAtMs,
      enqueuedAt: new Date(enqueuedAtMs).toISOString(),
    };
    this.items.push(item);
    return { item, position: this.positionOf(item.id) };
  }

  /** 1-based position, or null when the item is not queued. */
  positionOf(itemId) {
    const index = this.items.findIndex(item => item.id === itemId);
    return index === -1 ? null : index + 1;
  }

  /** Remove one queued item; returns the removed entry or null. */
  remove(itemId) {
    const index = this.items.findIndex(item => item.id === itemId);
    if (index === -1) return null;
    return this.items.splice(index, 1)[0];
  }

  /** FIFO dequeue. */
  shift() {
    return this.items.shift() ?? null;
  }

  /** Stable panel projection (prompt preview only, no full prompt). */
  list() {
    return this.items.map((item, index) => ({
      position: index + 1,
      itemId: item.id,
      id: item.id,
      model: item.model,
      prompt: truncate(item.prompt, this.previewChars),
      preview: truncate(item.prompt, this.previewChars),
      source: item.source,
      sessionId: item.sessionId,
      enqueuedAt: item.enqueuedAt,
      enqueuedAtMs: item.enqueuedAtMs,
      waitedMs: Math.max(0, this.now() - item.enqueuedAtMs),
    }));
  }

  clear() {
    this.items = [];
  }
}
