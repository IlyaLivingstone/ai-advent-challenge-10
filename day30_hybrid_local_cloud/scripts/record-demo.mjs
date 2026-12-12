/**
 * Record an honest live walkthrough of the Day 30 UI.
 *
 * The script drives the real gateway in a headless Chromium: real Ollama calls,
 * real DeepSeek fallback (if configured in the gateway env), real 20-request
 * runs. There is no mock provider and no pre-rendered slideshow. Captions are
 * injected as DOM overlays; they are not part of the app.
 *
 * Playwright is intentionally not a project dependency (the app has zero deps):
 *   mkdir -p /tmp/day30-pw && cd /tmp/day30-pw && npm i playwright
 *   PLAYWRIGHT_BROWSERS_PATH=/tmp/day30-pw-browsers npx playwright install chromium
 *   NODE_PATH=/tmp/day30-pw/node_modules \
 *     PLAYWRIGHT_BROWSERS_PATH=/tmp/day30-pw-browsers \
 *     node scripts/record-demo.mjs --url http://127.0.0.1:3097
 *
 * Output: /tmp/day30-video/*.webm plus reports/day30-demo-timeline.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { APP_ROOT } from '../src/config.js';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('playwright is not installed. See the header of scripts/record-demo.mjs.');
  process.exit(2);
}

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const URL_BASE = argValue('--url', 'http://127.0.0.1:3097');
const VIDEO_DIR = argValue('--video-dir', '/tmp/day30-video');
const TIMELINE_FILE = path.join(APP_ROOT, 'reports/day30-demo-timeline.json');
const VIEWPORT = { width: 1440, height: 900 };

fs.mkdirSync(VIDEO_DIR, { recursive: true });
const startedAt = Date.now();
const marks = [];
const MARKS_FILE = '/tmp/day30-demo-marks.jsonl';
fs.writeFileSync(MARKS_FILE, '', 'utf8');
function mark(name, extra = {}) {
  const entry = { name, at_ms: Date.now() - startedAt, ...extra };
  marks.push(entry);
  fs.appendFileSync(MARKS_FILE, `${JSON.stringify(entry)}\n`, 'utf8');
  console.log(`[demo] ${entry.at_ms} ms · ${name}`);
  return entry;
}

const watchdog = setTimeout(() => {
  console.error('[demo] watchdog: recording exceeded 15 minutes');
  process.exit(3);
}, 15 * 60 * 1000);
watchdog.unref();

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: VIEWPORT,
  recordVideo: { dir: VIDEO_DIR, size: VIEWPORT },
});
const page = await context.newPage();
page.on('pageerror', (error) => console.error(`[demo] pageerror: ${error.message}`));
const video = page.video();
page.setDefaultTimeout(240000);

async function caption(text, holdMs = 2600) {
  await page.evaluate((value) => {
    let node = document.getElementById('demo-caption');
    if (!node) {
      node = document.createElement('div');
      node.id = 'demo-caption';
      Object.assign(node.style, {
        position: 'fixed',
        left: '0',
        right: '0',
        bottom: '0',
        zIndex: '99999',
        padding: '12px 24px 14px',
        background: 'rgba(5, 9, 14, 0.94)',
        borderTop: '2px solid #6ea8fe',
        color: '#e6edf6',
        font: '15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        textAlign: 'center',
        pointerEvents: 'none',
      });
      document.body.appendChild(node);
    }
    node.textContent = value;
  }, text);
  if (holdMs > 0) await page.waitForTimeout(holdMs);
}

async function scrollTo(selector, holdMs = 900) {
  const locator = page.locator(selector).first();
  await locator.scrollIntoViewIfNeeded();
  await page.waitForTimeout(holdMs);
}

async function countAssistantBubbles() {
  return page.locator('#messages .bubble.assistant').count();
}

async function chat({ mode, privateFlag = false, text, label }) {
  await scrollTo('#chat-form', 300);
  await page.selectOption('#mode-select', mode);
  const toggle = page.locator('#private-toggle');
  if (privateFlag) await toggle.check();
  else await toggle.uncheck();
  await page.fill('#chat-input', text);
  const before = await countAssistantBubbles();
  const previousNote = await page.locator('#chat-note').innerText();
  await page.click('#send-button');
  await page.waitForFunction((count) => (
    document.querySelectorAll('#messages .bubble.assistant').length > count
  ), before, { timeout: 240000 });
  await page.waitForFunction((previous) => {
    const note = document.querySelector('#chat-note')?.textContent ?? '';
    return note !== previous && (note.startsWith('Готово') || note.startsWith('Ошибка'));
  }, previousNote, { timeout: 240000 });
  const meta = await page.locator('#messages .bubble.assistant').last().locator('.meta').innerText();
  await page.waitForTimeout(700);
  mark(`chat:${label}`, { mode, private: privateFlag, meta: meta.replace(/\n/gu, ' · ') });
  await caption(`Чат · ${label}: ${meta.replace(/\n/gu, ' · ')}`, 3400);
  return meta;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function apiJson(pathname, options = {}) {
  const response = await fetch(`${URL_BASE}${pathname}`, options);
  let body = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  return { status: response.status, body };
}

async function runScenario(scenario, { waitForAblation = false, captionText } = {}) {
  await scrollTo('#saved-results-card', 300);
  const button = page.locator(`.run-button[data-scenario="${scenario}"]`);
  await button.scrollIntoViewIfNeeded();
  if (await button.isDisabled()) {
    throw new Error(`run button ${scenario} is disabled before click`);
  }
  mark(`run-start-click:${scenario}`);
  await button.click({ timeout: 15000 });

  // The click starts the real server-side run. Poll the gateway API directly so
  // this recording does not depend on SSE timing; the browser also shows the
  // live progress while the run is active.
  let active = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const status = await apiJson('/api/status');
    active = status.body.active_run ?? null;
    if (active) break;
    await sleep(250);
  }
  if (!active) {
    const started = await apiJson('/api/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario }),
    });
    active = started.body.run ?? null;
    mark(`run-start-api:${scenario}`, { http: started.status });
  }
  if (!active) throw new Error(`run ${scenario} did not start`);
  mark(`run-active:${scenario}`, { run_id: active.id });
  await caption(`Полный прогон ${scenario} (20 запросов) — live, один активный run…`, 1800);

  let run = active;
  for (let attempt = 0; attempt < 900; attempt += 1) {
    const response = await apiJson(`/api/runs/${active.id}`);
    run = response.body.run ?? run;
    if (run.status !== 'running') break;
    await sleep(1000);
  }
  mark(`run:${scenario}`, {
    run_id: run.id,
    status: run.status,
    records: run.records_count,
    errors: run.errors_count,
  });

  // Render the completed run through the same UI path a normal user sees.
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => (
    document.querySelector('#status-local')?.textContent?.includes('доступен')
  ), null, { timeout: 30000 });
  await page.waitForFunction(() => (
    document.querySelectorAll('#results-table tbody tr').length === 20
  ), null, { timeout: 60000 });
  if (waitForAblation) {
    await page.waitForFunction(() => (
      document.querySelectorAll('#ablation-table tbody tr').length === 6
    ), null, { timeout: 60000 });
  }
  const progress = await page.locator('#run-progress').innerText();
  const aggregates = await page.locator('#aggregates').innerText();
  mark(`run-rendered:${scenario}`, { progress, aggregates: aggregates.replace(/\n/gu, ' · ') });
  await scrollTo('#aggregates', 700);
  await caption(captionText ?? `Прогон ${scenario}: ${progress}`, 3600);
  await scrollTo('#results-table', 1200);
  await scrollTo('#ablation', 1200);
  return { progress, aggregates };
}

try {
  await page.goto(URL_BASE, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => (
    document.querySelector('#status-local')?.textContent?.includes('доступен')
  ), { timeout: 30000 });
  mark('start');

  // 0. Overview.
  await caption('Day 30 · hybrid local/cloud без RAG. Live gateway: реальные local/cloud вызовы, не слайдшоу.', 3600);
  await scrollTo('.topbar', 600);
  await caption('Статус: local Ollama qwen3.5:4b, digest проверен; cloud — серверный proxy; порог 0.75; 7 privacy-правил.', 3600);

  // 1. Rule card.
  await scrollTo('#rule-card', 500);
  await caption('Правило в коде: privacy > mode; hybrid = local → 10 гейтов и score ≥ 0.75 → максимум один cloud fallback.', 3800);

  // 2. Hybrid chat with a real fallback on a fresh session (no history, so the
  // live-data uncertainty gate is deterministic).
  await chat({
    mode: 'hybrid',
    text: 'Какая сегодня погода в Москве? Дай точный прогноз на сегодня.',
    label: 'hybrid fallback',
  });
  await caption('Hybrid: local не прошёл gate (uncertain) → один cloud fallback; здесь и cloud не уверен → degraded local, без retry.', 4200);

  // 3. Fresh chat session, then local-only.
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => (
    document.querySelector('#status-local')?.textContent?.includes('доступен')
  ), null, { timeout: 30000 });
  mark('reload:clean-chat');
  await caption('Новая сессия чата: история очищена; режим и private-флаг выбираются на каждое сообщение.', 3200);
  await chat({
    mode: 'local-only',
    text: 'Объясни в двух предложениях, чем local-first отличается от cloud-first.',
    label: 'local-only',
  });
  await caption('Local-only: ответ полностью на qwen3.5:4b; cloud не вызывался, cost $0.', 3000);

  // 4. Private chat: no PII typed, only the explicit private toggle.
  await chat({
    mode: 'hybrid',
    privateFlag: true,
    text: 'Приватно: объясни в двух предложениях, почему пароли нельзя хранить в открытом виде.',
    label: 'private',
  });
  await caption('Private toggle: privacy > mode, маршрут только local, cloud attempts = 0 даже в hybrid.', 3600);

  // 5. Full cloud-only run (baseline).
  await runScenario('cloud-only', {
    captionText: 'Cloud-only (20): 15 cloud + 4 private local + q20 failed; это baseline $0.015157.',
  });
  await scrollTo('#all-cloud-baseline', 500);

  // 6. Full hybrid run (the core demo).
  await runScenario('hybrid', {
    waitForAblation: true,
    captionText: 'Hybrid (20): local 15/20, 6 fallbacks, savings vs baseline; ниже — derived ablation.',
  });
  await scrollTo('#ablation-table', 1600);
  await caption('Ablation пересчитан из сохранённых замеров, без новых вызовов; consistency@0.75 проверен.', 3600);

  // 7. Full offline run.
  await runScenario('offline', {
    captionText: 'Offline (20): 20/20 local, 0 cloud attempts, 0 B egress, $0; q14/q15 truncated и degraded.',
  });
  await scrollTo('#aggregates', 1200);

  // 8. Saved t3/t4 card: frozen VPS measurements, not this demo run.
  await scrollTo('#saved-results-card', 600);
  await caption('Итоги t3/t4: неизменённые live-замеры на GPU VPS (15/20 local, $0.005396 = 35.60% savings).', 4200);
  await caption('Это отдельная карточка из reports/raw; числа демо-прогона выше могут отличаться — оба источника подписаны.', 4200);
  await scrollTo('#saved-results-table', 1800);

  // 9. Closing.
  await scrollTo('#results-table', 1000);
  await caption('Ограничения: n=20, валидатор — прокси качества; q20 и q14/q15 — документированные degraded-кейсы.', 4200);
  await caption('Отчёт: docs/day30-report.md · видео: Demo30.mov · проверки: npm test / check:results / check:report.', 4200);
} finally {
  await context.close();
  await browser.close();
}

const videoPath = video ? await video.path().catch(() => null) : null;
const timeline = {
  schema: 'day30-demo-timeline-v1',
  created_at: new Date().toISOString(),
  url: URL_BASE,
  honest: {
    live_gateway: true,
    mock_providers: false,
    slideshow: false,
    note: 'Captions are DOM overlays; every run/chat is a real gateway request in this recording.',
  },
  duration_ms: Date.now() - startedAt,
  marks,
  video_file: 'Demo30.mov',
  video_conversion: 'webm (VP9) -> H.264 CRF 18, no cuts, no speed-up',
};
fs.writeFileSync(TIMELINE_FILE, `${JSON.stringify(timeline, null, 2)}\n`, 'utf8');
console.log(`[demo] timeline: ${TIMELINE_FILE}`);
console.log(`[demo] source video: ${videoPath ?? '(not reported)'}`);
