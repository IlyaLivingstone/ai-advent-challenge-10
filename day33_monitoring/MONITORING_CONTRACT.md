# Контракт мониторинга Day 33 · v1

Внутренний контракт для независимой разработки telemetry, platform, observer и QA. Публичный продуктовый API не меняется. LLM = внешние Chat Completions Second Brain; локальный ONNX/embeddings и сам наблюдатель не входят в LLM-метрики.

## События PostgreSQL

V7 добавляет необязательный `error_detail` только для `invalid_response`: `invalid_json`, `invalid_utf8`, `invalid_response_structure`, `invalid_finish_reason`, `invalid_tool_call`, `incomplete_stream`, `response_too_large`, `invalid_answer`. Старые попытки остаются с `null`: восстанавливать причину по HTTP-коду нельзя.

V8 добавляет в `llm_attempt` и `latest_invalid_response` три поля только для `response_too_large`: `size_limit_kind` (`stream_bytes` — поток SSE, `event_chars` — данные события SSE, `body_bytes` — тело без SSE, `body_chars` — текст JSON-ответа), `observed_size` и `size_limit`. Для старых попыток все три `null`. Измерение на момент остановки чтения больше лимита, но не обязательно равно полному размеру. Для чата допустим поток до 2 097 152 байт, данные одного события — до 64 000 единиц UTF-16. Лимит генерации остаётся 1 200 токенов.

Одна запись на **фактически начатую попытку** вызова провайдера в `AgentCompletions` (в т.ч. классификатор и итерации с инструментами) и `DeepSeek` (RAG и обогащение), включая транспортную ошибку, отказ провайдера, timeout и начатую и затем отменённую попытку. Не учитывать отсутствующий ключ или отмену до отправки как сетевой вызов. Успех провайдера не всегда означает успех всего хода. Не вводить новые повторы ради метрик. Не менять ответы и не откатывать транзакцию продукта из-за отказа записи телеметрии.

- `request_id`: уникальный UUID попытки; `call_id`: UUID логического вызова, одинаковый для его настоящих повторов; `turn_id`: непрозрачный UUID пользовательского хода или `null` для фоновой операции. Протянуть через SSE/async и совместимые пути, не использовать ID пользователя/заметки/диалога. `retry_count` = индекс повтора с нуля в рамках `call_id`; новая итерация модели не повтор. Один `turn_id` позволяет суммировать стоимость попыток и считать число наблюдавшихся ходов, а не количество всех пользовательских обращений.
- `started_at`, `finished_at`: ISO-8601 UTC; `duration_ms`: неотрицательное время wall clock по монотонному таймеру до фактического завершения/отмены. Модель и операция: `model`, `operation` ∈ `agent_intent`, `agent_chat`, `rag_answer`, `note_enrich`.
- `status` ∈ `success`, `error`, `cancelled`; `http_status` nullable, `error_type` nullable: `http_429`, `http_5xx`, `http_4xx`, `http_other`, `timeout`, `transport`, `invalid_response`, `refused`, `other`. Отмена отдельно от ошибки; p95 по завершённым успехам/ошибкам (не по отменам).
- `input_tokens`, `output_tokens`, `cache_hit_tokens`, `cache_miss_tokens`, `cost_usd`, `tariff_version`: nullable; 0 означает **измеренный ноль**. Учитывать terminal SSE `usage` и JSON `usage`. При известном разбиении входа `cost_usd = (cache_hit_tokens*hit_price + cache_miss_tokens*miss_price + output_tokens*output_price)/1e6`, считать десятичной арифметикой. Если usage/разбиение/тариф недоступны, стоимость `null`; без оценок по длине текста. Хранить версию тарифа, не пересчитывать историю при смене конфигурации.
- Факт исполнения инструмента — отдельная запись, привязанная к `turn_id`/`request_id` вызова, который его запросил; фиксировать ровно раз в месте фактического исполнения, а не из ответа модели. Разрешённые имена: `search_notes`, `list_tasks`, `count_tasks`, `create_task`, `update_task`, `batch_tasks` (с V9: одна подготовка на группу из 2–10 задач, не отдельное событие на каждую задачу), `create_note` (с V10: одно событие на заметку со всеми связанными задачами); `status` ∈ `success`, `error`. Для мутаций это факт подготовки предложения, а не одобрения/записи задачи. Не сохранять ничего из аргументов и результата.
- Нельзя хранить/экспортировать тексты, reasoning, prompt, snippets, email/owner, IP, заголовки, ключи, URL запросов, аргументы/результаты инструментов, сырые исключения или тела провайдера. Сохранение деталей по умолчанию 30 суток, индекс на время/turn. Очистка без блокировки продукта; потерю телеметрии считать отдельно.

## API наблюдателя (форматы JSON в snake_case)

`GET /balance?from=...&to=...` использует те же границы, что `/summary`. В ответе `from`, `to`, `balances[]`: `currency` (USD/CNY), `observed_at`, `total_balance`, `from_at`, `to_at`, `delta`. Денежные значения — десятичные строки. Снимки [общего счёта DeepSeek](https://api-docs.deepseek.com/api/get-user-balance) кэшируются на 5 минут. Если нет двух разных снимков в пределах 10 минут от границ, `delta=null`; иначе это конец минус начало, не стоимость приложения. Смена ключа начинает новую серию. Ключ остаётся на backend.

`http://api:8080/internal/monitoring/v1`, только `GET`, `Authorization: Bearer <BRAIN_MONITOR_TOKEN>`. Отдельный токен не является пользовательской сессией; при пустом токене доступ закрыт. 401 при отсутствующем/неверном токене, 400 при неверном запросе, 503 при недоступности данных, `Cache-Control: no-store`; не раскрывать ошибки БД. API не публикуется через Caddy. Публичный `GET /api/v1/health` (`status=UP`) — отдельная проверка API, Prometheus `up{job="second-brain"}` — доступность скрейпа. Причины недоступности не угадывать по одному сигналу.

- `GET /summary?from=...&to=...` — значения `from` и `to` обязательны, ISO-8601 с зоной, интервал `[from,to)` по `started_at`, максимальное окно 31 день. Обёртка:

```json
{
  "from": "2026-12-17T17:00:00Z", "to": "2026-12-17T17:05:00Z",
  "attempts": 20, "turns": 8, "successes": 16, "errors": 3, "cancelled": 1, "retries": 1,
  "input_tokens": 500, "output_tokens": 80, "cache_hit_tokens": null, "cache_miss_tokens": null,
  "usage_known_attempts": 12, "cost_known_attempts": 10, "cost_usd": 0.000204,
  "duration_ms": {"avg": 831, "p50": 650, "p95": 1024, "p99": 1250, "max": 1299},
  "errors_by_type": {"http_429": 2, "http_5xx": 1},
  "latest_invalid_response": null,
  "tools": {"search_notes": {"success": 4, "error": 1}},
  "cost_by_model": {"deepseek-chat": {"cost_usd": 0.000204, "cost_known_attempts": 10, "attempts": 20}}
}
```

Суммы только известных значений, `null` (допустимо отсутствие ключа) при отсутствии известных чисел, счётчики — 0 на пустом интервале, breakdown — пустые объекты. Неполные суммы обозначать явно. Доля ошибок = `errors/(successes+errors)`, без отмен; при нулевом знаменателе данных нет. `retries` = число попыток с `retry_count>0`; `turns` = DISTINCT ненулевых `turn_id`. Сравнение периодов — два запроса `/summary`, без расчёта относительного роста при нулевой базе.
- `GET /top?from=...&to=...&by=cost|duration&group=attempt|turn&limit=5` — `limit` 1–20 (по умолчанию 5), `group` по умолчанию `attempt`. `{"from":"…","to":"…","items":[{"request_id":"…","turn_id":"…","model":"deepseek-chat","operation":"agent_chat","status":"success","duration_ms":123,"cost_usd":0.001}]}`. Для `group=turn` вместо атрибутов одной попытки возвращать `turn_id`, `attempts`, `cost_known_attempts`, сумму `cost_usd` и сумму `duration_ms` (время провайдера, не полная задержка пользователя). Строки с неизвестным полем сортировки исключать; без ID и результатов поиска пользователя. Стабильный порядок: значение по убыванию, UUID по возрастанию.

`latest_invalid_response` — последняя попытка с `invalid_response` в окне или `null`. Поля: `started_at`, `duration_ms`, `model`, `operation`, `http_status`, `detail`, `retry_count` (индекс этой попытки), `previous_tool` (предшествующий успешный инструмент того же хода), `retry_status` (статус следующей попытки того же вызова). Два последних поля могут учитывать события за границами окна; счётчики окна от этого не меняются. Отсутствие результата повтора не доказывает, что его не будет. Telegram показывает только известные подписи, не текст ответа или исключения.

## Prometheus и Grafana

Скрейп `GET http://api:8080/actuator/prometheus`, job `second-brain`, без аутентификации только на Compose-сети (не публикуется Caddy/портом хоста). Остальные Actuator endpoints не открывать. Prometheus API `http://prometheus:9090`, наружу не публиковать. Основные серии (лейблы имеют ограниченный набор допустимых значений; произвольные модели агрегировать как `other`, ID, URL и содержимое запрещены):

| Серия Prometheus | Тип / label keys |
|---|---|
| `second_brain_llm_attempts_total` | counter; `model`, `operation`, `status`, `error_type` (`none` если нет) |
| `second_brain_llm_duration_seconds_bucket` / `_count` / `_sum` | histogram; `model`, `operation`, `status`; границы с 5/10/15/25 с, обязательный `+Inf` |
| `second_brain_llm_tokens_total` | counter; `model`, `kind` (`input`, `output`, `cache_hit`, `cache_miss`); только известные значения |
| `second_brain_llm_cost_usd_total` | counter; `model`; только известная стоимость |
| `second_brain_llm_cost_known_total` | counter; `model`; число попыток с известной стоимостью |
| `second_brain_llm_retries_total` | counter; `model`, `operation`; только фактически выполненные повторы |
| `second_brain_agent_tool_executions_total` | counter; `tool`, `status` |
| `second_brain_monitoring_persistence_failures_total` | counter; без лейблов |

Grafana использует указанный job и стандартный `http_server_requests_seconds_count` для HTTP API без раскрытия внутреннего содержимого. Отсутствие сэмплов не равно нулевому потреблению; расход бюджета рассчитывать по PostgreSQL за календарный день в зоне отчёта, а не по порядку скрейпа. В Grafana сумма стоимости — измеренная часть; незаполненные окна отличать от нуля.

## Переменные и границы

- Platform: `compose.yaml`, `.env.example`, `infra/`, отдельный `.github/workflows/day33-monitoring.yml`, инструкция запуска/релиза. Compose: `day33-monitoring`, `db` / `api` / `web` / `caddy` / `prometheus` / `grafana` / `observer`, тома по проекту, HTTP `127.0.0.1:8033`, HTTPS `:8433` зарезервирован, Grafana `127.0.0.1:3033` (`GRAFANA_PORT`, `GRAFANA_ADMIN_PASSWORD`). Не обновлять инфраструктуру Day 32. Не использовать bind mounts, которые требуют checkout на Docker NAS.
- Telemetry: `ai/`, `backend/` включая тесты, Flyway V6+ и конфигурацию Actuator. Передавать `BRAIN_MONITOR_TOKEN`, `BRAIN_MONITOR_RETENTION_DAYS` (30), `BRAIN_DEEPSEEK_BASE_URL`, `BRAIN_DEEPSEEK_MODEL` и `DEEPSEEK_API_KEY`. Опциональная версия и цены в USD/1M для `BRAIN_DEEPSEEK_MODEL`: `BRAIN_LLM_TARIFF_VERSION`, `BRAIN_LLM_INPUT_HIT_USD_PER_MTOK`, `BRAIN_LLM_INPUT_MISS_USD_PER_MTOK`, `BRAIN_LLM_OUTPUT_USD_PER_MTOK`. При отключённом/неизвестном тарифе не выдавать 0; настройки тарифа документировать с источником и датой.
- Observer: `observer/` (включая Dockerfile и свои тесты). `OBSERVER_API_BASE_URL=http://api:8080`, `OBSERVER_PROMETHEUS_URL=http://prometheus:9090`, `BRAIN_MONITOR_TOKEN`, `OBSERVER_STATE_DIR=/state` (отдельный том), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID` (только этот пользователь и приватный чат; пустая конфигурация не вызывает Telegram), `OBSERVER_REPORT_TZ=Europe/Moscow`, `OBSERVER_REPORT_TIME=09:00`, `OBSERVER_INTERVAL_SECONDS=15`, `OBSERVER_ALERT_WINDOW_SECONDS=300`, `OBSERVER_ALERT_MIN_ATTEMPTS=5`, `OBSERVER_ERROR_WARN_RATE=0.05`, `OBSERVER_ERROR_CRIT_RATE=0.15`, `OBSERVER_SLOW_P95_MS=15000`, `OBSERVER_OUTAGE_SECONDS=60`, `OBSERVER_DAILY_BUDGET_USD` (пусто отключает). Бюджет: предупреждение ≥80%, критическое ≥100% известной суммы, неполное покрытие явно обозначать; не объявлять бюджет восстановленным из-за отсутствующих данных. По умолчанию ежедневная сводка за предыдущие сутки; точное окно в каждом сообщении. Оповещать по переходу состояния и сообщать о восстановлении; состояние/дедупликация переживают рестарт. Никакого LLM-ключа у наблюдателя: выбор ограниченных read-only инструментов и объяснение работают и без DeepSeek. Для тестов Telegram допустима имитация через `TELEGRAM_API_BASE_URL` только с синтетическим токеном.
- QA: `tests/monitoring*`, стендовый override Compose, `QA_REPORT.md`, `VIDEO_SCRIPT.md` и новая демонстрация. Изменения кода и контракта, влияющие на других, согласовывать через капитана; боевые данные, токены и переписка не используются.
