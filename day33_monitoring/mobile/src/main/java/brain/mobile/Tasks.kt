package brain.mobile

import android.app.DatePickerDialog
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import brain.client.TaskPriority
import brain.client.TaskWrite
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.LocalDate

internal val TaskPriority.label get() = when (this) {
    TaskPriority.LOW -> "Низкий"
    TaskPriority.NORMAL -> "Обычный"
    TaskPriority.HIGH -> "Высокий"
}

internal fun blankTask(noteId: String?) = TaskWrite(0L, "", null, null, TaskPriority.NORMAL, false, noteId)
private val datePattern = Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")
internal fun taskDate(value: String?): LocalDate? = value?.takeIf { it.matches(datePattern) }
    ?.let { runCatching { LocalDate.parse(it) }.getOrNull() }?.takeIf { it.year in 1..9999 }
private fun taskText(value: String?, max: Int): Boolean = value == null ||
    (value.length <= max && '\u0000' !in value && value.codePoints().noneMatch { it in 0xD800..0xDFFF })
internal fun TaskWrite.forQueue(): TaskWrite? = if (title.isBlank() || !taskText(title, 2000) || !taskText(description, 10000) ||
    (!dueDate.isNullOrEmpty() && taskDate(dueDate) == null)) null else
    copy(dueDate = dueDate?.ifEmpty { null })
internal enum class TaskFilter(val label: String) {
    Active("Активные"), Today("Сегодня"), Overdue("Просроченные"), Done("Выполненные");
    fun matches(task: TaskWrite, query: String, today: LocalDate): Boolean {
        val inFilter = when (this) {
            Active -> !task.done
            Today -> !task.done && taskDate(task.dueDate) == today
            Overdue -> !task.done && taskDate(task.dueDate)?.isBefore(today) == true
            Done -> task.done
        }
        val term = query.trim()
        return inFilter && (task.title.contains(term, ignoreCase = true) || task.description?.contains(term, ignoreCase = true) == true)
    }
}

private fun TaskWrite.dueLabel(today: LocalDate): String? = taskDate(dueDate)?.let {
    when {
        done -> "Срок: $it"
        it == today -> "Сегодня · $it"
        it.isBefore(today) -> "Просрочено · $it"
        else -> "Срок: $it"
    }
}

@Composable
private fun TaskField(value: String, changed: (String) -> Unit, label: String, lines: Int = 1,
                      enabled: Boolean = true, supporting: String? = null) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        // Keep the caption outside the outline, including on renderers that don't clip its notch.
        Text(label, Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.labelLarge)
        OutlinedTextField(value, changed, modifier = Modifier.fillMaxWidth().semantics { contentDescription = label },
            enabled = enabled, singleLine = lines == 1, minLines = lines, maxLines = if (lines == 1) 1 else 12,
            supportingText = supporting?.let { { Text(it) } })
    }
}

// One session per route/ID; immediate writes and debounced promotions use the same serial gate.
internal class TaskEditSession(private val id: String, private val store: TaskDraftWriter, private val scope: CoroutineScope,
                               private val schedule: () -> Unit) {
    private data class Edit(val draft: TaskDraft, val predecessor: String?)
    private var edit by mutableStateOf<Edit?>(null)
    private var observed by mutableStateOf<String?>(null)
    private var written: String? = null
    private var timer: Job? = null
    private val lock = Mutex()
    var error by mutableStateOf<String?>(null)
        private set
    fun observe(item: TaskItem?) {
        val revision = edit?.draft?.revision
        if (revision != null && item?.draft?.revision == revision) observed = revision
    }
    fun visible(item: TaskItem?, noteId: String?): TaskWrite = edit?.draft?.takeIf {
        it.revision != observed && it.revision != item?.draft?.revision
    }?.body ?: item?.body ?: blankTask(noteId)
    fun staged(item: TaskItem?) = edit?.draft?.revision?.let { it != observed && it != item?.draft?.revision } == true
    fun clear() { timer?.cancel(); edit = null; written = null; observed = null }
    fun change(body: TaskWrite, item: TaskItem?) {
        val previous = edit?.draft?.revision?.takeUnless { it == observed } ?: item?.draft?.revision
        edit = Edit(TaskDraft(id, json.toJson(body), newId()), previous)
        scope.launch { commit(promote = false, item?.draft) }
        debounce(item?.draft)
    }
    fun debounce(existing: TaskDraft?) {
        timer?.cancel()
        timer = scope.launch { delay(500); commit(promote = true, existing) }
    }
    suspend fun flush(existing: TaskDraft?): Boolean = commit(promote = true, existing)
    private suspend fun commit(promote: Boolean, existing: TaskDraft?): Boolean = lock.withLock {
        error = null
        safely({ error = "Не удалось записать. $it" }) {
            val next = edit
            val revision = next?.draft?.revision ?: existing?.revision
            if (next != null && written != revision) {
                // The latest input can supersede an edit waiting for Room; use the last actual write as proof of ancestry.
                store.persist(next.draft, written?.takeIf { next.predecessor != existing?.revision } ?: next.predecessor)
                written = revision
            }
            if (promote && revision != null && store.enqueue(id, revision)) schedule()
            true
        } ?: false
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun TasksScreen(app: BrainApplication, account: Identity, local: Local, tasks: List<TaskItem>,
                        selected: String?, filter: TaskFilter, onFilter: (TaskFilter) -> Unit, query: String,
                        onQuery: (String) -> Unit, today: LocalDate, listState: LazyListState,
                        navigationBusy: Boolean, toggleSelected: (Boolean) -> Unit, newTask: () -> Unit, open: (String) -> Unit) {
    var error by remember { mutableStateOf<String?>(null) }
    val shown = tasks.filter { filter.matches(it.body, query, today) }
    val outside = tasks.filter { it.problem != null && it !in shown }
    LazyColumn(state = listState, contentPadding = PaddingValues(16.dp, 8.dp, 16.dp, 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item { CreateCardButton(true, newTask, enabled = !navigationBusy) }
        item { TaskField(query, onQuery, "Поиск по задачам") }
        item {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TaskFilter.entries.forEach { value -> FilterChip(filter == value, { onFilter(value) }, label = { Text(value.label) }) }
            }
        }
        error?.let { item { Warning(it) } }
        if (shown.isEmpty()) item { Text(if (tasks.isEmpty()) "Нет задач" else "По этому фильтру и запросу ничего не найдено") }
        if (outside.isNotEmpty()) item { Text("Требуют внимания вне фильтра", style = MaterialTheme.typography.titleSmall) }
        items(outside + shown, key = { it.id }) { item ->
            val task = item.body
            ElevatedCard(onClick = { open(item.id) }, modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.elevatedCardColors(containerColor = if (selected == item.id)
                    MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainerLow)) {
                Row(Modifier.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(task.done, enabled = !navigationBusy && !item.deleting && item.problem == null,
                        onCheckedChange = { done ->
                            error = null
                            if (selected == item.id) toggleSelected(done) else app.background.launch {
                                safely({ error = it }) { if (local.tasks.toggle(item.id, done)) app.schedule(account, periodic = false) }
                            }
                        })
                    Column(Modifier.weight(1f).padding(end = 4.dp)) {
                        Text(task.title.ifBlank { "Без названия" }, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        task.description?.takeIf { it.isNotBlank() }?.let { Text(it, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                        Text(listOfNotNull(task.priority.label, task.dueLabel(today), item.status()).joinToString(" · "), style = MaterialTheme.typography.labelMedium)
                        item.problem?.let { Warning(it) }
                    }
                }
            }
        }
    }
}

@Composable
internal fun TaskEditor(item: TaskItem?, seedNote: String?, creating: Boolean, cards: List<Card>, session: TaskEditSession,
                        navigationBusy: Boolean, today: LocalDate, openNote: (String) -> Unit,
                        runAction: (suspend () -> Unit) -> Unit,
                        resolve: suspend (TaskItem, Boolean) -> Unit, delete: suspend (TaskWrite) -> Unit) {
    SideEffect { session.observe(item) }
    val body = session.visible(item, seedNote)
    var confirm by remember { mutableStateOf<String?>(null) }
    val conflict = item?.problem
    val locked = item?.deleting == true && conflict == null
    val valid = body.forQueue() != null
    val enabled = !locked && !navigationBusy
    val context = LocalContext.current
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
        if (item == null && !creating && !session.staged(item)) { Warning("Задача больше недоступна."); return@Column }
        Text(when {
            conflict != null -> item.status()
            session.staged(item) -> "Записывается на устройстве…"
            item != null -> item.status()
            else -> "Новая задача"
        }, style = MaterialTheme.typography.labelLarge)
        session.error?.let { Warning(it); TextButton(enabled = !navigationBusy, onClick = { runAction {} }) { Text("Повторить запись") } }
        if (locked) Text("Задача ожидает удаления")
        if (conflict != null) {
            Warning(conflict)
            Text(item.server?.let {
                "На сервере: ${it.title} · ${it.priority.label} · ${it.dueLabel(today) ?: "без срока"} · ${if (it.done) "выполнена" else "активна"}\n${it.description.orEmpty()}"
            } ?: "Нет сохранённой серверной версии")
            TextButton(onClick = { confirm = "discard" }, enabled = enabled) { Text("Отказаться от локальных правок…") }
            TextButton(onClick = { confirm = "replace" }, enabled = enabled && valid) { Text(when {
                item.server == null && body.baseVersion > 0 -> "Сохранить копию…"
                item.versionConflict || conflict.startsWith("Конфликт") -> "Заменить на сервере…"
                else -> "Повторить отправку исправленной задачи…"
            }) }
        }
        fun change(update: (TaskWrite) -> TaskWrite) {
            val current = session.visible(item, seedNote)
            val next = update(current)
            if (next != current) session.change(next, item)
        }
        TaskField(body.title, { title -> if (title.length <= 2000) change { it.copy(title = title) } }, "Название", enabled = enabled,
            supporting = if (body.title.isBlank()) "Обязательное поле" else null)
        TaskField(body.description.orEmpty(), { text -> if (text.length <= 10000) change { it.copy(description = text.ifEmpty { null }) } }, "Описание", lines = 3, enabled = enabled)
        if (!taskText(body.title, 2000) || !taskText(body.description, 10000)) Warning("Исправьте недопустимые символы в названии или описании")
        TaskField(body.dueDate.orEmpty(), { date -> if (date.length <= 32) change { it.copy(dueDate = date.ifEmpty { null }) } }, "Срок (ГГГГ-ММ-ДД)", enabled = enabled)
        if (!body.dueDate.isNullOrEmpty() && taskDate(body.dueDate) == null) Warning("Проверьте дату")
        body.dueLabel(today)?.let { Text(it, style = MaterialTheme.typography.labelMedium) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(enabled = enabled, onClick = {
                val day = taskDate(body.dueDate) ?: today
                DatePickerDialog(context, { _, year, month, date ->
                    change { it.copy(dueDate = LocalDate.of(year, month + 1, date).toString()) }
                }, day.year, day.monthValue - 1, day.dayOfMonth).show()
            }) { Text("Выбрать дату") }
            if (body.dueDate != null) TextButton(enabled = enabled, onClick = { change { it.copy(dueDate = null) } }) { Text("Без срока") }
        }
        Box {
            var expanded by remember { mutableStateOf(false) }
            OutlinedButton(enabled = enabled, onClick = { expanded = true }) { Text("Приоритет: ${body.priority.label} ▾") }
            DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                TaskPriority.entries.forEach { priority -> DropdownMenuItem(text = { Text(priority.label) },
                    onClick = { change { it.copy(priority = priority) }; expanded = false }) }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(body.done, { done -> change { it.copy(done = done) } }, enabled = enabled)
            Text("Выполнена")
        }
        val linked = cards.firstOrNull { it.id == body.noteId && it.remote != null }
        if (linked != null) TextButton(enabled = !navigationBusy, onClick = { openNote(linked.id) }) { Text("Заметка: ${linked.label}") }
        else if (body.noteId != null) Warning("Связанная заметка недоступна")
        Box {
            var menu by remember { mutableStateOf(false) }
            OutlinedButton(enabled = enabled, onClick = { menu = true }) { Text(if (body.noteId == null) "Связать с заметкой ▾" else "Изменить связь ▾") }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text("Без заметки") }, onClick = { change { it.copy(noteId = null) }; menu = false })
                cards.filter { it.remote != null }.forEach { card ->
                    DropdownMenuItem(text = { Text(card.label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        onClick = { change { it.copy(noteId = card.id) }; menu = false })
                }
            }
        }
        if ((item != null || session.staged(item)) && conflict == null) TextButton(enabled = enabled, onClick = { confirm = "delete" }) { Warning("Удалить задачу") }
    }
    confirm?.let { action ->
        AlertDialog(onDismissRequest = { confirm = null }, title = { Text(when (action) {
            "delete" -> "Удалить задачу?"
            "discard" -> "Отказаться от локальных правок?"
            else -> "Отправить локальную версию?"
        }) }, text = { Text(when (action) {
            "delete" -> "Связанная заметка останется без изменений."
            "discard" -> "Будет восстановлена доступная серверная версия."
            else -> "Ваша версия будет поставлена в очередь после подтверждения."
        }) }, confirmButton = { TextButton(onClick = {
            confirm = null
            runAction { if (action == "delete") delete(body) else item?.let { resolve(it, action == "discard") } }
        }) { Text(if (action == "delete") "Удалить" else "Подтвердить") } },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text("Отмена") } })
    }
}
