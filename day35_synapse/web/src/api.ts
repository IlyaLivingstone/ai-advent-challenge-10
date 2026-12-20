import { ApiError, BrainApi, type ConversationRequest, type Session, type StreamEvent, type Transport } from '../../contract/generated/ts/api';
import { parseSynapseMap } from './synapse-model';

export class ConversationHttpError extends ApiError {
  constructor(status: number, problem: ApiError['problem'], readonly retryAfter: string | null) { super(status, problem); }
}

const OWNER = 'day35-synapse:account';
const SIGNED_OUT = 'day35-synapse:signout-pending';
export type Identity = { userId: string; email: string };
export const message = (error: unknown, fallback: string) => {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Сессия истекла. Войдите снова.';
    if (error.status === 403) return 'Нет доступа. Проверьте код приглашения.';
    if (error.status === 404) return 'Запись не найдена или удалена.';
    if (error.status === 409) return 'Изменения конфликтуют с серверной версией.';
    if (error.status === 429) return 'Слишком много запросов. Попробуйте позже.';
  }
  return fallback;
};

function remembered(): Identity | null {
  try { return JSON.parse(localStorage.getItem(OWNER) ?? 'null'); }
  catch { return null; }
}
const identityOf = ({ userId, email }: Session): Identity => ({ userId, email });
let session: Session | null = null;
let epoch = 0;
let refreshing: Promise<Session> | undefined;
let expired: (() => void) | undefined;
const authApi = new BrainApi((url, init) => fetch(url, { ...init, credentials: 'same-origin', cache: 'no-store' }));
function authLock<T>(callback: () => Promise<T>): Promise<T> {
  return navigator.locks?.request('day35-synapse-auth', callback) ?? callback();
}
function refresh() {
  if (refreshing) return refreshing;
  const generation = epoch;
  refreshing = authLock(async () => {
    if (generation !== epoch || localStorage.getItem(SIGNED_OUT)) throw new DOMException('Session changed', 'AbortError');
    const next = await authApi.refresh('web', {});
    if (generation !== epoch || localStorage.getItem(SIGNED_OUT)) throw new DOMException('Session changed', 'AbortError');
    return next;
  }).finally(() => { refreshing = undefined; });
  return refreshing;
}
function revoke() {
  return authLock(async () => {
    if (!localStorage.getItem(SIGNED_OUT)) return;
    await authApi.logout('web', {});
    localStorage.removeItem(SIGNED_OUT);
  });
}
export function watchAuth(callback: () => void) {
  expired = callback;
  const onStorage = ({ key, oldValue, newValue }: StorageEvent) => {
    if (key === SIGNED_OUT && newValue || key === OWNER && oldValue !== newValue) {
      session = null; epoch++; callback();
    }
  };
  const onOnline = () => { if (localStorage.getItem(SIGNED_OUT)) void revoke().catch(() => undefined); };
  addEventListener('storage', onStorage); addEventListener('online', onOnline);
  return () => { expired = undefined; removeEventListener('storage', onStorage); removeEventListener('online', onOnline); };
}
export async function restore(): Promise<Identity | null> {
  if (localStorage.getItem(SIGNED_OUT)) {
    void revoke().catch(() => undefined);
    return null;
  }
  try {
    session = await refresh();
    const identity = identityOf(session);
    localStorage.setItem(OWNER, JSON.stringify(identity));
    return identity;
  } catch (error) {
    // An explicit server rejection must not unlock an offline account.
    if (error instanceof TypeError || error instanceof ApiError && error.status >= 500) return remembered();
    if (error instanceof ApiError && error.status === 401) localStorage.removeItem(OWNER);
    return null;
  }
}
export async function signIn(email: string, password: string, invite?: string): Promise<Identity> {
  await revoke();
  const next = await authLock(() => invite === undefined ? authApi.login('web', { email, password }) : authApi.register('web', { email, password, invite }));
  epoch++;
  session = next;
  const identity = identityOf(next);
  localStorage.setItem(OWNER, JSON.stringify(identity));
  return identity;
}
export function signOut() {
  epoch++; session = null;
  localStorage.setItem(SIGNED_OUT, '1'); localStorage.removeItem(OWNER);
  void revoke().catch(() => undefined);
}
export type HybridRequest = { query: string; scope: 'notes' | 'tasks'; filter: string; today: string };
export type HybridHit = { id: string; semantic: number; lexical: boolean };

export function accountApi(owner: string) {
  const authorized: Transport = async (url, init) => {
    const generation = epoch;
    const check = () => {
      init.signal?.throwIfAborted();
      if (epoch !== generation || remembered()?.userId !== owner || localStorage.getItem(SIGNED_OUT)) {
        throw new DOMException('Account changed', 'AbortError');
      }
    };
    const renew = async () => {
      try {
        const next = await refresh(); check();
        if (next.userId !== owner) throw new ApiError(401, { code: 'ACCOUNT', message: 'Account changed' });
        session = next;
      } catch (error) {
        if (epoch === generation && error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          session = null; epoch++; localStorage.removeItem(OWNER); expired?.();
        }
        throw error;
      }
    };
    check();
    if (session?.userId !== owner) await renew();
    const send = () => {
      check();
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${session!.accessToken}`);
      return fetch(url, { ...init, credentials: 'same-origin', cache: 'no-store', headers });
    };
    const token = session!.accessToken;
    const first = await send(); check();
    if (first.status !== 401) return first;
    void first.body?.cancel().catch(() => undefined);
    if (session?.accessToken === token) await renew();
    const second = await send(); check();
    return second;
  };
  return Object.assign(new BrainApi(authorized), {
    // The generated client intentionally does not expose response headers on Problem.
    async conversationStream(body: ConversationRequest, signal?: AbortSignal): Promise<Response> {
      const response = await authorized('/api/v1/conversations/stream', {
        method: 'POST', headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json', 'X-Synapse-Trace': '1' },
        body: JSON.stringify(body), signal, redirect: 'error',
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => undefined);
        throw new ConversationHttpError(response.status, {
          code: typeof problem?.code === 'string' ? problem.code : 'HTTP',
          message: typeof problem?.message === 'string' ? problem.message : '',
        }, response.headers.get('Retry-After'));
      }
      return response;
    },
    async getSynapseMap(signal: AbortSignal) {
      const response = await authorized('/api/v1/synapse/map', { method: 'GET', headers: { Accept: 'application/json' }, signal, redirect: 'error' });
      if (!response.ok) throw new Error('Synapse unavailable');
      return parseSynapseMap(await response.json());
    },
    async hybridSearch(body: HybridRequest, signal: AbortSignal): Promise<HybridHit[]> {
      const response = await authorized('/api/v1/search/hybrid', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
      });
      if (!response.ok) throw new Error('Search unavailable');
      return response.json();
    },
  });
}

export async function stream<Event = StreamEvent>(response: Response, receive: (event: Event) => boolean | void, flushEof = true,
    optionalEvents: readonly string[] = []) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty stream');
  const decoder = new TextDecoder();
  let rest = '', name = '', data: string[] = [];
  const line = (value: string) => {
    const text = value.endsWith('\r') ? value.slice(0, -1) : value;
    if (text.startsWith('data:')) data.push(text.slice(5).replace(/^ /, ''));
    else if (text.startsWith('event:')) name = text.slice(6).replace(/^ /, '');
    if (!text) {
      const optional = optionalEvents.includes(name);
      name = '';
      if (!data.length) return;
      const json = data.join('\n'); data = [];
      if (optional && json.length > 16_384) return;
      let payload: Event;
      try { payload = JSON.parse(json) as Event; }
      catch (error) { if (optional) return; throw error; }
      if (optional && (!payload || typeof payload !== 'object' || !('type' in payload) || !optionalEvents.includes(String(payload.type)))) return;
      return receive(payload);
    }
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      rest += decoder.decode(value, { stream: !done });
      let cut: number;
      while ((cut = rest.indexOf('\n')) >= 0) {
        if (line(rest.slice(0, cut)) === false) return;
        rest = rest.slice(cut + 1);
      }
      if (done) { if (flushEof && (!rest || line(rest) !== false)) line(''); break; }
    }
  } finally { void reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
