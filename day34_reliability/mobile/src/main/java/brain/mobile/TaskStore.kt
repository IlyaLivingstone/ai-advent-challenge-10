package brain.mobile

import androidx.room.*
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import brain.client.TaskWrite
import brain.client.UserTask
import kotlinx.coroutines.flow.Flow

internal val taskMigration = object : Migration(1, 2) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("""CREATE TABLE user_tasks (
            id TEXT NOT NULL PRIMARY KEY, server TEXT, pending TEXT, deleting INTEGER NOT NULL,
            request TEXT, reason TEXT)""")
    }
}

internal val taskDraftMigration = object : Migration(2, 3) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("CREATE TABLE task_drafts (id TEXT NOT NULL PRIMARY KEY, payload TEXT NOT NULL, revision TEXT NOT NULL)")
    }
}

internal fun UserTask.write() = TaskWrite(version, title, description, dueDate, priority, done, noteId)
internal data class TaskRequest(val key: String, val body: TaskWrite, val delete: Boolean)

@Entity(tableName = "task_drafts")
internal data class TaskDraft(@PrimaryKey val id: String, val payload: String, val revision: String) {
    val body: TaskWrite get() = json.fromJson(payload, TaskWrite::class.java)
    fun withBody(body: TaskWrite) = copy(payload = json.toJson(body))
}

internal data class TaskItem(
    val id: String, @Embedded(prefix = "row_") val row: TaskRow?, @Embedded(prefix = "draft_") val draft: TaskDraft?
) {
    val body: TaskWrite get() = draft?.body ?: requireNotNull(row).body
    val server: TaskWrite? get() = row?.server?.let { json.fromJson(it, TaskWrite::class.java) }
    val deleting get() = row?.deleting == true
    val versionConflict: Boolean get() = (row != null || draft != null) && row?.request == null && (server?.baseVersion ?: 0L) != body.baseVersion
    val problem: String? get() = if (versionConflict) "Конфликт версий. Проверьте серверный вариант." else row?.reason
    val unqueued get() = draft != null && draft.body.forQueue() != row?.body
    fun status() = when {
        versionConflict -> "Конфликт версий"
        problem != null -> "Не отправлено"
        deleting -> "Удаляется"
        unqueued -> "Черновик на устройстве"
        row?.pending != null -> "На устройстве · ждёт синхронизации"
        row?.server != null -> "Сохранено"
        else -> "Черновик на устройстве"
    }
}

// The current local edit and the immutable HTTP attempt can differ while offline.
@Entity(tableName = "user_tasks")
internal data class TaskRow(
    @PrimaryKey val id: String, val server: String? = null, val pending: String? = null,
    val deleting: Boolean = false, val request: String? = null, val reason: String? = null
) {
    val body: TaskWrite get() = json.fromJson(pending ?: server, TaskWrite::class.java)
    fun edit(write: TaskWrite, delete: Boolean): TaskRow? {
        if (delete && server == null && request == null && write.baseVersion == 0L) return null
        return copy(pending = json.toJson(write), deleting = delete, reason = null)
    }
    fun freeze() = request ?: json.toJson(TaskRequest(newId(), body, deleting))
    fun accept(sent: TaskRequest, result: UserTask?): TaskRow? {
        if (sent.delete) return null
        val saved = requireNotNull(result)
        val clean = TaskRow(id, server = json.toJson(saved.write()))
        if (!deleting && body == sent.body) return clean
        // A successful replay can return a newer server snapshot after someone else edited the task.
        if (saved.version != sent.body.baseVersion + 1) return clean.copy(
            pending = pending, deleting = deleting, reason = "Конфликт версий. Проверьте изменения перед заменой."
        )
        return clean.copy(pending = json.toJson(body.copy(baseVersion = saved.version)), deleting = deleting)
    }
    fun snapshot(latest: UserTask?): TaskRow? {
        val updated = latest?.let { json.toJson(it.write()) }
        if (pending == null) return updated?.let { TaskRow(id, server = it) }
        if (deleting && latest == null && reason != null) return null
        return copy(server = updated)
    }
}

@Dao internal interface TaskDao {
    @Query("""SELECT ids.id, t.id AS row_id, t.server AS row_server, t.pending AS row_pending, t.deleting AS row_deleting,
        t.request AS row_request, t.reason AS row_reason, d.id AS draft_id, d.payload AS draft_payload, d.revision AS draft_revision
        FROM (SELECT id FROM user_tasks UNION SELECT id FROM task_drafts) ids
        LEFT JOIN user_tasks t ON ids.id=t.id LEFT JOIN task_drafts d ON ids.id=d.id
        ORDER BY COALESCE(t.rowid, d.rowid) DESC, ids.id""")
    fun items(): Flow<List<TaskItem>>
    @Query("SELECT * FROM user_tasks WHERE id=:id") suspend fun get(id: String): TaskRow?
    @Query("SELECT * FROM user_tasks") suspend fun all(): List<TaskRow>
    @Query("SELECT id FROM user_tasks WHERE pending IS NOT NULL AND reason IS NULL") suspend fun queued(): List<String>
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun put(row: TaskRow)
    @Query("DELETE FROM user_tasks WHERE id=:id") suspend fun remove(id: String)
    @Query("SELECT * FROM task_drafts WHERE id=:id") suspend fun draft(id: String): TaskDraft?
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun putDraft(draft: TaskDraft)
    @Query("DELETE FROM task_drafts WHERE id=:id") suspend fun removeDraft(id: String)
}

internal interface TaskDraftWriter {
    suspend fun persist(draft: TaskDraft, previousRevision: String?)
    suspend fun enqueue(id: String, revision: String): Boolean
}

internal class TaskStore(private val db: LocalDb) : TaskDraftWriter {
    private val dao = db.tasks()
    val items = dao.items()
    private suspend fun item(id: String) = TaskItem(id, dao.get(id), dao.draft(id))
    private suspend fun replace(id: String, row: TaskRow?) {
        if (row == null) dao.remove(id) else dao.put(row)
    }
    override suspend fun persist(draft: TaskDraft, previousRevision: String?) = db.withTransaction {
        val previous = dao.draft(draft.id)
        // Only a matching local revision may inherit a version advanced by our own acknowledgement.
        val current = if (previous != null && previous.revision == previousRevision)
            draft.withBody(draft.body.copy(baseVersion = previous.body.baseVersion)) else draft
        if (previous?.revision != draft.revision) dao.putDraft(current)
    }

    override suspend fun enqueue(id: String, revision: String): Boolean = db.withTransaction {
        val current = item(id)
        val write = current.draft?.takeIf { it.revision == revision }?.body?.forQueue() ?: return@withTransaction false
        if (current.deleting || current.versionConflict || current.row?.reason != null || write == current.row?.body)
            return@withTransaction false
        replace(id, (current.row ?: TaskRow(id)).edit(write, false))
        true
    }

    suspend fun toggle(id: String, done: Boolean): Boolean = db.withTransaction {
        val current = item(id)
        val row = current.row
        if ((row == null && current.draft == null) || current.deleting || current.problem != null || current.body.done == done)
            return@withTransaction false
        current.draft?.let { dao.putDraft(it.withBody(it.body.copy(done = done))) }
        if (row != null && row.body.done != done) {
            replace(id, row.edit(row.body.copy(done = done), false))
            true
        } else false
    }

    suspend fun resolve(previous: TaskItem, discard: Boolean): String? = db.withTransaction {
        val current = item(previous.id)
        require(current.problem != null && current.row?.server == previous.row?.server && current.row?.reason == previous.row?.reason) {
            "Задача изменилась. Сначала проверьте новую версию."
        }
        val id = current.id
        if (discard) {
            dao.removeDraft(id)
            replace(id, current.row?.server?.let { TaskRow(id, server = it) })
            return@withTransaction current.server?.let { id }
        }
        val body = requireNotNull(current.body.forQueue()) { "Проверьте название и срок." }
        val copy = current.server == null && body.baseVersion > 0
        val target = if (copy) newId() else id
        val write = body.copy(baseVersion = current.server?.baseVersion ?: 0L)
        if (copy) dao.remove(id)
        dao.removeDraft(id)
        replace(target, (if (copy) TaskRow(target) else current.row ?: TaskRow(target)).edit(write, false))
        target
    }

    suspend fun delete(id: String, expected: TaskWrite) = db.withTransaction {
        val current = item(id)
        if (current.row == null && current.draft == null) return@withTransaction
        require(current.problem == null && !current.deleting && current.body.baseVersion == expected.baseVersion) {
            "Задача изменилась. Сначала проверьте новую версию."
        }
        val row = current.row
        if (row != null) replace(id, row.edit(row.body, true))
        dao.removeDraft(id)
    }
    private suspend fun claim(id: String): String? = db.withTransaction {
        val row = dao.get(id) ?: return@withTransaction null
        if (row.reason != null || row.pending == null) return@withTransaction null
        val request = row.freeze()
        if (row.request == null) dao.put(row.copy(request = request))
        request
    }
    suspend fun sync(remote: Remote, account: Identity) {
        for (id in dao.queued()) {
            val frozen = claim(id) ?: continue
            val sent = json.fromJson(frozen, TaskRequest::class.java)
            try {
                val result = if (sent.delete) {
                    remote.request(account) { it.deleteTask(id, sent.body.baseVersion, sent.key) }
                    null
                } else remote.request(account) { it.putTask(id, sent.key, sent.body) }
                db.withTransaction {
                    val row = dao.get(id) ?: return@withTransaction
                    if (row.request == frozen) {
                        replace(id, row.accept(sent, result))
                        if (sent.delete) dao.removeDraft(id)
                        else dao.draft(id)?.afterAck(sent, requireNotNull(result))?.let { dao.putDraft(it) }
                    }
                }
            } catch (e: ApiError) {
                val reason = when (e.status) {
                    409 -> "Конфликт версий. Проверьте изменения перед заменой."
                    404 -> "Задача или связанная заметка недоступна. Проверьте связь."
                    400, 403, 413, 422 -> "Изменения отклонены (HTTP ${e.status})."
                    else -> throw e
                }
                db.withTransaction {
                    val row = dao.get(id) ?: return@withTransaction
                    if (row.request == frozen) dao.put(row.copy(request = null, reason = reason))
                }
            }
        }
        refresh(remote, account)
    }
    // Agent confirmations need a fresh snapshot, not an upload of offline edits.
    suspend fun refresh(remote: Remote, account: Identity) {
        val snapshot = remote.request(account) { it.listTasks() }.associateBy { it.id }.toMutableMap()
        db.withTransaction {
            for (row in dao.all()) {
                val next = row.snapshot(snapshot.remove(row.id))
                if (next != row) {
                    // A clean editor shadow must not mask a later remote update, including an agent action.
                    val draft = dao.draft(row.id)
                    if (row.pending == null && draft?.body?.forQueue() == row.body) dao.removeDraft(row.id)
                    replace(row.id, next)
                }
            }
            for (task in snapshot.values) dao.put(TaskRow(task.id, server = json.toJson(task.write())))
        }
    }
}

internal fun TaskDraft.afterAck(sent: TaskRequest, result: UserTask): TaskDraft? =
    if (body.baseVersion == sent.body.baseVersion && result.version == sent.body.baseVersion + 1)
        withBody(body.copy(baseVersion = result.version)) else null
