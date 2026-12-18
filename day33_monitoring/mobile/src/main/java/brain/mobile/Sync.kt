package brain.mobile

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import brain.client.NoteWrite
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

internal fun accountKey(origin: String, userId: String): String = MessageDigest.getInstance("SHA-256")
    .digest("$origin\n$userId".toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
internal fun Identity.key() = accountKey(origin, userId)

class BrainApplication : Application() {
    internal val background = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    internal lateinit var remote: Remote
        private set
    private val stores = mutableMapOf<String, Local>()
    private val mutexes = mutableMapOf<String, Mutex>()
    override fun onCreate() {
        super.onCreate()
        remote = Remote(Vault(this))
        remote.identity.value?.let { schedule(it) }
    }
    @Synchronized internal fun local(account: Identity): Local = stores.getOrPut(account.key()) {
        Local(Room.databaseBuilder(this, LocalDb::class.java, "brain-${account.key()}.db")
            .addMigrations(taskMigration, taskDraftMigration).build())
    }
    @Synchronized internal fun syncLock(account: Identity): Mutex = mutexes.getOrPut(account.key()) { Mutex() }
    internal suspend fun refreshTasks(account: Identity, includeNotes: Boolean = false) = syncLock(account).withLock {
        if (includeNotes) pullNotes(account)
        local(account).tasks.refresh(remote, account)
    }
    // Caller holds the account sync lock. Apply pages without submitting pending local edits.
    internal suspend fun pullNotes(account: Identity) {
        val local = local(account)
        do {
            val cursor = local.cursor()
            val page = remote.request(account) { it.sync(cursor) }
            if (page.hasMore && page.cursor <= cursor) throw IOException("Курсор не продвинулся")
            local.apply(page)
        } while (page.hasMore)
    }
    internal fun schedule(account: Identity, periodic: Boolean = true) {
        if (remote.identity.value != account) return
        val manager = WorkManager.getInstance(this)
        val key = account.key()
        val input = workDataOf("account" to key)
        val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        manager.enqueueUniqueWork("sync-$key", ExistingWorkPolicy.APPEND_OR_REPLACE,
            OneTimeWorkRequestBuilder<SyncWorker>().setInputData(input).setConstraints(network).build())
        if (periodic) manager.enqueueUniquePeriodicWork("periodic-$key", ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES).setConstraints(network).setInputData(input).build())
    }
    internal fun stop(account: Identity) {
        val manager = WorkManager.getInstance(this)
        manager.cancelUniqueWork("sync-${account.key()}")
        manager.cancelUniqueWork("periodic-${account.key()}")
    }
}

class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as BrainApplication
        val account = app.remote.identity.value?.takeIf { it.key() == inputData.getString("account") } ?: return Result.success()
        return app.syncLock(account).withLock {
            if (app.remote.identity.value != account) return@withLock Result.success()
            val local = app.local(account)
            try {
                // Immutable queued request (body + UUID). A lost HTTP response can safely be retried.
                for (item in local.queued()) {
                    val write = json.fromJson(item.payload, NoteWrite::class.java)
                    local.sending.value = item.id
                    try {
                        val note = app.remote.request(account) { it.saveNote(item.id, item.key, write) }
                        local.accept(item, note)
                    } catch (e: ApiError) {
                        when (e.status) {
                            404, 409 -> local.reject(item, true, "Версия изменилась или заметка удалена. Черновик сохранён.")
                            400, 403, 413, 422 -> local.reject(item, false, "Сервер не принял изменения (HTTP ${e.status}).")
                            else -> throw e
                        }
                    } finally { local.sending.value = null }
                }
                app.pullNotes(account)
                local.tasks.sync(app.remote, account)
                Result.success()
            } catch (_: NoSession) { Result.success() }
            catch (_: IOException) { Result.retry() }
            catch (_: com.google.gson.JsonParseException) { Result.retry() }
            catch (_: ApiError) { Result.retry() }
        }
    }
}
