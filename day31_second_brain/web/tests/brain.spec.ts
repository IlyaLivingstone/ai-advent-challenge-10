import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Change, Note, NoteWrite, UserTask, TaskWrite } from '../../contract/generated/ts/api';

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
    if (path === '/chat') {
      const { filters } = request.postDataJSON();
      if (!filters.tags.includes('дизайн')) return reject(400);
      const first = fixture();
      const sse = (type: string, value: Record<string, unknown> = {}) => `event: ${type}\r\ndata: ${JSON.stringify({ type, ...value })}\r\n\r\n`;
      return route.fulfill({ contentType: 'text/event-stream', body: sse('delta', { text: 'Нужно ' }) + sse('delta', { text: 'нарисовать макет.' }) + sse('source', { citation: { id: first.id, version: 1, title: first.title, quote: first.text } }) + sse('done') });
    }
    if (path.startsWith('/chat/')) return json([]);
    if (path === '/search' || path.endsWith('/related')) return json([]);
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

/** Hold the next outbox write behind a real IndexedDB transaction until released. */
async function blockNoteQueue(page: Page) {
  const release = 'test:release-note-queue';
  await page.evaluate(event => new Promise<void>((ready, reject) => {
    const request = indexedDB.open('second-brain-v1:one');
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
  await expect(page.getByRole('navigation', { name: 'Навигация телефона' })).toBeHidden();
  const filters = page.getByRole('complementary', { name: 'Фильтры чата' });
  await expect(filters).toBeVisible();
  await filters.getByLabel('Теги').fill('дизайн');
  await page.getByLabel('Вопрос к базе знаний').fill('Какой план?');
  await page.getByRole('button', { name: 'Спросить' }).click();
  await expect(page.getByText('Нужно нарисовать макет.', { exact: true })).toBeVisible();
  const source = page.getByRole('button', { name: /^1\. План проекта/ });
  await expect(source).toBeVisible();
  const screenshot = testInfo.outputPath('desktop-chat.png');
  await page.screenshot({ path: screenshot });
  await testInfo.attach('desktop-chat', { path: screenshot, contentType: 'image/png' });
  await source.click();
  await expect(page.getByLabel('Заголовок')).toHaveValue('План проекта');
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
    const question = page.getByLabel('Вопрос к базе знаний');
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
    await page.getByRole('button', { name: 'К списку', exact: true }).click();
    await expect(page.getByRole('searchbox')).toBeVisible();
  });
}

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

test('мобильные задачи: создание без заметки, офлайн-правка, повтор, завершение и удаление', async ({ context, page }) => {
  await page.setViewportSize({ width:390, height:844 });
  const { state } = await mock(context, []); await page.goto('/'); await login(page);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  await button('Задачи').click();
  await button('Создать').click(); await button('Отмена').click();
  state.offline = true; await context.setOffline(true);
  await button('Новая задача').click();
  await page.getByLabel('Название задачи').fill('Купить краски');
  await page.getByLabel('Описание').fill('Акварель');
  await page.getByLabel('Срок выполнения').fill('2027-01-10');
  await page.getByLabel('Приоритет').selectOption('HIGH');
  await button('Сохранить').click();
  await button('Изменить задачу: Купить краски').click();
  await page.getByLabel('Название задачи').fill('Купить краски и кисти');
  await button('Сохранить').click();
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
  await expect(edit).toBeHidden(); await page.getByLabel('Показать выполненные').check();
  await expect.poll(() => task().done).toBe(true);
  await edit.click(); page.once('dialog', d => d.accept()); await button('Удалить').click();
  await expect.poll(() => state.tasks.size).toBe(0);
  await expect(edit).toBeHidden();
});

test('связь задачи с заметкой и конфликт без перезаписи', async ({context,page}) => {
  const { state } = await mock(context); await page.goto('/'); await login(page);
  await page.getByRole('button',{name:/План проекта/}).click();
  await page.getByRole('button',{name:'Создать задачу'}).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Связанная заметка')).toHaveValue(fixture().id);
  await dialog.getByLabel('Название задачи').fill('Рецензия');
  const save = dialog.getByRole('button',{name:'Сохранить'});
  await save.click();
  const edit = page.getByRole('button',{name:'Изменить задачу: Рецензия'});
  await expect(edit).toBeVisible(); await expect(edit).not.toContainText('На устройстве');
  const task = [...state.tasks.values()].find(t => t.title === 'Рецензия')!;
  expect(task.noteId).toBe(fixture().id); expect(state.commits).toBe(0);
  await edit.click(); state.tasks.set(task.id,{...task, title:'С сервера',version:2});
  await dialog.getByLabel('Название задачи').fill('Локально'); await save.click();
  await page.getByText('Конфликт версий',{exact:false}).click();
  await expect(dialog.getByLabel('Название задачи')).toHaveValue('Локально');
  await expect(dialog).toContainText('С сервера');
  await dialog.getByLabel('Связанная заметка').selectOption(''); await save.click();
  await expect.poll(() => state.tasks.get(task.id)?.version).toBe(3);
  expect(state.tasks.get(task.id)?.noteId).toBeNull();
  await expect(page.getByText('Локально')).toBeHidden();
});
