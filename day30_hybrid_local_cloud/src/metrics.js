/**
 * Aggregates for one scenario run and the derived threshold ablation.
 *
 * v1.1: the all-cloud baseline is measured over all 16 non-private cloud
 * attempts (a failed attempt with a known cost is included with an explicit
 * failed id); derived ablation models a failed fallback as the degraded local
 * answer returned by live hybrid. Everything is recomputable from the
 * privacy-safe per-request records stored in memory / exported as raw JSON.
 * Percentages are always reported next to absolute counts and n.
 */
import { percentile, round } from './text.js';

function latencyStats(values) {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return { count: 0, mean_ms: null, p50_ms: null, p95_ms: null };
  const mean = finite.reduce((sum, value) => sum + value, 0) / finite.length;
  return {
    count: finite.length,
    mean_ms: round(mean, 1),
    p50_ms: round(percentile(finite, 50), 1),
    p95_ms: round(percentile(finite, 95), 1),
  };
}

function providerStats(records, provider) {
  const attempts = records
    .flatMap((record) => record.attempts ?? [])
    .filter((attempt) => attempt.provider === provider);
  return {
    attempts: attempts.length,
    latency: latencyStats(attempts.map((attempt) => attempt.latency_ms)),
    ttft: latencyStats(attempts.map((attempt) => attempt.ttft_ms)),
    prompt_tokens: attempts.reduce((sum, attempt) => sum + (attempt.prompt_tokens ?? 0), 0),
    completion_tokens: attempts.reduce((sum, attempt) => sum + (attempt.completion_tokens ?? 0), 0),
    estimated_token_attempts: attempts.filter((attempt) => attempt.token_source === 'estimated').length,
  };
}

function cloudAttemptOf(record) {
  return (record?.attempts ?? []).find((attempt) => attempt.provider === 'cloud') ?? null;
}

function cloudCostOf(record) {
  if (!record) return null;
  if (!record.cloud_attempts) return 0;
  return Number.isFinite(record.cloud_cost_usd) ? record.cloud_cost_usd : null;
}

/**
 * One measured cloud-only record. A failed attempt is still a measurement when
 * its cost is present: q20 (live weather) gets `cloud_invalid_uncertain`, but the
 * provider call happened and cost USD 0.0001941, so it belongs to the all-cloud
 * baseline as a failed attempt, not as a missing row.
 */
function cloudMeasurement(record) {
  const attempt = cloudAttemptOf(record);
  if (!attempt) {
    return { available: false, cost: null, success: false, failed: false, attempt: null, error: null };
  }
  const cost = Number.isFinite(record.cloud_cost_usd) ? record.cloud_cost_usd : null;
  const success = Boolean(
    cost !== null
    && !record.error
    && record.route === 'cloud'
    && attempt.validation?.valid !== false,
  );
  return {
    available: true,
    cost,
    success,
    failed: !success,
    attempt,
    route: record.route,
    error: record.error?.code ?? attempt.error ?? null,
  };
}

function baselineFromCloudOnly(cloudOnlyRecords, config) {
  const nonPrivateIds = config.requests.non_private_ids;
  const scope = 'cloud-only on 16 non-private requests';
  const base = {
    scope,
    n_non_private: nonPrivateIds.length,
    privacy_holdout: config.requests.private_ids.length,
    cloud_cost_usd: null,
  };
  if (!Array.isArray(cloudOnlyRecords) || cloudOnlyRecords.length === 0) {
    return { status: 'unavailable', reason: 'cloud_only_run_missing', ...base };
  }
  const byId = new Map(cloudOnlyRecords.map((record) => [record.id, record]));
  const missing = nonPrivateIds.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    return { status: 'unavailable', reason: 'cloud_only_run_incomplete', missing_ids: missing, ...base };
  }
  const measured = nonPrivateIds.map((id) => byId.get(id));
  const measurements = measured.map((record) => ({ record, measurement: cloudMeasurement(record) }));
  const unmeasured = measurements
    .filter(({ measurement }) => !measurement.available || measurement.cost === null)
    .map(({ record }) => record.id);
  if (unmeasured.length > 0) {
    // A model call whose cost is unknown is not measurable. This is explicit,
    // not silently treated as zero.
    return { status: 'unavailable', reason: 'cloud_measurements_missing', missing_ids: unmeasured, ...base };
  }

  const successful = measurements.filter(({ measurement }) => measurement.success);
  const failed = measurements.filter(({ measurement }) => measurement.failed);
  const cloudCost = measurements.reduce((sum, { measurement }) => sum + measurement.cost, 0);
  const successfulCost = successful.reduce((sum, { measurement }) => sum + measurement.cost, 0);
  const failedCost = failed.reduce((sum, { measurement }) => sum + measurement.cost, 0);
  const measuredRecords = measured;
  return {
    status: 'available',
    ...base,
    measured_count: measured.length,
    measured_ids: nonPrivateIds,
    missing_ids: [],
    degraded_ids: measured
      .filter((record) => record.degraded === true)
      .map((record) => record.id),
    successful_count: successful.length,
    successful_ids: successful.map(({ record }) => record.id),
    failed_count: failed.length,
    failed_ids: failed.map(({ record }) => record.id),
    cloud_cost_usd: round(cloudCost, 6),
    cloud_cost_usd_full: cloudCost,
    attempt_cost_usd: round(cloudCost, 6),
    successful_cloud_cost_usd: round(successfulCost, 6),
    failed_cloud_cost_usd: round(failedCost, 6),
    cost_rule: 'sum of measured cloud attempts for the 16 non-private requests, including failed attempts',
    latency: providerStats(measuredRecords, 'cloud').latency,
    tokens: {
      prompt: providerStats(measuredRecords, 'cloud').prompt_tokens,
      completion: providerStats(measuredRecords, 'cloud').completion_tokens,
    },
    estimated_token_attempts: providerStats(measuredRecords, 'cloud').estimated_token_attempts,
    note: 'A failed measured cloud attempt (q20 in the live run) is kept as a failed id, not as a successful cloud answer and not as a missing row.',
  };
}

function savingsFor(records, baseline, config) {
  if (records.length === 0 || records[0].mode !== 'hybrid') {
    // Contract §9.2 defines savings as baseline minus the HYBRID cloud cost on
    // the same 16 ids. Other scenarios report n/a instead of a misleading 100%.
    return { status: 'n/a', reason: 'not_hybrid', usd: null, pct: null };
  }
  if (!baseline || baseline.status !== 'available') {
    return { status: 'n/a', reason: baseline?.reason ?? 'baseline_unavailable', usd: null, pct: null };
  }
  const nonPrivateIds = config.requests.non_private_ids;
  const byId = new Map(records.map((record) => [record.id, record]));
  const missing = nonPrivateIds.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    return { status: 'incomplete', reason: 'run_incomplete', missing_ids: missing, usd: null, pct: null };
  }
  const measuredRecords = nonPrivateIds.map((id) => byId.get(id));
  let cloudCost = 0;
  for (const record of measuredRecords) {
    const cost = cloudCostOf(record);
    if (cost === null) {
      return { status: 'n/a', reason: 'cloud_cost_missing', missing_ids: [record.id], usd: null, pct: null };
    }
    cloudCost += cost;
  }
  // Use the unrounded baseline total for the difference, then round once for
  // the table: 0.0151569 - 0.0097605 = 0.0053964 -> 0.005396 (not 0.005397).
  const baselineCost = Number.isFinite(baseline.cloud_cost_usd_full)
    ? baseline.cloud_cost_usd_full
    : baseline.cloud_cost_usd;
  const savings = baselineCost - cloudCost;
  const failedAttemptIds = measuredRecords
    .filter((record) => {
      const measurement = cloudMeasurement(record);
      return measurement.available && !measurement.success;
    })
    .map((record) => record.id);
  return {
    status: 'available',
    n: nonPrivateIds.length,
    measured_ids: nonPrivateIds,
    baseline_cloud_cost_usd: round(baselineCost, 6),
    hybrid_cloud_cost_usd: round(cloudCost, 6),
    hybrid_attempted_ids: measuredRecords
      .filter((record) => record.cloud_attempts > 0)
      .map((record) => record.id),
    hybrid_failed_attempt_ids: failedAttemptIds,
    hybrid_degraded_ids: measuredRecords
      .filter((record) => record.degraded === true)
      .map((record) => record.id),
    baseline_successful_ids: baseline.successful_ids,
    baseline_failed_ids: baseline.failed_ids,
    usd: round(savings, 6),
    pct: baselineCost > 0 ? round((savings / baselineCost) * 100, 2) : null,
    cost_rule: 'baseline total minus the hybrid cloud cost over the same 16 measured attempts, including failed attempts',
  };
}

export function aggregateRecords(records, { config, baselineRecords = null } = {}) {
  const n = records.length;
  const routeCounts = { local: 0, cloud: 0, none: 0 };
  for (const record of records) {
    if (record.route in routeCounts) routeCounts[record.route] += 1;
    else routeCounts.none += 1;
  }
  const localRecords = records.filter((record) => record.route === 'local');
  const validatorFailures = {};
  let localErrors = 0;
  let cloudErrors = 0;
  for (const record of records) {
    for (const attempt of record.attempts ?? []) {
      if (attempt.error) {
        if (attempt.provider === 'local') localErrors += 1;
        else if (attempt.provider === 'cloud') cloudErrors += 1;
      }
      const failure = attempt.validation?.failure;
      if (failure?.code) validatorFailures[failure.code] = (validatorFailures[failure.code] ?? 0) + 1;
    }
    const topFailure = record.validator?.failure;
    const alreadyCounted = (record.attempts ?? []).some(
      (attempt) => attempt.validation?.failure?.code === topFailure?.code,
    );
    if (topFailure?.code && !alreadyCounted) {
      validatorFailures[topFailure.code] = (validatorFailures[topFailure.code] ?? 0) + 1;
    }
  }
  const localQuality = localRecords
    .map((record) => record.validator?.quality?.score)
    .filter((score) => Number.isFinite(score));
  const latency = {
    local: providerStats(records, 'local').latency,
    cloud: providerStats(records, 'cloud').latency,
  };
  const localStats = providerStats(records, 'local');
  const cloudStats = providerStats(records, 'cloud');
  const deviceRetained = records.reduce((sum, record) => sum + (record.device_retained_bytes ?? 0), 0);
  const cloudEgress = records.reduce((sum, record) => sum + (record.cloud_egress_bytes ?? 0), 0);
  const cloudIngress = records.reduce((sum, record) => sum + (record.cloud_ingress_bytes ?? 0), 0);
  const cloudCost = records.reduce((sum, record) => sum + (record.cloud_cost_usd ?? 0), 0);
  const baseline = baselineFromCloudOnly(baselineRecords, config);
  const savings = savingsFor(records, baseline, config);
  const dataDenominator = deviceRetained + cloudEgress;

  return {
    n,
    route_counts: routeCounts,
    local_share: {
      count: routeCounts.local,
      n,
      pct: n > 0 ? round((routeCounts.local / n) * 100, 2) : null,
    },
    cloud_share: {
      count: routeCounts.cloud,
      n,
      pct: n > 0 ? round((routeCounts.cloud / n) * 100, 2) : null,
    },
    fallbacks: records.filter((record) => record.mode === 'hybrid' && record.cloud_attempts > 0).length,
    fallback_success: records.filter(
      (record) => record.route === 'cloud' && record.reason === 'cloud_fallback_success',
    ).length,
    degraded: records.filter((record) => record.degraded).length,
    privacy_blocks: records.reduce((sum, record) => sum + (record.privacy_blocks ?? 0), 0),
    cancelled: records.filter((record) => record.cancelled).length,
    errors: {
      local: localErrors,
      cloud: cloudErrors,
      total: localErrors + cloudErrors,
      request_errors: records.filter((record) => record.error).length,
    },
    validator_failures: validatorFailures,
    latency,
    ttft: { local: localStats.ttft, cloud: cloudStats.ttft },
    tokens: {
      local: { prompt: localStats.prompt_tokens, completion: localStats.completion_tokens },
      cloud: { prompt: cloudStats.prompt_tokens, completion: cloudStats.completion_tokens },
      estimated_token_attempts: localStats.estimated_token_attempts + cloudStats.estimated_token_attempts,
    },
    cost: {
      cloud_usd: round(cloudCost, 6),
      local_usd: 0,
      total_usd: round(cloudCost, 6),
      currency: 'USD',
    },
    local_quality: {
      count: localQuality.length,
      mean_score: localQuality.length
        ? round(localQuality.reduce((sum, score) => sum + score, 0) / localQuality.length, 4)
        : null,
      min_score: localQuality.length ? round(Math.min(...localQuality), 4) : null,
    },
    data: {
      device_retained_bytes: deviceRetained,
      cloud_egress_bytes: cloudEgress,
      cloud_ingress_bytes: cloudIngress,
      device_retained_share:
        dataDenominator > 0 ? round(deviceRetained / dataDenominator, 4) : null,
    },
    all_cloud_baseline: baseline,
    savings,
  };
}

function localGatesPassed(validation) {
  if (!validation || validation.provider !== 'local') return false;
  if (validation.valid) return true;
  // A threshold failure means every hard gate passed; the score was just below
  // the live threshold. Other failures are real gate failures.
  return validation.failure?.gate === 'threshold' && Number.isFinite(validation.quality?.score);
}

function cloudValuesFor(record) {
  if (!record) return { available: false, cost: null, latency: null, tokens: null };
  const cloudAttempts = (record.attempts ?? []).filter((attempt) => attempt.provider === 'cloud');
  if (cloudAttempts.length === 0) return { available: false, cost: null, latency: null, tokens: null };
  return {
    available: true,
    cost: Number.isFinite(record.cloud_cost_usd) ? record.cloud_cost_usd : null,
    latency: cloudAttempts[0].latency_ms ?? null,
    tokens: {
      prompt: cloudAttempts[0].prompt_tokens ?? null,
      completion: cloudAttempts[0].completion_tokens ?? null,
    },
    error: cloudAttempts[0].error ?? null,
  };
}

/**
 * Counterfactual recalculation over saved measurements. No model call is made.
 *
 * v1.1 rule (live q20 case): a non-private request is local when the local gates
 * pass and score >= tau. Otherwise a cloud fallback is attempted in the derived
 * world using the measured cloud-only attempt for that id. If that measured
 * attempt failed (q20: cloud_invalid_uncertain) and the local answer exists, the
 * derived route is the degraded local answer exactly like the live hybrid run.
 * The failed attempt's measured cost is still counted: the call happened.
 */
export function computeAblation({ hybridRecords, cloudOnlyRecords, config }) {
  const ablation = config.routing.validator.ablation;
  const thresholds = ablation.thresholds;
  const defaultThreshold = ablation.default_marker;
  const base = {
    available: false,
    derived_from_saved_measurements: true,
    no_model_calls: true,
    label: ablation.label,
    thresholds,
    default_threshold: defaultThreshold,
  };
  if (!Array.isArray(hybridRecords) || hybridRecords.length === 0) {
    return { ...base, reason: 'hybrid_run_missing' };
  }
  if (!Array.isArray(cloudOnlyRecords) || cloudOnlyRecords.length === 0) {
    return { ...base, reason: 'cloud_only_run_missing' };
  }
  const nonPrivateIds = config.requests.non_private_ids;
  const cloudById = new Map(cloudOnlyRecords.map((record) => [record.id, record]));
  const cloudMissing = nonPrivateIds.filter((id) => !cloudById.has(id));
  if (cloudMissing.length > 0) {
    return { ...base, reason: 'cloud_only_run_incomplete', missing_ids: cloudMissing };
  }
  const cloudMeasurements = new Map(
    nonPrivateIds.map((id) => [id, cloudMeasurement(cloudById.get(id))]),
  );
  const unmeasured = nonPrivateIds.filter((id) => {
    const measurement = cloudMeasurements.get(id);
    return !measurement.available || measurement.cost === null;
  });
  if (unmeasured.length > 0) {
    return { ...base, reason: 'cloud_measurements_missing', missing_ids: unmeasured };
  }

  const baseline = baselineFromCloudOnly(cloudOnlyRecords, config);
  const rows = [];
  const derivedByThreshold = new Map();
  const liveRoutes = new Map(hybridRecords.map((record) => [record.id, record.route]));

  for (const tau of thresholds) {
    let localCount = 0;
    let localEligibleCount = 0;
    let fallbackAttempts = 0;
    let fallbackSuccess = 0;
    let cloudCost = 0;
    let cloudCostComplete = true;
    let savings = null;
    const servedLocalScores = [];
    const degradedLocalIds = [];
    const failedFallbackIds = [];
    const noAnswerIds = [];
    const routes = new Map();

    for (const record of hybridRecords) {
      const isPrivate = record.privacy?.private === true;
      const validation = record.validator;
      const gatesPass = localGatesPassed(validation);
      const score = validation?.quality?.score ?? null;
      const localEligible = isPrivate || (gatesPass && Number.isFinite(score) && score >= tau);

      if (localEligible) {
        routes.set(record.id, 'local');
        localCount += 1;
        localEligibleCount += 1;
        if (Number.isFinite(score)) servedLocalScores.push(score);
        continue;
      }

      fallbackAttempts += 1;
      const measurement = cloudMeasurements.get(record.id);
      if (!measurement || !measurement.available || measurement.cost === null) {
        cloudCostComplete = false;
        routes.set(record.id, 'none');
        noAnswerIds.push(record.id);
        continue;
      }
      cloudCost += measurement.cost;

      if (measurement.success) {
        routes.set(record.id, 'cloud');
        fallbackSuccess += 1;
      } else {
        failedFallbackIds.push(record.id);
        // The cloud fallback failed in the measured world. Live hybrid returns the
        // best local answer degraded when one exists; otherwise there is no answer.
        if (validation?.quality != null) {
          routes.set(record.id, 'local');
          localCount += 1;
          degradedLocalIds.push(record.id);
          if (Number.isFinite(score)) servedLocalScores.push(score);
        } else {
          routes.set(record.id, 'none');
          noAnswerIds.push(record.id);
        }
      }
    }

    if (baseline.status === 'available' && cloudCostComplete) {
      const baselineCost = Number.isFinite(baseline.cloud_cost_usd_full)
        ? baseline.cloud_cost_usd_full
        : baseline.cloud_cost_usd;
      savings = {
        usd: round(baselineCost - cloudCost, 6),
        pct: baselineCost > 0
          ? round(((baselineCost - cloudCost) / baselineCost) * 100, 2)
          : null,
      };
    }
    const mismatchIds = hybridRecords
      .filter((record) => routes.get(record.id) !== liveRoutes.get(record.id))
      .map((record) => record.id);
    derivedByThreshold.set(tau, routes);
    rows.push({
      threshold: tau,
      is_default: tau === defaultThreshold,
      local_count: localCount,
      local_eligible_count: localEligibleCount,
      local_share_pct: hybridRecords.length > 0
        ? round((localCount / hybridRecords.length) * 100, 2)
        : null,
      fallbacks: fallbackAttempts,
      fallback_success: fallbackSuccess,
      failed_fallback_ids: failedFallbackIds,
      degraded_local_count: degradedLocalIds.length,
      degraded_local_ids: degradedLocalIds,
      no_answer_ids: noAnswerIds,
      cloud_cost_usd: cloudCostComplete ? round(cloudCost, 6) : null,
      cloud_cost_status: cloudCostComplete ? 'measured' : 'incomplete',
      cloud_cost_rule: 'measured cloud-only attempt cost for every derived fallback, including failed attempts',
      savings_usd: savings?.usd ?? null,
      savings_pct: savings?.pct ?? null,
      mean_local_score: servedLocalScores.length
        ? round(servedLocalScores.reduce((sum, score) => sum + score, 0) / servedLocalScores.length, 4)
        : null,
      min_local_score: servedLocalScores.length ? round(Math.min(...servedLocalScores), 4) : null,
      mismatch_ids_vs_live: mismatchIds,
      matches_live: mismatchIds.length === 0,
      n: hybridRecords.length,
      privacy_floor: hybridRecords.filter((record) => record.privacy?.private === true).length,
    });
  }

  // Contract §11 consistency is checked at the default threshold only. Other
  // thresholds are counterfactuals and may legitimately differ from the live run.
  const defaultRow = rows.find((row) => row.is_default) ?? null;
  const mismatched = defaultRow?.mismatch_ids_vs_live ?? [];
  const available = Boolean(
    defaultRow
    && mismatched.length === 0
    && defaultRow.cloud_cost_status === 'measured',
  );
  return {
    ...base,
    available,
    baseline,
    failed_cloud_attempt_ids: [...cloudMeasurements.entries()]
      .filter(([, measurement]) => measurement.failed)
      .map(([id]) => id),
    rows,
    default_row: defaultRow,
    consistency: {
      threshold: defaultThreshold,
      valid: available,
      mismatched_ids: mismatched,
      degraded_local_ids: defaultRow?.degraded_local_ids ?? [],
      failed_fallback_ids: defaultRow?.failed_fallback_ids ?? [],
      note: 'At the default threshold the derived route set must equal the live hybrid run. A failed measured cloud fallback with a local answer is modeled as degraded local, not as a successful cloud answer.',
    },
  };
}
