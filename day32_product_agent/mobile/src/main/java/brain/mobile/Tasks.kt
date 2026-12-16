package brain.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import brain.client.TaskPriority
import brain.client.TaskWrite
import kotlinx.coroutines.launch
import java.time.LocalDate

internal val TaskPriority.label get() = when (this) {
    TaskPriority.LOW -> "Низкий"
    TaskPriority.NORMAL -> "Обычный"
    TaskPriority.HIGH -> "Высокий"
}

@Composable
internal fun TasksScreen(app: BrainApplication, account: Identity, local: Local, cards: List<Card>,
                        tasks: List<TaskRow>, edit: (TaskRow) -> Unit, open: (String) -> Unit) {
    var all by rememberSaveable { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val shown = tasks.filter { all || !it.body.done || it.reason != null }
    LazyColumn(contentPadding = PaddingValues(16.dp, 8.dp, 16.dp, 92.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item { FilterChip(all, onClick = { all = !all }, label = { Text("Показывать выполненные") }) }
        error?.let { item { Warning(it) } }
        if (shown.isEmpty()) item { Text("Нет задач. Нажмите +, чтобы добавить задачу.") }
        items(shown, key = { it.id }) { row ->
            val task = row.body
            ElevatedCard(onClick = { edit(row) }, modifier = Modifier.fillMaxWidth()) {
                Row(Modifier.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(task.done, enabled = !row.deleting && row.reason == null, onCheckedChange = { done ->
                        error = null
                        app.background.launch {
                            safely({ error = it }) {
                                local.tasks.save(row, task.copy(done = done))
                                app.schedule(account, periodic = false)
                            }
                        }
                    })
                    Column(Modifier.weight(1f)) {
                        Text(task.title, style = MaterialTheme.typography.titleMedium, maxLines = 3, overflow = TextOverflow.Ellipsis)
                        task.description?.let { Text(it, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                        Text(task.priority.label + (task.dueDate?.let { " · $it" } ?: "") + row.status(), style = MaterialTheme.typography.labelMedium)
                        row.reason?.let { Warning(it) }
                        task.noteId?.let { id ->
                            TextButton(onClick = { open(id) }) { Text(cards.find { it.id == id }?.label ?: "Открыть заметку", maxLines = 1, overflow = TextOverflow.Ellipsis) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun TaskEditor(app: BrainApplication, account: Identity, local: Local, row: TaskRow?,
                       noteId: String?, cards: List<Card>, close: () -> Unit) {
    val initial = remember { row?.body ?: TaskWrite(0L, "", null, null, TaskPriority.NORMAL, false, noteId) }
    var title by rememberSaveable { mutableStateOf(initial.title) }
    var description by rememberSaveable { mutableStateOf(initial.description.orEmpty()) }
    var date by rememberSaveable { mutableStateOf(initial.dueDate.orEmpty()) }
    var priority by rememberSaveable { mutableStateOf(initial.priority) }
    var done by rememberSaveable { mutableStateOf(initial.done) }
    var link by rememberSaveable { mutableStateOf(initial.noteId) }
    var menu by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf(false) }
    val validDate = date.isBlank() || (date.length == 10 && runCatching { LocalDate.parse(date) }.isSuccess)
    val server = row?.server?.let { json.fromJson(it, TaskWrite::class.java) }
    val conflict = row?.reason != null
    val locked = row?.deleting == true && !conflict
    fun save(delete: Boolean = false, discard: Boolean = false) {
        if (busy) return
        busy = true
        val version = if (conflict) server?.baseVersion ?: 0L else initial.baseVersion
        val write = TaskWrite(version, title.trim(), description.trim().ifEmpty { null }, date.ifBlank { null }, priority, done, link)
        app.background.launch {
            safely({ error = it }) {
                local.tasks.save(row, write, delete, discard)
                app.schedule(account, periodic = false)
                close()
            }
            busy = false
        }
    }
    AlertDialog(onDismissRequest = { if (!busy) close() }, title = { Text(if (row == null) "Новая задача" else "Задача") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (locked) Text("Задача ожидает удаления")
                row?.reason?.let { Warning(it) }
                if (conflict) {
                    Text(server?.let { "На сервере: ${it.title} · ${it.priority.label} · ${it.dueDate.orEmpty()}\n${it.description.orEmpty()}" } ?: "Нет сохранённой версии")
                    TextButton(onClick = { save(discard = true) }, enabled = !busy) { Text("Отменить локальные изменения") }
                }
                Field(title, { if (it.length <= 2000) title = it }, "Название", enabled = !locked)
                Field(description, { if (it.length <= 10000) description = it }, "Описание", lines = 2, enabled = !locked)
                Field(date, { date = it }, "Срок (ГГГГ-ММ-ДД)", enabled = !locked)
                if (!validDate) Warning("Проверьте дату")
                Box {
                    var expanded by remember { mutableStateOf(false) }
                    OutlinedButton(onClick = { expanded = true }, enabled = !locked) { Text("Приоритет: ${priority.label} ▾") }
                    DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                        TaskPriority.entries.forEach { value ->
                            DropdownMenuItem(text = { Text(value.label) }, onClick = { priority = value; expanded = false })
                        }
                    }
                }
                Box {
                    OutlinedButton(onClick = { menu = true }, enabled = !locked) {
                        Text(if (link == null) "Без заметки ▾" else cards.find { it.id == link }?.label ?: "Связанная заметка ▾", maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(text = { Text("Без заметки") }, onClick = { link = null; menu = false })
                        cards.filter { it.remote != null || it.outgoing?.state == Outgoing.QUEUED }.forEach { card ->
                            DropdownMenuItem(text = { Text(card.label, maxLines = 1, overflow = TextOverflow.Ellipsis) }, onClick = { link = card.id; menu = false })
                        }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(done, { done = it }, enabled = !locked)
                    Text("Выполнена")
                }
                if (row != null && !locked) TextButton(onClick = { confirm = true }, enabled = !busy) { Warning("Удалить задачу") }
                error?.let { Warning(it) }
            }
        },
        confirmButton = { TextButton(enabled = !busy && !locked && title.isNotBlank() && validDate, onClick = { save() }) {
            Text(when {
                conflict && server != null -> "Заменить на сервере"
                conflict && initial.baseVersion > 0 -> "Сохранить копию"
                else -> "Сохранить"
            })
        } }, dismissButton = { TextButton(onClick = close, enabled = !busy) { Text("Отмена") } })
    if (confirm) AlertDialog(onDismissRequest = { confirm = false }, title = { Text("Удалить задачу?") },
        text = { Text("Связанная заметка останется без изменений.") },
        confirmButton = { TextButton(onClick = { confirm = false; save(delete = true) }) { Warning("Удалить") } },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text("Отмена") } })
}
