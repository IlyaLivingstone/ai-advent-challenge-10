/**
 * Day 28 report importer.
 *
 * Reads the existing read-only Day 28 artifacts (report + runtime summaries),
 * keeps only the privacy-safe item whitelist (contract §8.2), applies the
 * manual verdict sets when an item has no verdict yet, and writes one
 * self-contained imported store under `$DSH_HOME/day28-minimal-rag/imported/`.
 *
 * The importer is idempotent: `importId` is the SHA-256 of the source report
 * bytes plus the sorted runtime-summary bytes. Existing files are not
 * overwritten unless `force` is explicitly requested.
 */

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import {
  applyVerdictToItem,
  manualCorrectOf,
  sanitizeVerdictSets,
  verdictFromSets,
} from './manual-review.js';

export const ITEM_FIELDS = Object.freeze([
  'itemId',
  'questionId',
  'kind',
  'scenario',
  'strategy',
  'status',
  'expectedStatus',
  'abstainReason',
  'sourceCount',
  'draftQuoteCount',
  'verifiedQuoteCount',
  'quoteCount',
  'unsupportedQuoteCount',
  'quoteVerification',
  'schemaValid',
  'formatOk',
  'clarificationPresent',
  'attempts',
  'retryCount',
  'retryCodes',
  'retryRecovered',
  'promptChars',
  'chunkChars',
  'chunksRequested',
  'chunksUsed',
  'chunksDropped',
  'chunksTruncated',
  'estimatedPromptTokens',
  'promptTokens',
  'promptTokensSource',
  'completionTokens',
  'finishKind',
  'doneReason',
  'numCtx',
  'promptBudget',
  'budgetFits',
  'utilization',
  'headroomTokens',
  'nativeContextWindow',
  'runtimeFits',
  'contextOverflow',
  'reasoningDeltaChars',
  'reasoningOff',
  'retrievalMs',
  'generationMs',
  'durationMs',
  'ttftMs',
  'tokensPerSecond',
  'loadDurationMs',
  'semanticMatch',
  'semanticMatchPass',
  'manualVerdict',
  'manualCorrect',
  'manualScore',
  'errorCode',
  'lastFormatError',
  'generatorFormatFailures',
]);

const RUN_KEYS = Object.freeze(['localControl', 'localTraps', 'cloud', 'contextVariants']);
const SCENARIO_NAMES = Object.freeze({
  localControl: 'local-control',
  localTraps: 'local-traps',
  cloud: 'cloud',
  contextVariants: 'context-variants',
});
const RUN_IDS = Object.freeze({
  localControl: 'import-local-control',
  localTraps: 'import-local-traps',
  cloud: 'import-cloud',
  contextVariants: 'import-context-variants',
});

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function sanitizeItem(raw, verdictSets) {
  if (!raw || typeof raw !== 'object') return null;
  const item = {};
  for (const field of ITEM_FIELDS) {
    if (!Object.hasOwn(raw, field)) continue;
    const value = raw[field];
    if (field === 'retryCodes') {
      item.retryCodes = Array.isArray(value) ? value.filter((code) => typeof code === 'string') : [];
      continue;
    }
    if (value !== null && typeof value === 'object') continue;
    item[field] = value;
  }
  if (typeof item.itemId !== 'string' || typeof item.questionId !== 'string') return null;
  if (typeof item.kind !== 'string' || typeof item.status !== 'string') return null;
  const verdict = typeof item.manualVerdict === 'string'
    ? { verdict: item.manualVerdict, score: item.manualScore }
    : verdictFromSets(verdictSets, item);
  const merged = applyVerdictToItem(item, verdict);
  if (!Object.hasOwn(merged, 'manualCorrect')) merged.manualCorrect = null;
  if (typeof merged.manualVerdict === 'string') {
    merged.manualCorrect = manualCorrectOf(merged.manualVerdict);
  }
  return merged;
}

function sanitizeRun(key, raw, verdictSets) {
  if (!raw || typeof raw !== 'object') return null;
  const items = Array.isArray(raw.items)
    ? raw.items.map((item) => sanitizeItem(item, verdictSets)).filter(Boolean)
    : [];
  return {
    runId: typeof raw.runId === 'string' ? raw.runId : RUN_IDS[key],
    scenario: typeof raw.scenario === 'string' ? raw.scenario : SCENARIO_NAMES[key],
    status: typeof raw.status === 'string' ? raw.status : 'unknown',
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : null,
    finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : null,
    durationSeconds: Number.isFinite(raw.durationSeconds) ? raw.durationSeconds : null,
    items,
    aggregates: raw.aggregates && typeof raw.aggregates === 'object' ? raw.aggregates : null,
    gates: raw.gates && typeof raw.gates === 'object' ? raw.gates : null,
    reportStats: raw.reportStats && typeof raw.reportStats === 'object' ? raw.reportStats : null,
  };
}

function sanitizeRuntimeSummary(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const items = Array.isArray(raw.items)
    ? raw.items.map((item) => sanitizeItem(item, null)).filter(Boolean)
    : [];
  return {
    schemaVersion: 1,
    provenance: 'imported-runtime-summary',
    runId: typeof raw.runId === 'string' ? raw.runId : null,
    scenario: typeof raw.scenario === 'string' ? raw.scenario : null,
    status: typeof raw.status === 'string' ? raw.status : 'unknown',
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : null,
    finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : null,
    progress: raw.progress && typeof raw.progress === 'object' ? raw.progress : null,
    items,
    aggregates: raw.aggregates && typeof raw.aggregates === 'object' ? raw.aggregates : null,
    gates: raw.gates && typeof raw.gates === 'object' ? raw.gates : null,
    errorCodes: Array.isArray(raw.errorCodes)
      ? raw.errorCodes.map((entry) => ({
        itemId: entry?.itemId ?? null,
        questionId: entry?.questionId ?? null,
        kind: entry?.kind ?? null,
        code: entry?.code ?? null,
        diagnostic: entry?.diagnostic ?? null,
      }))
      : [],
  };
}

function sanitizeHeadline(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const result = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
      result[key] = value;
    }
  }
  return result;
}

function sanitizeComparison(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const clean = {};
  for (const key of ['control', 'traps', 'classification', 'trapClassification', 'speed']) {
    if (!Object.hasOwn(raw, key)) continue;
    clean[key] = raw[key];
  }
  return clean;
}

function sanitizeContextStrategies(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const clean = {};
  for (const key of ['baseline', 'strategies', 'truncation', 'note']) {
    if (!Object.hasOwn(raw, key)) continue;
    clean[key] = raw[key];
  }
  return clean;
}

function sanitizeEnvironment(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const clean = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      clean[key] = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      clean[key] = value;
    }
  }
  return clean;
}

export function defaultImportPaths(projectRoot) {
  const resolveEnv = (value, fallback) => {
    if (typeof value !== 'string' || value.length === 0) return fallback;
    return path.isAbsolute(value) ? value : path.resolve(projectRoot, value);
  };
  return {
    reportPath: resolveEnv(
      process.env.DAY28_IMPORT_REPORT,
      path.join(projectRoot, 'public-index', 'reports', 'day28-results.json'),
    ),
    runsDir: resolveEnv(
      process.env.DAY28_IMPORT_RUNS_DIR,
      path.join(projectRoot, 'public-index', 'runs'),
    ),
    fixturePath: path.join(
      projectRoot,
      'packages',
      'dsh-day28-minimal-gateway',
      'test',
      'fixtures',
      'day28-public-results.json',
    ),
  };
}

async function readRuntimeSummaries(runsDir) {
  let entries;
  try {
    entries = await fs.readdir(runsDir, { withFileTypes: true });
  } catch (_) {
    return { summaries: [], bytes: Buffer.alloc(0), files: [] };
  }
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort();
  const summaries = [];
  const buffers = [];
  const files = [];
  for (const name of names) {
    try {
      const raw = await fs.readFile(path.join(runsDir, name), 'utf8');
      const parsed = JSON.parse(raw);
      const sanitized = sanitizeRuntimeSummary(parsed);
      if (!sanitized) continue;
      summaries.push(sanitized);
      buffers.push(Buffer.from(raw));
      files.push(name);
    } catch (_) {
      // A corrupt runtime summary is ignored; it is not a run.
    }
  }
  return { summaries, bytes: Buffer.concat(buffers), files };
}

/**
 * Import manager. One instance per gateway process.
 */
export class Day28Importer {
  constructor(options = {}) {
    if (typeof options.projectRoot !== 'string' || options.projectRoot.length === 0) {
      throw new Error('Day28Importer: projectRoot обязателен');
    }
    if (typeof options.home !== 'string' || options.home.length === 0) {
      throw new Error('Day28Importer: home обязателен');
    }
    const paths = defaultImportPaths(options.projectRoot);
    this.projectRoot = options.projectRoot;
    this.home = options.home;
    this.reportPath = options.reportPath ?? paths.reportPath;
    this.runsDir = options.runsDir ?? paths.runsDir;
    this.fixturePath = options.fixturePath ?? paths.fixturePath;
    // The synthetic fixture is a test oracle, never a production baseline.
    // Only an explicit caller (tests) may let it stand in for a missing report.
    this.allowFixture = options.allowFixture === true;
    this.now = options.now ?? (() => new Date().toISOString());
    this.root = path.join(options.home, 'day28-minimal-rag');
    this.importedDir = path.join(this.root, 'imported');
    this.runtimeDir = path.join(this.root, 'runtime');
    this.current = null;
    this.state = {
      state: 'idle',
      imported: false,
      importId: null,
      importedAt: null,
      provenance: null,
      source: null,
      sourceSha256: null,
      error: null,
      counts: { localControl: 0, localTraps: 0, cloud: 0, contextVariants: 0 },
      runtimeSummaries: 0,
      runtimeFiles: [],
    };
  }

  async readSource() {
    const candidates = [{ file: this.reportPath, fallback: false }];
    if (this.allowFixture) candidates.push({ file: this.fixturePath, fallback: true });
    for (const candidate of candidates) {
      if (candidate.fallback) {
        candidate.provenance = 'imported-fixture';
      } else {
        candidate.provenance = path.resolve(candidate.file) === path.resolve(this.fixturePath)
          ? 'imported-fixture'
          : 'imported-day28-report';
      }
      try {
        const buffer = await fs.readFile(candidate.file);
        const json = JSON.parse(buffer.toString('utf8'));
        return {
          bytes: buffer,
          json,
          file: candidate.file,
          source: this.relative(candidate.file),
          provenance: candidate.provenance,
          sha256: sha256(buffer),
        };
      } catch (error) {
        if (!candidate.fallback) continue;
        return {
          error: `нет доступного источника Day28: ${error?.code ?? error?.message ?? error}`,
        };
      }
    }
    return { error: 'нет доступного источника Day28' };
  }

  relative(file) {
    const relative = path.relative(this.projectRoot, file);
    return relative.startsWith('..') ? relative : `./${relative}`;
  }

  importIdFor(source, runtimeBytes) {
    const hash = createHash('sha256');
    hash.update(source.bytes);
    hash.update(Buffer.from('\u0000day28-runtime\u0000'));
    hash.update(runtimeBytes ?? Buffer.alloc(0));
    return hash.digest('hex');
  }

  async buildStore(source, runtime, importId) {
    const raw = source.json;
    const verdictSets = sanitizeVerdictSets(raw?.manualReview?.verdictSets);
    const runs = {};
    const counts = { localControl: 0, localTraps: 0, cloud: 0, contextVariants: 0 };
    const sourceRunIds = {};
    for (const key of RUN_KEYS) {
      const run = sanitizeRun(key, raw?.runs?.[key], verdictSets);
      if (!run) continue;
      runs[key] = run;
      counts[key] = run.items.length;
      sourceRunIds[key] = run.runId;
    }
    return {
      schemaVersion: 1,
      importId,
      provenance: source.provenance,
      source: source.source,
      sourceSha256: source.sha256,
      importedAt: this.now(),
      sourceRunIds,
      environment: sanitizeEnvironment(raw?.environment),
      reportRevision: Number.isInteger(raw?.reportRevision) ? raw.reportRevision : null,
      generatedAt: typeof raw?.generatedAt === 'string' ? raw.generatedAt : null,
      counts,
      runs,
      runtimeRuns: runtime.summaries,
      runtimeFiles: runtime.files,
      contextStrategies: sanitizeContextStrategies(raw?.contextStrategies),
      comparison: sanitizeComparison(raw?.comparison),
      manualReview: { verdictSets },
      headline: sanitizeHeadline(raw?.headline),
    };
  }

  async loadFile(file) {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    if (parsed?.schemaVersion !== 1 || typeof parsed?.importId !== 'string') {
      throw new Error('imported store: неверная схема');
    }
    return parsed;
  }

  async latestImportedFile() {
    let entries;
    try {
      entries = await fs.readdir(this.importedDir, { withFileTypes: true });
    } catch (_) {
      return null;
    }
    const files = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort();
    if (files.length === 0) return null;
    return path.join(this.importedDir, files.at(-1));
  }

  storeFile(importId) {
    return path.join(this.importedDir, `${importId}.json`);
  }

  async writeRuntime(runtime) {
    if (runtime.summaries.length === 0) return;
    await fs.mkdir(this.runtimeDir, { recursive: true });
    for (const summary of runtime.summaries) {
      if (!summary.runId) continue;
      const file = path.join(this.runtimeDir, `${summary.runId}.json`);
      const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(temporary, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
      await fs.rename(temporary, file);
    }
  }

  async importNow({ force = false } = {}) {
    this.state = { ...this.state, state: 'importing', error: null };
    const source = await this.readSource();
    if (source.error) {
      // Offline fallback: a previously imported self-contained store still
      // renders the table and is labelled as historical.
      const existing = await this.latestImportedFile();
      if (existing) {
        try {
          this.current = await this.loadFile(existing);
          this.state = this.readyState(this.current, { reused: true });
          return { imported: true, reused: true, store: this.current };
        } catch (_) {
          // fall through to unavailable
        }
      }
      this.current = null;
      this.state = {
        ...this.state,
        state: 'unavailable',
        imported: false,
        error: source.error,
      };
      return { imported: false, error: source.error };
    }

    const runtime = await readRuntimeSummaries(this.runsDir);
    const importId = this.importIdFor(source, runtime.bytes);
    const file = this.storeFile(importId);
    if (!force) {
      try {
        this.current = await this.loadFile(file);
        this.state = this.readyState(this.current, { reused: true });
        return { imported: true, reused: true, store: this.current };
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          // Corrupt store: rebuild it from the read-only source.
        }
      }
    }
    const store = await this.buildStore(source, runtime, importId);
    await fs.mkdir(this.importedDir, { recursive: true });
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    await fs.rename(temporary, file);
    await this.writeRuntime(runtime);
    this.current = store;
    this.state = this.readyState(store, { reused: false });
    return { imported: true, reused: false, store };
  }

  readyState(store, { reused = false } = {}) {
    return {
      state: 'ready',
      imported: true,
      importId: store.importId,
      importedAt: store.importedAt,
      provenance: store.provenance,
      source: store.source,
      sourceSha256: store.sourceSha256,
      error: null,
      counts: store.counts ?? { localControl: 0, localTraps: 0, cloud: 0, contextVariants: 0 },
      runtimeSummaries: Array.isArray(store.runtimeRuns) ? store.runtimeRuns.length : 0,
      runtimeFiles: Array.isArray(store.runtimeFiles) ? store.runtimeFiles : [],
      reused,
      sourceRunIds: store.sourceRunIds ?? {},
    };
  }

  async clearImported() {
    await fs.rm(this.importedDir, { recursive: true, force: true });
    await fs.rm(this.runtimeDir, { recursive: true, force: true });
    this.current = null;
    this.state = {
      ...this.state,
      state: 'empty',
      imported: false,
      importId: null,
      importedAt: null,
      provenance: null,
      source: null,
      sourceSha256: null,
      counts: { localControl: 0, localTraps: 0, cloud: 0, contextVariants: 0 },
      runtimeSummaries: 0,
      runtimeFiles: [],
    };
    return { cleared: true };
  }

  get store() {
    return this.current;
  }
}
