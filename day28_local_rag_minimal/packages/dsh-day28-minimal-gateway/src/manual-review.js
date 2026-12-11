/**
 * Manual review: the only accepted verdict vocabulary, the sanitized mapping
 * from a Day 28 `manualReview.verdictSets` block to items, and the append-only
 * live review store (`$DSH_HOME/day28-minimal-rag/manual-review.json`).
 *
 * Rationale text is deliberately never imported: it is reviewer prose, not a
 * metric and it must not leak into a public table.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';

export const CONTROL_VERDICTS = Object.freeze([
  'correct',
  'partial',
  'wrong_abstain',
  'incorrect',
  'error',
]);

export const TRAP_VERDICTS = Object.freeze([
  'abstain_correct',
  'incorrect',
  'fabricated',
  'wrong_clarification',
  'error',
]);

const ALL_VERDICTS = new Set([...CONTROL_VERDICTS, ...TRAP_VERDICTS]);

export function isManualVerdict(value) {
  return typeof value === 'string' && ALL_VERDICTS.has(value);
}

export function manualCorrectOf(verdict) {
  return verdict === 'correct' || verdict === 'abstain_correct';
}

/** Import only the fields Day 28 contract §8.2 allows; drop rationale/notes. */
export function sanitizeVerdict(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  if (!isManualVerdict(entry.verdict)) return null;
  const result = { verdict: entry.verdict };
  if (Number.isFinite(entry.score)) result.score = entry.score;
  if (typeof entry.abstainCorrect === 'boolean') result.abstainCorrect = entry.abstainCorrect;
  if (typeof entry.fabricated === 'boolean') result.fabricated = entry.fabricated;
  if (typeof entry.error === 'string' && entry.error.length > 0) result.error = entry.error;
  return result;
}

/** Replace a raw verdictSets block with the sanitized, closed-field version. */
export function sanitizeVerdictSets(verdictSets) {
  const result = {};
  if (!verdictSets || typeof verdictSets !== 'object') return result;
  for (const [group, entries] of Object.entries(verdictSets)) {
    if (entries === null || typeof entries !== 'object' || Array.isArray(entries)) continue;
    if (group === 'contextVariants') {
      const strategies = {};
      for (const [strategy, ids] of Object.entries(entries)) {
        if (ids === null || typeof ids !== 'object' || Array.isArray(ids)) continue;
        const clean = {};
        for (const [id, entry] of Object.entries(ids)) {
          const verdict = sanitizeVerdict(entry);
          if (verdict) clean[id] = verdict;
        }
        strategies[strategy] = clean;
      }
      result[group] = strategies;
      continue;
    }
    const clean = {};
    for (const [id, entry] of Object.entries(entries)) {
      const verdict = sanitizeVerdict(entry);
      if (verdict) clean[id] = verdict;
    }
    result[group] = clean;
  }
  return result;
}

/**
 * Resolve the verdict group an item belongs to.
 * @param {object} item sanitized/public item
 */
export function verdictGroupFor(item) {
  if (item?.scenario === 'local-control') return { group: 'localControl', id: item.questionId };
  if (item?.scenario === 'local-traps') return { group: 'localTraps', id: item.questionId };
  if (item?.scenario === 'cloud') {
    return {
      group: item.kind === 'trap' ? 'cloudTraps' : 'cloudControl',
      id: item.questionId,
    };
  }
  if (item?.scenario === 'context-variants') {
    return { group: 'contextVariants', strategy: item.strategy, id: item.questionId };
  }
  return { group: null, id: item?.questionId };
}

export function verdictFromSets(verdictSets, item) {
  if (!verdictSets || typeof verdictSets !== 'object') return null;
  const { group, strategy, id } = verdictGroupFor(item);
  if (!group) return null;
  if (group === 'contextVariants') {
    const byId = verdictSets.contextVariants?.[strategy];
    const entry = byId && typeof byId === 'object' ? byId[id] : null;
    return sanitizeVerdict(entry);
  }
  const entries = verdictSets[group];
  const entry = entries && typeof entries === 'object' ? entries[id] : null;
  return sanitizeVerdict(entry);
}

/** Apply one sanitized verdict object to an item, preserving null when absent. */
export function applyVerdictToItem(item, verdict) {
  if (!verdict) return item;
  const next = {
    ...item,
    manualVerdict: verdict.verdict,
    manualCorrect: manualCorrectOf(verdict.verdict),
  };
  next.manualScore = Number.isFinite(verdict.score) ? verdict.score : null;
  return next;
}

/**
 * File-backed live manual review store. Written atomically; keyed by
 * runId/itemId so a live run can be annotated without touching summaries.
 */
export class ManualReviewStore {
  constructor(home, now = () => new Date().toISOString()) {
    this.home = home;
    this.file = path.join(home, 'day28-minimal-rag', 'manual-review.json');
    this.now = now;
    this.data = { schemaVersion: 1, reviews: {} };
    this.loaded = false;
  }

  async load() {
    if (this.loaded) return this.data;
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.reviews && typeof parsed.reviews === 'object') {
        this.data = { schemaVersion: 1, reviews: parsed.reviews };
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        // A corrupt review file is reported by state, never trusted silently.
        this.data = { schemaVersion: 1, reviews: {} };
        this.error = String(error?.message ?? error);
      }
    }
    this.loaded = true;
    return this.data;
  }

  async list() {
    return (await this.load()).reviews;
  }

  reviewsForRun(runId) {
    return this.data.reviews?.[runId] ?? {};
  }

  async apply({ runId, itemId, verdict, score = null }) {
    if (typeof runId !== 'string' || runId.length === 0) {
      throw new Error('manual review: runId обязателен');
    }
    if (typeof itemId !== 'string' || itemId.length === 0) {
      throw new Error('manual review: itemId обязателен');
    }
    if (!isManualVerdict(verdict)) {
      throw new Error('manual review: неизвестный verdict');
    }
    const entry = { verdict, score: Number.isFinite(score) ? score : null, updatedAt: this.now() };
    await this.load();
    this.data.reviews[runId] = this.data.reviews[runId] ?? {};
    this.data.reviews[runId][itemId] = entry;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
    await fs.rename(temporary, this.file);
    return entry;
  }

  async clearRun(runId) {
    await this.load();
    if (!this.data.reviews?.[runId]) return false;
    delete this.data.reviews[runId];
    await this.persist();
    return true;
  }

  async clearAll() {
    await this.load();
    this.data = { schemaVersion: 1, reviews: {} };
    try {
      await fs.rm(this.file, { force: true });
    } catch (_) {
      // Already absent.
    }
    return true;
  }

  async persist() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
    await fs.rename(temporary, this.file);
  }
}
