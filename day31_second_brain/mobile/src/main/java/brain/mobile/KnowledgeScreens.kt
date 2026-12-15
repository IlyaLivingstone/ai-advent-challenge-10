package brain.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import brain.client.Citation
import brain.client.EventType
import brain.client.Filters
import brain.client.Hit
import brain.client.Question
import brain.client.Search
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.takeWhile
import kotlinx.coroutines.launch

@Composable
internal fun SearchScreen(app: BrainApplication, account: Identity, cards: List<Card>, open: (String) -> Unit) {
    var query by remember { mutableStateOf("") }
    var archive by remember { mutableStateOf(false) }
    var favorites by remember { mutableStateOf(false) }
    var tagFilter by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<Hit>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var running by remember { mutableStateOf(false) }
    var submitted by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val q = query.trim()
    val local = if (q.isEmpty()) emptyList() else cards.filter { card ->
        val note = card.content
        (archive == note.archived) && (!favorites || note.favorite) &&
            (tags(tagFilter).isEmpty() || note.tags.any { tag -> tags(tagFilter).any { it.equals(tag, true) } }) &&
            listOf(card.label, note.text, note.tags.joinToString(" "), note.category.orEmpty()).any { it.contains(q, true) }
    }
    val excluded = cards.filter { it.content.privateNote || archive != it.content.archived }.mapTo(mutableSetOf()) { it.id }
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item { Field(query, { query = it; results = emptyList(); submitted = false; error = null }, "Поиск по заметкам") }
        item { Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(archive, { archive = !archive; results = emptyList(); submitted = false }, label = { Text("Только архив") })
            FilterChip(favorites, { favorites = !favorites; results = emptyList(); submitted = false }, label = { Text("Избранное") })
        } }
        item { Field(tagFilter, { tagFilter = it; results = emptyList(); submitted = false }, "Теги через запятую") }
        item { Button(enabled = q.isNotEmpty() && !running, onClick = {
            val requestTags = tagFilter
            val requestArchive = archive
            val requestFavorites = favorites
            running = true; error = null; submitted = false; results = emptyList()
            scope.launch {
                val found = safely({ if (query.trim() == q) error = it }) {
                    app.remote.request(account) { it.search(Search(q, Filters(tags = tags(requestTags).ifEmpty { null }, archived = requestArchive, favorite = true.takeIf { requestFavorites }), 30)) }
                }
                if (found != null && query.trim() == q && tagFilter == requestTags && archive == requestArchive && favorites == requestFavorites) {
                    results = found; submitted = true
                }
                running = false
            }
        }) { Text(if (running) "Поиск…" else "Искать по смыслу") } }
        error?.let { item { Warning(it) } }
        if (q.isNotBlank()) item { Text("На устройстве · ${local.size}", style = MaterialTheme.typography.titleMedium) }
        items(local, key = { "local-${it.id}" }) { note -> NoteTile(note, open) }
        if (submitted) item { Text("По смыслу", style = MaterialTheme.typography.titleMedium) }
        val visible = results.filterNot { it.id in excluded }
        if (submitted && visible.isEmpty()) item { Text("Нет результатов по смыслу.") }
        items(visible, key = { "semantic-${it.id}" }) { hit ->
            ElevatedCard(onClick = { open(hit.id) }, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) { Text(hit.title, style = MaterialTheme.typography.titleMedium); Text(hit.excerpt) }
            }
        }
    }
}

// Match the API Question constraint, which counts UTF-16 code units.
internal const val MAX_CHAT_QUESTION_LENGTH = 4_000
internal fun isValidChatQuestion(question: String): Boolean =
    question.length <= MAX_CHAT_QUESTION_LENGTH && question.isNotBlank()

internal data class Turn(val question: String, val answer: String = "", val citations: List<Citation> = emptyList(), val warning: String? = null)
internal class ChatState {
    var thread by mutableStateOf(newId())
    var turns by mutableStateOf(emptyList<Turn>())
    var question by mutableStateOf("")
    var tagFilter by mutableStateOf("")
    var category by mutableStateOf("")
    var favorite by mutableStateOf(false)
    var running by mutableStateOf(false)
    var job: Job? = null
    fun update(change: (Turn) -> Turn) {
        if (turns.isNotEmpty()) turns = turns.dropLast(1) + change(turns.last())
    }
}

@Composable
internal fun ChatScreen(app: BrainApplication, account: Identity, chat: ChatState, scope: CoroutineScope, open: (String) -> Unit) {
    val list = rememberLazyListState()
    LaunchedEffect(chat.turns.size, chat.turns.lastOrNull()?.answer?.length) {
        if (chat.turns.isNotEmpty()) list.scrollToItem(chat.turns.size)
    }
    LazyColumn(state = list, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
        item {
            Text("Ответы с источниками из ваших заметок. Приватные и архивные заметки не участвуют.")
            TextButton(enabled = !chat.running && chat.turns.isNotEmpty(), onClick = {
                chat.thread = newId(); chat.turns = emptyList()
            }) { Text("Новый диалог") }
        }
        items(chat.turns.size) { i ->
            val turn = chat.turns[i]
            ElevatedCard(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(turn.question, style = MaterialTheme.typography.titleMedium)
                    if (turn.answer.isNotBlank()) Text(turn.answer)
                    else if (chat.running && i == chat.turns.lastIndex) Text("Ожидаем ответ…")
                    if (turn.citations.isNotEmpty()) Text("Источники", style = MaterialTheme.typography.labelLarge)
                    turn.citations.forEach { citation ->
                        TextButton(onClick = { open(citation.id) }) { Text(citation.title.ifBlank { "Открыть источник" }) }
                        Text("«${citation.quote}»", style = MaterialTheme.typography.bodySmall)
                    }
                    turn.warning?.let { Warning(it) }
                }
            }
        }
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Field(chat.question, { if (it.length <= MAX_CHAT_QUESTION_LENGTH) chat.question = it }, "Вопрос",
                    lines = 3, supporting = "${chat.question.length} / $MAX_CHAT_QUESTION_LENGTH", enabled = !chat.running)
                Field(chat.tagFilter, { chat.tagFilter = it }, "Фильтр по тегам", enabled = !chat.running)
                Field(chat.category, { chat.category = it }, "Категория", enabled = !chat.running)
                FilterChip(chat.favorite, { chat.favorite = !chat.favorite }, enabled = !chat.running, label = { Text("Только избранное") })
                if (chat.running) OutlinedButton(onClick = {
                    chat.update { it.copy(warning = "Генерация остановлена.") }
                    chat.job?.cancel()
                }) { Text("Остановить") }
                else Button(enabled = isValidChatQuestion(chat.question), onClick = {
                    val question = chat.question.takeIf(::isValidChatQuestion)?.trim() ?: return@Button
                    val request = Question(chat.thread, question, Filters(tags = tags(chat.tagFilter).ifEmpty { null },
                        category = chat.category.trim().ifBlank { null }, favorite = true.takeIf { chat.favorite }, archived = false))
                    chat.turns += Turn(question)
                    chat.question = ""; chat.running = true
                    chat.job = scope.launch {
                        var finished = false
                        try {
                            safely({ message -> chat.update { it.copy(warning = message) } }) {
                                app.remote.stream(account) { it.chat(request) }.takeWhile { event ->
                                    when (event.type) {
                                        EventType.delta -> chat.update { it.copy(answer = it.answer + event.text.orEmpty()) }
                                        EventType.source -> event.citation?.let { source -> chat.update { it.copy(citations = (it.citations + source).distinct()) } }
                                        EventType.error -> {
                                            chat.update { it.copy(warning = event.text ?: "Не удалось получить ответ.") }
                                            finished = true
                                        }
                                        EventType.done -> finished = true
                                        else -> Unit
                                    }
                                    !finished
                                }.collect { }
                                if (!finished) chat.update { it.copy(warning = "Поток прервался до конца ответа.") }
                            }
                        } finally { chat.running = false }
                    }
                }) { Text("Спросить") }
            }
        }
    }
}
