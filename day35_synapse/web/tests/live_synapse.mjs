// End-to-end smoke: production PWA and real loopback backend, no intercepted network.
import { readFileSync } from 'node:fs';
import { chromium, devices, expect, webkit } from '@playwright/test';

const root = 'http://127.0.0.1:18535';
const [seedPath, name = 'chromium', screenshot] = process.argv.slice(2);
if (!seedPath || !['chromium', 'webkit'].includes(name)) {
  throw new Error('Usage: node tests/live_synapse.mjs <local demo JSON> [chromium|webkit] [screenshot.png]');
}
const seed = JSON.parse(readFileSync(seedPath, 'utf8'));
if (new URL(seed.url).origin !== root || !/^synapse-[a-f0-9]{12}@example\.test$/.test(seed.email)) {
  throw new Error('Only the Day 35 loopback sandbox and synthetic seeded accounts are allowed');
}
if (!seed.rag || !Array.isArray(seed.sources) || !seed.sources.length) {
  throw new Error('Use the demo seed with the real API verification enabled (without --seed-only)');
}
const mobile = name === 'webkit';
const browser = await (mobile ? webkit : chromium).launch();
try {
  const context = await browser.newContext(mobile ? devices['iPhone 13'] : { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(root);
  if (screenshot) {
    const update = page.locator('.banner').getByRole('button', { name: 'Обновить', exact: true });
    if (await update.isVisible()) {
      await update.click();
      await expect(update).toBeHidden();
    }
  }
  await page.getByLabel('Электронная почта').fill(seed.email);
  await page.getByLabel('Пароль').fill(seed.password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  const nav = page.getByRole('navigation', { name: mobile ? 'Навигация телефона' : 'Основная навигация' });
  await nav.getByRole('button', { name: 'Чат', exact: true }).click();
  await page.getByRole('button', { name: 'Synapse', exact: true }).click();
  const map = page.getByRole('region', { name: 'Карта знаний Synapse' });
  await expect(map.getByText(`Заметки: ${seed.notes} · Фрагменты: ${seed.chunks}`)).toBeVisible({ timeout: 15_000 });
  const scene = map.getByRole('region', { name: 'Интерактивный граф Synapse' });
  await expect(scene).toBeVisible({ timeout: 10_000 });
  await expect(scene.getByRole('img', { name: /^3D-граф/ })).toBeVisible();
  const guide = scene.getByRole('button', { name: 'Как читать карту?' });
  await guide.click();
  await expect(scene.getByText('Почему почти всё золотое?')).toBeVisible();
  await scene.getByRole('button', { name: 'Понятно' }).click();
  await expect(guide).toHaveAttribute('aria-expanded', 'false');
  if (mobile) await page.getByRole('button', { name: 'Открыть чат', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Только чтение' }).check();
  const isStream = request => request.url() === `${root}/api/v1/conversations/stream` && request.method() === 'POST';
  let requests = 0;
  page.on('request', request => { if (isStream(request)) requests++; });
  const outgoing = page.waitForResponse(response => isStream(response.request()));
  await page.getByLabel('Сообщение в чат').fill(seed.question);
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  const response = await outgoing;
  expect(response.status()).toBe(200);
  expect(response.request().headers()['x-synapse-trace']).toBe('1');
  // The UI closes its stream reader on done; CDP may discard its response body.
  // Independently measured API references from the same real seed are the oracle.
  const actual = seed.sources.find(source => source.chunk.ordinal > 0) ?? seed.sources[0];
  await expect(map.getByText('Ответ получен', { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(map.getByText(`Найдено: ${seed.rag.retrieved}`, { exact: true })).toBeVisible();
  await expect(map.getByText(`В контексте: ${seed.rag.context}`, { exact: true })).toBeVisible();
  for (const [counter, stage] of [['.synapse-retrieved', '1'], ['.synapse-context', '2']]) {
    const color = await scene.locator(`.synapse-scene__legend [data-stage="${stage}"] i`).evaluate(dot => getComputedStyle(dot).backgroundColor);
    expect(await map.locator(counter).evaluate(chip => getComputedStyle(chip).boxShadow)).toContain(color);
  }
  const labelsClear = () => scene.evaluate(element => {
    const bounds = selector => element.querySelector(selector)?.getBoundingClientRect();
    const canvas = bounds('.synapse-scene__canvas'), controls = bounds('.synapse-scene__controls');
    const rail = bounds('.synapse-scene__sources');
    if (!canvas || !controls || !rail || canvas.bottom > rail.top + 1) return false;
    const labels = [...element.querySelectorAll('.synapse-scene__label:not([hidden])')];
    return labels.length > 0 && labels.every(label => {
      const { left, right, top, bottom } = label.getBoundingClientRect();
      const inside = left >= canvas.left && right <= canvas.right && top >= canvas.top && bottom <= canvas.bottom;
      const overlapsControls = left < controls.right && right > controls.left && top < controls.bottom && bottom > controls.top;
      return inside && !overlapsControls && bottom <= rail.top;
    });
  });
  await expect.poll(labelsClear).toBe(true);
  await page.getByRole('button', { name: `На карте: ${actual.citation.title}`, exact: true }).click();
  const card = map.getByRole('article', { name: 'Карточка фрагмента' });
  await expect(card).toContainText(`Фрагмент ${actual.chunk.ordinal + 1} · Версия ${actual.chunk.version}`);
  await expect(card.locator('blockquote')).toHaveText(actual.citation.quote);
  const rail = scene.locator('.synapse-scene__sources');
  await expect(rail).toBeInViewport();
  const railBox = await rail.boundingBox();
  const cardBox = await card.boundingBox();
  const gap = railBox.y - cardBox.y - cardBox.height;
  expect(gap).toBeGreaterThanOrEqual(6);
  expect(gap).toBeLessThanOrEqual(10);
  expect(cardBox.x - railBox.x).toBeCloseTo(7, 0);
  expect(cardBox.width).toBeLessThanOrEqual(390);
  await rail.getByRole('button').first().click();
  await expect(card.locator('blockquote')).not.toBeEmpty();
  await scene.getByRole('button', { name: 'Список', exact: true }).click();
  await map.getByRole('button', { name: 'Закрыть карточку' }).click();
  await scene.locator('.synapse-scene__row:not([data-chunk]) .synapse-scene__pick').filter({ hasText: actual.citation.title }).click();
  await expect(map.getByRole('article', { name: 'Карточка заметки' }).locator('blockquote')).toHaveText(actual.citation.quote);
  await scene.getByRole('button', { name: '3D-карта', exact: true }).click();
  await rail.getByRole('button', { name: `${actual.citation.title} · #${actual.chunk.ordinal + 1}`, exact: true }).click();
  await expect(card.locator('blockquote')).toHaveText(actual.citation.quote);
  const focused = scene.locator('button[data-stage="3"][aria-pressed="true"]');
  await expect(focused).toHaveText(`${actual.citation.title} · #${actual.chunk.ordinal + 1}`);
  if (screenshot) {
    await map.getByRole('button', { name: 'Закрыть карточку' }).click();
    await expect.poll(labelsClear).toBe(true);
    if (!mobile) await page.getByRole('button', { name: `На карте: ${actual.citation.title}`, exact: true }).scrollIntoViewIfNeeded();
    // Let the canvas paint its focused frame before capturing it; hide even the synthetic login name.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: screenshot, style: '.account small { visibility: hidden }' });
  }
  if (mobile && !await page.getByLabel('Сообщение в чат').isVisible()) {
    await page.getByRole('button', { name: 'Открыть чат', exact: true }).click();
    if (screenshot?.endsWith('.png')) {
      await page.getByRole('button', { name: `На карте: ${actual.citation.title}`, exact: true })
        .locator('..').evaluate(source => source.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: screenshot.replace(/\.png$/, '-chat.png') });
    }
  }
  const prompt = page.getByLabel('Сообщение в чат');
  const draft = 'Черновик для этой ветки';
  await prompt.fill(draft);
  await page.getByRole('button', { name: 'Диалог', exact: true }).click();
  await expect(map).toHaveCount(0);
  await expect(page.getByText(seed.question, { exact: true })).toBeVisible();
  await expect(prompt).toHaveValue(draft);
  await page.getByRole('button', { name: 'Synapse', exact: true }).click();
  await expect(map.getByText('Ответ получен', { exact: true })).toBeVisible();
  expect(requests).toBe(1);
  console.log(JSON.stringify({ browser: name, webgl: true, notes: seed.notes, chunks: seed.chunks, links: seed.contains + seed.semantic,
    semantic: seed.semantic, retrieved: seed.rag.retrieved, inContext: seed.rag.context, focusOrdinal: actual.chunk.ordinal,
    labelsClear: true, paletteMatches: true, returnedToDialog: true, draftPreserved: true, requests }));
} finally {
  await browser.close();
}
