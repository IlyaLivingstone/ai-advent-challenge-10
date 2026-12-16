package brain.mobile

import brain.NoteRules
import brain.client.AgentAction
import brain.client.AgentDecision
import brain.client.AgentDecisionRequest
import brain.client.AgentProposal
import brain.client.AgentReply
import brain.client.AgentRequest
import brain.client.AgentStatus
import brain.client.AgentStep
import brain.client.Citation
import brain.client.EventType
import brain.client.NoteWrite
import brain.client.TaskPriority
import brain.client.TaskWrite
import brain.client.UserTask
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test
import java.time.LocalDate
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

    @Test fun agentClarificationPreviewAndExplicitConfirmationRefreshTasks() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val remote = Remote(TestStorage())
            server.enqueue(response(session("agent-token", "agent-refresh")))
            val account = remote.login("http://127.0.0.1:${server.port}/", "test@example.invalid", "test-password", null)
            server.takeRequest(1, TimeUnit.SECONDS)

            val chat = ChatState().apply { question = "Сделай задачу"; tagFilter = " встреча, клиент "; favorite = true }
            val thread = chat.thread
            val citation = Citation(newId(), 1, "Встреча", "Проверить макет")
            val steps = listOf(AgentStep("search_notes", "Найдена заметка", true))
            server.enqueue(response(json.toJson(AgentReply(thread, AgentStatus.CLARIFY, "Какой макет?", steps, listOf(citation)))))
            chat.ask { remote.agentTurn(account, it) }
            assertEquals(AgentStatus.CLARIFY, chat.turns.single().reply?.status)
            assertEquals(steps, chat.turns.single().reply?.steps)
            assertEquals(listOf(citation), chat.turns.single().reply?.citations)
            assertNull(chat.proposal)
            val first = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertEquals("/api/v1/agent/turn", first.path)
            assertEquals("Bearer agent-token", first.getHeader("Authorization"))
            val request = json.fromJson(first.body.readUtf8(), AgentRequest::class.java)
            assertEquals(ZoneId.systemDefault().id, request.timeZone)
            assertEquals(listOf("встреча", "клиент"), request.filters?.tags)
            assertEquals(true, request.filters?.favorite)
            assertEquals(thread, request.threadId)

            val after = stored.write().copy(done = true)
            val proposal = AgentProposal(newId(), AgentAction.UPDATE_TASK, stored.id, after, "2027-01-02T00:00:00Z", stored)
            chat.question = "Макет клиента"
            server.enqueue(response(json.toJson(AgentReply(thread, AgentStatus.PROPOSAL, "Изменить статус?", emptyList(), emptyList(), proposal))))
            chat.ask { remote.agentTurn(account, it) }
            val clarification = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertEquals("/api/v1/agent/turn", clarification.path)
            assertEquals(request.copy(question = "Макет клиента"), json.fromJson(clarification.body.readUtf8(), AgentRequest::class.java))
            assertEquals(proposal, chat.proposal)
            chat.decide(newId(), AgentDecision.CONFIRM, { error("wrong proposal") }, { error("unexpected refresh") })
            chat.question = "Подтверждаю"
            chat.ask { error("ask must be blocked by pending proposal") }
            assertNull(server.takeRequest(100, TimeUnit.MILLISECONDS))

            val updated = stored.copy(version = 2L, done = true)
            server.enqueue(response(json.toJson(AgentReply(thread, AgentStatus.CONFIRMED, "Сохранено", emptyList(), emptyList(), task = updated))))
            server.enqueue(response(json.toJson(listOf(updated))))
            var row = requireNotNull(TaskRow(stored.id).snapshot(stored))
            chat.decide(proposal.id, AgentDecision.CONFIRM, {
                chat.decide(proposal.id, AgentDecision.CONFIRM, { error("double click") }, { error("unexpected refresh") })
                remote.agentDecision(account, it)
            }) {
                row = requireNotNull(row.snapshot(remote.request(account) { it.listTasks() }.single()))
            }
            assertEquals(updated.write(), row.body)
            val decision = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertEquals("/api/v1/agent/decision", decision.path)
            assertEquals(AgentDecisionRequest(thread, proposal.id, AgentDecision.CONFIRM),
                json.fromJson(decision.body.readUtf8(), AgentDecisionRequest::class.java))
            assertEquals("/api/v1/tasks", server.takeRequest(1, TimeUnit.SECONDS)?.path)
            assertNull(chat.proposal)
            assertEquals(updated, chat.turns.last().resolution?.task)
            chat.reset()
            assertNotEquals(thread, chat.thread)
            assertTrue(chat.turns.isEmpty())
        }
    }

    @Test fun agentCancellationExpiryAndModelErrorDoNotRefreshOrWriteLocally() = runBlocking {
        val chat = ChatState()
        val proposal = AgentProposal(newId(), AgentAction.CREATE_TASK, newId(), task, "2027-01-02T00:00:00Z")
        val thread = chat.thread
        fun reply(status: AgentStatus, proposal: AgentProposal? = null) = AgentReply(thread, status, "Ответ", emptyList(), emptyList(), proposal)
        chat.question = "Создай задачу"
        chat.ask { reply(AgentStatus.PROPOSAL, proposal) }
        chat.decide(proposal.id, AgentDecision.CANCEL, {
            assertEquals(AgentDecisionRequest(thread, proposal.id, AgentDecision.CANCEL), it)
            reply(AgentStatus.CANCELLED)
        }, { error("must not refresh after cancel") })
        assertNull(chat.proposal)
        assertEquals(AgentStatus.CANCELLED, chat.turns.last().resolution?.status)

        chat.question = "Создай заново"
        chat.ask { reply(AgentStatus.PROPOSAL, proposal) }
        chat.decide(proposal.id, AgentDecision.CONFIRM, { throw ApiError(409) }, { error("must not refresh after conflict") })
        assertNull(chat.proposal)
        assertTrue(chat.turns.last().stale)
        assertNotNull(chat.turns.last().warning)
        assertFalse(chat.running)

        chat.question = "Новый запрос"
        chat.ask { reply(AgentStatus.ERROR, proposal) }
        assertEquals(AgentStatus.ERROR, chat.turns.last().reply?.status)
        assertNull(chat.proposal)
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

    private fun response(body: String) = MockResponse().addHeader("Content-Type", "application/json").setBody(body)
    private fun session(access: String, refresh: String) = """{"userId":"a1","email":"test@example.invalid","accessToken":"$access","refreshToken":"$refresh"}"""

    private class TestStorage : SessionStorage {
        private var value: String? = null
        override fun origin() = "https://"
        override fun read(): String? = value
        override fun save(origin: String, value: String) { this.value = value }
        override fun clear() { value = null }
    }
}
