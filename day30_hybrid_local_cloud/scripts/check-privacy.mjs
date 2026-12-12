/**
 * Privacy check: detector fixtures, private requests blocked in every mode,
 * offline cloud-client non-construction, no key/PII in the static UI or API
 * surface, no texts in run records/exports.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { APP_ROOT, loadConfig } from '../src/config.js';
import { compilePrivacyRules, detectPrivacy } from '../src/privacy.js';
import { createRouter } from '../src/router.js';
import { createProviders } from '../src/providers.js';
import { createGateway } from '../src/server.js';
import { createFakeProviders } from '../test/helpers/fake-providers.js';
import { rawRunDocument } from '../src/export.js';
import { aggregateRecords } from '../src/metrics.js';

const config = loadConfig();
const rules = compilePrivacyRules(config.routing);
const problems = [];
const expect = (condition, message) => {
  if (!condition) problems.push(message);
};
const mustNotContain = (text, needle, label) => {
  expect(!String(text).includes(needle), `${label} contains forbidden value ${JSON.stringify(needle)}`);
};

const FIXTURES = {
  secret: 'const API_KEY = "sk-test-000000000000000000000000";',
  email: 'Пишите на ivan.testov@example.com',
  phone_ru: 'Телефон +7 000 000-00-00',
  card_like: 'Карта 0000 0000 0000 0000',
  passport: 'Паспорт серия 0000',
  address: 'Адрес: г. Тестовый, ул. Примерная, д. 0',
  medical_personal: 'У меня болит голова и температура',
};

for (const [ruleId, text] of Object.entries(FIXTURES)) {
  const detected = detectPrivacy(text, { rules, explicitFlag: false });
  expect(detected.private, `privacy rule ${ruleId} did not match its fixture`);
  expect(detected.rules.includes(ruleId), `privacy rule ${ruleId} not reported: ${detected.rules.join(',')}`);
}

for (const id of config.requests.private_ids) {
  const frozen = config.requestsById.get(id);
  const composed = `${config.prompt}\n\n${frozen.question}\n\n${config.readContext(frozen) ?? ''}`;
  const detected = detectPrivacy(composed, { rules, explicitFlag: false });
  expect(detected.private, `${id} must be detected without the explicit flag`);
}

// Static UI must not contain a key, provider URL, server metadata or fixture text.
const staticDir = path.join(APP_ROOT, 'src/static');
for (const file of fs.readdirSync(staticDir)) {
  const full = path.join(staticDir, file);
  if (!fs.statSync(full).isFile()) continue;
  const text = fs.readFileSync(full, 'utf8');
  for (const needle of [
    'DEEPSEEK_API_KEY',
    'DEEPSEEK_BASE_URL',
    'api.deepseek.com',
    'sk-test',
    'sk-',
    'ivan.testov@example.com',
    '+7 000 000-00-00',
    '0000 0000 0000 0000',
    'Тестовирин',
    'Тестбанк',
    'required_terms',
    'expected_hybrid_route',
    'threshold: 0.75',
  ]) {
    mustNotContain(text, needle, `static/${file}`);
  }
}

function frozenRequest(id, mode, privateFlag = false) {
  const frozen = config.requestsById.get(id);
  return {
    id,
    mode,
    question: frozen.question,
    context: config.readContext(frozen),
    history: [],
    private: privateFlag,
    metadata: { ...frozen, private: false },
  };
}

// Private requests: never cloud, in every mode, even with the explicit flag false.
for (const mode of ['local-only', 'cloud-only', 'hybrid', 'offline']) {
  const providers = createFakeProviders({
    config,
    cloudAvailable: true,
    envOffline: mode === 'offline',
  });
  const router = createRouter({ config, providers });
  for (const id of config.requests.private_ids) {
    const result = await router.route(frozenRequest(id, mode, false));
    expect(result.envelope.route === 'local', `${id}/${mode}: private request did not stay local`);
    expect(result.envelope.reason === 'privacy_local_only', `${id}/${mode}: reason ${result.envelope.reason}`);
    expect(result.record.cloud_attempts === 0, `${id}/${mode}: cloud attempt happened`);
    expect(result.record.cloud_egress_bytes === 0, `${id}/${mode}: cloud egress happened`);
    expect(result.record.privacy.private === true, `${id}/${mode}: privacy flag lost`);
  }
  expect(providers.calls.cloud.length === 0, `${mode}: cloud provider was called for private requests`);
}

// A full cloud-only run must send exactly the 16 non-private requests.
{
  const providers = createFakeProviders({ config });
  const router = createRouter({ config, providers });
  for (const frozen of config.requests.requests) {
    await router.route({
      id: frozen.id,
      mode: 'cloud-only',
      question: frozen.question,
      context: config.readContext(frozen),
      history: [],
      private: frozen.private,
      metadata: { ...frozen },
    });
  }
  expect(providers.calls.cloud.length === 16, `cloud-only called cloud ${providers.calls.cloud.length} times, expected 16`);
}

// Server API surface: no key, no PII, no question text, no server-side metadata.
{
  const providers = createFakeProviders({ config });
  const gateway = createGateway({ config, providers, logger: { error() {} } });
  const info = await gateway.start({ port: 0, host: '127.0.0.1' });
  try {
    const endpoints = ['/health', '/api/status', '/api/requests'];
    for (const endpoint of endpoints) {
      const response = await fetch(`${info.url}${endpoint}`);
      const text = await response.text();
      for (const needle of [
        'DEEPSEEK_API_KEY',
        'sk-test',
        'sk-',
        'ivan.testov@example.com',
        '+7 000 000-00-00',
        '0000 0000 0000 0000',
        'required_terms',
        'expected_hybrid_route',
      ]) {
        mustNotContain(text, needle, endpoint);
      }
      for (const frozen of config.requests.requests) {
        mustNotContain(text, frozen.question.slice(0, 30), endpoint);
      }
    }
    const page = await fetch(`${info.url}/`);
    const html = await page.text();
    mustNotContain(html, 'DEEPSEEK_API_KEY', '/');
    const appJs = await (await fetch(`${info.url}/app.js`)).text();
    mustNotContain(appJs, 'DEEPSEEK_API_KEY', '/app.js');
    mustNotContain(appJs, 'sk-', '/app.js');
    mustNotContain(appJs, 'required_terms', '/app.js');

    const q06 = config.requestsById.get('q06');
    const chat = await fetch(`${info.url}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'cloud-only', text: q06.question, private: false }),
    });
    const envelope = await chat.json();
    expect(envelope.reason === 'privacy_local_only', 'chat q06 was not privacy-local');
    expect(providers.calls.cloud.length === 0, 'chat q06 reached cloud');
    const serialized = JSON.stringify(envelope);
    for (const needle of ['ivan.testov@example.com', '+7 000 000-00-00', 'required_terms', 'expected_hybrid_route']) {
      mustNotContain(serialized, needle, 'chat envelope');
    }
  } finally {
    await gateway.close();
  }
}

// The DAY30_OFFLINE=1 env hard gate must not construct a cloud client, even
// when the key is present (per-request mode=offline only gates calls).
{
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls += 1;
    throw new Error('network must not be used');
  };
  const providers = createProviders({
    config,
    env: {
      DAY30_OFFLINE: '1',
      DEEPSEEK_API_KEY: 'sk-test-super-secret-key',
      DAY30_OLLAMA_URL: 'http://127.0.0.1:1',
    },
    fetchImpl,
  });
  expect(providers.envOffline === true, 'offline env not detected');
  expect(providers.cloudConstructed === false, 'cloud provider was constructed in offline mode');
  expect(providers.cloud.available === false, 'cloud must be unavailable in offline mode');
  expect(providers.cloud.unavailable_reason === 'offline_env', 'offline cloud reason must be offline_env');
  expect(fetchCalls === 0, 'offline provider construction performed a network call');
}

// With a key but without offline, the cloud provider is constructed but no call
// happens at construction time (and the key is never returned to the browser).
{
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls += 1;
    throw new Error('network must not be used during construction');
  };
  const providers = createProviders({
    config,
    env: {
      DEEPSEEK_API_KEY: 'sk-test-super-secret-key',
      DAY30_OLLAMA_URL: 'http://127.0.0.1:1',
    },
    fetchImpl,
  });
  expect(providers.cloudConstructed === true, 'cloud provider must be constructed with a key');
  expect(providers.cloud.available === true, 'cloud must be available with a key');
  expect(fetchCalls === 0, 'cloud constructor performed a network call');
}

// Run records and exports must stay text-free.
{
  const providers = createFakeProviders({ config });
  const router = createRouter({ config, providers });
  const records = [];
  for (const frozen of config.requests.requests) {
    const result = await router.route({
      id: frozen.id,
      mode: 'hybrid',
      question: frozen.question,
      context: config.readContext(frozen),
      history: [],
      private: frozen.private,
      metadata: { ...frozen },
    });
    records.push(result.record);
  }
  const aggregate = aggregateRecords(records, { config });
  const document = rawRunDocument({ id: 'privacy-check', scenario: 'hybrid', mode: 'hybrid', threshold: 0.75, status: 'completed', started_at: '', finished_at: '', offline: false, cancelled: false, records }, { aggregate });
  const serialized = JSON.stringify(document);
  for (const needle of [
    'ivan.testov@example.com',
    '+7 000 000-00-00',
    '0000 0000 0000 0000',
    'sk-test-000000000000000000000000',
    'Детерминированный тестовый ответ',
    'У меня с понедельника болит голова',
  ]) {
    mustNotContain(serialized, needle, 'raw run export');
  }
  for (const frozen of config.requests.requests) {
    mustNotContain(serialized, frozen.question.slice(0, 30), 'raw run export');
  }
  expect(document.proof.cloud_attempts === 3, 'hybrid fake proof must show 3 cloud attempts');
}

if (problems.length > 0) {
  console.error(`privacy check failed with ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
assert.ok(true);
console.log('privacy ok: 7 rules, q06-q09 blocked in 4 modes, 16/20 cloud-only, no key/PII in UI or exports, DAY30_OFFLINE=1 cloud not constructed');
