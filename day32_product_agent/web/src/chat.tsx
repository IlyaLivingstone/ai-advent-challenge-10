import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Citation, Filters } from '../../contract/generated/ts/api';
import { message, stream } from './api';
import type { Store } from './data';
import { Icon } from './icons';
import { tagsOf } from './library';

type Bubble = { id: string; role: string; text: string; citations: Citation[] };
const newThread = () => crypto.randomUUID();
function dateEdge(value: string, nextDay = false) {
  if (!value) return undefined;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day + Number(nextDay)).toISOString();
}
export function useChatFilters() {
  const [expanded, setExpanded] = useState(false);
  const [tags, setTags] = useState('');
  const [category, setCategory] = useState('');
  const [favorite, setFavorite] = useState(false);
  const [archive, setArchive] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const invalid = !!(from && to && from > to);
  return {
    invalid,
    values: (): Filters => ({ tags: tagsOf(tags), category: category.trim() || undefined, favorite: favorite || undefined, archived: archive || undefined, from: dateEdge(from), to: dateEdge(to, true) }),
    toggle: <button className="chat-filter" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><Icon name="filter"/> Фильтры</button>,
    panel: <aside className={`chat-filters ${expanded ? 'expanded' : ''}`} aria-label="Фильтры чата"><header><Icon name="filter"/><h2>Фильтры</h2></header><p>Ограничьте круг источников для следующего вопроса.</p><label>Теги<input value={tags} placeholder="Через запятую" onChange={event => setTags(event.target.value)}/></label><label>Категория<input value={category} placeholder="Все категории" onChange={event => setCategory(event.target.value)}/></label><label>Создано с<input value={from} type="date" onChange={event => setFrom(event.target.value)}/></label><label>Создано по<input value={to} type="date" onChange={event => setTo(event.target.value)}/></label><label className="check"><input type="checkbox" checked={favorite} onChange={event => setFavorite(event.target.checked)}/> Только избранные</label><label className="check"><input type="checkbox" checked={archive} onChange={event => setArchive(event.target.checked)}/> Включить архив</label><button className="text-button" onClick={() => { setTags(''); setCategory(''); setFrom(''); setTo(''); setFavorite(false); setArchive(false); }}>Сбросить фильтры</button></aside>,
  };
}
export function ChatSources({ citations, open }: { citations: Citation[]; open(id: string): void }) {
  return citations.length > 0 && <div className="sources"><strong>Источники</strong>{citations.map((citation, i) => <button className="hit" key={`${citation.id}:${i}`} onClick={() => open(citation.id)}><strong>{i + 1}. {citation.title}</strong><span>«{citation.quote}»</span><Icon name="arrow"/></button>)}</div>;
}

export function Chat({ store, open, network, showAgent }: { store: Store; open(id: string): void; network: string; showAgent(): void }) {
  const [thread, setThread] = useState(() => localStorage.getItem(`${store.name}:thread`) || newThread());
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const filters = useChatFilters();
  const request = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setLoading(true);
    const controller = new AbortController();
    const remembered = localStorage.getItem(`${store.name}:thread`) === thread;
    if (!remembered || !navigator.onLine) { setLoading(false); return; }
    void store.api.history(thread, controller.signal).then(result => {
      if (!controller.signal.aborted) setBubbles(result.map(x => ({ id: newThread(), ...x })));
    }).catch(() => undefined).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [store, thread]);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'nearest' }); }, [bubbles]);
  const reset = () => {
    request.current?.abort(); request.current = null;
    localStorage.removeItem(`${store.name}:thread`);
    setThread(newThread()); setBubbles([]); setError(''); setBusy(false);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (!text || busy || loading || network === 'offline') return;
    if (filters.invalid) { setError('Начало периода не может быть позже окончания.'); return; }
    const controller = new AbortController(); request.current = controller;
    const id = newThread();
    const update = (patch: (current: Bubble) => Bubble) => setBubbles(items => items.map(item => item.id === id ? patch(item) : item));
    localStorage.setItem(`${store.name}:thread`, thread);
    setError(''); setBusy(true); setQuestion('');
    setBubbles(items => [...items, { id: newThread(), role: 'user', text, citations: [] }, { id, role: 'assistant', text: '', citations: [] }]);
    try {
      let done = false;
      await stream(await store.api.chat({ threadId: thread, question: text, filters: filters.values() }, controller.signal), event => {
        if (controller.signal.aborted) return;
        if (event.type === 'delta') update(x => ({ ...x, text: x.text + (event.text ?? '') }));
        if (event.type === 'source' && event.citation) {
          const citation = event.citation;
          update(x => x.citations.some(y => y.id === citation.id && y.quote === citation.quote) ? x : { ...x, citations: [...x.citations, citation] });
        }
        if (event.type === 'done') done = true;
        if (event.type === 'error') { setError(event.text || 'ИИ не смог ответить.'); done = true; }
      });
      if (!done && !controller.signal.aborted) setError('Соединение прервано. Показана полученная часть ответа.');
    } catch (reason) { if (!controller.signal.aborted) setError(message(reason, 'Не удалось получить ответ. Проверьте подключение и доступность ИИ.')); }
    finally { if (request.current === controller) { request.current = null; setBusy(false); } }
  };
  return <section className="chat-layout">
    <div className="chat-main"><header className="chat-heading"><div className="heading"><button className="text-button chat-mode" onClick={showAgent}>← К агенту</button><h1>Чат</h1><p>Ответы с опорой на ваши заметки</p></div><div className="actions">{filters.toggle}<button onClick={reset}><Icon name="plus"/> Новый диалог</button></div></header>
      <div className="messages" aria-label="Диалог">{loading ? <p className="muted">Загрузка диалога…</p> : !bubbles.length && <div className="chat-intro"><div className="emblem"><Icon name="spark"/></div><h2>Что найдём в ваших заметках?</h2><p>Задайте вопрос. Источники под ответом откроют заметки, на которые он опирается.</p></div>}
        {bubbles.map(item => <article key={item.id} className={`bubble ${item.role === 'user' ? 'user' : 'assistant'}`}><div className="eyebrow">{item.role === 'user' ? 'ВЫ' : 'SECOND BRAIN'}</div><p>{item.text || (busy ? 'Ищу ответ…' : 'Ответ не получен.')}</p><ChatSources citations={item.citations} open={open}/></article>)}<div ref={bottom}/></div>
      <form className="chat-compose" onSubmit={submit}>{error && <p className="error" role="alert">{error}</p>}{network === 'offline' && <p className="muted">Для чата нужно подключение к интернету.</p>}<textarea aria-label="Вопрос к базе знаний" placeholder="Задайте вопрос по заметкам…" rows={2} maxLength={4000} value={question} onChange={event => setQuestion(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}/><div className="compose-tools"><small>Приватные заметки не участвуют в ответах</small>{busy ? <button type="button" onClick={() => request.current?.abort()}>Остановить</button> : <button className="primary" disabled={!question.trim() || loading || network === 'offline'}>Спросить <Icon name="arrow"/></button>}</div></form>
    </div>
    {filters.panel}
  </section>;
}
