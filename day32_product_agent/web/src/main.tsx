import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { liveQuery } from 'dexie';
import type { Hit } from '../../contract/generated/ts/api';
import { message, restore, signIn, signOut, watchAuth, type Identity } from './api';
import { AgentChat } from './agent-chat';
import { Chat } from './chat';
import { Store, localIdle, taskWrite, type TaskEntry, writeOf } from './data';
import { Icon, type IconName } from './icons';
import { Editor, NoteList, bodyOf, titleOf, type Entry } from './library';
import { usePwa } from './pwa';
import './styles.css';
import { Tasks, TaskDialog, LinkedTasks, newTask } from './tasks';

const brand = <div className="brand"><img src="/icon.svg" alt=""/><span>Second Brain</span></div>;
type Section = 'notes' | 'tasks' | 'chat';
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
  const [section, setSection] = useState<Section>('notes');
  const [classicChat, setClassicChat] = useState(false);
  const [classicOpened, setClassicOpened] = useState(false);
  const [view, setView] = useState<View>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState('');
  const [searching, setSearching] = useState(false);
  const [showInstall, setShowInstall] = useState(false);
  const [tasks, setTasks] = useState<TaskEntry[]>([]);
  const [editingTask, setEditingTask] = useState<TaskEntry | null>(null);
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
    const taskObserver = liveQuery(() => store.taskEntries()).subscribe({ next: setTasks, error: () => setError('Не удалось загрузить задачи.') });
    const stop = store.observe();
    return () => { observer.unsubscribe(); taskObserver.unsubscribe(); store.onSending = undefined; store.onNetwork = undefined; stop(); };
  }, [store]);
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(''), 9000);
    return () => clearTimeout(timer);
  }, [error]);
  useEffect(() => { setHits(null); }, [view, query]);
  const go = (next: Section) => { setSection(next); if (next === 'notes') setSelected(null); };
  const open = (id: string) => {
    setSection('notes'); setSelected(id); store.sync();
    if (!items.some(item => item.id === id) && navigator.onLine) void store.lookup(id).catch(error => setError(message(error, 'Не удалось открыть заметку.')));
  };
  const create = async () => {
    const id = crypto.randomUUID();
    try {
      await store.stash(id, writeOf(), crypto.randomUUID());
      setView('all'); setQuery(''); setSection('notes'); setSelected(id);
    } catch { setError('Не удалось создать черновик на устройстве.'); }
  };
  const taskActions = {
    entries: tasks, edit: setEditingTask,
    toggle: (entry: TaskEntry) => {
      void store.saveTask(entry, { ...taskWrite(entry.task), done: !entry.task.done })
        .then(ok => { if (!ok) setError('Задача изменилась. Повторите действие.'); })
        .catch(() => setError('Не удалось сохранить изменение задачи.'));
    },
  };
  const createHere = () => section === 'tasks' ? setEditingTask(newTask()) : void create();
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
  const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || /Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1;
  const switchView = (value: View) => { setView(value); setSelected(null); };
  const logout = async () => { try { await localIdle(); onLogout(); } catch { setError('Не удалось записать последние правки. Оставьте страницу открытой и повторите сохранение.'); } };
  return <div className="app-shell">
    <aside className="rail">{brand}<div className="rail-new"><button className="primary" onClick={createHere}><Icon name="plus"/> {section === 'tasks' ? 'Новая задача' : 'Новая заметка'}</button></div><div className="eyebrow rail-caption">ПРОСТРАНСТВО</div><nav aria-label="Основная навигация">{sections.map(([key, title]) => <button key={key} className={section === key ? 'active' : ''} aria-current={section === key ? 'page' : undefined} onClick={() => go(key)}><Icon name={key}/>{title}</button>)}</nav><div className="rail-bottom"><div className="account"><span className="avatar">{identity.email[0]?.toUpperCase() ?? 'S'}</span><div><strong>Личный аккаунт</strong><small title={identity.email}>{identity.email}</small></div></div><button className="text-button" onClick={toggleTheme}><Icon name={theme === 'dark' ? 'sun' : 'moon'}/>{theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}</button><button className="text-button" onClick={() => void logout()}><Icon name="logout"/> Выйти</button></div></aside>
    <div className="workspace">
      <header className="mobile-top">{brand}<button className="icon-button" onClick={toggleTheme} title="Сменить тему" aria-label="Сменить тему"><Icon name={theme === 'dark' ? 'sun' : 'moon'}/></button><button className="icon-button" onClick={() => void logout()} title="Выйти" aria-label="Выйти"><Icon name="logout"/></button></header>
      <div className="app-bar"><div className="breadcrumb">ПРОСТРАНСТВО <span>/</span> {sections.find(([key]) => key === section)?.[1]}</div><div className="app-tools"><button className={`text-button${network === 'error' ? '' : ' network-short'}`} onClick={() => store.sync()} title="Синхронизировать"><span className={`dot ${network}`}/>{network === 'offline' ? 'Без сети' : network === 'error' ? 'Ошибка синхронизации' : network === 'online' ? 'В сети' : 'Подключение'}</button>{!pwa.installed && <button className="text-button install-button" onClick={() => pwa.canInstall ? void pwa.install().catch(() => setShowInstall(true)) : setShowInstall(!showInstall)}>Установить</button>}</div></div>
      {showInstall && <div className="banner"><span>{isApple ? 'В Safari: «Поделиться» → «На экран Домой» → «Добавить».' : 'Откройте приложение в поддерживаемом браузере и выберите установку в меню.'}</span><button className="text-button" onClick={() => setShowInstall(false)}>Закрыть</button></div>}
      {pwa.waiting && <div className="banner"><span>Доступна новая версия. Черновики и очередь сохранятся на устройстве.</span><button className="primary" onClick={() => void pwa.update().catch(() => setError('Не обновлено: последние изменения ещё не записаны.'))}>Обновить</button></div>}
      {error && <div className="banner error" role="alert"><span>{error}</span><button className="text-button" aria-label="Закрыть сообщение" onClick={() => setError('')}>×</button></div>}
      {section === 'notes' ? <main className={`library ${selected ? 'editing' : ''}`}>
        <section className="browse"><div className="heading"><div className="eyebrow">БИБЛИОТЕКА</div><div className="browse-title"><h1>Заметки</h1><button className="primary icon-button mobile-only" onClick={() => void create()} aria-label="Новая заметка"><Icon name="plus"/></button></div><p>Ваши мысли в одном месте</p></div><div className="browse-tools"><div className="search-box"><Icon name="search"/><input id="search-notes" type="search" aria-label="Поиск по заметкам" value={query} onChange={event => setQuery(event.target.value)} placeholder="Поиск по заметкам"/></div><nav className="views" aria-label="Категории заметок">{views.map(([key,label,icon]) => <button key={key} aria-pressed={view === key} onClick={() => switchView(key)}><Icon name={icon}/>{label}</button>)}</nav></div>
        <div className="browse-scroll">{!loaded ? <div className="empty">Загрузка…</div> : <NoteList items={visible} selected={selected} open={open} onNew={() => void create()} sending={sending}/>}{query.trim() && view !== 'private' && <div className="semantic"><button onClick={() => void serverSearch()} disabled={searching || network === 'offline'}><Icon name="spark"/>{searching ? 'Ищем…' : 'Смысловой поиск'}</button>{hits && (hits.length ? hits.map(hit => <button className="hit" key={hit.id} onClick={() => open(hit.id)}><strong>{hit.title}</strong><span>{hit.excerpt}</span></button>) : <p className="muted">Нет результатов</p>)}</div>}</div></section>
        {item ? <Editor key={item.id} item={item} store={store} sending={sending} open={open} onBack={() => setSelected(null)} onError={setError} network={network}><LinkedTasks item={item} actions={taskActions}/></Editor> : <div className="empty editor-empty"><div className="emblem"><Icon name="notes"/></div><h2>{selected ? 'Заметка недоступна на устройстве' : 'Выберите заметку'}</h2><p>{selected ? 'Подключитесь к сети или вернитесь к списку.' : 'Или создайте новую, чтобы записать мысль.'}</p><button className="primary" onClick={() => selected ? setSelected(null) : void create()}><Icon name={selected ? 'back' : 'plus'}/>{selected ? 'К списку' : 'Новая заметка'}</button></div>}
      </main> : section === 'tasks' ? <main className="workspace-screen"><Tasks items={items} open={open} actions={taskActions}/></main> : null}
      <main className="workspace-screen" hidden={section !== 'chat' || classicChat}>
        <AgentChat store={store} open={open} network={network} visible={section === 'chat' && !classicChat}
          showClassic={() => { setClassicOpened(true); setClassicChat(true); }}
          labelNote={id => { const entry = items.find(note => note.id === id); return entry ? titleOf(bodyOf(entry)) : id; }}/>
      </main>
      {classicOpened && <main className="workspace-screen" hidden={section !== 'chat' || !classicChat}>
        <Chat store={store} open={open} network={network} showAgent={() => setClassicChat(false)}/>
      </main>}
    </div>
    {editingTask && <TaskDialog store={store} entry={editingTask} items={items} close={() => setEditingTask(null)}/>}
    <nav className="bottom-nav" aria-label="Навигация телефона">{sections.map(([key, label]) => <button key={key} aria-current={section === key ? 'page' : undefined} onClick={() => go(key)}><Icon name={key}/>{label}</button>)}<button onClick={createHere}><Icon name="plus"/>Создать</button></nav>
    <div className="sr-only" aria-live="polite">{item && titleOf(bodyOf(item))}</div>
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
