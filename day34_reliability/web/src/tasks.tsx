import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { TaskPriority, TaskWrite } from '../../contract/generated/ts/api';
import { type TaskDraft, type TaskEntry, taskWrite, Store } from './data';
import { Icon } from './icons';
import { type Entry, bodyOf, titleOf, SearchBox, EditorTop } from './library';
import { localDay, sameTask, validTask, validTaskDate } from './task-model';
import { SearchResults, useHybridSearch } from './search';
import './tasks.css';

const priorities: Record<TaskPriority,string> = { LOW: 'Низкий', NORMAL: 'Обычный', HIGH: 'Высокий' };
const filters = [['active', 'Активные'], ['today', 'Сегодня'], ['late', 'Просроченные'], ['done', 'Выполненные']] as const;
export type TaskFilter = typeof filters[number][0];
export const newTask = (noteId?: string): TaskEntry => ({ task: {
  id: crypto.randomUUID(), title: '', version: 0, priority: 'NORMAL', done: false, noteId, updatedAt: new Date().toISOString(),
} });
export const taskTitle = (entry: TaskEntry) => entry.task.title.trim() || 'Черновик без названия';
export interface TaskActions {
  entries: TaskEntry[];
  selected?: string;
  edit(id: string): void;
  create(noteId?: string): void;
  toggle(entry: TaskEntry): void;
}
function useToday() {
  const [day, setDay] = useState(localDay);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      const now = new Date(), midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      setDay(localDay(now));
      timer = setTimeout(update, midnight.getTime() - now.getTime() + 10);
    };
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('pageshow', update);
    window.addEventListener('focus', update);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', update); window.removeEventListener('pageshow', update); window.removeEventListener('focus', update); };
  }, []);
  return day;
}
function Due({ due, done, today }: { due?: string | null; done: boolean; today: string }) {
  if (!due) return null;
  if (!validTaskDate(due)) return <span className="danger">Неверный срок</span>;
  const [year, month, day] = due.split('-');
  const overdue = !done && due < today;
  return <time dateTime={due} className={overdue ? 'danger' : undefined}>{overdue ? 'Просрочено · ' : !done && due === today ? 'Сегодня · ' : ''}{day}.{month}.{year}</time>;
}
function TaskLabel({ entry }: { entry: TaskEntry }) {
  if (entry.error) return <span className="status bad" role="status">{entry.error === 409 ? 'Конфликт версий' : 'Не отправлено'}</span>;
  if (entry.draft) return <span className="status" role="status">Черновик на устройстве</span>;
  if (entry.pending) return <span className="status" role="status">На устройстве · ждёт синхронизации</span>;
  return <span className="status saved" role="status">Сохранено</span>;
}
function TaskRow({ entry, actions, today }: { entry: TaskEntry; actions: TaskActions; today: string }) {
  const { task } = entry, title = taskTitle(entry), selected = task.id === actions.selected;
  return <div className={`task-row-layout${selected ? ' selected' : ''}`}>
    <label className="check task-row-check"><input type="checkbox" aria-label={title} checked={task.done} disabled={Boolean(entry.error || entry.draft && !selected)} onChange={() => actions.toggle(entry)}/></label>
    <button type="button" className={`note-row task-row-open${selected ? ' selected' : ''}`} aria-current={selected ? 'true' : undefined} onClick={() => actions.edit(task.id)} aria-label={`Изменить задачу: ${title}`}>
      <span className="row-title"><strong className={task.done ? 'completed' : ''}>{title}</strong></span>
      {task.description && <span className="preview">{task.description}</span>}
      <span className="row-meta"><span className={task.priority === 'HIGH' ? 'danger' : ''}>{priorities[task.priority]} приоритет</span><Due due={task.dueDate} done={task.done} today={today}/></span>
      {(entry.pending || entry.draft || entry.error) && <TaskLabel entry={entry}/>}
    </button>
  </div>;
}
export function LinkedTasks({ item, actions }: { item: Entry; actions: TaskActions }) {
  const today = useToday();
  return <section className="editor-card"><h2><Icon name="tasks"/> Задачи</h2>
    {actions.entries.filter(e => e.task.noteId === item.id).map(entry => <TaskRow key={entry.task.id} entry={entry} actions={actions} today={today}/>)}
    <button type="button" disabled={!item.note || item.op?.kind === 'delete'} onClick={() => actions.create(item.id)}><Icon name="plus"/> Создать задачу</button>
    {!item.note && <small>Сначала сохраните заметку и дождитесь синхронизации.</small>}
  </section>;
}
export function TaskBrowse({ actions, loaded, query, filter, setQuery, setFilter, api, online, items }: {
  api: Store['api']; online: boolean; items: Entry[];
  actions: TaskActions; loaded: boolean; query: string; filter: TaskFilter; setQuery(value: string): void; setFilter(value: TaskFilter): void;
}) {
  const today = useToday();
  const matches = ({ task }: TaskEntry) => {
    if (filter === 'done') return task.done;
    if (task.done) return false;
    if (filter === 'active') return true;
    return !!task.dueDate && validTaskDate(task.dueDate) && (filter === 'today' ? task.dueDate === today : task.dueDate < today);
  };
  const publicNotes = new Set(items.filter(item => item.note && !item.note.privateNote && !bodyOf(item).privateNote && item.op?.kind !== 'delete').map(item => item.id));
  const parentTags = new Map(items.filter(item => item.op?.kind !== 'delete' && !bodyOf(item).archived)
    .map(item => [item.id, bodyOf(item).tags] as const));
  const search = useHybridSearch(api, online, { query, scope: 'tasks', filter, today }, actions.entries.filter(matches),
    ({ task, pending, draft }) => ({ id: task.id, title: task.title,
      content: [task.description, ...(task.noteId ? parentTags.get(task.noteId) ?? [] : [])],
      localOnly: !!(pending || draft || task.noteId && !publicNotes.has(task.noteId)) }));
  const { visible } = search;
  const errors = query.trim() ? [] : actions.entries.filter(entry => entry.error && !matches(entry));
  return <section className="browse"><div className="heading"><div className="eyebrow">ПЛАНИРОВАНИЕ</div>
    <div className="browse-title"><h1>Задачи</h1><button className="primary mobile-only" onClick={() => actions.create()}><Icon name="plus"/> Новая задача</button></div><p>Личные задачи и задачи из заметок</p></div>
    <div className="browse-tools"><SearchBox label="Поиск по задачам" value={query} onChange={setQuery}/><nav className="views" aria-label="Фильтры задач">
      {filters.map(([value, name]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{name}</button>)}
    </nav></div>
    <div className="browse-scroll">
      {!loaded ? <div className="empty" role="status">Загрузка…</div> : <SearchResults search={search}>{visible.length ? <div className="note-list">{visible.map(entry => <TaskRow key={entry.task.id} entry={entry} actions={actions} today={today}/>)}</div> :
        <div className="empty list-empty"><Icon name="tasks"/><p>{!actions.entries.length ? 'Здесь пока нет задач' : 'В этом списке пока нет задач'}</p></div>}</SearchResults>}
      {!!errors.length && <section className="task-errors" aria-label="Задачи с ошибками"><h2>Требуют внимания</h2><div className="note-list">{errors.map(entry => <TaskRow key={entry.task.id} entry={entry} actions={actions} today={today}/>)}</div></section>}
    </div>
  </section>;
}

export interface TaskGuard { flush(): Promise<boolean>; toggle(): void; }
export function TaskEditor({ entry, store, items, initiallyNew, linked, openNote, onBack, onResolved, guard }: {
  entry: TaskEntry; store: Store; items: Entry[]; initiallyNew: boolean; linked: boolean; openNote(id: string): void; onBack(): void;
  onResolved(id: string | null): void; guard: Ref<TaskGuard>;
}) {
  const id = entry.task.id;
  const [buffer, setBuffer] = useState<{ body: TaskWrite; revision: string }>();
  const [writing, setWriting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const current = useRef<{ body: TaskWrite; revision: string; source: TaskEntry }>(undefined);
  const writes = useRef<Promise<TaskDraft>>(undefined);
  const failure = useRef(false);
  const doneWriting = useRef(true);
  const hadInput = useRef(false);
  const hadEntity = useRef(false);
  const titleField = useRef<HTMLInputElement>(null);
  const [typedTitle, setTypedTitle] = useState<string>();
  const editor = useRef<HTMLElement>(null);
  const body = buffer?.body ?? taskWrite(entry.task);
  // Autosave trims the persisted title. Keep spaces while typing, but let a changed title through.
  const title = typedTitle !== undefined && typedTitle.trim() === body.title.trim() ? typedTitle : body.title;
  const notes = items.filter(item => item.note && item.op?.kind !== 'delete');
  const linkedNote = notes.find(item => item.id === body.noteId);
  const today = useToday();
  const localFailure = () => { failure.current = true; setFailed(true); };
  const flush = async (retry = false, revision?: string): Promise<boolean> => {
    if (!revision) clearTimeout(timer.current);
    if (failure.current && !retry) return false;
    let pending: typeof writes.current;
    try {
      do {
        pending = writes.current;
        await pending;
        await store.flushTask(id, revision);
      } while (!revision && pending !== writes.current);
      if (!revision || revision === current.current?.revision) { failure.current = false; setFailed(false); }
      return true;
    } catch { if (pending === writes.current) localFailure(); return false; }
  };
  useEffect(() => {
    if (initiallyNew) titleField.current?.focus();
    else editor.current?.focus();
    const warn = (event: BeforeUnloadEvent) => {
      if (!doneWriting.current || failure.current) { event.preventDefault(); event.returnValue = ''; }
    };
    const hide = () => { if (document.hidden && hadInput.current) void flush(false, current.current?.revision); };
    window.addEventListener('beforeunload', warn); document.addEventListener('visibilitychange', hide);
    return () => { clearTimeout(timer.current); window.removeEventListener('beforeunload', warn); document.removeEventListener('visibilitychange', hide); };
  }, [id]);
  useEffect(() => {
    if (buffer && !writing && !failed && (entry.draft?.revision === buffer.revision || sameTask(buffer.body, taskWrite(entry.task)))) setBuffer(undefined);
  }, [buffer, entry, writing, failed]);
  const stage = (next: NonNullable<typeof current.current>, previous?: Promise<TaskDraft>) => {
    const work = (async () => store.stashTask(next.source, next.body, next.revision, await previous?.catch(() => undefined)))();
    writes.current = work;
    void work.then(() => {
      if (writes.current === work) { failure.current = false; setFailed(false); }
    }, () => { if (writes.current === work) localFailure(); }).finally(() => {
      if (writes.current === work) { doneWriting.current = true; setWriting(false); }
    });
  };
  const patch = (change: Partial<TaskWrite>) => {
    if (busy) return;
    hadInput.current = true;
    const next = { body: { ...body, ...change }, revision: crypto.randomUUID(), source: entry };
    current.current = next; setBuffer(next); doneWriting.current = false; setWriting(true); setActionError('');
    stage(next, buffer ? writes.current : undefined);
    clearTimeout(timer.current); timer.current = setTimeout(() => { void flush(false, next.revision); }, 500);
  };
  useImperativeHandle(guard, () => ({ flush: () => flush(), toggle: () => patch({ done: !body.done }) }));
  const retry = async () => {
    if (current.current && failure.current && !(await writes.current?.catch(() => undefined))) {
      doneWriting.current = false; setWriting(true); stage(current.current);
    }
    await flush(true);
  };
  const act = async (action: 'delete' | 'discard' | 'retry' | 'retry-delete') => {
    if (busy || ((action === 'delete' || action === 'retry-delete') && !confirm('Удалить задачу?')) || (action === 'discard' && !confirm('Отказаться от локальных правок задачи?'))) return;
    setBusy(true); setActionError('');
    try {
      if (!await flush()) return;
      const latest = (await store.taskEntries()).find(candidate => candidate.task.id === id);
      if (action === 'delete') {
        if (latest && !await store.deleteTask(latest)) { setActionError('Задача изменилась. Проверьте изменения и повторите.'); return; }
        onResolved(null);
      } else {
        if (!latest || latest.server?.version !== entry.server?.version) { setActionError('Серверная версия изменилась. Проверьте её и повторите.'); return; }
        const result = await store.resolveTask(latest, action);
        if (!result) { setActionError('Задача изменилась. Проверьте изменения и повторите.'); return; }
        writes.current = undefined; current.current = undefined; setBuffer(undefined);
        if (result.id !== id) onResolved(result.id);
      }
    } catch { setActionError('Не удалось записать изменение. Повторите действие.'); }
    finally { setBusy(false); }
  };
  if (entry.server || entry.draft || entry.pending) hadEntity.current = true;
  const unavailable = (!initiallyNew || hadEntity.current) && !entry.server && !entry.draft && !entry.pending && !buffer;
  const label = (initiallyNew && !entry.draft && !entry.pending && !entry.server) ? 'Новая задача' : 'Карточка задачи';
  const awaitingSnapshot = buffer && entry.draft?.revision !== buffer.revision && !sameTask(buffer.body, taskWrite(entry.task));
  return <article className="editor task-editor" ref={editor} tabIndex={-1} aria-label={label}>
    <EditorTop onBack={onBack} alwaysBack backLabel={linked ? 'К заметке' : 'К списку'}>
      {failed ? <span className="status bad" role="status">Не удалось записать</span> : writing ? <span className="status" role="status">Записывается на устройство…</span> : entry.error ? <TaskLabel entry={entry}/> : awaitingSnapshot ? <span className="status" role="status">Черновик на устройстве</span> : unavailable ? null : initiallyNew && !entry.draft && !entry.pending && !entry.server ? <span className="status" role="status">Новая задача</span> : <TaskLabel entry={entry}/>}
    </EditorTop>
    <div className="editor-scroll"><form className="note-form" onSubmit={event => { event.preventDefault(); void flush(); }}>
      {unavailable ? <p>Задача недоступна на устройстве.</p> : <>
        <input ref={titleField} className="note-title" aria-label="Название задачи" maxLength={2000} value={title} disabled={busy}
          onChange={event => { setTypedTitle(event.target.value); patch({ title: event.target.value }); }}
          onBlur={() => setTypedTitle(undefined)} placeholder="Что нужно сделать?"/>
        {!body.title.trim() && (entry.draft || hadInput.current) && <p className="muted">Укажите название для синхронизации.</p>}
        <label className="entry-text"><span>Описание <small>{(body.description?.length ?? 0).toLocaleString('ru-RU')} / 10 000</small></span><textarea rows={5} aria-label="Описание" maxLength={10000} value={body.description ?? ''} disabled={busy} placeholder="Добавьте детали задачи…" onChange={event => patch({ description: event.target.value || null })}/></label>
        <div className="meta-fields">
          <label>Срок выполнения<input placeholder="ГГГГ-ММ-ДД" value={body.dueDate ?? ''} disabled={busy} autoComplete="off" maxLength={16} aria-invalid={Boolean(body.dueDate && !validTaskDate(body.dueDate))} aria-describedby={body.dueDate ? 'task-date-info' : undefined} onChange={event => patch({ dueDate: event.target.value || null })}/></label>
          <label>Приоритет<select value={body.priority} disabled={busy} onChange={event => patch({ priority: event.target.value as TaskPriority })}>{Object.entries(priorities).map(([v, name]) => <option key={v} value={v}>{name}</option>)}</select></label>
        </div>
        {body.dueDate && <p id="task-date-info"><Due due={body.dueDate} done={body.done} today={today}/>{!validTaskDate(body.dueDate) && ' · Укажите реальную дату в формате ГГГГ-ММ-ДД.'}</p>}
        <label className="check"><input type="checkbox" checked={body.done} disabled={busy} onChange={event => patch({ done: event.target.checked })}/> Выполнено</label>
        <section className="editor-card"><h2><Icon name="link"/> Связь с заметкой</h2>
          <label>Связанная заметка<select value={body.noteId ?? ''} disabled={busy} onChange={event => patch({ noteId: event.target.value || null })}>
            <option value="">Без заметки</option>
            {body.noteId && !linkedNote && <option value={body.noteId}>Заметка недоступна</option>}
            {notes.map(item => <option key={item.id} value={item.id}>{titleOf(bodyOf(item))}</option>)}
          </select></label>
          {linkedNote ? <button type="button" className="text-button" disabled={busy} onClick={() => openNote(linkedNote.id)}><Icon name="link"/> Открыть заметку: {titleOf(bodyOf(linkedNote))}</button> : body.noteId && <p>Заметка недоступна на устройстве. Связь можно убрать.</p>}
        </section>
        {entry.error && <div className="conflict" role="alert"><strong>{entry.error === 409 && entry.server ? 'На сервере другая версия' : !entry.server && body.baseVersion > 0 ? 'Задача удалена на сервере' : 'Сервер отклонил изменение'}</strong>
          <p>Локальные правки не потеряны. Проверьте поля и выберите, какую версию оставить.</p>
          {entry.server && <details><summary>Посмотреть серверную версию</summary><p className="server-text">{entry.server.title}{entry.server.description && `\n${entry.server.description}`}</p><p>{entry.server.done ? 'Выполнено' : 'Не выполнено'} · {priorities[entry.server.priority]} приоритет</p><Due due={entry.server.dueDate} done={entry.server.done} today={today}/></details>}
          <div className="actions"><button type="button" disabled={busy || failed || (!entry.remove && !validTask(body))} onClick={() => void act(entry.remove && entry.server ? 'retry-delete' : 'retry')}>{entry.remove && entry.server ? 'Повторить удаление' : !entry.server && (body.baseVersion > 0 || entry.error === 404) ? 'Создать копию' : entry.error === 409 ? 'Оставить мои правки' : 'Повторить отправку'}</button>
            <button type="button" disabled={busy || failed} onClick={() => void act('discard')}>{entry.server ? 'Принять серверную версию' : 'Отказаться от локальных правок'}</button></div>
        </div>}
      </>}
      {failed && <div className="conflict" role="alert"><p>Не удалось записать задачу на устройстве. Ввод остаётся в карточке. Повторите сохранение перед выходом.</p><button type="button" onClick={() => void retry()}>Повторить запись</button></div>}
      {actionError && <p className="danger" role="alert">{actionError}</p>}
    </form></div>
    {!unavailable && !entry.error && (entry.server || entry.pending || entry.draft) && <footer className="editor-footer"><button className="text-button danger" type="button" disabled={busy || failed} onClick={() => void act('delete')}>Удалить</button></footer>}
  </article>;
}
