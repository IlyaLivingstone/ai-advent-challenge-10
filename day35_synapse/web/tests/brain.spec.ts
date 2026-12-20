import { devices, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { chunkKey, noteKey } from '../src/synapse-model';
import type { AgentDecisionRequest, AgentProposal, AgentReply, Change, ConversationEvent, ConversationRequest, Note, NoteWrite, UserTask, TaskWrite } from '../../contract/generated/ts/api';

const sse = (...events: ConversationEvent[]) => ({ contentType: 'text/event-stream', body: events.map(event => `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join('') });
const done = (reply: AgentReply) => sse({ type: 'done', reply });

const stamp = '2026-01-03T11:00:00Z';
function fixture(): Note {
  return { id: '00000000-0000-4000-8000-000000000001', version: 1, title: 'План проекта', text: 'Нужно нарисовать макет.', summary: 'Есть задача по макету.', createdAt: stamp, updatedAt: stamp,
    tags: ['дизайн'], category: 'Работа', favorite: true, archived: false, privateNote: false, tasks: [{ id: '00000000-0000-4000-8000-000000000002', text: 'Нарисовать макет', done: false, dueDate: '2026-01-10' }], status: 'READY' };
}
async function mock(context: BrowserContext, seed = [fixture()]) {
  let owner = '', cursor = 0;
  const users = new Map<string, { notes: Map<string, Note>; changes: Change[]; keys: Map<string, string> }>();
  const tasks = new Map<string, UserTask>();
  for (const note of seed) for (const todo of note.tasks) tasks.set(todo.id, { id:todo.id, version:1, title:todo.text, priority:'NORMAL', done:todo.done, noteId:note.id, updatedAt:stamp });
  const state = { tasks, taskKeys: [] as string[], dropTaskAck: false, offline: false, dropAck: false, attempts: [] as { key: string; body: NoteWrite; owner: string }[], commits: 0 };
  const data = (who: string) => {
    if (!users.has(who)) {
      const notes = new Map((who === 'one' ? seed : []).map(note => [note.id, note]));
      users.set(who, { notes, changes: [...notes.values()].map(note => ({ cursor: ++cursor, id: note.id, version: note.version, deleted: false, note })), keys: new Map() });
    }
    return users.get(who)!;
  };
  await context.route('**/api/v1/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.substring('/api/v1'.length);
    const json = (value: unknown, status = 200) => route.fulfill({ json: value, status });
    const reject = (status: number) => json({ code: 'TEST', message: 'Ошибка тестового API' }, status);
    if (state.offline) return route.abort('internetdisconnected');
    if (path === '/auth/login') { owner = (request.postDataJSON().email as string).split('@')[0]; data(owner); }
    if (path === '/auth/logout') { owner = ''; return json({ status: 'UP', version: 'test' }); }
    if (path.startsWith('/auth/')) return owner ? json({ userId: owner, email: `${owner}@example.test`, accessToken: `test-${owner}` }) : reject(401);
    if (!owner || request.headers().authorization !== `Bearer test-${owner}`) return reject(401);
    const user = data(owner);
    if (path === '/sync') {
      const after = Number(url.searchParams.get('after'));
      const changes = user.changes.filter(change => change.cursor > after);
      return json({ changes, cursor: changes.at(-1)?.cursor ?? after, hasMore: false });
    }
    if (path === '/events') return route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' });
    if (path === '/conversations/stream') {
      const { filters, threadId } = request.postDataJSON();
      if (!filters.tags.includes('дизайн')) return reject(400);
      const first = fixture();
      const citation = { id: first.id, version: 1, title: first.title ?? 'План проекта', quote: first.text };
      return route.fulfill(sse({ type: 'delta', text: 'Нужно ' }, { type: 'delta', text: 'нарисовать макет.' }, { type: 'source', citation },
        { type: 'done', reply: agentReply(threadId, 'ANSWER', 'Нужно нарисовать макет.', { citations: [citation] }) }));
    }
    if (path === '/conversations' || path.startsWith('/conversations/')) return json([]);
    if (path === '/search' || path === '/search/hybrid' || path.endsWith('/related')) return json([]);
    if (path === '/tasks') return json(owner === 'one' ? [...tasks.values()] : []);
    if (path.startsWith('/tasks/')) {
      const id = path.split('/')[2], key = request.headers()['idempotency-key'];
      if (!key || owner !== 'one') return reject(400);
      const current = tasks.get(id);
      if (request.method() === 'DELETE') {
        if (!current || Number(url.searchParams.get('baseVersion')) !== current.version) return reject(409);
        tasks.delete(id); return json({ status: 'DELETED', version: String(current.version+1) });
      }
      if (request.method() !== 'PUT') return reject(400);
      const body = request.postDataJSON() as TaskWrite;
      state.taskKeys.push(key);
      if (user.keys.has(key)) return user.keys.get(key) === request.postData() && current ? json(current) : reject(409);
      if (body.baseVersion !== (current?.version ?? 0)) return reject(409);
      const task = { ...body, id, version:body.baseVersion+1, updatedAt:stamp };
      tasks.set(id,task); user.keys.set(key,request.postData()!);
      if (state.dropTaskAck) { state.dropTaskAck = false; return route.abort('failed'); }
      return json(task);
    }
    if (!path.startsWith('/notes/')) return reject(404);
    const id = path.split('/')[2];
    const current = user.notes.get(id);
    if (request.method() === 'GET') return current ? json(current) : reject(404);
    const key = request.headers()['idempotency-key'];
    const body = request.postDataJSON() as NoteWrite;
    state.attempts.push({ key, body, owner });
    if (user.keys.has(key)) return user.keys.get(key) === request.postData() && current ? json(current) : reject(409);
    if (body.baseVersion !== (current?.version ?? 0)) return json({ code: 'CONFLICT', message: 'Конфликт', current }, 409);
    const note: Note = { ...body, id, version: body.baseVersion + 1, createdAt: current?.createdAt || stamp, updatedAt: stamp, status: body.privateNote ? 'PRIVATE' : 'PENDING' };
    user.notes.set(id, note); user.keys.set(key, request.postData()!); user.changes.push({ id, cursor: ++cursor, version: note.version, deleted: false, note });
    state.commits++;
    if (state.dropAck) { state.dropAck = false; return route.abort('failed'); }
    return json(note);
  });
  return { state, data, update(who: string, note: Note) { const user = data(who); user.notes.set(note.id, note); user.changes.push({ id: note.id, cursor: ++cursor, version: note.version, deleted: false, note }); } };
}
async function login(page: Page, name = 'one') {
  await page.getByLabel('Электронная почта').fill(`${name}@example.test`);
  await page.getByLabel('Пароль').fill('browser-test-password');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Заметки', exact: true })).toBeVisible();
}

const synapseChunk = { noteId: fixture().id, version: 1, ordinal: 2 };
const synapseMap = {
  notes: [{ noteId: synapseChunk.noteId, version: 1, title: 'План проекта', category: 'Работа' }], chunks: [synapseChunk],
  links: [{ kind: 'contains', source: noteKey(synapseChunk.noteId, 1), target: chunkKey(synapseChunk) }], truncated: false,
};

test('Synapse: индекс обновляет карту; один SSE и точный фрагмент при переключении', async ({ context, page }) => {
  const { update } = await mock(context, [{ ...fixture(), status: 'PROCESSING' }]);
  let ready = false, maps = 0;
  await context.route('**/api/v1/synapse/map', route => {
    maps++;
    return route.fulfill({ json: ready && route.request().headers().authorization === 'Bearer test-one' ? synapseMap :
      { notes: [], chunks: [], links: [], truncated: false } });
  });
  await page.addInitScript(({ ref }) => {
    // Routed test API is synthetic. The application shell's real service worker
    // is covered separately by the offline test; don't let it bypass routed fetches in WebKit.
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.reject(new Error('Synthetic test API')) });
    const orig = HTMLCanvasElement.prototype.getContext;
    // Cover the no-WebGL route without disabling the browser or the normal chat.
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: function(this: HTMLCanvasElement, type: string, ...args: unknown[]) {
      return type.startsWith('webgl') || type === 'experimental-webgl' ? null : Reflect.apply(orig, this, [type, ...args]);
    } });
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (!String(input).endsWith('/conversations/stream')) return fetch(input, init);
      const { threadId } = JSON.parse(String(init?.body)) as { threadId: string };
      const info = document.documentElement.dataset;
      info.chatRequests = String(Number(info.chatRequests ?? 0) + 1);
      info.traceHeader = new Headers(init?.headers).get('X-Synapse-Trace') ?? '';
      const enc = new TextEncoder();
      const citation = { id: ref.noteId, version: ref.version, title: 'План проекта', quote: 'Проверенная строка' };
      const body = new ReadableStream<Uint8Array>({ start(controller) {
        const emit = (type: string, payload: object) => controller.enqueue(enc.encode(`event: ${type}\r\ndata: ${JSON.stringify({ type, ...payload })}\r\n\r\n`));
        controller.enqueue(enc.encode('event: rag\r\ndata: ???\r\n\r\n'));
        emit('rag', { stage: 'retrieve', chunks: [ref, ref] });
        emit('rag', { stage: 'context', chunks: [{ ...ref, ordinal: -1 }] });
        emit('delta', { text: 'Часть ответа' });
        window.addEventListener('test:synapse-finish', () => {
          emit('rag', { stage: 'context', chunks: [ref] });
          emit('source', { citation, chunk: ref });
          emit('done', { reply: { threadId, status: 'ANSWER', text: 'Готовый ответ', steps: [], citations: [citation] } });
          controller.close();
        }, { once: true });
        init?.signal?.addEventListener('abort', () => { info.chatAborted = 'true'; }, { once: true });
      } });
      return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
    };
  }, { ref: synapseChunk });
  await page.goto('/'); await login(page);
  await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Чат' }).click();
  const dialog = page.getByRole('button', { name: 'Диалог', exact: true });
  const graph = page.getByRole('button', { name: 'Synapse', exact: true });
  const map = page.getByRole('region', { name: 'Карта знаний Synapse' });
  const input = page.getByLabel('Сообщение в чат');
  await expect(dialog).toHaveAttribute('aria-pressed', 'true');
  await input.fill('Какой план?');
  expect(maps).toBe(0);
  await graph.click();
  await expect(map.getByText('На карте пока нет проиндексированных заметок.')).toBeVisible();
  ready = true; update('one', fixture());
  await page.getByTitle('Синхронизировать', { exact: true }).click();
  await expect(map.getByText('Заметки: 1 · Фрагменты: 1')).toBeVisible();
  await expect(map.getByText('3D-карта недоступна.', { exact: false })).toBeVisible();
  await expect(map.locator('canvas')).toBeHidden();
  await map.getByRole('button', { name: 'Фрагмент 3', exact: true }).click();
  await expect(map.getByRole('article', { name: 'Карточка фрагмента' })).toContainText('Фрагмент 3 · Версия 1');
  await map.getByRole('button', { name: 'Закрыть карточку' }).click();
  await expect(input).toHaveValue('Какой план?');
  await input.press('Enter');
  await expect(map.getByText('Найдено: 1')).toBeVisible();
  await expect(map.getByText('В контексте: 0')).toBeVisible();
  await dialog.click();
  await expect(map).toHaveCount(0);
  await expect(page.getByText('Часть ответа', { exact: true })).toBeVisible();
  await graph.click();
  await page.evaluate(() => window.dispatchEvent(new Event('test:synapse-finish')));
  await expect(map.getByText('В контексте: 1')).toBeVisible();
  await expect(page.getByText('Готовый ответ', { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-chat-requests', '1');
  await expect(page.locator('html')).toHaveAttribute('data-trace-header', '1');
  await expect(page.locator('html')).not.toHaveAttribute('data-chat-aborted', 'true');
  await page.getByRole('button', { name: 'На карте: План проекта' }).click();
  const card = map.getByRole('article', { name: 'Карточка фрагмента' });
  await expect(card).toContainText('Фрагмент 3 · Версия 1');
  await expect(card).toContainText('Проверенная строка');
  await card.getByRole('button', { name: 'Открыть заметку' }).click();
  await expect(page.getByLabel('Заголовок')).toHaveValue('План проекта');
  await page.getByRole('button', { name: 'К диалогу', exact: true }).click();
  await expect(map.getByRole('article', { name: 'Карточка фрагмента' })).toBeVisible();
  await page.getByRole('button', { name: 'Новый диалог', exact: true }).click();
  await expect(map.getByRole('status', { name: 'Трасса RAG' })).toHaveCount(0);
  await expect(map.getByRole('article', { name: 'Карточка фрагмента' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Выйти', exact: true }).click();
  await login(page, 'two');
  await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Чат' }).click();
  await expect(dialog).toHaveAttribute('aria-pressed', 'true');
  await graph.click();
  await expect(map.getByText('На карте пока нет проиндексированных заметок.')).toBeVisible();
});

test.describe('Synapse для iPhone', () => {
  const phone = devices['iPhone 13'];
  test.use({ viewport: phone.viewport, userAgent: phone.userAgent, isMobile: true, hasTouch: true });
  for (const standalone of [false, true]) test(`Synapse: нижняя панель, клавиатура и поворот (${standalone ? 'PWA' : 'Safari'})`, async ({ context, page }) => {
    await mock(context);
    await context.route('**/api/v1/synapse/map', route => route.fulfill({ json: synapseMap }));
    await page.addInitScript(mode => {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.reject(new Error('Synthetic test API')) });
      Object.defineProperty(navigator, 'standalone', { configurable: true, value: mode });
    }, standalone);
    await page.goto('/'); await login(page);
    const nav = page.getByRole('navigation', { name: 'Навигация телефона' });
    await nav.getByRole('button', { name: 'Чат', exact: true }).click();
    const input = page.getByLabel('Сообщение в чат');
    await input.fill('Тот же черновик');
    await page.getByRole('button', { name: 'Synapse', exact: true }).click();
    const map = page.getByRole('region', { name: 'Карта знаний Synapse' });
    await expect(map).toBeVisible();
    await expect(input).toBeHidden();
    const initialHeight = (await map.boundingBox())!.height;
    expect(initialHeight).toBeGreaterThan(550);
    const handle = page.getByRole('button', { name: 'Открыть чат', exact: true });
    const grip = (await handle.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, grip.y - 36, { steps: 4 });
    await page.mouse.up();
    await expect(input).toHaveValue('Тот же черновик');
    await input.click();
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, 'height', { configurable: true, value: 420 });
      Object.defineProperty(viewport, 'offsetTop', { configurable: true, value: 28 });
      viewport.dispatchEvent(new Event('resize'));
    });
    await expect(nav).toBeHidden();
    const bottom = () => input.evaluate(el => el.getBoundingClientRect().bottom);
    await expect.poll(bottom).toBeLessThanOrEqual(448);
    expect(await bottom()).toBeGreaterThan(430);
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Reflect.deleteProperty(viewport, 'height'); Reflect.deleteProperty(viewport, 'offsetTop');
      viewport.dispatchEvent(new Event('resize'));
    });
    await expect(nav).toBeVisible();
    await page.getByRole('button', { name: 'Свернуть чат', exact: true }).click();
    await expect(input).toBeHidden();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(map).toBeVisible();
    await page.getByRole('button', { name: 'Открыть чат', exact: true }).click();
    await expect(input).toBeVisible();
    expect(await bottom()).toBeLessThanOrEqual(390);
    await page.getByRole('button', { name: 'Диалог', exact: true }).click();
    await expect(map).toHaveCount(0);
    await expect(input).toHaveValue('Тот же черновик');
  });
});

/** Hold the next outbox write behind a real IndexedDB transaction until released. */
async function blockNoteQueue(page: Page) {
  const release = 'test:release-note-queue';
  await page.evaluate(event => new Promise<void>((ready, reject) => {
    const request = indexedDB.open('day35-synapse-v1:one');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const lock = db.transaction('outbox', 'readwrite');
      const outbox = lock.objectStore('outbox');
      let held = true;
      const unlock = () => { held = false; };
      window.addEventListener(event, unlock, { once: true });
      const cleanup = () => { window.removeEventListener(event, unlock); db.close(); };
      lock.oncomplete = cleanup;
      lock.onabort = () => { cleanup(); reject(lock.error); };
      const keepActive = () => { if (held) outbox.count().onsuccess = () => { ready(); keepActive(); }; };
      keepActive();
    };
  }), release);
  return () => page.evaluate(event => { window.dispatchEvent(new Event(event)); }, release);
}

test('настольная библиотека, задачи, темы и источники SSE', async ({ context, page }, testInfo) => {
  await mock(context); await page.goto('/'); await login(page);
  await page.getByRole('button', { name: /План проекта/ }).click();
  await expect(page.getByLabel('Текст заметки')).toHaveValue('Нужно нарисовать макет.');
  await expect(page.getByText('Есть задача по макету.')).toBeVisible();
  const before = await page.locator('html').getAttribute('data-theme');
  await page.getByRole('button', { name: /Светлая тема|Тёмная тема/ }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', before!);
  const nav = page.getByRole('navigation', { name: 'Основная навигация' });
  await nav.getByRole('button', { name: 'Задачи' }).click();
  await expect(page.getByRole('checkbox', { name: 'Нарисовать макет' })).toBeVisible();
  await nav.getByRole('button', { name: 'Чат' }).click();
  await expect(page.getByRole('button', { name: 'Чат по заметкам' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Навигация телефона' })).toBeHidden();
  const filters = page.getByRole('complementary', { name: 'Фильтры чата' });
  await expect(filters).toBeVisible();
  await filters.getByLabel('Теги').fill('дизайн');
  await page.getByLabel('Сообщение в чат').fill('Какой план?');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByText('Нужно нарисовать макет.', { exact: true })).toBeVisible();
  const source = page.getByRole('button', { name: /^1\. План проекта/ });
  await expect(source).toBeVisible();
  const screenshot = testInfo.outputPath('desktop-chat.png');
  await page.screenshot({ path: screenshot });
  await testInfo.attach('desktop-chat', { path: screenshot, contentType: 'image/png' });
  await source.click();
  await expect(page.getByLabel('Заголовок')).toHaveValue('План проекта');
  await page.getByRole('button', { name: 'К диалогу', exact: true }).click();
  await expect(source).toBeVisible();
});

for (const width of [320, 390]) {
  test(`мобильный чат ${width}px: фильтры, SSE и переход к источнику`, async ({ context, page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await mock(context); await page.goto('/'); await login(page);
    const nav = page.getByRole('navigation', { name: 'Навигация телефона' });
    await expect(nav).toBeVisible();
    const sync = page.getByRole('button', { name: 'В сети', exact: true });
    await expect(sync).toBeVisible();
    await expect(sync).toHaveCSS('white-space', 'nowrap');
    expect((await sync.boundingBox())!.height).toBeLessThanOrEqual(42);
    await expect(page.getByRole('navigation', { name: 'Основная навигация' })).toBeHidden();
    await nav.getByRole('button', { name: 'Чат' }).click();
    const filters = page.getByRole('complementary', { name: 'Фильтры чата' });
    const toggle = page.getByRole('button', { name: 'Фильтры', exact: true });
    await expect(filters).toBeHidden();
    await toggle.click(); await expect(filters).toBeVisible();
    await filters.getByLabel('Теги').fill('дизайн');
    await toggle.click(); await expect(filters).toBeHidden();
    const question = page.getByLabel('Сообщение в чат');
    await question.fill('Какой план?');
    await question.press('Enter');
    const source = page.getByRole('button', { name: /^1\. План проекта/ });
    await expect(source).toBeVisible();
    await expect(page.getByText('Нужно нарисовать макет.', { exact: true })).toBeVisible();
    const rightEdge = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(rightEdge).toBeLessThanOrEqual(width);
    const screenshot = testInfo.outputPath(`mobile-chat-${width}.png`);
    await page.screenshot({ path: screenshot });
    await testInfo.attach(`mobile-chat-${width}`, { path: screenshot, contentType: 'image/png' });
    await source.click();
    await expect(page.getByLabel('Заголовок')).toHaveValue('План проекта');
    await expect(page.getByRole('searchbox')).toBeHidden();
    await page.getByRole('button', { name: 'К диалогу', exact: true }).click();
    await expect(source).toBeVisible();
  });
}

test('мобильная заметка: фокус не вызывает автозум iOS, рамка помещается в экран', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(context); await page.goto('/'); await login(page);
  await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
  const field = page.getByLabel('Текст заметки');
  await field.fill('Тест');
  await expect(field).toBeFocused();
  await expect(field).toHaveCSS('font-size', '16px');
  const margins = await field.evaluate(el => {
    const { left, right } = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const ring = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
    return [left - ring, window.innerWidth - right - ring];
  });
  expect(Math.min(...margins)).toBeGreaterThan(0);
  expect(margins[0]).toBeCloseTo(margins[1], 0);
});

test('мобильная библиотека: открытие редактора не создаёт пустых черновиков', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(context); await page.goto('/'); await login(page);
  const nav = page.getByRole('navigation', { name: 'Навигация телефона' });
  for (const name of ['Создать', 'Новая заметка']) {
    await page.getByRole('button', { name, exact: true }).first().click();
    await expect(page.getByLabel('Заголовок')).toHaveValue('');
    await nav.getByRole('button', { name: 'Заметки' }).click();
  }
  const count = await page.evaluate(() => new Promise<number>((resolve, reject) => {
    const request = indexedDB.open('day35-synapse-v1:one');
    request.onsuccess = () => {
      const tx = request.result.transaction('drafts', 'readwrite');
      const drafts = tx.objectStore('drafts');
      const before = drafts.count();
      const body = { baseVersion: 0, title: '', text: '', category: '', tags: [], tasks: [], privateNote: false, favorite: false, archived: false };
      for (const title of ['', 'Только заголовок']) drafts.put({ id: crypto.randomUUID(), revision: crypto.randomUUID(), updatedAt: new Date().toISOString(), body: { ...body, title } });
      tx.oncomplete = () => { request.result.close(); resolve(before.result); };
      tx.onabort = () => reject(tx.error);
    };
  }));
  expect(count).toBe(0);
  await page.reload();
  await expect(page.getByText('Только заголовок', { exact: true })).toBeVisible();
  await expect(page.getByText('Без названия', { exact: true })).toHaveCount(0);
  const storedTitles = () => page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const request = indexedDB.open('day35-synapse-v1:one');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const read = request.result.transaction('drafts').objectStore('drafts').getAll();
      read.onsuccess = () => resolve(read.result.map(draft => draft.body.title).sort());
      read.onerror = () => reject(read.error);
      request.result.close();
    };
  }));
  await expect.poll(storedTitles).toEqual(['Только заголовок']);
  await nav.getByRole('button', { name: 'Создать' }).click();
  const text = page.getByLabel('Текст заметки');
  await text.fill('Временный текст');
  await expect.poll(storedTitles).toEqual(['', 'Только заголовок']);
  await text.fill('');
  await nav.getByRole('button', { name: 'Заметки' }).click();
  await expect.poll(storedTitles).toEqual(['Только заголовок']);
});

test('iPhone viewport: shell offline, черновик, очередь, повтор с тем же ключом и новый аккаунт', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { state, data } = await mock(context); await page.goto('/'); await login(page);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const nav = page.getByRole('navigation', { name: 'Навигация телефона' });
  await expect(nav).toBeVisible();
  await page.getByRole('button', { name: 'Установить', exact: true }).click();
  // Chromium may have a native install prompt; verify the manifest independently.
  const manifest = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
  expect(manifest.display).toBe('standalone');
  const cacheItems = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async key => (await (await caches.open(key)).keys()).map(x => x.url)))).flat());
  expect(cacheItems.some(url => url.endsWith('/index.html'))).toBeTruthy();
  expect(cacheItems.every(url => !url.includes('/api/'))).toBeTruthy();
  state.offline = true; await context.setOffline(true);
  await nav.getByRole('button', { name: 'Создать' }).click();
  const badge = page.locator('.editor-top').getByRole('status');
  const save = page.getByRole('button', { name: 'Сохранить', exact: true });
  await page.getByLabel('Заголовок').fill('Приватный черновик');
  await page.getByLabel('Текст заметки').fill('Локальные данные пользователя один.');
  await page.getByRole('button', { name: 'Сделать приватной' }).click();
  await expect(badge).toHaveText('На устройстве');
  await page.reload();
  await page.getByRole('button', { name: /Приватный черновик/ }).click();
  await expect(page.getByLabel('Текст заметки')).toHaveValue('Локальные данные пользователя один.');
  await expect(page.getByRole('button', { name: 'Приватная — без ИИ' })).toHaveAttribute('aria-pressed', 'true');
  const unblock = await blockNoteQueue(page);
  try {
    await save.click();
    await expect(save).toBeDisabled();
    await expect(badge).toHaveText('Ставится в очередь…');
  } finally { await unblock(); }
  // The disabled button is optimistic; only the live query of the committed outbox confirms durability.
  await expect(badge).toHaveText('В очереди синхронизации');
  await page.reload();
  await page.getByRole('button', { name: /Приватный черновик/ }).click();
  await expect(save).toBeDisabled();
  await expect(badge).toHaveText('В очереди синхронизации');
  state.dropAck = true; state.offline = false; await context.setOffline(false);
  await expect.poll(() => state.commits).toBe(1);
  await expect(page.getByRole('button', { name: 'Без сети', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Без сети', exact: true }).click();
  await expect(page.locator('.editor-top').getByText('Сохранено', { exact: true })).toBeVisible();
  expect(state.attempts).toHaveLength(2);
  expect(state.attempts[0]).toEqual(state.attempts[1]);
  expect([...data('one').notes.values()].filter(note => note.privateNote)).toHaveLength(1);
  const main = page.getByRole('main');
  await expect(main.getByRole('button', { name: 'К списку', exact: true })).toBeVisible();
  await expect(page.getByRole('searchbox')).toBeHidden();
  await page.getByRole('button', { name: 'Выйти', exact: true }).click();
  await login(page, 'two');
  await expect(page.getByRole('button', { name: /Приватный черновик/ })).toHaveCount(0);
  await expect(page.getByText('Здесь пока нет заметок')).toBeVisible();
  expect(state.attempts.every(attempt => attempt.owner === 'one')).toBeTruthy();
});

test('конфликт версии сохраняет обе версии заметки', async ({ context, page }) => {
  const api = await mock(context); await page.goto('/'); await login(page);
  await page.getByRole('button', { name: /План проекта/ }).click();
  await page.getByLabel('Текст заметки').fill('Мои правки.');
  api.update('one', { ...fixture(), version: 2, text: 'Новая серверная версия.' });
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByText('На сервере другая версия')).toBeVisible();
  await expect(page.getByLabel('Текст заметки')).toHaveValue('Мои правки.');
  await page.getByText('Посмотреть серверный текст').click();
  await expect(page.getByText('Новая серверная версия.')).toBeVisible();
  await page.getByRole('button', { name: 'Оставить мой текст' }).click();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByText('Сохранено', { exact: true }).last()).toBeVisible();
  expect(api.data('one').notes.get(fixture().id)?.version).toBe(3);
});

test('пустая правая панель: одинаковый CTA, обе темы и мобильный заголовок', async ({ context, page }, testInfo) => {
  await page.setViewportSize({ width: 1200, height: 844 });
  const { state } = await mock(context, []); await page.goto('/'); await login(page);
  const nav = page.getByRole('navigation', { name: 'Основная навигация' });
  const panel = page.locator('.editor-empty');
  const measure = () => panel.getByRole('button').evaluate(button => {
    const style = getComputedStyle(button), rect = button.getBoundingClientRect();
    const hint = button.previousElementSibling!.getBoundingClientRect();
    return { gap: rect.top - hint.bottom, center: Math.round(rect.left + rect.width / 2), padding: style.padding,
      height: rect.height, border: style.borderRadius, bg: style.backgroundColor, color: style.color };
  });
  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) {
      await page.getByRole('button', { name: /Светлая тема|Тёмная тема/ }).click();
    }
    await nav.getByRole('button', { name: 'Заметки' }).click();
    await expect(panel.getByRole('button', { name: 'Новая заметка' })).toBeVisible();
    const reference = await measure();
    await nav.getByRole('button', { name: 'Задачи' }).click();
    await expect(page.getByRole('button', { name: 'Новая задача', exact: true })).toHaveCount(2);
    await expect(panel.getByRole('button', { name: 'Новая задача' })).toBeVisible();
    expect(await measure()).toEqual(reference);
    await page.screenshot({ path: testInfo.outputPath(`task-empty-${theme}.png`) });
    await panel.getByRole('button', { name: 'Новая задача' }).click();
    await expect(page.getByLabel('Название задачи')).toHaveValue('');
    await nav.getByRole('button', { name: 'Заметки' }).click();
    expect(state.taskKeys).toEqual([]);
  }
  await nav.getByRole('button', { name: 'Задачи' }).click();
  await page.setViewportSize({ width: 740, height: 844 });
  await expect(panel).toBeHidden();
  await expect(page.getByRole('button', { name: 'Новая задача', exact: true })).toHaveCount(1);
  expect(state.tasks.size).toBe(0);
});

test('название задачи сохраняет пробел при паузе между словами и синхронизации', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { state } = await mock(context, []); await page.goto('/'); await login(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Задачи').click();
  await button('Новая задача').click();
  const title = page.getByLabel('Название задачи');
  await title.fill('Проверка');
  await title.press('Space');
  await expect.poll(() => [...state.tasks.values()][0]?.title).toBe('Проверка');
  await expect(title).toHaveValue('Проверка ');
  await page.keyboard.insertText('пробелов');
  await expect(title).toHaveValue('Проверка пробелов');
  await button('К списку').click();
  await button('Изменить задачу: Проверка пробелов').click();
  await expect(title).toHaveValue('Проверка пробелов');
});

test('мобильные задачи: создание без заметки, офлайн-правка, повтор, завершение и удаление', async ({ context, page }) => {
  await page.setViewportSize({ width:390, height:844 });
  const { state } = await mock(context, []); await page.goto('/'); await login(page);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  await button('Задачи').click();
  await expect(button('Новая задача')).toHaveCount(1);
  await button('Создать').click();
  await expect(page.getByLabel('Название задачи')).toHaveValue('');
  await button('К списку').click();
  await expect(page.getByText('Здесь пока нет задач')).toBeVisible();
  expect(state.taskKeys).toEqual([]);
  state.offline = true; await context.setOffline(true);
  await button('Новая задача').click();
  await page.getByLabel('Название задачи').fill('Купить краски');
  await page.getByLabel('Описание').fill('Акварель');
  await page.getByLabel('Срок выполнения').fill('2027-01-10');
  await page.getByLabel('Приоритет').selectOption('HIGH');
  await expect(page.getByRole('searchbox')).toBeHidden();
  await button('К списку').click();
  await button('Изменить задачу: Купить краски').click();
  await page.getByLabel('Название задачи').fill('Купить краски и кисти');
  await button('К списку').click();
  const edit = button('Изменить задачу: Купить краски и кисти');
  await expect(edit).toBeVisible(); await page.reload(); await button('Задачи').click();
  await expect(edit).toContainText('На устройстве');
  state.dropTaskAck = true; state.offline = false; await context.setOffline(false);
  await expect.poll(() => state.tasks.size).toBe(1);
  await button('Без сети').click();
  await expect(edit).not.toContainText('На устройстве');
  expect(state.taskKeys[0]).toBe(state.taskKeys[1]);
  expect(state.taskKeys[1]).not.toBe(state.taskKeys[2]);
  const task = () => [...state.tasks.values()][0];
  expect(task()).toMatchObject({ version:2, title:'Купить краски и кисти', priority:'HIGH', description:'Акварель', dueDate:'2027-01-10' });
  expect(task().noteId).toBeFalsy(); expect(state.commits).toBe(0);
  await page.getByRole('checkbox', {name:'Купить краски и кисти'}).click();
  await expect(edit).toBeHidden(); await button('Выполненные').click();
  await expect.poll(() => task().done).toBe(true);
  await edit.click(); page.once('dialog', d => d.accept()); await button('Удалить').click();
  await expect.poll(() => state.tasks.size).toBe(0);
  await expect(edit).toBeHidden();
});

test('связь задачи с заметкой и конфликт без перезаписи', async ({context,page}) => {
  const { state } = await mock(context); await page.goto('/'); await login(page);
  await page.getByRole('button',{name:/План проекта/}).click();
  await page.getByRole('button',{name:'Создать задачу'}).click();
  const editor = page.locator('.task-editor');
  await expect(editor.getByLabel('Связанная заметка')).toHaveValue(fixture().id);
  await editor.getByLabel('Название задачи').fill('Рецензия');
  await expect(editor.getByRole('status')).toHaveText('Сохранено');
  await page.getByRole('button', { name: 'К заметке', exact: true }).click();
  const edit = page.locator('.editor').getByRole('button',{name:'Изменить задачу: Рецензия'});
  await expect(edit).toBeVisible();
  const task = [...state.tasks.values()].find(t => t.title === 'Рецензия')!;
  expect(task.noteId).toBe(fixture().id); expect(state.commits).toBe(0);
  await edit.click(); state.tasks.set(task.id,{...task, title:'С сервера',version:2});
  await editor.getByLabel('Название задачи').fill('Локально');
  await expect(editor.getByRole('status')).toHaveText('Конфликт версий');
  await expect(editor.getByLabel('Название задачи')).toHaveValue('Локально');
  await editor.getByText('Посмотреть серверную версию').click();
  await expect(editor.getByText('С сервера', { exact: true })).toBeVisible();
  await editor.getByLabel('Связанная заметка').selectOption('');
  expect(state.tasks.get(task.id)?.version).toBe(2);
  await editor.getByRole('button', { name: 'Оставить мои правки' }).click();
  await expect.poll(() => state.tasks.get(task.id)?.version).toBe(3);
  expect(state.tasks.get(task.id)?.noteId).toBeNull();
  await page.getByRole('button', { name: 'К заметке', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Изменить задачу: Локально' })).toBeHidden();
  await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Задачи' }).click();
  await page.getByRole('button', { name: 'Изменить задачу: Нарисовать макет' }).click();
  await editor.getByRole('button', { name: 'Открыть заметку: План проекта' }).click();
  await expect(page.getByLabel('Заголовок')).toHaveValue('План проекта');
  await page.getByRole('button', { name: 'К задаче', exact: true }).click();
  await expect(editor.getByLabel('Название задачи')).toHaveValue('Нарисовать макет');
});

test('повтор после потерянного ACK не заменяет более свежую задачу с сервера', async ({ context, page }) => {
  const { state } = await mock(context); await page.goto('/'); await login(page);
  const id = fixture().tasks[0].id;
  await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Задачи' }).click();
  await page.getByRole('button', { name: 'Изменить задачу: Нарисовать макет' }).click();
  const editor = page.locator('.task-editor');
  state.dropTaskAck = true;
  await editor.getByLabel('Описание').fill('Отправленная правка');
  await expect.poll(() => state.tasks.get(id)?.version).toBe(2);
  state.offline = true; await context.setOffline(true);
  await editor.getByLabel('Описание').fill('Вторая локальная правка');
  const row = page.getByRole('button', { name: 'Изменить задачу: Нарисовать макет' });
  await expect(row).toContainText('Вторая локальная правка');
  await expect(row).toContainText('ждёт синхронизации');
  const remote = { ...state.tasks.get(id)!, description: 'Позднее изменение с сервера', version: 3 };
  state.tasks.set(id, remote);
  state.offline = false; await context.setOffline(false);
  await expect(editor.getByRole('status')).toHaveText('Конфликт версий');
  await expect(editor.getByLabel('Описание')).toHaveValue('Вторая локальная правка');
  expect(state.taskKeys).toEqual([state.taskKeys[0], state.taskKeys[0]]);
  expect(state.tasks.get(id)).toEqual(remote);
});

test('переключение карточки до debounce и восстановление невалидного черновика PWA', async ({ context, page }) => {
  const { state } = await mock(context); await page.goto('/'); await login(page);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const nav = page.getByRole('navigation', { name: 'Основная навигация' });
  const original = [...state.tasks.values()][0];
  state.tasks.set(agentId, { ...original, id: agentId, title: 'Вторая задача' });
  await nav.getByRole('button', { name: 'Задачи' }).click();
  const originalRow = page.getByRole('button', { name: 'Изменить задачу: Нарисовать макет' });
  const otherRow = page.getByRole('button', { name: 'Изменить задачу: Вторая задача' });
  await page.getByTitle('Синхронизировать').click();
  await expect(otherRow).toBeVisible();
  await originalRow.click();
  const description = page.getByLabel('Описание');
  const due = page.getByLabel('Срок выполнения');
  await description.fill('В первой карточке');
  await otherRow.click();
  await expect(description).toHaveValue('');
  await expect.poll(() => state.tasks.get(original.id)?.description).toBe('В первой карточке');
  await originalRow.click();
  await expect(description).toHaveValue('В первой карточке');
  state.offline = true; await context.setOffline(true);
  await due.fill('2029-02-29');
  await description.fill('С невалидной датой');
  await otherRow.click();
  await page.reload();
  await nav.getByRole('button', { name: 'Задачи' }).click();
  await originalRow.click();
  await expect(due).toHaveValue('2029-02-29');
  await expect(description).toHaveValue('С невалидной датой');
  await expect(page.locator('.task-editor').getByRole('status')).toHaveText('Черновик на устройстве');
  state.offline = false; await context.setOffline(false);
  await expect(page.getByRole('button', { name: 'В сети', exact: true })).toBeVisible();
  expect(state.tasks.get(original.id)?.description).toBe('В первой карточке');
  await due.fill('2028-02-29');
  await expect.poll(() => state.tasks.get(original.id)?.description).toBe('С невалидной датой');
  expect(state.tasks.get(original.id)?.dueDate).toBe('2028-02-29');
});

test('сбой IndexedDB блокирует уход и позволяет повторить запись', async ({ context, page }) => {
  const { state } = await mock(context); await page.goto('/'); await login(page);
  const nav = page.getByRole('navigation', { name: 'Основная навигация' });
  await nav.getByRole('button', { name: 'Задачи' }).click();
  await page.getByRole('button', { name: 'Изменить задачу: Нарисовать макет' }).click();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'taskDrafts') throw new DOMException('Write unavailable', 'QuotaExceededError');
      return put.call(this, value, key);
    };
    window.addEventListener('test:restore-task-writes', () => { IDBObjectStore.prototype.put = put; }, { once: true });
  });
  const input = page.getByLabel('Описание');
  await input.fill('Не потерять этот текст');
  await expect(page.getByRole('alert')).toContainText('Не удалось записать');
  await nav.getByRole('button', { name: 'Заметки' }).click();
  await expect(input).toHaveValue('Не потерять этот текст');
  await expect(page.getByRole('heading', { name: 'Задачи', exact: true })).toBeVisible();
  expect(state.taskKeys).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event('test:restore-task-writes')));
  await page.getByRole('button', { name: 'Повторить запись' }).click();
  await expect.poll(() => [...state.tasks.values()][0].description).toBe('Не потерять этот текст');
  await expect(page.locator('.task-editor').getByRole('status')).toHaveText('Сохранено');
  await nav.getByRole('button', { name: 'Заметки' }).click();
  await expect(page.getByRole('heading', { name: 'Заметки', exact: true })).toBeVisible();
});

test('поиск задач по тегу заметки и названию портала без точки', async ({ context, page }) => {
  const note = { ...fixture(), tags: ['детский сад', 'очередь', 'марина'] };
  const { state } = await mock(context, [note]);
  const first = [...state.tasks.values()][0];
  state.tasks.set(first.id, { ...first, title: 'Оформить регистрацию' });
  state.tasks.set(agentId, { ...first, id: agentId, title: 'Проверить статус на мосру' });
  state.tasks.set(proposalId, { ...first, id: proposalId, noteId: null, title: 'Другая задача' });
  await page.goto('/'); await login(page);
  await page.getByRole('button', { name: 'Задачи', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Поиск по задачам' });
  const rows = page.getByRole('button', { name: /^Изменить задачу:/ });
  await search.fill('Марина');
  await expect(rows).toHaveCount(2);
  for (const q of ['мос.ру','mos.ru','мосру']) {
    await search.fill(q);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Проверить статус');
  }
});

test.describe('календарные сроки', () => {
  test.use({ timezoneId: 'America/Los_Angeles', viewport: { width: 390, height: 844 } });
  test('сочетание поиска и фильтра, смена суток, ширины и возврат назад', async ({ context, page }) => {
    const { state } = await mock(context);
    const first = [...state.tasks.values()][0];
    state.tasks.set(first.id, { ...first, dueDate: '2026-01-03', description: 'Синий образец' });
    state.tasks.set(agentId, { ...first, id: agentId, title: 'Старый макет', dueDate: '2026-01-02' });
    state.tasks.set(proposalId, { ...first, id: proposalId, title: 'Готовый макет', dueDate: '2026-01-02', done: true });
    await page.clock.install({ time: new Date('2026-01-04T07:59:30Z') });
    await page.goto('/'); await login(page);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const row = button('Изменить задачу: Нарисовать макет');
    await button('Задачи').click();
    await button('Сегодня').click();
    await expect(row).toContainText('Сегодня · 03.01.2026');
    await expect(button('Изменить задачу: Старый макет')).toBeHidden();
    const search = page.getByRole('searchbox', { name: 'Поиск по задачам' });
    await search.fill(' СИНИЙ ');
    await row.click();
    await expect(search).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 741, height: 844 });
    await expect(search).toBeVisible();
    await expect(page.getByLabel('Название задачи')).toHaveValue(first.title);
    await page.setViewportSize({ width: 740, height: 844 });
    await expect(search).toBeHidden();
    await page.goBack();
    await expect(search).toHaveValue(' СИНИЙ ');
    await expect(button('Сегодня')).toHaveAttribute('aria-pressed', 'true');
    await page.clock.fastForward(31_000);
    await expect(page.getByText('Нет результатов поиска')).toBeVisible();
    await button('Просроченные').click();
    await expect(row).toContainText('Просрочено · 03.01.2026');
    await search.fill('');
    await button('Выполненные').click();
    await expect(button('Изменить задачу: Готовый макет')).not.toContainText('Просрочено');
  });
});

const agentId = 'c5f51340-9360-477f-ad55-bf59a51bafc2';
const proposalId = 'cedd151c-fae1-4059-9310-7ba09e6d5158';

test('поиск заметок: общие карточки, приоритет семантики, задержка и приватный режим на телефоне', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const budget = { ...fixture(), title: 'Бюджет на месяц', favorite: false };
  const cash = { ...fixture(), id: agentId, title: 'Деньги', tasks: [] };
  const secret = { ...cash, id: proposalId, title: 'Секрет mos.ru', privateNote: true };
  await mock(context, [budget, cash, secret]);
  const calls: unknown[] = [];
  await page.route('**/api/v1/search/hybrid', route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers().authorization).toBe('Bearer test-one');
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: [budget, cash, cash, secret].map(n => ({ id: n.id, semantic: n === cash ? 0 : 0.9, lexical: n === cash })) });
  });
  await page.clock.install();
  await page.goto('/'); await login(page);
  await expect(page.locator('.app-tools .dot.online')).toHaveCount(1);
  const box = page.getByRole('searchbox'), titles = page.locator('.note-row strong');
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
  await box.fill('Ден'); await page.clock.fastForward(300); await box.fill(' Деньги ');
  await expect(titles).toHaveText(['Деньги']);
  await expect(page.getByText('Ищем…')).toBeVisible();
  await page.clock.fastForward(499); expect(calls).toHaveLength(0);
  await page.clock.fastForward(1);
  await expect(titles).toHaveText(['Бюджет на месяц', 'Деньги']);
  expect(calls).toEqual([{ scope: 'notes', query: 'Деньги', filter: 'all', today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }]);
  await page.getByRole('button', { name: 'Избранное' }).click();
  await page.clock.fastForward(500); await expect(page.getByText('Ищем…')).toBeHidden();
  await expect(titles).toHaveText(['Деньги']); expect(calls[1]).toMatchObject({ filter: 'favorite' });
  await page.getByRole('button', { name: 'Приватные' }).click();
  await box.fill('секрет'); await page.clock.fastForward(1000);
  await expect(titles).toHaveText(['Секрет mos.ru']);
  await box.fill('МОС.РУ'); await page.clock.fastForward(1000);
  await expect(titles).toHaveText(['Секрет mos.ru']);
  await page.getByRole('button', { name: 'Все', exact: true }).click();
  await expect(box).toHaveValue(''); await page.clock.fastForward(1000); expect(calls).toHaveLength(2);
});

test('поиск заметок не показывает пустую библиотеку, игнорирует запоздалый ответ и сохраняет локальную выдачу при ошибке', async ({ context, page }) => {
  await mock(context);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/search/hybrid', async route => {
    const { query } = route.request().postDataJSON();
    if (query === 'План') return route.fulfill({ status: 503, json: {} });
    if (query === 'Деньги') return route.fulfill({ json: [] });
    await gate;
    return route.fulfill({ json: [{ id: fixture().id, semantic: 1, lexical: false }] });
  });
  await page.goto('/'); await login(page);
  await expect(page.locator('.app-tools .dot.online')).toHaveCount(1);
  const box = page.getByRole('searchbox');
  const sent = page.waitForRequest('**/api/v1/search/hybrid');
  await box.fill('Проектирование'); await sent;
  await expect(page.getByText('Ищем…')).toBeVisible();
  await expect(page.locator('.list-empty')).toHaveCount(0);
  await box.fill('Деньги');
  await expect(page.getByText('Нет результатов поиска')).toBeVisible();
  release();
  await expect(page.locator('.note-row')).toHaveCount(0);
  await box.fill('План');
  await expect(page.getByText('Доступен только поиск на устройстве')).toBeVisible();
  await expect(page.locator('.note-row strong')).toHaveText(['План проекта']);
});

test('задачи: морфология при возврате сети, текст офлайн и фильтр выполненных', async ({ context, page }) => {
  const { state } = await mock(context);
  const task = [...state.tasks.values()][0];
  state.tasks.set(task.id, { ...task, title: 'Позвонить Полине' });
  state.tasks.set(agentId, { ...task, id: agentId, title: 'Записать Полину', done: true });
  const calls: unknown[] = [];
  await page.route('**/api/v1/search/hybrid', route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: [task.id, agentId, proposalId].map(id => ({ id, lexical: true, semantic: 0 })) });
  });
  await page.goto('/'); await login(page);
  await page.getByRole('button', { name: 'Задачи', exact: true }).click();
  const titles = page.locator('.task-row-open strong');
  await expect(titles).toHaveText(['Позвонить Полине']);
  state.offline = true; await context.setOffline(true);
  await expect(page.locator('.app-tools .dot.offline')).toHaveCount(1);
  const box = page.getByRole('searchbox');
  await box.fill('Полине'); await expect(titles).toHaveText(['Позвонить Полине']);
  await box.fill('Полина'); await expect(page.getByText('Нет результатов поиска')).toBeVisible();
  expect(calls).toHaveLength(0);
  state.offline = false; await context.setOffline(false);
  await expect(titles).toHaveText(['Позвонить Полине']);
  expect(calls[0]).toMatchObject({ scope: 'tasks', query: 'Полина', filter: 'active' });
  await page.getByRole('button', { name: 'Выполненные' }).click();
  await expect(titles).toHaveText(['Записать Полину']);
  expect(calls[1]).toMatchObject({ scope: 'tasks', filter: 'done' });
});
const agentReply = (threadId: string, status: AgentReply['status'], text: string, rest: Partial<AgentReply> = {}): AgentReply =>
  ({ threadId, status, text, steps: [], citations: [], ...rest });

test('единая история: загружает старый диалог, восстанавливает предложение и режим чтения', async ({ context, page }) => {
  await mock(context);
  const legacy = '0550dd8f-7713-4958-a5d1-ae6742451560';
  const newTurn: ConversationRequest[] = [];
  let holdLegacy = false, release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const proposal: AgentProposal = { id: proposalId, taskId: agentId, action: 'CREATE_TASK', expiresAt: new Date(Date.now() + 120_000).toISOString(),
    after: { title: 'Отчёт', baseVersion: 0, priority: 'NORMAL', done: false } };
  await context.route('**/api/v1/conversations', route => route.fulfill({ json: [
    { threadId: agentId, title: 'Создай отчёт', updatedAt: stamp }, { threadId: legacy, title: 'Запрос из старого чата', updatedAt: stamp },
  ] }));
  await context.route(`**/api/v1/conversations/${legacy}`, async route => {
    if (holdLegacy) await delayed;
    await route.fulfill({ json: [
      { question: 'Запрос из старого чата', reply: agentReply(legacy, 'ANSWER', 'Ответ из старого чата.'), createdAt: stamp, readOnly: true },
    ] });
  });
  await context.route(`**/api/v1/conversations/${agentId}`, route => route.fulfill({ json: [
    { question: 'Создай отчёт', reply: agentReply(agentId, 'PROPOSAL', 'Предлагаю задачу.', { proposal }), createdAt: stamp, readOnly: false },
    ...newTurn.map(({ question }) => ({ question, reply: agentReply(agentId, 'ANSWER', 'Задача не изменена.'), createdAt: stamp, readOnly: true })),
  ] }));
  await context.route('**/api/v1/conversations/stream', route => {
    const body = route.request().postDataJSON() as ConversationRequest;
    newTurn.push(body);
    return route.fulfill(done(agentReply(body.threadId, 'ANSWER', 'Задача не изменена.')));
  });
  await page.goto('/'); await login(page);
  const chat = page.getByRole('button', { name: 'Чат', exact: true });
  await chat.click();
  const input = page.getByLabel('Сообщение в чат');
  await page.getByRole('button', { name: 'Сколько у меня открытых задач?' }).click();
  await expect(input).toHaveValue('Сколько у меня открытых задач?');
  const history = page.getByRole('button', { name: 'История', exact: true });
  const readOnly = page.getByRole('checkbox', { name: 'Только чтение' });
  await history.click(); await page.getByRole('button', { name: /^Запрос из старого чата/ }).click();
  await expect(page.getByText('Ответ из старого чата.')).toBeVisible();
  await expect(readOnly).toBeChecked();
  await history.click(); await page.getByRole('button', { name: /^Создай отчёт/ }).click();
  const confirm = page.getByRole('button', { name: 'Подтвердить' });
  await expect(confirm).toBeEnabled();
  await readOnly.check(); await expect(confirm).toBeDisabled();
  await input.fill('Сколько задач сейчас?'); await input.press('Enter');
  await expect(page.getByText('Задача не изменена.')).toBeVisible();
  expect(newTurn).toMatchObject([{ threadId: agentId, readOnly: true }]);
  await page.reload(); await chat.click();
  await expect(page.getByText('Задача не изменена.')).toBeVisible();
  await expect(readOnly).toBeChecked();
  await expect(confirm).toHaveCount(0);
  holdLegacy = true;
  await history.click(); await page.getByRole('button', { name: /^Запрос из старого чата/ }).click();
  await expect(page.getByText('Загрузка диалога…', { exact: true })).toBeVisible();
  try { await page.getByRole('button', { name: 'Новый диалог' }).click(); }
  finally { release(); }
  await expect(page.getByRole('heading', { name: 'Чем помочь?' })).toBeVisible();
  await expect(page.getByText('Ответ из старого чата.')).toHaveCount(0);
});

test('поток: промежуточный текст и остановка без позднего ответа', async ({ context, page }) => {
  await mock(context);
  await page.addInitScript(() => {
    const upstream = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (!String(input).endsWith('/conversations/stream')) return upstream(input, init);
      const body = JSON.parse(String(init?.body)) as { threadId: string; question: string };
      const dataset = document.documentElement.dataset;
      dataset.chatRequests = String(Number(dataset.chatRequests ?? 0) + 1);
      const encoder = new TextEncoder();
      const packet = (event: unknown) => encoder.encode(`data: ${JSON.stringify(event)}\r\n\r\n`);
      const source = new ReadableStream<Uint8Array>({ start(controller) {
        const partial = packet({ type: 'delta', text: 'Часть ответа' });
        controller.enqueue(partial.slice(0, 27)); controller.enqueue(partial.slice(27));
        if (body.question === 'Ответ до конца') {
          controller.enqueue(packet({ type: 'done', reply: { threadId: body.threadId, status: 'ANSWER', text: 'Полный ответ.', steps: [], citations: [] } }));
          return;
        }
        init?.signal?.addEventListener('abort', () => {
          document.documentElement.dataset.chatAborted = 'true';
          controller.error(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      } });
      return Promise.resolve(new Response(source, { headers: { 'Content-Type': 'text/event-stream' } }));
    };
  });
  await page.goto('/'); await login(page);
  await page.getByRole('button', { name: 'Чат', exact: true }).click();
  const input = page.getByLabel('Сообщение в чат');
  await input.fill('Долгий запрос'); await input.press('Enter');
  await expect(page.getByText('Часть ответа', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Остановить', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-chat-aborted', 'true');
  await expect(page.getByText('Ответ остановлен.')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-chat-requests', '1');
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue('Долгий запрос');
  await page.getByRole('button', { name: 'Новый диалог' }).click();
  await input.fill('Ответ до конца'); await input.press('Enter');
  await expect(page.getByText('Полный ответ.')).toBeVisible();
  await expect(page.getByText('Часть ответа', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Остановить', exact: true })).toHaveCount(0);
});

test('чат: HTTP/SSE отказ, ручной повтор по Retry-After и совместимость', async ({ context, page }) => {
  await mock(context, []);
  let requests = 0;
  await context.route('**/api/v1/conversations/stream', route => {
    const { threadId } = route.request().postDataJSON() as ConversationRequest;
    const event = (extra: object) => ({ type: 'error' as const, text: 'Текст протокола', ...extra });
    switch (++requests) {
      case 1: return route.fulfill({ status: 503, headers: { 'Retry-After': '20' }, json: { code: 'llm_busy', message: 'BUSY' } });
      case 2: return route.fulfill({ status: 429, headers: { 'Retry-After': '2' }, json: { code: 'llm_rate_limited', message: 'LIMIT' } });
      case 3: return route.fulfill(sse(event({ code: 'llm_budget_exhausted', retryAfterSeconds: 30 }),
        { type: 'done', reply: agentReply(threadId, 'ANSWER', 'Лишний результат') }));
      case 4: return route.fulfill(sse(event({ code: 'llm_timeout' })));
      case 5: return route.fulfill(sse(event({ code: 'llm_unavailable' })));
      case 6: return route.fulfill(sse({ type: 'error', text: 'Старый текст ошибки.' }));
      case 7: return route.fulfill({ status: 503, json: { code: 'UNKNOWN_FUTURE_CODE', message: 'Неизвестный ответ API.' } });
      case 8: return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ type: 'done', reply: agentReply(threadId, 'ANSWER', 'Неполный SSE кадр') })}\n` });
      default: return route.fulfill(done(agentReply(threadId, 'ANSWER', 'Один готовый ответ.')));
    }
  });
  await page.goto('/'); await login(page);
  await page.getByRole('button', { name: 'Чат', exact: true }).click();
  await page.clock.install();
  const input = page.getByLabel('Сообщение в чат');
  const send = page.getByRole('button', { name: 'Отправить', exact: true });
  const alert = page.getByRole('alert');
  await input.fill('Не потеряй этот вопрос');
  for (const [index, [reason, cooldown]] of [
    ['ИИ перегружен', 20_000], ['ваш лимит запросов', 2_000], ['бюджет ИИ исчерпан', 30_000],
    ['Модель не ответила вовремя', 0], ['Модель временно недоступна', 0], ['Старый текст ошибки.', 0],
    ['Неизвестный ответ API.', 0], ['Поток ответа прерван', 0],
  ].entries()) {
    await input.press('Enter');
    await expect(alert).toContainText(String(reason));
    await expect(input).toHaveValue('Не потеряй этот вопрос');
    await expect(input).toBeEnabled();
    if (Number(cooldown) > 0) {
      await expect(alert).toContainText('Повтор доступен с');
      await expect(send).toBeDisabled();
      await input.press('Enter');
      await page.clock.fastForward(Number(cooldown) + 10);
      await expect(send).toBeEnabled();
    }
    expect(requests).toBe(index + 1);
  }
  await expect(page.getByText('Лишний результат')).toHaveCount(0);
  await expect(page.getByText('Неполный SSE кадр')).toHaveCount(0);
  await input.evaluate(field => { const form = (field as HTMLTextAreaElement).form!; form.requestSubmit(); form.requestSubmit(); });
  await expect(page.getByText('Один готовый ответ.')).toBeVisible();
  await expect(input).toHaveValue('');
  await expect(page.locator('.chat-turn .user').getByText('Не потеряй этот вопрос')).toHaveCount(1);
  expect(requests).toBe(9);
});

test('чат: зависший запрос ограничен дедлайном и не повторяется', async ({ context, page }) => {
  await mock(context, []);
  await context.route(/\/api\/v1\/conversations\/[0-9a-f-]{36}$/, route => {
    const threadId = new URL(route.request().url()).pathname.split('/').at(-1)!;
    return route.fulfill({ json: [{ question: 'Запрос с дедлайном', readOnly: false, createdAt: stamp,
      reply: agentReply(threadId, 'ANSWER', 'Ответ уже был сохранён.') }] });
  });
  await page.addInitScript(() => {
    const upstream = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (!String(input).endsWith('/conversations/stream')) return upstream(input, init);
      const dataset = document.documentElement.dataset;
      dataset.chatRequests = String(Number(dataset.chatRequests ?? 0) + 1);
      init?.signal?.addEventListener('abort', () => { dataset.chatAborted = 'true'; }, { once: true });
      // Simulate a stall before response headers, even if the transport ignores cancellation.
      return new Promise(() => {});
    };
  });
  await page.goto('/'); await login(page);
  await page.getByRole('button', { name: 'Чат', exact: true }).click();
  await page.clock.install();
  const input = page.getByLabel('Сообщение в чат');
  await input.fill('Запрос с дедлайном'); await input.press('Enter');
  await expect(page.getByText('Ждём ответ ИИ… Можно остановить запрос.')).toBeVisible();
  await page.clock.fastForward(120_001);
  await expect(page.getByRole('alert')).toContainText('Время ожидания ответа истекло.');
  await expect(page.getByRole('button', { name: 'Остановить' })).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-chat-aborted', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-chat-requests', '1');
  await expect(input).toHaveValue('Запрос с дедлайном');
  await page.getByRole('button', { name: 'Проверить историю' }).click();
  await expect(page.getByText('Ответ уже был сохранён.')).toBeVisible();
  await expect(input).toHaveValue('');
  await expect(page.locator('html')).toHaveAttribute('data-chat-requests', '1');
});

test('агент в PWA: RAG, шаги, переход к источнику и точный подсчёт', async ({ context, page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await mock(context);
  const turns: ConversationRequest[] = [];
  await context.route('**/api/v1/conversations/stream', route => {
    const body = route.request().postDataJSON() as ConversationRequest;
    turns.push(body);
    const first = fixture();
    return route.fulfill(done(turns.length === 1 ? agentReply(body.threadId, 'ANSWER', 'Нужно сделать макет.', {
      steps: [{ tool: 'search_notes', summary: 'Найден один фрагмент', success: true }],
      citations: [{ id: first.id, version: 1, title: first.title ?? 'План проекта', quote: first.text }],
    }) : agentReply(body.threadId, 'ANSWER', 'Найдена 1 открытая задача.', {
      steps: [{ tool: 'count_tasks', summary: 'Всего: 1', success: true }],
    })));
  });
  await page.goto('/'); await login(page);
  const nav = page.getByRole('navigation', { name: 'Навигация телефона' });
  const chat = nav.getByRole('button', { name: 'Чат' });
  await chat.click();
  await expect(page.getByRole('heading', { name: 'Чат', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Фильтры', exact: true }).click();
  await page.getByLabel('Теги').fill('дизайн');
  await page.getByRole('button', { name: 'Фильтры', exact: true }).click();
  const question = page.getByLabel('Сообщение в чат');
  await question.fill('Что было запланировано?'); await question.press('Enter');
  const steps = page.getByText('Шаги · 1', { exact: true });
  await expect(page.getByText('Найден один фрагмент')).toBeHidden();
  await steps.first().click();
  await expect(page.getByText('Найден один фрагмент')).toBeVisible();
  const source = page.getByRole('button', { name: /^1\. План проекта/ });
  await expect(source).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await source.click();
  await expect(page.getByLabel('Заголовок')).toHaveValue('План проекта');
  await page.getByRole('button', { name: 'К диалогу' }).click(); await expect(source).toBeVisible();
  await expect(page.getByText('Найден один фрагмент')).toBeVisible();
  await question.fill('А сколько открытых задач?'); await question.press('Enter');
  await expect(page.getByText('Найдена 1 открытая задача.')).toBeVisible();
  await steps.last().click();
  await expect(page.getByText('Готово · Подсчёт задач')).toBeVisible();
  expect(turns[0].threadId).toBe(turns[1].threadId);
  expect(turns[0].filters?.tags).toEqual(['дизайн']);
  expect(turns[0].timeZone).toBe(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'));
  await page.getByRole('button', { name: 'Новый диалог' }).click();
  await expect(source).toBeHidden();
  await question.fill('Сколько задач сейчас?'); await question.press('Enter');
  await expect(page.getByText('Найдена 1 открытая задача.')).toBeVisible();
  expect(turns[2].threadId).not.toBe(turns[0].threadId);
});

test('уточнение, отмена, однократное подтверждение и обновление списка задач', async ({ context, page }) => {
  const { state } = await mock(context);
  const before = [...state.tasks.values()][0];
  const turns: ConversationRequest[] = [], decisions: AgentDecisionRequest[] = [];
  let release!: () => void;
  const acknowledge = new Promise<void>(resolve => { release = resolve; });
  const proposal = (create: boolean): AgentProposal => ({
    id: create ? agentId : proposalId, taskId: create ? agentId : before.id,
    action: create ? 'CREATE_TASK' : 'UPDATE_TASK', expiresAt: new Date(Date.now() + 120_000).toISOString(),
    before: create ? undefined : before,
    after: { title: create ? 'Подготовить отчёт' : before.title, baseVersion: create ? 0 : before.version, done: !create, priority: 'HIGH', dueDate: '2027-01-10', noteId: before.noteId },
  });
  await context.route('**/api/v1/conversations/stream', route => {
    const body = route.request().postDataJSON() as ConversationRequest;
    turns.push(body);
    if (turns.length === 1) return route.fulfill(done(agentReply(body.threadId, 'CLARIFY', 'Какую задачу завершить?')));
    return route.fulfill(done(agentReply(body.threadId, 'PROPOSAL', 'Проверьте предложение.', { proposal: proposal(turns.length === 3),
      steps: [{ tool: 'list_tasks', success: true, summary: 'Проверили задачу' }] })));
  });
  await context.route('**/api/v1/agent/decision', async route => {
    const body = route.request().postDataJSON() as AgentDecisionRequest;
    decisions.push(body);
    if (body.decision === 'CANCEL') return route.fulfill({ json: agentReply(body.threadId, 'CANCELLED', 'Задача не изменена.') });
    await acknowledge;
    const task = { ...proposal(true).after!, id: agentId, version: 1, updatedAt: stamp };
    state.tasks.set(task.id, task);
    return route.fulfill({ json: agentReply(body.threadId, 'CONFIRMED', 'Новая задача сохранена.', { task }) });
  });
  await page.goto('/'); await login(page);
  const nav = page.getByRole('navigation', { name: 'Основная навигация' });
  await nav.getByRole('button', { name: 'Чат' }).click();
  const question = page.getByLabel('Сообщение в чат');
  await question.fill('Заверши задачу'); await question.press('Enter');
  await expect(page.getByText('Нужно уточнение', { exact: true })).toBeVisible();
  await expect(question).toHaveAttribute('placeholder', 'Ответьте на уточняющий вопрос…');
  await question.fill('Нарисовать макет'); await question.press('Enter');
  const card = page.getByRole('region', { name: 'Предложение агента' }).last();
  await expect(card).toContainText('ДоНе выполнена');
  await expect(card).toContainText('ПослеВыполнена');
  await expect(card.locator('time')).toBeVisible();
  await expect(card).toContainText('План проекта');
  await expect(question).toBeDisabled();
  expect(turns[0].threadId).toBe(turns[1].threadId);
  expect(state.tasks.get(before.id)).toEqual(before);
  expect(decisions).toEqual([]);
  await card.getByRole('button', { name: 'Отменить' }).click();
  await expect(page.getByText('Предложение отменено')).toBeVisible();
  expect(state.tasks.get(before.id)).toEqual(before);
  await question.fill('Создай задачу «Подготовить отчёт»'); await question.press('Enter');
  await expect(card).toContainText('Подготовить отчёт');
  expect(state.tasks.size).toBe(1);
  const confirm = card.getByRole('button', { name: 'Подтвердить' });
  try {
    await confirm.dblclick();
    await expect(confirm).toBeDisabled();
    await expect(card.getByRole('button', { name: 'Отменить' })).toBeDisabled();
    await expect.poll(() => decisions.length).toBe(2);
    expect(state.tasks.size).toBe(1);
  } finally { release(); }
  await expect(page.getByText('Изменение сохранено')).toBeVisible();
  const resolved = page.locator('.chat-turn').last();
  await expect(resolved.getByRole('region', { name: 'Предложение агента' })).toHaveCount(0);
  await resolved.getByText('Шаги · 1', { exact: true }).click();
  await expect(resolved.getByText('Проверили задачу', { exact: true })).toBeVisible();
  await nav.getByRole('button', { name: 'Задачи' }).click();
  await expect(page.getByRole('checkbox', { name: 'Подготовить отчёт' })).toBeVisible();
  expect(decisions).toEqual([
    { threadId: turns[0].threadId, proposalId, decision: 'CANCEL' },
    { threadId: turns[0].threadId, proposalId: agentId, decision: 'CONFIRM' },
  ]);
});

test('агент: сбой инструмента, потеря ответа, ручной повтор того же решения и 409', async ({ context, page }) => {
  await mock(context, []);
  let turn = 0;
  const decisions: AgentDecisionRequest[] = [];
  await context.route('**/api/v1/conversations/stream', route => {
    const { threadId } = route.request().postDataJSON() as ConversationRequest;
    if (++turn === 1) return route.fulfill(sse({ type: 'step', step: { tool: 'list_tasks', summary: 'Список недоступен', success: false } }, { type: 'error', text: 'Не удалось прочитать задачи.' }));
    return route.fulfill(done(agentReply(threadId, 'PROPOSAL', 'Проверьте задачу.', { proposal: {
      id: turn > 2 ? '07b57957-945f-47a4-87c9-26672d5a5c60' : proposalId,
      taskId: agentId, action: 'CREATE_TASK', expiresAt: new Date(Date.now() + (turn > 2 ? -60_000 : 120_000)).toISOString(),
      after: { title: 'Отправить макет', baseVersion: 0, priority: 'NORMAL', done: false },
    } })));
  });
  await context.route('**/api/v1/agent/decision', route => {
    decisions.push(route.request().postDataJSON());
    return decisions.length === 1 ? route.abort('failed') : route.fulfill({ status: 409, json: { code: 'CONFLICT', message: 'Conflict' } });
  });
  await page.goto('/'); await login(page);
  await page.getByRole('button', { name: 'Чат', exact: true }).click();
  const question = page.getByLabel('Сообщение в чат');
  await question.fill('Покажи задачи'); await question.press('Enter');
  await page.getByText('Шаги · 1', { exact: true }).click();
  await expect(page.getByText('Ошибка · Список задач')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Подтвердить' })).toHaveCount(0);
  await question.fill('Создай задачу отправить макет'); await question.press('Enter');
  await page.getByRole('button', { name: 'Подтвердить' }).click();
  await expect(page.getByRole('alert')).toContainText('Сервер не подтвердил результат');
  await expect(page.getByRole('button', { name: 'Отменить', exact: true })).toHaveCount(0);
  expect(decisions).toHaveLength(1);
  await page.getByRole('button', { name: 'Повторить подтверждение' }).click();
  await expect(page.getByRole('alert')).toContainText('Сервер не принял повтор');
  expect(decisions).toHaveLength(2);
  expect(decisions[1]).toEqual(decisions[0]);
  await expect(question).toBeEnabled();
  await question.fill('Подготовь новое предложение'); await question.press('Enter');
  await expect(page.getByText('Предложение истекло.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Подтвердить' })).toBeDisabled();
  expect(decisions).toHaveLength(2);
});

for (const mode of ['all', 'subset', 'cancel'] as const) {
  test(`мобильный чат: групповое подтверждение ${mode}`, async ({ context, page }, testInfo) => {
    const width = mode === 'subset' ? 320 : 390;
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(() => localStorage.setItem('day35-synapse:theme', 'dark'));
    const { state } = await mock(context);
    const first = [...state.tasks.values()][0];
    const second = { ...first, title: 'Согласовать палитру', id: agentId, dueDate: '2026-12-21' };
    state.tasks.set(second.id, second);
    const decisions: AgentDecisionRequest[] = [];
    const changes = [first, second].map(before => ({ before, taskId: before.id, action: 'UPDATE_TASK' as const,
      after: { ...before, baseVersion: before.version, dueDate: '2026-12-19' } }));
    const proposal = { ...changes[0], changes, id: proposalId, expiresAt: new Date(Date.now() + 120_000).toISOString() };
    await context.route('**/api/v1/conversations/stream', route => {
      const { threadId } = route.request().postDataJSON() as ConversationRequest;
      return route.fulfill(done(agentReply(threadId, 'PROPOSAL', 'Проверьте новые сроки двух задач.', {
        proposal, steps: [{ tool: 'batch_tasks', success: true, summary: 'Требуется подтверждение.' }],
      })));
    });
    await context.route('**/api/v1/agent/decision', route => {
      const body = route.request().postDataJSON() as AgentDecisionRequest;
      decisions.push(body);
      if (mode === 'cancel') return route.fulfill({ json: agentReply(body.threadId, 'CANCELLED', 'Задачи не изменены.') });
      if (mode === 'subset' && decisions.length === 1) return route.abort('failed');
      const tasks = changes.filter(item => body.selectedTaskIds?.includes(item.taskId)).map(({ after }) => ({ ...after, version: 2 }));
      for (const task of tasks) state.tasks.set(task.id, task);
      return route.fulfill({ json: agentReply(body.threadId, 'CONFIRMED', 'Срок установлен на 19 декабря.', { tasks }) });
    });
    await page.goto('/'); await login(page);
    const nav = page.getByRole('navigation', { name: 'Навигация телефона' });
    await nav.getByRole('button', { name: 'Чат' }).click();
    const question = page.getByLabel('Сообщение в чат');
    await expect(question).toHaveCSS('font-size', '16px');
    expect((await page.getByRole('log').boundingBox())!.height).toBeGreaterThan(650);
    await question.fill('Первая строка\nВторая строка\nТретья строка');
    expect((await question.boundingBox())!.height).toBeGreaterThan(70);
    await question.fill('Сделай им срок 19 декабря');
    await page.getByRole('button', { name: 'Отправить' }).click();
    const card = page.getByRole('region', { name: 'Предложение агента' });
    const choices = card.getByRole('checkbox');
    await expect(choices).toHaveCount(2);
    await expect(choices.first()).toBeChecked(); await expect(choices.last()).toBeChecked();
    await expect(card).toContainText('ДоБез срока'); await expect(card).toContainText('До21.12.2026');
    await expect(card.getByText('После19.12.2026', { exact: true })).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const confirm = card.getByRole('button', { name: /Подтвердить/ });
    if (mode === 'all') {
      await expect(confirm).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath('group-390.png') });
      const readOnly = page.getByRole('checkbox', { name: 'Только чтение' });
      await readOnly.check(); await expect(confirm).toBeDisabled(); await readOnly.uncheck();
    }
    if (mode === 'subset') {
      await choices.first().uncheck(); await choices.last().uncheck(); await expect(confirm).toBeDisabled();
      await choices.last().check(); await expect(confirm).toHaveText('Подтвердить (1)');
    }
    expect(decisions).toHaveLength(0);
    if (mode === 'cancel') await card.getByRole('button', { name: 'Отменить' }).click();
    else await confirm.click();
    if (mode === 'subset') {
      await expect(choices.first()).toBeDisabled(); await expect(choices.first()).not.toBeChecked();
      await card.getByRole('button', { name: 'Повторить подтверждение' }).click();
    }
    await expect(card).toHaveCount(0);
    await page.getByText('Шаги · 1', { exact: true }).click();
    await expect(page.getByText('Требуется подтверждение.')).toHaveCount(0);
    await expect(page.getByText(mode === 'cancel' ? 'Изменения отменены.' : 'Подтверждённые изменения сохранены.')).toBeVisible();
    if (mode === 'all') await page.screenshot({ path: testInfo.outputPath('saved-390.png') });
    expect(decisions).toHaveLength(mode === 'subset' ? 2 : 1);
    expect(decisions[0].selectedTaskIds).toEqual(mode === 'cancel' ? undefined : mode === 'all' ? [first.id, second.id] : [second.id]);
    if (mode === 'subset') expect(decisions[0]).toEqual(decisions[1]);
    await nav.getByRole('button', { name: 'Задачи' }).click();
    await expect(page.locator('.task-row-open time[datetime="2026-12-19"]')).toHaveCount(mode === 'all' ? 2 : mode === 'subset' ? 1 : 0);
  });
}

for (const mode of ['subset', 'uncheck', 'empty', 'cancel', 'history'] as const) {
  test(`эковата: создание заметки с телефона — ${mode}`, async ({ context, page }, testInfo) => {
    const width = mode === 'subset' ? 320 : 390;
    await page.setViewportSize({ width, height: 844 });
    const { state, update } = await mock(context, []);
    const decisions: AgentDecisionRequest[] = [];
    const question = 'Создай заметку об утеплении бревенчатого дома 9 × 9 с мансардой эковатой и список задач.';
    const draft = { id: agentId, title: 'Утепление эковатой', text: 'Бревенчатый дом 9 × 9 с мансардой.' };
    const changes = (mode === 'empty' ? [] : ['Обследовать стены', 'Замерить площадь', 'Сравнить сметы']).map((title, i) => ({
      action: 'CREATE_TASK' as const, taskId: `00000000-0000-4000-8000-00000000000${i + 1}`,
      after: { title, baseVersion: 0, priority: 'NORMAL' as const, done: false, noteId: draft.id },
    }));
    const proposal: AgentProposal = { id: proposalId, action: 'CREATE_NOTE', changes, note: draft, taskId: null, after: null,
      expiresAt: new Date(Date.now() + 120_000).toISOString() };
    await context.route('**/api/v1/conversations/stream', route => {
      const { threadId } = route.request().postDataJSON();
      return route.fulfill(done(agentReply(threadId, 'PROPOSAL', 'Проверьте заметку.', { proposal })));
    });
    await context.route('**/api/v1/agent/decision', async route => {
      const body = route.request().postDataJSON() as AgentDecisionRequest;
      decisions.push(body);
      if (body.decision === 'CANCEL') return route.fulfill({ json: agentReply(body.threadId, 'CANCELLED', 'Ничего не создано.') });
      if (mode === 'subset' && decisions.length === 1) return route.abort('failed');
      const { title, text, taskTitles } = body.noteEdit!;
      const note = { ...fixture(), id: draft.id, title, text, tasks: [] };
      const tasks = body.selectedTaskIds!.map((id, i) => ({ ...changes.find(item => item.taskId === id)!.after,
        id, title: taskTitles[i], version: 1, updatedAt: stamp }));
      update('one', note);
      for (const task of tasks) state.tasks.set(task.id, task);
      const reply = agentReply(body.threadId, 'CONFIRMED', 'Готово.', { note, tasks });
      if (mode === 'history') {
        await context.route(`**/api/v1/conversations/${body.threadId}`, history => history.fulfill({ json: [{ question, reply, createdAt: stamp, readOnly: false }] }));
        return route.abort('failed');
      }
      return route.fulfill({ json: reply });
    });
    await page.goto('/'); await login(page);
    const nav = page.getByRole('navigation', { name: 'Навигация телефона' });
    await nav.getByRole('button', { name: 'Чат' }).click();
    await page.getByLabel('Сообщение в чат').fill(question);
    await page.getByRole('button', { name: 'Отправить' }).click();
    const card = page.getByRole('region', { name: 'Предложение агента' });
    const title = card.getByLabel('Название заметки'), text = card.getByLabel('Текст заметки');
    const confirm = card.getByRole('button', { name: /Создать заметку/ });
    const boxes = card.getByRole('checkbox');
    await expect(title).toHaveValue(draft.title); await expect(text).toHaveValue(draft.text);
    await expect(title).toHaveCSS('font-size', '16px'); await expect(boxes).toHaveCount(changes.length);
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (mode === 'history') await page.screenshot({ path: testInfo.outputPath('note-390.png') });
    const editedTitle = 'Утепление дома эковатой', editedText = `${draft.text}\nПроверить и перекрытия.`;
    await title.fill('  '); await expect(confirm).toBeDisabled(); await title.fill(editedTitle);
    await text.fill(''); await expect(confirm).toBeDisabled(); await text.fill(editedText);
    const first = card.getByLabel('Название задачи 1');
    if (mode === 'subset') {
      await first.focus();
      await page.evaluate(() => {
        const vp = window.visualViewport!;
        Object.defineProperty(vp, 'height', { configurable: true, value: 380 });
        vp.dispatchEvent(new Event('resize'));
      });
      await expect(nav).toBeHidden(); await expect(first).toBeInViewport({ ratio: 1 });
      await page.evaluate(() => {
        const vp = window.visualViewport!;
        Reflect.deleteProperty(vp, 'height'); vp.dispatchEvent(new Event('resize'));
      });
      await expect(nav).toBeVisible();
      await first.fill('  Замерить площадь  '); await expect(confirm).toBeDisabled();
      await boxes.nth(1).uncheck(); await expect(confirm).toBeEnabled();
      await first.fill('Проверить стены и перекрытия'); await boxes.first().uncheck(); await expect(first).toBeDisabled();
      await boxes.first().check(); await expect(first).toHaveValue('Проверить стены и перекрытия');
    }
    if (mode === 'uncheck') for (const box of await boxes.all()) await box.uncheck();
    expect(decisions).toHaveLength(0);
    if (mode === 'cancel') {
      await card.getByRole('button', { name: 'Отменить' }).click();
      await expect(card).toHaveCount(0);
      expect(decisions).toEqual([{ decision: 'CANCEL', proposalId, threadId: expect.any(String) }]);
      return;
    }
    await confirm.click();
    if (mode === 'subset') {
      await expect(title).toBeDisabled(); await expect(text).toBeDisabled(); await expect(first).toBeDisabled();
      await expect(boxes.first()).toBeDisabled();
      await card.getByRole('button', { name: 'Повторить подтверждение' }).click();
    }
    await expect(card).toHaveCount(0);
    const chosen = mode === 'subset' ? [changes[0], changes[2]] : mode === 'uncheck' ? [] : changes;
    const names = mode === 'subset' ? ['Проверить стены и перекрытия', 'Сравнить сметы'] : chosen.map(change => change.after.title);
    expect(decisions).toHaveLength(mode === 'subset' ? 2 : 1);
    expect(decisions[0]).toMatchObject({ decision: 'CONFIRM', proposalId, selectedTaskIds: chosen.map(change => change.taskId),
      noteEdit: { title: editedTitle, text: editedText, taskTitles: names } });
    if (mode === 'subset') expect(decisions[1]).toEqual(decisions[0]);
    await expect(page.locator('.agent-saved li')).toHaveText(names);
    await page.getByRole('button', { name: /Открыть заметку/ }).click();
    await expect(page.getByLabel('Заголовок')).toHaveValue(editedTitle);
    await expect(page.getByLabel('Текст заметки')).toHaveValue(editedText);
    await nav.getByRole('button', { name: 'Задачи' }).click();
    await expect(page.locator('.task-row-open')).toHaveCount(chosen.length);
  });
}

test('навигация одинакова во всех разделах и доходит до края экрана', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(context); await page.goto('/'); await login(page);
  const nav = page.getByRole('navigation', { name: 'Навигация телефона' });
  const buttons = nav.getByRole('button');
  const labels = ['Заметки', 'Задачи', 'Чат', 'Создать'];
  const boxes = () => buttons.evaluateAll(list => list.map(el => el.getBoundingClientRect().toJSON()));
  await expect(buttons).toHaveText(labels);
  const initial = await boxes();
  for (const section of labels.slice(0, 3)) {
    await nav.getByRole('button', { name: section }).click();
    await expect(buttons).toHaveText(labels);
    expect(await boxes()).toEqual(initial);
    expect(await nav.evaluate(el => el.getBoundingClientRect().bottom)).toBe(844);
    expect(initial[0].height).toBeGreaterThanOrEqual(44);
    expect(initial[0].bottom).toBe(844);
  }
});

test('экранная клавиатура: поле ввода следует за visualViewport, закрытие возвращает навигацию', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(context); await page.goto('/'); await login(page);
  const nav = page.getByRole('navigation', { name: 'Навигация телефона' });
  await nav.getByRole('button', { name: 'Чат' }).click();
  const field = page.getByLabel('Сообщение в чат');
  // Standalone iPhone: a 47px status bar discrepancy must not lift the bottom edge.
  await page.evaluate(() => {
    const vp = window.visualViewport!;
    Object.defineProperty(vp, 'height', { configurable: true, value: 797 });
    vp.dispatchEvent(new Event('resize'));
  });
  const shellBottom = () => nav.evaluate(el => el.getBoundingClientRect().bottom);
  expect(await shellBottom()).toBe(844);
  await expect(nav).toBeVisible();
  await field.click();
  // The last reported size is still the old one. No input and no final resize event.
  await page.evaluate(async () => {
    const vp = window.visualViewport!;
    vp.dispatchEvent(new Event('resize'));
    await new Promise(resolve => setTimeout(resolve, 220));
    Object.defineProperty(vp, 'height', { configurable: true, value: 448 });
  });
  await expect(nav).toBeHidden();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await expect.poll(() => field.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(448);
  expect(await field.evaluate(el => el.getBoundingClientRect().bottom)).toBeGreaterThan(430);
  await field.fill('Что запланировано на сегодня?');
  await page.evaluate(() => {
    const vp = window.visualViewport!;
    Object.defineProperty(vp, 'height', { configurable: true, value: 490 });
    Object.defineProperty(vp, 'offsetTop', { configurable: true, value: 33 });
    vp.dispatchEvent(new Event('resize'));
  });
  await expect(nav).toBeHidden();
  const bounds = (await field.boundingBox())!;
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(523);
  expect(bounds.y + bounds.height).toBeGreaterThan(510);
  // Model Safari scrolling the page itself when focusing the input.
  await page.evaluate(() => {
    document.body.style.minHeight = 'calc(100vh + 47px)';
    window.scrollTo(0, 47);
  });
  expect(await page.evaluate(() => window.scrollY)).toBe(47);
  await page.evaluate(() => {
    const vp = window.visualViewport!;
    Reflect.deleteProperty(vp, 'height'); Reflect.deleteProperty(vp, 'offsetTop');
    vp.dispatchEvent(new Event('resize'));
  });
  await expect(nav).toBeVisible();
  await expect.poll(shellBottom).toBe(844);
  // Safari may apply one last scroll after the resize event.
  await page.evaluate(() => window.scrollTo(0, 47));
  await expect.poll(shellBottom).toBe(844);
  await expect(field).toHaveValue('Что запланировано на сегодня?');
});

test('компактный ввод чата на десктопе и телефоне', async ({ context, page }, testInfo) => {
  await mock(context, []); await page.goto('/'); await login(page);
  await page.getByRole('button', { name: 'Чат', exact: true }).click();
  const field = page.getByLabel('Сообщение в чат');
  const lock = page.getByRole('checkbox', { name: 'Только чтение' });
  const send = page.getByRole('button', { name: 'Отправить' });
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(field).toHaveCSS('height', '44px');
    const [left, middle, right] = await Promise.all([lock, field, send].map(async el => (await el.boundingBox())!));
    expect([left.y, right.y]).toEqual([middle.y, middle.y]);
    expect(left.x + left.width).toBeLessThan(middle.x);
    expect(middle.x + middle.width).toBeLessThan(right.x);
    expect(right.x + right.width).toBeLessThanOrEqual(width);
    await page.locator('.chat-compose').screenshot({ path: testInfo.outputPath(`composer-${width}.png`) });
    await lock.check(); await expect(page.getByText('Только чтение · изменения отключены')).toBeVisible(); await lock.uncheck();
    await field.fill('Строка'); await field.press('Shift+Enter');
    await expect(field).toHaveCSS('height', '66px');
    await field.fill('');
    await expect(field).toHaveCSS('height', '44px');
  }
});

test('iPhone PWA: кнопки целиком доступны при переходах в чат и после клавиатуры', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
    Object.defineProperty(screen, 'height', { value: 844 });
    Object.defineProperty(screen, 'width', { value: 390 });
  });
  await mock(context); await page.goto('/'); await login(page);
  const nav = page.getByRole('navigation', { name: 'Навигация телефона' });
  await page.addStyleTag({ content: '.app-shell.chat-open { padding-top: 47px }' });
  const checkNav = async () => {
    await expect(nav).toBeVisible();
    await expect.poll(() => nav.evaluate(el => el.getBoundingClientRect().bottom)).toBe(page.viewportSize()!.height);
    const buttons = nav.getByRole('button');
    await expect(buttons).toHaveCount(4);
    for (const button of await buttons.all()) {
      await expect(button).toBeInViewport({ ratio: 1 });
      expect(await button.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 3));
      })).toBe(true);
    }
  };
  await checkNav();
  await nav.getByRole('button', { name: 'Чат' }).click();
  await checkNav();
  // The screen can be taller than the drawable WebKit window, even before focus.
  await page.setViewportSize({ width: 390, height: 797 });
  await checkNav();
  const field = page.getByLabel('Сообщение в чат');
  // Chromium ties dvh and lvh together. Simulate a stale dynamic height in the
  // base rule while the drawable window has returned to its original size.
  await page.addStyleTag({ content: '.app-shell { height: 797px }' });
  for (let i = 0; i < 2; i++) {
    for (const name of ['Задачи', 'Заметки', 'Чат']) {
      await nav.getByRole('button', { name }).click();
      await checkNav();
    }
    await expect(field).not.toBeFocused();
    await field.click();
    await page.evaluate(() => {
      const vp = window.visualViewport!;
      Object.defineProperty(vp, 'height', { configurable: true, value: 448 });
      vp.dispatchEvent(new Event('resize'));
    });
    await expect(nav).toBeHidden();
    await expect(page.locator('.app-shell')).toHaveCSS('height', '448px');
    await field.blur();
    await page.setViewportSize({ width: 390, height: 797 });
    await page.evaluate(() => {
      const vp = window.visualViewport!;
      Reflect.deleteProperty(vp, 'height');
      vp.dispatchEvent(new Event('resize'));
    });
    await checkNav();
    await page.setViewportSize({ width: 390, height: 844 });
    await checkNav();
  }
});
