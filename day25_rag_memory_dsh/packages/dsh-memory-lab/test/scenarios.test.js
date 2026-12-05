import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import {
  loadScenarios,
  normalizeScenario,
  publicScenarios,
} from '../src/scenarios.js';
import {
  PROJECT_ROOT,
  rawFixtureScenario,
} from './helpers.js';

const SCENARIO_FILES = {
  a: path.join(PROJECT_ROOT, 'datasets', 'scenario-a.json'),
  b: path.join(PROJECT_ROOT, 'datasets', 'scenario-b.json'),
};

test('the authored datasets load as 2 scenarios × 15 messages × 5 follow-ups', async () => {
  const dataset = await loadScenarios({ scenarioFiles: SCENARIO_FILES });
  assert.equal(dataset.total, 2);
  for (const id of ['a', 'b']) {
    const scenario = dataset.byId[id];
    assert.equal(scenario.id, id);
    assert.equal(scenario.messages.length, 15);
    assert.equal(scenario.followups.length, 5);
    assert.equal(scenario.messages.at(-1).kind, 'goal_check');
    assert.equal(scenario.goalCheckMessageId, `${id}15`);
    assert.deepEqual(
      scenario.followups.map((message) => message.followupIndex).sort((x, y) => x - y),
      [1, 2, 3, 4, 5],
    );
    for (const message of scenario.messages) {
      for (const index of ['s1', 's2']) {
        const gold = message.gold[index];
        assert.ok(gold.required.length > 0);
        assert.ok(gold.required.every((chunkId) => gold.chunkIds.includes(chunkId)));
      }
      if (message.followup) {
        assert.equal(message.restore.required, true);
        assert.ok(message.restore.referenceStandalone.length > 0);
        assert.ok(message.comparison);
      } else {
        assert.equal(message.restore.required, false);
        assert.equal(message.comparison, null);
      }
    }
  }
});

test('public /scenarios never exposes gold, comparison, memory oracle or restore reference', async () => {
  const dataset = await loadScenarios({ scenarioFiles: SCENARIO_FILES });
  const payload = publicScenarios(dataset);
  const serialized = JSON.stringify(payload);
  for (const forbidden of [
    'required_chunk_ids',
    'chunk_ids',
    'reference_standalone',
    'constraints_expected',
    'clarified_expected',
    'goal_retention',
    'raw_expectation',
    'memory_update',
    'gold',
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  for (const scenario of payload.scenarios) {
    assert.equal(scenario.messages.length, 15);
    for (const message of scenario.messages) {
      assert.deepEqual(Object.keys(message).sort(), [
        'followup',
        'followup_index',
        'id',
        'kind',
        'text',
        'turn',
      ]);
    }
  }
});

test('scenario validation rejects a wrong message count', () => {
  const raw = rawFixtureScenario('a');
  raw.messages.pop();
  assert.throws(() => normalizeScenario(raw, 'a'), /15/);
});

test('scenario validation rejects duplicate ids and wrong goal-check placement', () => {
  const duplicate = rawFixtureScenario('a');
  duplicate.messages[2].id = duplicate.messages[1].id;
  assert.throws(() => normalizeScenario(duplicate, 'a'), /повторяющийся/);

  const lastKind = rawFixtureScenario('a');
  lastKind.messages[14].kind = 'question';
  assert.throws(() => normalizeScenario(lastKind, 'a'), /goal_check/);
});

test('scenario validation rejects gold required ids outside chunk_ids', () => {
  const raw = rawFixtureScenario('a');
  raw.messages[0].gold.s1.required_chunk_ids = ['ffffffffffffffff'];
  assert.throws(() => normalizeScenario(raw, 'a'), /подмножество/);
});

test('scenario validation rejects a malformed chunk id', () => {
  const raw = rawFixtureScenario('a');
  raw.messages[0].gold.s2.chunk_ids = ['not-a-chunk'];
  assert.throws(() => normalizeScenario(raw, 'a'), /chunk id/);
});

test('scenario validation rejects followup restores without a reference standalone', () => {
  const raw = rawFixtureScenario('a');
  raw.messages[2].restore.reference_standalone = null;
  assert.throws(() => normalizeScenario(raw, 'a'), /reference_standalone/);
});
