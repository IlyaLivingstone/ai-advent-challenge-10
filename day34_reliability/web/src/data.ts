import Dexie, { type Table } from 'dexie';
import { ApiError, type Note, type NoteWrite, type UserTask, type TaskWrite } from '../../contract/generated/ts/api';
import { accountApi, stream } from './api';
import { sameTask, validTask } from './task-model';

export interface Draft { id: string; body: NoteWrite; revision: string; updatedAt: string; }
export interface Operation { id: string; key: string; kind: 'save' | 'delete' | 'retry'; body: NoteWrite; revision?: string; error?: number; }
interface TaskChange { body: TaskWrite; remove: boolean; key: string; updatedAt: string; revision?: string; }
interface TaskOperation extends TaskChange { id: string; next?: TaskChange; error?: number; }
interface CachedTask extends UserTask { ack?: { key: string; revision?: string }; }
export interface TaskDraft { id: string; body: TaskWrite; revision: string; updatedAt: string; parent?: string; error?: number; }
export interface TaskEntry { task: UserTask; draft?: TaskDraft; pending?: string; error?: number; remove?: boolean; server?: UserTask; }
export const taskWrite = ({ title, description, dueDate, priority, done, noteId, version }: UserTask): TaskWrite =>
  ({ title, description: description ?? null, dueDate: dueDate ?? null, priority, done, noteId: noteId ?? null, baseVersion: version });
const wantTask = ({ id, body, updatedAt }: TaskDraft): UserTask => ({ ...body, id, updatedAt, version: body.baseVersion });
interface Meta { name: string; value: number; }
export const writeOf = (note?: Note): NoteWrite => note ? ({
  baseVersion: note.version, text: note.text, title: note.title, tags: note.tags, category: note.category,
  favorite: note.favorite, archived: note.archived, privateNote: note.privateNote, tasks: [],
}) : ({ baseVersion: 0, text: '', title: '', tags: [], category: '', favorite: false, archived: false, privateNote: false, tasks: [] });
export function valid(body: NoteWrite) { return body.text.trim().length > 0 && body.text.length <= 50_000; }

const localWrites = new Set<Promise<unknown>>();
function tracked<T>(work: Promise<T>): Promise<T> {
  localWrites.add(work); void work.then(() => localWrites.delete(work), () => localWrites.delete(work));
  return work;
}
export async function localIdle() {
  while (localWrites.size) await Promise.all([...localWrites]);
}

export class Store extends Dexie {
  notes!: Table<Note, string>;
  drafts!: Table<Draft, string>;
  outbox!: Table<Operation, string>;
  meta!: Table<Meta, string>;
  tasks!: Table<CachedTask, string>;
  taskOutbox!: Table<TaskOperation, string>;
  taskDrafts!: Table<TaskDraft, string>;
  api: ReturnType<typeof accountApi>;
  private controller = new AbortController();
  private queued = false;
  private running = false;
  onSending?: (id: string | null) => void;
  onNetwork?: (state: 'online' | 'offline' | 'error') => void;
  constructor(owner: string) {
    super(`day34-second-brain-v1:${owner}`);
    this.version(1).stores({ notes: 'id', drafts: 'id', outbox: 'id', meta: 'name' });
    this.version(2).stores({ tasks: 'id', taskOutbox: 'id' });
    this.version(3).stores({ taskDrafts: 'id' });
    this.api = accountApi(owner);
  }
  stash(id: string, body: NoteWrite, revision: string) {
    return tracked(this.drafts.put({ id, body, revision, updatedAt: new Date().toISOString() }));
  }
  pruneBlankDrafts(id?: string) {
    // Read the latest state under the same lock as deletion, including unsent task links.
    const tables = [this.notes, this.drafts, this.outbox, this.tasks, this.taskDrafts, this.taskOutbox];
    return tracked(this.transaction('rw', tables, async () => {
      const drafts = id ? await this.drafts.bulkGet([id]) : await this.drafts.toArray();
      const blank = new Set<string>();
      for (const draft of drafts) {
        if (!draft) continue;
        const b = draft.body;
        if (b.baseVersion === 0 && !b.title?.trim() && !b.text.trim() && !b.category?.trim() && !b.tags.length
            && !b.tasks?.length && !b.favorite && !b.privateNote && !b.archived) blank.add(draft.id);
      }
      if (!blank.size) return;
      const protect = (link?: string | null) => { if (link) blank.delete(link); };
      await this.tasks.each(task => protect(task.noteId));
      await this.taskDrafts.each(task => protect(task.body.noteId));
      await this.taskOutbox.each(task => { protect(task.body.noteId); protect(task.next?.body.noteId); });
      for (const key of blank) {
        if (!await this.notes.get(key) && !await this.outbox.get(key)) await this.drafts.delete(key);
      }
    }));
  }
  enqueue(id: string, body: NoteWrite, revision?: string, kind: Operation['kind'] = 'save') {
    return tracked(this.transaction('rw', this.drafts, this.outbox, async () => {
      if (await this.outbox.get(id)) return false;
      if (kind === 'save' && (!revision || !valid(body))) return false;
      if (revision) await this.drafts.put({ id, body, revision, updatedAt: new Date().toISOString() });
      await this.outbox.put({ id, body, revision, kind, key: crypto.randomUUID() });
      return true;
    })).then(added => { if (added) this.sync(); return added; });
  }
  resolve(id: string, discard: boolean) {
    return tracked(this.transaction('rw', this.notes, this.drafts, this.outbox, async () => {
      const op = await this.outbox.get(id);
      if (!op?.error) return;
      // A rejected request leaves local text intact unless the user chooses the server copy.
      if (discard) await this.drafts.delete(id);
      else if (op.error === 409 || op.error === 404) {
        const [draft, note] = await Promise.all([this.drafts.get(id), this.notes.get(id)]);
        if (draft && !note && draft.body.baseVersion > 0) {
          // Never reuse a server-deleted UUID.
          const newId = crypto.randomUUID();
          await this.drafts.put({ ...draft, id: newId, body: { ...draft.body, baseVersion: 0 } });
          await this.drafts.delete(id); await this.outbox.delete(id);
          return newId;
        }
        if (draft && note) await this.drafts.put({ ...draft, body: { ...draft.body, baseVersion: note.version } });
      }
      await this.outbox.delete(id);
    }));
  }
  async lookup(id: string) {
    const note = await this.api.getNote(id, this.controller.signal);
    await this.transaction('rw', this.notes, async () => {
      const current = await this.notes.get(id);
      if (!current || current.version < note.version) await this.notes.put(note);
    });
  }
  observe() {
    const visible = () => { if (!document.hidden) this.sync(); };
    const offline = () => this.onNetwork?.('offline');
    const online = () => this.sync();
    addEventListener('online', online); addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visible); addEventListener('pageshow', online);
    const timer = setInterval(visible, 15_000);
    this.sync(); this.listen();
    // Recover changes stashed before debounce when a tab or PWA was closed.
    void this.taskDrafts.toArray().then(drafts => Promise.all(drafts.map(draft => this.flushTask(draft.id, draft.revision)))).catch(() => undefined);
    return () => {
      this.controller.abort(); clearInterval(timer); removeEventListener('online', online); removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visible); removeEventListener('pageshow', online);
      // A sign-out or navigation may occur while the last keystroke is still committing.
      void localIdle().catch(() => undefined).finally(() => this.close());
    };
  }
  private listen() {
    const signal = this.controller.signal;
    let timer: ReturnType<typeof setTimeout>;
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    const connect = async () => {
      try {
        if (navigator.onLine) await stream(await this.api.events(signal), event => { if (event.type === 'change') this.sync(); });
      } catch { /* periodic sync is authoritative */ }
      if (!signal.aborted) timer = setTimeout(connect, 5000);
    };
    void connect();
  }
  sync() {
    if (this.controller.signal.aborted) return;
    if (!navigator.onLine) { this.onNetwork?.('offline'); return; }
    this.queued = true;
    if (this.running) return;
    this.running = true;
    void this.run();
  }
  private async run() {
    try {
      while (this.queued && !this.controller.signal.aborted) {
        this.queued = false;
        await this.push();
        await this.pull();
        if (navigator.locks) await navigator.locks.request(`${this.name}:tasks`, { signal: this.controller.signal }, () => this.syncTasks());
        else await this.syncTasks();
        this.onNetwork?.('online');
      }
    } catch (error) {
      if (!this.controller.signal.aborted) this.onNetwork?.(error instanceof TypeError || !navigator.onLine ? 'offline' : 'error');
    } finally { this.running = false; this.onSending?.(null); }
  }
  taskEntries() {
    return this.transaction('r', this.tasks, this.taskOutbox, this.taskDrafts, async () => {
      const entries = new Map<string, TaskEntry>();
      const [servers, operations, drafts] = await Promise.all([this.tasks.toArray(), this.taskOutbox.toArray(), this.taskDrafts.toArray()]);
      for (const server of servers) entries.set(server.id, { task: server, server });
      for (const op of operations) {
        const { body, key, remove, updatedAt } = op.next ?? op;
        if (remove && !op.error) { entries.delete(op.id); continue; }
        const server = entries.get(op.id)?.server;
        entries.set(op.id, { task: { ...body, id: op.id, version: body.baseVersion, updatedAt }, pending: key, remove, error: op.error, server });
      }
      const serverById = new Map(servers.map(server => [server.id, server]));
      for (const draft of drafts) {
        const entry = entries.get(draft.id);
        entries.set(draft.id, { ...entry, draft, error: entry?.error ?? draft.error, server: serverById.get(draft.id),
          task: wantTask(draft) });
      }
      return [...entries.values()].sort((a,b) => b.task.updatedAt.localeCompare(a.task.updatedAt));
    });
  }
  stashTask(entry: TaskEntry, body: TaskWrite, revision: string, previous?: TaskDraft) {
    return tracked(this.transaction('rw', this.tasks, this.taskOutbox, this.taskDrafts, async () => {
      const { id } = entry.task;
      const [server, op, draft] = await this.taskParts(id);
      const latest = op?.next ?? op;
      const source = previous ?? entry.draft;
      const origin = source?.body ?? taskWrite(entry.task);
      let baseVersion = origin.baseVersion, parent = source ? source.parent : entry.pending;
      let error = source?.error;
      if (draft && (draft.revision === source?.revision || draft.revision === entry.draft?.revision)) {
        // The ack may have advanced the base of this exact draft during typing.
        baseVersion = draft.body.baseVersion; parent = draft.parent; error = draft.error;
      } else if (source && latest?.revision === source.revision) {
        baseVersion = latest.body.baseVersion; parent = latest.key;
      } else if (!op && !draft && server?.ack && (server.ack.key === parent || previous && server.ack.revision === previous.revision)) {
        // Acknowledgement arrived between rendering/typing and this transaction.
        baseVersion = server.version; parent = undefined;
      } else if (draft || (source && !op && !server && baseVersion > 0)) {
        error = !server && baseVersion > 0 ? 404 : 409;
      }
      const next = { id, revision, body: { ...body, baseVersion }, parent, error, updatedAt: new Date().toISOString() };
      await this.taskDrafts.put(next);
      return next;
    }));
  }
  private taskParts(id: string) {
    return Promise.all([this.tasks.get(id), this.taskOutbox.get(id), this.taskDrafts.get(id)]);
  }
  private async queueTask(id: string, op: TaskOperation | undefined, change: TaskChange) {
    // The head may already have reached the server; preserve its body and idempotency key.
    if (op) await this.taskOutbox.update(id, { next: change });
    else await this.taskOutbox.put({ ...change, id });
  }
  flushTask(id: string, revision?: string) {
    return tracked(this.transaction('rw', this.tasks, this.taskOutbox, this.taskDrafts, async () => {
      const [server, op, draft] = await this.taskParts(id);
      if (!draft || (revision && revision !== draft.revision) || draft.error || op?.error) return false;
      const latest = op?.next ?? op;
      if (latest?.key !== draft.parent || (!latest && (server?.version ?? 0) !== draft.body.baseVersion) || latest?.remove) {
        await this.taskDrafts.update(id, { error: !server && !latest && draft.body.baseVersion > 0 ? 404 : 409 });
        return false;
      }
      if (!validTask(draft.body)) return false;
      const body = { ...draft.body, title: draft.body.title.trim() };
      if (!(latest && sameTask(body, latest.body)) && !(server && !latest && sameTask(body, taskWrite(server)))) {
        await this.queueTask(id, op, { body, remove: false, key: crypto.randomUUID(), updatedAt: draft.updatedAt, revision: draft.revision });
      }
      await this.taskDrafts.delete(id);
      return true;
    })).then(ok => { if (ok) this.sync(); });
  }
  toggleTask(entry: TaskEntry) {
    return tracked(this.transaction('rw', this.tasks, this.taskOutbox, this.taskDrafts, async () => {
      const { id } = entry.task;
      const [server, op, draft] = await this.taskParts(id);
      const latest = op?.next ?? op;
      if (draft || op?.error || latest?.remove || latest?.key !== entry.pending || (!latest && server?.version !== entry.task.version)) return false;
      const body = latest?.body ?? taskWrite(entry.task);
      await this.queueTask(id, op, { body: { ...body, done: !body.done }, remove: false, key: crypto.randomUUID(), updatedAt: new Date().toISOString() });
      return true;
    })).then(ok => { if (ok) this.sync(); return ok; });
  }
  deleteTask(entry: TaskEntry) {
    return tracked(this.transaction('rw', this.tasks, this.taskOutbox, this.taskDrafts, async () => {
      const { id } = entry.task;
      const [server, op, draft] = await this.taskParts(id);
      const latest = op?.next ?? op;
      if (draft?.error || op?.error || draft?.revision !== entry.draft?.revision || latest?.key !== entry.pending
        || (!latest && server?.version !== entry.server?.version)) return false;
      if (latest || server) await this.queueTask(id, op, { body: latest?.body ?? taskWrite(server!), remove: true, key: crypto.randomUUID(), updatedAt: new Date().toISOString() });
      await this.taskDrafts.delete(id);
      return true;
    })).then(ok => { if (ok) this.sync(); return ok; });
  }
  resolveTask(entry: TaskEntry, action: 'discard' | 'retry' | 'retry-delete') {
    return tracked(this.transaction('rw', this.tasks, this.taskOutbox, this.taskDrafts, async () => {
      const { id } = entry.task;
      const [server, op, draft] = await this.taskParts(id);
      const latest = op?.next ?? op;
      if ((draft?.error ?? op?.error) === undefined || draft?.revision !== entry.draft?.revision || latest?.key !== entry.pending || server?.version !== entry.server?.version) return;
      const body = draft?.body ?? latest?.body;
      if (action === 'retry' && (!body || !validTask(body))) return;
      if (action === 'retry-delete' && (!server || !op?.error || !latest?.remove)) return;
      await this.taskDrafts.delete(id);
      if (op?.error) await this.taskOutbox.delete(id);
      if (action === 'discard') return { id: server || op && !op.error ? id : null };
      if (action === 'retry-delete' && server) {
        await this.queueTask(id, undefined, { body: taskWrite(server), remove: true, key: crypto.randomUUID(), updatedAt: new Date().toISOString() });
        return { id: null };
      }
      const copy = !server && (body!.baseVersion > 0 || op?.error === 404);
      const target = copy ? crypto.randomUUID() : id;
      await this.queueTask(target, op?.error ? undefined : op, {
        body: { ...body!, baseVersion: server?.version ?? 0, title: body!.title.trim() }, remove: false,
        key: crypto.randomUUID(), updatedAt: new Date().toISOString(),
      });
      return { id: target };
    })).then(result => { if (result) this.sync(); return result; });
  }
  private async syncTasks() {
    const signal = this.controller.signal;
    const rejected: { id: string; key: string; status: number }[] = [];
    for (const op of await this.taskOutbox.toArray()) {
      if (op.error) continue;
      signal.throwIfAborted();
      let result: UserTask | undefined;
      try {
        if (op.remove) await this.api.deleteTask(op.id, op.body.baseVersion, op.key);
        else result = await this.api.putTask(op.id, op.key, op.body);
      } catch (error) {
        if (!(error instanceof ApiError) || ![400,404,409,422].includes(error.status)) throw error;
        if (!(op.remove && error.status === 404)) {
          rejected.push({ id: op.id, key: op.key, status: error.status });
          continue;
        }
      }
      await this.transaction('rw', this.tasks, this.taskOutbox, this.taskDrafts, async () => {
        const current = await this.taskOutbox.get(op.id);
        if (current?.key !== op.key) return;
        // A replay can return a later server version, not the snapshot our write produced.
        const ownAck = result?.version === op.body.baseVersion + 1;
        if (result) await this.tasks.put(ownAck ? { ...result, ack: { key: op.key, revision: op.revision } } : result);
        else await this.tasks.delete(op.id);
        if (result && current.next) {
          if (ownAck) {
            await this.taskOutbox.put({ id: op.id, ...current.next, body: { ...current.next.body, baseVersion: result.version } });
            this.queued = true;
          } else await this.taskOutbox.put({ id: op.id, ...current.next, error: 409 });
        } else await this.taskOutbox.delete(op.id);
        const draft = await this.taskDrafts.get(op.id);
        if (result && draft?.parent !== undefined && (draft.parent === op.key || draft.parent === current.next?.key)) {
          if (ownAck) await this.taskDrafts.put({ ...draft, body: { ...draft.body, baseVersion: result.version }, parent: draft.parent === op.key ? undefined : draft.parent });
          else await this.taskDrafts.put({ ...draft, error: 409 });
        }
      });
    }
    signal.throwIfAborted();
    const snapshot = await this.api.listTasks();
    signal.throwIfAborted();
    await this.transaction('rw', this.tasks, this.taskOutbox, async () => {
      // Publish conflicts only alongside the server snapshot used to resolve them.
      for (const { id, key, status } of rejected) {
        if ((await this.taskOutbox.get(id))?.key === key) await this.taskOutbox.update(id, { error: status });
      }
      const ids = new Set(snapshot.map(task => task.id));
      const cached = await this.tasks.toArray();
      const versions = new Map(cached.map(task => [task.id, task.version]));
      await this.tasks.bulkDelete(cached.filter(task => !ids.has(task.id)).map(task => task.id));
      await this.tasks.bulkPut(snapshot.filter(task => versions.get(task.id) !== task.version));
    });
  }
  private async push() {
    const signal = this.controller.signal;
    for (const op of await this.outbox.toArray()) {
      if (op.error) continue;
      signal.throwIfAborted(); this.onSending?.(op.id);
      try {
        let note: Note | undefined;
        if (op.kind === 'save') note = await this.api.saveNote(op.id, op.key, op.body, signal);
        else if (op.kind === 'retry') note = await this.api.retryNote(op.id, op.key, op.body.baseVersion, signal);
        else await this.api.deleteNote(op.id, op.key, op.body.baseVersion, signal);
        await this.transaction('rw', this.notes, this.drafts, this.outbox, async () => {
          if ((await this.outbox.get(op.id))?.key !== op.key) return;
          const current = await this.notes.get(op.id);
          if (note && (!current || current.version < note.version)) await this.notes.put(note);
          if (op.kind === 'delete') { await this.notes.delete(op.id); await this.drafts.delete(op.id); }
          else if (op.kind === 'save') {
            const draft = await this.drafts.get(op.id);
            if (draft && draft.revision === op.revision) await this.drafts.delete(op.id);
            else if (draft && draft.body.baseVersion === op.body.baseVersion) {
              await this.drafts.put({ ...draft, body: { ...draft.body, baseVersion: op.body.baseVersion + 1 } });
            }
          }
          await this.outbox.delete(op.id);
        });
      } catch (error) {
        if (!(error instanceof ApiError) || ![400, 404, 409, 422].includes(error.status)) throw error;
        await this.transaction('rw', this.notes, this.outbox, async () => {
          if ((await this.outbox.get(op.id))?.key !== op.key) return;
          if (error.status === 404) await this.notes.delete(op.id);
          const current = error.status === 409 ? error.problem.current : undefined;
          const cached = await this.notes.get(op.id);
          if (current?.id === op.id && (!cached || cached.version < current.version)) await this.notes.put(current);
          await this.outbox.update(op.id, { error: error.status });
        });
      } finally { this.onSending?.(null); }
    }
  }
  private async pull() {
    const signal = this.controller.signal;
    while (true) {
      const after = (await this.meta.get('cursor'))?.value ?? 0;
      const page = await this.api.sync(after, signal);
      if (page.cursor < after || page.hasMore && page.cursor === after) throw new Error('Invalid sync cursor');
      await this.transaction('rw', this.notes, this.meta, async () => {
        let cursor = (await this.meta.get('cursor'))?.value ?? 0;
        for (const change of page.changes) {
          if (change.cursor <= cursor) continue;
          if (change.deleted) await this.notes.delete(change.id);
          else if (change.note) {
            const note = await this.notes.get(change.id);
            if (!note || change.version >= note.version) await this.notes.put(change.note);
          }
          cursor = change.cursor;
        }
        await this.meta.put({ name: 'cursor', value: Math.max(cursor, page.cursor) });
      });
      if (!page.hasMore) break;
    }
  }
}
