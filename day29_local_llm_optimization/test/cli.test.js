import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { openProject } from '../src/lib/project.js';
import {
  allCorrectVerdicts,
  makeRaw,
  PROJECT_DIR,
  tempDir,
} from './helpers.js';

const CLI = path.join(PROJECT_DIR, 'src', 'cli.js');
const INDEX_DIR = path.join(
  PROJECT_DIR,
  '..',
  'day28_local_rag_minimal',
  'public-index',
  'data',
  'index-s1',
);

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: PROJECT_DIR,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 120_000,
  });
}

test('cli --help prints usage and exits 0', () => {
  const result = runCli(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Day 29 harness/);
  assert.match(result.stdout, /node src\/cli.js run/);
});

test('cli unknown command exits 2', () => {
  const result = runCli(['bogus']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /неизвестная команда/);
});

test('cli validate --json verifies frozen inputs (needs the public index checkout)', {
  skip: !existsSync(INDEX_DIR),
}, () => {
  const result = runCli(['validate', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.dataset.count, 10);
  assert.equal(report.configs.length, 7);
  assert.equal(report.index.actualChunks, 139);
  assert.equal(report.prompts.length, 2);
  assert.equal(report.errors.length, 0);
});

test('cli verdict writes a privacy-safe verdicts file', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'verdicts.json');
  const result = runCli([
    'verdict',
    '--config', 'C1',
    '--item', 'q01',
    '--verdict', 'correct',
    '--reviewer', 'test-evaluator',
    '--file', file,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.reviewer, 'test-evaluator');
  assert.deepEqual(payload.verdicts.map((entry) => ({
    configId: entry.configId,
    questionId: entry.questionId,
    verdict: entry.verdict,
  })), [{ configId: 'C1', questionId: 'q01', verdict: 'correct' }]);
});

test('cli verdict rejects an unknown verdict value', () => {
  const result = runCli([
    'verdict', '--config', 'C1', '--item', 'q01', '--verdict', 'great',
  ]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /verdict должен быть/);
});

test('cli aggregate + table: end-to-end on synthetic raw runs, no models', async () => {
  const project = await openProject();
  const dir = await tempDir();
  const reportsDir = path.join(dir, 'reports');
  const rawDir = path.join(reportsDir, 'raw');
  await fs.mkdir(rawDir, { recursive: true });
  const configIds = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C1b'];
  const index = (await import('../src/lib/matrix.js')).buildConfigIndex(project.matrix);
  for (const configId of configIds) {
    const config = index.get(configId);
    const raw = makeRaw(config, { partial: false });
    await fs.writeFile(path.join(rawDir, `${configId}.json`), JSON.stringify(raw), 'utf8');
  }
  const verdicts = allCorrectVerdicts(configIds, project.dataset.ids);
  const verdictsFile = path.join(dir, 'verdicts.json');
  await fs.writeFile(verdictsFile, JSON.stringify(verdicts), 'utf8');

  const env = { DAY29_REPORTS_DIR: reportsDir };
  const aggregated = runCli([
    'aggregate',
    '--raw-dir', rawDir,
    '--verdicts', verdictsFile,
  ], env);
  assert.equal(aggregated.status, 0, aggregated.stderr);
  const aggregateSummary = JSON.parse(aggregated.stdout);
  assert.equal(aggregateSummary.ok, true);
  assert.equal(aggregateSummary.selection.status, 'decided');
  assert.equal(aggregateSummary.configs.length, 7);
  assert.ok(existsSync(path.join(reportsDir, 'day29-matrix.json')));
  assert.ok(existsSync(path.join(reportsDir, 'day29-items.json')));

  const tabled = runCli([
    'table',
    '--matrix', path.join(reportsDir, 'day29-matrix.json'),
    '--items', path.join(reportsDir, 'day29-items.json'),
    '--out', path.join(reportsDir, 'day29-table.md'),
  ], env);
  assert.equal(tabled.status, 0, tabled.stderr);
  const tableSummary = JSON.parse(tabled.stdout);
  assert.equal(tableSummary.ok, true);
  const markdown = await fs.readFile(path.join(reportsDir, 'day29-table.md'), 'utf8');
  assert.match(markdown, /## Итоговая таблица/);
  assert.match(markdown, /## Выбор конфигурации/);
  assert.equal(markdown.includes('Synthetic control question'), false);
});

test('cli privacy --phase final fails while private artifacts exist', async () => {
  const dir = await tempDir();
  const reportsDir = path.join(dir, 'reports');
  await fs.mkdir(path.join(reportsDir, 'private'), { recursive: true });
  await fs.writeFile(path.join(reportsDir, 'private', 'day29-context.json'), '{}', 'utf8');
  const result = runCli(['privacy', '--phase', 'final'], { DAY29_REPORTS_DIR: reportsDir });
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((message) => message.includes('reports/private/')));
});
