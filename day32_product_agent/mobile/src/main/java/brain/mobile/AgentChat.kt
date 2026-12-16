package brain.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import brain.client.AgentAction
import brain.client.AgentDecision
import brain.client.AgentDecisionRequest
import brain.client.AgentProposal
import brain.client.AgentReply
import brain.client.AgentRequest
import brain.client.AgentStatus
import brain.client.Filters
import brain.client.TaskPriority
import brain.client.TaskWrite
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

// Match the API constraint in UTF-16 code units, including pasted whitespace.
internal const val MAX_CHAT_QUESTION_LENGTH = 4_000
internal fun isValidChatQuestion(question: String) =
    question.isNotBlank() && question.length <= MAX_CHAT_QUESTION_LENGTH

internal data class Turn(
    val question: String,
    val reply: AgentReply? = null,
    val resolution: AgentReply? = null,
    val stale: Boolean = false,
    val warning: String? = null
)

// Kept per signed-in composition. Agent turns and decisions never go into the offline outbox.
internal class ChatState {
    var thread by mutableStateOf(newId())
        private set
    var turns by mutableStateOf(emptyList<Turn>())
        private set
    var question by mutableStateOf("")
    var tagFilter by mutableStateOf("")
    var category by mutableStateOf("")
    var favorite by mutableStateOf(false)
    var running by mutableStateOf(false)
        private set

    val proposal: AgentProposal?
        get() = turns.lastOrNull()?.takeIf { !it.stale && it.resolution == null && it.reply?.status == AgentStatus.PROPOSAL }?.reply?.proposal

    fun reset() {
        if (running) return
        thread = newId()
        turns = emptyList()
        question = ""
    }

    private fun update(change: (Turn) -> Turn) {
        turns = turns.dropLast(1) + change(turns.last())
    }

    suspend fun ask(send: suspend (AgentRequest) -> AgentReply) {
        if (running || proposal != null || !isValidChatQuestion(question)) return
        val request = AgentRequest(thread, question.trim(), Filters(tags = tags(tagFilter).ifEmpty { null },
            category = category.trim().ifBlank { null }, favorite = true.takeIf { favorite }, archived = false), ZoneId.systemDefault().id)
        running = true
        turns += Turn(request.question)
        question = ""
        try {
            val reply = safely({ message -> update { it.copy(warning = message) } }) { send(request) } ?: return
            if (reply.threadId != thread || reply.status !in TURN_STATUSES ||
                (reply.status == AgentStatus.PROPOSAL && reply.proposal?.let { it.previewIsComplete() } != true)) {
                update { it.copy(warning = "Сервер вернул неполный или неожиданный ответ.") }
            } else update { it.copy(reply = reply) }
        } finally { running = false }
    }

    suspend fun decide(
        proposalId: String, choice: AgentDecision,
        send: suspend (AgentDecisionRequest) -> AgentReply,
        refreshTasks: suspend () -> Unit
    ) {
        val pending = proposal?.takeIf { it.id == proposalId } ?: return
        if (running) return
        running = true
        update { it.copy(warning = null) }
        try {
            val reply = safely({ message ->
                update { it.copy(warning = "$message Результат решения неизвестен. Проверьте список задач перед повтором.") }
            }) {
                try { send(AgentDecisionRequest(thread, pending.id, choice)) }
                catch (e: ApiError) {
                    if (e.status !in setOf(404, 409)) throw e
                    update { it.copy(stale = true, warning = "Предложение истекло или больше недоступно. Проверьте задачи и попросите агента подготовить новое.") }
                    null
                }
            } ?: return
            if (reply.threadId != thread || reply.status !in DECISION_STATUSES ||
                (reply.status == AgentStatus.CONFIRMED && reply.task?.id != pending.taskId)) {
                update { it.copy(warning = "Не удалось проверить результат решения. Проверьте список задач.") }
                return
            }
            update { it.copy(resolution = reply) }
            if (reply.status == AgentStatus.CONFIRMED) safely({
                update { it.copy(warning = "Задача сохранена на сервере, но список пока не обновился. Нажмите «Синхр.», чтобы повторить.") }
            }) { refreshTasks() }
        } finally { running = false }
    }

    private companion object {
        val TURN_STATUSES = setOf(AgentStatus.ANSWER, AgentStatus.CLARIFY, AgentStatus.PROPOSAL, AgentStatus.ERROR)
        val DECISION_STATUSES = setOf(AgentStatus.CONFIRMED, AgentStatus.CANCELLED, AgentStatus.ERROR)
    }
}

private fun AgentProposal.previewIsComplete(): Boolean {
    val proposed: TaskWrite? = after
    val operation: AgentAction? = action
    return !id.isNullOrBlank() && !taskId.isNullOrBlank() && !expiresAt.isNullOrBlank() &&
        proposed != null && previewFieldsPresent(proposed.title, proposed.priority) && when (operation) {
            AgentAction.CREATE_TASK -> before == null
            AgentAction.UPDATE_TASK -> before?.let { it.id == taskId && previewFieldsPresent(it.title, it.priority) } == true
            null -> false
        }
}

// Gson can return null for required generated fields in a malformed response.
private fun previewFieldsPresent(title: String?, priority: TaskPriority?) = !title.isNullOrBlank() && priority != null

@Composable
internal fun ChatScreen(app: BrainApplication, account: Identity, chat: ChatState, scope: CoroutineScope, open: (String) -> Unit) {
    val list = rememberLazyListState()
    val focus = LocalFocusManager.current
    var showFilters by remember { mutableStateOf(false) }
    val last = chat.turns.lastOrNull()
    LaunchedEffect(chat.turns.size, last?.reply, last?.resolution) {
        if (last != null) list.scrollToItem(chat.turns.size)
    }
    LazyColumn(state = list, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
        item {
            Text("Агент ищет в заметках и работает с задачами. Приватные и архивные заметки не участвуют в поиске.")
            TextButton(enabled = !chat.running && chat.turns.isNotEmpty() && chat.proposal == null, onClick = chat::reset) { Text("Новый диалог") }
        }
        items(chat.turns.size) { i ->
            val turn = chat.turns[i]
            val isLast = i == chat.turns.lastIndex
            ElevatedCard(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(turn.question, style = MaterialTheme.typography.titleMedium)
                    turn.reply?.let { ReplyDetails(it, open) }
                    if (turn.reply == null && chat.running && isLast) Text("Агент работает…")
                    turn.reply?.takeIf { it.status == AgentStatus.PROPOSAL }?.proposal?.let { proposal ->
                        TaskPreview(proposal, open)
                        if (isLast && chat.proposal?.id == proposal.id) {
                            Text(if (chat.running) "Отправляем решение…" else "Изменения применяются только после подтверждения.")
                            Button(enabled = !chat.running, onClick = {
                                scope.launch { chat.decide(proposal.id, AgentDecision.CONFIRM,
                                    { app.remote.agentDecision(account, it) }, { app.refreshTasks(account) }) }
                            }) { Text("Подтвердить") }
                            OutlinedButton(enabled = !chat.running, onClick = {
                                scope.launch { chat.decide(proposal.id, AgentDecision.CANCEL,
                                    { app.remote.agentDecision(account, it) }, { app.refreshTasks(account) }) }
                            }) { Text("Отменить") }
                        }
                    }
                    turn.resolution?.let { ReplyDetails(it, open) }
                    turn.warning?.let { Warning(it) }
                }
            }
        }
        item {
            val canAsk = !chat.running && chat.proposal == null
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (chat.proposal != null) Text("Подтвердите или отмените предложение, чтобы продолжить.")
                val clarification = last?.reply?.status == AgentStatus.CLARIFY && last.resolution == null
                Field(chat.question, { if (it.length <= MAX_CHAT_QUESTION_LENGTH) chat.question = it },
                    if (clarification) "Уточнение" else "Сообщение агенту", lines = 2,
                    supporting = "${chat.question.length} / $MAX_CHAT_QUESTION_LENGTH", enabled = canAsk)
                Button(enabled = canAsk && isValidChatQuestion(chat.question), onClick = {
                    focus.clearFocus()
                    scope.launch { chat.ask { app.remote.agentTurn(account, it) } }
                }) { Text(if (clarification) "Отправить уточнение" else "Спросить агента") }
                TextButton(onClick = { showFilters = !showFilters }) { Text(if (showFilters) "Скрыть фильтры" else "Фильтры заметок") }
                if (showFilters) {
                    Field(chat.tagFilter, { chat.tagFilter = it }, "Теги через запятую", enabled = canAsk)
                    Field(chat.category, { chat.category = it }, "Категория", enabled = canAsk)
                    FilterChip(chat.favorite, { chat.favorite = !chat.favorite }, enabled = canAsk, label = { Text("Только избранное") })
                }
            }
        }
    }
}

@Composable
private fun ReplyDetails(reply: AgentReply, open: (String) -> Unit) {
    when (reply.status) {
        AgentStatus.ERROR -> Warning(reply.text.orEmpty().ifBlank { "Агент не смог завершить запрос." })
        else -> {
            val label = when (reply.status) {
                AgentStatus.CLARIFY -> "Нужно уточнение"
                AgentStatus.CONFIRMED -> "Задача сохранена"
                AgentStatus.CANCELLED -> "Предложение отменено"
                else -> null
            }
            label?.let { Text(it, style = MaterialTheme.typography.labelLarge) }
            if (!reply.text.isNullOrBlank()) Text(reply.text)
        }
    }
    val steps = reply.steps.orEmpty()
    if (steps.isNotEmpty()) Text("Шаги агента", style = MaterialTheme.typography.labelLarge)
    steps.forEach { step ->
        val detail = "${step.tool}: ${step.summary}"
        if (step.success) Text("Выполнено · $detail") else Warning("Ошибка · $detail")
    }
    val citations = reply.citations.orEmpty()
    if (citations.isNotEmpty()) Text("Источники", style = MaterialTheme.typography.labelLarge)
    citations.forEach { citation ->
        TextButton(onClick = { open(citation.id) }) { Text(citation.title.ifBlank { "Открыть источник" }) }
        Text("«${citation.quote}»", style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun TaskPreview(proposal: AgentProposal, open: (String) -> Unit) {
    HorizontalDivider()
    Text(if (proposal.action == AgentAction.CREATE_TASK) "Создание задачи" else "Изменение задачи", style = MaterialTheme.typography.titleMedium)
    if (proposal.before == null) Text("До: задачи ещё нет")
    else TaskPreviewFields("До", proposal.before.write(), open)
    TaskPreviewFields("После", proposal.after, open)
    val expires = remember(proposal.expiresAt) {
        runCatching { DateTimeFormatter.ofPattern("dd.MM.yyyy HH:mm:ss z", Locale.getDefault())
            .withZone(ZoneId.systemDefault()).format(Instant.parse(proposal.expiresAt)) }.getOrDefault(proposal.expiresAt)
    }
    Text("Предложение действует до $expires", style = MaterialTheme.typography.bodySmall)
}

@Composable
private fun TaskPreviewFields(label: String, task: TaskWrite, open: (String) -> Unit) {
    Text("$label: ${task.title}", style = MaterialTheme.typography.labelLarge)
    Text("Описание: ${task.description?.takeIf { it.isNotBlank() } ?: "нет"}")
    Text("Срок: ${task.dueDate ?: "не задан"} · Приоритет: ${task.priority.label}")
    Text(if (task.done) "Выполнена" else "Не выполнена")
    if (task.noteId == null) Text("Без связанной заметки")
    else TextButton(onClick = { open(task.noteId) }) { Text("Открыть связанную заметку") }
}
