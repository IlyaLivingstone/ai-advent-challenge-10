/**
 * Semantic contract check: config JSON, frozen hashes, counts, prompt hygiene,
 * modes, validator order, privacy rules, API/UI surface and package scripts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { APP_ROOT, loadConfig } from '../src/config.js';
import { buildPrompt } from '../src/prompt.js';
import { estimateTokens, sha256 } from '../src/text.js';

const config = loadConfig();
const { routing, requests, prompt } = config;
const problems = [];

function expect(condition, message) {
  if (!condition) problems.push(message);
}

function readDoc() {
  return fs.readFileSync(path.join(APP_ROOT, 'docs/day30-hybrid-contract.md'), 'utf8');
}

function docHash(doc, file) {
  for (const line of doc.split('\n')) {
    if (!line.includes(file)) continue;
    const match = line.match(/`([0-9a-f]{64})`/u);
    if (match) return match[1];
  }
  return null;
}

const doc = readDoc();
for (const [file, actual] of [
  ['config/routing.json', sha256(fs.readFileSync(path.join(APP_ROOT, 'config/routing.json'), 'utf8'))],
  ['config/requests.json', sha256(fs.readFileSync(path.join(APP_ROOT, 'config/requests.json'), 'utf8'))],
  ['config/prompts/answer-v1.txt', config.promptSha256],
  ['config/contexts/project-aurora-journal.txt', sha256(fs.readFileSync(path.join(APP_ROOT, 'config/contexts/project-aurora-journal.txt'), 'utf8'))],
  ['config/contexts/payments-v2-regulation.txt', sha256(fs.readFileSync(path.join(APP_ROOT, 'config/contexts/payments-v2-regulation.txt'), 'utf8'))],
]) {
  const documented = docHash(doc, file);
  expect(documented === actual, `docs hash mismatch for ${file}: doc=${documented} actual=${actual}`);
}

expect(routing.status === 'frozen', 'routing.status must be frozen');
expect(routing.version === 1, 'routing.version must be 1');
expect(routing.app.port === 3097, 'gateway port must be 3097');
expect(routing.app.bind === '127.0.0.1', 'gateway must bind 127.0.0.1');

// Providers.
expect(routing.providers.local.model === 'qwen3.5:4b', 'local model must be qwen3.5:4b');
expect(routing.providers.local.num_ctx === 8192, 'local num_ctx must be 8192');
expect(routing.providers.local.num_predict === 1024, 'local num_predict must be 1024');
expect(routing.providers.local.max_attempts === 1, 'local max_attempts must be 1');
expect(routing.providers.local.timeout_ms === 300000, 'local timeout must be 300000');
expect(routing.providers.cloud.model === 'deepseek-chat', 'cloud model must be deepseek-chat');
expect(routing.providers.cloud.max_attempts === 1, 'cloud max_attempts must be 1');
expect(routing.providers.cloud.timeout_ms === 60000, 'cloud timeout must be 60000');
expect(routing.providers.cloud.cost_usd_per_1m_input === 0.3, 'cloud input rate must be 0.30');
expect(routing.providers.cloud.cost_usd_per_1m_output === 1.2, 'cloud output rate must be 1.20');
expect(routing.providers.cloud.context_window_tokens === 65536, 'cloud context window must be 65536');
expect(routing.providers.cloud.api_key_env === 'DEEPSEEK_API_KEY', 'cloud key env name changed');
expect(
  routing.providers.local.context_overflow_policy.truncation.budget_chars === 17600,
  'truncation budget must be 17600 chars',
);

// Validator.
expect(routing.validator.order.length === 10, 'validator must have 10 gates in order');
expect(routing.validator.hard_gates.length === 10, 'hard_gates must contain 10 entries');
expect(routing.validator.default_threshold === 0.75, 'default threshold must be 0.75');
expect(
  JSON.stringify(routing.validator.ablation.thresholds) === JSON.stringify([0.5, 0.6, 0.7, 0.75, 0.8, 0.9]),
  'ablation thresholds changed',
);
const weights = routing.validator.quality_score.weights;
expect(
  Math.abs(weights.completeness + weights.certainty + weights.term_coverage + weights.form - 1) < 1e-12,
  'quality weights must sum to 1',
);
expect(weights.completeness === 0.25 && weights.certainty === 0.3 && weights.term_coverage === 0.3 && weights.form === 0.15, 'quality weights changed');

// Modes and reason codes.
const modeNames = Object.keys(routing.routing.modes);
expect(
  JSON.stringify([...modeNames].sort()) === JSON.stringify(['cloud-only', 'hybrid', 'local-only', 'offline']),
  'exactly four modes are required',
);
expect(routing.routing.modes['local-only'].cloud === false, 'local-only must not use cloud');
expect(routing.routing.modes['cloud-only'].local === 'privacy_override_only', 'cloud-only local semantics changed');
expect(routing.routing.modes.hybrid.fallback === true, 'hybrid fallback must be enabled');
expect(routing.routing.modes.offline.hard_offline === true, 'offline must be a hard gate');
expect(routing.routing.modes.offline.cloud_attempts_must_equal === 0, 'offline cloud_attempts must be 0');
expect(routing.routing.max_attempts.local === 1 && routing.routing.max_attempts.cloud === 1, 'max attempts must be one each');
expect(routing.routing.retry_policy === 'none', 'retry policy must be none');
const reasons = new Set(routing.routing.reason_codes);
for (const required of [
  'local_ok', 'mode_local_only', 'mode_offline', 'privacy_local_only', 'local_below_threshold',
  'cloud_ok', 'cloud_fallback_success', 'cloud_unavailable', 'cloud_error', 'cloud_invalid',
  'cloud_privacy_forbidden', 'cloud_fallback_failed_local_degraded', 'cancelled',
]) {
  expect(reasons.has(required), `missing reason code ${required}`);
}
for (const gate of routing.validator.hard_gates) {
  expect(reasons.has(gate.failure_code), `failure code ${gate.failure_code} is not in reason_codes`);
}

// Privacy.
expect(routing.privacy.detector.rules.length === 7, 'privacy detector must have 7 rules');
expect(routing.privacy.precedence.includes('privacy > mode'), 'privacy must precede mode');
for (const id of ['secret', 'email', 'phone_ru', 'card_like', 'passport', 'address', 'medical_personal']) {
  expect(routing.privacy.detector.rules.some((rule) => rule.id === id), `missing privacy rule ${id}`);
}

// Requests.
expect(requests.requests.length === 20, 'there must be exactly 20 frozen requests');
expect(requests.counts.total === 20, 'counts.total must be 20');
expect(requests.private_ids.length === 4, 'there must be 4 private ids');
expect(requests.non_private_ids.length === 16, 'there must be 16 non-private ids');
const categoryCounts = {};
for (const request of requests.requests) {
  categoryCounts[request.category] = (categoryCounts[request.category] ?? 0) + 1;
  expect(typeof request.question === 'string' && request.question.length > 0, `${request.id}: question missing`);
  expect(Array.isArray(request.required_terms), `${request.id}: required_terms must be an array`);
  expect(Number.isFinite(request.min_answer_chars), `${request.id}: min_answer_chars missing`);
  expect(Number.isFinite(request.target_answer_chars), `${request.id}: target_answer_chars missing`);
  expect(['local', 'cloud'].includes(request.expected_hybrid_route), `${request.id}: unexpected expected route`);
  expect(reasons.has(request.expected_reason), `${request.id}: expected_reason not in reason codes`);
  expect(request.private === requests.private_ids.includes(request.id), `${request.id}: private flag mismatch`);
  if (request.context_file) {
    const contextPath = path.join(APP_ROOT, request.context_file);
    const text = fs.readFileSync(contextPath, 'utf8');
    const meta = requests.contexts[request.context_file];
    expect(meta, `${request.id}: context metadata missing`);
    if (meta) {
      expect(meta.sha256 === sha256(text), `${request.id}: context hash mismatch`);
      expect(meta.bytes === Buffer.byteLength(text), `${request.id}: context bytes mismatch`);
      expect(meta.chars === [...text].length, `${request.id}: context chars mismatch`);
    }
    expect(request.context_sha256 === sha256(text), `${request.id}: request context hash mismatch`);
  }
}
expect(requests.requests.every((request, index) => request.id === `q${String(index + 1).padStart(2, '0')}`), 'request ids must be q01..q20 in order');
for (const [category, count] of Object.entries(requests.counts)) {
  if (category === 'total') continue;
  expect(categoryCounts[category] === count, `category count mismatch for ${category}`);
}
expect(requests.long_context_ids.length === 4, 'there must be 4 long-context requests');

// Overflow preflight predictions: q14/q15 overflow, q16/q17 fit, q20 needs live data.
const promptTokenLimit = routing.providers.local.num_ctx - routing.providers.local.num_predict - 128;
for (const id of ['q14', 'q15']) {
  const request = config.requestsById.get(id);
  const built = buildPrompt({ config, question: request.question, context: config.readContext(request), history: [] });
  expect(estimateTokens(built.composed) > promptTokenLimit, `${id} must overflow the local window`);
}
for (const id of ['q16', 'q17']) {
  const request = config.requestsById.get(id);
  const built = buildPrompt({ config, question: request.question, context: config.readContext(request), history: [] });
  expect(estimateTokens(built.composed) <= promptTokenLimit, `${id} must fit the local window`);
}
expect(config.requestsById.get('q20').requires_live_data === true, 'q20 must require live data');

// Prompt hygiene.
const lowerPrompt = prompt.toLowerCase();
for (const term of routing.prompt.forbidden_terms) {
  expect(!lowerPrompt.includes(String(term).toLowerCase()), `system prompt contains forbidden term "${term}"`);
}
expect(!prompt.includes('0.75'), 'system prompt must not contain the frozen threshold');
for (const field of ['answer', 'confidence', 'uncertain', 'kind']) {
  expect(prompt.includes(field), `system prompt is missing response field ${field}`);
}
for (const request of requests.requests) {
  for (const term of request.required_terms) {
    if (term.length >= 3) expect(!prompt.includes(term), `required term "${term}" leaked into the system prompt`);
  }
}

// v1.1 post-run amendment (q20 live-data degraded case, measured baseline).
let amendment = '';
try {
  amendment = fs.readFileSync(path.join(APP_ROOT, 'docs/day30-hybrid-contract-v1.1.md'), 'utf8');
} catch {
  amendment = '';
}
expect(amendment.length > 0, 'docs/day30-hybrid-contract-v1.1.md is missing');
for (const marker of [
  'v1.1',
  'q20',
  'cloud_invalid_uncertain',
  'cloud_fallback_failed_local_degraded',
  'measured_ids',
  'successful_ids',
  'failed_ids',
  '0.015157',
  '0.005396',
  'consistency@0.75',
  'τ=0.90',
  'raw',
]) {
  expect(amendment.includes(marker), `v1.1 amendment is missing ${JSON.stringify(marker)}`);
}
expect(
  doc.includes('day30-hybrid-contract-v1.1.md'),
  'frozen contract does not link the v1.1 amendment',
);

// API/UI surface.
expect(routing.api.endpoints.length === 13, 'api.endpoints count changed');
for (const required of [
  '/health', '/api/status', '/api/requests', '/api/chat', '/api/chat/stream', '/api/runs',
  '/api/runs/:id', '/api/runs/:id/events', '/api/runs/:id/cancel', '/api/runs/:id/results',
  '/api/runs/:id/ablation', '/api/runs/:id/export', '/api/results/latest',
]) {
  expect(routing.api.endpoints.some((endpoint) => endpoint.path === required), `missing API endpoint ${required}`);
}
expect(routing.ui.right_panel.sections.length === 6, 'right panel must describe six sections');

// Package scripts and no RAG dependencies.
const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'));
for (const script of ['test', 'dev', 'check:contract', 'check:privacy', 'check:offline', 'check:results', 'check:ui']) {
  expect(typeof pkg.scripts?.[script] === 'string', `missing npm script ${script}`);
}
expect(Object.keys(pkg.dependencies ?? {}).length === 0, 'the app must not depend on external packages');
expect(pkg.engines?.node?.startsWith('>=22'), 'node >=22 is required');

if (problems.length > 0) {
  console.error(`contract check failed with ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
assert.ok(true);
console.log(
  `contract ok: 20 requests (5/4/4/4/3), 4 private, threshold ${routing.validator.default_threshold}, `
  + `${routing.validator.hard_gates.length} gates, ${routing.privacy.detector.rules.length} privacy rules, hashes documented`,
);
