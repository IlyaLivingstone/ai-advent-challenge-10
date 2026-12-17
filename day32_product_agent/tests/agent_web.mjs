/* Real loopback Web PWA check; no interception, stubs or credentials in logs. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { chromium, expect } = require('@playwright/test');

const input = JSON.parse(await readFile(process.env.DAY32_UI_FIXTURE ?? new URL('../.gradle-local/agent-qa-ui.json', import.meta.url)));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await page.goto('http://localhost:4132/');
  await page.getByLabel('Электронная почта').fill(input.email);
  await page.getByLabel('Пароль').fill(input.password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  const chat = page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Чат' });
  await chat.click();
  const request = page.waitForRequest(r => r.url().endsWith('/api/v1/conversations/stream') && r.method() === 'POST');
  const question = page.getByLabel('Сообщение в чат');
  await question.fill(input.question);
  await question.press('Enter');
  assert.ok((await request).postDataJSON().question === input.question, 'Web изменил точный текст вопроса');
  await expect(page.getByText(input.expected, { exact: true })).toBeVisible({ timeout: 45_000 });
  await page.getByText('Шаги · 2').click();
  await expect(page.getByText('Готово · Поиск по заметкам')).toBeVisible();
  await expect(page.getByText('Готово · Подсчёт задач')).toBeVisible();
  await page.getByRole('button', { name: /^1\. Маяк/ }).click();
  await expect(page.getByLabel('Заголовок')).toHaveValue(/^Маяк/);
  console.log('PASS: Web PWA отправила точный вопрос, показала ответ, два шага и открыла RAG-источник');

  await chat.click();
  await page.getByRole('button', { name: 'Новый диалог' }).click();
  await question.fill(input.failureQuestion);
  await question.press('Enter');
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 45_000 });
  await page.getByText('Шаги · 1').click();
  await expect(page.getByText('Ошибка · Подсчёт задач', { exact: true })).toBeVisible();
  await expect(page.getByText(/ЛОЖНЫЙ ОТВЕТ|999/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Подтвердить' })).toHaveCount(0);
  console.log('PASS: Web PWA вывела ошибку инструмента без ложного ответа и без подтверждения');
} catch {
  // Playwright diagnostics can include the populated login form. Do not print them.
  console.error('FAIL: Web PWA — вход, вызов агента, шаги или ссылка на источник');
  process.exitCode = 1;
} finally {
  await browser.close();
}
