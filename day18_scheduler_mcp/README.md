# День 18. Планировщик и фоновые задачи

Независимый Spring Boot-модуль `day18_scheduler_mcp` (Java 21, Spring Boot 4.1.2,
порт **8096**) — отдельный продукт поверх базы Дня 17. Сохранены память, профили,
инварианты/guard, Task State Machine, сессии, ветвление и UI-каркас; добавлен
полноценный фоновый планировщик, собственный MCP-сервер данных и LLM-отчёты по
всем запускам периода.

Пользователь задаёт периодическую задачу на человеческом языке (`prompt`), cron
или fixedDelay/fixedRate и timezone. Дальше **без пользовательского действия**
планировщик по расписанию отправляет prompt модели; модель через tool-loop сама
выбирает MCP-инструменты (`get_periodic_data`, `read_run_results`). Каждый запуск
(успешный или ошибочный) сохраняется отдельным JSON через MCP `save_run_result`.
По отдельному cron-расписанию отчёт читает **все** запуски периода через MCP
`read_run_results`, отправляет их LLM и сохраняет сводку с полным перечнем
`runIds` через MCP `save_summary`.

Сервис: `http://localhost:8096/`.

> DSH (DeepSeek Harness) в решении не используется.

## Что именно делает планировщик

- Задачи persistent: `data/scheduler/tasks.json` переживает рестарт приложения.
- Поддерживаются `CRON` (6 полей, секунды), `FIXED_DELAY` и `FIXED_RATE` в секундах,
  `timeZone` (IANA), `enabled`, `nextRunAt`, `lastRunAt`, `status` (`IDLE/RUNNING/ERROR`),
  `runCount`, `errorCount`, `lastError`, `lastRunId`.
- Отдельное расписание отчёта: `reportEnabled` + `reportCron` + `reportTimeZone`.
- Запуск инициирует только планировщик; `run-now` — ручной тестовый триггер, не
  основной сценарий.
- Одна задача не запускается параллельно сама с собой: per-task `tryLock`; при
  попытке overlap запуск пропускается и инкрементируется `overlapSkips`.
- При `shutdown` отменяются будущие срабатывания, текущий запуск получает время
  завершиться, пул останавливается (`app.scheduler.shutdown-timeout-seconds`).
- После рестарта расписание восстанавливается из `tasks.json`, `RUNNING`-статус
  сбрасывается в `IDLE`, `nextRunAt` пересчитывается.
- Каждый запуск и каждая ошибка сохраняются как отдельный `RunRecord` с
  `runId`, `taskId`, `timestamp`, `status`, `toolTrace`, `result`/`error`.

## Архитектура

```text
UI (браузер)                       DeepSeek API
   │ /api/scheduler/*                   ▲
   ▼                                    │ prompt + tools[]
Spring Boot day18_scheduler_mcp (8096)  │
   ├── SchedulerService ────────────────┘
   │      │  ThreadPoolTaskScheduler: cron/fixedDelay/fixedRate
   │      └── ScheduledAgentRunner
   │             │ tool-loop (модель выбирает инструменты)
   │             └── McpSchedulerGateway ──► MCP client (SDK 2.2.0)
   │                                              │ Streamable HTTP /mcp
   │                                              ▼
   │                                       MCP server (5 tools)
   │                                              │ execute → HTTP
   │                                              ▼
   │                                       REST /api/scheduler-data/**
   │                                              │
   │                         ┌────────────────────┴───────────────┐
   │                         ▼                                    ▼
   │                 mock periodic sensor                 RunStore / SummaryStore
   │                 (детерминированный)                  (атомарные JSON-файлы)
   └── SchedulerController (CRUD/pause/resume/run-now/runs/reports/status)
```

Планировщик **не инжектит** `RunStore`/`SchedulerDataService`: он обязан идти
через настоящий MCP-клиент. MCP-инструменты не вызывают сервис напрямую, а делают
реальный HTTP-запрос к `/api/scheduler-data/**`. Так проверяется весь протокол
MCP, а не только его фасад.

## Собственный MCP-сервер

Транспорт — Streamable HTTP на `/mcp` в этом же приложении (официальный Java MCP
SDK `io.modelcontextprotocol.sdk:mcp` 2.2.0). Инструменты:

| Инструмент | Назначение |
|---|---|
| `get_periodic_data` | Детерминированные, но меняющиеся по минутному окну показания mock-датчика: температура, влажность, давление, CO2, ветер, батарея, `state`, `anomaly`. Принимает `at` (ISO-8601) и `taskId`. |
| `save_run_result` | Атомарно пишет JSON одного запуска: `runId`, `taskId`, `timestamp`, `status`, `toolTrace`, `result`/`error`. |
| `read_run_results` | Читает **все** запуски за `period` (`15m/1h/24h/7d` или `PT1H`) либо `from`/`to`; возвращает `count`, `runIds`, `runs`. |
| `save_summary` | Сохраняет LLM-отчёт с полным `runIds`; пустой `runIds` запрещён. |
| `read_summary` | Читает отчёты по `summaryId` или списком за период/по задаче. |

Namespace клиента: `mcp__scheduler__<tool>`. Состояние и tools/list:
`GET /api/mcp-server/status`, `GET /api/mcp-server/tools`. Диагностический вызов
`POST /api/mcp-server/call` идёт через настоящий MCP-клиент.

### Mock-источник данных

`GET /api/scheduler-data/periodic?at=<ISO>&taskId=<id>` — детерминированный
генератор: одинаковое минутное окно и taskId дают одинаковый снимок, следующая
минута — новые значения. Это позволяет тестам проверять воспроизводимость и
одновременно демонстрировать, что разные автономные запуски получают разные
данные. Источник — `mock-sensor-station-7`.

## LLM tool-loop запуска

1. Код формирует system prompt исполнителя и отправляет пользовательский `prompt`.
2. Модель видит MCP data tools + локальные Day 6 инструменты. Инструменты
   `save_run_result`, `save_summary`, `read_summary` скрыты: сохранением владеет
   код, чтобы каждый запуск был записан гарантированно.
3. Модель выбирает, например, `mcp__scheduler__get_periodic_data`; backend
   выполняет MCP `tools/call`, результат возвращается модели.
4. Финальный ответ модели сохраняется через MCP `save_run_result` вместе с полной
   `toolTrace` (имя инструмента, аргументы, ok/error, превью, длительность).
5. Если LLM/MCP вернул ошибку, создаётся `RunRecord` со `status=ERROR` и текстом
   ошибки; он также сохраняется через MCP.

## LLM-отчёт по всем запускам

`SchedulerService.runReport(taskId, from, to)`:

- границы по умолчанию: `lastReportAt` (или `createdAt`) → сейчас;
- через MCP `read_run_results` читаются **все** запуски периода (лимит
  `app.scheduler.report-run-limit`, по умолчанию 5000);
- каждый запуск попадает в prompt отчёта со своим `runId`, timestamp, status,
  result, error и списком инструментов;
- LLM строит агрегированную сводку (тренды, повторяющиеся аномалии, различия),
  а не пересказ последнего запуска;
- через MCP `save_summary` сохраняется отчёт с полным `runIds`; `lastReportId` и
  `lastReportAt` обновляются в задаче.

Отчёт запускается по отдельному `reportCron` или вручную
`POST /api/scheduler/reports/run`.

## Хранилище

```text
data/scheduler/
├── tasks.json                 # расписание задач (атомарная запись)
├── runs/
│   └── run-<epochMillis>-<runId>.json
└── summaries/
    └── summary-<epochMillis>-<summaryId>.json
```

Каждый файл пишется во временный файл в том же каталоге и перемещается
`ATOMIC_MOVE`; читатель не видит недописанный JSON. Запуски содержат полный
`toolTrace`, поэтому видно, какие именно MCP-инструменты выбрала модель.

## REST API

| Метод | Путь | Назначение |
|---|---|---|
| `GET` | `/api/scheduler/status` | Состояние планировщика, MCP, число запусков/отчётов |
| `GET` | `/api/scheduler/tasks` | Список задач |
| `POST` | `/api/scheduler/tasks` | Создать задачу |
| `GET` | `/api/scheduler/tasks/{id}` | Задача |
| `PUT` | `/api/scheduler/tasks/{id}` | Обновить prompt/расписание/отчёт |
| `DELETE` | `/api/scheduler/tasks/{id}` | Удалить задачу |
| `POST` | `/api/scheduler/tasks/{id}/pause` | Остановить расписание |
| `POST` | `/api/scheduler/tasks/{id}/resume` | Возобновить и пересчитать `nextRunAt` |
| `POST` | `/api/scheduler/tasks/{id}/run-now` | Ручной запуск (202 + runId) |
| `GET` | `/api/scheduler/runs?taskId=&status=&from=&to=&limit=` | Запуски |
| `GET` | `/api/scheduler/runs/{runId}` | Один запуск с toolTrace |
| `GET` | `/api/scheduler/reports?taskId=&limit=` | Отчёты |
| `GET` | `/api/scheduler/reports/{summaryId}` | Один отчёт |
| `POST` | `/api/scheduler/reports/run` | Собрать отчёт по всем запускам (`{"taskId":"...","from":"...","to":"..."}`) |
| `GET` | `/api/scheduler/mcp` | MCP-статус и ссылки на диагностику |
| `GET` | `/api/health` | Health: сервис, MCP, scheduler, runs |

Пример создания:

```bash
curl -s -X POST localhost:8096/api/scheduler/tasks \
  -H 'Content-Type: application/json' \
  -d '{
    "name":"Датчик на складе",
    "prompt":"Каждые 5 секунд проверяй показания датчика через MCP и сообщай об аномалиях",
    "scheduleType":"FIXED_RATE",
    "fixedRateSeconds":5,
    "timeZone":"Europe/Moscow",
    "enabled":true,
    "reportEnabled":true,
    "reportCron":"0 */10 * * * *"
  }'
```

## UI

Откройте `http://localhost:8096/`. Кнопка **«Планировщик»** открывает правую панель
(без модального окна) в порядке:

1. **«Запустить сценарий»** — создаёт/выбирает сессию, создаёт задачу из
   человеческого текста, ждёт минимум 3 автономных запуска (без `run-now`),
   проверяет накопление и LLM-отчёт со всеми `runIds` периода, затем pause/resume.
2. **«Новая задача планировщика»** — форма в один столбец: prompt, интервал,
   период отчёта, timezone, enabled и расписание.
3. **Токены** — текущая сессия.
4. **Результат эксперимента** — итоговые проверки сценария; progress-чеклист
   показывается только во время выполнения и скрывается после завершения.

Фоновые события (запуск задачи, model requests/responses, tool calls/results и
LLM-отчёты) транслируются в основной чат через отдельный `chat-events.jsonl`.
Эти события не попадают в контекст модели.

Все задачи, запуски, отчёты и live-события привязаны к `sessionId`. Удаление
сессии каскадно удаляет данные планировщика этой сессии; задачи других сессий
сохраняются. Кнопка «Сбросить журналы» очищает журналы только текущей сессии,
не удаляя сами задачи.

## Конфигурация

Основные переменные окружения:

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `DEEPSEEK_API_KEY` | — | ключ модели; без него контекст поднимется, но фоновые запуски будут сохраняться как ERROR |
| `DEEPSEEK_MODEL` | `deepseek-flash` | модель |
| `SCHEDULER_ENABLED` | `true` | запускать расписания |
| `SCHEDULER_DIR` | `data/scheduler` | tasks.json, runs/, summaries/ |
| `SCHEDULER_POOL_SIZE` | `4` | пул фоновых запусков |
| `SCHEDULER_SHUTDOWN_TIMEOUT` | `15` | секунд ожидания при shutdown |
| `SCHEDULER_MAX_TOOL_ROUNDS` | `6` | лимит раундов tool-loop |
| `MCP_ENABLED` / `MCP_AUTO_CONNECT` | `true` | MCP-клиент |
| `MCP_SERVER_NAME` | `scheduler` | namespace `mcp__scheduler__*` |
| `SERVER_PORT` (`server.port`) | `8096` | порт |

## Запуск

```bash
cd day18_scheduler_mcp
DEEPSEEK_API_KEY=sk-... mvn spring-boot:run
```

Без ключа приложение и UI работают; фоновые запуски будут завершаться
`status=ERROR` и сохраняться, что тоже демонстрирует обработку ошибок.

## Живой сценарий нескольких автономных запусков

1. Открыть `http://localhost:8096/` → «Планировщик» → **«Запустить сценарий»**.
   Сценарий сам создаёт задачу «Каждые 5 секунд получи очередное значение датчика
   через MCP и сохрани результат» с отдельным отчётом каждые 30 секунд.
2. `run-now` не нажимается, MCP-инструменты из UI не вызываются: через 15–20
   секунд в блоке «Запуски» появятся несколько разных `runId`, каждый со своим
   `toolTrace`, где модель выбрала `get_periodic_data`; блок «Накопление» покажет
   снимки за период.
3. Сценарий ждёт LLM-отчёт по расписанию и сверяет, что в нём **все** `runIds`
   периода, а не последний; затем проверяет `pause` (новых запусков нет) и
   `resume` (появляется новый scheduled-запуск).
4. Отдельная кнопка **«Проверить ошибку MCP»** создаёт короткую задачу с неверным
   `at` для `get_periodic_data`; `isError` сохраняется в `toolTrace` и
   `RunRecord`, MCP-клиент остаётся READY. Если модель не воспроизвела вызов,
   выполняется диагностический MCP `tools/call`.
5. Перезапустить приложение и обновить страницу: задача, её `nextRunAt`, запуски
   и отчёты останутся на месте, фоновые запуски продолжатся.
6. `pause` останавливает расписание, `resume` пересчитывает `nextRunAt`; кнопки
   `pause/resume` доступны и вручную у каждой задачи.

## Тесты

`mvn test` (175 тестов) покрывает:

- срабатывание cron/fixedRate без пользовательского действия и восстановление
  расписания после рестарта (`SchedulerServiceTest`);
- запрет overlap одной задачи (`SchedulerServiceTest`);
- корректный shutdown: после остановки новых запусков нет (`SchedulerServiceTest`);
- ошибочный запуск сохраняется как ERROR (`SchedulerServiceTest`,
  `ScheduledAgentRunnerTest`);
- модель выбирает MCP-инструмент, а не заранее выбранный сервис
  (`ScheduledAgentRunnerTest`, `SchedulerAutonomousIntegrationTest`);
- атомарная запись/чтение JSON, период `period/from/to`
  (`SchedulerDataStoreTest`, `McpSelfServerIntegrationTest`);
- отчёт читает все runIds, а не последний (`SchedulerServiceTest`,
  `SchedulerAutonomousIntegrationTest`);
- настоящий MCP-клиент → `/mcp` → MCP-сервер → REST mock API
  (`McpSelfServerIntegrationTest`);
- API CRUD/pause/resume/run-now/runs/reports/status (`SchedulerApiTest`).

Интеграционные тесты используют `target/` и не зависят от внешней сети, кроме
Maven-зависимостей. Если `~/.m2` недоступен для записи (sandbox), используйте
локальный репозиторий модуля:

```bash
mvn -Dmaven.repo.local="$PWD/.m2repo" test
```

## Независимая проверка

Проверка выполнена на чистой сборке и живом DeepSeek (`deepseek-flash`) через
локальный credentials-файл; ключ не выводился в команды и логи.

- Сборка: `mvn -o -Dmaven.repo.local=/tmp/m2repo clean package` →
  `BUILD SUCCESS`, `Tests run: 175, Failures: 0, Errors: 0`.
- Запуск: `GET http://localhost:8096/api/health` → `mcpState=READY`, 5 MCP
  tools, scheduler started.
- MCP-протокол напрямую (curl, без клиента приложения): `initialize` →
  protocol `2025-11-25` и `Mcp-Session-Id`, `notifications/initialized` → `202`,
  `tools/list` → 5 инструментов, `tools/call get_periodic_data` → снимок
  `mock-sensor-station-7`, `tools/call` с неверным `at` → `isError=true`,
  `INVALID_ARGUMENTS`.
- Живой автономный сценарий: задача создана из человеческого текста
  (`FIXED_RATE` 8 c, отчёт `0 * * * * *`), `run-now` и MCP из UI не вызывались.
  Получено 7 scheduled-запусков; в каждом `toolTrace` модель сама выбрала
  `mcp__scheduler__get_periodic_data`, снимки разных минутных окон накапливаются.
- LLM-отчёт по cron: `runCount=6`, `runIds` содержит все 6 запусков периода
  (не последний), в тексте отчёта перечислены все; следующий отчёт включил
  2 запуска следующего периода.
- `pause`: после паузы новые запуски не стартовали (in-flight завершился),
  `nextRunAt=null`; `resume` → новый scheduled-запуск.
- Restart persistence: graceful shutdown, после рестарта сохранены `tasks.json`,
  15 `runs` и 2 `summaries`, `nextRunAt` пересчитан, новый scheduled-запуск
  выполнился без действий пользователя.
- No-overlap: второй `run-now` во время выполнения первого вернул
  `409 CONFLICT`.
- Failed run: изолированный инстанс с невалидным `DEEPSEEK_MODEL` сохранил
  `RunRecord` `status=ERROR` через MCP `save_run_result`; `errorCount=1`,
  `lastError` содержит HTTP 400, `toolTrace=[]`.
- UI headless (Playwright + Chromium): страница 200, панель «Планировщик»
  открывается, видны задача, запуски с `runId`/`toolTrace`, накопление, отчёт
  «учтены все N запусков периода», tools/list LOCAL+MCP; ошибок консоли и
  failed requests нет.
- После проверки тестовая задача удалена, её `runs`/`summaries` и `tasks.json`
  очищены; активных тестовых расписаний не осталось.

## Ограничения и решения

- `run-now` — только ручной тестовый сценарий; основной путь — фоновое расписание.
- Если MCP-сервер недоступен, запуск помечается ERROR, но сохранить его через MCP
  нельзя; это отражается в `lastError` задачи. При штатном MCP каждый запуск и
  ошибка сохраняются.
- Секреты в model request и telemetry MCP маскируются `SecretRedactor`.
- Root README и frontend других дней не изменяются; изменения только внутри
  `day18_scheduler_mcp/`, коммиты не создаются.

## Day 18: inherited base

Память (рабочая/долговременная/факты и policy), профили, инварианты и guard,
Task State Machine, сессии/ветвление, model request log и UI-каркас унаследованы
от Дня 17 и остаются рабочими. Отличие продукта: CRM mock API заменён на
mock-источник данных планировщика, а MCP-сервер предоставляет инструменты
получения данных, сохранения запусков и чтения накопленного периода.

## Видео

[Демонстрация Day 18](demo18.mp4)
