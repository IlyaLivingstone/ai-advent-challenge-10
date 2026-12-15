package brain.mobile

import brain.NoteRules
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
