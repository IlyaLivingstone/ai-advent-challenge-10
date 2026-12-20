package brain.mobile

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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import brain.NoteRules
import brain.client.Hit
import brain.client.NoteWrite
import brain.client.Processing
import kotlinx.coroutines.launch

internal fun Card.syncStatus() = when (outgoing?.state) {
    Outgoing.QUEUED -> if (sending) "Отправляется" else "На устройстве · ждёт синхронизации"
    Outgoing.CONFLICT -> "Конфликт · черновик на устройстве"
    Outgoing.REJECTED -> "Не отправлено · черновик на устройстве"
    else -> if (draft != null) "Черновик на устройстве" else "Сохранено"
}
internal fun Processing.label() = when (this) {
    Processing.PENDING -> "ИИ: в очереди"
    Processing.PROCESSING -> "ИИ: обрабатывается"
    Processing.READY -> "ИИ: готово"
    Processing.FAILED -> "ИИ: ошибка обработки"
    Processing.PRIVATE -> "Приватная — без ИИ"
}
internal fun tags(text: String) = text.split(',').map(String::trim).filter(String::isNotEmpty).distinct()

@Composable
internal fun NotesScreen(cards: List<Card>, filter: Int, onFilter: (Int) -> Unit, listState: LazyListState,
                         create: (() -> Unit)?, selected: String?, open: (String) -> Unit) {
    val shown = cards.filter { if (filter == 2) it.content.archived else !it.content.archived && (filter == 0 || it.content.favorite) }
    LazyColumn(state = listState, contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 92.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        create?.let { action -> item { CreateCardButton(false, action) } }
        item { Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("Все", "Избранное", "Архив").forEachIndexed { index, text ->
                FilterChip(filter == index, onClick = { onFilter(index) }, label = { Text(text) })
            }
        } }
        if (shown.isEmpty()) item { Text("Нет заметок в этой ленте.") }
        items(shown, key = { it.id }) { card -> NoteTile(card, open, selected == card.id) }
    }
}

@Composable
internal fun NoteTile(card: Card, open: (String) -> Unit, selected: Boolean = false) {
    ElevatedCard(onClick = { open(card.id) }, modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.elevatedCardColors(containerColor = if (selected)
            MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainerLow)) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            val note = card.content
            Text((if (note.favorite) "★  " else "") + card.label, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (note.text.isNotBlank()) Text(note.text, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (note.tags.isNotEmpty()) Text(note.tags.joinToString("  ") { "#$it" }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall)
            Text(card.syncStatus(), style = MaterialTheme.typography.labelMedium)
            if (note.privateNote) Text("Приватная — без ИИ", style = MaterialTheme.typography.labelMedium)
            else if (card.draft == null) card.remote?.let { Text(it.status.label(), style = MaterialTheme.typography.labelMedium) }
        }
    }
}

@Composable
internal fun Editor(app: BrainApplication, account: Identity, local: Local, id: String, creating: Boolean, observed: Card?, tasks: List<TaskItem>, editTask: (String?) -> Unit, open: (String) -> Unit, close: () -> Unit) {
    var initial by remember { mutableStateOf<Card?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var related by remember { mutableStateOf<List<Hit>>(emptyList()) }
    var editing by remember { mutableStateOf<NoteWrite?>(null) }
    var busy by remember { mutableStateOf(false) }
    var rebase by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(id) {
        safely({ error = it }) {
            val cached = local.card(id)
            initial = if (!creating && cached.remote == null && cached.draft == null) {
                val note = app.remote.request(account) { it.getNote(id) }
                app.schedule(account, periodic = false)
                cached.copy(remote = note)
            } else cached
        }
    }
    val loaded = initial
    if (loaded == null) { error?.let { Warning(it) } ?: LinearProgressIndicator(Modifier.fillMaxWidth()); return }
    var hasObserved by remember { mutableStateOf(false) }
    SideEffect { if (observed != null) hasObserved = true }
    if (observed == null && hasObserved && editing == null && !creating) {
        Column(Modifier.padding(16.dp)) { Warning("Заметка больше недоступна.") }
        return
    }
    val current = observed ?: loaded
    val body = editing ?: current.content
    val pending = current.outgoing?.state == Outgoing.QUEUED
    val savedAi = current.remote?.takeIf { !body.privateNote && editing == null && current.draft == null }
    LaunchedEffect(savedAi?.version, savedAi?.status) {
        related = emptyList()
        if (savedAi?.status == Processing.READY) safely({}) { related = app.remote.request(account) { it.related(id) } }
    }
    fun change(next: NoteWrite) {
        editing = next
        // Unsent text is written immediately, independently of navigation away from the editor.
        app.background.launch { safely({ error = it }) { local.draft(id, next) } }
    }
    fun save(useServerVersion: Boolean) {
        if (busy) return
        busy = true
        error = null
        app.background.launch {
            safely({ error = it }) {
                if (local.enqueue(id, body, useServerVersion)) {
                    app.schedule(account, periodic = false)
                    close()
                } else error = "Изменения уже в очереди или текст не прошёл проверку."
            }
            busy = false
        }
    }
    var tagInput by remember { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
        Text(if (editing != null && !pending) "Черновик на устройстве" else if (current.remote == null && current.draft == null) "Новая заметка" else current.syncStatus(), style = MaterialTheme.typography.labelLarge)
        if (pending) Text("Редактирование отправленной версии станет доступно после синхронизации.")
        val enabled = !pending && !busy
        Field(body.title.orEmpty(), { change(body.copy(title = it.ifBlank { null })) }, "Заголовок", enabled = enabled)
        Field(body.text, { if (it.length <= NoteRules.MAX_TEXT) change(body.copy(text = it)) }, "Текст заметки", lines = 5, enabled = enabled,
            supporting = "${body.text.length}/${NoteRules.MAX_TEXT} · Для диктовки используйте микрофон клавиатуры.")
        Field(tagInput ?: body.tags.joinToString(", "), { tagInput = it; change(body.copy(tags = tags(it))) }, "Теги через запятую", enabled = enabled)
        Field(body.category.orEmpty(), { change(body.copy(category = it.ifBlank { null })) }, "Категория", enabled = enabled)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Switch(body.privateNote, onCheckedChange = { change(body.copy(privateNote = it)) }, enabled = enabled)
            Text("Приватная — без ИИ", Modifier.padding(start = 12.dp))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(body.favorite, { change(body.copy(favorite = !body.favorite)) }, enabled = enabled, label = { Text("Избранное") })
            FilterChip(body.archived, { change(body.copy(archived = !body.archived)) }, enabled = enabled, label = { Text("Архив") })
        }
        Text("Задачи", style = MaterialTheme.typography.titleMedium)
        tasks.filter { it.body.noteId == id }.forEach { task ->
            TextButton(onClick = { editTask(task.id) }) {
                Text((if (task.body.done) "✓ " else "○ ") + task.body.title.ifBlank { "Без названия" } + " · " + task.status())
            }
        }
        if (current.remote != null) {
            OutlinedButton(onClick = { editTask(null) }) { Text("+ Добавить задачу") }
        } else Text("Сначала сохраните и синхронизируйте заметку, чтобы связать с ней задачу.")
        if (body.tasks.isNotEmpty()) {
            Text("Старый чек-лист черновика", style = MaterialTheme.typography.labelLarge)
            body.tasks.forEach { Text(it.text) }
        }
        error?.let { Warning(it) }
        current.outgoing?.reason?.let { Warning(it) }
        val conflict = current.outgoing?.state == Outgoing.CONFLICT
        if (conflict) {
            OutlinedButton(enabled = enabled, onClick = {
                app.background.launch { safely({ error = it }) { local.preserveAsNew(id)?.let(open) } }
            }) { Text("Сохранить как новую заметку") }
            if (current.remote != null) OutlinedButton(enabled = enabled && NoteRules.validText(body.text), onClick = { rebase = true }) { Text("Заменить серверную версию…") }
        } else Button(enabled = enabled && NoteRules.validText(body.text), onClick = { save(false) }) { Text("Сохранить") }
        savedAi?.let { note ->
            ElevatedCard(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(note.status.label(), style = MaterialTheme.typography.titleMedium)
                    note.summary?.let { Text(it) }
                    note.failure?.let { Warning(it) }
                    if (note.status == Processing.FAILED) OutlinedButton(enabled = !busy, onClick = {
                        busy = true
                        scope.launch {
                            safely({ error = it }) {
                                val key = newId()
                                app.remote.request(account) { it.retryNote(id, key, note.version) }
                                app.schedule(account, periodic = false)
                            }
                            busy = false
                        }
                    }) { Text("Повторить обработку") }
                    if (related.isNotEmpty()) Text("Связанные заметки", style = MaterialTheme.typography.labelLarge)
                    related.forEach { hit -> TextButton(onClick = { open(hit.id) }) { Text(hit.title) } }
                }
            }
        }
    }
    if (rebase) AlertDialog(onDismissRequest = { rebase = false }, title = { Text("Заменить серверные изменения?") },
        text = { Text("Ваша версия заменит текущий текст и поля заметки. Можно сохранить отдельную копию вместо замены.") },
        confirmButton = { TextButton(onClick = { rebase = false; save(true) }) { Text("Заменить") } },
        dismissButton = { TextButton(onClick = { rebase = false }) { Text("Отмена") } })
}
