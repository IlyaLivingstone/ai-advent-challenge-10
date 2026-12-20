package brain.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import brain.client.AgentDecisionRequest
import brain.client.BrainApi
import brain.client.ConversationEvent
import brain.client.ConversationRequest
import brain.client.Problem
import brain.client.Refresh
import brain.client.Session
import brain.client.StreamEvent
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.RequestBody
import okhttp3.ResponseBody
import okio.BufferedSink
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.io.BufferedReader
import java.io.IOException
import java.security.KeyStore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal fun normalizeOrigin(input: String): String {
    val source = input.trim()
    val url = HttpUrl.parse(source) ?: throw IllegalArgumentException("Укажите URL сервера, например https://brain.example")
    require(url.encodedPath() == "/" && url.query() == null && url.fragment() == null && url.encodedUsername().isEmpty() && url.encodedPassword().isEmpty() && !source.contains('@')) {
        "Укажите только адрес сервера, без /api, логина и параметров"
    }
    require(url.scheme() == "https" || url.host() in setOf("localhost", "127.0.0.1", "10.0.2.2")) {
        "Для сервера требуется HTTPS; HTTP разрешён только локально"
    }
    return url.toString()
}
internal data class Identity(val origin: String, val userId: String, val email: String)
private data class LoginRecord(val identity: Identity, val refreshToken: String)

internal interface SessionStorage {
    fun origin(): String
    fun read(): String?
    fun save(origin: String, value: String)
    fun clear()
}

internal class Vault(context: Context) : SessionStorage {
    private val prefs = context.getSharedPreferences("session_v1", Context.MODE_PRIVATE)
    override fun origin(): String = prefs.getString("origin", BuildConfig.DEFAULT_API_ORIGIN) ?: BuildConfig.DEFAULT_API_ORIGIN
    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("brain_session_v1", null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder("brain_session_v1", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }
    @Synchronized override fun read(): String? = prefs.getString("sealed", null)?.let { value ->
        runCatching {
            val bytes = Base64.decode(value, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
            cipher.doFinal(bytes.copyOfRange(12, bytes.size)).toString(Charsets.UTF_8)
        }.getOrNull()
    }
    @Synchronized override fun save(origin: String, value: String) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val bytes = cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        check(prefs.edit().putString("origin", origin).putString("sealed", Base64.encodeToString(bytes, Base64.NO_WRAP)).commit())
    }
    @Synchronized override fun clear() { check(prefs.edit().remove("sealed").commit()) }
}

internal class ApiError(val status: Int, val problem: Problem? = null, val retryAfter: Long? = null) : Exception("Сервер ответил HTTP $status")
internal class ConversationSseError(val code: String?, val text: String?, val retryAfter: Long?) : IOException("Поток отклонён")
internal class NoSession : Exception("Войдите снова для синхронизации")
internal fun <T> Response<T>.requireBody(): T {
    if (!isSuccessful) {
        val problem = errorBody()?.use { body -> runCatching { json.fromJson(body.charStream(), Problem::class.java) }.getOrNull() }
        throw ApiError(code(), problem, retrySeconds(headers()["Retry-After"]))
    }
    return body() ?: throw IOException("Сервер не вернул данные")
}
internal class Remote(private val vault: SessionStorage) {
    private val transport = OkHttpClient.Builder().connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(100, TimeUnit.SECONDS).followRedirects(false).followSslRedirects(false).build()
    private val lock = Mutex()
    private var record = vault.read()?.let { runCatching { json.fromJson(it, LoginRecord::class.java) }.getOrNull() }
    private var access: String? = null
    val identity = kotlinx.coroutines.flow.MutableStateFlow(record?.identity)
    fun lastOrigin() = vault.origin()
    private fun api(origin: String, token: String? = null, streamCall: AtomicReference<Call>? = null, retryOnConnectionFailure: Boolean = true): BrainApi {
        val client = if (token == null) transport else transport.newBuilder().retryOnConnectionFailure(retryOnConnectionFailure).addInterceptor { chain ->
            streamCall?.set(chain.call())
            val request = chain.request()
            val next = request.newBuilder().header("Authorization", "Bearer $token")
            if (!retryOnConnectionFailure) request.body()?.let { body ->
                // Also forbid protocol-level replays such as 503 with Retry-After: 0.
                next.method(request.method(), object : RequestBody() {
                    override fun contentType() = body.contentType()
                    override fun contentLength() = body.contentLength()
                    override fun writeTo(sink: BufferedSink) = body.writeTo(sink)
                    override fun isOneShot() = true
                })
            }
            chain.proceed(next.build())
        }.build()
        return Retrofit.Builder().baseUrl(origin).client(client).addConverterFactory(GsonConverterFactory.create(json))
            .build().create(BrainApi::class.java)
    }
    private fun save(origin: String, session: Session): Identity {
        val refresh = session.refreshToken?.takeIf { it.isNotBlank() } ?: throw NoSession()
        val next = LoginRecord(Identity(origin, session.userId, session.email), refresh)
        vault.save(origin, json.toJson(next))
        record = next
        access = session.accessToken
        identity.value = next.identity
        return next.identity
    }
    private fun clear() {
        record = null
        access = null
        identity.value = null
        vault.clear()
    }
    suspend fun login(origin: String, email: String, password: String, invite: String?): Identity = lock.withLock {
        val normalized = normalizeOrigin(origin)
        val client = api(normalized)
        val session = if (invite == null) client.login("android", brain.client.Login(email.trim(), password))
        else client.register("android", brain.client.Register(email.trim(), password, invite.trim()))
        save(normalized, session.requireBody())
    }
    suspend fun logout(expected: Identity) {
        val current = lock.withLock {
            val old = record?.takeIf { it.identity == expected } ?: return
            clear()
            old
        }
        api(current.identity.origin).logout("android", Refresh(current.refreshToken)).requireBody()
    }
    private suspend fun token(expected: Identity, invalid: String? = null): String = lock.withLock {
        val current = record?.takeIf { it.identity == expected } ?: throw NoSession()
        access?.takeIf { it != invalid }?.let { return@withLock it }
        val response = api(expected.origin).refresh("android", Refresh(current.refreshToken))
        if (response.code() == 401 || response.code() == 403) {
            response.errorBody()?.close()
            clear()
            throw NoSession()
        }
        val session = response.requireBody()
        if (session.userId != expected.userId) { clear(); throw NoSession() }
        save(expected.origin, session)
        access ?: throw NoSession()
    }
    suspend fun <T> request(expected: Identity, call: suspend (BrainApi) -> Response<T>): T = requestInternal(expected, call = call)
    suspend fun agentDecision(expected: Identity, body: AgentDecisionRequest) =
        requestInternal(expected, retryOnConnectionFailure = false) { it.agentDecision(body) }
    private suspend fun <T> requestInternal(
        expected: Identity, streamCall: AtomicReference<Call>? = null, retryOnConnectionFailure: Boolean = true,
        call: suspend (BrainApi) -> Response<T>
    ): T {
        val before = token(expected)
        val first = call(api(expected.origin, before, streamCall, retryOnConnectionFailure))
        if (first.code() != 401) return first.requireBody()
        first.errorBody()?.close()
        return call(api(expected.origin, token(expected, before), streamCall, retryOnConnectionFailure)).requireBody()
    }
    fun stream(expected: Identity, call: suspend (BrainApi) -> Response<ResponseBody>) =
        eventStream(expected, call = call, read = ::readSse)

    fun conversationStream(expected: Identity, body: ConversationRequest) =
        eventStream(expected, retryOnConnectionFailure = false, call = { it.conversationStream(body) }, read = ::readConversationSse)

    @OptIn(ExperimentalCoroutinesApi::class)
    private fun <T> eventStream(
        expected: Identity, retryOnConnectionFailure: Boolean = true,
        call: suspend (BrainApi) -> Response<ResponseBody>, read: suspend (BufferedReader, suspend (T) -> Unit) -> Unit
    ) = callbackFlow {
        val socket = AtomicReference<Call>()
        launch(Dispatchers.IO) {
            try {
                requestInternal(expected, socket, retryOnConnectionFailure, call).use { body ->
                    body.charStream().buffered().use { input -> read(input) { send(it) } }
                }
                close()
            } catch (e: Exception) { close(e) }
        }
        awaitClose { socket.get()?.cancel() }
    }
}

internal suspend fun readSse(input: BufferedReader, emit: suspend (StreamEvent) -> Unit) =
    readSseFrames(input, flushEof = true) { data -> json.fromJson(data, StreamEvent::class.java)?.let { emit(it) } }

internal suspend fun readConversationSse(input: BufferedReader, emit: suspend (ConversationEvent) -> Unit) =
    readSseFrames(input, flushEof = false) { data ->
        val frame = JsonParser.parseString(data)
        if (frame.isJsonObject) {
            val fields = frame.asJsonObject
            if (fields.string("type") == "error") {
                val seconds = fields.get("retryAfterSeconds")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }
                throw ConversationSseError(fields.string("code"), fields.string("text"), retrySeconds(seconds?.asString))
            }
            json.fromJson(fields, ConversationEvent::class.java)?.let { emit(it) }
        }
    }

private fun JsonObject.string(key: String) = get(key)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

private suspend fun readSseFrames(input: BufferedReader, flushEof: Boolean, emit: suspend (String) -> Unit) {
    val frame = ArrayList<String>()
    suspend fun flush() {
        if (frame.isEmpty()) return
        val data = frame.joinToString("\n")
        frame.clear()
        emit(data)
    }
    while (true) {
        val line = input.readLine() ?: break
        if (line.isEmpty()) flush()
        else if (line.startsWith("data:")) frame.add(line.substring(5).removePrefix(" "))
    }
    if (flushEof) flush()
}
