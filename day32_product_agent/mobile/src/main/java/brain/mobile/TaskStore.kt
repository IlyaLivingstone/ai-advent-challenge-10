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

internal fun UserTask.write() = TaskWrite(version, title, description, dueDate, priority, done, noteId)
internal data class TaskRequest(val key: String, val body: TaskWrite, val delete: Boolean)

// The current local edit and the immutable HTTP attempt can differ while offline.
@Entity(tableName = "user_tasks")
internal data class TaskRow(
    @PrimaryKey val id: String, val server: String? = null, val pending: String? = null,
    val deleting: Boolean = false, val request: String? = null, val reason: String? = null
) {
    val body: TaskWrite get() = json.fromJson(pending ?: server, TaskWrite::class.java)
    fun status() = when {
        reason != null -> " · Не отправлено"
        deleting -> " · Удаляется"
        pending != null -> " · На устройстве"
        else -> ""
    }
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
    @Query("SELECT * FROM user_tasks ORDER BY rowid DESC") fun rows(): Flow<List<TaskRow>>
    @Query("SELECT * FROM user_tasks WHERE id=:id") suspend fun get(id: String): TaskRow?
    @Query("SELECT * FROM user_tasks") suspend fun all(): List<TaskRow>
    @Query("SELECT id FROM user_tasks WHERE pending IS NOT NULL AND reason IS NULL") suspend fun queued(): List<String>
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun put(row: TaskRow)
    @Query("DELETE FROM user_tasks WHERE id=:id") suspend fun remove(id: String)
}

internal class TaskStore(private val db: LocalDb) {
    private val dao = db.tasks()
    val rows = dao.rows()
    private suspend fun replace(id: String, row: TaskRow?) {
        if (row == null) dao.remove(id) else dao.put(row)
    }
    suspend fun save(previous: TaskRow?, body: TaskWrite, delete: Boolean = false, discard: Boolean = false) = db.withTransaction {
        val id = previous?.id ?: newId()
        val current = dao.get(id)
        require(current == previous || (current != null && previous != null && current.copy(request = previous.request) == previous)) {
            "Задача изменилась. Откройте её заново."
        }
        if (discard) {
            require(current != null && current.reason != null)
            replace(id, current.server?.let { TaskRow(id, server = it) })
        } else if (current != null && current.reason != null && current.server == null && current.body.baseVersion > 0) {
            // A deleted server UUID is a tombstone: preserve an explicitly saved copy under a fresh id.
            dao.remove(id)
            if (!delete) dao.put(TaskRow(newId(), pending = json.toJson(body.copy(baseVersion = 0))))
        } else {
            require(current?.deleting != true || current.reason != null) { "Удаление уже запланировано." }
            replace(id, (current ?: TaskRow(id)).edit(body, delete))
        }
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
                    if (row.request == frozen) replace(id, row.accept(sent, result))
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
                if (next != row) replace(row.id, next)
            }
            for (task in snapshot.values) dao.put(TaskRow(task.id, server = json.toJson(task.write())))
        }
    }
}
