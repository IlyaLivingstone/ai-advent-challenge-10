package brain.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import brain.client.EventType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = application as BrainApplication
        setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Color(0xFF245B4D), secondary = Color(0xFF50645A), background = Color(0xFFFAFCF9))) {
                val account by app.remote.identity.collectAsStateWithLifecycle()
                val active = account
                if (active == null) LoginScreen(app)
                else key(active.key()) { AccountScreen(app, active) }
            }
        }
    }
}

internal suspend fun <T> safely(onError: (String) -> Unit, block: suspend () -> T): T? = try {
    block()
} catch (e: CancellationException) { throw e }
catch (e: Exception) {
    onError(when (e) {
        is ApiError -> when (e.status) {
            401 -> "Не удалось войти: проверьте данные или обновите сессию."
            403 -> "Доступ запрещён. Проверьте код приглашения."
            404 -> "Не найдено или больше недоступно."
            409 -> "Конфликт данных. Обновите список."
            429 -> "Слишком много запросов. Попробуйте позже."
            else -> "Ошибка сервера (HTTP ${e.status})."
        }
        is NoSession -> "Войдите снова для синхронизации."
        is IllegalArgumentException -> e.message ?: "Проверьте введённые данные."
        is IOException -> "Нет связи с сервером. Проверьте сеть и адрес."
        else -> "Не удалось выполнить операцию."
    })
    null
}

@Composable
private fun LoginScreen(app: BrainApplication) {
    var origin by rememberSaveable { mutableStateOf(app.remote.lastOrigin()) }
    var email by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var invite by remember { mutableStateOf("") }
    var register by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Surface(Modifier.fillMaxSize()) {
        Column(Modifier.safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text("Second Brain", style = MaterialTheme.typography.headlineLarge)
            Text("Личные заметки, задачи и поиск по своим материалам.")
            Field(origin, { origin = it }, "Адрес API", type = KeyboardType.Uri)
            Field(email, { email = it }, "Электронная почта", type = KeyboardType.Email)
            Field(password, { password = it }, "Пароль", secret = true)
            if (register) Field(invite, { invite = it }, "Код приглашения", secret = true)
            error?.let { Warning(it) }
            Button(enabled = !busy && email.isNotBlank() && password.isNotBlank() && (!register || invite.isNotBlank()), onClick = {
                if (register && password.length < 8) { error = "Пароль должен содержать не менее 8 символов."; return@Button }
                busy = true
                error = null
                scope.launch {
                    safely({ error = it }) {
                        val identity = withContext(Dispatchers.IO) { app.remote.login(origin, email, password, invite.takeIf { register }) }
                        app.schedule(identity)
                    }
                    busy = false
                }
            }) { Text(if (busy) "Подключение…" else if (register) "Создать аккаунт" else "Войти") }
            TextButton(enabled = !busy, onClick = { register = !register; error = null }) {
                Text(if (register) "Уже есть аккаунт" else "Регистрация по приглашению")
            }
            Text("Адрес меняется на экране входа. Для удалённого сервера используйте HTTPS.", style = MaterialTheme.typography.bodySmall)
        }
    }
}

internal enum class Tab(val title: String, val symbol: String) {
    Notes("Заметки", "▤"), Tasks("Задачи", "✓"), Search("Поиск", "⌕"), Chat("Чат", "◌")
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AccountScreen(app: BrainApplication, account: Identity) {
    val local = remember(account) { app.local(account) }
    val cards by local.cards.collectAsStateWithLifecycle(emptyList())
    val tasks by local.tasks.rows.collectAsStateWithLifecycle(emptyList())
    var editingTask by rememberSaveable { mutableStateOf<String?>(null) }
    fun editTask(row: TaskRow?) { editingTask = json.toJson(row) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var tab by rememberSaveable { mutableStateOf(Tab.Notes) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var creating by rememberSaveable { mutableStateOf(false) }
    fun openNote(id: String) { creating = false; selected = id }
    var menu by remember { mutableStateOf(false) }
    var logout by remember { mutableStateOf(false) }
    val chat = remember { ChatState() }
    val scope = rememberCoroutineScope()
    val activeId = selected
    LaunchedEffect(account, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            app.schedule(account)
            launch { while (true) { delay(60_000); app.schedule(account, periodic = false) } }
            while (true) {
                safely({}) {
                    app.remote.stream(account) { it.events() }.collect {
                        if (it.type == EventType.change) app.schedule(account, periodic = false)
                    }
                }
                delay(8_000)
            }
        }
    }
    BackHandler(activeId != null) { selected = null }
    Scaffold(
        modifier = Modifier.imePadding(),
        topBar = { TopAppBar(
            title = { Text(if (activeId != null) "Заметка" else tab.title) },
            navigationIcon = { if (activeId != null) TextButton(onClick = { selected = null }) { Text("Назад") } },
            actions = {
                TextButton(onClick = { app.schedule(account, periodic = false) }) { Text("Синхр.") }
                Box {
                    TextButton(onClick = { menu = true }) { Text("Аккаунт") }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(text = { Text(account.email) }, onClick = { menu = false })
                        DropdownMenuItem(text = { Text("Выйти / сменить сервер") }, onClick = { menu = false; logout = true })
                    }
                }
            }
        ) },
        bottomBar = { if (activeId == null) NavigationBar {
            Tab.entries.forEach { destination -> NavigationBarItem(selected = tab == destination, onClick = { tab = destination },
                icon = { Text(destination.symbol, style = MaterialTheme.typography.titleLarge) }, label = { Text(destination.title) }) }
        } },
        floatingActionButton = { if (activeId == null) {
            if (tab == Tab.Notes) ExtendedFloatingActionButton(onClick = { creating = true; selected = newId() }, text = { Text("Новая заметка") }, icon = { Text("+") })
            if (tab == Tab.Tasks) ExtendedFloatingActionButton(onClick = { editTask(null) }, text = { Text("Новая задача") }, icon = { Text("+") })
        } }
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            if (activeId != null) key(activeId) {
                Editor(app, account, local, activeId, creating, cards.firstOrNull { it.id == activeId }, tasks, ::editTask, ::openNote, { if (selected == activeId) selected = null })
            } else when (tab) {
                Tab.Notes -> NotesScreen(cards) { openNote(it) }
                Tab.Tasks -> TasksScreen(app, account, local, cards, tasks, ::editTask, ::openNote)
                Tab.Search -> SearchScreen(app, account, cards) { openNote(it) }
                Tab.Chat -> ChatScreen(app, account, chat, scope) { openNote(it) }
            }
        }
    }
    editingTask?.let { encoded ->
        val row = remember(encoded) { json.fromJson(encoded, TaskRow::class.java) }
        TaskEditor(app, account, local, row, activeId, cards) { editingTask = null }
    }
    if (logout) AlertDialog(onDismissRequest = { logout = false }, title = { Text("Выйти?") },
        text = { Text("Черновики и очередь остаются на устройстве и доступны только после входа в этот аккаунт на том же сервере.") },
        confirmButton = { TextButton(onClick = {
            logout = false
            app.stop(account)
            // Revocation must outlive removal of this composition.
            app.background.launch { safely({}) { app.remote.logout(account) } }
        }) { Text("Выйти") } }, dismissButton = { TextButton(onClick = { logout = false }) { Text("Отмена") } })
}

@Composable
internal fun Field(value: String, changed: (String) -> Unit, label: String, type: KeyboardType = KeyboardType.Text,
                   lines: Int = 1, secret: Boolean = false, supporting: String? = null, enabled: Boolean = true) {
    OutlinedTextField(value, changed, enabled = enabled, modifier = Modifier.fillMaxWidth(), label = { Text(label) },
        singleLine = lines == 1, minLines = lines, maxLines = if (lines == 1) 1 else 12,
        keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else type),
        visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
        supportingText = supporting?.let { { Text(it) } })
}

@Composable
internal fun Warning(message: String) { Text(message, color = MaterialTheme.colorScheme.error) }
