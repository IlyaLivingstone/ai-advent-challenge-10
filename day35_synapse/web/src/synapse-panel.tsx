import { Component, lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Citation } from '../../contract/generated/ts/api';
import type { Store } from './data';
import { chunkKey, noteKey, type SynapseMap, type SynapseSelection, type SynapseTrace } from './synapse-model';

const Scene = lazy(() => import('./synapse-scene').then(module => ({ default: module.SynapseScene })));
export type MapFocus = { selection: SynapseSelection; citation?: Citation };

class SceneBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

type SettledMap = { revision: string; reload: number; map?: SynapseMap };

export function SynapsePanel({ store, revision, offline, trace, citations, focus, onFocus, onOpenNote }: {
  store: Store; revision: string; offline: boolean; trace?: SynapseTrace;
  citations: readonly SynapseSelection[]; focus?: MapFocus; onFocus(focus?: MapFocus): void; onOpenNote(id: string): void;
}) {
  const [reload, reloadMap] = useState(0);
  const [settled, setSettled] = useState<SettledMap>();
  const current = !offline && settled?.revision === revision && settled.reload === reload ? settled : undefined;
  const map = current?.map;
  useEffect(() => {
    setSettled(undefined);
    if (offline) return;
    const request = new AbortController();
    let active = true;
    // Batch a note sync (including index-ready signals) into a single refresh.
    let deadline = 0;
    const debounce = window.setTimeout(() => {
      deadline = window.setTimeout(() => { request.abort(); if (active) setSettled({ revision, reload }); }, 12_000);
      void store.api.getSynapseMap(request.signal).then(result => {
        if (active && !request.signal.aborted) setSettled({ revision, reload, map: result });
      }).catch(() => {
        if (active && !request.signal.aborted) setSettled({ revision, reload });
      }).finally(() => window.clearTimeout(deadline));
    }, 140);
    return () => { active = false; window.clearTimeout(debounce); window.clearTimeout(deadline); request.abort(); };
  }, [store, revision, offline, reload]);

  const chunkIds = useMemo(() => new Set(map?.chunks.map(chunkKey)), [map]);
  const selection = focus?.selection;
  const note = selection && map?.notes.find(item => item.noteId === selection.noteId && item.version === selection.version);
  const ordinal = selection?.ordinal;
  const selectedChunk = selection && ordinal !== undefined ? chunkKey({ ...selection, ordinal }) : undefined;
  const focusOnMap = note && (!selectedChunk || chunkIds.has(selectedChunk)) ? selection : undefined;
  const unavailable = trace ? new Set([...trace.retrieved, ...trace.context].map(chunkKey).filter(id => !chunkIds.has(id))).size : 0;
  const status = trace?.status === 'running' ? 'Ответ идёт' : trace?.status === 'cancelled' ? 'Ответ остановлен' :
    trace?.status === 'error' ? 'Ответ не завершён' : 'Ответ получен';

  return <section className="synapse-map" aria-label="Карта знаний Synapse">
    <header className="synapse-map-toolbar">
      <div><h2>Карта знаний</h2>{map && <small>Заметки: {map.notes.length} · Фрагменты: {map.chunks.length}{map.truncated ? ' · ограниченный срез' : ''}</small>}
        <small>Демо: локальный имитатор LLM</small></div>
      <button type="button" className="text-button" onClick={() => reloadMap(n => n + 1)} disabled={offline || !current} aria-label="Обновить карту">Обновить</button>
    </header>
    {trace && <div className="synapse-trace" role="status" aria-label="Трасса RAG">
      <span>{status}</span><span className="synapse-retrieved">Найдено: {trace.retrieved.length}</span><span className="synapse-context">В контексте: {trace.context.length}</span>
      {!!map && unavailable > 0 && <span>Вне карты: {unavailable}</span>}
      {trace.status === 'done' && !trace.retrieved.length && !trace.context.length && <span>Нет данных о поиске для этого ответа.</span>}
    </div>}
    <div className="synapse-render">
      {offline ? <div className="synapse-placeholder">Карта доступна при подключении к сети.</div> : !current ?
        <div className="synapse-placeholder" role="status">Загрузка карты…</div> : !map ?
          <div className="synapse-placeholder" role="alert"><p>Не удалось загрузить карту.</p><button type="button" onClick={() => reloadMap(n => n + 1)}>Повторить загрузку карты</button></div> : !map.notes.length ?
            <div className="synapse-placeholder"><p>На карте пока нет проиндексированных заметок.</p><small>Сохраните обычную заметку и дождитесь обработки.</small></div> :
            <SceneBoundary fallback={<div className="synapse-fallback"><p>3D-сцена недоступна. Заметки на карте:</p><ul>{map.notes.map(item =>
              <li key={noteKey(item.noteId, item.version)}><button type="button" onClick={() => onFocus({ selection: { noteId: item.noteId, version: item.version } })}>{item.title || 'Без названия'}</button></li>)}</ul></div>}>
              <Suspense fallback={<div className="synapse-placeholder" role="status">Загрузка 3D-сцены…</div>}>
                <Scene map={map} trace={trace} focus={focusOnMap} citations={citations} onSelect={item => onFocus({ selection: item })} onOpenNote={onOpenNote}/>
              </Suspense>
            </SceneBoundary>}
    {focus && <article className="synapse-card" aria-label={ordinal !== undefined ? 'Карточка фрагмента' : 'Карточка заметки'}>
      <header><div><h3>{note?.title || focus.citation?.title || 'Заметка'}</h3><small>{ordinal !== undefined ? `Фрагмент ${ordinal + 1} · ` : ''}Версия {focus.selection.version}</small></div>
        <button type="button" className="text-button" onClick={() => onFocus(undefined)} aria-label="Закрыть карточку">×</button></header>
      {focus.citation && <blockquote>{focus.citation.quote}</blockquote>}
      {map && !focusOnMap && <small>{note ? 'Фрагмент вне текущего среза.' : 'Этой версии заметки нет на карте.'}</small>}
      <button type="button" onClick={() => onOpenNote(focus.selection.noteId)}>Открыть заметку</button>
    </article>}
    </div>
  </section>;
}
