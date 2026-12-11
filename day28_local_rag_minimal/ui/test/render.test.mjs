import test from 'node:test';
import assert from 'node:assert/strict';

import { buildImportedModel } from './fixtures/build-imported-model.mjs';
import { buildAnswersView, buildResultsModel } from '../../packages/dsh-day28-minimal-gateway/src/table-model.js';
import {
  renderConclusion,
  renderProvenance,
  renderResults,
  renderSummaryTable,
  renderVariantsTable,
} from '../table-render.js';

const model = buildImportedModel();

function tableHtml(html, tableId) {
  const start = html.indexOf(`<table id="${tableId}"`);
  assert.notEqual(start, -1, `table#${tableId} must exist`);
  const end = html.indexOf('</table>', start);
  assert.notEqual(end, -1, `unbalanced table#${tableId}`);
  return html.slice(start, end + '</table>'.length);
}

function rowHtml(html, dataRow) {
  const start = html.indexOf(`<tr data-row="${dataRow}"`);
  assert.notEqual(start, -1, `row ${dataRow} must exist`);
  const end = html.indexOf('</tr>', start);
  return html.slice(start, end + '</tr>'.length);
}

function variantRowHtml(html, strategy) {
  const start = html.indexOf(`<tr data-strategy="${strategy}"`);
  assert.notEqual(start, -1, `variant row ${strategy} must exist`);
  const end = html.indexOf('</tr>', start);
  return html.slice(start, end + '</tr>'.length);
}

function cellValue(row, column) {
  const match = row.match(new RegExp(`data-col="${column}"[^>]*>([\\s\\S]*?)</td>`));
  assert.ok(match, `cell ${column} must exist`);
  return match[1].trim();
}

test('imported fixture computes the compact answers block from the real report', () => {
  assert.equal(model.schemaVersion, 2);
  assert.equal(model.answers.version, 1);
  assert.deepEqual(model.answers.budget, { promptTokens: 6144, numCtx: 8192, maxTokens: 2048 });
  assert.deepEqual(
    model.answers.rows.map((row) => [row.id, row.side, row.scenario, row.planned]),
    [
      ['local-control', 'local', 'control', 10],
      ['cloud-control', 'cloud', 'control', 10],
      ['local-traps', 'local', 'trap', 5],
      ['cloud-traps', 'cloud', 'trap', 5],
    ],
  );
  assert.deepEqual(model.answers.conclusion.localEnough, ['q03', 'q08', 'q09', 'tr04']);
  assert.deepEqual(model.answers.conclusion.retries, { localControl: 13, localTraps: 8, cloud: 6 });
  assert.equal(model.answers.conclusion.reasons.length, 5);
});

test('summary table has 4 rows and 7 answer columns with machine values', () => {
  const html = renderResults(model);
  const summary = tableHtml(html, 'summary-table');
  assert.match(summary, /data-table="answers"/);
  assert.equal((summary.match(/<tr data-row="/g) ?? []).length, 4);
  assert.equal((summary.match(/<th scope="col"/g) ?? []).length, 7);
  for (const col of ['mode', 'contextFit', 'format', 'abstain', 'retries', 'correct', 'latency']) {
    assert.match(summary, new RegExp(`data-col="${col}"`), `summary column ${col}`);
  }

  const local = rowHtml(html, 'local-control');
  assert.match(local, /<td data-col="mode"[^>]*scope="row"/);
  assert.equal(cellValue(local, 'mode'), 'local · control ×10');
  assert.equal(cellValue(local, 'contextFit'), 'да · 10/10 · ≤3683/6144');
  assert.match(local, /data-fit="10" data-planned="10" data-max-tokens="3683" data-budget="6144"/);
  assert.equal(cellValue(local, 'format'), '6/6 ok · 9/16');
  assert.match(local, /data-format-ok="6"[^>]*data-format-evaluated="6"[^>]*data-quotes-verified="9"[^>]*data-quotes-draft="16"/);
  assert.equal(cellValue(local, 'abstain'), '—');
  assert.equal(cellValue(local, 'retries'), '13 · 3');
  assert.match(local, /data-retries-total="13"[^>]*data-retry-items="7"[^>]*data-retries-exhausted="3"/);
  assert.equal(cellValue(local, 'correct'), '3/10');
  assert.match(local, /data-correct="3"[^>]*data-correct-planned="10"/);
  assert.equal(cellValue(local, 'latency'), '226 с');
  assert.match(local, /data-latency-ms="226318" data-latency-sample="6"/);

  const cloud = rowHtml(html, 'cloud-control');
  assert.equal(cellValue(cloud, 'contextFit'), 'да · 10/10 · ≤3308/6144');
  assert.equal(cellValue(cloud, 'format'), '7/7 ok · 18/18');
  assert.equal(cellValue(cloud, 'retries'), '6 · 0');
  assert.equal(cellValue(cloud, 'correct'), '7/10');
  assert.equal(cellValue(cloud, 'latency'), '4.2 с');

  const localTraps = rowHtml(html, 'local-traps');
  assert.equal(cellValue(localTraps, 'abstain'), '1/5 · 0/5');
  assert.equal(cellValue(localTraps, 'format'), '1/1 ok');
  assert.equal(cellValue(localTraps, 'correct'), '—');
  assert.equal(cellValue(localTraps, 'latency'), '156 с');

  const cloudTraps = rowHtml(html, 'cloud-traps');
  assert.equal(cellValue(cloudTraps, 'abstain'), '5/5 · 0/5');
  assert.equal(cellValue(cloudTraps, 'format'), '5/5 ok');
  assert.equal(cellValue(cloudTraps, 'latency'), '2.0 с');

  assert.match(html, /fit — чанки\+вопрос в бюджете 6144 tok/);
  assert.doesNotMatch(html, /id="control-table"/);
  assert.doesNotMatch(html, /id="trap-table"/);
  assert.doesNotMatch(html, /data-col="local\.status"/);
});

test('variants table answers only loss/gain/status for four strategies', () => {
  const html = renderResults(model);
  const variants = tableHtml(html, 'variants-table');
  assert.equal((variants.match(/<tr data-strategy="/g) ?? []).length, 4);
  assert.equal((variants.match(/<th scope="col"/g) ?? []).length, 5);
  for (const col of ['strategy', 'correct', 'lostVsFull', 'gainedVsFull', 'status']) {
    assert.match(variants, new RegExp(`data-col="${col}"`), `variants column ${col}`);
  }
  assert.doesNotMatch(variants, /data-col="(topK|chunks|promptTokens|retries|latency|quotes)"/);

  const full = variantRowHtml(html, 'full');
  assert.match(full, /<td data-col="strategy"[^>]*scope="row"/);
  assert.match(full, /data-status="complete"/);
  assert.match(full, /full · baseline/);
  assert.equal(cellValue(full, 'correct'), '3/10');
  assert.equal(cellValue(full, 'lostVsFull'), '—');
  assert.equal(cellValue(full, 'gainedVsFull'), '—');
  assert.equal(cellValue(full, 'status'), 'полный');

  const topk3 = variantRowHtml(html, 'topk3');
  assert.equal(cellValue(topk3, 'correct'), '1/10');
  assert.equal(cellValue(topk3, 'lostVsFull'), 'q03, q08, q09');
  assert.equal(cellValue(topk3, 'gainedVsFull'), 'q10');
  assert.match(topk3, /data-count="3"/);

  const truncate = variantRowHtml(html, 'truncate');
  assert.match(truncate, /data-status="partial"/);
  assert.equal(cellValue(truncate, 'correct'), '0/10 (2 из 10)');
  assert.equal(cellValue(truncate, 'lostVsFull'), '—');
  assert.equal(cellValue(truncate, 'status'), 'частично');

  const extractive = variantRowHtml(html, 'extractive');
  assert.match(extractive, /data-status="not_run"/);
  assert.equal(cellValue(extractive, 'correct'), '—');
  assert.equal(cellValue(extractive, 'status'), 'не запускался');
  assert.doesNotMatch(extractive, />0\/10</);
});

test('conclusion is computed from answers and matches the acceptance text', () => {
  const html = renderResults(model);
  const conclusion = html.slice(html.indexOf('id="conclusion"'));
  assert.match(conclusion, /data-computed="true"/);
  assert.match(conclusion, /id="applicability-table"/);
  assert.match(conclusion, /data-applicability="local"/);
  assert.match(conclusion, /data-applicability="cloud"/);
  assert.match(conclusion, /data-applicability="hybrid"/);
  assert.match(conclusion, /data-applicability="extractive"/);
  assert.match(conclusion, /data-conclusion="measurement"/);
  assert.match(conclusion, /data-conclusion="causes"/);
  assert.doesNotMatch(conclusion, /data-conclusion="local-enough"/);
  assert.doesNotMatch(conclusion, /Cloud нужен: q01/);
});

test('changing a verdict recomputes the summary and the conclusion (not static text)', () => {
  const mutated = structuredClone(model);
  const q01 = mutated.control.rows.find((row) => row.id === 'q01');
  q01.local.manual = { verdict: 'correct', score: 1, correct: true };
  q01.comparison = { ...q01.comparison, localEnough: true, cloudCorrect: true, classification: 'localEnough', localVerdict: 'correct' };
  mutated.comparison.control.find((entry) => entry.id === 'q01').classification = 'localEnough';
  mutated.answers = buildAnswersView(mutated);

  const html = renderResults(mutated);
  const local = rowHtml(html, 'local-control');
  assert.equal(cellValue(local, 'correct'), '4/10');
  assert.match(html, /id="applicability-table"/);
  assert.match(html, /Замер:/);
  assert.notDeepEqual(mutated.answers.conclusion.localEnough, model.answers.conclusion.localEnough);
});

test('missing side is n/a, not zero; empty answers render an honest empty conclusion', () => {
  const noCloud = structuredClone(model.answers);
  for (const id of ['cloud-control', 'cloud-traps']) {
    const row = noCloud.rows.find((entry) => entry.id === id);
    row.evaluated = null;
    row.contextFit = null;
    row.format = null;
    row.abstain = null;
    row.retries = null;
    row.correct = null;
    row.latency = null;
  }
  noCloud.conclusion.comparison.control.cloud = null;
  noCloud.conclusion.comparison.traps.cloud = null;
  noCloud.conclusion.cloudNeeded = [];
  noCloud.conclusion.retries.cloud = null;
  noCloud.conclusion.latency.cloudControlMeanMs = null;
  noCloud.conclusion.ratio = null;
  noCloud.conclusion.reasons = noCloud.conclusion.reasons.filter((reason) => reason.side === 'local');

  const html = renderResults({ ok: true, view: 'live', imported: false, answers: noCloud });
  const cloudRow = rowHtml(html, 'cloud-control');
  assert.equal(cellValue(cloudRow, 'contextFit'), 'n/a');
  assert.equal(cellValue(cloudRow, 'format'), 'n/a');
  assert.equal(cellValue(cloudRow, 'correct'), 'n/a');
  assert.equal(cellValue(cloudRow, 'latency'), 'n/a');
  assert.equal(cellValue(rowHtml(html, 'local-control'), 'correct'), '3/10');
  assert.match(html, /data-applicability="hybrid"/);

  const emptyAnswers = {
    version: 1,
    budget: { promptTokens: 6144 },
    rows: ['local-control', 'cloud-control', 'local-traps', 'cloud-traps'].map((id) => ({
      id,
      side: id.split('-')[0],
      scenario: id.endsWith('traps') ? 'trap' : 'control',
      label: id,
      planned: id.endsWith('traps') ? 5 : 10,
      evaluated: null,
      contextFit: null,
      format: null,
      abstain: null,
      retries: null,
      correct: null,
      latency: null,
    })),
    variants: [],
    conclusion: {
      computed: true,
      totalQuestions: 15,
      localEnough: [],
      cloudNeeded: [],
      bothWrong: [],
      bothError: [],
      reasons: [],
      comparison: {},
      retries: {},
      latency: {},
    },
  };
  const emptyHtml = renderResults({ ok: true, view: 'live', imported: false, answers: emptyAnswers });
  assert.match(emptyHtml, /Нет данных для вывода\./);
  assert.equal((emptyHtml.match(/<tr data-row="/g) ?? []).length, 4);
  assert.equal((emptyHtml.match(/<tr data-strategy="/g) ?? []).length, 4);
});

test('empty gateway model renders an honest empty state, not n/a tables or live provenance', () => {
  const empty = buildResultsModel({ view: 'auto' });
  assert.equal(empty.empty, true);
  assert.equal(empty.imported, false);
  assert.equal(empty.view, 'live');

  const html = renderResults(empty);
  assert.match(html, /id="results-empty"/);
  assert.match(html, /Нет данных: импорт Day 28 недоступен и live-прогонов нет\./);
  assert.doesNotMatch(html, /id="summary-table"/);
  assert.doesNotMatch(html, /id="variants-table"/);
  assert.doesNotMatch(html, /data-row=/);
  assert.doesNotMatch(html, /Live run/);
  assert.equal(renderProvenance(empty), 'Нет данных · импорт Day 28 недоступен');

  const server = renderResults(empty, { server: true });
  assert.match(server, /id="results-empty-server"/);
  assert.doesNotMatch(server, /summary-table/);
});

test('renderer escapes ids/labels and never prints private text', () => {
  const malicious = structuredClone(model.answers);
  malicious.rows[0].label = '<img src=x onerror=alert(1)>';
  const html = renderResults({ ok: true, imported: true, view: 'imported', answers: malicious });
  assert.ok(!html.includes('<img src=x'), 'raw injected tag must not survive');
  assert.ok(html.includes('&lt;img src=x'), 'escaped label must be present');

  const serialized = JSON.stringify(model.answers);
  for (const key of ['question', 'answer', 'expected', 'required', 'prompt', 'chunkText', 'rationale', 'quotes']) {
    assert.doesNotMatch(serialized, new RegExp(`"${key}"\\s*:`), `answers must not contain ${key}`);
  }
  assert.doesNotMatch(html, /rationale/i);
  assert.doesNotMatch(html, /chunkText/i);
});

test('provenance is one line and imported is explicitly historical', () => {
  assert.equal(
    renderProvenance(model),
    'Импортированные Day 28 · historical · 2026-12-10T00:40:25Z · sha256 bee2cd2f…',
  );
  assert.equal(renderProvenance({ view: 'live', imported: false }), 'Live run · этот процесс');
  assert.match(renderProvenance(null), /недоступен/);
});

test('server and client render the same dialog content from the same answers', () => {
  const server = renderResults(model, { server: true });
  const client = renderResults(model, { server: false });
  assert.equal(server.replace('data-rendered="server"', 'data-rendered="client"'), client);
  assert.match(server, /data-rendered="server"/);
  assert.match(client, /data-rendered="client"/);
});

test('renderSummaryTable/renderVariantsTable/renderConclusion are standalone pure pieces', () => {
  assert.match(renderSummaryTable(model.answers), /id="summary-table"/);
  assert.match(renderVariantsTable(model.answers), /id="variants-table"/);
  assert.match(renderConclusion(model.answers), /id="conclusion"/);
});
