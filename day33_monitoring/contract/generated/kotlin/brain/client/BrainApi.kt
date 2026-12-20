// Generated from contract/openapi.json. Do not edit.
package brain.client

import retrofit2.http.*

data class Login(
    val email: String,
    val password: String
)

data class Register(
    val email: String,
    val password: String,
    val invite: String
)

data class Refresh(
    val refreshToken: String? = null
)

data class Session(
    val userId: String,
    val email: String,
    val accessToken: String,
    val refreshToken: String? = null
)

data class Problem(
    val code: String,
    val message: String,
    val current: Note? = null,
    val retryAfterSeconds: Int? = null
)

data class Info(
    val status: String,
    val version: String
)

data class Todo(
    val id: String,
    val text: String,
    val done: Boolean,
    val dueDate: String? = null
)

data class NoteWrite(
    val baseVersion: Long,
    val text: String,
    val title: String? = null,
    val tags: List<String>,
    val category: String? = null,
    val favorite: Boolean,
    val archived: Boolean,
    val privateNote: Boolean,
    val tasks: List<Todo>
)

data class Note(
    val id: String,
    val version: Long,
    val createdAt: String,
    val updatedAt: String,
    val text: String,
    val title: String? = null,
    val tags: List<String>,
    val category: String? = null,
    val favorite: Boolean,
    val archived: Boolean,
    val privateNote: Boolean,
    val tasks: List<Todo>,
    val summary: String? = null,
    val status: Processing,
    val failure: String? = null
)

enum class Processing { PENDING, PROCESSING, READY, FAILED, PRIVATE }

data class Change(
    val cursor: Long,
    val id: String,
    val version: Long,
    val deleted: Boolean,
    val note: Note? = null
)

data class Page(
    val changes: List<Change>,
    val cursor: Long,
    val hasMore: Boolean
)

data class Filters(
    val tags: List<String>? = null,
    val category: String? = null,
    val favorite: Boolean? = null,
    val archived: Boolean? = null,
    val from: String? = null,
    val to: String? = null
)

data class Search(
    val query: String,
    val filters: Filters? = null,
    val limit: Int? = null
)

data class Hit(
    val id: String,
    val title: String,
    val excerpt: String,
    val score: Double
)

data class Citation(
    val id: String,
    val version: Long,
    val title: String,
    val quote: String
)

data class Question(
    val threadId: String,
    val question: String,
    val filters: Filters? = null
)

data class ChatMessage(
    val threadId: String,
    val role: String,
    val text: String,
    val citations: List<Citation>,
    val createdAt: String
)

data class StreamEvent(
    val type: EventType,
    val text: String? = null,
    val citation: Citation? = null,
    val cursor: Long? = null,
    val code: String? = null,
    val retryAfterSeconds: Int? = null
)

enum class EventType { delta, source, done, error, change }

enum class TaskPriority { LOW, NORMAL, HIGH }

data class TaskWrite(
    val baseVersion: Long,
    val title: String,
    val description: String? = null,
    val dueDate: String? = null,
    val priority: TaskPriority,
    val done: Boolean,
    val noteId: String? = null
)

data class UserTask(
    val id: String,
    val version: Long,
    val title: String,
    val description: String? = null,
    val dueDate: String? = null,
    val priority: TaskPriority,
    val done: Boolean,
    val noteId: String? = null,
    val updatedAt: String
)

data class ConversationRequest(
    val threadId: String,
    val question: String,
    val filters: Filters? = null,
    val timeZone: String? = null,
    val readOnly: Boolean? = null
)

data class ConversationSummary(
    val threadId: String,
    val title: String,
    val updatedAt: String
)

data class ConversationTurn(
    val question: String,
    val reply: AgentReply,
    val createdAt: String,
    val readOnly: Boolean
)

enum class ConversationEventType { step, source, delta, done, error }

data class ConversationEvent(
    val type: ConversationEventType,
    val text: String? = null,
    val step: AgentStep? = null,
    val citation: Citation? = null,
    val reply: AgentReply? = null,
    val code: String? = null,
    val retryAfterSeconds: Int? = null
)

data class ChunkRef(
    val noteId: String,
    val version: Long,
    val ordinal: Int
)

data class SynapseNote(
    val noteId: String,
    val version: Long,
    val title: String,
    val category: String? = null
)

enum class SynapseLinkKind { contains, semantic }

data class SynapseLink(
    val source: String,
    val target: String,
    val kind: SynapseLinkKind,
    val weight: Double? = null
)

data class SynapseMap(
    val notes: List<SynapseNote>,
    val chunks: List<ChunkRef>,
    val links: List<SynapseLink>,
    val truncated: Boolean
)

enum class SynapseRagType { rag }

enum class SynapseRagStage { retrieve, context }

data class SynapseRagEvent(
    val type: SynapseRagType,
    val stage: SynapseRagStage,
    val chunks: List<ChunkRef>
)

enum class SynapseSourceType { source }

data class SynapseSourceEvent(
    val type: SynapseSourceType,
    val citation: Citation,
    val chunk: ChunkRef
)

enum class AgentStatus { ANSWER, CLARIFY, PROPOSAL, CONFIRMED, CANCELLED, ERROR }

enum class AgentAction { CREATE_TASK, UPDATE_TASK, CREATE_NOTE }

enum class AgentDecision { CONFIRM, CANCEL }

data class AgentRequest(
    val threadId: String,
    val question: String,
    val filters: Filters? = null,
    val timeZone: String? = null
)

data class AgentNoteDraft(
    val id: String,
    val title: String,
    val text: String
)

data class AgentNoteEdit(
    val title: String,
    val text: String,
    val taskTitles: List<String>
)

data class AgentDecisionRequest(
    val threadId: String,
    val proposalId: String,
    val decision: AgentDecision,
    val selectedTaskIds: List<String>? = null,
    val noteEdit: AgentNoteEdit? = null
)

data class AgentStep(
    val tool: String,
    val summary: String,
    val success: Boolean
)

data class AgentChange(
    val action: AgentAction,
    val taskId: String,
    val after: TaskWrite,
    val before: UserTask? = null
)

data class AgentProposal(
    val id: String,
    val action: AgentAction,
    val taskId: String? = null,
    val after: TaskWrite? = null,
    val expiresAt: String,
    val before: UserTask? = null,
    val changes: List<AgentChange>? = null,
    val note: AgentNoteDraft? = null
)

data class AgentReply(
    val threadId: String,
    val status: AgentStatus,
    val text: String,
    val steps: List<AgentStep>,
    val citations: List<Citation>,
    val proposal: AgentProposal? = null,
    val task: UserTask? = null,
    val tasks: List<UserTask>? = null,
    val note: Note? = null
)

interface BrainApi {
    @POST("/api/v1/auth/register")
    suspend fun register(@Header("X-Client") xClient: String, @Body body: Register): retrofit2.Response<Session>

    @POST("/api/v1/auth/login")
    suspend fun login(@Header("X-Client") xClient: String, @Body body: Login): retrofit2.Response<Session>

    @POST("/api/v1/auth/refresh")
    suspend fun refresh(@Header("X-Client") xClient: String, @Body body: Refresh): retrofit2.Response<Session>

    @POST("/api/v1/auth/logout")
    suspend fun logout(@Header("X-Client") xClient: String, @Body body: Refresh): retrofit2.Response<Info>

    @GET("/api/v1/health")
    suspend fun health(): retrofit2.Response<Info>

    @GET("/api/v1/version")
    suspend fun version(): retrofit2.Response<Info>

    @GET("/api/v1/notes/{id}")
    suspend fun getNote(@Path("id") id: String): retrofit2.Response<Note>

    @PUT("/api/v1/notes/{id}")
    suspend fun saveNote(@Path("id") id: String, @Header("Idempotency-Key") idempotencyKey: String, @Body body: NoteWrite): retrofit2.Response<Note>

    @DELETE("/api/v1/notes/{id}")
    suspend fun deleteNote(@Path("id") id: String, @Header("Idempotency-Key") idempotencyKey: String, @Query("baseVersion") baseVersion: Long): retrofit2.Response<Change>

    @POST("/api/v1/notes/{id}/retry")
    suspend fun retryNote(@Path("id") id: String, @Header("Idempotency-Key") idempotencyKey: String, @Query("baseVersion") baseVersion: Long): retrofit2.Response<Note>

    @GET("/api/v1/sync")
    suspend fun sync(@Query("after") after: Long): retrofit2.Response<Page>

    @Streaming
    @GET("/api/v1/events")
    suspend fun events(): retrofit2.Response<okhttp3.ResponseBody>

    @POST("/api/v1/search")
    suspend fun search(@Body body: Search): retrofit2.Response<List<Hit>>

    @GET("/api/v1/notes/{id}/related")
    suspend fun related(@Path("id") id: String): retrofit2.Response<List<Hit>>

    @Streaming
    @POST("/api/v1/chat")
    suspend fun chat(@Body body: Question): retrofit2.Response<okhttp3.ResponseBody>

    @GET("/api/v1/chat/{threadId}")
    suspend fun history(@Path("threadId") threadId: String): retrofit2.Response<List<ChatMessage>>

    @GET("/api/v1/tasks")
    suspend fun listTasks(): retrofit2.Response<List<UserTask>>

    @PUT("/api/v1/tasks/{id}")
    suspend fun putTask(@Path("id") id: String, @Header("Idempotency-Key") idempotencyKey: String, @Body body: TaskWrite): retrofit2.Response<UserTask>

    @DELETE("/api/v1/tasks/{id}")
    suspend fun deleteTask(@Path("id") id: String, @Query("baseVersion") baseVersion: Long, @Header("Idempotency-Key") idempotencyKey: String): retrofit2.Response<Info>

    @GET("/api/v1/conversations")
    suspend fun conversations(): retrofit2.Response<List<ConversationSummary>>

    @GET("/api/v1/conversations/{threadId}")
    suspend fun conversationHistory(@Path("threadId") threadId: String): retrofit2.Response<List<ConversationTurn>>

    @Streaming
    @POST("/api/v1/conversations/stream")
    suspend fun conversationStream(@Body body: ConversationRequest, @Header("X-Synapse-Trace") xSynapseTrace: String? = null): retrofit2.Response<okhttp3.ResponseBody>

    @GET("/api/v1/synapse/map")
    suspend fun synapseMap(): retrofit2.Response<SynapseMap>

    @POST("/api/v1/agent/turn")
    suspend fun agentTurn(@Body body: AgentRequest): retrofit2.Response<AgentReply>

    @POST("/api/v1/agent/decision")
    suspend fun agentDecision(@Body body: AgentDecisionRequest): retrofit2.Response<AgentReply>

}
