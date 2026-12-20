package brain.mobile

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import brain.client.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

// Match the API constraint in UTF-16 code units, including pasted whitespace.
internal const val MAX_CHAT_QUESTION_LENGTH = 4_000
internal fun isValidChatQuestion(question: String) =
    question.isNotBlank() && question.length <= MAX_CHAT_QUESTION_LENGTH

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ChatScreen(app: BrainApplication, account: Identity, chat: ChatState, scope: CoroutineScope,
                        list: LazyListState, open: (String) -> Unit) {
    val focus = LocalFocusManager.current
    var showFilters by rememberSaveable { mutableStateOf(false) }
    var showHistory by remember { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }
    val fetchHistory: suspend (String) -> List<ConversationTurn> = { thread ->
        app.remote.request(account) { it.conversationHistory(thread) }
    }
    LaunchedEffect(chat.thread, reload) { chat.loadHistory(fetch = fetchHistory) }
    var now by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(Unit) { while (true) { now = Instant.now(); delay(1_000) } }
    val proposal = chat.proposal(now)
    val clarification = chat.turns.lastOrNull()?.reply?.status == AgentStatus.CLARIFY
    val canAsk = !chat.busy && !chat.coolingDown(now) && !chat.needsHistory && (chat.draft.readOnly || proposal == null)
    Column(Modifier.fillMaxSize().padding(horizontal = 12.dp)) {
        Row {
            TextButton(enabled = !chat.deciding, onClick = { focus.clearFocus(); chat.newThread(); showFilters = false }) { Text("Новый диалог") }
            TextButton(enabled = !chat.deciding, onClick = { focus.clearFocus(); showHistory = true }) { Text("История") }
            if (chat.preview != null) TextButton(onClick = chat::stop) { Text("Остановить") }
        }
        LazyColumn(state = list, modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
            if (chat.turns.isEmpty() && chat.preview == null && !chat.needsHistory) item {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("Спросите о заметках или задачах", style = MaterialTheme.typography.titleMedium)
                    Text("Чат помнит контекст диалога. Приватные заметки не участвуют; изменения требуют подтверждения.")
                    listOf("Найди заметки о встречах", "Что из задач просрочено?", "Создай задачу по этой заметке").forEach { example ->
                        TextButton(onClick = { chat.edit { copy(question = example) } }, enabled = canAsk && chat.draft.question.isBlank()) { Text(example) }
                    }
                }
            }
            items(chat.turns.size, key = { "${chat.thread}:$it" }) { i ->
                val turn = chat.turns[i]
                ChatMessages(turn.question) {
                    ReplyDetails(turn.reply, open)
                    turn.reply.takeIf { it.status == AgentStatus.PROPOSAL }?.proposal?.let { shown ->
                        val active = i == chat.turns.lastIndex && proposal?.id == shown.id
                        val selectable = active && !chat.busy && !chat.needsHistory && !chat.draft.readOnly
                        val selected = chat.selectedTasks(shown)
                        val creatingNote = shown.action == AgentAction.CREATE_NOTE
                        val valid = if (creatingNote) chat.checkedNote(shown) != null else selected?.isEmpty() != true
                        if (creatingNote) NotePreview(shown, chat, selected.orEmpty(), selectable)
                        else TaskPreview(shown, open, selected, selectable) { taskId, checked ->
                            chat.selectTask(shown.id, taskId, checked)
                        }
                        Expiration(shown)
                        if (active || chat.deciding && i == chat.turns.lastIndex) {
                            if (creatingNote && !valid) Warning("Заполните заголовок, текст и названия выбранных задач. Названия задач не должны повторяться.")
                            Text(when {
                                chat.deciding -> "Отправляем решение…"
                                chat.draft.readOnly -> "Подтверждение недоступно в режиме чтения."
                                else -> "Изменения применяются только после подтверждения."
                            })
                            val decide: (AgentDecision) -> Unit = { choice ->
                                focus.clearFocus()
                                scope.launch {
                                    chat.decide(shown.id, choice, { app.remote.agentDecision(account, it) }, fetchHistory) {
                                        app.refreshTasks(account, includeNotes = creatingNote)
                                    }
                                }
                            }
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(enabled = selectable && valid, onClick = { decide(AgentDecision.CONFIRM) }) {
                                    Text(when {
                                        creatingNote && selected.isNullOrEmpty() -> "Создать только заметку"
                                        creatingNote -> "Создать заметку и задачи (${selected.orEmpty().size})"
                                        selected == null -> "Подтвердить"
                                        else -> "Подтвердить (${selected.size} из ${shown.changes.orEmpty().size})"
                                    })
                                }
                                OutlinedButton(enabled = active && !chat.busy, onClick = { decide(AgentDecision.CANCEL) }) {
                                    Text(if (selected == null) "Отменить" else "Отменить всё")
                                }
                            }
                        } else Text(if (shown.expiration()?.isAfter(now) != true) "Срок предложения истёк" else "Предложение неактивно")
                    }
                }
            }
            chat.preview?.let { preview -> item(key = "preview") {
                ChatMessages(preview.question) {
                    Text(if (preview.text.isEmpty()) "Ждём ответ ИИ… Можно остановить запрос." else preview.text)
                    Steps(preview.steps)
                    Sources(preview.citations, open)
                }
            } }
            if (chat.loading) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
            if (chat.needsHistory && !chat.loading) item { OutlinedButton(onClick = { reload++ }) { Text("Загрузить диалог") } }
            chat.warning?.let { item { Warning(it) } }
        }
        chat.issue?.let { issue ->
            Warning(issue.message(now))
            if (issue.checkHistory) TextButton(enabled = !chat.busy && !chat.coolingDown(now), onClick = {
                scope.launch { chat.loadHistory(reconcile = true, fetch = fetchHistory) }
            }) { Text("Проверить историю") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(chat.draft.readOnly, { chat.edit { copy(readOnly = !readOnly) } }, enabled = !chat.busy,
                label = { Text("Только чтение") })
            FilterChip(chat.draft.tags.isNotBlank() || chat.draft.category.isNotBlank() || chat.draft.favorite,
                { focus.clearFocus(); showFilters = true }, label = { Text("Фильтры заметок") })
        }
        if (proposal != null && !chat.draft.readOnly && !chat.deciding) Text("Подтвердите или отмените предложение, чтобы продолжить.")
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            OutlinedTextField(chat.draft.question, { if (it.length <= MAX_CHAT_QUESTION_LENGTH) chat.edit { copy(question = it) } },
                label = { Text(if (clarification) "Уточнение" else "Сообщение") }, modifier = Modifier.weight(1f), maxLines = 4,
                enabled = !chat.busy)
            Button(enabled = canAsk && isValidChatQuestion(chat.draft.question), onClick = {
                focus.clearFocus()
                scope.launch { chat.ask { app.remote.conversationStream(account, it) } }
            }) { Text("Отправить") }
        }
        Spacer(Modifier.height(8.dp))
    }
    if (showFilters) AlertDialog(onDismissRequest = { showFilters = false }, title = { Text("Фильтры заметок") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Field(chat.draft.tags, { chat.edit { copy(tags = it) } }, "Теги через запятую", enabled = !chat.busy)
            Field(chat.draft.category, { chat.edit { copy(category = it) } }, "Категория", enabled = !chat.busy)
            FilterChip(chat.draft.favorite, { chat.edit { copy(favorite = !favorite) } }, enabled = !chat.busy,
                label = { Text("Только избранное") })
        }
    }, confirmButton = { TextButton(onClick = { showFilters = false }) { Text("Готово") } })
    if (showHistory) ConversationHistoryDialog(app, account, chat, { showHistory = false }) { id ->
        chat.select(id)
        showFilters = false
        showHistory = false
    }
}

@Composable
private fun ConversationHistoryDialog(app: BrainApplication, account: Identity, chat: ChatState,
                                      dismiss: () -> Unit, select: (String) -> Unit) {
    var conversations by remember { mutableStateOf<List<ConversationSummary>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    val drafts = chat.localDrafts()
    LaunchedEffect(retry) {
        error = null
        conversations = safely({ error = it }) { app.remote.request(account) { it.conversations() } }
    }
    AlertDialog(onDismissRequest = dismiss, title = { Text("История диалогов") }, text = {
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 340.dp)) {
            val saved = conversations.orEmpty()
            items(saved, key = { it.threadId }) { value ->
                TextButton(onClick = { select(value.threadId) }, modifier = Modifier.fillMaxWidth()) {
                    Text(value.title.ifBlank { "Диалог" } + if (value.threadId == chat.thread) " · открыт" else "",
                        maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
            items(drafts - saved.map { it.threadId }.toSet()) { id ->
                TextButton(onClick = { select(id) }, modifier = Modifier.fillMaxWidth()) {
                    Text(if (id == chat.thread) "Черновик · открыт" else "Черновик диалога")
                }
            }
            if (conversations == null && error == null) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
            if (error != null) item { Warning(error.orEmpty()); TextButton(onClick = { retry++ }) { Text("Повторить") } }
            if (conversations?.isEmpty() == true && drafts.isEmpty()) item { Text("Сохранённых диалогов пока нет.") }
        }
    }, confirmButton = { TextButton(onClick = dismiss) { Text("Закрыть") } })
}

@Composable
private fun ChatMessages(question: String, reply: @Composable ColumnScope.() -> Unit) {
    val colors = MaterialTheme.colorScheme
    val border = BorderStroke(1.dp, colors.outlineVariant)
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Surface(
            modifier = Modifier.align(Alignment.End).widthIn(max = 560.dp)
                .fillMaxWidth(.85f).wrapContentWidth(Alignment.End),
            shape = RoundedCornerShape(16.dp, 16.dp, 4.dp, 16.dp),
            color = colors.surfaceVariant, contentColor = colors.onSurface, border = border
        ) {
            Text(question, Modifier.padding(horizontal = 14.dp, vertical = 10.dp))
        }
        Surface(
            modifier = Modifier.widthIn(max = 760.dp).fillMaxWidth(.94f).wrapContentWidth(Alignment.Start),
            shape = RoundedCornerShape(4.dp, 16.dp, 16.dp, 16.dp),
            color = colors.surfaceContainerLow, contentColor = colors.onSurface, border = border
        ) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("SECOND BRAIN", style = MaterialTheme.typography.labelSmall,
                    letterSpacing = 1.3.sp, color = colors.onSurfaceVariant)
                reply()
            }
        }
    }
}

@Composable
private fun ReplyDetails(reply: AgentReply, open: (String) -> Unit) {
    when (reply.status) {
        AgentStatus.ERROR -> Warning(reply.text.orEmpty().ifBlank { "Не удалось завершить запрос." })
        else -> {
            val label = when (reply.status) {
                AgentStatus.CLARIFY -> "Нужно уточнение"
                AgentStatus.CONFIRMED -> reply.savedLabel()
                AgentStatus.CANCELLED -> "Предложение отменено"
                else -> null
            }
            label?.let { Text(it, style = MaterialTheme.typography.labelLarge) }
            if (!reply.text.isNullOrBlank()) Text(reply.text)
            if (reply.status == AgentStatus.CONFIRMED) {
                reply.note?.let { note ->
                    TextButton(onClick = { open(note.id) }) { Text("Открыть заметку: ${note.title.orEmpty()}") }
                }
                reply.tasks.orEmpty().forEach { task -> Text("• ${task.title}") }
            }
        }
    }
    Steps(reply.displaySteps())
    Sources(reply.citations.orEmpty(), open)
}

@Composable
private fun Steps(steps: List<AgentStep>) {
    if (steps.isEmpty()) return
    var expanded by rememberSaveable { mutableStateOf(false) }
    TextButton(onClick = { expanded = !expanded }) { Text(if (expanded) "Скрыть шаги" else "Шаги (${steps.size})") }
    if (expanded) steps.forEach { step ->
        val detail = "${step.tool}: ${step.summary}"
        if (step.success) Text("Выполнено · $detail") else Warning("Ошибка · $detail")
    }
}

@Composable
private fun Sources(citations: List<Citation>, open: (String) -> Unit) {
    if (citations.isNotEmpty()) Text("Источники", style = MaterialTheme.typography.labelLarge)
    citations.forEach { citation ->
        TextButton(onClick = { open(citation.id) }) { Text(citation.title.ifBlank { "Открыть источник" }) }
        Text("«${citation.quote}»", style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun NotePreview(proposal: AgentProposal, chat: ChatState, selected: List<String>, enabled: Boolean) {
    val fields = chat.noteFields(proposal)
    Text("Новая заметка", style = MaterialTheme.typography.titleMedium)
    OutlinedTextField(fields.title, { if (it.length <= 500) chat.editNote(proposal.id, fields.copy(title = it)) },
        label = { Text("Заголовок") }, modifier = Modifier.fillMaxWidth(), enabled = enabled, singleLine = true)
    OutlinedTextField(fields.text, { if (it.length <= 50000) chat.editNote(proposal.id, fields.copy(text = it)) },
        label = { Text("Текст заметки") }, modifier = Modifier.fillMaxWidth(), enabled = enabled, minLines = 3, maxLines = 8)
    if (!proposal.changes.isNullOrEmpty()) Text("Выберите задачи для этой заметки. Можно снять все отметки.")
    proposal.changes.orEmpty().forEachIndexed { index, change ->
        val checked = change.taskId in selected
        Row(Modifier.fillMaxWidth().toggleable(checked, enabled = enabled, role = Role.Checkbox,
            onValueChange = { chat.selectTask(proposal.id, change.taskId, it) }).heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Checkbox(checked, onCheckedChange = null, enabled = enabled)
            Text("Создать задачу ${index + 1}")
        }
        OutlinedTextField(fields.taskTitles[index], { title ->
            if (title.length <= 2000) {
                val titles = fields.taskTitles.toMutableList().apply { this[index] = title }
                chat.editNote(proposal.id, fields.copy(taskTitles = titles))
            }
        }, label = { Text("Название задачи ${index + 1}") }, modifier = Modifier.fillMaxWidth(),
            enabled = enabled && checked, maxLines = 4)
    }
}

@Composable
private fun TaskPreview(proposal: AgentProposal, open: (String) -> Unit, selected: List<String>?,
                        enabled: Boolean, select: (String, Boolean) -> Unit) {
    val changes = proposal.changes ?: listOf(AgentChange(proposal.action, proposal.taskId ?: return, proposal.after ?: return, proposal.before))
    if (selected != null && enabled) Text("Отметьте задачи, которые хотите сохранить. Остальные останутся без изменений.")
    changes.forEachIndexed { index, change ->
        HorizontalDivider()
        val action = if (change.action == AgentAction.CREATE_TASK) "Создание задачи" else "Изменение задачи"
        if (selected == null) Text(action, style = MaterialTheme.typography.titleMedium)
        else {
            val checked = change.taskId in selected
            Row(Modifier.fillMaxWidth().toggleable(checked, enabled = enabled, role = Role.Checkbox,
                onValueChange = { select(change.taskId, it) }).heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Checkbox(checked, onCheckedChange = null, enabled = enabled)
                Text("${index + 1}. $action: ${change.after.title}", style = MaterialTheme.typography.titleMedium)
            }
        }
        val before = change.before
        if (before == null) Text("До: задачи ещё нет") else TaskPreviewFields("До", before.write(), open)
        TaskPreviewFields("После", change.after, open)
    }
}

@Composable
private fun Expiration(proposal: AgentProposal) {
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
