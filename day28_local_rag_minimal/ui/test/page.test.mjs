import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { buildImportedModel } from './fixtures/build-imported-model.mjs';
import {
  injectResults,
  renderIndexPage,
  SERVER_PROVENANCE_MARKER,
  SERVER_RENDER_MARKER,
} from '../server-render.mjs';

const indexPath = fileURLToPath(new URL('../index.html', import.meta.url));
const appPath = fileURLToPath(new URL('../app.js', import.meta.url));
const cssPath = fileURLToPath(new URL('../styles.css', import.meta.url));
const template = readFileSync(indexPath, 'utf8');
const appSource = readFileSync(appPath, 'utf8');
const model = buildImportedModel();

test('ui/index.html declares the Day27-like shell and the dialog placeholder', () => {
  assert.match(template, /^<!doctype html>/i);
  assert.match(template, /<link rel="stylesheet" href="\/ui\/styles\.css">/);
  assert.match(template, /<script type="module" src="\/ui\/app\.js"><\/script>/);

  // header -> .layout(main#chat + aside#panel) -> footer composer -> dialog.
  assert.match(template, /class="topbar"/);
  assert.match(template, /<div class="layout">/);
  assert.match(template, /<main id="chat"/);
  assert.match(template, /<div id="messages"/);
  assert.match(template, /<aside id="panel"/);
  assert.match(template, /<footer class="composer">/);
  assert.match(template, /<form id="chat-form"/);
  assert.match(template, /id="chat-input"/);
  assert.match(template, /id="chat-send"/);
  assert.match(template, /id="chat-cancel"[^>]*disabled/);
  assert.match(template, /id="rag-toggle"[^>]*aria-pressed="false"/);

  for (const id of [
    'panel-toggle', 'panel-close', 'model-line', 'cancel-run', 'clear-live', 'run-progress',
    'progress-fill', 'progress-text', 'panel-error', 'open-results',
    'results-dialog', 'results-content', 'results-close', 'results-provenance',
  ]) {
    assert.match(template, new RegExp(`id="${id}"`), `missing #${id}`);
  }

  for (const scenario of ['local-control', 'local-traps', 'cloud', 'context-variants']) {
    assert.match(template, new RegExp(`data-scenario="${scenario}"`), `scenario ${scenario}`);
  }
  assert.equal((template.match(/data-scenario="/g) ?? []).length, 4);
  assert.match(template, /id="scenario-cloud"[^>]*disabled/);

  // The dialog is a body-level sibling of .layout, not nested in chat/panel.
  const dialogIndex = template.indexOf('<dialog id="results-dialog"');
  assert.ok(dialogIndex > template.indexOf('</footer>'), 'dialog must follow the footer');
  assert.ok(template.indexOf(SERVER_RENDER_MARKER) > template.indexOf('id="results-content"'));
  assert.ok(template.includes(SERVER_PROVENANCE_MARKER));

  // Anti-dashboard: the old cards/tables/detail are gone from the shell.
  for (const removed of [
    'status-grid', 'events-log', 'smoke-q03', 'smoke-result', 'view-switch',
    'detail-dialog', 'results-root', 'control-table', 'trap-table',
    'reimport', 'reset import', 'error-banner',
  ]) {
    assert.equal(template.includes(removed), false, `dashboard remnant: ${removed}`);
  }

  // No result constants are typed into the template.
  assert.doesNotMatch(template, /\b3\/10\b/);
  assert.doesNotMatch(template, /\b7\/10\b/);
  assert.doesNotMatch(template, /q03, q08, q09/);
  assert.doesNotMatch(template, /react|dsh-web-app|@deepseek-ai\/dsh-client/i);
  assert.match(template, /<noscript>/);
});

test('server-rendered GET / contains dialog tables and computed conclusion without JS', () => {
  const page = renderIndexPage(model);
  assert.equal(page.includes(SERVER_RENDER_MARKER), false, 'server marker must be replaced');
  assert.equal(page.includes(SERVER_PROVENANCE_MARKER), false, 'provenance marker must be replaced');
  assert.doesNotMatch(page, /data-imported="pending"/);

  assert.match(page, /<dialog id="results-dialog"[^>]*data-imported="true"/);
  assert.match(page, /<div id="results-content">[\s\S]*data-rendered="server"/);
  assert.match(page, /data-rendered="server"/);
  assert.match(page, /id="summary-table"/);
  assert.match(page, /id="variants-table"/);
  assert.match(page, /id="conclusion" data-computed="true"/);
  assert.match(page, /Импортированные Day 28 · historical/);
  assert.match(page, /sha256 bee2cd2f/);

  const body = page.slice(page.indexOf('id="results-content"'));
  const tableStart = body.indexOf('id="summary-table"');
  const scriptStart = page.indexOf('<script type="module" src="/ui/app.js">');
  assert.ok(tableStart !== -1 && scriptStart > page.indexOf('id="summary-table"'), 'tables must precede app.js');

  assert.equal((page.match(/<tr data-row="(local|cloud)-(control|traps)"/g) ?? []).length, 4);
  assert.equal((page.match(/<tr data-strategy="(full|topk3|truncate|extractive)"/g) ?? []).length, 4);

  assert.match(page, /да · 10\/10 · ≤3683\/6144/);
  assert.match(page, /да · 10\/10 · ≤3308\/6144/);
  assert.match(page, /да · 5\/5 · ≤3638\/6144/);
  assert.match(page, /да · 5\/5 · ≤3184\/6144/);
  assert.match(page, /6\/6 ok · 9\/16/);
  assert.match(page, /7\/7 ok · 18\/18/);
  assert.match(page, /1\/5 · 0\/5/);
  assert.match(page, /5\/5 · 0\/5/);
  assert.match(page, /13 · 3/);
  assert.match(page, /8 · 3/);
  assert.match(page, /6 · 0/);
  assert.match(page, /3\/10/);
  assert.match(page, /7\/10/);
  assert.match(page, /226 с/);
  assert.match(page, /4\.2 с/);
  assert.match(page, /156 с/);
  assert.match(page, /2\.0 с/);

  assert.match(page, /full · baseline/);
  assert.match(page, /topk3/);
  assert.match(page, /q03, q08, q09/);
  assert.match(page, /q10/);
  assert.match(page, /0\/10 \(2 из 10\)/);
  assert.match(page, /не запускался/);

  const conclusion = page.slice(page.indexOf('id="conclusion"'), page.indexOf('</section>', page.indexOf('id="conclusion"')));
  assert.match(conclusion, /id="applicability-table"/);
  assert.match(conclusion, /data-applicability="local"/);
  assert.match(conclusion, /data-applicability="cloud"/);
  assert.match(conclusion, /data-applicability="hybrid"/);
  assert.match(conclusion, /data-applicability="extractive"/);
  assert.match(conclusion, /data-conclusion="measurement"/);
});

test('server-render helper fails loudly and renders an honest empty state', () => {
  assert.throws(
    () => injectResults('<html><body><div id="results-content"></div></body></html>', model),
    /server-render marker/,
  );
  const empty = renderIndexPage(null);
  assert.match(empty, /id="results-empty-server"/);
  assert.match(empty, /импорт Day 28 недоступен/);
  assert.match(empty, /data-imported="false"/);
  assert.match(empty, /data-action="import"/);
});

test('ui/app.js is a chat + panel controller without dashboard code or constants', () => {
  assert.match(appSource, /EventSource\('\/events'\)/);
  assert.match(appSource, /const API = '\/day28-minimal\/api'/);
  assert.match(appSource, /\/results\?view=\$\{view\}/);
  assert.match(appSource, /view = .*'imported'.*'auto'/);
  assert.match(appSource, /\/runs`/);
  assert.match(appSource, /\/runs\/\$\{encodeURIComponent\(runId\)\}\/cancel/);
  assert.match(appSource, /`\$\{API\}\/clear`/);
  assert.match(appSource, /`\$\{API\}\/import`/);
  assert.match(appSource, /\/agent\/chat/);
  assert.match(appSource, /\/agent\/cancel/);
  assert.match(appSource, /`\$\{API\}\/rag\/ask\/stream`/);
  assert.match(appSource, /updateRagToggle/);
  assert.match(appSource, /showModal\(\)/);
  assert.match(appSource, /renderResults\(state\.model/);
  assert.match(appSource, /results-content/);
  assert.match(appSource, /startPolling/);
  assert.match(appSource, /dialog-open/);
  assert.match(appSource, /resultsFresh/);

  for (const removed of ['detail-dialog', 'smoke-q03', 'smoke-result', 'view-switch', 'events-log', 'status-agent']) {
    assert.equal(appSource.includes(removed), false, `dashboard remnant: ${removed}`);
  }
  assert.doesNotMatch(appSource, /\b3\/10\b/);
  assert.doesNotMatch(appSource, /\b7\/10\b/);
  assert.doesNotMatch(appSource, /q03, q08, q09/);
  assert.doesNotMatch(appSource, /react|dsh-web-app|@deepseek-ai\/dsh-client/i);
});

test('ui/styles.css styles the chat/panel/dialog layout and responsive table', () => {
  const css = readFileSync(cssPath, 'utf8');
  assert.match(css, /\.layout/);
  assert.match(css, /#panel\s*\{/);
  assert.match(css, /#results-dialog/);
  assert.match(css, /#summary-table|\.table-wrap/);
  assert.match(css, /#conclusion/);
  assert.match(css, /body\.dialog-open/);
  assert.match(css, /\.topbar[^}]*z-index:\s*30/);
  assert.match(css, /#panel-close/);
  assert.match(css, /@media \(max-width: 900px\)/);
  assert.match(css, /prefers-reduced-motion/);
  assert.ok(css.length > 4000);
});
