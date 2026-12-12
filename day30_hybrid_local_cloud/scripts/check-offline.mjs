/**
 * Offline check: a full 20-request offline run on fake providers plus counters,
 * the hard env gate and the cloud-only-while-offline error path.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';

import { loadConfig } from '../src/config.js';
import { createRouter } from '../src/router.js';
import { createStore } from '../src/store.js';
import { createScenarioRunner, proofFields } from '../src/scenarios.js';
import { createProviders } from '../src/providers.js';
import { createGateway } from '../src/server.js';
import { createFakeProviders } from '../test/helpers/fake-providers.js';

const config = loadConfig();
const problems = [];
const expect = (condition, message) => {
  if (!condition) problems.push(message);
};

// 1. Provider factory: DAY30_OFFLINE hard-closes cloud and never constructs it.
{
  let fetchCalls = 0;
  const providers = createProviders({
    config,
    env: {
      DAY30_OFFLINE: '1',
      DEEPSEEK_API_KEY: 'sk-test-offline-key',
      DAY30_OLLAMA_URL: 'http://127.0.0.1:1',
    },
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('network must not be used');
    },
  });
  expect(providers.envOffline === true, 'DAY30_OFFLINE did not set envOffline');
  expect(providers.cloudConstructed === false, 'cloud provider constructed while offline');
  expect(providers.cloud.available === false, 'cloud available while offline');
  expect(providers.cloud.unavailable_reason === 'offline_env', 'offline cloud reason mismatch');
  expect(fetchCalls === 0, 'network call during offline provider construction');
}

// 2. Full offline scenario on fake providers.
const providers = createFakeProviders({ config, envOffline: true, cloudAvailable: false });
const store = createStore();
const router = createRouter({ config, providers });
const runner = createScenarioRunner({ config, router, store });
const run = runner.start({ scenario: 'offline' });
if (run.status === 'running') await once(run.emitter, 'done');

expect(run.status === 'completed', `offline run status is ${run.status}`);
expect(run.records.length === 20, `offline run has ${run.records.length} records`);
expect(providers.calls.local.length === 20, `local provider calls: ${providers.calls.local.length}`);
expect(providers.calls.cloud.length === 0, `cloud provider calls: ${providers.calls.cloud.length}`);

const proof = proofFields(run);
expect(proof.offline === true, 'proof.offline must be true');
expect(proof.cloud_attempts === 0, `cloud_attempts=${proof.cloud_attempts}`);
expect(proof.cloud_egress_bytes === 0, `cloud_egress_bytes=${proof.cloud_egress_bytes}`);
expect(proof.cloud_cost_usd === 0, `cloud_cost_usd=${proof.cloud_cost_usd}`);
expect(proof.completed_local === 20, `completed_local=${proof.completed_local}`);
expect(proof.errors === 0, `errors=${proof.errors}`);

const localRoutes = run.records.filter((record) => record.route === 'local').length;
expect(localRoutes === 20, `local routes: ${localRoutes}/20`);
for (const record of run.records) {
  expect(record.cloud_attempts === 0, `${record.id}: cloud attempt in offline mode`);
  expect(record.cloud_egress_bytes === 0, `${record.id}: cloud egress in offline mode`);
  expect(record.cloud_cost_usd === 0, `${record.id}: cloud cost in offline mode`);
}
const truncated = run.records.filter((record) => record.context_truncated_for_local);
expect(truncated.length === 2, `truncated contexts: ${truncated.length} (expected q14/q15)`);
expect(
  JSON.stringify(truncated.map((record) => record.id).sort()) === JSON.stringify(['q14', 'q15']),
  'overlapping truncation ids are not q14/q15',
);
expect(truncated.every((record) => record.degraded === true), 'truncated offline answers must be degraded');

// 3. Cloud-only while offline: cloud_unavailable, zero cloud calls.
{
  const offlineProviders = createFakeProviders({ config, envOffline: true, cloudAvailable: false });
  const gateway = createGateway({
    config,
    providers: offlineProviders,
    logger: { error() {} },
  });
  const info = await gateway.start({ port: 0, host: '127.0.0.1' });
  try {
    const response = await fetch(`${info.url}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'cloud-only', text: 'Какая сегодня погода в Москве?' }),
    });
    expect(response.status === 503, `offline cloud-only status ${response.status}`);
    const body = await response.json();
    expect(body.reason === 'cloud_unavailable', `offline cloud-only reason ${body.reason}`);
    expect(body.route === 'none', 'offline cloud-only must not silently answer locally');
    expect(offlineProviders.calls.cloud.length === 0, 'offline cloud-only made a cloud call');
    const health = await (await fetch(`${info.url}/health`)).json();
    expect(health.offline === true, 'health.offline must be true');
    expect(health.cloud.available === false, 'health.cloud.available must be false');
    expect(health.cloud.reason === 'offline_env', 'health.cloud.reason must be offline_env');
  } finally {
    await gateway.close();
  }
}

if (problems.length > 0) {
  console.error(`offline check failed with ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
assert.ok(true);
console.log(
  `offline ok: 20/20 local, q14/q15 truncated+degraded, cloud_attempts=${proof.cloud_attempts}, `
  + `egress=${proof.cloud_egress_bytes}, cost=${proof.cloud_cost_usd}, cloud-only returns 503`,
);
