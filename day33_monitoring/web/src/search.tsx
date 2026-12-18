import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { HybridHit, HybridRequest } from './api';
import type { Store } from './data';
import { Icon } from './icons';

type Result = { request: HybridRequest; hits?: Map<string, HybridHit> };
type Fields = { id: string; title?: string | null; content: (string | null | undefined)[]; localOnly: boolean };

const normalized = (value: string) => value.normalize('NFKC').toLocaleLowerCase('ru')
  .replace(/(?<![\p{L}\p{N}_])(?:мос|mos)(?:\s*\.\s*)?(?:ру|ru)(?![\p{L}\p{N}_])/gu, 'mos.ru');

export function useHybridSearch<T>(api: Store['api'], online: boolean, params: HybridRequest,
  entries: T[], fields: (entry: T) => Fields) {
  const { scope, filter, today } = params;
  const query = params.query.trim();
  // Request identity also distinguishes A → B → A and reconnects with the same query.
  const request = useMemo(() => online && query && filter !== 'private' ? { query, scope, filter, today } : null,
    [online, query, scope, filter, today, api]);
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout>;
    const timer = setTimeout(async () => {
      timeout = setTimeout(() => { controller.abort(); setResult({ request }); }, 10000);
      try {
        const rows = await api.hybridSearch(request, controller.signal);
        if (!controller.signal.aborted) setResult({ request, hits: new Map(rows.map(row => [row.id, row])) });
      } catch {
        if (!controller.signal.aborted) setResult({ request });
      } finally { clearTimeout(timeout); }
    }, 500);
    return () => { clearTimeout(timer); clearTimeout(timeout); controller.abort(); };
  }, [api, request]);

  const current = request === result?.request ? result : undefined;
  const pending = !!request && !current;
  const fallback = !!current && !current.hits;
  const needle = normalized(query);
  const matches = (text?: string | null) => !!text && normalized(text).includes(needle);
  // Rank only already-filtered, locally present rows. Never import remote content or replace a draft.
  const visible = !query ? entries : entries.map(entry => {
    const { id, title, content, localOnly } = fields(entry);
    const hit = localOnly ? undefined : current?.hits?.get(id);
    const score = 60 * (hit?.semantic ?? 0) + (matches(title) ? 20 : 0)
      + (hit?.lexical ? 15 : 0) + (content.some(matches) ? 5 : 0);
    return { entry, score };
  }).filter(row => row.score > 0).sort((a, b) => b.score - a.score).map(row => row.entry);
  return { visible, pending, fallback, empty: !!query && !visible.length };
}

export function SearchResults({ search, children }: {
  search: { pending: boolean; fallback: boolean; empty: boolean }; children: ReactNode;
}) {
  return <>
    {(search.pending || search.fallback) && <div className="status" role="status">{search.pending ? 'Ищем…' : 'Доступен только поиск на устройстве'}</div>}
    {!search.empty ? children : !search.pending && <div className="empty list-empty"><Icon name="search"/><p>Нет результатов поиска</p></div>}
  </>;
}
