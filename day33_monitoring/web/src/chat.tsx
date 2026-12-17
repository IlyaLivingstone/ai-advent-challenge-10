import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, type AgentDecision, type AgentProposal, type AgentReply, type AgentStep, type Citation,
  type ConversationEvent, type ConversationSummary, type ConversationTurn, type Filters, type TaskWrite, type UserTask } from '../../contract/generated/ts/api';
import { message, stream } from './api';
import type { Store } from './data';
import { Icon } from './icons';
import { tagsOf } from './library';
import './agent.css';

const newId = () => crypto.randomUUID();
const deadline = (proposal: AgentProposal) => Date.parse(proposal.expiresAt);
const priority = { LOW: 'Низкий', NORMAL: 'Обычный', HIGH: 'Высокий' };
const toolNames: Record<string, string> = {
  search_notes: 'Поиск по заметкам', list_tasks: 'Список задач', count_tasks: 'Подсчёт задач',
  create_task: 'Подготовка новой задачи', update_task: 'Подготовка изменения задачи',
};
const statusNames: Record<AgentReply['status'], string> = {
  ANSWER: 'SECOND BRAIN', CLARIFY: 'Нужно уточнение', PROPOSAL: 'Предложение',
  CONFIRMED: 'Изменение сохранено', CANCELLED: 'Предложение отменено', ERROR: 'Ошибка',
};
const examples = ['Что я записал о проекте?', 'Сколько у меня открытых задач?', 'Покажи задачи на сегодня'];
type Turn = { id: string; question: string; text: string; steps: AgentStep[]; citations: Citation[]; reply?: AgentReply; note?: string };
type Pending = { turnId: string; proposal: AgentProposal; retry?: AgentDecision };
type Request = { kind: 'turn' | 'decision' | 'history'; controller: AbortController };
const restored = (item: ConversationTurn): Turn => ({ id: newId(), question: item.question, text: '', steps: [], citations: [], reply: item.reply });
function proposalOf(turn: Turn | undefined): Pending | null {
  const proposal = turn?.reply?.status === 'PROPOSAL' ? turn.reply.proposal : undefined;
  if (!turn || !proposal?.id || !proposal.taskId || !Number.isFinite(deadline(proposal)) ||
    !(proposal.action === 'CREATE_TASK' || proposal.action === 'UPDATE_TASK' && proposal.before?.id === proposal.taskId)) return null;
  return { turnId: turn.id, proposal };
}

function dateEdge(value: string, nextDay = false) {
  if (!value) return undefined;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day + Number(nextDay)).toISOString();
}
function useChatFilters(expanded: boolean, toggle: () => void) {
  const [tags, setTags] = useState('');
  const [category, setCategory] = useState('');
  const [favorite, setFavorite] = useState(false);
  const [archive, setArchive] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  return {
    invalid: !!(from && to && from > to),
    values: (): Filters => ({ tags: tagsOf(tags), category: category.trim() || undefined, favorite: favorite || undefined, archived: archive || undefined, from: dateEdge(from), to: dateEdge(to, true) }),
    toggle: <button className="chat-filter" aria-expanded={expanded} onClick={toggle}><Icon name="filter"/> Фильтры</button>,
    panel: <aside className={`chat-filters ${expanded ? 'expanded' : ''}`} aria-label="Фильтры чата"><header><Icon name="filter"/><h2>Фильтры</h2></header><p>Ограничьте круг источников для следующего вопроса.</p><label>Теги<input value={tags} placeholder="Через запятую" onChange={event => setTags(event.target.value)}/></label><label>Категория<input value={category} placeholder="Все категории" onChange={event => setCategory(event.target.value)}/></label><label>Создано с<input value={from} type="date" onChange={event => setFrom(event.target.value)}/></label><label>Создано по<input value={to} type="date" onChange={event => setTo(event.target.value)}/></label><label className="check"><input type="checkbox" checked={favorite} onChange={event => setFavorite(event.target.checked)}/> Только избранные</label><label className="check"><input type="checkbox" checked={archive} onChange={event => setArchive(event.target.checked)}/> Включить архив</label><button className="text-button" onClick={() => { setTags(''); setCategory(''); setFrom(''); setTo(''); setFavorite(false); setArchive(false); }}>Сбросить фильтры</button></aside>,
  };
}
function ChatSources({ citations, open }: { citations: Citation[]; open(id: string): void }) {
  return citations.length > 0 && <div className="sources"><strong>Источники</strong>{citations.map((citation, i) => <button className="hit" key={`${citation.id}:${i}`} onClick={() => open(citation.id)}><strong>{i + 1}. {citation.title}</strong><span>«{citation.quote}»</span><Icon name="arrow"/></button>)}</div>;
}
function TaskSnapshot({ proposal, labelNote }: { proposal: AgentProposal; labelNote(id: string): string }) {
  const fields: [string, (task: TaskWrite | UserTask) => string][] = [
    ['Название', x => x.title], ['Описание', x => x.description || '—'], ['Срок', x => x.dueDate || 'Без срока'],
    ['Приоритет', x => priority[x.priority]], ['Состояние', x => x.done ? 'Выполнена' : 'Не выполнена'],
    ['Связанная заметка', x => x.noteId ? labelNote(x.noteId) : 'Нет связи'],
  ];
  return <dl className={`agent-fields${proposal.before ? ' comparing' : ''}`}>
    {fields.map(([name, value]) => {
      const before = proposal.before ? value(proposal.before) : null;
      const after = value(proposal.after);
      return <div key={name} className={before !== null && before !== after ? 'changed' : undefined}>
        <dt>{name}</dt>{before !== null && <dd><small>До</small>{before}</dd>}
        <dd>{before !== null && <small>После</small>}{after}</dd>
      </div>;
    })}
  </dl>;
}

export function Chat({ store, open, network, visible, labelNote }: {
  store: Store; open(id: string): void; network: string; visible: boolean; labelNote(id: string): string;
}) {
  // Retain the former notes-chat key so the last legacy thread is also discoverable on upgrade.
  const key = `${store.name}:thread`;
  const [thread, setThread] = useState(() => localStorage.getItem(key) || newId());
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [busy, setBusy] = useState<Request['kind'] | null>(null);
  const [error, setError] = useState('');
  const [historyFailed, setHistoryFailed] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [expired, setExpired] = useState(false);
  const [panel, setPanel] = useState<'history' | 'filters' | null>(null);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [history, setHistory] = useState<{ items?: ConversationSummary[]; error?: string }>({});
  const request = useRef<Request | null>(null);
  const initialized = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const historyOpen = panel === 'history';
  const filters = useChatFilters(panel === 'filters', () => setPanel(panel === 'filters' ? null : 'filters'));
  const offline = !navigator.onLine || network === 'offline';
  const clarification = turns.at(-1)?.reply?.status === 'CLARIFY';
  const waitingDecision = !!pending && (!!pending.retry || !readOnly && !expired);

  function recordPending(next: Pending | null) {
    setPending(next);
    setExpired(!!next && deadline(next.proposal) <= Date.now());
  }
  function cancelRequest() {
    request.current?.controller.abort();
    request.current = null;
  }
  useEffect(() => cancelRequest, []);
  useEffect(() => {
    if (!pending) return;
    const remaining = deadline(pending.proposal) - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => setExpired(true), remaining);
    return () => clearTimeout(timer);
  }, [pending]);
  useEffect(() => { if (visible) bottom.current?.scrollIntoView({ block: 'nearest' }); }, [turns]);
  useEffect(() => {
    if (!historyOpen || !visible) return;
    if (offline) { setHistory({ error: 'История доступна при подключении к интернету.' }); return; }
    const controller = new AbortController();
    setHistory({});
    void store.api.conversations(controller.signal).then(items => {
      if (!controller.signal.aborted) setHistory({ items });
    }).catch(reason => {
      if (!controller.signal.aborted) setHistory({ error: message(reason, 'Не удалось загрузить список диалогов.') });
    });
    return () => controller.abort();
  }, [store, historyOpen, visible, offline, historyRefresh]);

  async function run(kind: Request['kind'], work: (signal: AbortSignal) => Promise<void>, fail: (reason: unknown) => void) {
    const controller = new AbortController();
    const active = { kind, controller };
    request.current = active;
    setBusy(kind); setError('');
    const timeout = setTimeout(() => controller.abort(), kind === 'history' ? 30_000 : 120_000);
    try { await work(controller.signal); }
    catch (reason) { if (request.current === active) fail(reason); }
    finally {
      clearTimeout(timeout);
      if (request.current === active) { request.current = null; setBusy(null); }
    }
  }
  function loadThread(id: string) {
    setHistoryFailed(false);
    void run('history', async signal => {
      const result = await store.api.conversationHistory(id, signal);
      signal.throwIfAborted();
      const items = result.map(restored);
      const mode = result.at(-1)?.readOnly ?? false;
      setTurns(items); setReadOnly(mode); recordPending(mode ? null : proposalOf(items.at(-1)));
    }, reason => { setHistoryFailed(true); setError(message(reason, 'Не удалось загрузить диалог.')); });
  }
  useEffect(() => {
    if (!visible || offline || initialized.current) return;
    initialized.current = true;
    if (localStorage.getItem(key) === thread) loadThread(thread);
  }, [visible, offline, thread, key]);

  function selectThread(next?: string) {
    if (request.current?.kind === 'decision' || pending?.retry) return;
    cancelRequest();
    initialized.current = true;
    setThread(next ?? newId()); setTurns([]); setQuestion(''); setError(''); setBusy(null);
    setPanel(null); setHistoryFailed(false); recordPending(null);
    if (next) { localStorage.setItem(key, next); loadThread(next); }
    else localStorage.removeItem(key);
  }
  function patchTurn(id: string, update: (turn: Turn) => Turn) {
    setTurns(items => items.map(item => item.id === id ? update(item) : item));
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const text = question.trim();
    if (!text || request.current || offline || historyFailed || pending?.retry ||
      !readOnly && pending && deadline(pending.proposal) > Date.now()) return;
    if (filters.invalid) { setError('Начало периода не может быть позже окончания.'); return; }
    const turn = { id: newId(), question: text, text: '', steps: [], citations: [] };
    setQuestion(''); recordPending(null);
    setTurns(items => [...items, turn]);
    void run('turn', async signal => {
      let terminal = false;
      const response = await store.api.conversationStream({ threadId: thread, question: text, readOnly,
        filters: filters.values(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }, signal);
      await stream<ConversationEvent>(response, event => {
        if (signal.aborted) return false;
        if (event.type === 'step' && event.step) {
          const step = event.step;
          patchTurn(turn.id, item => ({ ...item, steps: [...item.steps, step] }));
        } else if (event.type === 'source' && event.citation) {
          const citation = event.citation;
          patchTurn(turn.id, item => item.citations.some(x => x.id === citation.id && x.quote === citation.quote) ? item : { ...item, citations: [...item.citations, citation] });
        } else if (event.type === 'delta') {
          patchTurn(turn.id, item => ({ ...item, text: item.text + (event.text ?? '') }));
        } else if (event.type === 'error') {
          terminal = true;
          patchTurn(turn.id, item => ({ ...item, note: 'Ответ не завершён.' }));
          setError(event.text || 'Не удалось завершить ответ.');
          return false;
        } else if (event.type === 'done') {
          const reply = event.reply;
          if (!reply || reply.threadId !== thread || !['ANSWER', 'CLARIFY', 'PROPOSAL'].includes(reply.status)) throw new Error('Invalid conversation result');
          const next = { ...turn, reply };
          const proposal = proposalOf(next);
          if (reply.status === 'PROPOSAL' && (readOnly || !proposal)) throw new Error('Invalid conversation proposal');
          terminal = true;
          patchTurn(turn.id, () => next);
          recordPending(proposal);
          localStorage.setItem(key, thread);
          setHistoryRefresh(value => value + 1);
          return false;
        }
      });
      signal.throwIfAborted();
      if (!terminal) throw new Error('Incomplete conversation stream');
    }, reason => {
      patchTurn(turn.id, item => ({ ...item, note: 'Ответ не завершён.' }));
      setError(message(reason, 'Ответ прерван. Показана полученная часть.'));
    });
  }
  function stop() {
    if (request.current?.kind !== 'turn') return;
    cancelRequest(); setBusy(null);
    setTurns(items => items.map((item, index) => index === items.length - 1 && !item.reply ? { ...item, note: 'Ответ остановлен.' } : item));
  }
  function decide(active: Pending, decision: AgentDecision) {
    if (request.current || offline || pending?.proposal.id !== active.proposal.id || decision === 'CONFIRM' && readOnly) return;
    if (active.retry ? active.retry !== decision : deadline(active.proposal) <= Date.now()) return;
    const { proposal, turnId } = active;
    const apply = (reply: AgentReply) => {
      recordPending(null);
      patchTurn(turnId, turn => ({ ...turn, reply: { ...reply, steps: turn.reply!.steps, citations: turn.reply!.citations } }));
    };
    const validDecision = (reply: AgentReply) => reply.threadId === thread &&
      (decision === 'CANCEL' ? reply.status === 'CANCELLED' : reply.status === 'CONFIRMED' && reply.task?.id === proposal.taskId);
    void run('decision', async signal => {
      try {
        const reply = await store.api.agentDecision({ threadId: thread, proposalId: proposal.id, decision }, signal);
        signal.throwIfAborted();
        if (!validDecision(reply)) throw new Error('Invalid decision result');
        apply(reply);
        if (reply.status === 'CONFIRMED') store.sync();
      } catch (reason) {
        if (request.current?.controller.signal !== signal) return;
        store.sync();
        // A decision may have committed even if the response was lost. Reconcile with history
        // before making the same operation available for an explicit, idempotent retry.
        if (!signal.aborted) {
          const recent = await store.api.conversationHistory(thread, signal).then(items => items.at(-1)).catch(() => undefined);
          const original = turns.find(item => item.id === turnId);
          if (!signal.aborted && recent && recent.question === original?.question && validDecision(recent.reply)) { apply(recent.reply); return; }
        }
        throw reason;
      }
    }, reason => {
      if (reason instanceof ApiError && [404, 409].includes(reason.status)) {
        recordPending(null);
        setError(active.retry
          ? 'Сервер не принял повтор. Перед новым предложением проверьте историю и список задач: исход операции не подтверждён.'
          : 'Предложение недоступно: оно могло истечь или задача уже изменилась. Попросите подготовить новое.');
      } else {
        recordPending({ proposal, turnId, retry: decision });
        setError(message(reason, 'Сервер не подтвердил результат. Проверьте раздел «Задачи» или повторите только то же решение.'));
      }
    });
  }
  const cannotSwitch = busy === 'decision' || !!pending?.retry;
  return <section className="chat-layout agent-layout">
    <div className="chat-main">
      <header className="chat-heading">
        <div className="heading"><h1>Чат</h1><p>Заметки, задачи и действия с подтверждением</p></div>
        <div className="actions">{filters.toggle}<button aria-expanded={historyOpen} onClick={() => setPanel(historyOpen ? null : 'history')} disabled={cannotSwitch}>История</button><button onClick={() => selectThread()} disabled={cannotSwitch}><Icon name="plus"/> Новый диалог</button></div>
        {historyOpen && <aside className="chat-history" aria-label="История диалогов">
          <div className="history-heading"><h2>История диалогов</h2><button className="text-button" aria-label="Закрыть историю" onClick={() => setPanel(null)}>×</button></div>
          {history.error ? <><p className="error" role="alert">{history.error}</p><button disabled={offline} onClick={() => setHistoryRefresh(value => value + 1)}>Повторить</button></> : history.items ?
            history.items.length ? history.items.map(item => <button className="history-row" key={item.threadId} aria-current={item.threadId === thread ? 'true' : undefined}
              disabled={cannotSwitch} onClick={() => selectThread(item.threadId)}><strong>{item.title}</strong><time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString('ru-RU')}</time></button>) : <p className="muted">Сохранённых диалогов пока нет.</p> : <p className="muted" role="status">Загрузка истории…</p>}
        </aside>}
      </header>
      <div className="messages" aria-label="Диалог" role="log" aria-live="polite">
        {!turns.length && !historyFailed && busy !== 'history' && <div className="chat-intro"><div className="emblem"><Icon name="spark"/></div><h2>Чем помочь?</h2><p>Спросите по своим заметкам или задачам. Изменения требуют вашего подтверждения.</p>
          <div className="chat-examples">{examples.map(text => <button key={text} onClick={() => { setQuestion(text); input.current?.focus(); }}>{text}</button>)}</div></div>}
        {historyFailed && <button onClick={() => loadThread(thread)} disabled={offline || !!busy}>Повторить загрузку диалога</button>}
        {turns.map(turn => {
          const { reply } = turn;
          const steps = reply?.steps ?? turn.steps;
          const active = pending?.turnId === turn.id ? pending : undefined;
          const proposal = proposalOf(turn)?.proposal;
          return <div className="chat-turn" key={turn.id}>
            <article className="bubble user"><div className="eyebrow">ВЫ</div><p>{turn.question}</p></article>
            <article className="bubble assistant">
              <div className="eyebrow">{statusNames[reply?.status ?? 'ANSWER']}</div>
              {(reply?.text || turn.text) && <p>{reply?.text ?? turn.text}</p>}
              {steps.length > 0 && <details className="agent-steps"><summary>Шаги · {steps.length}</summary><ol>{steps.map((step, index) => <li key={index}><span className={step.success ? 'muted' : 'error'}>{step.success ? 'Готово' : 'Ошибка'} · {toolNames[step.tool] ?? 'Инструмент'}</span><div>{step.summary}</div></li>)}</ol></details>}
              <ChatSources citations={reply?.citations ?? turn.citations} open={open}/>
              {turn.note && <p className="muted">{turn.note}</p>}
              {proposal && <section className="agent-proposal" aria-label="Предложение агента">
                <h2>{proposal.action === 'CREATE_TASK' ? 'Создать задачу' : 'Изменить задачу'}</h2>
                <p className="muted">Действует до <time dateTime={proposal.expiresAt}>{new Date(proposal.expiresAt).toLocaleString('ru-RU')}</time></p>
                <TaskSnapshot proposal={proposal} labelNote={labelNote}/>
                {active && <>
                  <p>{active.retry ? 'Результат не подтверждён. Не создавайте новое предложение, пока не проверите результат.' : expired ? 'Предложение истекло. Чтобы продолжить, запросите новое.' : readOnly ? 'Подтверждение недоступно в режиме «Только чтение».' : 'Пока вы не подтвердите предложение, задача не изменится.'}</p>
                  <div className="agent-buttons">
                    {active.retry ? <button className="primary" disabled={!!busy || offline || readOnly && active.retry === 'CONFIRM'} onClick={() => decide(active, active.retry!)}>{active.retry === 'CONFIRM' ? 'Повторить подтверждение' : 'Повторить отмену'}</button> : <>
                      <button className="primary" disabled={!!busy || offline || expired || readOnly} onClick={() => decide(active, 'CONFIRM')}>Подтвердить</button>
                      <button disabled={!!busy || offline || expired} onClick={() => decide(active, 'CANCEL')}>Отменить</button>
                    </>}
                  </div>
                </>}
              </section>}
            </article>
          </div>;
        })}
        {busy && <p className="muted" role="status">{busy === 'history' ? 'Загрузка диалога…' : busy === 'decision' ? 'Отправляем решение…' : 'Готовим ответ…'}</p>}
        <div ref={bottom}/>
      </div>
      <form className="chat-compose" onSubmit={submit}>
        {error && <p className="error" role="alert">{error}</p>}
        {offline && <p className="muted">Для чата нужно подключение к интернету.</p>}
        <label className="check chat-read-only"><input type="checkbox" checked={readOnly} disabled={!!busy || !!pending?.retry} onChange={event => setReadOnly(event.target.checked)}/> Только чтение</label>
        <textarea ref={input} aria-label="Сообщение в чат" placeholder={waitingDecision ? 'Выберите действие в карточке предложения' : clarification ? 'Ответьте на уточняющий вопрос…' : 'Спросите по заметкам или задачам…'} rows={2} maxLength={4000} value={question} disabled={!!busy || waitingDecision || historyFailed} onChange={event => setQuestion(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}/>
        <div className="compose-tools"><small>Приватные заметки не участвуют в ответах</small>{busy === 'turn' ? <button type="button" onClick={stop}>Остановить</button> : <button className="primary" disabled={!question.trim() || !!busy || waitingDecision || offline || historyFailed}>Отправить <Icon name="arrow"/></button>}</div>
      </form>
    </div>
    {filters.panel}
  </section>;
}
