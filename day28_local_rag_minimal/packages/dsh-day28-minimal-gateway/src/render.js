/**
 * Server-side page renderer.
 *
 * The production path uses `ui/index.html` + `ui/server-render.mjs`, so the
 * first response is rendered by the SAME pure module as the client
 * (`ui/table-render.js`). There is no second table implementation here: when
 * the template is unavailable, a tiny static fallback shell is filled with the
 * same shared renderer.
 */

import { injectResults, SERVER_RENDER_MARKER } from '../../../ui/server-render.mjs';

const FALLBACK_TEMPLATE = `<!doctype html>
<html lang="ru" data-day28-minimal="1">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark">
  <title>Day 28 minimal · Local RAG</title>
  <link rel="stylesheet" href="/ui/styles.css">
</head>
<body class="fallback-page">
  <header class="topbar">
    <div class="brand">
      <span class="eyebrow">Day 28 · minimal · :3096</span>
      <h1>Local RAG</h1>
    </div>
  </header>
  <main class="fallback-results">
    <h2 id="results-title">Результаты</h2>
    <p id="results-provenance"><!-- SERVER_RENDER_PROVENANCE --></p>
    <div id="results-content">
      <!-- SERVER_RENDER_RESULTS -->
    </div>
  </main>
</body>
</html>`;

export function renderPage(model, { title = 'Day 28 minimal RAG', template = null } = {}) {
  if (typeof template === 'string' && template.length > 0) {
    if (!template.includes(SERVER_RENDER_MARKER)) {
      throw new Error(`ui/index.html must contain server-render marker ${SERVER_RENDER_MARKER}`);
    }
    return injectResults(template, model, { server: true });
  }
  const page = FALLBACK_TEMPLATE.replace('<title>Day 28 minimal · Local RAG</title>', `<title>${title}</title>`);
  return injectResults(page, model, { server: true });
}

export default { renderPage };
