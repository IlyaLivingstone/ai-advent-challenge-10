import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { liveQuery } from 'dexie';
import type { Hit } from '../../contract/generated/ts/api';
import { message, restore, signIn, signOut, watchAuth, type Identity } from './api';
import { AgentChat } from './agent-chat';
import { Chat } from './chat';
import { Store, localIdle, type TaskEntry, writeOf } from './data';
import { Icon, type IconName } from './icons';
import { Editor, Library, NoteList, SearchBox, bodyOf, titleOf, type Entry } from './library';
import { usePwa } from './pwa';
import './styles.css';
import { TaskBrowse, TaskEditor, LinkedTasks, newTask, taskTitle, type TaskFilter, type TaskGuard } from './tasks';

const brand = <div className="brand"><img src="/icon.svg" alt=""/><span>Second Brain</span></div>;
type Section = 'notes' | 'tasks' | 'chat';
type Location = { section: Section; id?: string; seed?: TaskEntry; origin?: Location };
type View = 'all' | 'favorite' | 'archived' | 'private';
const sections: [Section, string][] = [['notes','Заметки'], ['tasks','Задачи'], ['chat','Чат']];
const views: [View, string, IconName][] = [['all','Все','notes'], ['favorite','Избранное','star'], ['archived','Архив','archive'], ['private','Приватные','lock']];

function Login({ onLogin }: { onLogin(identity: Identity): void }) {
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true); setError('');
    try { onLogin(await signIn(String(data.get('email')).trim(), String(data.get('password')), register ? String(data.get('invite')).trim() : undefined)); }
    catch (error) { setError(message(error, 'Не удалось войти. Проверьте почту, пароль и подключение.')); }
    finally { setBusy(false); }
  };
  return <main className="login-screen"><div className="login-intro">{brand}<div><p className="eyebrow">ЛИЧНАЯ БАЗА ЗНАНИЙ</p><h1>Освободите место<br/>для новых мыслей.</h1><p>Заметки, задачи и ответы с источниками. Ваши мысли остаются под рукой даже без сети.</p></div><span className="login-caption"><Icon name="lock"/> Приватные заметки исключены из ИИ</span></div><div className="login-panel"><form onSubmit={submit}><p className="eyebrow">ВАШЕ ПРОСТРАНСТВО</p><h2>{register ? 'Создать аккаунт' : 'Войти'}</h2><p>{register ? 'Для регистрации нужен код приглашения.' : 'Откройте свою библиотеку заметок.'}</p><label>Электронная почта<input type="email" name="email" autoComplete="username" placeholder="name@example.com" required/></label><label>Пароль<input type="password" name="password" minLength={8} required autoComplete={register ? 'new-password' : 'current-password'}/></label>{register && <label>Код приглашения<input type="password" name="invite" autoComplete="off" required/></label>}{error && <p className="error" role="alert">{error}</p>}<button className="primary" disabled={busy}>{busy ? 'Подождите…' : register ? 'Зарегистрироваться' : 'Войти'}<Icon name="arrow"/></button><button type="button" className="text-button" onClick={() => { setRegister(!register); setError(''); }} disabled={busy}>{register ? 'Назад ко входу' : 'У меня есть приглашение'}</button></form></div></main>;
}

function Workspace({ identity, onLogout, theme, toggleTheme }: { identity: Identity; onLogout(): void; theme: string; toggleTheme(): void }) {
  const store = useMemo(() => new Store(identity.userId), [identity.userId]);
  const [items, setItems] = useState<Entry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [network, setNetwork] = useState(navigator.onLine ? 'connecting' : 'offline');
  const [route, setRoute] = useState<Location>({ section: 'notes' });
  const { section } = route;
  const selected = section === 'notes' ? route.id ?? null : null;
  const taskId = section === 'tasks' ? route.id : undefined;
  const guard = useRef<TaskGuard>(null);
  const changing = useRef(false);
  const historyOwner = useMemo(() => crypto.randomUUID(), [store]);
  const [classicChat, setClassicChat] = useState(false);
  const [classicOpened, setClassicOpened] = useState(false);
  const [view, setView] = useState<View>('all');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState('');
  const [searching, setSearching] = useState(false);
  const [showInstall, setShowInstall] = useState(false);
  const [tasks, setTasks] = useState<TaskEntry[]>([]);
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [taskQuery, setTaskQuery] = useState('');
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('active');
  const pwa = usePwa();
  useEffect(() => {
    store.onSending = setSending; store.onNetwork = setNetwork;
    const observer = liveQuery(() => store.transaction('r', store.notes, store.drafts, store.outbox, async () => {
      const [notes, drafts, outbox] = await Promise.all([store.notes.toArray(), store.drafts.toArray(), store.outbox.toArray()]);
      const map = new Map<string, Entry>();
      for (const note of notes) map.set(note.id, { id: note.id, note });
      for (const draft of drafts) map.set(draft.id, { ...map.get(draft.id), id: draft.id, draft });
      for (const op of outbox) map.set(op.id, { ...map.get(op.id), id: op.id, op });
      return [...map.values()].sort((a,b) => (b.draft?.updatedAt || b.note?.updatedAt || '').localeCompare(a.draft?.updatedAt || a.note?.updatedAt || ''));
    })).subscribe({ next: value => { setItems(value); setLoaded(true); }, error: () => { setLoaded(true); setError('Не удалось открыть хранилище устройства.'); } });
    const taskObserver = liveQuery(() => store.taskEntries()).subscribe({ next: value => { setTasks(value); setTasksLoaded(true); }, error: () => { setTasksLoaded(true); setError('Не удалось загрузить задачи.'); } });
    const stop = store.observe();
    return () => { observer.unsubscribe(); taskObserver.unsubscribe(); store.onSending = undefined; store.onNetwork = undefined; stop(); };
  }, [store]);
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(''), 9000);
    return () => clearTimeout(timer);
  }, [error]);
  useEffect(() => { setHits(null); }, [view, query]);
  const commitRoute = (next: Location, historyMode: 'push' | 'replace' | 'none') => {
    setRoute(next);
    const state = { brain: historyOwner, route: next };
    if (historyMode === 'push') history.pushState(state, '');
    else if (historyMode === 'replace') history.replaceState(state, '');
  };
  const leave = async (action: () => void | Promise<void>) => {
    if (changing.current) return false;
    changing.current = true;
    try { if (guard.current && !await guard.current.flush()) return false; await action(); return true; }
    finally { changing.current = false; }
  };
  const move = (next: Location, mode: 'push' | 'replace' | 'none' = 'push') => leave(() => {
    commitRoute(next, mode);
    if (next.section !== 'notes' || !next.id) return;
    store.sync();
    if (!items.some(item => item.id === next.id) && navigator.onLine) void store.lookup(next.id).catch(error => setError(message(error, 'Не удалось открыть заметку.')));
  });
  useEffect(() => { history.replaceState({ brain: historyOwner, route: { section: 'notes' } }, ''); }, [historyOwner]);
  useEffect(() => {
    const pop = (event: PopStateEvent) => {
      if (event.state?.brain !== historyOwner) return;
      void move(event.state.route, 'none').then(ok => { if (!ok) history.pushState({ brain: historyOwner, route }, ''); });
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  });
  const go = (next: Section) => { if (next !== section || route.id) void move({ section: next }); };
  const open = (id: string) => { if (selected !== id) void move({ section: 'notes', id }); };
  const linkedRoute = (target: Location) => route.origin?.section === target.section && route.origin?.id === target.id ? route.origin : { ...target, origin: route };
  const openLinkedNote = (id: string) => {
    if (items.some(item => item.id === id && item.note && item.op?.kind !== 'delete')) void move(linkedRoute({ section: 'notes', id }));
    else setError('Связанная заметка недоступна на устройстве.');
  };
  const back = () => { void move(route.origin ?? { section }, 'replace'); };
  const create = () => leave(async () => {
    const id = crypto.randomUUID();
    try {
      await store.stash(id, writeOf(), crypto.randomUUID());
      setView('all'); setQuery(''); commitRoute({ section: 'notes', id }, 'push');
    } catch { setError('Не удалось создать черновик на устройстве.'); }
  });
  const taskActions = {
    entries: tasks, selected: taskId,
    edit: (id: string) => { if (taskId !== id) void move(section === 'notes' ? linkedRoute({ section: 'tasks', id }) : { section: 'tasks', id }); },
    create: (noteId?: string) => {
      void leave(() => {
        const seed = newTask(noteId);
        if (!noteId) { setTaskQuery(''); setTaskFilter('active'); }
        commitRoute({ section: 'tasks', id: seed.task.id, seed, origin: noteId ? route : undefined }, 'push');
      });
    },
    toggle: (entry: TaskEntry) => {
      if (taskId === entry.task.id && guard.current) { guard.current.toggle(); return; }
      void store.toggleTask(entry)
        .then(ok => { if (!ok) setError('Задача изменилась. Повторите действие.'); })
        .catch(() => setError('Не удалось сохранить изменение задачи.'));
    },
  };
  const createHere = () => section === 'tasks' ? taskActions.create() : void create();
  const serverSearch = async () => {
    if (!query.trim() || network === 'offline' || view === 'private') return;
    setSearching(true);
    const requested = query;
    try {
      const result = await store.api.search({ query: query.trim(), filters: { favorite: view === 'favorite' || undefined, archived: view === 'archived' || undefined }, limit: 20 });
      if (document.querySelector<HTMLInputElement>('#search-notes')?.value === requested) setHits(result);
    } catch (error) { setError(message(error, 'Смысловой поиск сейчас недоступен. Поиск по устройству продолжает работать.')); }
    finally { setSearching(false); }
  };
  const visible = items.filter(item => {
    const note = bodyOf(item);
    if (view === 'archived' ? !note.archived : note.archived) return false;
    if (view === 'favorite' && !note.favorite || view === 'private' && !note.privateNote) return false;
    return !query.trim() || [note.title, note.text, note.tags.join(' '), note.category, ...tasks.filter(e => e.task.noteId === item.id).map(e => e.task.title)].some(x => x?.toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru')));
  });
  const item = selected ? items.find(entry => entry.id === selected) : undefined;
  const activeTask = taskId ? tasks.find(entry => entry.task.id === taskId) ?? route.seed ?? { task: { ...newTask().task, id: taskId } } : undefined;
  const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || /Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1;
  const switchView = (value: View) => { setView(value); if (selected) void move({ section: 'notes' }, 'replace'); };
  const logout = () => leave(async () => { try { await localIdle(); onLogout(); } catch { setError('Не удалось записать последние правки. Оставьте страницу открытой и повторите сохранение.'); } });
  return <div className="app-shell">
    <aside className="rail">{brand}<div className="rail-new"><button className="primary" onClick={createHere}><Icon name="plus"/> {section === 'tasks' ? 'Новая задача' : 'Новая заметка'}</button></div><div className="eyebrow rail-caption">ПРОСТРАНСТВО</div><nav aria-label="Основная навигация">{sections.map(([key, title]) => <button key={key} className={section === key ? 'active' : ''} aria-current={section === key ? 'page' : undefined} onClick={() => go(key)}><Icon name={key}/>{title}</button>)}</nav><div className="rail-bottom"><div className="account"><span className="avatar">{identity.email[0]?.toUpperCase() ?? 'S'}</span><div><strong>Личный аккаунт</strong><small title={identity.email}>{identity.email}</small></div></div><button className="text-button" onClick={toggleTheme}><Icon name={theme === 'dark' ? 'sun' : 'moon'}/>{theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}</button><button className="text-button" onClick={() => void logout()}><Icon name="logout"/> Выйти</button></div></aside>
    <div className="workspace">
      <header className="mobile-top">{brand}<button className="icon-button" onClick={toggleTheme} title="Сменить тему" aria-label="Сменить тему"><Icon name={theme === 'dark' ? 'sun' : 'moon'}/></button><button className="icon-button" onClick={() => void logout()} title="Выйти" aria-label="Выйти"><Icon name="logout"/></button></header>
      <div className="app-bar"><div className="breadcrumb">ПРОСТРАНСТВО <span>/</span> {sections.find(([key]) => key === section)?.[1]}</div><div className="app-tools"><button className={`text-button${network === 'error' ? '' : ' network-short'}`} onClick={() => store.sync()} title="Синхронизировать"><span className={`dot ${network}`}/>{network === 'offline' ? 'Без сети' : network === 'error' ? 'Ошибка синхронизации' : network === 'online' ? 'В сети' : 'Подключение'}</button>{!pwa.installed && <button className="text-button install-button" onClick={() => pwa.canInstall ? void pwa.install().catch(() => setShowInstall(true)) : setShowInstall(!showInstall)}>Установить</button>}</div></div>
      {showInstall && <div className="banner"><span>{isApple ? 'В Safari: «Поделиться» → «На экран Домой» → «Добавить».' : 'Откройте приложение в поддерживаемом браузере и выберите установку в меню.'}</span><button className="text-button" onClick={() => setShowInstall(false)}>Закрыть</button></div>}
      {pwa.waiting && <div className="banner"><span>Доступна новая версия. Черновики и очередь сохранятся на устройстве.</span><button className="primary" onClick={() => void leave(() => pwa.update().catch(() => setError('Не обновлено: последние изменения ещё не записаны.')))}>Обновить</button></div>}
      {error && <div className="banner error" role="alert"><span>{error}</span><button className="text-button" aria-label="Закрыть сообщение" onClick={() => setError('')}>×</button></div>}
      {section === 'notes' ? <Library editing={Boolean(selected)}>
        <section className="browse"><div className="heading"><div className="eyebrow">БИБЛИОТЕКА</div><div className="browse-title"><h1>Заметки</h1><button className="primary icon-button mobile-only" onClick={() => void create()} aria-label="Новая заметка"><Icon name="plus"/></button></div><p>Ваши мысли в одном месте</p></div><div className="browse-tools"><SearchBox id="search-notes" label="Поиск по заметкам" value={query} onChange={setQuery}/><nav className="views" aria-label="Категории заметок">{views.map(([key,label,icon]) => <button key={key} aria-pressed={view === key} onClick={() => switchView(key)}><Icon name={icon}/>{label}</button>)}</nav></div>
        <div className="browse-scroll">{!loaded ? <div className="empty">Загрузка…</div> : <NoteList items={visible} selected={selected} open={open} onNew={() => void create()} sending={sending}/>}{query.trim() && view !== 'private' && <div className="semantic"><button onClick={() => void serverSearch()} disabled={searching || network === 'offline'}><Icon name="spark"/>{searching ? 'Ищем…' : 'Смысловой поиск'}</button>{hits && (hits.length ? hits.map(hit => <button className="hit" key={hit.id} onClick={() => open(hit.id)}><strong>{hit.title}</strong><span>{hit.excerpt}</span></button>) : <p className="muted">Нет результатов</p>)}</div>}</div></section>
        {item ? <Editor key={item.id} item={item} store={store} sending={sending} open={open} onBack={back} onError={setError} network={network} linked={route.origin?.section === 'tasks'}><LinkedTasks item={item} actions={taskActions}/></Editor> : <div className="empty editor-empty"><div className="emblem"><Icon name="notes"/></div><h2>{selected ? 'Заметка недоступна на устройстве' : 'Выберите заметку'}</h2><p>{selected ? 'Подключитесь к сети или вернитесь к списку.' : 'Или создайте новую, чтобы записать мысль.'}</p><button className="primary" onClick={() => selected ? back() : void create()}><Icon name={selected ? 'back' : 'plus'}/>{selected ? 'К списку' : 'Новая заметка'}</button></div>}
      </Library> : section === 'tasks' ? <Library editing={Boolean(taskId)}>
        <TaskBrowse actions={taskActions} loaded={tasksLoaded} filter={taskFilter} setFilter={setTaskFilter} query={taskQuery} setQuery={setTaskQuery}/>
        {activeTask ? <TaskEditor key={taskId} entry={activeTask} store={store} items={items} guard={guard} initiallyNew={Boolean(route.seed)} linked={route.origin?.section === 'notes'} onBack={back} openNote={openLinkedNote}
          onResolved={id => commitRoute(id ? { ...route, id, seed: undefined } : route.origin ?? { section: 'tasks' }, 'replace')}/> : <div className="empty editor-empty"><div className="emblem"><Icon name="tasks"/></div><h2>Выберите задачу</h2><p>Или создайте новую, чтобы запланировать дело.</p></div>}
      </Library> : null}
      <main className="workspace-screen" hidden={section !== 'chat' || classicChat}>
        <AgentChat store={store} open={open} network={network} visible={section === 'chat' && !classicChat}
          showClassic={() => { setClassicOpened(true); setClassicChat(true); }}
          labelNote={id => { const entry = items.find(note => note.id === id); return entry ? titleOf(bodyOf(entry)) : id; }}/>
      </main>
      {classicOpened && <main className="workspace-screen" hidden={section !== 'chat' || !classicChat}>
        <Chat store={store} open={open} network={network} showAgent={() => setClassicChat(false)}/>
      </main>}
    </div>
    <nav className={`bottom-nav${section === 'tasks' ? ' without-create' : ''}`} aria-label="Навигация телефона">{sections.map(([key, label]) => <button key={key} aria-current={section === key ? 'page' : undefined} onClick={() => go(key)}><Icon name={key}/>{label}</button>)}{section !== 'tasks' && <button onClick={createHere}><Icon name="plus"/>Создать</button>}</nav>
    <div className="sr-only" aria-live="polite">{item ? titleOf(bodyOf(item)) : activeTask && taskTitle(activeTask)}</div>
  </div>;
}

function App() {
  const [identity, setIdentity] = useState<Identity | null | undefined>(undefined);
  const [theme, setTheme] = useState(() => localStorage.getItem('second-brain:theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  useEffect(() => {
    let mounted = true;
    const unwatch = watchAuth(() => { if (mounted) setIdentity(null); });
    void restore().then(account => { if (mounted) setIdentity(account); }).catch(() => { if (mounted) setIdentity(null); });
    return () => { mounted = false; unwatch(); };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'dark' ? '#121614' : '#f1f3ea');
    localStorage.setItem('second-brain:theme', theme);
  }, [theme]);
  if (identity === undefined) return <main className="empty startup">{brand}<p role="status">Открываем библиотеку…</p></main>;
  return identity ? <Workspace key={identity.userId} identity={identity} theme={theme} toggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')} onLogout={() => { signOut(); setIdentity(null); }}/> : <Login onLogin={setIdentity}/>;
}
createRoot(document.getElementById('root')!).render(<App/>);
