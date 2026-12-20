package brain.mobile

import brain.NoteRules
import brain.client.AgentAction
import brain.client.AgentChange
import brain.client.AgentDecision
import brain.client.AgentDecisionRequest
import brain.client.AgentNoteDraft
import brain.client.AgentNoteEdit
import brain.client.AgentProposal
import brain.client.AgentReply
import brain.client.AgentStatus
import brain.client.AgentStep
import brain.client.Citation
import brain.client.ConversationEvent
import brain.client.ConversationEventType
import brain.client.ConversationRequest
import brain.client.ConversationSummary
import brain.client.ConversationTurn
import brain.client.EventType
import brain.client.Note
import brain.client.NoteWrite
import brain.client.Processing
import brain.client.TaskPriority
import brain.client.TaskWrite
import brain.client.UserTask
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test
import java.time.LocalDate
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.TimeUnit

class MobileTest {
    @Test fun originAndAccountScope() {
        assertEquals("https://brain.example/", normalizeOrigin(" https://BRAIN.example "))
        assertEquals("http://10.0.2.2:8080/", normalizeOrigin("http://10.0.2.2:8080"))
        for (invalid in listOf("http://brain.example", "https://brain.example/api", "https://user@brain.example", "https://brain.example?x=1")) {
            assertTrue(runCatching { normalizeOrigin(invalid) }.isFailure)
        }
        val a = accountKey("https://a.example/", "user")
        assertEquals(64, a.length)
        assertEquals(a, accountKey("https://a.example/", "user"))
        assertNotEquals(a, accountKey("https://b.example/", "user"))
        assertNotEquals(a, accountKey("https://a.example/", "other"))
    }

    @Test fun sharedValidationAndOfflinePayload() {
        assertFalse(NoteRules.validText(" \n\t"))
        assertFalse(NoteRules.validText("я".repeat(NoteRules.MAX_TEXT + 1)))
        val draft = blankNote().copy(text = "Сохранить без сети", privateNote = true)
        assertTrue(NoteRules.validText(draft.text))
        assertEquals(0L, draft.baseVersion)
        val outgoing = Outgoing(newId(), newId(), json.toJson(draft), newId())
        val decoded = json.fromJson(outgoing.payload, NoteWrite::class.java)
        assertEquals(draft, decoded)
        assertFalse(NoteRules.allowCloud(decoded.privateNote, false))
        assertEquals(outgoing.key, outgoing.copy(state = Outgoing.CONFLICT).key)
        assertEquals(outgoing.payload, outgoing.copy(state = Outgoing.CONFLICT).payload)
    }

    @Test fun chatQuestionLengthMatchesApiBoundary() {
        assertFalse(isValidChatQuestion(" \n\t"))
        assertTrue(isValidChatQuestion("я".repeat(3_999)))
        assertTrue(isValidChatQuestion("я".repeat(4_000)))
        assertFalse(isValidChatQuestion("я".repeat(4_001)))

        val emojiQuestion = "😀".repeat(2_000)
        assertTrue(isValidChatQuestion(emojiQuestion))
        assertFalse(isValidChatQuestion(emojiQuestion + "я"))
    }

    @Test fun parsesMultilineSseAndSources() = runBlocking {
        val input = """
            : heartbeat
            event: delta
            data: {"type":"delta",
            data: "text":"Проверка"}

            event: source
            data: {"type":"source","citation":{"id":"n1","version":2,"title":"Тест","quote":"Цитата"}}

            event: done
            data: {"type":"done"}
        """.trimIndent().replace("\n", "\r\n")
        val events = mutableListOf<brain.client.StreamEvent>()
        readSse(input.reader().buffered()) { events.add(it) }
        assertEquals(listOf(EventType.delta, EventType.source, EventType.done), events.map { it.type })
        assertEquals("Проверка", events[0].text)
        assertEquals("Цитата", events[1].citation?.quote)
        assertEquals(2L, events[1].citation?.version)
    }

    @Test fun refreshRetriesWithSameBodyAndIdempotencyKey() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val origin = "http://127.0.0.1:${server.port}/"
            val vault = TestStorage()
            val remote = Remote(vault)
            server.enqueue(response(session("first", "refresh0")))
            val account = remote.login(origin, "test@example.invalid", "test-password", null)
            val requestBody = blankNote().copy(text = "Офлайн заметка", privateNote = true)
            val id = newId()
            val key = newId()
            server.enqueue(MockResponse().setResponseCode(401))
            server.enqueue(response(session("second", "refresh1")))
            server.enqueue(response("""{"id":"$id","version":1,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","text":"Офлайн заметка","tags":[],"favorite":false,"archived":false,"privateNote":true,"tasks":[],"status":"PRIVATE"}"""))
            assertEquals(1L, remote.request(account) { it.saveNote(id, key, requestBody) }.version)
            val login = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            val first = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            val refresh = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            val retry = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertEquals("android", login.getHeader("X-Client"))
            assertEquals("/api/v1/auth/refresh", refresh.path)
            assertEquals("android", refresh.getHeader("X-Client"))
            assertEquals("""{"refreshToken":"refresh0"}""", refresh.body.readUtf8())
            assertEquals("/api/v1/notes/$id", retry.path)
            assertEquals("Bearer first", first.getHeader("Authorization"))
            assertEquals("Bearer second", retry.getHeader("Authorization"))
            assertEquals(key, first.getHeader("Idempotency-Key"))
            assertEquals(key, retry.getHeader("Idempotency-Key"))
            assertEquals(first.body.readUtf8(), retry.body.readUtf8())
            server.enqueue(response("""{"status":"UP","version":"test"}"""))
            remote.logout(account)
            assertNull(remote.identity.value)
            assertNull(vault.read())
            assertTrue(runCatching { remote.request(account) { it.sync(0) } }.exceptionOrNull() is NoSession)
            val logout = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertEquals("""{"refreshToken":"refresh1"}""", logout.body.readUtf8())
        }
    }

    private val task = TaskWrite(0L, "Макет", "Проверить", "2027-01-02", TaskPriority.HIGH, false, null)
    private val stored = UserTask(newId(), 1L, task.title, task.description, task.dueDate, task.priority, false, null, "2026-01-01T00:00:00Z")

    @Test fun calendarDatesAndFiltersUseTheSuppliedLocalDay() {
        val today = LocalDate.parse("2028-02-29")
        for (invalid in listOf("2027-02-29", "0000-01-01", "10000-01-01", "2028-2-29", "2028-02-29Z", " 2028-02-29")) {
            assertNull(taskDate(invalid))
            assertNull(task.copy(dueDate = invalid).forQueue())
        }
        assertEquals(LocalDate.MIN.withYear(1), taskDate("0001-01-01"))
        assertEquals(today, taskDate("2028-02-29"))
        val due = task.copy(dueDate = today.toString())
        assertTrue(TaskFilter.Today.matches(due, "  ПРОВЕРИТЬ ", today))
        assertFalse(TaskFilter.Today.matches(due, "капуста", today))
        assertTrue(TaskFilter.Overdue.matches(due, "макет", today.plusDays(1)))
        assertFalse(TaskFilter.Overdue.matches(due, "", today))
        assertFalse(TaskFilter.Overdue.matches(due.copy(dueDate = null), "", today.plusDays(1)))
        assertFalse(TaskFilter.Overdue.matches(due.copy(done = true), "", today.plusDays(1)))
        assertTrue(TaskFilter.Done.matches(due.copy(done = true), "", today.plusDays(1)))
    }

    @Test fun invalidDraftDoesNotReplaceValidOutboxAndOnlyOwnAckAdvancesItsVersion() {
        val row = requireNotNull(TaskRow(stored.id).edit(task, false))
        val request = json.fromJson(row.freeze(), TaskRequest::class.java)
        val draft = TaskDraft(stored.id, json.toJson(task.copy(dueDate = "2027-02-29")), "revision")
        val entry = TaskItem(stored.id, row, draft)
        assertEquals("Черновик на устройстве", entry.status())
        assertEquals("2027-02-29", entry.body.dueDate)
        assertNull(entry.body.forQueue())
        assertEquals(task, row.body)
        assertNull(draft.afterAck(request, stored.copy(version = 3)))
        val ack = requireNotNull(draft.afterAck(request, stored))
        assertEquals(draft.revision, ack.revision)
        assertEquals(draft.body.copy(baseVersion = 1), ack.body)
        val remoteChange = TaskRow(stored.id, server = json.toJson(stored.copy(version = 2).write()))
        assertTrue(TaskItem(stored.id, remoteChange, ack).versionConflict)
    }

    @Test fun relatedNavigationRestoresOriginAndWideSelectionReplacesOnlyCurrentCard() {
        val note = CardRoute(Tab.Notes, "note")
        val task = CardRoute(Tab.Tasks, "draft", creating = true, seedNote = note.id)
        val library = arrayListOf<String>()
        val first = selectCard(library, note, linked = false)
        val linked = selectCard(first, task, linked = true)
        assertEquals(first, popCard(linked))
        val switched = selectCard(linked, CardRoute(Tab.Tasks, "task-2"), linked = false)
        assertEquals(first, popCard(switched))
        val crossLink = selectCard(switched, note, linked = true)
        assertEquals(switched, popCard(crossLink))
        assertEquals(library, popCard(first))
    }

    @Test fun leavingFastFlushesLatestRevisionAndFailureBlocksNavigationUntilRetry() = runBlocking {
        val persisted = mutableMapOf<String, TaskDraft>()
        val queued = mutableMapOf<String, TaskWrite>()
        var fail = true
        var scheduled = 0
        val writer = object : TaskDraftWriter {
            override suspend fun persist(draft: TaskDraft, previousRevision: String?) {
                check(!fail)
                persisted[draft.id] = draft
            }
            override suspend fun enqueue(id: String, revision: String): Boolean {
                val latest = persisted[id]?.takeIf { it.revision == revision }?.body?.forQueue() ?: return false
                return queued.put(id, latest) != latest
            }
        }
        val first = TaskEditSession("first", writer, this) { scheduled++ }
        val second = TaskEditSession("second", writer, this) { scheduled++ }
        try {
            first.change(task.copy(title = "Первая правка"), null)
            first.change(task.copy(title = "Итог", description = "Самый свежий ввод"), null)
            assertFalse(first.flush(null))
            assertTrue(first.error.orEmpty().startsWith("Не удалось записать"))
            assertEquals("Итог", first.visible(null, null).title)
            assertTrue(queued.isEmpty())
            fail = false
            assertTrue(first.flush(null))
            assertEquals("Самый свежий ввод", queued["first"]?.description)
            second.change(task.copy(title = "Другая карточка", dueDate = "2027-02-29"), null)
            assertTrue(second.flush(null))
            assertEquals("2027-02-29", persisted["second"]?.body?.dueDate)
            assertEquals(setOf("first"), queued.keys)
            assertEquals(1, scheduled)
        } finally {
            first.clear()
            second.clear()
        }
    }

    @Test fun offlineEditDuringLostResponseReusesAttemptAndKeepsLatestEdit() {
        val row = requireNotNull(TaskRow(stored.id).edit(task, false))
        assertNull(row.edit(task, true))
        val frozen = row.freeze()
        val edited = requireNotNull(row.copy(request = frozen).edit(task.copy(done = true), false))
        assertEquals(frozen, edited.freeze())
        val request = json.fromJson(frozen, TaskRequest::class.java)
        assertEquals(task, request.body)
        val ack = requireNotNull(edited.accept(request, stored))
        assertEquals(task.copy(baseVersion = 1L, done = true), ack.body)
        assertNotEquals(frozen, ack.freeze())
        assertEquals(ack, ack.snapshot(stored))
        val removing = requireNotNull(edited.edit(task, true)?.accept(request, stored))
        val delete = json.fromJson(removing.freeze(), TaskRequest::class.java)
        assertTrue(delete.delete)
        assertEquals(1L, delete.body.baseVersion)
        assertNull(removing.accept(delete, null))
    }

    @Test fun replayReturningNewerRemoteVersionDoesNotRebaseQueuedEditOrDelete() {
        val original = requireNotNull(TaskRow(stored.id).edit(task, false))
        val frozen = original.freeze()
        val sent = json.fromJson(frozen, TaskRequest::class.java)
        val remote = stored.copy(version = 3, description = "Серверная правка")
        val next = task.copy(description = "Следующая локальная правка")
        for (delete in listOf(false, true)) {
            val edited = requireNotNull(original.copy(request = frozen).edit(next, delete))
            val conflict = requireNotNull(edited.accept(sent, remote))
            assertEquals(next, conflict.body)
            assertEquals(delete, conflict.deleting)
            assertEquals(remote.write(), json.fromJson(conflict.server, TaskWrite::class.java))
            assertNull(conflict.request)
            assertTrue(conflict.reason.orEmpty().startsWith("Конфликт версий"))
        }
    }

    @Test fun taskSnapshotUnlinksDeletedNoteAndPreservesConflictingLocalEdit() {
        val linked = stored.copy(noteId = newId())
        val row = requireNotNull(TaskRow(stored.id).snapshot(linked))
        val unlinked = stored.copy(version = 2L)
        assertEquals(unlinked.write(), row.snapshot(unlinked)?.body)
        assertNull(row.snapshot(null))
        val edited = row.edit(linked.write().copy(title = "Новый"), false)!!.copy(reason = "409")
        assertEquals(edited.body, edited.snapshot(unlinked)?.body)
        assertEquals(json.toJson(unlinked.write()), edited.snapshot(unlinked)?.server)
        assertEquals(edited.body, edited.snapshot(null)?.body)
    }

    @Test fun independentTaskHttpContract() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val remote = Remote(TestStorage())
            server.enqueue(response(session("first", "refresh0")))
            val account = remote.login("http://127.0.0.1:${server.port}/", "test@example.invalid", "test-password", null)
            server.takeRequest(1, TimeUnit.SECONDS)
            val key = newId()
            server.enqueue(response(json.toJson(stored)))
            assertEquals(stored, remote.request(account) { it.putTask(stored.id, key, task) })
            val put = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertEquals("/api/v1/tasks/${stored.id}", put.path)
            assertEquals(key, put.getHeader("Idempotency-Key"))
            assertEquals(task, json.fromJson(put.body.readUtf8(), TaskWrite::class.java))
            server.enqueue(response(json.toJson(listOf(stored))))
            assertEquals(listOf(stored), remote.request(account) { it.listTasks() })
            assertEquals("/api/v1/tasks", server.takeRequest(1, TimeUnit.SECONDS)?.path)
            val deleteKey = newId()
            server.enqueue(response("""{"status":"DELETED","version":"2"}"""))
            assertEquals("DELETED", remote.request(account) { it.deleteTask(stored.id, stored.version, deleteKey) }.status)
            val delete = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertEquals("DELETE", delete.method)
            assertEquals("/api/v1/tasks/${stored.id}?baseVersion=1", delete.path)
            assertEquals(deleteKey, delete.getHeader("Idempotency-Key"))
        }
        Unit
    }

    @Test fun conversationClarificationHistoryAndExplicitConfirmationRefreshTasks() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val remote = Remote(TestStorage())
            server.enqueue(response(session("agent-token", "agent-refresh")))
            val account = remote.login("http://127.0.0.1:${server.port}/", "test@example.invalid", "test-password", null)
            server.takeRequest(1, TimeUnit.SECONDS)

            val storage = MemoryChatStorage()
            val chat = ChatState(storage).apply { edit { copy(question = "Сделай задачу", tags = " встреча, клиент ", favorite = true) } }
            val thread = chat.thread
            val citation = Citation(newId(), 1, "Встреча", "Проверить макет")
            val steps = listOf(AgentStep("search_notes", "Найдена заметка", true))
            val clarify = AgentReply(thread, AgentStatus.CLARIFY, "Какой макет?", steps, listOf(citation))
            server.enqueue(sse(ConversationEvent(ConversationEventType.step, step = steps.single()),
                ConversationEvent(ConversationEventType.source, citation = citation), ConversationEvent(ConversationEventType.delta, text = "Какой"), done(clarify)))
            chat.ask { remote.conversationStream(account, it) }
            assertEquals(AgentStatus.CLARIFY, chat.turns.single().reply.status)
            assertEquals(steps, chat.turns.single().reply.steps)
            assertEquals(listOf(citation), chat.turns.single().reply.citations)
            assertNull(chat.proposal())
            val first = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertEquals("/api/v1/conversations/stream", first.path)
            assertEquals("Bearer agent-token", first.getHeader("Authorization"))
            val request = json.fromJson(first.body.readUtf8(), ConversationRequest::class.java)
            assertEquals(ZoneId.systemDefault().id, request.timeZone)
            assertEquals(listOf("встреча", "клиент"), request.filters?.tags)
            assertEquals(true, request.filters?.favorite)
            assertEquals(thread, request.threadId)
            assertEquals(false, request.readOnly)
            assertEquals("Какой макет?", chat.turns.single().reply.text)
            assertNull(chat.preview)
            assertEquals("", chat.draft.question)

            val after = stored.write().copy(done = true)
            val proposal = AgentProposal(newId(), AgentAction.UPDATE_TASK, stored.id, after, "2099-01-02T00:00:00Z", stored)
            chat.edit { copy(question = "Макет клиента") }
            server.enqueue(sse(done(AgentReply(thread, AgentStatus.PROPOSAL, "Изменить статус?", steps, listOf(citation), proposal))))
            chat.ask { remote.conversationStream(account, it) }
            val clarification = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertEquals("/api/v1/conversations/stream", clarification.path)
            assertEquals(request.copy(question = "Макет клиента"), json.fromJson(clarification.body.readUtf8(), ConversationRequest::class.java))
            assertEquals(proposal, chat.proposal())
            chat.decide(newId(), AgentDecision.CONFIRM, { error("wrong proposal") }, { error("unexpected history") }, { error("unexpected refresh") })
            chat.edit { copy(question = "Подтверждаю") }
            chat.ask { error("ask must be blocked by pending proposal") }
            assertNull(server.takeRequest(100, TimeUnit.MILLISECONDS))

            val updated = stored.copy(version = 2L, done = true)
            server.enqueue(response(json.toJson(AgentReply(thread, AgentStatus.CONFIRMED, "Сохранено", emptyList(), emptyList(), task = updated))))
            server.enqueue(response(json.toJson(listOf(updated))))
            var row = requireNotNull(TaskRow(stored.id).snapshot(stored))
            chat.decide(proposal.id, AgentDecision.CONFIRM, {
                chat.decide(proposal.id, AgentDecision.CONFIRM, { error("double click") }, { error("unexpected history") }, { error("unexpected refresh") })
                remote.agentDecision(account, it)
            }, { error("unexpected history") }) {
                row = requireNotNull(row.snapshot(remote.request(account) { it.listTasks() }.single()))
            }
            assertEquals(updated.write(), row.body)
            val decision = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertEquals("/api/v1/agent/decision", decision.path)
            assertEquals(AgentDecisionRequest(thread, proposal.id, AgentDecision.CONFIRM),
                json.fromJson(decision.body.readUtf8(), AgentDecisionRequest::class.java))
            assertEquals("/api/v1/tasks", server.takeRequest(1, TimeUnit.SECONDS)?.path)
            assertNull(chat.proposal())
            assertEquals(updated, chat.turns.last().reply.task)
            assertEquals(steps, chat.turns.last().reply.steps)
            assertEquals(listOf(citation), chat.turns.last().reply.citations)
            val saved = chat.turns
            chat.newThread()
            assertNotEquals(thread, chat.thread)
            assertTrue(chat.turns.isEmpty())
            assertEquals(ChatDraft(), chat.draft)
            assertEquals(chat.thread, ChatState(storage).thread)
            server.enqueue(response(json.toJson(listOf(ConversationSummary(thread, "Сделай задачу", "2098-01-02T00:00:00Z")))))
            val summary = remote.request(account) { it.conversations() }.single()
            assertEquals("/api/v1/conversations", server.takeRequest(1, TimeUnit.SECONDS)?.path)
            chat.select(summary.threadId)
            server.enqueue(response(json.toJson(saved)))
            chat.loadHistory { id -> remote.request(account) { it.conversationHistory(id) } }
            assertEquals("/api/v1/conversations/$thread", server.takeRequest(1, TimeUnit.SECONDS)?.path)
            assertEquals(saved, chat.turns)
            assertEquals("Подтверждаю", chat.draft.question)
            assertNull(chat.proposal())
        }
    }

    private val second = stored.copy(id = newId(), title = "Согласование")
    private fun group(): AgentProposal {
        val changes = listOf(stored, second).map {
            AgentChange(AgentAction.UPDATE_TASK, it.id, it.write().copy(dueDate = "2027-01-19"), it)
        }
        return AgentProposal(newId(), AgentAction.UPDATE_TASK, stored.id, changes.first().after,
            "2099-01-02T00:00:00Z", stored, changes)
    }

    private suspend fun ChatState.offer(proposal: AgentProposal) {
        edit { copy(question = "Назначь обеим срок 19 января") }
        val steps = listOf(AgentStep("update_task", "Подготовлено изменений: 2. Требуется подтверждение.", true))
        ask { flowOf(done(AgentReply(thread, AgentStatus.PROPOSAL, "Изменить срок?", steps, emptyList(), proposal))) }
    }

    private fun noteProposal(): AgentProposal {
        val note = AgentNoteDraft(newId(), "Дом", "Утепление")
        val changes = listOf(stored, second).map {
            AgentChange(AgentAction.CREATE_TASK, it.id, blankTask(note.id).copy(title = it.title))
        }
        return AgentProposal(newId(), AgentAction.CREATE_NOTE, expiresAt = "2099-01-02T00:00:00Z", changes = changes, note = note)
    }

    private fun savedNote(id: String, edit: AgentNoteEdit) = Note(id, 1L, stored.updatedAt, stored.updatedAt,
        edit.text, edit.title, emptyList(), favorite = false, archived = false, privateNote = false,
        tasks = emptyList(), status = Processing.PENDING)

    @Test fun noteEditRestoresAndOnlySendsTitlesMatchingCheckedIds() = runBlocking {
        val storage = MemoryChatStorage()
        val chat = ChatState(storage)
        val proposal = noteProposal()
        val id = requireNotNull(proposal.note).id
        chat.offer(proposal)
        val fields = AgentNoteEdit("Проект", "Утепление дома", listOf("Расчёт", " Расчёт "))
        chat.editNote(proposal.id, fields)
        chat.decide(proposal.id, AgentDecision.CONFIRM, { error("duplicates") }, { error("history") }, { error("sync") })
        assertNull(chat.draft.blockedProposal)
        chat.selectTask(proposal.id, stored.id, false)
        val restored = ChatState(storage)
        restored.loadHistory { chat.turns }
        assertEquals(fields, restored.noteFields(proposal))
        val edit = fields.copy(taskTitles = listOf(fields.taskTitles.last()))
        val note = savedNote(id, edit)
        var refresh = 0
        restored.decide(proposal.id, AgentDecision.CONFIRM, {
            assertEquals(AgentDecisionRequest(chat.thread, proposal.id, AgentDecision.CONFIRM, listOf(second.id), edit), it)
            AgentReply(chat.thread, AgentStatus.CONFIRMED, "Сохранено", emptyList(), emptyList(),
                tasks = listOf(second.copy(noteId = id, title = edit.taskTitles.single())), note = note)
        }, { error("history") }, { refresh++ })
        assertEquals(1, refresh)
        assertEquals(note, restored.turns.single().reply.note)
        assertNull(restored.draft.noteEdit)
        assertNull(restored.proposal())
    }

    @Test fun noteWithoutTasksRequiresExplicitEmptyListsAndCancelSendsNeither() = runBlocking {
        val proposal = noteProposal()
        for (changes in listOf<List<AgentChange>?>(proposal.changes, emptyList(), null)) {
            val chat = ChatState(MemoryChatStorage())
            chat.offer(proposal.copy(changes = changes))
            changes.orEmpty().forEach { chat.selectTask(proposal.id, it.taskId, false) }
            val edit = AgentNoteEdit("Дом", "Утепление", emptyList())
            chat.decide(proposal.id, AgentDecision.CONFIRM, {
                assertEquals(AgentDecisionRequest(chat.thread, proposal.id, AgentDecision.CONFIRM, emptyList(), edit), it)
                AgentReply(chat.thread, AgentStatus.CONFIRMED, "Сохранено", emptyList(), emptyList(),
                    note = savedNote(requireNotNull(proposal.note).id, edit), tasks = emptyList())
            }, { error("history") }, {})
            assertEquals("Заметка сохранена", chat.turns.single().reply.savedLabel())
        }
        val chat = ChatState(MemoryChatStorage())
        chat.offer(proposal)
        chat.editNote(proposal.id, chat.noteFields(proposal).copy(text = " "))
        assertNull(chat.checkedNote(proposal))
        chat.decide(proposal.id, AgentDecision.CANCEL, {
            assertEquals(AgentDecisionRequest(chat.thread, proposal.id, AgentDecision.CANCEL), it)
            AgentReply(chat.thread, AgentStatus.CANCELLED, "Отменено", emptyList(), emptyList())
        }, { error("history") }, { error("sync") })
        assertEquals(AgentStatus.CANCELLED, chat.turns.single().reply.status)
    }

    @Test fun groupSelectionSurvivesHistoryAndSendsOnlyCheckedTasksOnce() = runBlocking {
        val storage = MemoryChatStorage()
        val chat = ChatState(storage)
        val proposal = group()
        chat.offer(proposal)
        assertEquals(listOf(stored.id, second.id), chat.selectedTasks(proposal))
        chat.selectTask(proposal.id, stored.id, false)
        chat.selectTask(proposal.id, second.id, false)
        chat.selectTask(proposal.id, newId(), true)
        chat.decide(proposal.id, AgentDecision.CONFIRM, { error("empty selection") }, { error("history") }, { error("refresh") })
        assertNull(chat.draft.blockedProposal)
        chat.selectTask(proposal.id, second.id, true)
        val restored = ChatState(storage)
        restored.loadHistory { chat.turns }
        assertEquals(listOf(second.id), restored.selectedTasks(proposal))
        val updated = second.copy(version = 2L, dueDate = "2027-01-19")
        var refresh = 0
        restored.decide(proposal.id, AgentDecision.CONFIRM, { request ->
            assertEquals(AgentDecisionRequest(chat.thread, proposal.id, AgentDecision.CONFIRM, listOf(second.id)), request)
            AgentReply(chat.thread, AgentStatus.CONFIRMED, "Сохранено", emptyList(), emptyList(), tasks = listOf(updated))
        }, { error("history") }, { refresh++ })
        assertNull(restored.proposal())
        val saved = restored.turns.single().reply
        assertEquals(listOf(updated), saved.tasks)
        assertEquals("Сохранено задач: 1.", saved.displaySteps().single().summary)
        restored.decide(proposal.id, AgentDecision.CONFIRM, { error("duplicate") }, { error("history") }, { refresh++ })
        assertEquals(1, refresh)
    }

    @Test fun malformedGroupsAreRejectedAndCancellationNeverIncludesSelection() = runBlocking {
        val chat = ChatState(MemoryChatStorage())
        val proposal = group()
        val changes = requireNotNull(proposal.changes)
        for (invalid in listOf(changes.take(1), changes.reversed(), List(2) { changes.first() },
            listOf(changes.first(), changes.last().copy(before = stored)))) {
            chat.offer(proposal.copy(changes = invalid))
            assertTrue(chat.turns.isEmpty())
        }
        chat.offer(proposal)
        chat.selectTask(proposal.id, second.id, false)
        chat.decide(proposal.id, AgentDecision.CANCEL, {
            assertNull(it.selectedTaskIds)
            AgentReply(chat.thread, AgentStatus.CANCELLED, "Отменено", emptyList(), emptyList())
        }, { error("history") }, { error("refresh after cancel") })
        assertTrue(chat.turns.single().reply.displaySteps().single().summary.contains("отменено"))
    }

    @Test fun incompleteGroupResultReloadsTasksAndHistoryWithoutRetry() = runBlocking {
        val chat = ChatState(MemoryChatStorage())
        val proposal = group()
        chat.offer(proposal)
        var refreshed = 0
        var loaded = 0
        chat.decide(proposal.id, AgentDecision.CONFIRM, {
            assertEquals(listOf(stored.id, second.id), it.selectedTaskIds)
            AgentReply(chat.thread, AgentStatus.CONFIRMED, "Сохранено", emptyList(), emptyList(), task = stored, tasks = listOf(stored))
        }, { loaded++; chat.turns }, { refreshed++ })
        assertEquals(1, loaded)
        assertEquals(1, refreshed)
        assertNull(chat.proposal())
        assertNotNull(chat.warning)
    }

    @Test fun readOnlyExpiryAndAmbiguousDecisionNeverActivateOrReplayAWrite() = runBlocking {
        val now = Instant.parse("2026-01-01T00:00:00Z")
        val chat = ChatState(MemoryChatStorage()) { now }
        val proposal = AgentProposal(newId(), AgentAction.CREATE_TASK, newId(), task, "2027-01-02T00:00:00Z")
        val thread = chat.thread
        fun reply(status: AgentStatus, proposal: AgentProposal? = null) = AgentReply(thread, status, "Ответ", emptyList(), emptyList(), proposal)
        chat.edit { copy(question = "Создай задачу", readOnly = true) }
        chat.ask { request ->
            assertEquals(true, request.readOnly)
            flowOf(done(reply(AgentStatus.PROPOSAL, proposal)))
        }
        assertTrue(chat.turns.isEmpty())
        assertEquals("Создай задачу", chat.draft.question)
        chat.edit { copy(readOnly = false) }
        chat.ask { flowOf(done(reply(AgentStatus.PROPOSAL, proposal.copy(expiresAt = now.toString())))) }
        assertNull(chat.proposal())
        chat.edit { copy(question = "Создай снова") }
        chat.ask { flowOf(done(reply(AgentStatus.PROPOSAL, proposal))) }
        chat.edit { copy(readOnly = true) }
        chat.decide(proposal.id, AgentDecision.CONFIRM, { error("read-only") }, { error("read-only") }, { error("read-only") })
        chat.decide(proposal.id, AgentDecision.CANCEL, {
            assertEquals(AgentDecisionRequest(thread, proposal.id, AgentDecision.CANCEL), it)
            reply(AgentStatus.CANCELLED)
        }, { error("unexpected history") }, { error("must not refresh after cancel") })
        assertNull(chat.proposal())
        assertEquals(AgentStatus.CANCELLED, chat.turns.last().reply.status)

        val another = proposal.copy(id = newId())
        chat.edit { copy(question = "Создай заново", readOnly = false) }
        chat.ask { flowOf(done(reply(AgentStatus.PROPOSAL, another))) }
        var refresh = 0
        chat.decide(another.id, AgentDecision.CONFIRM, { throw java.io.IOException("Lost response") }, { id ->
            assertEquals(thread, id)
            chat.turns.dropLast(1) + chat.turns.last().let { it.copy(reply = it.reply.copy(status = AgentStatus.CONFIRMED)) }
        }, { refresh++ })
        assertNull(chat.proposal())
        assertEquals(AgentStatus.CONFIRMED, chat.turns.last().reply.status)
        assertEquals(1, refresh)
        assertNotNull(chat.warning)
        assertFalse(chat.busy)
    }

    @Test fun conversationShowsPartialEventsButStopAndTruncatedEofPreserveDraft() = runBlocking {
        val storage = MemoryChatStorage()
        val chat = ChatState(storage)
        val first = chat.thread
        val ready = CompletableDeferred<Unit>()
        val step = AgentStep("search_notes", "Найдена заметка", true)
        val citation = Citation(newId(), 1L, "Тема", "Цитата")
        chat.edit { copy(question = "Спроси", readOnly = true, category = "Категория") }
        val job = launch { chat.ask { flow {
            emit(ConversationEvent(ConversationEventType.step, step = step))
            emit(ConversationEvent(ConversationEventType.source, citation = citation))
            emit(ConversationEvent(ConversationEventType.delta, text = "Часть ответа"))
            ready.complete(Unit)
            awaitCancellation()
        } } }
        ready.await()
        assertEquals(StreamPreview("Спроси", "Часть ответа", listOf(step), listOf(citation)), chat.preview)
        assertTrue(chat.turns.isEmpty())
        chat.stop()
        job.join()
        assertTrue(job.isCancelled)
        assertEquals("Спроси", chat.draft.question)
        assertNull(chat.preview)
        val frame = "data: ${json.toJson(done(AgentReply(first, AgentStatus.ANSWER, "итог", emptyList(), emptyList())))}"
        chat.ask { flow { readConversationSse("$frame\r\n".reader().buffered()) { emit(it) } } }
        assertTrue(chat.turns.isEmpty())
        assertEquals("Спроси", chat.draft.question)
        assertTrue(chat.issue!!.reason.contains("Поток ответа прерван"))
        chat.newThread()
        assertEquals(ChatDraft(), chat.draft)
        assertEquals(listOf(first), chat.localDrafts())
        chat.select(first)
        assertEquals(ChatDraft(question = "Спроси", readOnly = true, category = "Категория"), chat.draft)
    }

    @Test fun lateHistoryCannotOverwriteNewConversation() = runBlocking {
        val storage = MemoryChatStorage()
        val old = newId()
        storage.select(old)
        val chat = ChatState(storage)
        val gate = CompletableDeferred<Unit>()
        val started = CompletableDeferred<Unit>()
        val fetch = launch { chat.loadHistory {
            started.complete(Unit)
            gate.await()
            listOf(ConversationTurn("Старый вопрос", AgentReply(old, AgentStatus.ANSWER, "Старый ответ", emptyList(), emptyList()), "", true))
        } }
        started.await()
        chat.newThread()
        chat.edit { copy(question = "Новый вопрос") }
        gate.complete(Unit)
        fetch.join()
        assertNotEquals(old, chat.thread)
        assertTrue(chat.turns.isEmpty())
        assertEquals("Новый вопрос", chat.draft.question)
        assertFalse(chat.loading)
    }

    @Test fun agentDecisionNeverAutomaticallyReplaysAWriteAfterServiceUnavailable() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val remote = Remote(TestStorage())
            server.enqueue(response(session("agent-token", "agent-refresh")))
            val account = remote.login("http://127.0.0.1:${server.port}/", "test@example.invalid", "test-password", null)
            server.takeRequest(1, TimeUnit.SECONDS)
            val body = AgentDecisionRequest(newId(), newId(), AgentDecision.CONFIRM)
            server.enqueue(MockResponse().setResponseCode(503).addHeader("Retry-After", "0"))
            server.enqueue(response(json.toJson(AgentReply(body.threadId, AgentStatus.CONFIRMED, "Сохранено", emptyList(), emptyList(), task = stored))))
            val error = runCatching { remote.agentDecision(account, body) }.exceptionOrNull() as? ApiError
            assertEquals(503, error?.status)
            assertEquals("/api/v1/agent/decision", server.takeRequest(1, TimeUnit.SECONDS)?.path)
            assertNull(server.takeRequest(100, TimeUnit.MILLISECONDS))
        }
    }

    @Test fun conversationPostIsNotReplayedAfterServiceUnavailable() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val remote = Remote(TestStorage())
            server.enqueue(response(session("chat-token", "chat-refresh")))
            val account = remote.login("http://127.0.0.1:${server.port}/", "test@example.invalid", "test-password", null)
            server.takeRequest(1, TimeUnit.SECONDS)
            val request = ConversationRequest(newId(), "Создай задачу", readOnly = false)
            server.enqueue(MockResponse().setResponseCode(503).addHeader("Retry-After", "0"))
            server.enqueue(sse(done(AgentReply(request.threadId, AgentStatus.ANSWER, "Лишний ответ", emptyList(), emptyList()))))
            val error = runCatching { remote.conversationStream(account, request).collect() }.exceptionOrNull() as? ApiError
            assertEquals(503, error?.status)
            assertEquals("/api/v1/conversations/stream", server.takeRequest(1, TimeUnit.SECONDS)?.path)
            assertNull(server.takeRequest(100, TimeUnit.MILLISECONDS))
        }
    }

    @Test fun conversationMapsHttpAndSseFailuresAndRetriesOnlyManually() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val remote = Remote(TestStorage())
            server.enqueue(response(session("chat-token", "chat-refresh")))
            val account = remote.login("http://127.0.0.1:${server.port}/", "test@example.invalid", "test-password", null)
            server.takeRequest(1, TimeUnit.SECONDS)
            val question = "Сохрани этот вопрос"
            var now = Instant.parse("2026-01-03T11:00:00Z")
            val chat = ChatState(MemoryChatStorage()) { now }
            chat.edit { copy(question = question) }
            val ask = suspend { chat.ask { remote.conversationStream(account, it) } }
            val success = done(AgentReply(chat.thread, AgentStatus.ANSWER, "Готово", emptyList(), emptyList()))
            val failures = listOf(
                Triple(response("""{"code":"llm_busy","message":"BUSY"}""").setResponseCode(503).addHeader("Retry-After", "7"), "ИИ перегружен", 7L),
                Triple(response("""{"code":"llm_rate_limited","message":"LIMIT"}""").setResponseCode(429).addHeader("Retry-After", "3"), "ваш лимит запросов", 3L),
                Triple(MockResponse().addHeader("Content-Type", "text/event-stream").setBody(
                    "event: error\ndata: {\"type\":\"error\",\"code\":\"llm_budget_exhausted\",\"retryAfterSeconds\":30}\n\n" +
                        "event: done\ndata: ${json.toJson(success)}\n\n"), "Дневной бюджет ИИ исчерпан", 30L),
                Triple(MockResponse().setBody("data: {\"type\":\"error\",\"code\":\"llm_timeout\"}\n\n"), "Модель не ответила вовремя", 0L),
                Triple(MockResponse().setBody("data: {\"type\":\"error\",\"code\":\"llm_unavailable\"}\n\n"), "Модель временно недоступна", 0L),
                Triple(sse(ConversationEvent(ConversationEventType.error, text = "Старый текст ошибки.")), "Старый текст ошибки.", 0L),
                Triple(response("""{"code":"FUTURE","message":"Неизвестный ответ API."}""").setResponseCode(503), "Неизвестный ответ API.", 0L)
            )
            for ((reply, reason, wait) in failures) {
                server.enqueue(reply)
                ask()
                assertEquals("/api/v1/conversations/stream", server.takeRequest(1, TimeUnit.SECONDS)?.path)
                assertTrue(chat.issue!!.reason.contains(reason))
                assertFalse(chat.busy)
                assertTrue(chat.turns.isEmpty())
                assertEquals(question, chat.draft.question)
                if (wait > 0) {
                    assertEquals(now.plusSeconds(wait), chat.issue?.retryAt)
                    assertTrue(chat.issue!!.message(now).contains("Повтор доступен с"))
                    assertTrue(chat.coolingDown())
                    chat.ask { error("Request was sent before Retry-After") }
                    now = now.plusSeconds(wait)
                    assertFalse(chat.coolingDown())
                    assertTrue(chat.issue!!.message(now).contains("Можно повторить сейчас вручную"))
                }
                assertNull(server.takeRequest(50, TimeUnit.MILLISECONDS))
            }
            server.enqueue(sse(success))
            ask()
            assertEquals("/api/v1/conversations/stream", server.takeRequest(1, TimeUnit.SECONDS)?.path)
            assertEquals(question, chat.turns.single().question)
            assertEquals("", chat.draft.question)
            assertNull(chat.issue)
        }
    }

    @Test fun conversationDeadlineReleasesPendingStateAndRetainsDraft() = runBlocking {
        val chat = ChatState(MemoryChatStorage(), timeoutMs = 100L)
        chat.edit { copy(question = "Запрос с дедлайном") }
        val started = CompletableDeferred<Unit>()
        var sends = 0
        val waiting = launch { chat.ask { flow { sends++; started.complete(Unit); awaitCancellation() } } }
        started.await()
        assertTrue(chat.busy)
        chat.ask { error("Duplicate request while waiting") }
        waiting.join()
        assertFalse(chat.busy)
        assertTrue(chat.turns.isEmpty())
        assertTrue(chat.issue!!.reason.contains("Время ожидания ответа истекло"))
        assertEquals("Запрос с дедлайном", chat.draft.question)
        chat.loadHistory(reconcile = true) { thread -> listOf(ConversationTurn("Запрос с дедлайном",
            AgentReply(thread, AgentStatus.ANSWER, "Ответ уже был сохранён.", emptyList(), emptyList()), "", false)) }
        assertEquals("Ответ уже был сохранён.", chat.turns.single().reply.text)
        assertEquals("", chat.draft.question)
        assertNull(chat.issue)
        assertEquals(1, sends)
    }

    private fun response(body: String) = MockResponse().addHeader("Content-Type", "application/json").setBody(body)
    private fun sse(vararg events: ConversationEvent) = MockResponse().addHeader("Content-Type", "text/event-stream; charset=utf-8")
        .setBody(events.joinToString("") { "event: ${it.type}\ndata: ${json.toJson(it)}\n\n" })
    private fun done(reply: AgentReply) = ConversationEvent(ConversationEventType.done, reply = reply)
    private fun session(access: String, refresh: String) = """{"userId":"a1","email":"test@example.invalid","accessToken":"$access","refreshToken":"$refresh"}"""

    private class TestStorage : SessionStorage {
        private var value: String? = null
        override fun origin() = "https://"
        override fun read(): String? = value
        override fun save(origin: String, value: String) { this.value = value }
        override fun clear() { value = null }
    }

    private class MemoryChatStorage : ChatStorage {
        private var selection: String? = null
        private val drafts = mutableMapOf<String, ChatDraft>()
        override fun selected() = selection
        override fun select(thread: String) { selection = thread }
        override fun draft(thread: String) = drafts[thread] ?: ChatDraft()
        override fun save(thread: String, draft: ChatDraft) { drafts[thread] = draft }
        override fun drafts() = drafts.filterValues { it.question.isNotBlank() }.keys.toList()
    }
}
