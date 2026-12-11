import assert from 'node:assert/strict';
import test from 'node:test';

import { createDay29UiServer } from '../scripts/serve-ui.mjs';

async function start() {
  const server = createDay29UiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base };
}

test('day29 ui serves only saved reports', async () => {
  const { server, base } = await start();
  try {
    const reportResponse = await fetch(`${base}/api/report`);
    assert.equal(reportResponse.status, 200);
    assert.match(reportResponse.headers.get('content-type'), /application\/json/);
    const report = await reportResponse.json();
    assert.equal(report.selection.primary.configId, 'C4');
    assert.equal(report.configs.length, 7);
    assert.equal(report.configs.some((config) => 'question' in config), false);
    assert.equal(report.selection.primary.correctManual, 7);

    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Day 29 · Local LLM Lab/);
    assert.match(html, /\/app\.js/);
    assert.match(html, /сохранённые прогоны/);

    const app = await fetch(`${base}/app.js`);
    assert.equal(app.status, 200);
    const js = await app.text();
    assert.match(js, /\/api\/report/);
    assert.match(js, /Сценарии не перезапускаются/);
    assert.doesNotMatch(js, /\/api\/chat/);

    const reportPage = await fetch(`${base}/report`);
    assert.equal(reportPage.status, 200);
    assert.match(await reportPage.text(), /Day 29/);

    const missing = await fetch(`${base}/api/missing`);
    assert.equal(missing.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
