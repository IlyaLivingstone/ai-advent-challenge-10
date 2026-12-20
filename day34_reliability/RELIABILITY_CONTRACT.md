# Контракт Дня 34

## Варианты и окружение

Контроль — байты Java/SQL/OpenAPI и Gradle из рабочего дерева Day 33 на момент копирования; тот каталог был untracked, поэтому ссылка на коммит не предполагается. Архив с checksum заморожен. Оба варианта работают со свежими независимыми Postgres и одинаковым локальным HTTP mock, без внешнего LLM, BGE-данных и Telegram. `before` — сравнение API, не старого UI.

| | `before` | `after` |
|---|---|---|
| Compose project | `day34-before` | `day34-reliability` |
| HTTP API, loopback | `127.0.0.1:18035` | `127.0.0.1:18034` |
| Grafana, опционально | `127.0.0.1:13035` | `127.0.0.1:13034` |
| SQL database | `day34_before` | `day34_reliability` |
| Backend source | архив с SHA-256 | рабочее дерево Day 34 |

## LLM и границы файлов

- **Core (t3/t6):** `backend/**`, `contract/**`, `AgentCompletions.java`, `KnowledgeConfiguration.java`, `LlmTelemetry.java`, новый `LlmAdmission.java` и `LlmRejection.java`; интеграция config, dashboard и миграций. Общая точка admission — каждый исходящий HTTP attempt в `AgentCompletions.complete`, независимо от операции (`agent_intent`, `agent_chat`, `rag_answer`, `note_enrich`). Admission принимает выбранные `model`, сериализованный запрос и `max_tokens`; квоты, retry и учет не обходятся на уровне feature-кода. Сохраняются существующие конструкторы/overload для тестов без policy.
- **LLM (t4):** остальной `ai/**` и тесты AI, кроме тестов admission. `LlmPolicy.maxTokens` задаёт лимит ответа для wire payload и того же SQL-резерва: intent 100, agent chat 1200, RAG/enrichment 2200. `ToolAgent`/`DeepSeek`/`SecondBrainKnowledge` пропускают типизированный `LlmRejection` наружу, не запускают дополнительный провайдерный запрос после отказа admission и не ослабляют проверку цитат/подтверждений. `BRAIN_DEEPSEEK_SIMPLE_MODEL` включается только явно, с отдельным полным синтетическим тарифом; имя на wire и в telemetry совпадает. Кэш ограничен проверенными, чистыми результатами с учётом владельца, контекста и версии; не переиспользует tool calls, черновики, ошибки, SSE, неподтверждённые или устаревшие данные.
- **Client (t5/t8):** `web/**`, `mobile/**`, материалы видео. Опирается на согласованные ниже коды; сгенерированный API читает, но не правит вручную. Обязателен fallback на старый `text`/`message`, если `code` отсутствует или неизвестен. Переподключение/переотправка чата не должны происходить автоматически из-за отказа.
- **QA (t2/t7):** `tests/**` и результаты сравнения. Mock и его расписание — общий стенд для обоих вариантов. Локальный mock принимает OpenAI-compatible `/chat/completions`, с `stream_options.include_usage` для SSE; internal-only `/_status`/`/_schedule` через `lab.sh … exec -T mock` (loopback контейнера). Контрольный архив не менять. Снимать end-to-end статистику независимо от количества HTTP attempts, сравнивать одинаковый сценарий и нагрузку; отдельно фиксировать cold/warm, ошибки, медиану и максимум задержки, токены и покрытие оценки цены, а также ответы при отключённой модели. Пользовательский лимит проверяется по схеме 3+1 логических запросов, а не HTTP-попыток провайдера.

## Бюджет и предсказуемость

- Резерв перед отправкой, общий для параллельных операций: (байты сериализованного запроса + 256) × максимум цен hit/miss + верхний предел выхода × цена выхода. Это оценка для тестового тарифа, не гарантия live billing: при превышении оценки расход всё равно начисляется, блокируя дальнейшие попытки. Полное usage заменяет резерв фактической оценкой; неизвестное usage и аварийный рестарт после резерва сохраняют резерв. Отмена до отправки освобождает его. Списание относится к UTC-дню резерва; SQL-обновления атомарны и независимы от транзакции пользовательского действия. Admission rejection без отправки не считается ошибкой провайдера. Если тариф отсутствует/невалиден, вызов не отправляется.
- По умолчанию: `BRAIN_LLM_DAILY_BUDGET_USD=0.10`, `BRAIN_LLM_USER_MAX_REQUESTS=3`, `BRAIN_LLM_USER_WINDOW_SECONDS=60` (одно окно на владельца, общее для чата, бесед и агентских turn; фоновые заметки используют общий дневной бюджет, но не пользовательские слоты). `BRAIN_LLM_MAX_IN_FLIGHT=2`, `BRAIN_LLM_MAX_QUEUE=2`, `BRAIN_LLM_QUEUE_WAIT_MS=250`, `BRAIN_LLM_MAX_ATTEMPTS=2`, `BRAIN_LLM_ATTEMPT_TIMEOUT_MS=4000`, `BRAIN_LLM_CALL_TIMEOUT_MS=10000`, `BRAIN_LLM_RETRY_BASE_MS=100`. Сетевой дедлайн включает очередь и задержку между повторами; общий дедлайн вызывающего кода не продлевается. Изоляция sum budget/rate работает для общей БД; независимый лимит одновременных egress/очереди — на процесс.
- Повтор ограничен общим дедлайном и max attempts, только для временных ошибок (429/5xx/transport/timeout), без повтора после начала ответа провайдера, отмены, отказа, невалидной пользовательской операции или выполнения инструмента в текущем turn. Любой повтор снова проходит admission; пауза с jitter и учитывает `Retry-After`, если помещается в дедлайн.

## HTTP / SSE

До открытия SSE — HTTP `Problem` (`code`, `message`, опциональные `current`, `retryAfterSeconds`) и `Retry-After` в секундах, когда определён. После открытия — одно терминальное `event: error` с `data` вида `{"type":"error","text":"Безопасное сообщение","code":"llm_busy","retryAfterSeconds":1}`. `code` и `retryAfterSeconds` — новые необязательные поля `StreamEvent` и `ConversationEvent`; существующие поля остаются, у остальных event types их нет. После `error` нет `done`, а ответ/черновик не сохраняется как успешный. Не прокидывать тело провайдера или пользовательский ввод в диагностику.

| `code` | HTTP до SSE | Следующий шаг |
|---|---:|---|
| `llm_rate_limited` | 429 | повторить вручную через указанный срок |
| `llm_budget_exhausted` | 429 | повторить после сброса (если есть время) или перейти к обычному поиску/заметкам |
| `llm_busy` | 503 | повторить вручную через указанный срок; не переотправлять автоматически |
| `llm_unavailable` | 503 | повторить вручную позже или воспользоваться функциями без LLM |
| `llm_timeout` | 504 | повторить вручную или уточнить запрос |

Обычные API-ошибки Day 33 не переименовываются. Доступ к сохранённым данным/обычному FTS не зависит от LLM admission.

## Метрики

- Day 33 `second_brain_llm_attempts_total`, `…_duration_seconds_*`, `…_tokens_total`, `…_cost_usd_total`, `…_cost_known_total`, `…_retries_total` и `llm_attempt` остаются сопоставимыми: только фактический сетевой attempt, локальный cache hit туда не записывается. Нет известных сумм ≠ ноль расходов; сравнение показывает долю known usage/cost и отдельно консервативные бюджетные начисления.
- `second_brain_llm_logical_requests_total{operation}` — валидный входной запрос на чат/ход агента или фоновое обогащение вне зависимости от числа попыток. `second_brain_llm_cache_requests_total{operation,result}` — попадания/промахи кэша RAG, а не попадания в prompt cache провайдера. `second_brain_llm_admission_rejections_total{reason}` — решения защиты; `second_brain_llm_terminal_failures_total{reason,channel}` — отправленные типизированные ошибки HTTP/SSE, не суммировать эти два семейства. `second_brain_llm_in_flight`, `second_brain_llm_queued` и `second_brain_llm_budget_remaining_usd` — текущие слоты/очередь/резерв. Метки ограничены enum и двумя настроенными моделями, без user/thread/request IDs, prompt, output и PII. Точные cost coverage и попытки за интервал можно брать из `/internal/monitoring/v1/summary?from=…&to=…` из контейнера API, используя синтетический Bearer. Внутренние метрики не публикуются через Caddy.
