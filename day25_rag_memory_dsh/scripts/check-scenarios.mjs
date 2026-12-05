#!/usr/bin/env node
/**
 * Offline scenario check (contract §5, §14.1).
 *
 * Validates both authored scenario files through the same loader the Host
 * uses: 15 messages, exactly 5 follow-ups (1..5), goal-check last, unique ids,
 * non-empty gold required ids that are a subset of `chunk_ids` for s1 and s2,
 * and a goal-retention anchor block. Prints only counts and ids — never
 * question text, expected answers or restored references.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadScenarios, publicScenarios } from '../packages/dsh-memory-lab/src/scenarios.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const dataset = await loadScenarios({
  scenarioFiles: {
    a: path.join(ROOT, 'datasets', 'scenario-a.json'),
    b: path.join(ROOT, 'datasets', 'scenario-b.json'),
  },
});

let messages = 0;
let followups = 0;
for (const id of ['a', 'b']) {
  const scenario = dataset.byId[id];
  if (scenario.messages.length !== 15) {
    process.stderr.write(`[memory-lab] ${id}: ожидается 15 сообщений\n`);
    process.exit(1);
  }
  if (scenario.followups.length !== 5) {
    process.stderr.write(`[memory-lab] ${id}: ожидается 5 follow-up\n`);
    process.exit(1);
  }
  const indexes = scenario.followups.map((message) => message.followupIndex).sort();
  if (indexes.join(',') !== '1,2,3,4,5') {
    process.stderr.write(`[memory-lab] ${id}: followup_index должен быть 1..5\n`);
    process.exit(1);
  }
  if (scenario.messages.at(-1).kind !== 'goal_check') {
    process.stderr.write(`[memory-lab] ${id}: goal_check должен быть последним\n`);
    process.exit(1);
  }
  for (const message of scenario.messages) {
    for (const index of ['s1', 's2']) {
      const entry = message.gold?.[index];
      if (!entry || entry.required.length === 0) {
        process.stderr.write(`[memory-lab] ${id}/${message.id}: пустой gold.${index}.required\n`);
        process.exit(1);
      }
      const chunkSet = new Set(entry.chunkIds);
      if (entry.required.some((chunkId) => !chunkSet.has(chunkId))) {
        process.stderr.write(`[memory-lab] ${id}/${message.id}: required не подмножество chunk_ids\n`);
        process.exit(1);
      }
    }
  }
  messages += scenario.messages.length;
  followups += scenario.followups.length;
  process.stdout.write(
    `[memory-lab] ${id}: ${scenario.messages.length} сообщений, ${scenario.followups.length} follow-up,`
      + ` goal_check=${scenario.goalCheckMessageId}, anchors=${scenario.memory.goalRetention.requiredAnchorGroups.length}\n`,
  );
}

const publicPayload = publicScenarios(dataset);
const serialized = JSON.stringify(publicPayload);
for (const forbidden of ['required_chunk_ids', 'chunk_ids', 'reference_standalone', 'constraints_expected', 'goal_retention', 'raw_expectation']) {
  if (serialized.includes(forbidden)) {
    process.stderr.write(`[memory-lab] публичный ответ /scenarios содержит ${forbidden}\n`);
    process.exit(1);
  }
}
process.stdout.write(
  `[memory-lab] OK: 2 сценария, ${messages} сообщений, ${followups} follow-up; gold/expected не утекают в /scenarios\n`,
);
