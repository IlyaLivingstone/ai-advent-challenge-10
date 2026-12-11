#!/usr/bin/env node
/**
 * Read-only scope check: Day 21..Day 28 must stay untouched by Day 29 work.
 *
 * A baseline of `git status --porcelain -- <scope paths>` is recorded once in
 * `reports/day29-scope-baseline.json` (the substrate already contained
 * untracked Day 28 project directories when Day 29 started). The check fails
 * when the current status differs from the baseline; `--write` refreshes the
 * baseline deliberately.
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const REPO_ROOT = path.resolve(ROOT, '..');
const BASELINE = path.join(ROOT, 'reports', 'day29-scope-baseline.json');
const SCOPE = [
  'day21_document_indexing',
  'day22_rag_query',
  'day22_rag_query_dsh',
  'day23_rag_rerank_dsh',
  'day24_rag_citations_dsh',
  'day25_rag_memory_dsh',
  'day26_local_llm_budget',
  'day27_local_llm_app',
  'day28_local_rag',
  'day28_local_rag_minimal',
];

function currentStatus() {
  const output = execFileSync(
    'git',
    ['status', '--porcelain', '--', ...SCOPE],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  return output
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .sort();
}

const write = process.argv.includes('--write');
const status = currentStatus();

if (write) {
  await fs.mkdir(path.dirname(BASELINE), { recursive: true });
  await fs.writeFile(
    BASELINE,
    `${JSON.stringify({
      schemaVersion: 1,
      capturedAt: new Date().toISOString(),
      scope: SCOPE,
      gitStatusPorcelain: status,
      note: 'Baseline фиксирует состояние day21..day28 на старте Day 29; изменения после этой точки запрещены.',
    }, null, 2)}\n`,
    'utf8',
  );
  process.stdout.write(`[check-scope] baseline записан: ${path.relative(ROOT, BASELINE)}\n`);
  process.exit(0);
}

let baseline;
try {
  baseline = JSON.parse(await fs.readFile(BASELINE, 'utf8'));
} catch (error) {
  process.stderr.write(
    `[check-scope] нет baseline ${path.relative(ROOT, BASELINE)} (${error.code ?? error.message}); `
      + 'запустите scripts/check-scope.mjs --write один раз\n',
  );
  process.exit(1);
}

const expected = new Set(baseline.gitStatusPorcelain ?? []);
const actual = new Set(status);
const added = [...actual].filter((line) => !expected.has(line));
const removed = [...expected].filter((line) => !actual.has(line));

if (added.length > 0 || removed.length > 0) {
  process.stderr.write('[check-scope] day21..day28 изменились:\n');
  if (added.length > 0) process.stderr.write(`  новые: ${added.join(' | ')}\n`);
  if (removed.length > 0) process.stderr.write(`  исчезли: ${removed.join(' | ')}\n`);
  process.exit(1);
}
process.stdout.write(
  `[check-scope] ok: ${SCOPE.length} каталогов day21..day28 совпадают с baseline `
    + `(${baseline.capturedAt})\n`,
);
