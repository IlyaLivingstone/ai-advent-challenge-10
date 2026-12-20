package brain.mobile

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import brain.client.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.job
import kotlinx.coroutines.withTimeoutOrNull
import java.net.SocketTimeoutException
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
    val selectedIds: List<String>? = null,
    val noteEdit: AgentNoteEdit? = null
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

internal class ChatState(private val storage: ChatStorage, private val timeoutMs: Long = CHAT_TIMEOUT_MS,
                         private val clock: () -> Instant = Instant::now) {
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
    var issue by mutableStateOf<ChatIssue?>(null)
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
    fun coolingDown(now: Instant = clock()) = issue?.retryAt?.isAfter(now) == true
    fun proposal(now: Instant = clock()): AgentProposal? = turns.lastOrNull()?.let { turn ->
        turn.reply.takeIf { it.status == AgentStatus.PROPOSAL && !turn.readOnly }?.proposal
    }?.takeIf { it.id != draft.blockedProposal && it.expiration()?.isAfter(now) == true }

    fun edit(change: ChatDraft.() -> ChatDraft) {
        draft = draft.change()
        storage.save(thread, draft)
    }

    fun localDrafts() = storage.drafts()

    fun selectedTasks(proposal: AgentProposal): List<String>? {
        val ids = proposal.changes?.map { it.taskId } ?: return if (proposal.action == AgentAction.CREATE_NOTE) emptyList() else null
        return if (draft.selectionProposal == proposal.id) ids.filter { it in draft.selectedIds.orEmpty() } else ids
    }

    // Keep all titles while editing; unchecked rows must survive re-selection and rotation.
    fun noteFields(proposal: AgentProposal): AgentNoteEdit {
        val note = requireNotNull(proposal.note)
        val changes = proposal.changes.orEmpty()
        return draft.noteEdit?.takeIf { draft.selectionProposal == proposal.id && it.taskTitles.size == changes.size }
            ?: AgentNoteEdit(note.title, note.text, changes.map { it.after.title })
    }

    fun editNote(proposalId: String, fields: AgentNoteEdit) {
        if (busy || needsHistory || draft.readOnly) return
        val pending = proposal()?.takeIf { it.id == proposalId && it.action == AgentAction.CREATE_NOTE } ?: return
        if (fields.taskTitles.size != pending.changes.orEmpty().size) return
        val ids = selectedTasks(pending)
        edit { copy(selectionProposal = pending.id, selectedIds = ids, noteEdit = fields) }
    }

    fun checkedNote(proposal: AgentProposal): AgentNoteEdit? {
        val fields = noteFields(proposal)
        val selected = selectedTasks(proposal).orEmpty()
        val titles = fields.taskTitles.filterIndexed { index, _ -> proposal.changes.orEmpty()[index].taskId in selected }
        if (!validField(fields.title, 500) || !validField(fields.text, 50000) ||
            titles.any { !validField(it, 2000) } || titles.map { it.trim { c -> Character.isWhitespace(c) } }.distinct().size != titles.size) return null
        return fields.copy(taskTitles = titles)
    }

    fun selectTask(proposalId: String, taskId: String, checked: Boolean) {
        if (busy || needsHistory || draft.readOnly) return
        val pending = proposal()?.takeIf { it.id == proposalId } ?: return
        val ids = pending.changes?.map { it.taskId } ?: return
        if (taskId !in ids) return
        val current = selectedTasks(pending).orEmpty()
        val selected = ids.filter { if (it == taskId) checked else it in current }
        edit { copy(selectionProposal = pending.id, selectedIds = selected, noteEdit = noteEdit.takeIf { selectionProposal == pending.id }) }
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
        if (!coolingDown()) issue = null
        scrollRevision++
    }

    suspend fun loadHistory(reconcile: Boolean = false, fetch: suspend (String) -> List<ConversationTurn>) {
        if ((!needsHistory && !reconcile) || busy) return
        val requested = thread
        val revision = ++historyRevision
        loading = true
        warning = null
        try {
            val saved = safely({ if (historyRevision == revision) warning = "Не удалось загрузить диалог. $it" }) { fetch(requested) }
            if (saved != null && historyRevision == revision) {
                val valid = saved.filter { it.reply.matches(requested, it.readOnly, savedStatuses) }
                if (reconcile && valid.size > turns.size && valid.lastOrNull()?.question == draft.question.trim()) {
                    edit { copy(question = "") }
                    emptyThreads -= thread
                }
                turns = valid
                if (reconcile) issue = null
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
        if (busy || coolingDown() || needsHistory || !isValidChatQuestion(draft.question) || (!draft.readOnly && proposal() != null)) return
        val start = draft
        val request = ConversationRequest(thread, start.question.trim(), Filters(tags = tags(start.tags).ifEmpty { null },
            category = start.category.trim().ifBlank { null }, favorite = true.takeIf { start.favorite }, archived = false),
            ZoneId.systemDefault().id, start.readOnly)
        val job = currentCoroutineContext().job
        streamJob = job
        preview = StreamPreview(request.question)
        warning = null
        issue = null
        scrollRevision++
        try {
            // Pair distinguishes clean EOF (no terminal frame) from the total deadline.
            val completed = withTimeoutOrNull(timeoutMs) {
                val result = stream(request).firstOrNull { event ->
                    val live = preview?.takeIf { streamJob == job && thread == request.threadId } ?: return@firstOrNull true
                    when (event.type) {
                        ConversationEventType.step -> event.step?.let { preview = live.copy(steps = live.steps + it) }
                        ConversationEventType.source -> event.citation?.let { preview = live.copy(citations = live.citations + it) }
                        ConversationEventType.delta -> preview = live.copy(text = live.text + event.text.orEmpty())
                        else -> Unit
                    }
                    event.type == ConversationEventType.done || event.type == ConversationEventType.error
                }
                Pair(result, Unit)
            }
            if (streamJob != job || thread != request.threadId) return
            val result = completed?.first
            val reply = result?.reply
            if (result?.type == ConversationEventType.done && reply.matches(request.threadId, start.readOnly, turnStatuses)) {
                turns += ConversationTurn(request.question, requireNotNull(reply), clock().toString(), start.readOnly)
                emptyThreads -= thread
                edit { copy(question = if (question == start.question) "" else question, selectionProposal = null, selectedIds = null, noteEdit = null) }
                scrollRevision++
            } else issue = if (result?.type == ConversationEventType.error) {
                chatIssue(null, result.text, null, clock())
            } else interruptedChat(timeout = completed == null)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (streamJob == job && thread == request.threadId) issue = when (e) {
                is ConversationSseError -> chatIssue(e.code, e.text, e.retryAfter, clock())
                is ApiError -> chatIssue(e.problem?.code, e.problem?.message, e.retryAfter, clock(), e.status)
                is NoSession -> ChatIssue("Сессия истекла.", "Войдите снова.")
                else -> interruptedChat(timeout = e is SocketTimeoutException)
            }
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
        val noteEdit = if (choice == AgentDecision.CONFIRM && pending.action == AgentAction.CREATE_NOTE) {
            checkedNote(pending) ?: return
        } else null
        if (selected != null && selected.isEmpty() && noteEdit == null) return
        deciding = true
        warning = null
        // If Android is killed during the request, never offer an automatic replay on restart.
        edit { copy(blockedProposal = pending.id) }
        try {
            var rejected = false
            val reply = safely({}) {
                try { send(AgentDecisionRequest(thread, pending.id, choice, selected, noteEdit)) }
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
        } finally {
            deciding = false
            if (draft.noteEdit != null) edit { copy(noteEdit = null) }
        }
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
    if (pending.action == AgentAction.CREATE_NOTE) {
        val id = pending.note?.id ?: return false
        val saved: List<UserTask?> = tasks.orEmpty()
        return note?.id == id && selected != null && saved.size == selected.size &&
            saved.all { it?.noteId == id } && saved.map { it?.id }.toSet() == selected.toSet()
    }
    if (note != null) return false
    if (selected == null) return task?.id == pending.taskId && tasks == null
    val saved: List<UserTask?> = tasks ?: return false
    return saved.size == selected.size && saved.map { it?.id }.toSet() == selected.toSet()
}

internal fun AgentReply.savedLabel() = when {
    note != null && tasks.isNullOrEmpty() -> "Заметка сохранена"
    note != null -> "Заметка сохранена. Создано задач: ${tasks.orEmpty().size}"
    else -> tasks?.let { "Сохранено задач: ${it.size}" } ?: "Задача сохранена"
}

internal fun AgentReply.displaySteps(): List<AgentStep> = steps.orEmpty().map { step ->
    if (!step.success || !step.summary.orEmpty().contains("Требуется подтверждение")) step
    else when (status) {
        AgentStatus.CONFIRMED -> step.copy(summary = "${savedLabel()}.")
        AgentStatus.CANCELLED -> step.copy(summary = "Предложение отменено. Изменения не применены.")
        else -> step
    }
}

private fun validField(value: String?, max: Int) = !value.isNullOrBlank() && value.length <= max &&
    '\u0000' !in value && value.codePoints().noneMatch { it in 0xD800..0xDFFF }

private fun AgentProposal.previewIsComplete(): Boolean {
    if (id.isNullOrBlank() || expiration() == null) return false
    if (action == AgentAction.CREATE_NOTE) {
        val draft = note ?: return false
        val rows: List<AgentChange?> = changes.orEmpty()
        return taskId == null && after == null && before == null && !draft.id.isNullOrBlank() &&
            validField(draft.title, 500) && validField(draft.text, 50000) && rows.size <= 10 &&
            rows.all { it != null && it.action == AgentAction.CREATE_TASK && validChange(it.action, it.taskId, it.after, it.before) &&
                it.after == blankTask(draft.id).copy(title = it.after.title) && validField(it.after.title, 2000) } &&
            rows.map { it?.taskId }.distinct().size == rows.size
    }
    if (note != null || taskId == null || after == null || !validChange(action, taskId, after, before)) return false
    val group: List<AgentChange?> = changes ?: return true
    return group.size in 2..10 && group.all { it != null && validChange(it.action, it.taskId, it.after, it.before) } &&
        group.first() == AgentChange(action, taskId, after, before) && group.map { it?.taskId }.distinct().size == group.size
}

private fun validChange(operation: AgentAction?, taskId: String?, proposed: TaskWrite?, before: UserTask?): Boolean {
    return !taskId.isNullOrBlank() &&
        proposed != null && previewFieldsPresent(proposed.title, proposed.priority) && when (operation) {
            AgentAction.CREATE_TASK -> before == null
            AgentAction.UPDATE_TASK -> before?.let { it.id == taskId && previewFieldsPresent(it.title, it.priority) } == true
            AgentAction.CREATE_NOTE, null -> false
        }
}

// Gson can return null for required generated fields in a malformed response.
private fun previewFieldsPresent(title: String?, priority: TaskPriority?) = !title.isNullOrBlank() && priority != null
