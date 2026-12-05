import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.join(HERE, '..', 'src', 'client.js');
const PACKAGE_JSON = path.join(HERE, '..', 'package.json');
const LAB_PATCH = path.join(HERE, '..', 'cordis.patch.yml');
const PROFILE_PATCH = path.join(HERE, '..', '..', '..', 'apps', 'dsh-profile-memory-lab', 'cordis.patch.yml');

async function read(file) {
  return fs.readFile(file, 'utf8');
}

test('the client bundle registers the Memory Lab right-sidebar page type', async () => {
  const source = await read(CLIENT);
  assert.match(source, /@ilyalivingstone\/dsh-memory-lab/);
  assert.match(source, /sidebarRightTabs\.register/);
  assert.match(source, /sidebar\.right\.pane\.tab/);
  assert.match(source, /title: \(\) => "Memory Lab"/);
  assert.match(source, /Day 25 \/ DSH/);
  assert.match(source, /const API = "\/memory-lab\/api"/);
  assert.match(source, /exports\.inject = \["slots", "sidebarRightTabs", "sessions", "uiWorkspace"\]/);

  const pkg = JSON.parse(await read(PACKAGE_JSON));
  assert.equal(pkg.dsh.client.platform, 'web');
  for (const dependency of [
    '@deepseek-ai/dsh-client-ui-sidebar-right',
    '@deepseek-ai/dsh-api-session-controller',
    '@deepseek-ai/dsh-client-ui-workspace',
  ]) {
    assert.ok(pkg.dsh.client.inject.includes(dependency), dependency);
  }
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
});

test('the panel exposes the required controls and privacy-safe evidence', async () => {
  const source = await read(CLIENT);
  for (const label of [
    'Memory Lab',
    'Запустить сценарий',
    'Остановить',
    'data-scenario-mode',
    '"A+B"',
    'data-restore-mode',
    'data-chat-query-mode',
    'topK',
    'abstainThreshold',
    'Открыть чат',
    'rawHits',
    'restoredHits',
    'rawCoverage',
    'restoredCoverage',
    'rawMissRestoredHit',
    'goalRetained',
    'Память задачи',
    'scenario.memory',
    'Как читать таблицу',
    'gold-чанк найден',
    'restored top-K',
    'constraints',
    'clarified',
    'weakContext',
    'emptyContext',
    'assistantCitedSource',
    'MEMORY_ALLOW_LIVE_LLM',
    'memory-lab:session-run:v1',
  ]) {
    assert.ok(source.includes(label), `panel is missing ${label}`);
  }
  assert.match(source, /ctx\.sessions\.create\(\{/);
  assert.match(source, /agentPreset: AGENT_PRESET/);
  assert.match(source, /source: "gateway"/);
  assert.match(source, /uiWorkspace\?\.openSession\?\./);
  assert.match(source, /writeSessionRunId\(event\.sessionId, event\.runId\)/);
  assert.match(source, /readOnlyScenario/);
  assert.match(source, /Только просмотр/);
  assert.match(source, /ACTIVE\.has\(snapshot\.status\) && !scenarioView/);
  assert.match(source, /\/run\/\$\{encodeURIComponent\(activeRunId\)\}\/item/);
  assert.match(source, /assistantAnswer/);
  assert.match(source, /\/run\/\$\{encodeURIComponent\(stored\)\}\/interrupt/);
  assert.match(source, /setInterval\(tick, 1000\)/);
  assert.match(source, /const AGENT_PRESET = "memory-chat"/);
});

test('the panel never generates answers, creates hidden chats or knows gold', async () => {
  const source = await read(CLIENT);
  for (const forbidden of [
    'sessions.fork',
    'createChat',
    'createGenerators',
    'ctx.llm',
    'judgeMode',
    'expected_answer',
    'reference_standalone',
    'required_chunk_ids',
    'constraints_expected',
    'goal_retention',
    '/answer',
    'createAgent',
  ]) {
    assert.equal(source.includes(forbidden), false, forbidden);
  }
  assert.match(source, /data-generator-mode/);
  assert.match(source, /patchDraft\(\{ generator: "extractive" \}\)/);
  assert.match(source, /patchDraft\(\{ generator: "llm" \}\)/);
  assert.equal(source.includes('sessions.create'), true);
  assert.equal(source.includes('sessions.retain'), true);
  // Exactly one create call site (the scenario runner); no per-question chats.
  assert.equal(source.split('ctx.sessions.create(').length - 1, 1);
});

test('the profile preset defaults new sessions to memory-chat with the scoped tool', async () => {
  const patch = await read(PROFILE_PATCH);
  assert.match(patch, /default: memory-chat/);
  assert.match(patch, /id: memory-chat/);
  assert.match(patch, /name: Memory Lab · chat/);
  assert.match(patch, /@ilyalivingstone\/dsh-memory-chat/);
  assert.match(patch, /memory_search/);
  assert.match(patch, /weakContext/);
  assert.match(patch, /dsh-time-context/);

  const hostPatch = await read(LAB_PATCH);
  assert.match(hostPatch, /id: memory-lab/);
  assert.match(hostPatch, /inject: \[webServer, llm\]/);
});
