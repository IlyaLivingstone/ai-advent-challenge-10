package brain.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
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
import java.time.LocalDate

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = application as BrainApplication
        setContent {
            MaterialTheme(colorScheme = brainColors(isSystemInDarkTheme())) {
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

internal data class CardRoute(val tab: Tab, val id: String, val creating: Boolean = false, val seedNote: String? = null)
internal fun popCard(routes: ArrayList<String>) = ArrayList(routes.dropLast(1))
internal fun selectCard(routes: ArrayList<String>, route: CardRoute, linked: Boolean): ArrayList<String> =
    ArrayList((if (linked || routes.isEmpty()) routes else routes.dropLast(1)) + json.toJson(route))

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AccountScreen(app: BrainApplication, account: Identity) {
    val local = remember(account) { app.local(account) }
    val cards by local.cards.collectAsStateWithLifecycle(emptyList())
    val loadedTasks by local.tasks.items.collectAsStateWithLifecycle(null)
    val tasks = loadedTasks.orEmpty()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var tab by rememberSaveable { mutableStateOf(Tab.Notes) }
    var routes by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
    val encoded = routes.lastOrNull()
    val active = remember(encoded) { encoded?.let { json.fromJson(it, CardRoute::class.java) } }
    val activeTask = active?.takeIf { it.tab == Tab.Tasks }
    val item = tasks.firstOrNull { it.id == activeTask?.id }
    val taskSession = remember(activeTask?.id) { activeTask?.let {
        TaskEditSession(it.id, local.tasks, app.background) { app.schedule(account, periodic = false) }
    } }
    var navigationBusy by remember { mutableStateOf(false) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf(TaskFilter.Active) }
    val taskList = rememberLazyListState()
    val notesList = rememberLazyListState()
    var notesFilter by rememberSaveable { mutableIntStateOf(0) }
    var today by remember { mutableStateOf(LocalDate.now()) }
    fun leave(action: suspend () -> Unit) {
        if (navigationBusy) return
        if (taskSession == null) {
            // Screen changes from a note don't alter its existing independent draft flow.
            app.background.launch { safely({ actionError = it }) { action() } }
        } else {
            navigationBusy = true
            actionError = null
            app.background.launch {
                try { if (taskSession.flush(item?.draft)) safely({ actionError = it }) { action() } }
                finally { navigationBusy = false }
            }
        }
    }
    fun back() = leave { routes = popCard(routes) }
    fun open(route: CardRoute, linked: Boolean = false) {
        if (route.id != active?.id) leave { routes = selectCard(routes, route, linked) }
    }
    val stopFlush by rememberUpdatedState({ taskSession?.let { session -> app.background.launch { session.flush(item?.draft) } } })
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) stopFlush() }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(taskSession, item?.draft?.revision) {
        if (item?.unqueued == true && item.problem == null && item.draft?.body?.forQueue() != null) taskSession?.debounce(item.draft)
    }
    var menu by remember { mutableStateOf(false) }
    var logout by remember { mutableStateOf(false) }
    val chat = remember(account) { ChatState(ChatPreferences(app, account)) }
    val chatList = rememberLazyListState()
    val scope = rememberCoroutineScope()
    // Hoisted above card navigation so returning from a source doesn't move the viewport.
    LaunchedEffect(chat.scrollRevision) {
        if (chat.preview != null) chatList.scrollToItem(chat.turns.size)
        else if (chat.turns.isNotEmpty()) chatList.scrollToItem(chat.turns.lastIndex)
        else chatList.scrollToItem(0)
    }
    LaunchedEffect(account, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            app.schedule(account)
            launch { while (true) { delay(60_000); app.schedule(account, periodic = false) } }
            launch { while (true) { today = LocalDate.now(); delay(1_000) } }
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
    BackHandler(active != null) { back() }
    BoxWithConstraints(Modifier.fillMaxSize()) {
    val wide = maxWidth > 740.dp
    val listWidth = (maxWidth * 0.39f).coerceAtMost(410.dp)
    val section = active?.tab ?: tab
    val createNote = { open(CardRoute(Tab.Notes, newId(), creating = true)) }
    val createTask = { open(CardRoute(Tab.Tasks, newId(), creating = true)) }
    Scaffold(
        modifier = Modifier.imePadding(),
        topBar = { TopAppBar(
            title = { Text(when {
                active == null || wide -> section.title
                active.tab == Tab.Notes -> "Заметка"
                active.creating && item == null -> "Новая задача"
                else -> "Задача"
            }) },
            navigationIcon = { if (active != null) TextButton(onClick = { back() }, enabled = !navigationBusy) { Text("Назад") } },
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
        bottomBar = { if (wide || active == null) NavigationBar {
            Tab.entries.forEach { destination -> NavigationBarItem(selected = section == destination,
                onClick = { leave { tab = destination; routes = arrayListOf() } },
                icon = { Text(destination.symbol, style = MaterialTheme.typography.titleLarge) }, label = { Text(destination.title) }) }
        } },
        floatingActionButton = { if (!wide && section == Tab.Notes && active == null)
            ExtendedFloatingActionButton(onClick = createNote, text = { Text("Новая заметка") }, icon = { Text("+") }) }
    ) { padding ->
        Row(Modifier.fillMaxSize().padding(padding)) {
            if (active == null || wide) {
                val side = wide && (section == Tab.Notes || section == Tab.Tasks)
                Box(if (side) Modifier.width(listWidth).fillMaxHeight() else Modifier.fillMaxSize()) {
                    when (section) {
                        Tab.Notes -> NotesScreen(cards, notesFilter, { notesFilter = it }, notesList,
                            create = createNote.takeIf { wide }, selected = active?.takeIf { it.tab == Tab.Notes }?.id) { open(CardRoute(Tab.Notes, it)) }
                        Tab.Tasks -> if (loadedTasks == null) LinearProgressIndicator(Modifier.fillMaxWidth()) else
                            TasksScreen(app, account, local, tasks, activeTask?.id, filter, { filter = it }, query, { query = it }, today, taskList,
                                navigationBusy, { done ->
                                    val body = taskSession?.visible(item, activeTask?.seedNote)
                                    if (body != null) taskSession.change(body.copy(done = done), item)
                                },
                                 createTask, { open(CardRoute(Tab.Tasks, it)) })
                        Tab.Search -> SearchScreen(app, account, cards) { open(CardRoute(Tab.Notes, it), linked = true) }
                        Tab.Chat -> ChatScreen(app, account, chat, scope, chatList) { open(CardRoute(Tab.Notes, it), linked = true) }
                    }
                }
            }
            if (wide && (section == Tab.Tasks || section == Tab.Notes)) VerticalDivider()
            if (active == null) {
                if (wide && (section == Tab.Tasks || section == Tab.Notes)) {
                    val tasksSection = section == Tab.Tasks
                    EmptyCardPane(Modifier.weight(1f).fillMaxHeight(), tasksSection, !navigationBusy,
                        if (tasksSection) createTask else createNote)
                }
            } else key(active.id) {
                Box(Modifier.weight(1f).fillMaxHeight()) {
                    if (taskSession == null) Editor(app, account, local, active.id, active.creating, cards.firstOrNull { it.id == active.id }, tasks,
                        { task -> open(CardRoute(Tab.Tasks, task ?: newId(), task == null, active.id), linked = true) },
                        { open(CardRoute(Tab.Notes, it), linked = true) }, { if (routes.lastOrNull() == encoded) back() })
                    else if (loadedTasks == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                    else Column {
                        actionError?.let { Warning(it) }
                        TaskEditor(item, active.seedNote, active.creating, cards, taskSession, navigationBusy, today,
                            { open(CardRoute(Tab.Notes, it), linked = true) }, ::leave, resolve = { previous, discard ->
                                val id = local.tasks.resolve(previous, discard)
                                taskSession.clear()
                                if (!discard) app.schedule(account, periodic = false)
                                if (id == null) routes = popCard(routes)
                                else if (id != active.id) routes = selectCard(routes, CardRoute(Tab.Tasks, id), linked = false)
                            }, delete = { body ->
                                local.tasks.delete(active.id, body)
                                app.schedule(account, periodic = false)
                                routes = popCard(routes)
                            })
                    }
                }
            }
        }
    }
    }
    if (logout) AlertDialog(onDismissRequest = { logout = false }, title = { Text("Выйти?") },
        text = { Text("Черновики и очередь остаются на устройстве и доступны только после входа в этот аккаунт на том же сервере.") },
        confirmButton = { TextButton(enabled = !navigationBusy, onClick = {
            logout = false
            leave { app.stop(account); app.remote.logout(account) }
        }) { Text("Выйти") } }, dismissButton = { TextButton(onClick = { logout = false }) { Text("Отмена") } })
}

@Composable
private fun EmptyCardPane(modifier: Modifier, tasks: Boolean, enabled: Boolean, create: () -> Unit) {
    Box(modifier.padding(16.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(if (tasks) "Выберите задачу или создайте новую" else "Выберите заметку или создайте новую")
            CreateCardButton(tasks, create, enabled)
        }
    }
}

@Composable
internal fun CreateCardButton(tasks: Boolean, create: () -> Unit, enabled: Boolean = true) {
    Button(enabled = enabled, onClick = create) { Text(if (tasks) "+ Новая задача" else "+ Новая заметка") }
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
