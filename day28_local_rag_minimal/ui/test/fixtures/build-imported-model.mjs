/**
 * Test-only fixture builder.
 *
 * Reads the real (read-only) Day 28 report and derives the `/results` model
 * shape from docs/day28-minimal-contract.md §7.8. It intentionally lives under
 * ui/test and is never used at runtime: production model comes from backend
 * `table-model.js` via GET /day28-minimal/api/results.
 *
 * It also proves the numbers in the UI are computed from run JSON, not typed
 * into HTML/JS constants.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { buildAnswersView } from '../../../packages/dsh-day28-minimal-gateway/src/table-model.js';

export const DEFAULT_REPORT_PATH = fileURLToPath(
  new URL('../../../../day28_local_rag/reports/day28-results.json', import.meta.url),
);

const STRATEGIES = ['full', 'topk3', 'truncate', 'extractive'];
const TOP_K = { full: 5, topk3: 3, truncate: 5, extractive: 5 };

function mean(values) {
  const nums = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  if (nums.length === 0) return null;
  return nums.reduce((sum, value) => sum + value, 0) / nums.length;
}

function sum(values) {
  return values.reduce((total, value) => total + (typeof value === 'number' ? value : 0), 0);
}

function isCorrectVerdict(verdict) {
  return verdict === 'correct' || verdict === 'abstain_correct';
}

function manualOf(item) {
  const verdict = item.manualVerdict ?? null;
  const correct = item.manualCorrect != null ? Boolean(item.manualCorrect) : isCorrectVerdict(verdict);
  return { verdict, score: item.manualScore ?? null, correct };
}

export function sideFromItem(item, { kind }) {
  const manual = manualOf(item);
  return {
    present: true,
    status: item.status,
    errorCode: item.errorCode ?? null,
    lastFormatError: item.lastFormatError ?? null,
    chunks: {
      used: item.chunksUsed,
      requested: item.chunksRequested,
      dropped: item.chunksDropped,
      truncated: item.chunksTruncated,
    },
    promptTokens: item.promptTokens,
    promptTokensSource: item.promptTokensSource,
    utilization: item.utilization,
    headroomTokens: item.headroomTokens,
    contextFit: item.budgetFits,
    truncated: item.chunksTruncated,
    formatOk: item.formatOk,
    quotes: {
      verified: item.verifiedQuoteCount ?? 0,
      draft: item.draftQuoteCount ?? 0,
      verification: item.quoteVerification ?? 'none',
    },
    retries: { count: item.retryCount ?? 0, codes: item.retryCodes ?? [] },
    abstain: { value: item.status === 'abstain', reason: item.abstainReason ?? null },
    fabricated: kind === 'trap' ? item.status === 'answered' : null,
    abstainCorrect: manual.verdict === 'abstain_correct',
    clarification: Boolean(item.clarificationPresent),
    semantic: item.semanticMatch == null
      ? null
      : { match: item.semanticMatch, pass: Boolean(item.semanticMatchPass) },
    manual,
    latencyMs: item.durationMs,
    ttftMs: item.ttftMs,
    verdict: manual.verdict ?? (item.status === 'error' ? 'error' : item.status),
  };
}

export function classify(local, cloud) {
  if (!cloud || cloud.present === false) return 'cloudNotRun';
  const localError = local?.status === 'error';
  const cloudError = cloud?.status === 'error';
  const localCorrect = local?.manual?.correct === true;
  const cloudCorrect = cloud?.manual?.correct === true;
  if (localError && cloudError) return 'bothError';
  if (localCorrect) return 'localEnough';
  if (cloudCorrect) return 'cloudNeeded';
  return 'bothWrong';
}

function pairRows(localItems, cloudItems, kind) {
  const cloudById = new Map(cloudItems.map((item) => [item.itemId, item]));
  return localItems.map((item) => {
    const cloudItem = cloudById.get(item.itemId);
    const local = sideFromItem(item, { kind });
    const cloud = cloudItem
      ? sideFromItem(cloudItem, { kind })
      : { present: false, missingReason: 'cloud_not_run' };
    const localVerdict = local.manual.verdict ?? local.status;
    const cloudVerdict = cloud.manual?.verdict ?? cloud.status;
    return {
      id: item.itemId,
      type: kind,
      provenance: 'imported',
      local,
      cloud,
      comparison: {
        classification: classify(local, cloud),
        localEnough: local.manual.correct,
        cloudCorrect: cloud.manual?.correct === true,
        localVerdict,
        cloudVerdict,
      },
    };
  });
}

function strategyRow(report, name) {
  const aggregate = report.contextStrategies?.strategies?.[name] ?? {};
  const items = report.runs.contextVariants.items.filter((item) => item.strategy === name);
  const attempted = aggregate.attempted ?? items.length;
  const complete = aggregate.complete === true;
  const status = attempted === 0 ? 'not_run' : complete ? 'complete' : 'partial';
  const correct = status === 'not_run' ? null : (aggregate.manualCorrectCount ?? 0);
  const byId = items.map((item) => {
    const manual = manualOf(item);
    return {
      id: item.questionId,
      status: item.status,
      promptTokens: item.promptTokens ?? null,
      contextFit: item.budgetFits ?? null,
      formatOk: item.formatOk ?? null,
      retries: item.retryCount ?? 0,
      manualVerdict: manual.verdict,
      latencyMs: item.durationMs ?? null,
    };
  });
  const promptTokensSource = items.find((item) => item.promptTokensSource)?.promptTokensSource ?? 'native';
  const formatOkItems = items.filter((item) => item.formatOk === true);
  const lostIds = status === 'complete' ? aggregate.lostCorrectIds ?? [] : [];
  const gainedIds = status === 'complete' ? aggregate.gainedCorrectIds ?? [] : [];

  return {
    strategy: name,
    baseline: name === 'full',
    status,
    provenance: 'imported',
    attempted,
    planned: 10,
    evaluated: aggregate.evaluated ?? null,
    errors: aggregate.errors ?? null,
    topK: TOP_K[name],
    chunks: {
      mean: mean(items.map((item) => item.chunksUsed)),
      truncated: sum(items.map((item) => item.chunksTruncated)),
      dropped: sum(items.map((item) => item.chunksDropped)),
    },
    promptTokens: {
      mean: aggregate.meanAllPromptTokens ?? aggregate.meanPromptTokens ?? null,
      max: aggregate.maxAllPromptTokens ?? aggregate.maxPromptTokens ?? null,
      source: promptTokensSource,
    },
    contextFit: {
      count: items.filter((item) => item.budgetFits === true).length,
      planned: 10,
    },
    formatOk: {
      count: formatOkItems.length,
      rate: items.length ? formatOkItems.length / items.length : null,
    },
    quotes: {
      verified: sum(items.map((item) => item.verifiedQuoteCount)),
      draft: sum(items.map((item) => item.draftQuoteCount)),
    },
    retries: {
      items: items.filter((item) => (item.retryCount ?? 0) > 0).length,
      total: sum(items.map((item) => item.retryCount)),
    },
    latency: { meanMs: aggregate.meanDurationMs ?? null },
    manual: {
      correct,
      planned: 10,
      evaluated: aggregate.evaluated ?? null,
      complete: aggregate.manualComplete === true,
      basis: 'manual',
    },
    lostVsFull: { ids: status === 'complete' ? lostIds : [], count: status === 'complete' ? lostIds.length : null },
    gainedVsFull: { ids: status === 'complete' ? gainedIds : [], count: status === 'complete' ? gainedIds.length : null },
    byId,
  };
}

export function buildImportedModel(reportPath = DEFAULT_REPORT_PATH) {
  const bytes = readFileSync(reportPath);
  const report = JSON.parse(bytes.toString('utf8'));
  const sourceSha256 = createHash('sha256').update(bytes).digest('hex');

  const localControlItems = report.runs.localControl.items;
  const localTrapItems = report.runs.localTraps.items;
  const cloudItems = report.runs.cloud.items;
  const cloudControlItems = cloudItems.filter((item) => item.kind === 'control');
  const cloudTrapItems = cloudItems.filter((item) => item.kind === 'trap');

  const controlRows = pairRows(localControlItems, cloudControlItems, 'control');
  const trapRows = pairRows(localTrapItems, cloudTrapItems, 'trap');
  const variantRows = STRATEGIES.map((name) => strategyRow(report, name));

  const manualCorrectCount = (items) => items.filter((item) => manualOf(item).correct).length;
  const abstainCorrectCount = (items) => items.filter((item) => item.manualVerdict === 'abstain_correct').length;
  const fabricatedCount = (items) => items.filter((item) => item.status === 'answered').length;
  const evaluatedCount = (items) => items.filter((item) => item.status !== 'error').length;
  const retrySummary = (items) => ({
    items: items.filter((item) => (item.retryCount ?? 0) > 0).length,
    total: sum(items.map((item) => item.retryCount)),
  });
  const fitSummary = (items) => ({
    fit: items.filter((item) => item.budgetFits === true).length,
    planned: items.length,
  });
  const meanDuration = (items) => mean(items.map((item) => item.durationMs));

  // The Day 28 report uses the run aggregate (evaluated items) for local and
  // `headline.cloudControlMeanMs` (answered cloud items) for cloud; keep that
  // documented basis so the summary matches the contract §7.5 values.
  const localControlMeanMs = report.runs.localControl.aggregates?.latency?.meanDurationMs
    ?? meanDuration(localControlItems);
  const cloudControlMeanMs = report.headline?.cloudControlMeanMs
    ?? meanDuration(cloudControlItems);
  const ratioLocalVsCloud = localControlMeanMs != null && cloudControlMeanMs
    ? localControlMeanMs / cloudControlMeanMs
    : null;

  const headline = {
    localControl: {
      correct: manualCorrectCount(localControlItems),
      planned: 10,
      evaluated: evaluatedCount(localControlItems),
      basis: 'manual',
      complete: report.runs.localControl.manual?.control?.complete === true,
    },
    cloudControl: {
      correct: manualCorrectCount(cloudControlItems),
      planned: 10,
      evaluated: evaluatedCount(cloudControlItems),
      basis: 'manual',
      complete: report.runs.cloud.manual?.control?.complete === true,
    },
    localTraps: {
      abstainCorrect: abstainCorrectCount(localTrapItems),
      planned: 5,
      fabricated: fabricatedCount(localTrapItems),
      complete: report.runs.localTraps.manual?.trap?.complete === true,
    },
    cloudTraps: {
      abstainCorrect: abstainCorrectCount(cloudTrapItems),
      planned: 5,
      fabricated: fabricatedCount(cloudTrapItems),
      complete: report.runs.cloud.manual?.trap?.complete === true,
    },
    variants: Object.fromEntries(variantRows.map((row) => [row.strategy, {
      correct: row.manual.correct,
      planned: row.manual.planned,
      evaluated: row.manual.evaluated,
      attempted: row.attempted,
      status: row.status,
    }])),
    retries: {
      localControl: { present: true, ...retrySummary(localControlItems) },
      localTraps: { present: true, ...retrySummary(localTrapItems) },
      cloud: { present: true, ...retrySummary(cloudItems) },
    },
    contextFit: {
      localControl: fitSummary(localControlItems),
      localTraps: fitSummary(localTrapItems),
      cloud: fitSummary(cloudItems),
    },
    latency: {
      localControlMeanMs,
      cloudControlMeanMs,
      ratioLocalVsCloudControl: ratioLocalVsCloud,
    },
  };

  const countClasses = (rows) => {
    const counts = { localEnough: 0, cloudNeeded: 0, bothWrong: 0, bothError: 0, cloudNotRun: 0 };
    for (const row of rows) counts[row.comparison.classification] += 1;
    return counts;
  };
  headline.comparisonCounts = {
    control: countClasses(controlRows),
    traps: countClasses(trapRows),
  };

  const runScenarios = {
    localControl: 'local-control',
    localTraps: 'local-traps',
    cloud: 'cloud',
    contextVariants: 'context-variants',
  };
  const errors = Object.entries(report.runs).flatMap(([runKey, run]) => (run.items ?? [])
    .filter((item) => item.status === 'error')
    .map((item) => ({
      scenario: runScenarios[runKey] ?? runKey,
      runId: run.runId ?? null,
      itemId: item.itemId ?? null,
      questionId: item.questionId ?? null,
      kind: item.kind ?? null,
      code: item.errorCode ?? null,
    })));

  const model = {
    ok: true,
    schemaVersion: 2,
    generatedAt: report.regeneratedAt ?? report.generatedAt,
    view: 'imported',
    imported: true,
    provenance: {
      kind: 'imported-day28-report',
      importId: `sha256:${sourceSha256.slice(0, 32)}`,
      importedAt: report.regeneratedAt ?? report.generatedAt,
      sourceReport: '../day28_local_rag/reports/day28-results.json',
      sourceReportSha256: sourceSha256,
      sourceRunIds: {
        localControl: report.runs.localControl.runId,
        localTraps: report.runs.localTraps.runId,
        cloud: report.runs.cloud.runId,
        contextVariants: report.runs.contextVariants.runId,
      },
      note: 'historical Day 28 run; not a new run',
    },
    progress: {
      active: false,
      runId: null,
      scenario: null,
      completed: 0,
      total: 0,
      currentItemId: null,
      phase: 'idle',
    },
    headline,
    consistency: { ok: true, checkedAgainst: 'day28-results', diffs: [] },
    control: {
      columns: controlRows.length ? Object.keys(controlRows[0].local) : [],
      rows: controlRows,
    },
    traps: {
      columns: trapRows.length ? Object.keys(trapRows[0].local) : [],
      rows: trapRows,
    },
    variants: {
      columns: Object.keys(variantRows[0]),
      rows: variantRows,
    },
    comparison: {
      control: controlRows.map((row) => ({
        id: row.id,
        localVerdict: row.comparison.localVerdict,
        cloudVerdict: row.comparison.cloudVerdict,
        classification: row.comparison.classification,
      })),
      traps: trapRows.map((row) => ({
        id: row.id,
        localVerdict: row.comparison.localVerdict,
        cloudVerdict: row.comparison.cloudVerdict,
        classification: row.comparison.classification,
      })),
      speed: {
        localControlMeanMs,
        cloudControlMeanMs,
        ratioLocalVsCloudControl: ratioLocalVsCloud,
      },
    },
    errors,
  };
  // Additive answers model, computed by the same gateway function as `/results`
  // so the UI tests render the real compact contract, not a second aggregation.
  model.answers = buildAnswersView(model);
  return model;
}

export default buildImportedModel;
