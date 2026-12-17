package brain.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import brain.client.Filters
import brain.client.Hit
import brain.client.Search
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
