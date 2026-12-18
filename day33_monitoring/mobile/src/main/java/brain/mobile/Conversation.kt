package brain.mobile

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import brain.client.*
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.job
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

internal data class ChatDraft(
    val question: String = "",
    val tags: String = "",
    val category: String = "",
    val favorite: Boolean = false,
    val readOnly: Boolean = false,
    val blockedProposal: String? = null,
    val selectionProposal: String? = null,
    val selectedIds: List<String>? = null
)

internal interface ChatStorage {
    fun selected(): String?
    fun select(thread: String)
    fun draft(thread: String): ChatDraft
    fun save(thread: String, draft: ChatDraft)
    fun drafts(): List<String>
}

internal class ChatPreferences(context: Context, account: Identity) : ChatStorage {
    private val prefs = context.getSharedPreferences("chat-${account.key()}", Context.MODE_PRIVATE)
    override fun selected() = prefs.getString("selected", null)?.takeIf(::isThreadId)
    override fun select(thread: String) { prefs.edit().putString("selected", thread).apply() }
    override fun draft(thread: String) = runCatching { json.fromJson(prefs.getString("draft:$thread", null), ChatDraft::class.java) }.getOrNull() ?: ChatDraft()
    override fun save(thread: String, draft: ChatDraft) {
        val key = "draft:$thread"
        val edit = prefs.edit()
        if (draft == ChatDraft()) edit.remove(key) else edit.putString(key, json.toJson(draft))
        edit.apply()
    }
    override fun drafts() = prefs.all.keys.filter { it.startsWith("draft:") }
        .map { it.removePrefix("draft:") }.filter { isThreadId(it) && draft(it).question.isNotBlank() }
}

private fun isThreadId(value: String) = runCatching { UUID.fromString(value).toString() == value }.getOrDefault(false)

internal data class StreamPreview(
    val question: String,
    val text: String = "",
    val steps: List<AgentStep> = emptyList(),
    val citations: List<Citation> = emptyList()
)

internal class ChatState(private val storage: ChatStorage, private val clock: () -> Instant = Instant::now) {
    private val initial = storage.selected()
    var thread by mutableStateOf(initial ?: newId().also(storage::select))
        private set
    var draft by mutableStateOf(storage.draft(thread))
        private set
    var turns by mutableStateOf(emptyList<ConversationTurn>())
        private set
    var preview by mutableStateOf<StreamPreview?>(null)
        private set
    var warning by mutableStateOf<String?>(null)
        private set
    var loading by mutableStateOf(false)
        private set
    var needsHistory by mutableStateOf(initial != null)
        private set
    var deciding by mutableStateOf(false)
        private set
    var scrollRevision by mutableIntStateOf(0)
        private set
    private var streamJob: Job? = null
    private var historyRevision = 0
    private val emptyThreads = mutableSetOf<String>().apply { if (initial == null) add(thread) }

    val busy get() = loading || preview != null || deciding
    fun proposal(now: Instant = clock()): AgentProposal? = turns.lastOrNull()?.let { turn ->
        turn.reply.takeIf { it.status == AgentStatus.PROPOSAL && !turn.readOnly }?.proposal
    }?.takeIf { it.id != draft.blockedProposal && it.expiration()?.isAfter(now) == true }

    fun edit(change: ChatDraft.() -> ChatDraft) {
        draft = draft.change()
        storage.save(thread, draft)
    }

    fun localDrafts() = storage.drafts()

    fun selectedTasks(proposal: AgentProposal): List<String>? {
        val ids = proposal.changes?.map { it.taskId } ?: return null
        return if (draft.selectionProposal == proposal.id) ids.filter { it in draft.selectedIds.orEmpty() } else ids
    }

    fun selectTask(proposalId: String, taskId: String, checked: Boolean) {
        if (busy || needsHistory || draft.readOnly) return
        val pending = proposal()?.takeIf { it.id == proposalId } ?: return
        val ids = pending.changes?.map { it.taskId } ?: return
        if (taskId !in ids) return
        val current = selectedTasks(pending).orEmpty()
        val selected = ids.filter { if (it == taskId) checked else it in current }
        edit { copy(selectionProposal = pending.id, selectedIds = selected) }
    }

    fun newThread() {
        if (deciding) return
        select(newId().also { emptyThreads += it })
    }

    fun select(id: String) {
        if (deciding || id == thread || !isThreadId(id)) return
        stop()
        historyRevision++
        loading = false
        thread = id
        storage.select(thread)
        draft = storage.draft(thread)
        turns = emptyList()
        needsHistory = thread !in emptyThreads
        warning = null
        scrollRevision++
    }

    suspend fun loadHistory(fetch: suspend (String) -> List<ConversationTurn>) {
        if (!needsHistory || loading || deciding) return
        val requested = thread
        val revision = ++historyRevision
        loading = true
        warning = null
        try {
            val saved = safely({ if (historyRevision == revision) warning = "Не удалось загрузить диалог. $it" }) { fetch(requested) }
            if (saved != null && historyRevision == revision) {
                turns = saved.filter { it.reply.matches(requested, it.readOnly, savedStatuses) }
                needsHistory = false
                scrollRevision++
            }
        } finally { if (historyRevision == revision) loading = false }
    }

    fun stop() {
        val job = streamJob ?: return
        streamJob = null
        preview = null
        warning = "Ответ остановлен. Сообщение осталось в поле ввода."
        job.cancel()
    }

    suspend fun ask(stream: (ConversationRequest) -> Flow<ConversationEvent>) {
        if (busy || needsHistory || !isValidChatQuestion(draft.question) || (!draft.readOnly && proposal() != null)) return
        val start = draft
        val request = ConversationRequest(thread, start.question.trim(), Filters(tags = tags(start.tags).ifEmpty { null },
            category = start.category.trim().ifBlank { null }, favorite = true.takeIf { start.favorite }, archived = false),
            ZoneId.systemDefault().id, start.readOnly)
        val job = currentCoroutineContext().job
        streamJob = job
        preview = StreamPreview(request.question)
        warning = null
        scrollRevision++
        try {
            var failure: String? = null
            val result = safely({ failure = it }) {
                stream(request).firstOrNull { event ->
                    val live = preview?.takeIf { streamJob == job && thread == request.threadId } ?: return@firstOrNull true
                    when (event.type) {
                        ConversationEventType.step -> event.step?.let { preview = live.copy(steps = live.steps + it) }
                        ConversationEventType.source -> event.citation?.let { preview = live.copy(citations = live.citations + it) }
                        ConversationEventType.delta -> preview = live.copy(text = live.text + event.text.orEmpty())
                        else -> Unit
                    }
                    event.type == ConversationEventType.done || event.type == ConversationEventType.error
                }
            }
            if (streamJob != job || thread != request.threadId) return
            val reply = result?.reply
            if (result?.type == ConversationEventType.done && reply.matches(request.threadId, start.readOnly, turnStatuses)) {
                turns += ConversationTurn(request.question, requireNotNull(reply), clock().toString(), start.readOnly)
                emptyThreads -= thread
                edit { copy(question = if (question == start.question) "" else question, selectionProposal = null, selectedIds = null) }
                scrollRevision++
            } else warning = failure ?: if (result?.type == ConversationEventType.error) {
                result.text.orEmpty().ifBlank { "Не удалось завершить ответ." }
            } else "Ответ не завершён. Сообщение осталось в поле ввода."
        } finally {
            if (streamJob == job) { streamJob = null; preview = null }
        }
    }

    suspend fun decide(
        proposalId: String, choice: AgentDecision,
        send: suspend (AgentDecisionRequest) -> AgentReply,
        history: suspend (String) -> List<ConversationTurn>,
        refreshTasks: suspend () -> Unit
    ) {
        val pending = proposal()?.takeIf { it.id == proposalId } ?: return
        if (busy || needsHistory || (draft.readOnly && choice == AgentDecision.CONFIRM)) return
        val selected = if (choice == AgentDecision.CONFIRM) selectedTasks(pending) else null
        if (selected != null && selected.isEmpty()) return
        deciding = true
        warning = null
        // If Android is killed during the request, never offer an automatic replay on restart.
        edit { copy(blockedProposal = pending.id) }
        try {
            var rejected = false
            val reply = safely({}) {
                try { send(AgentDecisionRequest(thread, pending.id, choice, selected)) }
                catch (e: ApiError) { rejected = e.status == 404 || e.status == 409; throw e }
            }
            val expected = if (choice == AgentDecision.CONFIRM) AgentStatus.CONFIRMED else AgentStatus.CANCELLED
            if (reply?.threadId == thread && reply.status == expected &&
                (expected != AgentStatus.CONFIRMED || reply.matchesSelection(pending, selected))) {
                val old = turns.last()
                turns = turns.dropLast(1) + old.copy(reply = reply.copy(proposal = null,
                    steps = reply.steps.orEmpty().ifEmpty { old.reply.steps.orEmpty() }, citations = old.reply.citations.orEmpty()))
                if (expected == AgentStatus.CONFIRMED) safely({ warning = "Изменения сохранены, но список пока не обновился. Нажмите «Синхр.»." }) { refreshTasks() }
            } else {
                val saved = safely({}) { history(thread) }
                if (saved != null) turns = saved.filter { it.reply.matches(thread, it.readOnly, savedStatuses) }
                else needsHistory = true
                val refreshed = safely({}) { refreshTasks() } != null
                warning = when {
                    saved == null || !refreshed -> "Не удалось сверить историю и задачи. Проверьте их после восстановления связи."
                    rejected -> "Предложение истекло или больше недоступно. История и задачи обновлены."
                    else -> "Ответ на решение не получен. История и задачи обновлены; повтор не отправлен."
                }
            }
        } finally { deciding = false }
    }

    private companion object {
        val turnStatuses = setOf(AgentStatus.ANSWER, AgentStatus.CLARIFY, AgentStatus.PROPOSAL, AgentStatus.ERROR)
        val savedStatuses = turnStatuses + setOf(AgentStatus.CONFIRMED, AgentStatus.CANCELLED)
    }
}

private fun AgentReply?.matches(thread: String, readOnly: Boolean, statuses: Set<AgentStatus>): Boolean =
    this != null && threadId == thread && status in statuses &&
        (status != AgentStatus.PROPOSAL || (!readOnly && proposal?.previewIsComplete() == true))

internal fun AgentProposal.expiration(): Instant? = runCatching { Instant.parse(expiresAt) }.getOrNull()

private fun AgentReply.matchesSelection(pending: AgentProposal, selected: List<String>?): Boolean {
    if (selected == null) return task?.id == pending.taskId && tasks == null
    val saved: List<UserTask?> = tasks ?: return false
    return saved.size == selected.size && saved.map { it?.id }.toSet() == selected.toSet()
}

internal fun AgentReply.displaySteps(): List<AgentStep> = steps.orEmpty().map { step ->
    if (!step.success || !step.summary.orEmpty().contains("Требуется подтверждение")) step
    else when (status) {
        AgentStatus.CONFIRMED -> step.copy(summary = tasks?.let { "Сохранено задач: ${it.size}." } ?: "Задача сохранена.")
        AgentStatus.CANCELLED -> step.copy(summary = "Предложение отменено. Изменения не применены.")
        else -> step
    }
}

private fun AgentProposal.previewIsComplete(): Boolean {
    if (id.isNullOrBlank() || expiration() == null || !validChange(action, taskId, after, before)) return false
    val group: List<AgentChange?> = changes ?: return true
    return group.size in 2..10 && group.all { it != null && validChange(it.action, it.taskId, it.after, it.before) } &&
        group.first() == AgentChange(action, taskId, after, before) && group.map { it?.taskId }.distinct().size == group.size
}

private fun validChange(operation: AgentAction?, taskId: String?, proposed: TaskWrite?, before: UserTask?): Boolean {
    return !taskId.isNullOrBlank() &&
        proposed != null && previewFieldsPresent(proposed.title, proposed.priority) && when (operation) {
            AgentAction.CREATE_TASK -> before == null
            AgentAction.UPDATE_TASK -> before?.let { it.id == taskId && previewFieldsPresent(it.title, it.priority) } == true
            null -> false
        }
}

// Gson can return null for required generated fields in a malformed response.
private fun previewFieldsPresent(title: String?, priority: TaskPriority?) = !title.isNullOrBlank() && priority != null
