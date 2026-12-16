// Switch two production builds on one ephemeral origin. Requires the disposable local API.
import { createServer, request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';

if (!process.argv[2] || !process.env.BRAIN_INVITE) throw new Error('Provide baseline dist and local BRAIN_INVITE');
let root = resolve(process.argv[2]);
const types = {'.js':'text/javascript', '.css':'text/css', '.html':'text/html', '.png':'image/png', '.svg':'image/svg+xml', '.webmanifest':'application/manifest+json'};
const server = createServer(async (req,res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path.startsWith('/api/')) {
    const upstream = request({hostname:'127.0.0.1', port:8032, method:req.method, path:req.url, headers:req.headers}, r => {
      res.writeHead(r.statusCode,r.headers); r.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream); return;
  }
  const file = resolve(root, path === '/' ? 'index.html' : '.'+path);
  if (!file.startsWith(root+sep) || !types[extname(file)]) return res.writeHead(404).end();
  try {
    const bytes = await readFile(file);
    res.writeHead(200, {'Content-Type':types[extname(file)], 'Cache-Control':'no-cache'}).end(bytes);
  } catch { res.writeHead(404).end(); }
});
const browser = await chromium.launch();
await new Promise(done => server.listen(0,'127.0.0.1',done));
try {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(10000);
  await page.goto(`http://localhost:${server.address().port}/`);
  await page.getByText('У меня есть приглашение').click();
  await page.getByLabel('Электронная почта').fill(`${randomUUID()}@example.test`);
  await page.getByLabel('Пароль').fill(randomUUID());
  await page.getByLabel('Код приглашения').fill(process.env.BRAIN_INVITE);
  await page.getByText('Зарегистрироваться').click();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const cachesBefore = await page.evaluate(() => caches.keys());
  const nav = page.getByRole('navigation', {name:'Навигация телефона'});
  await nav.getByRole('button',{name:'Создать'}).click();
  await page.getByLabel('Заголовок').fill('Локальный черновик');
  await page.getByLabel('Текст заметки').fill('Несохранённые данные');
  await expect(page.locator('.editor-top').getByRole('status')).toHaveText('На устройстве');
  root = resolve('dist');
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update().then(() => true));
  await Promise.all([page.waitForEvent('load'),page.getByRole('button',{name:'Обновить',exact:true}).click()]);
  await page.getByRole('button',{name:/Локальный черновик/}).click();
  await expect(page.getByLabel('Текст заметки')).toHaveValue('Несохранённые данные');
  const cachesAfter = await page.evaluate(() => caches.keys());
  expect(cachesAfter).toHaveLength(1);
  expect(cachesAfter).not.toEqual(cachesBefore);
  console.log('PASS: new service worker, same session and complete unsent draft');
} finally { await browser.close(); server.closeAllConnections(); server.close(); }
