import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.join(HERE, '..', 'src', 'client.js');
const PACKAGE_JSON = path.join(HERE, '..', 'package.json');
const PROFILE_PATCH = path.join(HERE, '..', '..', '..', 'apps', 'dsh-profile-citation-lab', 'cordis.patch.yml');

async function read(file) {
  return fs.readFile(file, 'utf8');
}

test('the client bundle registers the Citation Lab right-sidebar page type', async () => {
  const source = await read(CLIENT);
  assert.match(source, /@ilyalivingstone\/dsh-citation-lab/);
  assert.match(source, /sidebarRightTabs\.register/);
  assert.match(source, /sidebar\.right\.pane\.tab/);
  assert.match(source, /title: \(\) => "Citation Lab"/);
  assert.match(source, /Day 24 \/ DSH/);
  assert.match(source, /const API = "\/citation-lab\/api"/);
  assert.match(source, /exports\.inject = \["slots", "sidebarRightTabs"\]/);

  const pkg = JSON.parse(await read(PACKAGE_JSON));
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar-right'));
});

test('the panel exposes the required controls and only privacy-safe counters', async () => {
  const source = await read(CLIENT);
  for (const label of [
    'Запустить проверку',
    'Остановить',
    'topK',
    'abstainThreshold',
    'generator',
    'judgeMode',
    'Ручной чат',
    'chatQueryMode',
    'исходный вопрос',
    'аргумент модели',
    'S1 structured',
    'S2 fixed',
    'trapAbstainRate',
    'trapFabricationRate',
    'semanticMatchPassRate',
    'clarificationPresent',
  ]) {
    assert.ok(source.includes(label), `panel is missing ${label}`);
  }
  assert.match(source, /data-generator-mode/);
  assert.match(source, /"aria-pressed": generatorValue === "extractive"/);
  assert.match(source, /"aria-pressed": generatorValue === "llm"/);
  assert.match(source, /LLM запрещён: запустите DSH с CITATION_ALLOW_LIVE_LLM=1/);
  assert.match(source, /patchDraft\(\{ generator: "extractive" \}\)/);
  assert.match(source, /patchDraft\(\{ generator: "llm" \}\)/);
  assert.match(source, /data-chat-query-mode/);
  assert.match(source, /patchDraft\(\{ chatQueryMode: "original" \}\)/);
  assert.match(source, /patchDraft\(\{ chatQueryMode: "agent" \}\)/);
  assert.match(source, /toggleDetail/);
  assert.match(source, /renderDetailRow/);
  assert.match(source, /\/item\/\$\{encodeURIComponent\(questionId\)\}/);
  assert.match(source, /Показать вопрос и ответ/);
  assert.match(source, /Детали доступны только в памяти текущего процесса DSH/);
  // Polling and reconnect: one interval with 1000 ms, no chat creation, no /answer.
  assert.match(source, /setInterval\(tick, 1000\)/);
  assert.match(source, /diagnosticLabel/);
  assert.match(source, /finish=\$\{diagnostic\.finish\}/);
  assert.match(source, /stage=\$\{diagnostic\.stage\}/);
  assert.match(source, /shape=\$\{diagnostic\.shape\}/);
  assert.match(source, /citation-lab:session-run:v1/);
  assert.equal(source.includes('/answer'), false);
  assert.equal(source.includes('createChat'), false);
  assert.equal(source.includes('expected_answer'), false);
});

test('the profile patch defines citation-lab-chat as the default preset', async () => {
  const patch = await read(PROFILE_PATCH);
  assert.match(patch, /default: citation-lab-chat/);
  assert.match(patch, /id: citation-lab-chat/);
  assert.match(patch, /name: Citation Lab · chat/);
  assert.match(patch, /@ilyalivingstone\/dsh-citation-chat/);
  assert.match(patch, /citation_answer/);
  assert.match(patch, /dsh-time-context/);
});
