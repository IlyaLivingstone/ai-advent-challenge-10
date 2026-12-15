// Run only with disposable local data and tests/provider_probe.py.
import { chromium, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const origin = 'http://127.0.0.1:4173';
const invite = process.env.BRAIN_QA_INVITE;
if (!invite) throw new Error('BRAIN_QA_INVITE required');
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const email = `qa-${randomUUID()}@example.test`, password = randomUUID();
  const text = 'Высота учебного маяка на острове Фиалка — 17 см.';
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(origin);
  await button('У меня есть приглашение').click();
  await page.getByLabel('Электронная почта').fill(email);
  await page.getByLabel('Пароль').fill(password);
  await page.getByLabel('Код приглашения').fill(invite);
  await button('Зарегистрироваться').click();
  await button('Создать').waitFor();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await button('Создать').click();
  await page.getByLabel('Заголовок').fill('Маяк');
  await page.getByLabel('Текст заметки').fill(text);
  await button('Сохранить').click();
  await expect(button('Сохранить')).toBeDisabled();
  await page.reload();
  await page.getByRole('button', { name: /Маяк/ }).click();
  await expect(page.getByLabel('Текст заметки')).toHaveValue(text);
  const saved = page.waitForResponse(r => r.request().method() === 'PUT' && r.status() === 200);
  await context.setOffline(false);
  const note = await (await saved).json();
  expect(note.version).toBe(1);
  console.log('PASS: web register, offline save, reload, reconnect');

  // Second session, using the Android HTTP contract (not an Android device).
  const post = async (path, body, token) => {
    const response = await fetch(origin + '/api/v1/' + path, { method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-Client': 'android', ...(token ? {Authorization:`Bearer ${token}`} : {}) },
      body: JSON.stringify(body) });
    expect(response.status).toBe(200);
    return response;
  };
  const { accessToken } = await (await post('auth/login', {email, password})).json();
  await expect.poll(async () => {
    const r = await fetch(origin + '/api/v1/sync?after=0', {headers:{Authorization:`Bearer ${accessToken}`}});
    const changes = (await r.json()).changes;
    expect(new Set(changes.map(c => c.id)).size).toBe(1);
    return changes.at(-1)?.note?.status;
  }, {timeout: 30000}).toBe('READY');
  const query = 'Высота учебного маяка на острове Фиалка';
  const hits = await (await post('search', {query}, accessToken)).json();
  expect(hits[0].id).toBe(note.id);
  const answer = await (await post('chat', {threadId: randomUUID(), question:query}, accessToken)).text();
  expect(answer).toContain('"type":"done"');
  expect(answer).toContain('"type":"delta"');
  expect(answer).not.toContain('"type":"error"');
  if (process.env.BRAIN_QA_EXPECT_QUOTE === '1') {
    expect(answer).toContain('"type":"source"');
    expect(answer).toContain(note.id);
    expect(answer).toContain(text);
  }
  console.log('PASS: independent Android API session, sync, READY, search and chat SSE');
} finally { await browser.close(); }
