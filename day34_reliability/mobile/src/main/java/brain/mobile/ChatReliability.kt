package brain.mobile

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal const val CHAT_TIMEOUT_MS = 120_000L

internal data class ChatIssue(val reason: String, val next: String, val retryAt: Instant? = null, val checkHistory: Boolean = false) {
    fun message(now: Instant): String = "$reason $next" + when {
        retryAt == null -> ""
        !retryAt.isAfter(now) -> " Можно повторить сейчас вручную."
        else -> " Повтор доступен с ${retryTime.format(retryAt)}."
    }
}

private val retryTime = DateTimeFormatter.ofPattern("dd.MM HH:mm:ss", Locale.forLanguageTag("ru"))
    .withZone(ZoneId.systemDefault())

internal fun retrySeconds(value: String?) = value?.trim()?.takeIf { it.isNotEmpty() && it.all { c -> c in '0'..'9' } }
    ?.toLongOrNull()?.takeIf { it in 0..86_400 }

internal fun chatIssue(code: String?, text: String?, seconds: Long?, now: Instant, status: Int? = null): ChatIssue {
    val retryAt = seconds?.takeIf { it in 0..86_400 }?.let(now::plusSeconds)
    val fallback = text?.takeUnless(String::isBlank)
    val repeat = if (retryAt == null) "Повторите вручную позже." else "Повторите вручную после окончания ожидания."
    return when {
        code == "llm_budget_exhausted" -> ChatIssue("Дневной бюджет ИИ исчерпан.",
            "Повторите после сброса бюджета. Пока доступны заметки и обычный поиск.", retryAt)
        code == "llm_rate_limited" -> ChatIssue("Достигнут ваш лимит запросов.", repeat, retryAt)
        code == "llm_busy" -> ChatIssue("ИИ перегружен: нет свободного места для запроса.", repeat, retryAt)
        code == "llm_timeout" -> ChatIssue("Модель не ответила вовремя.", "Повторите вручную позже.", retryAt)
        code == "llm_unavailable" -> ChatIssue("Модель временно недоступна.",
            "Повторите позже или воспользуйтесь обычным поиском и заметками.", retryAt)
        status == 429 -> ChatIssue(fallback ?: "Достигнут ваш лимит запросов.", repeat, retryAt)
        status == 408 || status == 504 -> ChatIssue(fallback ?: "Время ожидания ответа истекло.",
            "Проверьте историю диалога перед повтором.", retryAt, checkHistory = true)
        else -> ChatIssue(fallback ?: if (status == 503) "Чат временно недоступен." else "Не удалось завершить ответ.",
            if (status == 401) "Войдите снова." else "Повторите вручную позже.", retryAt)
    }
}

internal fun interruptedChat(timeout: Boolean) = ChatIssue(
    if (timeout) "Время ожидания ответа истекло." else "Поток ответа прерван.",
    "Сообщение осталось в поле ввода. Перед повтором проверьте историю диалога.", checkHistory = true
)
