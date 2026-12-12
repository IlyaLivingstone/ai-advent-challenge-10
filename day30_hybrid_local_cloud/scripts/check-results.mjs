/**
 * Results check: recompute aggregates/proof/ablation from privacy-safe raw JSON
 * and fail on any mismatch. With no raw files (t2) it runs the same verification
 * over a temporary four-scenario fake-provider dataset.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { APP_ROOT, loadConfig } from '../src/config.js';
import { aggregateRecords, computeAblation } from '../src/metrics.js';
import { createStore } from '../src/store.js';
import { createRouter } from '../src/router.js';
import { createScenarioRunner } from '../src/scenarios.js';
import { createFakeProviders } from '../test/helpers/fake-providers.js';
import { RAW_SCHEMA, proofFromRecords, rawRunDocument } from '../src/export.js';

const config = loadConfig();
const problems = [];
const expect = (condition, message) => {
  if (!condition) problems.push(message);
};

function assertDeepEqual(actual, expected, label) {
  try {
    assert.deepStrictEqual(actual, expected);
  } catch (error) {
    problems.push(`${label} mismatch: ${error.message}`);
  }
}

function privacyScan(document) {
  const serialized = JSON.stringify(document);
  const forbidden = [
    'ivan.testov@example.com',
    '+7 000 000-00-00',
    '0000 0000 0000 0000',
    'sk-test-000000000000000000000000',
    'Детерминированный тестовый ответ',
  ];
  for (const needle of forbidden) {
    expect(!serialized.includes(needle), `raw ${document.run_id}: contains forbidden text ${JSON.stringify(needle)}`);
  }
  for (const frozen of config.requests.requests) {
    expect(
      !serialized.includes(frozen.question.slice(0, 30)),
      `raw ${document.run_id}: contains question text for ${frozen.id}`,
    );
  }
  for (const record of document.records) {
    expect(!('answer' in record), `raw ${document.run_id}/${record.id}: answer field present`);
    expect(!('question' in record), `raw ${document.run_id}/${record.id}: question field present`);
    expect(!('context_text' in record), `raw ${document.run_id}/${record.id}: context text present`);
    expect(config.requestsById.has(record.id), `raw ${document.run_id}: unknown request id ${record.id}`);
    expect(['local', 'cloud', 'none'].includes(record.route), `raw ${document.run_id}/${record.id}: bad route`);
  }
}

function verifyDocuments(documents) {
  const cloudDocument = documents
    .filter((document) => document.scenario === 'cloud-only' && document.status === 'completed')
    .sort((a, b) => String(b.finished_at ?? '').localeCompare(String(a.finished_at ?? '')))[0] ?? null;

  for (const document of documents) {
    expect(document.schema === RAW_SCHEMA, `${document.run_id}: schema ${document.schema}`);
    expect(Array.isArray(document.records), `${document.run_id}: records must be an array`);
    expect(document.records.length === document.proof.records, `${document.run_id}: proof.records mismatch`);
    if (document.status === 'completed') {
      expect(document.records.length === 20, `${document.run_id}: completed run has ${document.records.length}/20`);
    }
    privacyScan(document);

    const baselineRecords = document.scenario === 'cloud-only'
      ? document.records
      : cloudDocument?.records ?? null;
    const recomputed = aggregateRecords(document.records, { config, baselineRecords });
    const storedBaselineAvailable = document.aggregate.all_cloud_baseline?.status === 'available';
    if (storedBaselineAvailable) {
      // Full comparison: the run-local numbers and the cross-run baseline were
      // both available when the raw file was exported.
      assertDeepEqual(recomputed, document.aggregate, `${document.run_id}: aggregate`);
    } else {
      // A local-only/offline raw file may have been exported before the
      // cloud-only run existed. Its cross-run baseline/savings fields are then
      // legitimately unavailable; compare every run-local field and recompute
      // the baseline separately from the cloud-only raw file.
      const stripCrossRun = (aggregate) => {
        const copy = { ...aggregate };
        delete copy.all_cloud_baseline;
        delete copy.savings;
        return copy;
      };
      assertDeepEqual(stripCrossRun(recomputed), stripCrossRun(document.aggregate), `${document.run_id}: run-local aggregate`);
      if (recomputed.all_cloud_baseline.status === 'available') {
        const baseline = recomputed.all_cloud_baseline;
        console.log(
          `[check:results] ${document.run_id}: baseline recomputed from cloud-only raw `
          + `(${baseline.cloud_cost_usd} USD, n=${baseline.n_non_private}, `
          + `${baseline.successful_count} success, ${baseline.failed_count} failed`
          + `${baseline.failed_ids.length ? `: ${baseline.failed_ids.join(',')}` : ''})`,
        );
      }
    }

    const proof = proofFromRecords(document, document.records);
    assertDeepEqual(proof, document.proof, `${document.run_id}: proof`);

    if (cloudDocument) {
      // The stored snapshot may predate the cloud-only run (early export), but
      // recomputing from all raw files must produce the 16-request baseline.
      const baseline = recomputed.all_cloud_baseline;
      expect(baseline.status === 'available', `${document.run_id}: recomputed all-cloud baseline unavailable`);
      if (baseline.status === 'available') {
        expect(baseline.n_non_private === 16, `${document.run_id}: baseline scope is not 16`);
        expect(baseline.privacy_holdout === 4, `${document.run_id}: privacy holdout is not 4`);
        expect(baseline.measured_count === 16, `${document.run_id}: baseline measured_count is not 16`);
        expect(Array.isArray(baseline.measured_ids) && baseline.measured_ids.length === 16, `${document.run_id}: baseline measured_ids`);
        expect(Array.isArray(baseline.missing_ids) && baseline.missing_ids.length === 0, `${document.run_id}: available baseline has missing_ids`);
        expect(Array.isArray(baseline.degraded_ids), `${document.run_id}: baseline degraded_ids missing`);
        expect(
          baseline.successful_count + baseline.failed_count === baseline.measured_count,
          `${document.run_id}: baseline success+failed != measured`,
        );
        const union = [...baseline.successful_ids, ...baseline.failed_ids].sort();
        const measured = [...baseline.measured_ids].sort();
        expect(
          JSON.stringify(union) === JSON.stringify(measured),
          `${document.run_id}: baseline successful/failed ids do not partition measured ids`,
        );
        expect(
          new Set(union).size === union.length,
          `${document.run_id}: baseline reports an id twice`,
        );
        // A failed attempt with a measured cost is included, not treated as missing.
        expect(
          Math.abs(
            (baseline.successful_cloud_cost_usd ?? 0)
            + (baseline.failed_cloud_cost_usd ?? 0)
            - baseline.cloud_cost_usd,
          ) < 1e-6,
          `${document.run_id}: baseline cost split does not add up`,
        );
        expect(
          Math.abs(baseline.cloud_cost_usd_full - baseline.cloud_cost_usd) < 1e-6,
          `${document.run_id}: baseline full precision cost mismatch`,
        );
        const failedWithZeroCost = baseline.failed_ids.filter((id) => {
          const record = document.records.find((entry) => entry.id === id)
            ?? cloudDocument.records.find((entry) => entry.id === id);
          return record && !Number.isFinite(record.cloud_cost_usd);
        });
        expect(failedWithZeroCost.length === 0, `${document.run_id}: failed ids without measured cost`);
      }
    }

    if (document.scenario === 'hybrid') {
      const savings = recomputed.savings;
      expect(savings.status === 'available', `${document.run_id}: hybrid savings unavailable: ${savings.reason}`);
      if (savings.status === 'available') {
        const baseline = recomputed.all_cloud_baseline;
        expect(
          savings.baseline_cloud_cost_usd === baseline.cloud_cost_usd,
          `${document.run_id}: savings baseline cost mismatch`,
        );
        expect(
          savings.hybrid_cloud_cost_usd === recomputed.cost.cloud_usd,
          `${document.run_id}: savings hybrid cost mismatch`,
        );
        const expectedUsd = Math.round(
          (baseline.cloud_cost_usd_full - savings.hybrid_cloud_cost_usd) * 1e6,
        ) / 1e6;
        expect(savings.usd === expectedUsd, `${document.run_id}: savings amount mismatch`);
        const expectedPct = Math.round(
          ((baseline.cloud_cost_usd_full - savings.hybrid_cloud_cost_usd) / baseline.cloud_cost_usd_full) * 10000,
        ) / 100;
        expect(savings.pct === expectedPct, `${document.run_id}: savings pct mismatch`);
        expect(
          Array.isArray(savings.hybrid_failed_attempt_ids),
          `${document.run_id}: savings failed attempt ids missing`,
        );
        expect(
          Array.isArray(savings.hybrid_degraded_ids),
          `${document.run_id}: savings degraded ids missing`,
        );
      }
    }

    if (document.scenario === 'offline') {
      const cloudAttempts = document.records.reduce((sum, record) => sum + record.cloud_attempts, 0);
      expect(cloudAttempts === 0, `${document.run_id}: offline cloud_attempts=${cloudAttempts}`);
      expect(
        document.records.every((record) => record.route === 'local'),
        `${document.run_id}: offline has non-local routes`,
      );
      const truncated = document.records.filter((record) => record.context_truncated_for_local);
      expect(truncated.length === 2, `${document.run_id}: offline truncated contexts=${truncated.length}`);
      expect(truncated.every((record) => record.degraded), `${document.run_id}: offline truncation not degraded`);
    }

    if (document.scenario === 'hybrid' && document.ablation) {
      if (!cloudDocument) {
        expect(document.ablation.available === false, `${document.run_id}: ablation without cloud-only must be unavailable`);
      } else {
        const recomputedAblation = computeAblation({
          hybridRecords: document.records,
          cloudOnlyRecords: cloudDocument.records,
          config,
        });
        // q20: the cloud-only attempt failed and the live hybrid returned the local
        // answer degraded. The derived default threshold must model that route,
        // otherwise consistency@0.75 would be false for the wrong reason.
        expect(
          recomputedAblation.available === true,
          `${document.run_id}: recomputed ablation unavailable: ${recomputedAblation.reason}`,
        );
        const defaultRow = recomputedAblation.default_row;
        if (defaultRow) {
          const liveLocal = document.records.filter((record) => record.route === 'local').map((record) => record.id);
          const liveCloudAttempts = document.records.filter((record) => (record.cloud_attempts ?? 0) > 0).length;
          const liveFallbackSuccess = document.records.filter(
            (record) => record.route === 'cloud' && record.reason === 'cloud_fallback_success',
          ).length;
          const liveDegradedFallback = document.records
            .filter((record) => record.reason === 'cloud_fallback_failed_local_degraded')
            .map((record) => record.id)
            .sort();
          expect(
            defaultRow.local_count === liveLocal.length,
            `${document.run_id}: ablation default local count ${defaultRow.local_count} != live ${liveLocal.length}`,
          );
          expect(
            defaultRow.fallbacks === liveCloudAttempts,
            `${document.run_id}: ablation default fallbacks ${defaultRow.fallbacks} != live ${liveCloudAttempts}`,
          );
          expect(
            defaultRow.fallback_success === liveFallbackSuccess,
            `${document.run_id}: ablation default successes ${defaultRow.fallback_success} != live ${liveFallbackSuccess}`,
          );
          expect(
            JSON.stringify([...defaultRow.degraded_local_ids].sort()) === JSON.stringify(liveDegradedFallback),
            `${document.run_id}: ablation degraded-local ids do not model the live failed fallback`,
          );
          expect(
            defaultRow.mismatch_ids_vs_live.length === 0,
            `${document.run_id}: ablation default routes differ from live: ${defaultRow.mismatch_ids_vs_live.join(',')}`,
          );
          expect(
            recomputedAblation.consistency?.valid === true,
            `${document.run_id}: ablation consistency@default is invalid`,
          );
          expect(
            defaultRow.cloud_cost_usd !== null,
            `${document.run_id}: ablation default cloud cost is not measured`,
          );
          if (defaultRow.cloud_cost_usd !== null) {
            const baseline = recomputed.all_cloud_baseline;
            const expectedUsd = Math.round(
              (baseline.cloud_cost_usd_full - defaultRow.cloud_cost_usd) * 1e6,
            ) / 1e6;
            expect(
              defaultRow.savings_usd === expectedUsd,
              `${document.run_id}: ablation default savings ${defaultRow.savings_usd} != ${expectedUsd}`,
            );
          }
        }
        if (document.ablation.available === false) {
          // The stored snapshot predates this v1.1 rule. Recomputation above is
          // authoritative; log rather than comparing an obsolete snapshot.
          console.log(
            `[check:results] ${document.run_id}: stored ablation unavailable (${document.ablation.reason}); `
            + 'v1.1 recomputation is available and consistent at 0.75',
          );
        } else {
          assertDeepEqual(recomputedAblation, document.ablation, `${document.run_id}: ablation`);
        }
      }
    }
  }

  return { cloudDocument };
}

async function collect(scenario) {
  const providers = createFakeProviders({
    config,
    envOffline: scenario === 'offline',
    cloudAvailable: scenario !== 'offline',
  });
  const store = createStore();
  const router = createRouter({ config, providers });
  const runner = createScenarioRunner({ config, router, store });
  const run = runner.start({ scenario });
  if (run.status === 'running') await once(run.emitter, 'done');
  return { run, providers };
}

async function selfTest() {
  const cloud = await collect('cloud-only');
  const hybrid = await collect('hybrid');
  const offline = await collect('offline');
  const localOnly = await collect('local-only');
  const cloudRecords = cloud.run.records;
  const ablation = computeAblation({
    hybridRecords: hybrid.run.records,
    cloudOnlyRecords: cloudRecords,
    config,
  });
  const documents = [
    { name: 'cloud-only', document: rawRunDocument(cloud.run, {
      aggregate: aggregateRecords(cloudRecords, { config, baselineRecords: cloudRecords }),
    }) },
    { name: 'hybrid', document: rawRunDocument(hybrid.run, {
      aggregate: aggregateRecords(hybrid.run.records, { config, baselineRecords: cloudRecords }),
      ablation,
    }) },
    { name: 'offline', document: rawRunDocument(offline.run, {
      aggregate: aggregateRecords(offline.run.records, { config, baselineRecords: cloudRecords }),
    }) },
    { name: 'local-only', document: rawRunDocument(localOnly.run, {
      aggregate: aggregateRecords(localOnly.run.records, { config, baselineRecords: cloudRecords }),
    }) },
    // Exported before the cloud-only run existed: cross-run baseline/savings and
    // ablation are legitimately unavailable in the stored snapshot.
    { name: 'local-only-early', document: rawRunDocument(localOnly.run, {
      aggregate: aggregateRecords(localOnly.run.records, { config, baselineRecords: null }),
    }) },
    { name: 'hybrid-early', document: rawRunDocument(hybrid.run, {
      aggregate: aggregateRecords(hybrid.run.records, { config, baselineRecords: null }),
      ablation: computeAblation({ hybridRecords: hybrid.run.records, cloudOnlyRecords: [], config }),
    }) },
  ];
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'day30-results-'));
  try {
    for (const entry of documents) {
      await fs.writeFile(
        path.join(tempDir, `${entry.name}.json`),
        `${JSON.stringify(entry.document, null, 2)}\n`,
        'utf8',
      );
    }
    const loaded = [];
    for (const file of (await fs.readdir(tempDir)).sort()) {
      loaded.push(JSON.parse(await fs.readFile(path.join(tempDir, file), 'utf8')));
    }
    verifyDocuments(loaded);
    if (problems.length > 0) {
      console.error(`check:results self-test failed with ${problems.length} problem(s):`);
      for (const problem of problems) console.error(`- ${problem}`);
      process.exit(1);
    }
    console.log(
      `results ok (self-test, fake providers): 4 scenarios, ${loaded.length} raw documents `
      + '(including pre-baseline exports), aggregates/proof/ablation recomputed, no texts in raw',
    );
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  let files = args.map((file) => path.resolve(APP_ROOT, file));
  if (files.length === 0) {
    const rawDir = path.join(APP_ROOT, 'reports/raw');
    try {
      const entries = await fs.readdir(rawDir);
      files = entries.filter((entry) => entry.endsWith('.json')).map((entry) => path.join(rawDir, entry));
    } catch {
      files = [];
    }
  }
  if (files.length === 0) {
    await selfTest();
    return;
  }
  const documents = [];
  for (const file of files.sort()) {
    let parsed;
    try {
      parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      console.error(`cannot read raw file ${file}: ${error.message}`);
      process.exit(1);
    }
    documents.push(parsed);
  }
  const { cloudDocument } = verifyDocuments(documents);
  if (problems.length > 0) {
    console.error(`check:results failed with ${problems.length} problem(s):`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  const baseline = cloudDocument
    ? aggregateRecords(cloudDocument.records, {
      config,
      baselineRecords: cloudDocument.records,
    }).all_cloud_baseline
    : null;
  const hybridDocument = documents
    .filter((document) => document.scenario === 'hybrid' && document.status === 'completed')
    .sort((a, b) => String(b.finished_at ?? '').localeCompare(String(a.finished_at ?? '')))[0] ?? null;
  if (cloudDocument && hybridDocument) {
    const hybridAggregate = aggregateRecords(hybridDocument.records, {
      config,
      baselineRecords: cloudDocument.records,
    });
    const ablation = computeAblation({
      hybridRecords: hybridDocument.records,
      cloudOnlyRecords: cloudDocument.records,
      config,
    });
    const defaultRow = ablation.default_row;
    console.log(
      `[check:results] hybrid savings=${hybridAggregate.savings.usd} USD `
      + `(${hybridAggregate.savings.pct}%), ablation@${ablation.default_threshold}: `
      + `local=${defaultRow?.local_count}/${defaultRow?.n}, fallbacks=${defaultRow?.fallbacks}, `
      + `success=${defaultRow?.fallback_success}, cloud_cost=${defaultRow?.cloud_cost_usd} USD, `
      + `degraded_local=${defaultRow?.degraded_local_ids?.join(',') || 'none'}, `
      + `consistency=${ablation.consistency?.valid}`,
    );
  }
  console.log(
    `results ok: ${documents.length} raw file(s), baseline=${
      baseline
        ? `available ${baseline.cloud_cost_usd} USD (${baseline.successful_count} success / ${baseline.failed_count} failed: ${baseline.failed_ids.join(',') || 'none'})`
        : 'unavailable'
    }, aggregates/proof/ablation recomputed, no texts in raw`,
  );
}

await main();
