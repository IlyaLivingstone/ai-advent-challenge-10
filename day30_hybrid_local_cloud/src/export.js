/**
 * Privacy-safe run export: ids, routes, validator values, metrics and hashes.
 * No prompt, answer or context text is ever exported.
 */
export const RAW_SCHEMA = 'day30-raw-run-v1';

export function proofFromRecords(run, records) {
  return {
    run_id: run.id ?? run.run_id,
    scenario: run.scenario,
    started_at: run.started_at,
    finished_at: run.finished_at,
    offline: run.offline,
    cloud_attempts: records.reduce((sum, record) => sum + (record.cloud_attempts ?? 0), 0),
    cloud_egress_bytes: records.reduce((sum, record) => sum + (record.cloud_egress_bytes ?? 0), 0),
    cloud_cost_usd: records.reduce((sum, record) => sum + (record.cloud_cost_usd ?? 0), 0),
    completed_local: records.filter((record) => record.route === 'local').length,
    completed_cloud: records.filter((record) => record.route === 'cloud').length,
    errors: records.filter((record) => record.error).length,
    records: records.length,
  };
}

export function rawRunDocument(run, { aggregate, ablation = null, provenance = null } = {}) {
  return {
    schema: RAW_SCHEMA,
    run_id: run.id ?? run.run_id,
    scenario: run.scenario,
    mode: run.mode,
    threshold: run.threshold,
    status: run.status,
    started_at: run.started_at,
    finished_at: run.finished_at,
    offline: run.offline,
    cancelled: run.cancelled,
    provenance: provenance ?? undefined,
    proof: proofFromRecords(run, run.records),
    records: run.records,
    aggregate,
    ablation: ablation ?? undefined,
  };
}

/**
 * Raw document from the gateway results API (used by scripts/collect-run.mjs
 * so t3 can save privacy-safe raw files without importing gateway internals).
 */
export function rawRunDocumentFromResults({
  run,
  records,
  aggregate,
  ablation = null,
  provenance = null,
}) {
  return {
    schema: RAW_SCHEMA,
    run_id: run.id ?? run.run_id,
    scenario: run.scenario,
    mode: run.mode,
    threshold: run.threshold,
    status: run.status,
    started_at: run.started_at,
    finished_at: run.finished_at,
    offline: run.offline,
    cancelled: run.cancelled,
    provenance: provenance ?? undefined,
    proof: proofFromRecords(run, records),
    records,
    aggregate,
    ablation: ablation ?? undefined,
  };
}

function costCell(value) {
  if (!Number.isFinite(value)) return '';
  return value.toFixed(6);
}

function cell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value).replace(/"/gu, '""');
  return String(value).replace(/"/gu, '""');
}

export function recordsToCsv(records) {
  const header = [
    'id',
    'category',
    'mode',
    'route',
    'reason',
    'degraded',
    'privacy_private',
    'privacy_source',
    'privacy_rules',
    'quality_score',
    'threshold',
    'local_latency_ms',
    'cloud_latency_ms',
    'local_prompt_tokens',
    'local_completion_tokens',
    'cloud_prompt_tokens',
    'cloud_completion_tokens',
    'cloud_cost_usd',
    'total_cost_usd',
    'cloud_egress_bytes',
    'cloud_ingress_bytes',
    'device_retained_bytes',
    'answer_sha256',
    'answer_chars',
    'context_truncated_for_local',
    'context_sha256',
    'fallback',
    'privacy_blocks',
    'cancelled',
    'error_code',
  ];
  const lines = [header.join(',')];
  for (const record of records) {
    const local = (record.attempts ?? []).find((attempt) => attempt.provider === 'local');
    const cloud = (record.attempts ?? []).find((attempt) => attempt.provider === 'cloud');
    const row = [
      record.id,
      record.category,
      record.mode,
      record.route,
      record.reason,
      record.degraded,
      record.privacy?.private ?? '',
      record.privacy?.source ?? '',
      (record.privacy?.rules ?? []).join('|'),
      record.validator?.quality?.score ?? '',
      record.threshold,
      local?.latency_ms ?? '',
      cloud?.latency_ms ?? '',
      local?.prompt_tokens ?? '',
      local?.completion_tokens ?? '',
      cloud?.prompt_tokens ?? '',
      cloud?.completion_tokens ?? '',
      costCell(record.cloud_cost_usd),
      costCell(record.total_cost_usd),
      record.cloud_egress_bytes,
      record.cloud_ingress_bytes,
      record.device_retained_bytes,
      record.answer_sha256 ?? '',
      record.answer_chars,
      record.context_truncated_for_local,
      record.context_sha256 ?? '',
      record.fallback,
      record.privacy_blocks,
      record.cancelled,
      record.error?.code ?? '',
    ];
    lines.push(row.map(cell).join(','));
  }
  return `${lines.join('\n')}\n`;
}
