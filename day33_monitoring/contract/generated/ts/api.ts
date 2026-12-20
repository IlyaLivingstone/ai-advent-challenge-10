// Generated from contract/openapi.json. Do not edit.
export interface Login {
  email: string
  password: string
}

export interface Register {
  email: string
  password: string
  invite: string
}

export interface Refresh {
  refreshToken?: string | null
}

export interface Session {
  userId: string
  email: string
  accessToken: string
  refreshToken?: string | null
}

export interface Problem {
  code: string
  message: string
  current?: Note | null
  retryAfterSeconds?: number | null
}

export interface Info {
  status: string
  version: string
}

export interface Todo {
  id: string
  text: string
  done: boolean
  dueDate?: string | null
}

export interface NoteWrite {
  baseVersion: number
  text: string
  title?: string | null
  tags: string[]
  category?: string | null
  favorite: boolean
  archived: boolean
  privateNote: boolean
  tasks: Todo[]
}

export interface Note {
  id: string
  version: number
  createdAt: string
  updatedAt: string
  text: string
  title?: string | null
  tags: string[]
  category?: string | null
  favorite: boolean
  archived: boolean
  privateNote: boolean
  tasks: Todo[]
  summary?: string | null
  status: Processing
  failure?: string | null
}

export type Processing = "PENDING" | "PROCESSING" | "READY" | "FAILED" | "PRIVATE"

export interface Change {
  cursor: number
  id: string
  version: number
  deleted: boolean
  note?: Note | null
}

export interface Page {
  changes: Change[]
  cursor: number
  hasMore: boolean
}

export interface Filters {
  tags?: string[] | null
  category?: string | null
  favorite?: boolean | null
  archived?: boolean | null
  from?: string | null
  to?: string | null
}

export interface Search {
  query: string
  filters?: Filters | null
  limit?: number | null
}

export interface Hit {
  id: string
  title: string
  excerpt: string
  score: number
}

export interface Citation {
  id: string
  version: number
  title: string
  quote: string
}

export interface Question {
  threadId: string
  question: string
  filters?: Filters | null
}

export interface ChatMessage {
  threadId: string
  role: string
  text: string
  citations: Citation[]
  createdAt: string
}

export interface StreamEvent {
  type: EventType
  text?: string | null
  citation?: Citation | null
  cursor?: number | null
  code?: string | null
  retryAfterSeconds?: number | null
}

export type EventType = "delta" | "source" | "done" | "error" | "change"

export type TaskPriority = "LOW" | "NORMAL" | "HIGH"

export interface TaskWrite {
  baseVersion: number
  title: string
  description?: string | null
  dueDate?: string | null
  priority: TaskPriority
  done: boolean
  noteId?: string | null
}

export interface UserTask {
  id: string
  version: number
  title: string
  description?: string | null
  dueDate?: string | null
  priority: TaskPriority
  done: boolean
  noteId?: string | null
  updatedAt: string
}

export interface ConversationRequest {
  threadId: string
  question: string
  filters?: Filters | null
  timeZone?: string | null
  readOnly?: boolean | null
}

export interface ConversationSummary {
  threadId: string
  title: string
  updatedAt: string
}

export interface ConversationTurn {
  question: string
  reply: AgentReply
  createdAt: string
  readOnly: boolean
}

export type ConversationEventType = "step" | "source" | "delta" | "done" | "error"

export interface ConversationEvent {
  type: ConversationEventType
  text?: string | null
  step?: AgentStep | null
  citation?: Citation | null
  reply?: AgentReply | null
  code?: string | null
  retryAfterSeconds?: number | null
}

export interface ChunkRef {
  noteId: string
  version: number
  ordinal: number
}

export interface SynapseNote {
  noteId: string
  version: number
  title: string
  category?: string | null
}

export type SynapseLinkKind = "contains" | "semantic"

export interface SynapseLink {
  source: string
  target: string
  kind: SynapseLinkKind
  weight?: number | null
}

export interface SynapseMap {
  notes: SynapseNote[]
  chunks: ChunkRef[]
  links: SynapseLink[]
  truncated: boolean
}

export type SynapseRagType = "rag"

export type SynapseRagStage = "retrieve" | "context"

export interface SynapseRagEvent {
  type: SynapseRagType
  stage: SynapseRagStage
  chunks: ChunkRef[]
}

export type SynapseSourceType = "source"

export interface SynapseSourceEvent {
  type: SynapseSourceType
  citation: Citation
  chunk: ChunkRef
}

export type AgentStatus = "ANSWER" | "CLARIFY" | "PROPOSAL" | "CONFIRMED" | "CANCELLED" | "ERROR"

export type AgentAction = "CREATE_TASK" | "UPDATE_TASK" | "CREATE_NOTE"

export type AgentDecision = "CONFIRM" | "CANCEL"

export interface AgentRequest {
  threadId: string
  question: string
  filters?: Filters | null
  timeZone?: string | null
}

export interface AgentNoteDraft {
  id: string
  title: string
  text: string
}

export interface AgentNoteEdit {
  title: string
  text: string
  taskTitles: string[]
}

export interface AgentDecisionRequest {
  threadId: string
  proposalId: string
  decision: AgentDecision
  selectedTaskIds?: string[] | null
  noteEdit?: AgentNoteEdit | null
}

export interface AgentStep {
  tool: string
  summary: string
  success: boolean
}

export interface AgentChange {
  action: AgentAction
  taskId: string
  after: TaskWrite
  before?: UserTask | null
}

export interface AgentProposal {
  id: string
  action: AgentAction
  taskId?: string | null
  after?: TaskWrite | null
  expiresAt: string
  before?: UserTask | null
  changes?: AgentChange[] | null
  note?: AgentNoteDraft | null
}

export interface AgentReply {
  threadId: string
  status: AgentStatus
  text: string
  steps: AgentStep[]
  citations: Citation[]
  proposal?: AgentProposal | null
  task?: UserTask | null
  tasks?: UserTask[] | null
  note?: Note | null
}

export type Transport = (url: string, init: RequestInit) => Promise<Response>
export class ApiError extends Error {
  constructor(public status: number, public problem: Problem) { super(problem.message) }
}
export class BrainApi {
  constructor(private send: Transport = fetch.bind(globalThis)) {}
  private async request<T>(url: string, init: RequestInit, stream: boolean): Promise<T> {
    const response = await this.send(url, init)
    if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => ({code: 'HTTP', message: String(response.status)})))
    return stream ? response as T : response.json()
  }
  register(xClient: string, body: Register, signal?: AbortSignal): Promise<Session> {
    return this.request(`/api/v1/auth/register`, { method: 'POST', headers: { 'Accept': 'application/json', 'X-Client': xClient, 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) }, false)
  }
  login(xClient: string, body: Login, signal?: AbortSignal): Promise<Session> {
    return this.request(`/api/v1/auth/login`, { method: 'POST', headers: { 'Accept': 'application/json', 'X-Client': xClient, 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) }, false)
  }
  refresh(xClient: string, body: Refresh, signal?: AbortSignal): Promise<Session> {
    return this.request(`/api/v1/auth/refresh`, { method: 'POST', headers: { 'Accept': 'application/json', 'X-Client': xClient, 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) }, false)
  }
  logout(xClient: string, body: Refresh, signal?: AbortSignal): Promise<Info> {
    return this.request(`/api/v1/auth/logout`, { method: 'POST', headers: { 'Accept': 'application/json', 'X-Client': xClient, 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) }, false)
  }
  health(signal?: AbortSignal): Promise<Info> {
    return this.request(`/api/v1/health`, { method: 'GET', headers: { 'Accept': 'application/json' }, signal }, false)
  }
  version(signal?: AbortSignal): Promise<Info> {
    return this.request(`/api/v1/version`, { method: 'GET', headers: { 'Accept': 'application/json' }, signal }, false)
  }
  getNote(id: string, signal?: AbortSignal): Promise<Note> {
    return this.request(`/api/v1/notes/${encodeURIComponent(String(id))}`, { method: 'GET', headers: { 'Accept': 'application/json' }, signal }, false)
  }
  saveNote(id: string, idempotencyKey: string, body: NoteWrite, signal?: AbortSignal): Promise<Note> {
    return this.request(`/api/v1/notes/${encodeURIComponent(String(id))}`, { method: 'PUT', headers: { 'Accept': 'application/json', 'Idempotency-Key': idempotencyKey, 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) }, false)
  }
  deleteNote(id: string, idempotencyKey: string, baseVersion: number, signal?: AbortSignal): Promise<Change> {
    return this.request(`/api/v1/notes/${encodeURIComponent(String(id))}?baseVersion=${encodeURIComponent(String(baseVersion))}`, { method: 'DELETE', headers: { 'Accept': 'application/json', 'Idempotency-Key': idempotencyKey }, signal }, false)
  }
  retryNote(id: string, idempotencyKey: string, baseVersion: number, signal?: AbortSignal): Promise<Note> {
    return this.request(`/api/v1/notes/${encodeURIComponent(String(id))}/retry?baseVersion=${encodeURIComponent(String(baseVersion))}`, { method: 'POST', headers: { 'Accept': 'application/json', 'Idempotency-Key': idempotencyKey }, signal }, false)
  }
  sync(after: number, signal?: AbortSignal): Promise<Page> {
    return this.request(`/api/v1/sync?after=${encodeURIComponent(String(after))}`, { method: 'GET', headers: { 'Accept': 'application/json' }, signal }, false)
  }
  events(signal?: AbortSignal): Promise<Response> {
    return this.request(`/api/v1/events`, { method: 'GET', headers: { 'Accept': 'text/event-stream' }, signal }, true)
  }
  search(body: Search, signal?: AbortSignal): Promise<Hit[]> {
    return this.request(`/api/v1/search`, { method: 'POST', headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) }, false)
  }
  related(id: string, signal?: AbortSignal): Promise<Hit[]> {
    return this.request(`/api/v1/notes/${encodeURIComponent(String(id))}/related`, { method: 'GET', headers: { 'Accept': 'application/json' }, signal }, false)
  }
  chat(body: Question, signal?: AbortSignal): Promise<Response> {
    return this.request(`/api/v1/chat`, { method: 'POST', headers: { 'Accept': 'text/event-stream', 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) }, true)
  }
  history(threadId: string, signal?: AbortSignal): Promise<ChatMessage[]> {
    return this.request(`/api/v1/chat/${encodeURIComponent(String(threadId))}`, { method: 'GET', headers: { 'Accept': 'application/json' }, signal }, false)
  }
  listTasks(signal?: AbortSignal): Promise<UserTask[]> {
    return this.request(`/api/v1/tasks`, { method: 'GET', headers: { 'Accept': 'application/json' }, signal }, false)
  }
  putTask(id: string, idempotencyKey: string, body: TaskWrite, signal?: AbortSignal): Promise<UserTask> {
    return this.request(`/api/v1/tasks/${encodeURIComponent(String(id))}`, { method: 'PUT', headers: { 'Accept': 'application/json', 'Idempotency-Key': idempotencyKey, 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) }, false)
  }
  deleteTask(id: string, baseVersion: number, idempotencyKey: string, signal?: AbortSignal): Promise<Info> {
    return this.request(`/api/v1/tasks/${encodeURIComponent(String(id))}?baseVersion=${encodeURIComponent(String(baseVersion))}`, { method: 'DELETE', headers: { 'Accept': 'application/json', 'Idempotency-Key': idempotencyKey }, signal }, false)
  }
  conversations(signal?: AbortSignal): Promise<ConversationSummary[]> {
    return this.request(`/api/v1/conversations`, { method: 'GET', headers: { 'Accept': 'application/json' }, signal }, false)
  }
  conversationHistory(threadId: string, signal?: AbortSignal): Promise<ConversationTurn[]> {
    return this.request(`/api/v1/conversations/${encodeURIComponent(String(threadId))}`, { method: 'GET', headers: { 'Accept': 'application/json' }, signal }, false)
  }
  conversationStream(body: ConversationRequest, signal?: AbortSignal, xSynapseTrace?: string): Promise<Response> {
    return this.request(`/api/v1/conversations/stream`, { method: 'POST', headers: { 'Accept': 'text/event-stream', ...(xSynapseTrace === undefined ? {} : { 'X-Synapse-Trace': String(xSynapseTrace) }), 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) }, true)
  }
  synapseMap(signal?: AbortSignal): Promise<SynapseMap> {
    return this.request(`/api/v1/synapse/map`, { method: 'GET', headers: { 'Accept': 'application/json' }, signal }, false)
  }
  agentTurn(body: AgentRequest, signal?: AbortSignal): Promise<AgentReply> {
    return this.request(`/api/v1/agent/turn`, { method: 'POST', headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) }, false)
  }
  agentDecision(body: AgentDecisionRequest, signal?: AbortSignal): Promise<AgentReply> {
    return this.request(`/api/v1/agent/decision`, { method: 'POST', headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) }, false)
  }
}
