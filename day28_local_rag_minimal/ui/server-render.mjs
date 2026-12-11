/**
 * Server-render helper for GET /.
 *
 * The gateway calls `renderIndexPage(model)` so the first response already
 * contains the same dialog content that `ui/app.js` later refreshes from
 * `GET /day28-minimal/api/results`: one renderer, no second markup
 * implementation, no hard-coded result values.
 */

import { readFileSync } from 'node:fs';

import { renderEmptyState, renderProvenance, renderResults } from './table-render.js';

export const SERVER_RENDER_MARKER = '<!-- SERVER_RENDER_RESULTS -->';
export const SERVER_PROVENANCE_MARKER = '<!-- SERVER_RENDER_PROVENANCE -->';
export const IMPORTED_ATTRIBUTE_PLACEHOLDER = 'data-imported="pending"';

const DEFAULT_TEMPLATE_URL = new URL('./index.html', import.meta.url);

let cachedTemplate = null;

export function loadIndexTemplate() {
  if (cachedTemplate === null) cachedTemplate = readFileSync(DEFAULT_TEMPLATE_URL, 'utf8');
  return cachedTemplate;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Inject the result dialog content into the page template.
 *
 * @param {string} template ui/index.html contents
 * @param {object|null} model `/results` model; null -> server empty state
 * @param {{emptyMessage?: string, server?: boolean}} [options]
 */
export function injectResults(template, model, options = {}) {
  if (!template.includes(SERVER_RENDER_MARKER)) {
    // Do not silently produce a page without the mandatory content.
    throw new Error(`ui/index.html must contain server-render marker ${SERVER_RENDER_MARKER}`);
  }
  const content = model
    ? renderResults(model, { ...options, server: true })
    : renderEmptyState(
      options.emptyMessage
        ?? 'Нет данных: импорт Day 28 недоступен и live-прогонов нет.',
      { id: 'results-empty-server' },
    );

  let page = template.replace(SERVER_RENDER_MARKER, content);
  if (page.includes(SERVER_PROVENANCE_MARKER)) {
    page = page.replace(SERVER_PROVENANCE_MARKER, escapeHtml(renderProvenance(model)));
  }
  const imported = Boolean(model?.imported) || model?.view === 'imported'
    || String(model?.provenance?.kind ?? '').startsWith('imported');
  page = page.replace(IMPORTED_ATTRIBUTE_PLACEHOLDER, `data-imported="${imported ? 'true' : 'false'}"`);
  return page;
}

/** Render the default ui/index.html with server-rendered dialog content. */
export function renderIndexPage(model, options = {}) {
  return injectResults(options.template ?? loadIndexTemplate(), model, options);
}

export default { renderIndexPage, injectResults, SERVER_RENDER_MARKER };
