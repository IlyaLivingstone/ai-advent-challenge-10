import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { TaskPriority, TaskWrite } from '../../contract/generated/ts/api';
import { type TaskEntry, taskWrite, Store } from './data';
import { Icon } from './icons';
import { type Entry, bodyOf, titleOf } from './library';
import './tasks.css';

const priorities: Record<TaskPriority,string> = { LOW: 'Низкий', NORMAL: 'Обычный', HIGH: 'Высокий' };
export const newTask = (noteId?: string): TaskEntry => ({ task: {
  id: crypto.randomUUID(), title: '', version: 0, priority: 'NORMAL', done: false, noteId, updatedAt: new Date().toISOString(),
} });
export interface TaskActions {
  entries: TaskEntry[];
  edit(entry: TaskEntry): void;
  toggle(entry: TaskEntry): void;
}
function TaskRow({ entry, actions, link }: { entry: TaskEntry; actions: TaskActions; link?: { label: string; open(): void } }) {
  const { task } = entry;
  return <div className="task-row independent-task">
    <input type="checkbox" aria-label={task.title} checked={task.done} disabled={!!entry.error} onChange={() => actions.toggle(entry)}/>
    <div><button type="button" className="task-edit" onClick={() => actions.edit(entry)} aria-label={`Изменить задачу: ${task.title}`}>
      <strong className={task.done ? 'completed' : ''}>{task.title}</strong>
      {task.description && <span className="task-desc">{task.description}</span>}
      <small><span className={task.priority === 'HIGH' ? 'danger' : ''}>{priorities[task.priority]} приоритет</span>{task.dueDate && <> · <time>{task.dueDate}</time></>}</small>
      {entry.error ? <span className="danger">{entry.error === 409 ? 'Конфликт версий' : 'Не отправлено'} · Исправить</span> : entry.pending && <small>На устройстве</small>}
    </button>{link && <button type="button" className="text-button" onClick={link.open}><Icon name="link"/>{link.label}</button>}</div>
  </div>;
}
export function LinkedTasks({ item, actions }: { item: Entry; actions: TaskActions }) {
  return <section className="editor-card"><h2><Icon name="tasks"/> Задачи</h2>
    {actions.entries.filter(e => e.task.noteId === item.id).map(entry => <TaskRow key={entry.task.id} entry={entry} actions={actions}/>)}
    <button type="button" disabled={!item.note || item.op?.kind === 'delete'} onClick={() => actions.edit(newTask(item.id))}><Icon name="plus"/> Создать задачу</button>
    {!item.note && <small>Сначала сохраните заметку и дождитесь синхронизации.</small>}
  </section>;
}
export function Tasks({ items, open, actions }: { items: Entry[]; open(id: string): void; actions: TaskActions }) {
  const [showDone, setShowDone] = useState(false);
  const visible = actions.entries.filter(e => showDone || !e.task.done || e.error);
  const notes = new Map(items.map(item => [item.id, titleOf(bodyOf(item))]));
  return <section className="single-screen"><div className="heading"><div className="eyebrow">ПЛАНИРОВАНИЕ</div>
    <div className="browse-title"><h1>Задачи</h1><button className="primary icon-button" aria-label="Новая задача" onClick={() => actions.edit(newTask())}><Icon name="plus"/></button></div>
    <p>Личные задачи и задачи из заметок</p></div>
    <label className="check"><input type="checkbox" checked={showDone} onChange={event => setShowDone(event.target.checked)}/> Показать выполненные</label>
    {visible.length ? visible.map(entry => {
      const id = entry.task.noteId;
      return <TaskRow key={entry.task.id} entry={entry} actions={actions} link={id && notes.has(id) ? { label: notes.get(id)!, open: () => open(id) } : undefined}/>;
    }) : <div className="empty"><Icon name="tasks"/><p>Здесь пока нет задач</p></div>}
  </section>;
}
export function TaskDialog({ entry, store, items, close }: { entry: TaskEntry; store: Store; items: Entry[]; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [body, setBody] = useState<TaskWrite>(() => taskWrite(entry.task));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const existing = !!entry.pending || entry.task.version > 0;
  const notes = items.filter(item => item.note && item.op?.kind !== 'delete');
  useEffect(() => { const el = dialog.current!; el.showModal(); return () => el.close(); }, []);
  const save = async (action: 'save' | 'delete' | 'discard') => {
    if (busy || (action === 'delete' && !confirm('Удалить задачу?')) || (action === 'discard' && !confirm('Отбросить локальные изменения?'))) return;
    setBusy(true);
    try {
      if (action === 'discard') await store.discardTask(entry);
      else if (!await store.saveTask(entry, { ...body, title: body.title.trim() }, action === 'delete')) {
        setError('Задача изменилась. Откройте её заново.'); return;
      }
      close();
    } catch { setError('Не удалось записать изменения на устройстве.'); }
    finally { setBusy(false); }
  };
  const submit = (event: FormEvent) => { event.preventDefault(); void save('save'); };
  return <dialog className="task-dialog" ref={dialog} onCancel={close} aria-labelledby="task-heading"><form onSubmit={submit}>
    <h2 id="task-heading">{existing ? 'Изменить задачу' : 'Новая задача'}</h2>
    {entry.error && <div role="alert" className="conflict"><p>{entry.remove ? 'Удаление не выполнено.' : 'Изменения не отправлены.'} {entry.server ? `На сервере: ${entry.server.title}. При сохранении серверная версия будет заменена.` : 'При сохранении будет создана новая задача.'}</p><button type="button" onClick={() => void save('discard')}>Отбросить мои изменения</button></div>}
    <label>Название задачи<input required autoFocus maxLength={2000} value={body.title} onChange={e => setBody({ ...body, title:e.target.value })} placeholder="Что нужно сделать?"/></label>
    <label>Описание<textarea rows={3} maxLength={10000} value={body.description ?? ''} onChange={e => setBody({ ...body, description:e.target.value || null })}/></label>
    <label>Срок выполнения<input type="date" value={body.dueDate ?? ''} onChange={e => setBody({ ...body, dueDate:e.target.value || null })}/></label>
    <label>Приоритет<select value={body.priority} onChange={e => setBody({ ...body, priority:e.target.value as TaskPriority })}>{Object.entries(priorities).map(([v,label]) => <option key={v} value={v}>{label}</option>)}</select></label>
    <label>Связанная заметка<select value={body.noteId ?? ''} onChange={e => setBody({ ...body, noteId:e.target.value || null })}>
      <option value="">Без заметки</option>
      {body.noteId && !notes.some(item => item.id === body.noteId) && <option value={body.noteId}>Заметка недоступна</option>}
      {notes.map(item => <option key={item.id} value={item.id}>{titleOf(bodyOf(item))}</option>)}
    </select></label>
    <label className="check"><input type="checkbox" checked={body.done} onChange={e => setBody({ ...body, done:e.target.checked })}/> Выполнено</label>
    {error && <p role="alert" className="danger">{error}</p>}
    <div className="actions">{existing && <button type="button" className="text-button danger" disabled={busy} onClick={() => void save('delete')}>Удалить</button>}<button type="button" onClick={close}>Отмена</button><button className="primary" disabled={busy || !body.title.trim()}>Сохранить</button></div>
  </form></dialog>;
}
