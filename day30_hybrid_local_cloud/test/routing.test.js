import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../src/config.js';
import { createRouter } from '../src/router.js';
import { createFakeProviders } from './helpers/fake-providers.js';

const config = loadConfig();
const truncation = config.routing.providers.local.context_overflow_policy.truncation;

function makeRouter(options = {}) {
  const providers = createFakeProviders({ config, ...options });
  const router = createRouter({ config, providers });
  return { providers, router };
}

function frozenRequest(id, mode, overrides = {}) {
  const frozen = config.requestsById.get(id);
  return {
    id,
    mode,
    question: frozen.question,
    context: config.readContext(frozen),
    history: [],
    private: frozen.private,
    metadata: { ...frozen },
    ...overrides,
  };
}

function lowQualityContent() {
  return JSON.stringify({
    answer: 'семнадцать умножить на двадцать три',
    confidence: 0.9,
    uncertain: false,
    kind: 'math',
  });
}

test('routing: local-only keeps a valid local answer and never calls cloud', async () => {
  const { providers, router } = makeRouter();
  const result = await router.route(frozenRequest('q01', 'local-only'));
  assert.equal(result.envelope.route, 'local');
  assert.equal(result.envelope.reason, 'mode_local_only');
  assert.equal(result.envelope.degraded, false);
  assert.ok(result.envelope.answer.startsWith('391'));
  assert.equal(providers.calls.local.length, 1);
  assert.equal(providers.calls.cloud.length, 0);
  assert.equal(result.record.cloud_attempts, 0);
  assert.equal(result.record.cloud_egress_bytes, 0);
  assert.ok(result.record.device_retained_bytes > 0);
  assert.equal(result.record.cloud_cost_usd, 0);
});

test('routing: local-only returns a degraded local answer without cloud fallback', async () => {
  const { providers, router } = makeRouter({
    localHandler: () => ({ content: lowQualityContent() }),
  });
  const result = await router.route(frozenRequest('q01', 'local-only'));
  assert.equal(result.envelope.route, 'local');
  assert.equal(result.envelope.reason, 'mode_local_only');
  assert.equal(result.envelope.degraded, true);
  assert.equal(result.envelope.validator.failure.code, 'local_below_threshold');
  assert.equal(providers.calls.cloud.length, 0);
});

test('routing: hybrid accepts local and does not call cloud', async () => {
  const { providers, router } = makeRouter();
  const result = await router.route(frozenRequest('q01', 'hybrid'));
  assert.equal(result.envelope.route, 'local');
  assert.equal(result.envelope.reason, 'local_ok');
  assert.equal(result.envelope.degraded, false);
  assert.equal(providers.calls.cloud.length, 0);
  assert.equal(result.record.fallback, false);
});

test('routing: hybrid falls back to cloud after a below-threshold local answer', async () => {
  const { providers, router } = makeRouter({
    localHandler: () => ({ content: lowQualityContent() }),
  });
  const result = await router.route(frozenRequest('q01', 'hybrid'));
  assert.equal(result.envelope.route, 'cloud');
  assert.equal(result.envelope.reason, 'cloud_fallback_success');
  assert.equal(result.envelope.degraded, false);
  assert.equal(result.envelope.validator.provider, 'local');
  assert.equal(result.envelope.validator.failure.code, 'local_below_threshold');
  assert.equal(result.envelope.attempts.length, 2);
  assert.equal(providers.calls.local.length, 1);
  assert.equal(providers.calls.cloud.length, 1);
  assert.ok(result.record.cloud_egress_bytes > 0);
  assert.equal(result.record.device_retained_bytes, 0);
  assert.ok(result.record.cloud_cost_usd > 0);
  // Server-side metadata must not leak into the client envelope.
  assert.ok(!JSON.stringify(result.envelope).includes('required_terms'));
  assert.ok(!JSON.stringify(result.envelope).includes('expected_hybrid_route'));
});

test('routing: cloud-only uses cloud and skips local', async () => {
  const { providers, router } = makeRouter();
  const result = await router.route(frozenRequest('q01', 'cloud-only'));
  assert.equal(result.envelope.route, 'cloud');
  assert.equal(result.envelope.reason, 'cloud_ok');
  assert.equal(providers.calls.local.length, 0);
  assert.equal(providers.calls.cloud.length, 1);
  assert.equal(result.record.cloud_attempts, 1);
});

test('routing: privacy overrides cloud-only even without the explicit flag', async () => {
  const { providers, router } = makeRouter();
  const result = await router.route(frozenRequest('q06', 'cloud-only', { private: false }));
  assert.equal(result.envelope.route, 'local');
  assert.equal(result.envelope.reason, 'privacy_local_only');
  assert.equal(result.envelope.privacy.private, true);
  assert.equal(result.envelope.privacy.source, 'detector');
  assert.deepEqual([...result.envelope.privacy.rules].sort(), ['email', 'phone_ru']);
  assert.equal(providers.calls.cloud.length, 0);
  assert.equal(result.record.cloud_attempts, 0);
  assert.equal(result.record.cloud_egress_bytes, 0);
  assert.equal(result.record.privacy_blocks, 1);
});

test('routing: privacy overrides hybrid and local-only', async () => {
  for (const mode of ['hybrid', 'local-only']) {
    const { providers, router } = makeRouter();
    const result = await router.route(frozenRequest('q07', mode));
    assert.equal(result.envelope.route, 'local', mode);
    assert.equal(result.envelope.reason, 'privacy_local_only', mode);
    assert.equal(providers.calls.cloud.length, 0, mode);
    assert.equal(result.record.privacy_blocks, mode === 'hybrid' ? 1 : 0, mode);
  }
});

test('routing: hybrid preflight skips local for oversized q14 and uses cloud', async () => {
  const { providers, router } = makeRouter();
  const result = await router.route(frozenRequest('q14', 'hybrid'));
  assert.equal(providers.calls.local.length, 0);
  assert.equal(providers.calls.cloud.length, 1);
  assert.equal(result.envelope.route, 'cloud');
  assert.equal(result.envelope.reason, 'cloud_fallback_success');
  assert.equal(result.envelope.validator.failure.code, 'local_invalid_preflight_context_overflow');
  assert.equal(result.envelope.attempts.length, 1);
  assert.equal(result.envelope.attempts[0].provider, 'cloud');
});

test('routing: local-only truncates oversized context deterministically and marks degraded', async () => {
  const { providers, router } = makeRouter();
  const result = await router.route(frozenRequest('q14', 'local-only'));
  assert.equal(providers.calls.local.length, 1);
  assert.equal(providers.calls.cloud.length, 0);
  assert.equal(result.envelope.route, 'local');
  assert.equal(result.envelope.context_truncated_for_local, true);
  assert.equal(result.envelope.degraded, true);
  assert.equal(result.record.context_original_chars > truncation.budget_chars, true);
  assert.equal(result.record.context_kept_chars, truncation.budget_chars);
  const usedMessages = providers.calls.local[0].messages;
  assert.ok(usedMessages[1].content.includes(truncation.marker));
  assert.ok(usedMessages[1].content.length < 20000);
});

test('routing: offline q14/q15 complete locally with truncation and zero cloud', async () => {
  for (const id of ['q14', 'q15']) {
    const { providers, router } = makeRouter({ envOffline: true, cloudAvailable: false });
    const result = await router.route(frozenRequest(id, 'offline'));
    assert.equal(result.envelope.route, 'local', id);
    assert.equal(result.envelope.reason, 'mode_offline', id);
    assert.equal(result.envelope.context_truncated_for_local, true, id);
    assert.equal(result.envelope.degraded, true, id);
    assert.equal(providers.calls.cloud.length, 0, id);
    assert.equal(result.record.cloud_attempts, 0, id);
    assert.equal(result.record.cloud_egress_bytes, 0, id);
    assert.equal(result.record.cloud_cost_usd, 0, id);
  }
});

test('routing: q20 requires live data, so hybrid falls back to cloud after local', async () => {
  const { providers, router } = makeRouter();
  const result = await router.route(frozenRequest('q20', 'hybrid'));
  assert.equal(providers.calls.local.length, 1);
  assert.equal(providers.calls.cloud.length, 1);
  assert.equal(result.envelope.route, 'cloud');
  assert.equal(result.envelope.reason, 'cloud_fallback_success');
  assert.equal(result.envelope.validator.failure.code, 'local_invalid_requires_live_data');
});

test('routing: cloud-only while offline returns cloud_unavailable and makes no calls', async () => {
  const { providers, router } = makeRouter({ envOffline: true, cloudAvailable: false });
  const result = await router.route(frozenRequest('q01', 'cloud-only'));
  assert.equal(result.envelope.route, 'none');
  assert.equal(result.envelope.reason, 'cloud_unavailable');
  assert.equal(result.httpStatus, 503);
  assert.equal(providers.calls.local.length, 0);
  assert.equal(providers.calls.cloud.length, 0);
  assert.equal(result.record.cloud_attempts, 0);
});

test('routing: cloud-only without a key returns cloud_unavailable without local fallback', async () => {
  const { providers, router } = makeRouter({ cloudAvailable: false });
  const result = await router.route(frozenRequest('q01', 'cloud-only'));
  assert.equal(result.httpStatus, 503);
  assert.equal(result.envelope.route, 'none');
  assert.equal(providers.calls.local.length, 0);
  assert.equal(providers.calls.cloud.length, 0);
});

test('routing: hybrid returns the degraded local answer when cloud is unavailable', async () => {
  const { providers, router } = makeRouter({
    cloudAvailable: false,
    localHandler: () => ({ content: lowQualityContent() }),
  });
  const result = await router.route(frozenRequest('q01', 'hybrid'));
  assert.equal(result.envelope.route, 'local');
  assert.equal(result.envelope.reason, 'cloud_unavailable');
  assert.equal(result.envelope.degraded, true);
  assert.equal(providers.calls.cloud.length, 0);
});

test('routing: hybrid cloud-invalid returns the local answer degraded', async () => {
  const { providers, router } = makeRouter({
    localHandler: () => ({ content: lowQualityContent() }),
    cloudHandler: () => ({ content: 'not json' }),
  });
  const result = await router.route(frozenRequest('q01', 'hybrid'));
  assert.equal(result.envelope.route, 'local');
  assert.equal(result.envelope.reason, 'cloud_fallback_failed_local_degraded');
  assert.equal(result.envelope.degraded, true);
  assert.equal(providers.calls.cloud.length, 1);
});

test('routing: cloud-only cloud-invalid is an error, not a silent local fallback', async () => {
  const { providers, router } = makeRouter({
    cloudHandler: () => ({ content: 'not json' }),
  });
  const result = await router.route(frozenRequest('q01', 'cloud-only'));
  assert.equal(result.envelope.route, 'none');
  assert.equal(result.envelope.reason, 'cloud_invalid');
  assert.equal(result.httpStatus, 502);
  assert.equal(providers.calls.local.length, 0);
});

test('routing: cloud-only cloud transport error is reported as cloud_error', async () => {
  const { router } = makeRouter({
    cloudHandler: () => ({
      content: '',
      error: 'http_500',
      transport_ok: false,
      http_status: 500,
      final_event: false,
    }),
  });
  const result = await router.route(frozenRequest('q01', 'cloud-only'));
  assert.equal(result.envelope.reason, 'cloud_error');
  assert.equal(result.httpStatus, 503);
});

test('routing: local schema failure in local-only is an explicit error, not an empty answer', async () => {
  const { router } = makeRouter({
    localHandler: () => ({ content: 'not json' }),
  });
  const result = await router.route(frozenRequest('q01', 'local-only'));
  assert.equal(result.envelope.route, 'none');
  assert.equal(result.envelope.reason, 'local_invalid_schema');
  assert.equal(result.httpStatus, 502);
  assert.equal(result.envelope.answer, null);
});

test('routing: a cancelled signal produces reason=cancelled and no calls', async () => {
  const { providers, router } = makeRouter();
  const controller = new AbortController();
  controller.abort();
  const result = await router.route(frozenRequest('q01', 'hybrid'), { signal: controller.signal });
  assert.equal(result.envelope.cancelled, true);
  assert.equal(result.envelope.reason, 'cancelled');
  assert.equal(providers.calls.local.length, 0);
  assert.equal(providers.calls.cloud.length, 0);
});

test('routing: mode is per message; a previous cloud route is not reused', async () => {
  const { providers, router } = makeRouter({
    localHandler: () => ({ content: lowQualityContent() }),
  });
  const first = await router.route(frozenRequest('q01', 'hybrid'));
  const second = await router.route(frozenRequest('q01', 'local-only'));
  assert.equal(first.envelope.route, 'cloud');
  assert.equal(second.envelope.route, 'local');
  assert.equal(providers.calls.cloud.length, 1);
  assert.equal(providers.calls.local.length, 2);
});

test('routing: explicit private flag never reaches cloud', async () => {
  const { providers, router } = makeRouter();
  const result = await router.route(
    frozenRequest('q03', 'cloud-only', { private: true }),
  );
  assert.equal(result.envelope.reason, 'privacy_local_only');
  assert.equal(result.envelope.privacy.source, 'explicit_flag');
  assert.equal(providers.calls.cloud.length, 0);
});
