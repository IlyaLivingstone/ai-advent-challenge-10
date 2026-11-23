# День 16. Подключение MCP

Spring Boot-модуль поверх Дня 15: память, профили, инварианты/guard, Task State Machine,
сессии, ветвление и UI-каркас сохранены. Добавлен настоящий MCP-клиент на официальном
Java SDK (`io.modelcontextprotocol.sdk:mcp`): при старте приложение открывает MCP-сессию,
вызывает `tools/list`, проверяет схемы, регистрирует инструменты в общем `ToolRegistry`
с namespace `mcp__<server>__<tool>` и даёт модели одновременно локальные и MCP-инструменты.

Сервис: `http://localhost:8094/` (порт 8094, модуль независим от остальных дней).

## Что происходит при старте

1. `McpClientService` читает `app.mcp.*` и поднимает транспорт:
   - `stdio` — команда + args + env (по умолчанию `npx -y @modelcontextprotocol/server-filesystem <demo-dir>`);
   - `http` — Streamable HTTP по `app.mcp.url`;
   - `sse` — HTTP+SSE по `app.mcp.url`.
2. Выполняется MCP `initialize` с таймаутом `initialization-timeout`.
3. Вызывается `tools/list` (с пагинацией по `nextCursor`).
4. Каждая схема проверяется: `type=object`, `properties` — объект, `required` — массив
   известных полей. Некорректные инструменты не попадают в модель и видны в
   `rejectedTools` со причиной.
5. Инструменты получают имя `mcp__<server>__<tool>` (недопустимые символы заменяются
   на `_`, длина ≤ 64 символов) и регистрируются в `ToolRegistry` рядом с локальными
   `current_time`, `calculate`, `convert_currency` и task-инструментами.

Недоступность MCP-сервера не роняет приложение: состояние `FAILED`, локальные инструменты
продолжают работать, ошибка видна в `/api/mcp/status`. Включите `MCP_FAIL_FAST=true`,
если падение при старте нужно.

## Смешанный tool loop

`AgentService` отправляет модели один общий `tools[]` из локальных и MCP-схем. Когда
модель выбирает MCP-инструмент:

1. backend вызывает `McpSyncClient.callTool(remoteName, arguments)` — реальный вызов,
   результат не имитируется;
2. текст/структурированный результат возвращается в модель как `role=tool`;
3. при `isError=true` модель получает текст ошибки, а UI — `tool_result ok=false`;
4. транспортная ошибка вызывает одно переподключение (`reconnect-attempts`), затем
   возвращает ошибку в модель.

В UI видны `tool_call` / `tool_result` с пометкой `source=mcp` и фактическим результатом.

## Фактическое тело запроса к модели

Перед каждой отправкой `AgentService` сохраняет тело запроса в `ModelRequestLog`:

- в памяти хранятся последние `app.model-log.max-entries` запросов;
- в SSE-событии `llm_request` уходит полное тело: `model`, `messages`, `tools[]`
  (схемы локальных и MCP-инструментов), параметры;
- те же redacted-строки дописываются в `data/logs/model-requests.jsonl`
  (`app.model-log.enabled=false` отключает хранение и файл, но тело всё равно
  уходит в SSE-событие для UI);
- `SecretRedactor` маскирует `api_key`, `authorization`, `token`, `secret`, `password`,
  значения `sk-...`, `Bearer ...`, `key=value`, учётные данные в URL. Обычный текст
  сообщений и JSON-схемы инструментов не меняются.

UI: панель **MCP** → «Фактическое тело запроса к модели (redacted)» и API-трассы прямо
в чате. API: `GET /api/model-requests?sessionId=...`, `GET /api/model-requests/{id}`,
`GET /api/model-requests/latest`.

## API

| Метод | Путь | Назначение |
|---|---|---|
| `GET` | `/api/health` | статус сервиса + `mcpState` + число MCP-инструментов |
| `GET` | `/api/mcp/status` | состояние, serverInfo, tools/list, rejectedTools, счётчики, таймауты |
| `GET` | `/api/mcp/tools` | плоский список зарегистрированных MCP-инструментов |
| `POST` | `/api/mcp/reconnect` | ручное переподключение (в т.ч. после shutdown) |
| `POST` | `/api/mcp/shutdown` | закрыть MCP-сессию, убрать MCP-инструменты из модели |
| `POST` | `/api/mcp/call` | диагностический вызов `{"tool":"mcp__filesystem__read_text_file","arguments":{...}}` |
| `GET` | `/api/model-requests` | список сохранённых тел запросов (метаданные) |
| `GET` | `/api/model-requests/{id}` | полное redacted-тело запроса |

## Конфигурация MCP

```yaml
app:
  mcp:
    enabled: true                 # MCP_ENABLED
    auto-connect: true            # MCP_AUTO_CONNECT, при false — только /api/mcp/reconnect
    server-name: filesystem       # входит в namespace mcp__<server>__<tool>
    transport: stdio              # stdio | http | sse
    command: npx                  # MCP_COMMAND
    args:                         # MCP_FS_DIR — отдельный демо-каталог
      - "-y"
      - "@modelcontextprotocol/server-filesystem"
      - "${MCP_FS_DIR:${user.dir}/data/mcp-demo}"
    env:
      npm_config_cache: "${MCP_NPM_CACHE:${user.dir}/data/npm-cache}"
    url: ""                       # MCP_URL для http/sse
    headers: {}                   # доп. заголовки HTTP/SSE, например Authorization
    prepare-directory: ${MCP_FS_DIR:${user.dir}/data/mcp-demo}  # создаётся для демо
    seed-files: true              # положить readme.txt/notes.txt, если их нет
    request-timeout: 45s
    initialization-timeout: 60s
    reconnect-attempts: 2
    reconnect-delay: 3s
    shutdown-timeout: 5s
    max-tools: 200
    fail-fast: false
```

Любой другой MCP-сервер подключается заменой `command/args/env` (stdio) или
`transport/url` (http). Для демо используется отдельный каталог `data/mcp-demo`:
он создаётся при запуске вместе с `readme.txt`/`notes.txt` (в git не попадает).
Для чужого сервера поставьте `prepare-directory: ""` или `seed-files: false`.

### Запуск MCP-сервера

Демо использует публичный npm-пакет `@modelcontextprotocol/server-filesystem`
(в проверке — `secure-filesystem-server` 2.4.0, MCP protocol 2025-11-25). Приложение
запускает его само как дочерний процесс по stdio:

```bash
npx -y @modelcontextprotocol/server-filesystem "$PWD/data/mcp-demo"
```

Вручную ту же команду можно запустить для диагностики: сервер печатает
`Secure MCP Filesystem Server running on stdio` и общается с клиентом JSON-RPC
через stdin/stdout. Требования и детали:

- Node.js 18+ и `npx` (проверено на Node.js 25.8.1); при первом запуске нужен
  доступ к npm-реестру, дальше пакет берётся из кэша;
- кэш npx вынесен в `data/npm-cache` через `npm_config_cache`, чтобы не зависеть
  от прав на `~/.npm`;
- разрешённые каталоги задаются аргументами сервера и фиксируются на старте:
  MCP Roots клиент не использует, поэтому смена каталога — это перезапуск/reconnect
  с новыми `args` (в stderr сервера видно `Client does not support MCP Roots`);
- при недоступном сервере приложение не падает: `mcpState=FAILED`, MCP-инструментов
  в модели нет, локальные инструменты Day 6 продолжают работать.

## Запуск

Нужны Java 21+, Maven и Node.js (для MCP-сервера).

```bash
export DEEPSEEK_API_KEY="..."
mvn clean package
java -jar target/day16-mcp-0.0.1-SNAPSHOT.jar
```

В окружении без записи в `~/.m2` сборка проверялась так:
`mvn -Dmaven.repo.local=/tmp/m2repo clean package`; проект от этого пути не зависит.

UI: `http://localhost:8094/`. Демо-каталог `data/mcp-demo` и файлы
`readme.txt`/`notes.txt` создаются автоматически.

Демо-сценарий в панели **MCP** → «Сценарий Day 16: MCP + локальные инструменты»
проходит реальный Task FSM: сначала запрашивает план (`planning`, `planApproved=false`),
затем отправляет явное пользовательское утверждение, модель переводит задачу
`planning→execution` инструментом `task_transition`, и только после этого вызывает
MCP-инструменты и `calculate`. Финальный ответ сценарий сверяет с фактическими
`tool_result`, а не с текстом плана. В логе запроса видно оба набора схем; в чате —
реальные `tool_call`/`tool_result`.

Без ключа модели MCP-слой можно проверить диагностическим вызовом:

```bash
curl -s localhost:8094/api/mcp/status | jq '.state, .tools[].name'
curl -s -X POST localhost:8094/api/mcp/call \
  -H 'Content-Type: application/json' \
  -d '{"tool":"mcp__filesystem__list_directory","arguments":{"path":"'$PWD'/data/mcp-demo"}}'
```

## Тесты

```bash
mvn test
```

Покрыто:

- `McpSchemaMapperTest` — маппинг `tools/list` → схемы модели, namespace, санитизация,
  лимит длины/количества, отказ при некорректной схеме и `required`;
- `McpClientServiceTest` — реальный успешный вызов, `isError=true`, недоступный сервер,
  reconnect после транспортной ошибки, shutdown, disabled;
- `MixedToolsTest` — локальные и MCP-схемы одновременно, единая точка execute;
- `ModelRequestLogTest` — захват фактического тела, redaction ключей и значений,
  файловый JSONL, лимит истории;
- `McpControllerTest` — `/api/health`, `/api/mcp/status`, `/api/mcp/tools`,
  `/api/mcp/shutdown`, `/api/model-requests`;
- `McpUnavailableStartupTest` — Spring Boot стартует с недоступным MCP-сервером,
  MCP-инструментов нет, локальные Day 6 остаются.

Контекстные тесты не поднимают внешний MCP-процесс: surefire выставляет
`app.mcp.auto-connect=false`; MCP-логика проверяется с подменённой `McpSession`.

## Независимая проверка (2026-11-23, включая повторную после ремонта UI)

Проверено на живом MCP-сервере (реальный процесс `npx @modelcontextprotocol/server-filesystem`)
и реальной модели DeepSeek `deepseek-flash` — не на SSE-заглушке. Ключ брался из
локального хранилища окружения и в README/логи не попадает. Ниже — результаты
повторного прогона после исправления UI-сценария (утверждение плана, проверки по
`tool_result`, честный статус провала).

Сборка и тесты:

- `mvn -Dmaven.repo.local=/tmp/m2repo clean package` — BUILD SUCCESS, `Tests run: 140,
  Failures: 0, Errors: 0, Skipped: 0`, Java 21.0.11, Spring Boot 4.1.2, MCP SDK 2.2.0.

Живой MCP:

- при старте: `initialize` → `tools/list` 16/16, server `secure-filesystem-server` 2.4.0,
  protocol `2025-11-25`, `rejectedTools=[]`;
- `/api/health` → `mcpState=READY, mcpTools=16`; `/api/agent/meta` → 22 инструмента
  (LOCAL 6 + MCP 16); namespace `mcp__filesystem__<tool>`;
- `/api/mcp/call` `read_text_file` вернул фактический текст `readme.txt`
  («Привет из MCP-каталога Day 16!…»); путь вне `data/mcp-demo` → `isError=true`
  с текстом `Access denied - path outside allowed directories…`;
- `POST /api/mcp/shutdown` → `CLOSED`, в модели остаются 6 локальных инструментов,
  вызов MCP возвращает `ok=false`; `POST /api/mcp/reconnect` → снова `READY`, 16 инструментов.

Смешанный tool loop с реальной моделью (после утверждения плана):

- 6 раундов, 6 вызовов (2 MCP + 4 локальных): `task_transition` → MCP
  `list_allowed_directories` → локальный `calculate 2+2` → MCP `read_text_file` →
  2 × `task_transition`; 7 model requests, финальный ответ содержит фактическое
  содержимое `readme.txt` и `2+2 = 4`;
- фактическое тело запроса: 22 схемы (LOCAL 6 · MCP 16), в `messages` есть `role=tool`
  с результатами и локального `calculate`, и `mcp__filesystem__*`; `redacted=true`;
- ошибка MCP: `isError=true` с точным текстом ушла в модель, модель процитировала ошибку,
  соединение осталось `READY`, `transportFailures=0`;
- маскирование: сообщение с `api_key=sk-…` и `password=…` в `/api/model-requests` и
  `data/logs/model-requests.jsonl` сохранено с `***REDACTED***`, исходных значений в логе нет.

UI в headless Chromium 151 (реальная модель, не заглушка):

- панель **MCP**: `READY`, 22 инструмента (LOCAL 6 + MCP 16) с source-бейджами и фильтром,
  server/transport/protocol, live-трасса и redacted-тело запроса из `/api/model-requests`;
- основной сценарий — «Сценарий завершён: все 16 проверок пройдены» (**16/16**):
  `planning` без утверждения → `planApproved=true` → `planning→execution` через
  `task_transition` → MCP `list_allowed_directories`/`read_text_file` + `calculate 2+2`;
  6 `tool_call` (2 MCP + 4 локальных), 7 model requests, 6 сообщений `role=tool`,
  тело запроса 22 схемы / 25 696 B, финальный ответ содержит фактический фрагмент
  `readme.txt` и результат `4`;
- негативный сценарий — «Сценарий завершён: все 12 проверок пройдены» (**12/12**):
  реальный `isError=true` «Access denied…» ушёл в модель сообщением `role=tool`,
  модель процитировала ошибку, `toolErrors` 1→2, соединение `READY`, `transportFailures=0`;
- экземпляр с недоступным MCP-сервером (`MCP_COMMAND=/nonexistent…`): `FAILED`,
  в модели только 6 локальных инструментов, панель объясняет недоступность,
  сценарий пишет «Сценарий не пройден: провалено 3 из 3» без успешного итога;
- после `POST /api/mcp/shutdown` (CLOSED) сценарий так же честно сообщает
  «Сценарий не пройден: провалено 3 из 3» и «MCP недоступен…», после reconnect — READY/16;
- JS-ошибок в headless-прогонах нет.

### Проверки результата опираются на tool_result

Сценарий не ищет в ответе слова `readme`/`4`/`ошибка`: основной ответ должен содержать
≥18-символьный фрагмент фактического текста из MCP `tool_result` и число из фактического
`calculate`, негативный — фрагмент фактического `isError` при наличии `tool_result ok=false`.
Проверено отдельно в браузере: текст плана не проходит `mcpContainsFragment(plan, actualReadme, 18)`
→ `false`; `mcpHasReadAndCalc` с пустой трассой → `false`, с реальными результатами
read+calc → `true`. Поэтому провал tool-loop больше не маскируется совпадением слов.

## Ограничения

- Один MCP-сервер на экземпляр приложения (namespace и конфиг рассчитаны на один сервер).
- Демо использует `@modelcontextprotocol/server-filesystem`; каталог ограничен
  параметром запуска сервера, запись файлов не требуется.
- Для `npx` нужен Node.js и доступ к npm-реестру; кэш npx вынесен в `data/npm-cache`,
  чтобы не зависеть от прав на `~/.npm`. Без сети и без кэша MCP-сервер не поднимется —
  сервис останется на локальных инструментах (`mcpState=FAILED`).
- MCP Roots не используются: разрешённые каталоги фиксируются аргументами сервера.
- Ответы модели требуют `DEEPSEEK_API_KEY`; без ключа проверяются только MCP-API,
  tools/list, тело запроса недоступно (запрос к модели не отправляется).

## Видео

[Демонстрация Day 16](demo16.mp4)
