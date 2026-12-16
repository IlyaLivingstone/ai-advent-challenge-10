package brain.mobile

import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.RoomDatabase
import androidx.room.withTransaction
import brain.NoteRules
import brain.client.Change
import brain.client.Note
import brain.client.NoteWrite
import brain.client.Page
import com.google.gson.Gson
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import java.util.UUID

internal val json = Gson()
internal fun newId() = UUID.randomUUID().toString()
internal fun Note.write() = NoteWrite(version, text, title, tags, category, favorite, archived, privateNote, emptyList())
internal fun blankNote() = NoteWrite(0, "", null, emptyList(), null, false, false, false, emptyList())

@Entity(tableName = "notes")
internal data class Saved(@androidx.room.PrimaryKey val id: String, val payload: String)
@Entity(tableName = "drafts")
internal data class Draft(@androidx.room.PrimaryKey val id: String, val payload: String, val edited: Long, val revision: String)
@Entity(tableName = "outbox")
internal data class Outgoing(
    @androidx.room.PrimaryKey val id: String, val key: String, val payload: String,
    val revision: String, val state: String = QUEUED, val reason: String? = null
) {
    companion object {
        const val QUEUED = "QUEUED"
        const val CONFLICT = "CONFLICT"
        const val REJECTED = "REJECTED"
    }
}
@Entity(tableName = "sync_state")
internal data class SyncState(@androidx.room.PrimaryKey val singleton: Int = 0, val cursor: Long)

@Dao internal interface LocalDao {
    @Query("SELECT * FROM notes") fun notes(): kotlinx.coroutines.flow.Flow<List<Saved>>
    @Query("SELECT * FROM drafts") fun drafts(): kotlinx.coroutines.flow.Flow<List<Draft>>
    @Query("SELECT * FROM outbox") fun queue(): kotlinx.coroutines.flow.Flow<List<Outgoing>>
    @Query("SELECT * FROM notes WHERE id = :id") suspend fun note(id: String): Saved?
    @Query("SELECT * FROM drafts WHERE id = :id") suspend fun draft(id: String): Draft?
    @Query("SELECT * FROM outbox WHERE id = :id") suspend fun outgoing(id: String): Outgoing?
    @Query("SELECT * FROM outbox WHERE state = 'QUEUED' ORDER BY rowid") suspend fun queued(): List<Outgoing>
    @Query("SELECT cursor FROM sync_state WHERE singleton = 0") suspend fun cursor(): Long?
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun put(note: Saved)
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun put(draft: Draft)
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun put(outgoing: Outgoing)
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun put(cursor: SyncState)
    @Query("DELETE FROM notes WHERE id = :id") suspend fun deleteNote(id: String)
    @Query("DELETE FROM drafts WHERE id = :id AND revision = :revision") suspend fun deleteDraft(id: String, revision: String)
    @Query("DELETE FROM outbox WHERE id = :id AND `key` = :key") suspend fun deleteOutgoing(id: String, key: String)
}
@Database(entities = [Saved::class, Draft::class, Outgoing::class, SyncState::class, TaskRow::class, TaskDraft::class], version = 3, exportSchema = false)
internal abstract class LocalDb : RoomDatabase() {
    abstract fun dao(): LocalDao
    abstract fun tasks(): TaskDao
}

internal data class Card(val id: String, val remote: Note?, val draft: Draft?, val outgoing: Outgoing?, val sending: Boolean = false) {
    val content: NoteWrite get() = draft?.let { json.fromJson(it.payload, NoteWrite::class.java) } ?: remote?.write() ?: blankNote()
    val label: String get() = content.title?.takeIf { it.isNotBlank() } ?: content.text.lineSequence().firstOrNull()?.take(75)?.ifBlank { "Без названия" } ?: "Новая заметка"
}

internal class Local(private val db: LocalDb) {
    private val dao = db.dao()
    val tasks = TaskStore(db)
    val sending = MutableStateFlow<String?>(null)
    val cards = combine(dao.notes(), dao.drafts(), dao.queue(), sending) { notes, drafts, outgoing, active ->
        val n = notes.associate { it.id to json.fromJson(it.payload, Note::class.java) }
        val d = drafts.associateBy { it.id }
        val o = outgoing.associateBy { it.id }
        (n.keys + d.keys).map { Card(it, n[it], d[it], o[it], it == active) }
            .sortedWith(compareByDescending<Card> { it.draft?.edited ?: 0 }.thenByDescending { it.remote?.updatedAt })
    }
    suspend fun card(id: String): Card = db.withTransaction {
        Card(id, dao.note(id)?.let { json.fromJson(it.payload, Note::class.java) }, dao.draft(id), dao.outgoing(id))
    }
    suspend fun cursor() = dao.cursor() ?: 0
    suspend fun queued() = dao.queued()
    suspend fun draft(id: String, content: NoteWrite) = db.withTransaction { putDraft(id, content) }
    private suspend fun putDraft(id: String, content: NoteWrite): Draft =
        Draft(id, json.toJson(content), System.currentTimeMillis(), newId()).also { dao.put(it) }
    suspend fun enqueue(id: String, content: NoteWrite, useServerVersion: Boolean): Boolean = db.withTransaction {
        val previous = dao.outgoing(id)
        if (previous?.state == Outgoing.QUEUED || !NoteRules.validText(content.text)) return@withTransaction false
        val body = if (useServerVersion) content.copy(baseVersion = dao.note(id)?.let {
            json.fromJson(it.payload, Note::class.java).version
        } ?: content.baseVersion) else content
        val draft = putDraft(id, body)
        dao.put(Outgoing(id, newId(), json.toJson(body), draft.revision))
        true
    }
    suspend fun preserveAsNew(id: String): String? = db.withTransaction {
        val previous = dao.outgoing(id) ?: return@withTransaction null
        if (previous.state == Outgoing.QUEUED) return@withTransaction null
        val draft = dao.draft(id) ?: return@withTransaction null
        val new = newId()
        putDraft(new, json.fromJson(draft.payload, NoteWrite::class.java).copy(baseVersion = 0))
        dao.deleteDraft(id, draft.revision)
        dao.deleteOutgoing(id, previous.key)
        new
    }
    suspend fun reject(item: Outgoing, conflict: Boolean, reason: String) = db.withTransaction {
        if (dao.outgoing(item.id)?.key == item.key) {
            dao.put(item.copy(state = if (conflict) Outgoing.CONFLICT else Outgoing.REJECTED, reason = reason))
        }
    }
    suspend fun accept(item: Outgoing, note: Note?) = db.withTransaction {
        if (dao.outgoing(item.id)?.key != item.key) return@withTransaction
        if (note != null) dao.put(Saved(note.id, json.toJson(note)))
        val draft = dao.draft(item.id)
        if (draft?.revision == item.revision) dao.deleteDraft(item.id, item.revision)
        else if (note != null && draft != null) {
            // A draft edited during delivery stays local. Don't implicitly rebase over any later remote edit.
            val sent = json.fromJson(item.payload, NoteWrite::class.java)
            if (note.version == sent.baseVersion + 1) {
                val local = json.fromJson(draft.payload, NoteWrite::class.java)
                if (local.baseVersion == sent.baseVersion) putDraft(item.id, local.copy(baseVersion = note.version))
            }
        }
        dao.deleteOutgoing(item.id, item.key)
    }
    suspend fun apply(page: Page) = db.withTransaction {
        val old = dao.cursor() ?: 0
        for (change in page.changes.sortedBy(Change::cursor)) if (change.cursor > old) {
            if (change.deleted) dao.deleteNote(change.id)
            else change.note?.let { note -> dao.put(Saved(note.id, json.toJson(note))) }
        }
        if (page.cursor > old) dao.put(SyncState(cursor = page.cursor))
    }
}
