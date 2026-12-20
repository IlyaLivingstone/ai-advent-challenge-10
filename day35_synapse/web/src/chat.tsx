import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, type AgentChange, type AgentDecision, type AgentNoteEdit, type AgentProposal, type AgentReply, type AgentStep, type Citation,
  type ConversationEvent, type ConversationSummary, type ConversationTurn, type Filters, type TaskWrite, type UserTask } from '../../contract/generated/ts/api';
import { ConversationHttpError, message, stream } from './api';
import { CHAT_TIMEOUT_MS, chatIssue, interrupted, type ChatIssue } from './chat-reliability';
import type { Store } from './data';
import { Icon } from './icons';
import { tagsOf } from './library';
import { SynapsePanel, type MapFocus } from './synapse-panel';
import { accumulateRag, chunkKey, isChunkRef, isRagEvent, type ChunkRef, type SynapseSelection, type SynapseTrace } from './synapse-model';
import './agent.css';
import './synapse-panel.css';

const newId = () => crypto.randomUUID();
const deadline = (proposal: AgentProposal) => Date.parse(proposal.expiresAt);
const priority = { LOW: 'Низкий', NORMAL: 'Обычный', HIGH: 'Высокий' };
const toolNames: Record<string, string> = {
  search_notes: 'Поиск по заметкам', list_tasks: 'Список задач', count_tasks: 'Подсчёт задач',
  create_task: 'Подготовка новой задачи', update_task: 'Подготовка изменения задачи',
  batch_tasks: 'Групповое изменение задач', create_note: 'Подготовка заметки',
};
const statusNames: Record<AgentReply['status'], string> = {
  ANSWER: 'SECOND BRAIN', CLARIFY: 'Нужно уточнение', PROPOSAL: 'Предложение',
  CONFIRMED: 'Изменение сохранено', CANCELLED: 'Предложение отменено', ERROR: 'Ошибка',
};
const examples = ['Что я записал о проекте?', 'Сколько у меня открытых задач?', 'Покажи задачи на сегодня'];
type Turn = { id: string; question: string; text: string; steps: AgentStep[]; citations: Citation[]; reply?: AgentReply; note?: string };
type Pending = { turnId: string; proposal: AgentProposal; selected?: string[]; draft?: AgentNoteEdit; retry?: AgentDecision };
type Request = { kind: 'turn' | 'decision' | 'history'; controller: AbortController };
type TraceState = { turnId: string; trace: SynapseTrace; sources: ReadonlyMap<string, ChunkRef> };
const citationKey = ({ id, version, quote }: Citation) => JSON.stringify([id, version, quote]);
const restored = (item: ConversationTurn): Turn => ({ id: newId(), question: item.question, text: '', steps: [], citations: [], reply: item.reply });
function validChange(change: AgentChange | AgentProposal): change is AgentChange {
  return !!change?.taskId && !!change.after && (change.action === 'CREATE_TASK' && !change.before ||
    change.action === 'UPDATE_TASK' && change.before?.id === change.taskId);
}
function proposalOf(turn: Turn | undefined): Pending | null {
  const proposal = turn?.reply?.status === 'PROPOSAL' ? turn.reply.proposal : undefined;
  if (!turn || !proposal?.id || !Number.isFinite(deadline(proposal))) return null;
  const { changes, note } = proposal;
  if (changes != null && (!Array.isArray(changes) || changes.length > 10 || !changes.every(validChange) ||
    new Set(changes.map(item => item.taskId)).size !== changes.length)) return null;
  const selected = changes?.map(item => item.taskId);
  if (proposal.action === 'CREATE_NOTE') {
    if (!note?.id || typeof note.title !== 'string' || typeof note.text !== 'string' || proposal.taskId || proposal.after || proposal.before ||
      changes?.some(item => item.action !== 'CREATE_TASK' || item.after.noteId !== note.id || typeof item.after.title !== 'string')) return null;
    return { turnId: turn.id, proposal, selected: selected ?? [], draft: {
      title: note.title, text: note.text, taskTitles: changes?.map(item => item.after.title) ?? [],
    } };
  }
  if (note || !validChange(proposal) || changes && (changes.length < 2 || changes[0].taskId !== proposal.taskId ||
    changes.some(item => item.action !== proposal.action))) return null;
  return { turnId: turn.id, proposal, selected };
}

// Keep unchecked titles in the draft; the wire format only includes selected rows in proposal order.
function noteEditOf({ draft, selected, proposal }: Pending): AgentNoteEdit | undefined {
  if (!draft) return;
  return { title: draft.title.trim(), text: draft.text.trim(), taskTitles: draft.taskTitles
    .filter((_, index) => selected?.includes(proposal.changes![index].taskId)).map(title => title.trim()) };
}
function noteProblem(edit: AgentNoteEdit) {
  if (!edit.title || edit.title.length > 500) return 'Укажите название заметки (до 500 символов).';
  if (!edit.text || edit.text.length > 50_000) return 'Добавьте текст заметки (до 50 000 символов).';
  if (edit.taskTitles.some(title => !title || title.length > 2000)) return 'Укажите названия выбранных задач (до 2000 символов).';
  if (new Set(edit.taskTitles).size !== edit.taskTitles.length) return 'Названия выбранных задач не должны повторяться.';
}

function Step({ step, status }: { step: AgentStep; status?: AgentReply['status'] }) {
  const resolved = status === 'CONFIRMED' || status === 'CANCELLED';
  const decided = resolved && step.success && (['create_task', 'update_task', 'batch_tasks', 'create_note'].includes(step.tool) || /требуется подтверждение/i.test(step.summary));
  return <li><span className={step.success ? 'muted' : 'error'}>{step.success ? 'Готово' : 'Ошибка'} · {decided ? 'Решение по предложению' : toolNames[step.tool] ?? 'Инструмент'}</span>
    <div>{decided ? status === 'CANCELLED' ? 'Изменения отменены.' : 'Подтверждённые изменения сохранены.' : step.summary}</div></li>;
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
    toggle: <button className="chat-filter" aria-label="Фильтры" title="Фильтры" data-active={!!(tags || category || favorite || archive || from || to)} aria-expanded={expanded} onClick={toggle}><Icon name="filter"/><span>Фильтры</span></button>,
    panel: <aside className={`chat-filters ${expanded ? 'expanded' : ''}`} aria-label="Фильтры чата"><header><Icon name="filter"/><h2>Фильтры</h2></header><p>Ограничьте круг источников для следующего вопроса.</p><label>Теги<input value={tags} placeholder="Через запятую" onChange={event => setTags(event.target.value)}/></label><label>Категория<input value={category} placeholder="Все категории" onChange={event => setCategory(event.target.value)}/></label><label>Создано с<input value={from} type="date" onChange={event => setFrom(event.target.value)}/></label><label>Создано по<input value={to} type="date" onChange={event => setTo(event.target.value)}/></label><label className="check"><input type="checkbox" checked={favorite} onChange={event => setFavorite(event.target.checked)}/> Только избранные</label><label className="check"><input type="checkbox" checked={archive} onChange={event => setArchive(event.target.checked)}/> Включить архив</label><button className="text-button" onClick={() => { setTags(''); setCategory(''); setFrom(''); setTo(''); setFavorite(false); setArchive(false); }}>Сбросить фильтры</button></aside>,
  };
}
function ChatSources({ citations, open, onFocus }: { citations: Citation[]; open(id: string): void; onFocus(citation: Citation): void }) {
  return citations.length > 0 && <div className="sources"><strong>Источники</strong>{citations.map((citation, i) => <div className="synapse-source" key={`${citation.id}:${i}`}>
    <button className="hit" onClick={() => open(citation.id)}><strong>{i + 1}. {citation.title}</strong><span>«{citation.quote}»</span><Icon name="arrow"/></button>
    <button type="button" className="text-button synapse-source-focus" aria-label={`На карте: ${citation.title}`} onClick={() => onFocus(citation)}>На карте</button>
  </div>)}</div>;
}
function TaskSnapshot({ proposal, labelNote, compact }: { proposal: AgentChange; labelNote(id: string): string; compact?: boolean }) {
  const fields: [string, (task: TaskWrite | UserTask) => string][] = [
    ['Название', x => x.title], ['Описание', x => x.description || '—'], ['Срок', x => x.dueDate ? x.dueDate.split('-').reverse().join('.') : 'Без срока'],
    ['Приоритет', x => priority[x.priority]], ['Состояние', x => x.done ? 'Выполнена' : 'Не выполнена'],
    ['Связанная заметка', x => x.noteId ? labelNote(x.noteId) : 'Нет связи'],
  ];
  return <dl className={`agent-fields${proposal.before ? ' comparing' : ''}`}>
    {fields.map(([name, value]) => {
      const before = proposal.before ? value(proposal.before) : null;
      const after = value(proposal.after);
      const changed = before !== null && (before !== after || name === 'Связанная заметка' && proposal.before?.noteId !== proposal.after.noteId);
      if (compact && (before === null ? name === 'Название' : !changed)) return null;
      return <div key={name} className={changed ? 'changed' : undefined}>
        <dt>{name}</dt>{before !== null && <dd><small>До</small>{before}</dd>}
        <dd>{before !== null && <small>После</small>}{after}</dd>
      </div>;
    })}
  </dl>;
}

function NoteDraft({ draft, changes, selected, disabled, update, toggle }: {
  draft: AgentNoteEdit; changes: AgentChange[]; selected: string[]; disabled: boolean;
  update(value: AgentNoteEdit): void; toggle(id: string, checked: boolean): void;
}) {
  return <div className="agent-note">
    <label>Название заметки<input disabled={disabled} maxLength={500} value={draft.title}
      onChange={event => update({ ...draft, title: event.target.value })}/></label>
    <label>Текст заметки<textarea rows={3} disabled={disabled} maxLength={50_000} value={draft.text}
      onChange={event => update({ ...draft, text: event.target.value })}/></label>
    {!!changes.length && <strong>Связанные задачи · {selected.length} из {changes.length}</strong>}
    {changes.map(({ taskId, after }, index) => {
      const checked = selected.includes(taskId);
      return <div className="agent-note-task" key={taskId}>
        <label><input type="checkbox" aria-label={`Включить задачу ${index + 1}`} checked={checked} disabled={disabled}
          onChange={event => toggle(taskId, event.target.checked)}/></label>
        <textarea rows={2} aria-label={`Название задачи ${index + 1}`} maxLength={2000} disabled={disabled || !checked}
          value={draft.taskTitles[index]} onChange={event => update({ ...draft,
            taskTitles: draft.taskTitles.map((title, i) => i === index ? event.target.value : title) })}/>
        {after.description && <small>{after.description}</small>}
        {(after.dueDate || after.priority !== 'NORMAL' || after.done) && <small>{[
          after.dueDate?.split('-').reverse().join('.'), after.priority !== 'NORMAL' && `${priority[after.priority]} приоритет`,
          after.done && 'Выполнена',
        ].filter(Boolean).join(' · ')}</small>}
      </div>;
    })}
  </div>;
}

export function Chat({ store, open, network, visible, labelNote, mapRevision }: {
  store: Store; open(id: string): void; network: string; visible: boolean; labelNote(id: string): string; mapRevision: string;
}) {
  // Retain the former notes-chat key so the last legacy thread is also discoverable on upgrade.
  const key = `${store.name}:thread`;
  const [thread, setThread] = useState(() => localStorage.getItem(key) || newId());
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [busy, setBusy] = useState<Request['kind'] | null>(null);
  const [error, setError] = useState('');
  const [issue, setIssue] = useState<ChatIssue | null>(null);
  const [, recheckRetry] = useState(0);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [expired, setExpired] = useState(false);
  const [panel, setPanel] = useState<'history' | 'filters' | null>(null);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [history, setHistory] = useState<{ items?: ConversationSummary[]; error?: string }>({});
  const [synapse, setSynapse] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [trace, setTrace] = useState<TraceState>();
  const [focus, setFocus] = useState<MapFocus>();
  const sheetId = useId();
  const sheetBody = useRef<HTMLDivElement>(null);
  const sheetHandle = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; x: number; y: number }>(null);
  const suppressClick = useRef(false);
  const request = useRef<Request | null>(null);
  const drafts = useRef(new Map<string, string>());
  const initialized = useRef(false);
  const messages = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const historyOpen = panel === 'history';
  const filters = useChatFilters(panel === 'filters', () => setPanel(panel === 'filters' ? null : 'filters'));
  const offline = !navigator.onLine || network === 'offline';
  const clarification = turns.at(-1)?.reply?.status === 'CLARIFY';
  const waitingDecision = !!pending && (!!pending.retry || !readOnly && !expired);
  const coolingDown = (issue?.retryAt ?? 0) > Date.now();
  const last = turns.at(-1);
  const lastCitations = last?.reply?.citations ?? last?.citations;
  const lastSources = trace && last?.id === trace.turnId ? trace.sources : undefined;
  const activeCitations = useMemo((): SynapseSelection[] => lastCitations?.map(item =>
    lastSources?.get(citationKey(item)) ?? { noteId: item.id, version: item.version }) ?? [], [lastCitations, lastSources]);

  function showSheet(value: boolean) {
    if (!value) {
      const current = document.activeElement;
      if (current instanceof HTMLElement && sheetBody.current?.contains(current)) {
        current.blur();
        sheetHandle.current?.focus({ preventScroll: true });
      }
    }
    setSheetOpen(value);
  }
  function switchMode(value: boolean) {
    if (value === synapse) return;
    if (document.activeElement === input.current) input.current?.blur();
    setPanel(null); setSynapse(value); showSheet(false);
  }
  function focusCitation(turn: Turn, citation: Citation) {
    const ref = trace?.turnId === turn.id ? trace.sources.get(citationKey(citation)) : undefined;
    setFocus({ selection: ref ?? { noteId: citation.id, version: citation.version }, citation });
    setPanel(null); setSynapse(true); showSheet(false);
  }
  function focusNode(selection: SynapseSelection) {
    const key = selection.ordinal === undefined ? undefined : chunkKey({ ...selection, ordinal: selection.ordinal });
    const quote = lastCitations?.find(item => {
      // Restored conversations retain citations but not the live chunk trace.
      if (key === undefined) return item.id === selection.noteId && item.version === selection.version;
      const ref = lastSources?.get(citationKey(item));
      return ref && chunkKey(ref) === key;
    });
    setFocus({ selection, citation: quote });
  }

  useEffect(() => {
    const remaining = (issue?.retryAt ?? 0) - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => recheckRetry(value => value + 1), remaining);
    return () => clearTimeout(timer);
  }, [issue?.retryAt]);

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
  // Keep the composer above Safari's keyboard without changing the layout of other screens.
  useLayoutEffect(() => {
    const shell = messages.current?.closest<HTMLElement>('.app-shell');
    if (!visible || !shell) return;
    const viewport = window.visualViewport;
    const mobile = matchMedia(synapse ? '(max-width: 740px), (pointer: coarse) and (max-width: 1000px)' : '(max-width: 740px)');
    // iOS may leave the document scrolled even after visualViewport has recovered.
    // Only the message list, not the document, should scroll in mobile chat.
    const restorePage = () => {
      if (mobile.matches && viewport?.scale === 1 && !shell.classList.contains('keyboard-open')
          && (window.scrollY !== 0 || viewport.offsetTop !== 0)) window.scrollTo(0, 0);
    };
    const update = () => {
      if (!viewport || viewport.scale !== 1) return;
      shell.style.setProperty('--chat-height', `${viewport.height}px`);
      shell.style.setProperty('--chat-offset', `${viewport.offsetTop}px`);
      shell.classList.toggle('keyboard-open', window.innerHeight - viewport.height > 100);
      restorePage();
    };
    // WebKit can deliver resize before the keyboard animation settles, without a final event.
    // Re-read the visible area even if the user hasn't typed (or taps an already focused field).
    let frame = 0;
    const settle = (event: Event) => {
      if (!mobile.matches || !viewport || !(event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement)) return;
      cancelAnimationFrame(frame);
      const until = performance.now() + 800;
      const measure = () => {
        update();
        if (performance.now() < until) frame = requestAnimationFrame(measure);
      };
      frame = requestAnimationFrame(measure);
    };
    update();
    shell.addEventListener('focusin', settle);
    shell.addEventListener('focusout', settle);
    shell.addEventListener('click', settle);
    window.addEventListener('scroll', restorePage, { passive: true });
    window.addEventListener('resize', update);
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    return () => {
      cancelAnimationFrame(frame);
      shell.removeEventListener('focusin', settle);
      shell.removeEventListener('focusout', settle);
      shell.removeEventListener('click', settle);
      window.removeEventListener('scroll', restorePage);
      window.removeEventListener('resize', update);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      shell.style.removeProperty('--chat-height'); shell.style.removeProperty('--chat-offset');
      shell.classList.remove('keyboard-open');
    };
  }, [visible, synapse]);
  useLayoutEffect(() => {
    const field = input.current;
    if (!visible || !field) return;
    const grow = () => {
      if (!field.getClientRects().length) return;
      field.style.height = '';
      field.style.height = `${field.scrollHeight + 2}px`;
    };
    grow(); window.addEventListener('resize', grow);
    return () => window.removeEventListener('resize', grow);
  }, [visible, question, synapse, sheetOpen]);
  useLayoutEffect(() => {
    const list = messages.current;
    if (!visible || !list) return;
    const resize = new ResizeObserver(() => {
      // When the keyboard opens on a proposal field, keep that row in view, not the last message.
      const field = list.querySelector('.agent-note :focus');
      if (field) {
        const row = field.getBoundingClientRect(), view = list.getBoundingClientRect();
        if (row.top < view.top) list.scrollTop += row.top - view.top - 8;
        else if (row.bottom > view.bottom) list.scrollTop += row.bottom - view.bottom + 8;
      } else if (follow.current) list.scrollTop = list.scrollHeight;
    });
    resize.observe(list);
    return () => resize.disconnect();
  }, [visible, synapse, sheetOpen]);
  useLayoutEffect(() => {
    const list = messages.current;
    if (!visible || !list || !follow.current) return;
    list.scrollTop = list.scrollHeight;
    const card = list.querySelector('.chat-turn:last-of-type .agent-proposal');
    if (card && card.getBoundingClientRect().top < list.getBoundingClientRect().top) {
      list.scrollTop += card.getBoundingClientRect().top - list.getBoundingClientRect().top - 8;
      follow.current = false;
    }
  }, [turns, visible, busy, synapse, sheetOpen]);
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

  async function run(kind: Request['kind'], work: (signal: AbortSignal) => Promise<void>, fail: (reason: unknown, timeout: boolean) => void) {
    const controller = new AbortController();
    const active = { kind, controller };
    request.current = active;
    setBusy(kind); setError('');
    const timeout = setTimeout(() => controller.abort(new DOMException('Deadline reached', 'TimeoutError')), kind === 'history' ? 30_000 : CHAT_TIMEOUT_MS);
    const cancelled = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }));
    try { await Promise.race([work(controller.signal), cancelled]); }
    catch (reason) { if (request.current === active) fail(reason, controller.signal.reason?.name === 'TimeoutError'); }
    finally {
      clearTimeout(timeout);
      if (request.current === active) { request.current = null; setBusy(null); }
    }
  }
  function loadThread(id: string, reconcile = false) {
    follow.current = true;
    setHistoryFailed(false);
    void run('history', async signal => {
      const result = await store.api.conversationHistory(id, signal);
      signal.throwIfAborted();
      const items = result.map(restored);
      const mode = result.at(-1)?.readOnly ?? false;
      setTurns(items); setReadOnly(mode); recordPending(mode ? null : proposalOf(items.at(-1)));
      if (reconcile) {
        // A terminal response may have reached durable history but not this client.
        // If a new stored turn matches the draft, do not offer that draft for replay.
        if (result.length > turns.filter(turn => turn.reply).length && result.at(-1)?.question === question.trim()) {
          setQuestion(''); drafts.current.delete(id);
        }
        setIssue(null);
      }
    }, reason => { setHistoryFailed(true); setError(message(reason, 'Не удалось загрузить диалог.')); });
  }
  useEffect(() => {
    if (!visible || offline || initialized.current) return;
    initialized.current = true;
    if (localStorage.getItem(key) === thread) loadThread(thread);
  }, [visible, offline, thread, key]);

  function selectThread(next?: string) {
    if (request.current?.kind === 'decision' || pending?.retry) return;
    if (next === thread) { if (!request.current) loadThread(thread, !!issue?.checkHistory); setPanel(null); return; }
    cancelRequest();
    initialized.current = true;
    const selected = next ?? newId();
    if (question) drafts.current.set(thread, question); else drafts.current.delete(thread);
    setThread(selected); setTurns([]); setQuestion(drafts.current.get(selected) ?? ''); setError(''); setBusy(null);
    if (!coolingDown) setIssue(null);
    setPanel(null); setTrace(undefined); setFocus(undefined); setHistoryFailed(false); recordPending(null);
    if (next) { localStorage.setItem(key, next); loadThread(next); }
    else localStorage.removeItem(key);
  }
  function patchTurn(id: string, update: (turn: Turn) => Turn) {
    setTurns(items => items.map(item => item.id === id ? update(item) : item));
  }
  function patchTrace(turnId: string, update: (state: TraceState) => TraceState) {
    setTrace(state => state?.turnId === turnId ? update(state) : state);
  }
  function finishTrace(turnId: string, status: SynapseTrace['status']) {
    patchTrace(turnId, state => ({ ...state, trace: { ...state.trace, status } }));
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const text = question.trim();
    if (!text || request.current || offline || historyFailed || pending?.retry || (issue?.retryAt ?? 0) > Date.now() ||
      !readOnly && pending && deadline(pending.proposal) > Date.now()) return;
    if (filters.invalid) { setError('Начало периода не может быть позже окончания.'); return; }
    const turn = { id: newId(), question: text, text: '', steps: [], citations: [] };
    follow.current = true;
    setPanel(null); setIssue(null); recordPending(null);
    setFocus(undefined); setTrace({ turnId: turn.id, trace: { retrieved: [], context: [], status: 'running' }, sources: new Map() });
    setTurns(items => [...items.filter(item => item.reply || item.question !== text), turn]);
    void run('turn', async signal => {
      let terminal = false;
      const response = await store.api.conversationStream({ threadId: thread, question: text, readOnly,
        filters: filters.values(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }, signal);
      await stream<unknown>(response, packet => {
        if (signal.aborted) return false;
        if (!packet || typeof packet !== 'object' || !('type' in packet)) return;
        if (packet.type === 'rag') {
          if (isRagEvent(packet)) patchTrace(turn.id, state => ({ ...state, trace: accumulateRag(state.trace, packet) }));
          return;
        }
        const event = packet as ConversationEvent & { code?: string; retryAfterSeconds?: number; chunk?: unknown };
        if (event.type === 'step' && event.step) {
          const step = event.step;
          patchTurn(turn.id, item => ({ ...item, steps: [...item.steps, step] }));
        } else if (event.type === 'source' && event.citation) {
          const citation = event.citation;
          const ref = event.chunk;
          if (isChunkRef(ref) && ref.noteId === citation.id && ref.version === citation.version) {
            patchTrace(turn.id, state => {
              if (state.sources.size >= 24) return state;
              const sources = new Map(state.sources);
              sources.set(citationKey(citation), { noteId: ref.noteId, version: ref.version, ordinal: ref.ordinal });
              return { ...state, sources };
            });
          }
          patchTurn(turn.id, item => item.citations.some(x => x.id === citation.id && x.quote === citation.quote) ? item : { ...item, citations: [...item.citations, citation] });
        } else if (event.type === 'delta') {
          patchTurn(turn.id, item => ({ ...item, text: item.text + (event.text ?? '') }));
        } else if (event.type === 'error') {
          terminal = true;
          finishTrace(turn.id, 'error');
          patchTurn(turn.id, item => ({ ...item, note: 'Ответ не завершён.' }));
          setIssue(chatIssue(event.code, event.text, event.retryAfterSeconds));
          return false;
        } else if (event.type === 'done') {
          const reply = event.reply;
          if (!reply || reply.threadId !== thread || !['ANSWER', 'CLARIFY', 'PROPOSAL'].includes(reply.status)) throw new Error('Invalid conversation result');
          const next = { ...turn, reply };
          const proposal = proposalOf(next);
          if (reply.status === 'PROPOSAL' && (readOnly || !proposal)) throw new Error('Invalid conversation proposal');
          terminal = true;
          finishTrace(turn.id, 'done');
          patchTurn(turn.id, () => next);
          recordPending(proposal);
          setQuestion(''); drafts.current.delete(thread);
          localStorage.setItem(key, thread);
          setHistoryRefresh(value => value + 1);
          return false;
        }
      }, false, ['rag']);
      if (!terminal) throw new Error('Incomplete conversation stream');
    }, (reason, timeout) => {
      finishTrace(turn.id, 'error');
      patchTurn(turn.id, item => ({ ...item, note: 'Ответ не завершён.' }));
      setIssue(reason instanceof ConversationHttpError
        ? chatIssue(reason.problem.code, reason.problem.message, reason.retryAfter, Date.now(), reason.status)
        : interrupted(timeout));
    });
  }
  function stop() {
    if (request.current?.kind !== 'turn') return;
    cancelRequest(); setBusy(null);
    if (trace) finishTrace(trace.turnId, 'cancelled');
    setTurns(items => items.map((item, index) => index === items.length - 1 && !item.reply ? { ...item, note: 'Ответ остановлен.' } : item));
  }
  function decide(active: Pending, decision: AgentDecision) {
    if (request.current || offline || pending?.proposal.id !== active.proposal.id || decision === 'CONFIRM' && readOnly) return;
    if (active.retry ? active.retry !== decision : deadline(active.proposal) <= Date.now()) return;
    const { proposal, turnId } = active;
    const selectedTaskIds = decision === 'CONFIRM' ? active.selected : undefined;
    const noteEdit = decision === 'CONFIRM' ? noteEditOf(active) : undefined;
    if (decision === 'CONFIRM' && (proposal.action === 'CREATE_NOTE'
      ? !noteEdit || noteProblem(noteEdit) || noteEdit.taskTitles.length !== selectedTaskIds?.length
      : proposal.changes && !selectedTaskIds?.length)) return;
    const apply = (reply: AgentReply) => {
      follow.current = true;
      recordPending(null);
      patchTurn(turnId, turn => ({ ...turn, reply: { ...reply, steps: reply.steps.length ? reply.steps : turn.reply!.steps, citations: turn.reply!.citations } }));
    };
    const validDecision = (reply: AgentReply) => {
      if (reply.threadId !== thread) return false;
      if (decision === 'CANCEL') return reply.status === 'CANCELLED';
      if (reply.status !== 'CONFIRMED') return false;
      if (noteEdit && (!reply.note || reply.note.id !== proposal.note?.id || reply.tasks?.some(task => task.noteId !== reply.note!.id))) return false;
      if (noteEdit && !selectedTaskIds?.length) return !reply.tasks?.length;
      if (!selectedTaskIds) return reply.task?.id === proposal.taskId;
      return reply.tasks?.length === selectedTaskIds.length && selectedTaskIds.every(id => reply.tasks?.some(task => task.id === id));
    };
    void run('decision', async signal => {
      try {
        const reply = await store.api.agentDecision({ threadId: thread, proposalId: proposal.id, decision, selectedTaskIds, noteEdit }, signal);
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
          ? 'Сервер не принял повтор. Перед новым предложением проверьте историю, заметки и задачи: исход операции не подтверждён.'
          : 'Предложение недоступно: оно могло истечь или данные уже изменились. Попросите подготовить новое.');
      } else {
        recordPending({ ...active, retry: decision });
        setError(message(reason, 'Сервер не подтвердил результат. Проверьте сохранённые данные или повторите только то же решение.'));
      }
    });
  }
  const cannotSwitch = busy === 'decision' || !!pending?.retry;
  return <section className={`chat-layout agent-layout${synapse ? ' synapse-active' : ''}`} onKeyDown={event => {
    if (event.key !== 'Escape') return;
    if (panel) setPanel(null);
    else if (synapse && sheetOpen) showSheet(false);
  }}>
    <div className="chat-main">
      <header className="chat-heading">
        <div className="heading"><h1>Чат</h1><p>Заметки, задачи и действия с подтверждением</p>
          <button className="mobile-only chat-status" onClick={() => store.sync()} title="Обновить данные"><span className={`dot ${network}`}/>{offline ? 'Без сети' : network === 'error' ? 'Ошибка связи' : network === 'online' ? 'В сети' : 'Подключение'}</button>
        </div>
        <div className="synapse-modes" role="group" aria-label="Режим чата">
          <button type="button" aria-pressed={!synapse} onClick={() => switchMode(false)}>Диалог</button>
          <button type="button" aria-pressed={synapse} onClick={() => switchMode(true)}>Synapse</button>
        </div>
        <div className="actions">{filters.toggle}<button aria-label="История" title="История" aria-expanded={historyOpen} onClick={() => setPanel(historyOpen ? null : 'history')} disabled={cannotSwitch}><Icon name="history"/><span>История</span></button><button aria-label="Новый диалог" title="Новый диалог" onClick={() => selectThread()} disabled={cannotSwitch}><Icon name="plus"/><span>Новый диалог</span></button></div>
        {historyOpen && <aside className="chat-history" aria-label="История диалогов">
          <div className="history-heading"><h2>История диалогов</h2><button className="text-button" aria-label="Закрыть историю" onClick={() => setPanel(null)}>×</button></div>
          {history.error ? <><p className="error" role="alert">{history.error}</p><button disabled={offline} onClick={() => setHistoryRefresh(value => value + 1)}>Повторить</button></> : history.items ?
            history.items.length ? history.items.map(item => <button className="history-row" key={item.threadId} aria-current={item.threadId === thread ? 'true' : undefined}
              disabled={cannotSwitch} onClick={() => selectThread(item.threadId)}><strong>{item.title}</strong><time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString('ru-RU')}</time></button>) : <p className="muted">Сохранённых диалогов пока нет.</p> : <p className="muted" role="status">Загрузка истории…</p>}
        </aside>}
      </header>
      <div className="synapse-stage">
      {synapse && visible && <SynapsePanel store={store} revision={mapRevision} offline={offline} trace={trace?.trace}
        citations={activeCitations} focus={focus} onFocus={next => next && !next.citation ? focusNode(next.selection) : setFocus(next)} onOpenNote={open}/>}
      <div className="synapse-sheet" data-expanded={sheetOpen}>
      {synapse && <button className="synapse-sheet-handle" ref={sheetHandle} type="button" aria-expanded={sheetOpen} aria-controls={sheetId}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          suppressClick.current = false;
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
          event.currentTarget.setPointerCapture(event.pointerId);
        }} onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}
        onPointerUp={event => {
          const start = drag.current;
          drag.current = null;
          if (!start || start.id !== event.pointerId) return;
          const dy = event.clientY - start.y;
          if (Math.abs(dy) > 24 && Math.abs(dy) > Math.abs(event.clientX - start.x)) {
            suppressClick.current = true;
            showSheet(dy < 0);
          }
        }} onClick={event => {
          if (suppressClick.current && event.detail !== 0) { suppressClick.current = false; return; }
          showSheet(!sheetOpen);
        }}><span aria-hidden="true"/>{sheetOpen ? 'Свернуть чат' : 'Открыть чат'}{!sheetOpen && busy === 'turn' ? ' · идёт ответ' : ''}</button>}
      <div className="synapse-sheet-body" id={sheetId} ref={sheetBody}>
      <div ref={messages} className="messages" aria-label="Диалог" role="log" aria-live="polite" onPointerDown={() => setPanel(null)}
        onScroll={event => { const list = event.currentTarget; follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48; }}>
        {!turns.length && !historyFailed && busy !== 'history' && <div className="chat-intro"><div className="emblem"><Icon name="spark"/></div><h2>Чем помочь?</h2><p>Спросите по своим заметкам или задачам. Изменения требуют вашего подтверждения.</p>
          <div className="chat-examples">{examples.map(text => <button key={text} disabled={!!busy || !!question} onClick={() => { setQuestion(text); input.current?.focus(); }}>{text}</button>)}</div></div>}
        {historyFailed && <button onClick={() => loadThread(thread, !!issue?.checkHistory)} disabled={offline || !!busy}>Повторить загрузку диалога</button>}
        {turns.map(turn => {
          const { reply } = turn;
          const steps = reply?.steps ?? turn.steps;
          const active = pending?.turnId === turn.id ? pending : undefined;
          const preview = active ?? proposalOf(turn);
          const proposal = preview?.proposal;
          const edit = active && noteEditOf(active);
          const problem = edit && noteProblem(edit);
          const locked = !active || !!busy || !!active.retry || expired || readOnly;
          const toggle = (taskId: string, checked: boolean) => {
            if (!active || locked || request.current) return;
            const selected = active.proposal.changes!.map(item => item.taskId).filter(id => id === taskId ? checked : active.selected?.includes(id));
            setPending({ ...active, selected });
          };
          return <div className="chat-turn" key={turn.id}>
            <article className="bubble user"><div className="eyebrow">ВЫ</div><p>{turn.question}</p></article>
            <article className={`bubble assistant${proposal?.changes || preview?.draft ? ' group-proposal' : ''}`}>
              <div className="eyebrow">{reply?.status === 'CONFIRMED' && reply.note ? 'Заметка создана' : reply?.status === 'CONFIRMED' && reply.tasks && reply.tasks.length > 1 ? 'Изменения сохранены' : statusNames[reply?.status ?? 'ANSWER']}</div>
              {(reply?.text || turn.text) && <p>{reply?.text ?? turn.text}</p>}
              {reply?.status === 'CONFIRMED' && reply.note && <div className="sources">
                <button className="hit" onClick={() => open(reply.note!.id)}><strong>{reply.note.title}</strong><span>Открыть заметку</span><Icon name="arrow"/></button>
                {!!reply.tasks?.length && <strong>Связанные задачи · {reply.tasks.length}</strong>}
              </div>}
              {reply?.status === 'CONFIRMED' && !!reply.tasks?.length && <ul className="agent-saved">{reply.tasks.map(task => <li key={task.id}>{task.title}</li>)}</ul>}
              {steps.length > 0 && <details className="agent-steps"><summary>Шаги · {steps.length}</summary><ol>{steps.map((step, index) => <Step key={index} step={step} status={reply?.status}/>)}</ol></details>}
              <ChatSources citations={reply?.citations ?? turn.citations} open={open} onFocus={citation => focusCitation(turn, citation)}/>
              {turn.note && <p className="muted">{turn.note}</p>}
              {proposal && <section className="agent-proposal" aria-label="Предложение агента">
                <h2>{preview.draft ? 'Новая заметка' : proposal.changes ? `Выбрано: ${active?.selected?.length ?? 0} из ${proposal.changes.length}` : proposal.action === 'CREATE_TASK' ? 'Создать задачу' : 'Изменить задачу'}</h2>
                <p className="muted">Действует до <time dateTime={proposal.expiresAt}>{new Date(proposal.expiresAt).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time></p>
                {preview.draft ? <NoteDraft draft={preview.draft} changes={proposal.changes ?? []} selected={preview.selected ?? []}
                  disabled={locked} toggle={toggle} update={draft => {
                    if (active && !locked && !request.current) setPending({ ...active, draft });
                  }}/> : proposal.changes ? proposal.changes.map(change => <div className="agent-change" key={change.taskId}>
                  <label className="check"><input type="checkbox" checked={!!active?.selected?.includes(change.taskId)}
                    disabled={locked} onChange={event => toggle(change.taskId, event.target.checked)}/><strong>{change.after.title}</strong></label>
                  {change.action === 'CREATE_TASK' && <small>Новая задача</small>}
                  <TaskSnapshot proposal={change} labelNote={labelNote} compact/>
                </div>) : validChange(proposal) && <TaskSnapshot proposal={proposal} labelNote={labelNote}/>}
                {active && <>
                  <p>{active.retry ? 'Результат не подтверждён. Не создавайте новое предложение, пока не проверите результат.' : expired ? 'Предложение истекло. Чтобы продолжить, запросите новое.' : readOnly ? 'Подтверждение недоступно в режиме «Только чтение».' : edit ? problem || 'Заметка не будет приватной. Она будет доступна ИИ.' : proposal.changes ? 'Сохранятся только выбранные изменения.' : 'Пока вы не подтвердите предложение, задача не изменится.'}</p>
                  <div className="agent-buttons">
                    {active.retry ? <button className="primary" disabled={!!busy || offline || readOnly && active.retry === 'CONFIRM'} onClick={() => decide(active, active.retry!)}>{active.retry === 'CONFIRM' ? 'Повторить подтверждение' : 'Повторить отмену'}</button> : <>
                      <button className="primary" disabled={locked || offline || (edit ? !!problem : active.selected?.length === 0)} onClick={() => decide(active, 'CONFIRM')}>
                        {edit ? edit.taskTitles.length ? `Создать заметку и задачи (${edit.taskTitles.length})` : 'Создать заметку' : active.selected ? `Подтвердить (${active.selected.length})` : 'Подтвердить'}
                      </button>
                      <button disabled={!!busy || offline || expired} onClick={() => decide(active, 'CANCEL')}>Отменить</button>
                    </>}
                  </div>
                </>}
              </section>}
            </article>
          </div>;
        })}
        {busy && <p className="muted" role="status">{busy === 'history' ? 'Загрузка диалога…' : busy === 'decision' ? 'Отправляем решение…' : 'Ждём ответ ИИ… Можно остановить запрос.'}</p>}
      </div>
      <form className="chat-compose" onSubmit={submit}>
        {error && <p className="error" role="alert">{error}</p>}
        {issue && <p className="error" role="alert"><strong>{issue.reason}</strong> {issue.next}{' '}
          {issue.retryAt !== undefined && (coolingDown ? <>Повтор доступен с <time dateTime={new Date(issue.retryAt).toISOString()}>{new Date(issue.retryAt).toLocaleString('ru-RU')}</time>.</> : 'Можно повторить сейчас вручную.')}
          {issue.checkHistory && <button className="text-button" type="button" disabled={!!busy || offline || coolingDown} onClick={() => loadThread(thread, true)}>Проверить историю</button>}</p>}
        {offline && <p className="muted">Для чата нужно подключение к интернету.</p>}
        {readOnly && <small className="mode-indicator">Только чтение · изменения отключены</small>}
        <label className="check chat-read-only" title="Только чтение"><input type="checkbox" aria-label="Только чтение" checked={readOnly} disabled={!!busy || !!pending?.retry} onChange={event => setReadOnly(event.target.checked)}/><Icon name="lock"/></label>
        <textarea ref={input} aria-label="Сообщение в чат" title="Приватные заметки не участвуют в ответах" placeholder={waitingDecision ? 'Проверьте предложение' : clarification ? 'Ответьте на уточняющий вопрос…' : 'Сообщение…'} rows={1} maxLength={4000} value={question} disabled={!!busy || waitingDecision || historyFailed} onFocus={() => setPanel(null)} onChange={event => setQuestion(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}/>
        <div className="compose-tools">{busy === 'turn' ? <button key="stop" type="button" aria-label="Остановить" title="Остановить" onClick={event => { event.preventDefault(); stop(); }}><Icon name="stop"/></button> : <button key="send" type="submit" className="primary" aria-label="Отправить" title="Отправить" disabled={!question.trim() || !!busy || coolingDown || waitingDecision || offline || historyFailed}><Icon name="arrow"/></button>}</div>
      </form>
      </div>
      </div>
      </div>
    </div>
    {filters.panel}
  </section>;
}
