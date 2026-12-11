import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderResults } from '../table-render.js';
import { loadIndexTemplate, renderIndexPage } from '../server-render.mjs';

/**
 * Read-only compatibility check against the real gateway package.
 *
 * The frontend must not aggregate results itself: this test feeds the real
 * `buildResultsModel` (§7.8) — including its additive `answers` block — to the
 * shared UI renderer and then checks the server-render GET / path.
 */

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const gatewayRoot = path.join(projectRoot, 'packages/dsh-day28-minimal-gateway');

test('backend /results answers render through the shared dialog renderer', async (t) => {
  let Day28Importer;
  let buildResultsModel;
  let renderPage;
  try {
    ({ Day28Importer } = await import(path.join(gatewayRoot, 'src/import-day28.js')));
    ({ buildResultsModel } = await import(path.join(gatewayRoot, 'src/table-model.js')));
    ({ renderPage } = await import(path.join(gatewayRoot, 'src/render.js')));
  } catch {
    t.skip('gateway package not present');
    return;
  }

  const home = mkdtempSync(path.join(tmpdir(), 'day28-ui-compat-'));
  try {
    const importer = new Day28Importer({ projectRoot, home, allowFixture: true });
    await importer.importNow({ force: false });
    assert.equal(importer.state.imported, true);

    const model = buildResultsModel({ view: 'imported', imported: importer.store });
    assert.equal(model.view, 'imported');
    assert.equal(model.imported, true);
    assert.equal(model.schemaVersion, 2);
    assert.equal(model.consistency.ok, true);
    assert.equal(model.answers.rows.length, 4);
    assert.equal(model.answers.rows[0].correct.value, 3);
    assert.equal(model.answers.rows[1].correct.value, 7);
    assert.deepEqual(model.answers.conclusion.localEnough, ['q03', 'q08', 'q09', 'tr04']);
    assert.deepEqual(model.answers.conclusion.retries, { localControl: 13, localTraps: 8, cloud: 6 });

    const html = renderResults(model);
    assert.match(html, /id="summary-table"/);
    assert.match(html, /id="variants-table"/);
    assert.match(html, /id="conclusion"/);
    assert.match(html, /data-rendered="client"/);
    assert.match(html, /data-imported="true"/);
    assert.doesNotMatch(html, /id="control-table"/);
    assert.doesNotMatch(html, /id="trap-table"/);
    assert.equal((html.match(/<tr data-row="/g) ?? []).length, 4);
    assert.equal((html.match(/<tr data-strategy="/g) ?? []).length, 4);
    assert.match(html, /data-row="local-control"/);
    assert.match(html, /data-correct="3"/);
    assert.match(html, /data-correct="7"/);
    assert.match(html, /data-retries-total="13"/);
    assert.match(html, /data-latency-ms="226318"/);
    assert.match(html, /q03, q08, q09/);
    assert.match(html, /0\/10 \(2 из 10\)/);

    // The gateway uses ui/server-render.mjs for GET /; verify that exact path.
    const page = renderPage(model, { template: loadIndexTemplate() });
    assert.ok(!page.includes('<!-- SERVER_RENDER_RESULTS -->'));
    assert.match(page, /data-rendered="server"/);
    assert.match(page, /id="summary-table"/);
    assert.match(page, /id="variants-table"/);
    assert.match(page, /id="conclusion" data-computed="true"/);
    assert.match(page, /<dialog id="results-dialog"[^>]*data-imported="true"/);
    assert.match(page, /Импортированные Day 28 · historical/);
    assert.match(page, /<script type="module" src="\/ui\/app\.js"><\/script>/);
    assert.match(page, /<link rel="stylesheet" href="\/ui\/styles\.css">/);
    assert.ok(page.indexOf('id="summary-table"') < page.indexOf('<script type="module" src="/ui/app.js">'));
    assert.equal((page.match(/<tr data-row="/g) ?? []).length, 4);
    assert.equal((page.match(/<tr data-strategy="/g) ?? []).length, 4);
    assert.match(page, /id="applicability-table"/);
    assert.match(page, /Причины: ретраи 13\/8\/6; 6 ответов[^;]*; local 226 с против 4\.2 с \(×54\)\./);
    assert.match(page, /data-applicability="hybrid"/);

    // No import and no live run: the gateway model is `empty`, not `live`.
    const emptyModel = buildResultsModel({ view: 'auto' });
    assert.equal(emptyModel.empty, true);
    assert.equal(emptyModel.imported, false);
    assert.equal(emptyModel.view, 'live');
    const emptyHtml = renderResults(emptyModel);
    assert.match(emptyHtml, /id="results-empty"/);
    assert.match(emptyHtml, /Нет данных: импорт Day 28 недоступен и live-прогонов нет\./);
    assert.doesNotMatch(emptyHtml, /id="summary-table"/);
    assert.doesNotMatch(emptyHtml, /Live run/);
    const emptyPage = renderPage(emptyModel, { template: loadIndexTemplate() });
    assert.match(emptyPage, /id="results-empty-server"/);
    assert.match(emptyPage, /<dialog id="results-dialog"[^>]*data-imported="false"/);
    assert.doesNotMatch(emptyPage, /id="summary-table"/);
    assert.doesNotMatch(emptyPage, /Live run · этот процесс/);

    const empty = renderIndexPage(null);
    assert.match(empty, /results-empty-server/);
    assert.match(empty, /data-imported="false"/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
