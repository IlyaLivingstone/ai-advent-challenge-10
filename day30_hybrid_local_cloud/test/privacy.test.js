import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../src/config.js';
import { compilePrivacyRules, detectPrivacy } from '../src/privacy.js';

const config = loadConfig();
const rules = compilePrivacyRules(config.routing);

const FIXTURES = {
  secret: 'const API_KEY = "sk-test-000000000000000000000000";',
  email: 'Напишите на ivan.testov@example.com пожалуйста.',
  phone_ru: 'Телефон +7 000 000-00-00, звоните.',
  card_like: 'Карта 0000 0000 0000 0000.',
  passport: 'Паспорт серия 0000 выдан давно.',
  address: 'Мой адрес: г. Тестовый, ул. Примерная, д. 0.',
  medical_personal: 'У меня с понедельника болит голова и температура 37.8.',
};

test('privacy: every configured rule fires on its synthetic fixture', () => {
  for (const [ruleId, text] of Object.entries(FIXTURES)) {
    const result = detectPrivacy(text, { rules, explicitFlag: false });
    assert.equal(result.private, true, `rule ${ruleId} did not match`);
    assert.ok(result.rules.includes(ruleId), `expected ${ruleId}, got ${result.rules.join(',')}`);
    assert.equal(result.source, 'detector');
  }
});

test('privacy: q06-q09 are detected without the explicit flag', () => {
  for (const id of config.requests.private_ids) {
    const frozen = config.requestsById.get(id);
    const context = config.readContext(frozen) ?? '';
    const text = `${config.prompt}\n\n${frozen.question}\n\n${context}`;
    const result = detectPrivacy(text, { rules, explicitFlag: false });
    assert.equal(result.private, true, `${id} must be detected as private`);
    assert.ok(result.rules.length > 0);
  }
  const q06 = config.requestsById.get('q06');
  assert.deepEqual(
    detectPrivacy(`\n\n${q06.question}`, { rules, explicitFlag: false }).rules.sort(),
    ['email', 'phone_ru'],
  );
});

test('privacy: public requests are not flagged by the detector', () => {
  for (const frozen of config.requests.requests.filter((request) => !request.private)) {
    const context = config.readContext(frozen) ?? '';
    const text = `${config.prompt}\n\n${frozen.question}\n\n${context}`;
    const result = detectPrivacy(text, { rules, explicitFlag: false });
    assert.equal(result.private, false, `${frozen.id} was unexpectedly private: ${result.rules}`);
    assert.equal(result.source, 'none');
  }
});

test('privacy: explicit flag works and wins even without detector rules', () => {
  const result = detectPrivacy('обычный текст без PII', { rules, explicitFlag: true });
  assert.equal(result.private, true);
  assert.equal(result.source, 'explicit_flag');
  assert.deepEqual(result.rules, []);
  const both = detectPrivacy(FIXTURES.email, { rules, explicitFlag: true });
  assert.equal(both.source, 'explicit_flag+detector');
});

test('privacy: detector normalizes NFKC and is case-insensitive', () => {
  assert.equal(detectPrivacy('IVAN.TESTOV@EXAMPLE.COM', { rules }).private, true);
  assert.equal(detectPrivacy('＋７ ０００ ０００-００-００', { rules }).private, true);
});
