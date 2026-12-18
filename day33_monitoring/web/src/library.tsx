import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Hit, Note, NoteWrite } from '../../contract/generated/ts/api';
import { type Draft, type Operation, Store, valid, writeOf } from './data';
import { Icon, type IconName } from './icons';

export const statuses = { PENDING:'В очереди ИИ', PROCESSING:'ИИ обрабатывает', READY:'Обработано ИИ', FAILED:'Ошибка ИИ', PRIVATE:'Приватная — без ИИ' };
export const tagsOf = (value: string) => [...new Set(value.split(',').map(x => x.trim()).filter(Boolean))];
export const titleOf = (item: Pick<NoteWrite, 'title' | 'text'>) => item.title?.trim() || item.text.trim().split('\n')[0]?.slice(0, 60) || 'Без названия';
export const shortDate = (date: string) => new Date(date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
export type Entry = { id: string; note?: Note; draft?: Draft; op?: Operation };
export const bodyOf = (item: Entry) => item.draft?.body ?? writeOf(item.note);
export function Library({ editing, children }: { editing: boolean; children: ReactNode }) {
  return <main className={`library ${editing ? 'editing' : ''}`}>{children}</main>;
}
export function EmptyEditor({ icon, title, hint, action, onAction, back = false }: {
  icon: IconName; title: string; hint: string; action: string; onAction(): void; back?: boolean;
}) {
  return <div className="empty editor-empty"><div className="emblem"><Icon name={icon}/></div><h2>{title}</h2><p>{hint}</p><button className="primary" onClick={onAction}><Icon name={back ? 'back' : 'plus'}/>{action}</button></div>;
}
export function SearchBox({ id, label, value, onChange }: { id?: string; label: string; value: string; onChange(value: string): void }) {
  return <div className="search-box"><Icon name="search"/><input id={id} type="search" aria-label={label} value={value} onChange={event => onChange(event.target.value)} placeholder={label}/></div>;
}
export function EditorTop({ children, onBack, backLabel = 'К списку', alwaysBack = false }: { children: ReactNode; onBack(): void; backLabel?: string; alwaysBack?: boolean }) {
  return <header className="editor-top"><button className={`text-button${alwaysBack ? '' : ' mobile-only'}`} onClick={onBack}><Icon name="back"/> {backLabel}</button>{!alwaysBack && <span className="eyebrow desktop-only">РАБОЧАЯ ОБЛАСТЬ</span>}<div className="editor-badges">{children}</div></header>;
}
export function Label({ item, sending }: { item: Entry; sending: string | null }) {
  if (item.op?.error) return <span className="status bad" role="status">{item.op.error === 409 ? 'Конфликт версий' : 'Не отправлено'}</span>;
  if (item.id === sending) return <span className="status" role="status">Отправляется</span>;
  if (item.op) return <span className="status" role="status">В очереди синхронизации</span>;
  if (item.draft) return <span className="status" role="status">На устройстве</span>;
  if (!item.note) return <span className="status" role="status">Новая заметка</span>;
  return <span className="status saved" role="status">Сохранено</span>;
}
export function NoteList({ items, selected, open, onNew, sending }: {
  items: Entry[]; selected: string | null; open(id: string): void; onNew(): void; sending: string | null;
}) {
  if (!items.length) return <div className="empty list-empty"><Icon name="notes"/><p>Здесь пока нет заметок</p><button className="text-button" onClick={onNew}>Создать заметку</button></div>;
  return <div className="note-list">{items.map(item => {
    const body = bodyOf(item);
    return <button className={`note-row ${item.id === selected ? 'selected' : ''}`} key={item.id} onClick={() => open(item.id)} aria-current={item.id === selected ? 'true' : undefined}>
      <span className="row-title"><strong>{titleOf(body)}</strong>{body.privateNote && <Icon name="lock" width="14" height="14"/>}{body.favorite && <Icon name="star" width="14" height="14"/>}</span>
      <span className="preview">{body.text.trim().slice(0, 108) || 'Пустой черновик'}</span>
      <span className="row-meta"><Label item={item} sending={sending}/><time>{shortDate(item.draft?.updatedAt ?? item.note?.updatedAt ?? new Date().toISOString())}</time></span>
    </button>;
  })}</div>;
}
export function Editor({ children, item, store, sending, open, onBack, onError, network, linked }: {
  children: ReactNode; item: Entry; store: Store; sending: string | null; open(id: string): void; onBack(): void; onError(error: string): void; network: string; linked?: 'tasks' | 'chat';
}) {
  const [local, setLocal] = useState<Draft>();
  const [tagText, setTagText] = useState<string>();
  const [related, setRelated] = useState<Hit[]>([]);
  const [enqueuing, setEnqueuing] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const { id, note, draft, op } = item;
  const body = local?.body ?? bodyOf(item);
  const revision = local?.revision ?? draft?.revision;
  const disabled = op?.kind === 'delete';
  const pendingWrite = enqueuing && !op ? 'Ставится в очередь…' : local && draft?.revision !== local.revision ? 'Записывается на устройство…' : undefined;
  useEffect(() => {
    if (local && draft?.revision === local.revision) { setLocal(undefined); setUnsaved(false); }
  }, [local, draft]);
  useEffect(() => {
    setRelated([]);
    if (!note || body.privateNote || draft || note.status !== 'READY' || network !== 'online') return;
    const controller = new AbortController();
    void store.api.related(id, controller.signal).then(result => { if (!controller.signal.aborted) setRelated(result); }).catch(() => undefined);
    return () => controller.abort();
  }, [id, note?.version, note?.status, body.privateNote, Boolean(draft), network, store]);
  const patch = (change: Partial<NoteWrite>) => {
    const next = { id, body: { ...body, ...change }, revision: crypto.randomUUID(), updatedAt: new Date().toISOString() };
    setLocal(next);
    void store.stash(id, next.body, next.revision).catch(() => { setUnsaved(true); onError('Не удалось записать черновик в память устройства. Не закрывайте страницу.'); });
  };
  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (op || !valid(body) || !revision || enqueuing) return;
    setEnqueuing(true);
    try { await store.enqueue(id, body, revision); setUnsaved(false); }
    catch { setUnsaved(true); onError('Не удалось поставить заметку в очередь. Не закрывайте страницу.'); }
    finally { setEnqueuing(false); }
  };
  const remove = async () => {
    if (!window.confirm(note ? 'Удалить заметку без возможности восстановления?' : 'Удалить черновик?')) return;
    try {
      if (note) await store.enqueue(id, writeOf(note), undefined, 'delete');
      else { await store.drafts.delete(id); onBack(); }
    } catch { onError('Не удалось удалить заметку.'); }
  };
  const resolve = async (discard: boolean) => {
    if (discard && !window.confirm('Отбросить локальные изменения этой заметки?')) return;
    try { const next = await store.resolve(id, discard); if (next) open(next); }
    catch { onError('Не удалось обработать конфликт.'); }
  };
  return <article className="editor">
    <EditorTop onBack={onBack} alwaysBack={!!linked} backLabel={linked === 'chat' ? 'К диалогу' : linked === 'tasks' ? 'К задаче' : undefined}>{unsaved ? <span className="status bad">Текст ещё не записан</span> : pendingWrite ? <span className="status" role="status">{pendingWrite}</span> : <Label item={item} sending={sending}/>}<button type="button" className={`icon-button ${body.favorite ? 'toggled' : ''}`} aria-label="Избранное" title="Избранное" aria-pressed={body.favorite} disabled={disabled} onClick={() => patch({ favorite: !body.favorite })}><Icon name="star"/></button></EditorTop>
    <div className="editor-scroll"><form id="note-form" className="note-form" onSubmit={save}>
      <input className="note-title" aria-label="Заголовок" placeholder="Без названия" value={body.title ?? ''} disabled={disabled} onChange={event => patch({ title: event.target.value })}/>
      <div className="note-flags">
        <button type="button" className={`chip ${body.privateNote ? 'toggled' : ''}`} aria-pressed={body.privateNote} disabled={disabled} onClick={() => patch({ privateNote: !body.privateNote })}><Icon name="lock"/>{body.privateNote ? 'Приватная — без ИИ' : 'Сделать приватной'}</button>
        <button type="button" className={`chip ${body.archived ? 'toggled' : ''}`} aria-pressed={body.archived} disabled={disabled} onClick={() => patch({ archived: !body.archived })}><Icon name="archive"/>{body.archived ? 'В архиве' : 'В архив'}</button>
      </div>
      <div className="meta-fields"><label>Категория<input value={body.category ?? ''} placeholder="Например, Работа" disabled={disabled} onChange={event => patch({ category: event.target.value })}/></label>
      <label>Теги<input value={tagText ?? body.tags.join(', ')} placeholder="Через запятую" disabled={disabled} onChange={event => { setTagText(event.target.value); patch({ tags: tagsOf(event.target.value) }); }} onBlur={() => setTagText(undefined)}/></label></div>
      <label className="entry-text"><span>Заметка <small>{body.text.length.toLocaleString('ru-RU')} / 50 000</small></span><textarea rows={9} aria-label="Текст заметки" maxLength={50_000} value={body.text} disabled={disabled} placeholder="Запишите мысль, идею или важную деталь…" onChange={event => patch({ text: event.target.value })}/></label>
      {op?.error && <div className="conflict" role="alert"><strong>{op.error === 409 ? 'На сервере другая версия' : 'Сервер отклонил изменение'}</strong><p>Локальный текст не потерян. Оставьте его для правки или примите серверную версию.</p>{note && <details><summary>Посмотреть серверный текст</summary><p className="server-text">{note.text}</p></details>}<div className="actions"><button type="button" onClick={() => void resolve(false)}>Оставить мой текст</button><button type="button" onClick={() => void resolve(true)}>Принять серверную версию</button></div></div>}
      {children}
      <section className="editor-card ai-card"><h2><Icon name="spark"/> ИИ-резюме</h2>
        {body.privateNote ? <p>Приватное содержимое не отправляется ИИ и не используется в чате.</p> : draft || local ? <p>Сохраните правки, чтобы обновить резюме.</p> : note ? <><div className="processing">{statuses[note.status]}</div>{note.summary && <p className="server-text">{note.summary}</p>}{note.status === 'FAILED' && <><p>{note.failure || 'Исходная заметка сохранена.'}</p><button type="button" disabled={Boolean(op)} onClick={() => void store.enqueue(id, writeOf(note), undefined, 'retry').catch(() => onError('Не удалось запланировать повтор.'))}>Повторить обработку</button></>}</> : <p>Резюме появится после сохранения.</p>}
      </section>
      {!body.privateNote && <section className="editor-card"><h2><Icon name="link"/> Связанные заметки</h2>{related.length ? related.map(hit => <button type="button" className="hit" key={hit.id} onClick={() => open(hit.id)}><strong>{hit.title}</strong><span>{hit.excerpt}</span></button>) : <p>Связи появятся после обработки заметки.</p>}</section>}
    </form></div>
    <footer className="editor-footer"><button className="text-button danger" disabled={Boolean(op)} type="button" onClick={() => void remove()}>Удалить</button><span className="muted">{op && revision && op.kind === 'save' && op.revision !== revision ? 'Новые правки — в черновике' : ''}</span><button className="primary" form="note-form" disabled={Boolean(op) || !valid(body) || !revision || enqueuing}>Сохранить</button></footer>
  </article>;
}
