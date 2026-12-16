import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, type AgentDecision, type AgentProposal, type AgentReply, type TaskWrite, type UserTask } from '../../contract/generated/ts/api';
import { message } from './api';
import { ChatSources, useChatFilters } from './chat';
import type { Store } from './data';
import { Icon } from './icons';
import './agent.css';

type Bubble = { id: string; question: string } | { id: string; reply: AgentReply };
type Pending = { proposal: AgentProposal; retry?: AgentDecision };
type Busy = 'turn' | 'decision';
const id = () => crypto.randomUUID();
const priority = { LOW: 'Низкий', NORMAL: 'Обычный', HIGH: 'Высокий' };
const toolNames: Record<string, string> = {
  search_notes: 'Поиск по заметкам', list_tasks: 'Список задач', count_tasks: 'Подсчёт задач',
  create_task: 'Подготовка новой задачи', update_task: 'Подготовка изменения задачи',
};
const statusNames: Record<AgentReply['status'], string> = {
  ANSWER: 'Агент', CLARIFY: 'Нужно уточнение', PROPOSAL: 'Предложение',
  CONFIRMED: 'Изменение сохранено', CANCELLED: 'Предложение отменено', ERROR: 'Ошибка агента',
};
const deadline = (proposal: AgentProposal) => Date.parse(proposal.expiresAt);
const actionable = (pending: Pending | null) => pending && (pending.retry || deadline(pending.proposal) > Date.now());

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
        <dt>{name}</dt>
        {before !== null && <dd><small>До</small>{before}</dd>}
        <dd>{before !== null && <small>После</small>}{after}</dd>
      </div>;
    })}
  </dl>;
}

export function AgentChat({ store, open, network, visible, showClassic, labelNote }: {
  store: Store; open(id: string): void; network: string; visible: boolean; showClassic(): void; labelNote(id: string): string;
}) {
  // No agent history endpoint. Keep this conversation only in the signed-in workspace,
  // including when opening a source or checking Tasks. Never persist or replay decisions.
  const [thread, setThread] = useState(id);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [expired, setExpired] = useState(false);
  const request = useRef<AbortController | null>(null);
  const currentPending = useRef<Pending | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const filters = useChatFilters();
  const offline = network === 'offline' && !navigator.onLine;
  const clarify = bubbles.at(-1);
  const awaitingClarification = clarify && 'reply' in clarify && clarify.reply.status === 'CLARIFY';

  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);
  useEffect(() => {
    if (!pending) return;
    const remaining = deadline(pending.proposal) - Date.now();
    if (remaining <= 0) { setExpired(true); return; }
    const timer = setTimeout(() => setExpired(true), remaining);
    return () => clearTimeout(timer);
  }, [pending]);
  useEffect(() => {
    if (visible) bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [bubbles, visible, busy]);

  const recordProposal = (next: Pending | null) => {
    currentPending.current = next;
    setPending(next);
    setExpired(!!next && deadline(next.proposal) <= Date.now());
  };
  const append = (reply: AgentReply) => {
    const key = id();
    setBubbles(items => [...items, { id: key, reply }]);
  };
  const reset = () => {
    if (request.current) return;
    recordProposal(null); setThread(id()); setBubbles([]); setQuestion(''); setError('');
  };
  const run = async (kind: Busy, work: (signal: AbortSignal) => Promise<void>, fail: (reason: unknown) => void) => {
    const controller = new AbortController();
    request.current = controller;
    setBusy(kind); setError('');
    const timer = setTimeout(() => controller.abort(), 120_000);
    try { await work(controller.signal); }
    catch (reason) { if (request.current === controller) fail(reason); }
    finally {
      clearTimeout(timer);
      if (request.current === controller) { request.current = null; setBusy(null); }
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (!text || request.current || !navigator.onLine || actionable(currentPending.current)) return;
    if (filters.invalid) { setError('Начало периода не может быть позже окончания.'); return; }
    recordProposal(null);
    const key = id();
    setQuestion('');
    setBubbles(items => [...items, { id: key, question: text }]);
    void run('turn', async signal => {
      const reply = await store.api.agentTurn({ threadId: thread, question: text, filters: filters.values(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }, signal);
      signal.throwIfAborted();
      if (reply.threadId !== thread || !['ANSWER', 'CLARIFY', 'ERROR', 'PROPOSAL'].includes(reply.status)) throw new Error('Unexpected agent turn');
      if (reply.status === 'PROPOSAL') {
        const proposal = reply.proposal;
        if (!proposal?.id || !proposal.taskId || !Number.isFinite(deadline(proposal)) ||
          (proposal.action !== 'CREATE_TASK' && !(proposal.action === 'UPDATE_TASK' && proposal.before?.id === proposal.taskId))) {
          throw new Error('Invalid proposal');
        }
        recordProposal({ proposal });
      }
      append(reply);
    }, reason => {
      setBubbles(items => items.filter(item => item.id !== key));
      setQuestion(text);
      setError(message(reason, 'Ответ не получен. Задачи не менялись; вопрос можно отправить снова.'));
    });
  };
  const decide = (proposal: AgentProposal, decision: AgentDecision) => {
    const active = currentPending.current;
    if (request.current || !navigator.onLine || active?.proposal.id !== proposal.id) return;
    if (active.retry && active.retry !== decision) return;
    if (!active.retry && !actionable(active)) { setExpired(true); return; }
    void run('decision', async signal => {
      const reply = await store.api.agentDecision({ threadId: thread, proposalId: proposal.id, decision }, signal);
      signal.throwIfAborted();
      if (reply.threadId !== thread || !(reply.status === 'CANCELLED' || reply.status === 'CONFIRMED' && reply.task?.id === proposal.taskId)) throw new Error('Unexpected decision result');
      recordProposal(null);
      append(reply);
      if (reply.status === 'CONFIRMED') store.sync();
    }, reason => {
      store.sync();
      if (reason instanceof ApiError && [404, 409].includes(reason.status)) {
        recordProposal(null);
        setError(active.retry
          ? 'Сервер не принял повтор. Перед новым предложением проверьте список задач: исход операции не подтверждён.'
          : 'Предложение недоступно: оно могло истечь или задача уже изменилась. Попросите агента подготовить новое.');
        return;
      }
      recordProposal({ proposal, retry: decision });
      setError(message(reason, 'Сервер не подтвердил результат. Проверьте раздел «Задачи» или повторите только то же решение.'));
    });
  };
  const waitingDecision = !!pending && (!!pending.retry || !expired);
  return <section className="chat-layout agent-layout">
    <div className="chat-main">
      <header className="chat-heading">
        <div className="heading"><button className="text-button chat-mode" onClick={showClassic}>Чат по заметкам</button><h1>Агент</h1><p>Заметки, задачи и действия с подтверждением</p></div>
        <div className="actions">{filters.toggle}<button onClick={reset} disabled={!!busy || !!pending?.retry}><Icon name="plus"/> Новый диалог</button></div>
      </header>
      <div className="messages" aria-label="Диалог с агентом" role="log" aria-live="polite">
        {!bubbles.length && <div className="chat-intro"><div className="emblem"><Icon name="spark"/></div><h2>Чем помочь?</h2><p>Агент найдёт заметку, покажет или посчитает задачи, предложит создание или изменение. Для записи нужно ваше подтверждение.</p></div>}
        {bubbles.map(item => {
          if ('question' in item) return <article key={item.id} className="bubble user"><div className="eyebrow">ВЫ</div><p>{item.question}</p></article>;
          const { reply } = item;
          const proposal = reply.status === 'PROPOSAL' ? reply.proposal : undefined;
          const active = proposal && pending?.proposal.id === proposal.id ? pending : undefined;
          return <article key={item.id} className="bubble assistant">
            <div className={`eyebrow${reply.status === 'ERROR' ? ' error' : ''}`}>{statusNames[reply.status]}</div>
            <p>{reply.text}</p>
            {reply.steps.length > 0 && <div className="agent-steps"><strong>Шаги агента</strong><ol>{reply.steps.map((step, index) => <li key={index}><span className={step.success ? 'muted' : 'error'}>{step.success ? 'Готово' : 'Ошибка'} · {toolNames[step.tool] ?? 'Инструмент'}</span><div>{step.summary}</div></li>)}</ol></div>}
            <ChatSources citations={reply.citations} open={open}/>
            {proposal && <section className="agent-proposal" aria-label="Предложение агента">
              <h2>{proposal.action === 'CREATE_TASK' ? 'Создать задачу' : 'Изменить задачу'}</h2>
              <p className="muted">Действует до <time dateTime={proposal.expiresAt}>{new Date(proposal.expiresAt).toLocaleString('ru-RU')}</time></p>
              <TaskSnapshot proposal={proposal} labelNote={labelNote}/>
              {active && <>
                {!active.retry && <p>{expired ? 'Предложение истекло. Чтобы продолжить, запросите новое.' : 'Пока вы не подтвердите предложение, задача не изменится.'}</p>}
                {active.retry && <p>Результат не подтверждён. Не создавайте новое предложение, пока не проверите результат.</p>}
                <div className="agent-buttons">
                  {active.retry ? <button className="primary" disabled={!!busy || offline} onClick={() => decide(proposal, active.retry!)}>{active.retry === 'CONFIRM' ? 'Повторить подтверждение' : 'Повторить отмену'}</button> : <>
                    <button className="primary" disabled={!!busy || offline || expired} onClick={() => decide(proposal, 'CONFIRM')}>Подтвердить</button>
                    <button disabled={!!busy || offline || expired} onClick={() => decide(proposal, 'CANCEL')}>Отменить</button>
                  </>}
                </div>
              </>}
            </section>}
          </article>;
        })}
        {busy && <p className="muted" role="status">{busy === 'turn' ? 'Агент выполняет запрос…' : 'Отправляем решение…'}</p>}
        <div ref={bottom}/>
      </div>
      <form className="chat-compose" onSubmit={submit}>
        {error && <p className="error" role="alert">{error}</p>}
        {offline && <p className="muted">Агенту нужно подключение к интернету.</p>}
        <textarea aria-label="Сообщение агенту" placeholder={waitingDecision ? 'Выберите действие в карточке предложения' : awaitingClarification ? 'Ответьте на уточняющий вопрос…' : 'Спросите по заметкам или задачам…'} rows={2} maxLength={4000} value={question} disabled={!!busy || waitingDecision} onChange={event => setQuestion(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}/>
        <div className="compose-tools"><small>Приватные заметки не участвуют в ответах</small><button className="primary" disabled={!question.trim() || !!busy || waitingDecision || offline}>Отправить <Icon name="arrow"/></button></div>
      </form>
    </div>
    {filters.panel}
  </section>;
}
