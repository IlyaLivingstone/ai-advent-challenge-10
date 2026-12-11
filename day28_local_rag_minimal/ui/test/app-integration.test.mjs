import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { buildImportedModel } from './fixtures/build-imported-model.mjs';
import { buildResultsModel } from '../../packages/dsh-day28-minimal-gateway/src/table-model.js';

/**
 * Small DOM shim: enough for ui/app.js init(), one /results render, dialog
 * open/close and a scenario click. No jsdom dependency (the project stays
 * offline/minimal).
 */

class FakeClassList {
  constructor() { this.values = new Set(); }
  add(...names) { for (const name of names) this.values.add(name); }
  remove(...names) { for (const name of names) this.values.delete(name); }
  contains(name) { return this.values.has(name); }
  toggle(name, force) {
    const next = force === undefined ? !this.values.has(name) : Boolean(force);
    if (next) this.values.add(name); else this.values.delete(name);
    return next;
  }
}

class FakeElement {
  constructor(tag = 'div', id = '') {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.children = [];
    this.parent = null;
    this.dataset = {};
    this.classList = new FakeClassList();
    this.style = {};
    this.attributes = {};
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.className = '';
    this.open = false;
    this._text = '';
    this.innerHTML = '';
  }
  get textContent() { return this._text; }
  set textContent(value) { this._text = String(value ?? ''); this.innerHTML = ''; }
  appendChild(child) { this.children.push(child); child.parent = this; return child; }
  prepend(child) { this.children.unshift(child); child.parent = this; return child; }
  get lastElementChild() { return this.children[this.children.length - 1] ?? null; }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
  }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  matches(selector) {
    if (selector === '[data-view]') return this.dataset.view !== undefined;
    if (selector === '[data-scenario]') return this.dataset.scenario !== undefined;
    if (selector === '[data-action]') return this.dataset.action !== undefined;
    if (selector === '[data-scenario-item]') return this.dataset.scenarioItem !== undefined;
    if (selector === '[data-state="running"]') return this.dataset.state === 'running';
    return false;
  }
  querySelectorAll(selector) {
    const selectors = selector.split('][').map((part, index, all) => {
      let value = part;
      if (index > 0) value = `[${value}`;
      if (index < all.length - 1) value = `${value}]`;
      return value;
    });
    const result = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (selectors.every((entry) => child.matches(entry))) result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }
  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parent;
    }
    return false;
  }
  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches?.(selector)) return node;
      node = node.parent;
    }
    return null;
  }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() { this.ownerDocument.activeElement = this; }
}

function makeDocument() {
  const template = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');
  const ids = [...template.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
  const elements = new Map(ids.map((id) => [id, new FakeElement('div', id)]));
  const document = {
    hidden: false,
    activeElement: null,
    body: new FakeElement('body'),
    listeners: new Map(),
    getElementById(id) { return elements.get(id) ?? null; },
    createElement(tag) { const element = new FakeElement(tag); element.ownerDocument = document; return element; },
    addEventListener(type, handler) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(handler);
    },
    removeEventListener() {},
    querySelectorAll(selector) {
      if (selector === '[data-scenario]') return scenarioButtons;
      if (selector === '[data-action]') return [];
      return [];
    },
  };

  for (const element of elements.values()) element.ownerDocument = document;
  document.body.ownerDocument = document;

  const scenarioButtons = [];
  for (const scenario of ['local-control', 'local-traps', 'context-variants', 'cloud']) {
    const button = new FakeElement('button');
    button.ownerDocument = document;
    button.dataset.scenario = scenario;
    if (scenario === 'cloud') button.disabled = true;
    scenarioButtons.push(button);
  }
  for (const id of ['panel-error']) {
    const element = elements.get(id);
    if (element) element.hidden = true;
  }
  return { document, elements, scenarioButtons };
}

function jsonResponse(data, status = 200) {
  const text = JSON.stringify(data);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'ERROR',
    async text() { return text; },
  };
}

function click(element) {
  const handlers = element.listeners.get('click') ?? [];
  assert.ok(handlers.length > 0, `no click handler on #${element.id}`);
  for (const handler of handlers) handler({ preventDefault() {}, target: element });
}

test('app initializes the chat/panel shell, opens the dialog and preserves chat state', async () => {
  const { document, elements } = makeDocument();
  const model = buildImportedModel();
  const calls = [];
  const intervals = [];

  const original = {
    document: globalThis.document,
    window: globalThis.window,
    fetch: globalThis.fetch,
    EventSource: globalThis.EventSource,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  };

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.handlers = new Map();
      FakeEventSource.instances.push(this);
      setTimeout(() => this.onopen?.(), 0);
    }
    addEventListener(name, handler) {
      if (!this.handlers.has(name)) this.handlers.set(name, []);
      this.handlers.get(name).push(handler);
    }
    emit(name, data) {
      for (const handler of this.handlers.get(name) ?? []) handler({ data: JSON.stringify(data) });
    }
    close() {}
  }
  FakeEventSource.instances = [];

  const fetchStub = async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/day28-minimal/api/status') {
      return jsonResponse({
        port: 3096,
        agent: { state: 'ready', provider: 'ollama', model: 'qwen3.5:4b', sessionId: 'session-1' },
        rag: { java: 'ready', indexes: { s1: '98 chunks' }, ollama: 'ready', model: 'qwen3.5:4b' },
        import: { state: 'imported' },
        cloud: { gate: 'closed' },
      });
    }
    if (url === '/day28-minimal/api/scenarios') {
      return jsonResponse({
        scenarios: [
          { id: 'local-control', available: true },
          { id: 'local-traps', available: true },
          { id: 'cloud', available: false, reason: 'gate closed' },
          { id: 'context-variants', available: true },
        ],
      });
    }
    if (url.startsWith('/day28-minimal/api/results')) return jsonResponse(model);
    if (url === '/day28-minimal/api/runs') {
      return jsonResponse({ runId: 'run-1', scenario: JSON.parse(init.body).scenario, totalItems: 10, status: 'starting' });
    }
    if (url === '/day28-minimal/api/runs/run-1/cancel') return jsonResponse({ ok: true, status: 'cancelling' });
    if (url === '/day28-minimal/api/runs/run-1/item/q01') {
      return jsonResponse({
        itemId: 'q01',
        status: 'answered',
        answer: 'Ответ q01',
        sources: [{ file: 'docs/article.md', section: 'Раздел', chunk_id: 'chunk-1' }],
      });
    }
    if (url === '/day28-minimal/api/clear') return jsonResponse({ ok: true, cleared: 'live' });
    return jsonResponse({ error: 'not_found' }, 404);
  };

  let mediaMatches = false;
  try {
    globalThis.document = document;
    globalThis.window = {
      EventSource: FakeEventSource,
      addEventListener() {},
      matchMedia: () => ({ matches: mediaMatches }),
    };
    globalThis.fetch = fetchStub;
    globalThis.EventSource = FakeEventSource;
    globalThis.setInterval = (handler) => { intervals.push(handler); return intervals.length; };
    globalThis.clearInterval = () => {};

    await import(`../app.js?dom-shim=${Date.now()}`);
    await new Promise((resolve) => setTimeout(resolve, 120));

    // Data pipeline actually ran; no hard-coded values in the page.
    assert.ok(calls.some((call) => call.url.startsWith('/day28-minimal/api/results')));
    assert.ok(calls.some((call) => call.url === '/day28-minimal/api/status'));
    assert.ok(calls.some((call) => call.url === '/day28-minimal/api/scenarios'));
    assert.equal(elements.get('model-line').textContent, 'qwen3.5:4b · ready · cloud: gated');

    const cloudButton = getScenario(document, 'cloud');
    assert.equal(cloudButton.disabled, true);

    // Server-rendered content is already in the DOM; the client keeps the chat.
    const messages = elements.get('messages');
    messages.innerHTML = '<div class="keep">keep chat</div>';
    const input = elements.get('chat-input');
    input.value = 'черновик';

    const dialog = elements.get('results-dialog');
    const content = elements.get('results-content');

    // Open: modal + focus on close, tables/conclusion from cached answers.
    click(elements.get('open-results'));
    assert.equal(dialog.open, true);
    assert.equal(document.body.classList.contains('dialog-open'), true);
    assert.equal(document.activeElement?.id, 'results-close');
    assert.match(content.innerHTML, /id="summary-table"/);
    assert.match(content.innerHTML, /id="variants-table"/);
    assert.match(content.innerHTML, /id="conclusion"/);
    assert.match(content.innerHTML, /data-rendered="client"/);
    assert.match(content.innerHTML, /3\/10/);
    assert.match(content.innerHTML, /q03, q08, q09/);
    assert.match(content.innerHTML, /data-applicability="cloud"/);
    assert.equal(messages.innerHTML, '<div class="keep">keep chat</div>');
    assert.equal(input.value, 'черновик');

    // Close via X: focus returns to the results button, chat still intact.
    click(elements.get('results-close'));
    assert.equal(dialog.open, false);
    assert.equal(document.body.classList.contains('dialog-open'), false);
    assert.equal(document.activeElement?.id, 'open-results');
    assert.equal(messages.innerHTML, '<div class="keep">keep chat</div>');
    assert.equal(input.value, 'черновик');

    // Escape (native cancel) closes without touching chat or cancelling runs.
    click(elements.get('open-results'));
    const cancelHandler = (dialog.listeners.get('cancel') ?? [])[0];
    assert.ok(cancelHandler, 'dialog must handle cancel/Escape');
    let prevented = false;
    cancelHandler({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(dialog.open, false);

    // Backdrop click closes only when the target is the dialog itself.
    click(elements.get('open-results'));
    const dialogClick = (dialog.listeners.get('click') ?? [])[0];
    dialogClick({ target: 'not-the-dialog' });
    assert.equal(dialog.open, true);
    dialogClick({ target: dialog });
    assert.equal(dialog.open, false);

    // A scenario button starts one run; cloud stays gated.
    const localButton = getScenario(document, 'local-control');
    click(localButton);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const runCall = calls.find((call) => call.url === '/day28-minimal/api/runs');
    assert.ok(runCall, 'scenario click must POST /runs');
    assert.equal(runCall.init.method, 'POST');
    assert.deepEqual(JSON.parse(runCall.init.body), { scenario: 'local-control' });
    assert.match(elements.get('progress-text').textContent, /^run local-control · готово 0\/10/);
    assert.equal(elements.get('panel-error').hidden, true);
    assert.equal(elements.get('cancel-run').disabled, false);
    assert.equal(elements.get('clear-live').disabled, true);

    // The current question is visible immediately; a completed item replaces
    // the pending bubble with the in-memory answer and sources.
    const scenarioSource = FakeEventSource.instances[0];
    scenarioSource.emit('item-start', {
      runId: 'run-1', scenario: 'local-control', itemId: 'q01', questionId: 'q01',
      question: 'Вопрос q01', completed: 0, total: 10,
    });
    assert.match(elements.get('progress-text').textContent, /сейчас q01/);
    assert.ok(messages.children.some((child) => child.textContent === 'Вопрос q01'));
    const pending = messages.children.find((child) => child.dataset.scenarioItem === 'q01');
    assert.ok(pending, 'pending assistant bubble for q01');
    scenarioSource.emit('item', { runId: 'run-1', itemId: 'q01', completed: 1, total: 10 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.match(pending.textContent, /Ответ q01/);
    assert.match(pending.textContent, /docs\/article\.md/);
    assert.match(pending.textContent, /chunk-1/);
    assert.equal(pending.classList.contains('partial'), false);

    // Cancel while the run is active: POST /runs/{runId}/cancel, chat untouched.
    click(elements.get('cancel-run'));
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.ok(calls.some((call) => call.url === '/day28-minimal/api/runs/run-1/cancel' && call.init.method === 'POST'));
    assert.ok(messages.innerHTML.includes('<div class="keep">keep chat</div>'));
    assert.match(pending.textContent, /Ответ q01/);

    // SSE run-complete keeps `готово · N/N`, re-enables scenarios and clear.
    const source = FakeEventSource.instances[0];
    source.emit('run-complete', { runId: 'run-1', status: 'completed', completed: 10, total: 10 });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(elements.get('progress-text').textContent, 'готово · 10/10');
    assert.equal(elements.get('cancel-run').disabled, true);
    assert.equal(elements.get('clear-live').disabled, false);
    assert.equal(getScenario(document, 'local-control').disabled, false);
    assert.equal(getScenario(document, 'cloud').disabled, true);

    // Clear live returns to idle, keeps the chat and preserves the import.
    click(elements.get('clear-live'));
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.ok(calls.some((call) => call.url === '/day28-minimal/api/clear' && call.init.method === 'POST'));
    assert.equal(elements.get('progress-text').textContent, 'idle');
    assert.equal(messages.innerHTML, '<div class="keep">keep chat</div>');

    // Responsive drawer: the header toggle stays clickable above the fixed
    // panel, and close/outside-click/Escape all dismiss it with focus return.
    mediaMatches = true;
    click(elements.get('panel-toggle'));
    assert.equal(elements.get('panel').dataset.open, 'true');
    assert.equal(elements.get('panel-toggle').getAttribute('aria-expanded'), 'true');
    assert.equal(document.activeElement?.id, 'panel-close');

    click(elements.get('panel-close'));
    assert.equal(elements.get('panel').dataset.open, 'false');
    assert.equal(elements.get('panel-toggle').getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement?.id, 'panel-toggle');

    click(elements.get('panel-toggle'));
    for (const handler of document.listeners.get('click') ?? []) {
      handler({ target: elements.get('chat-input') });
    }
    assert.equal(elements.get('panel').dataset.open, 'false');

    click(elements.get('panel-toggle'));
    for (const handler of document.listeners.get('keydown') ?? []) {
      handler({ key: 'Escape' });
    }
    assert.equal(elements.get('panel').dataset.open, 'false');
    mediaMatches = false;
  } finally {
    globalThis.document = original.document;
    globalThis.window = original.window;
    globalThis.fetch = original.fetch;
    globalThis.EventSource = original.EventSource;
    globalThis.setInterval = original.setInterval;
    globalThis.clearInterval = original.clearInterval;
  }
});

test('app shows the honest empty state for a gateway model with empty:true', async () => {
  const { document, elements } = makeDocument();
  const emptyModel = buildResultsModel({ view: 'auto' });
  assert.equal(emptyModel.empty, true);

  const original = {
    document: globalThis.document,
    window: globalThis.window,
    fetch: globalThis.fetch,
    EventSource: globalThis.EventSource,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  };

  class FakeEventSource {
    constructor() { setTimeout(() => this.onopen?.(), 0); }
    addEventListener() {}
    close() {}
  }

  const fetchStub = async (url) => {
    if (url === '/day28-minimal/api/status') {
      return jsonResponse({ port: 3096, agent: { state: 'idle' }, rag: { model: 'qwen3.5:4b' }, cloud: { gate: 'closed' } });
    }
    if (url === '/day28-minimal/api/scenarios') return jsonResponse({ scenarios: [] });
    if (url.startsWith('/day28-minimal/api/results')) return jsonResponse(emptyModel);
    return jsonResponse({ error: 'not_found' }, 404);
  };

  try {
    globalThis.document = document;
    globalThis.window = {
      EventSource: FakeEventSource,
      addEventListener() {},
      matchMedia: () => ({ matches: false }),
    };
    globalThis.fetch = fetchStub;
    globalThis.EventSource = FakeEventSource;
    globalThis.setInterval = () => 1;
    globalThis.clearInterval = () => {};

    await import(`../app.js?dom-shim-empty=${Date.now()}`);
    await new Promise((resolve) => setTimeout(resolve, 100));

    click(elements.get('open-results'));
    const content = elements.get('results-content');
    assert.match(content.innerHTML, /id="results-empty"/);
    assert.match(content.innerHTML, /Нет данных: импорт Day 28 недоступен и live-прогонов нет\./);
    assert.doesNotMatch(content.innerHTML, /id="summary-table"/);
    assert.doesNotMatch(content.innerHTML, /data-row=/);
    assert.doesNotMatch(content.innerHTML, /Live run/);
    assert.equal(elements.get('results-provenance').textContent, 'Нет данных · импорт Day 28 недоступен');
    assert.equal(elements.get('results-dialog').dataset.imported, 'false');
  } finally {
    globalThis.document = original.document;
    globalThis.window = original.window;
    globalThis.fetch = original.fetch;
    globalThis.EventSource = original.EventSource;
    globalThis.setInterval = original.setInterval;
    globalThis.clearInterval = original.clearInterval;
  }
});

function getScenario(document, scenario) {
  const buttons = document.querySelectorAll('[data-scenario]');
  const button = buttons.find((entry) => entry.dataset.scenario === scenario);
  assert.ok(button, `scenario button ${scenario}`);
  return button;
}
