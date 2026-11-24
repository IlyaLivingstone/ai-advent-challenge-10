# День 17. Первый инструмент MCP: собственный MCP-сервер вокруг mock API

Независимый Spring Boot-модуль `day17_mcp_server` (Java 21, Spring Boot 4.1.2, порт **8095**).
Поверх Дня 15/16 сохранены память, профили, инварианты/guard, Task State Machine, сессии,
ветвление и UI-каркас. Добавлены:

- собственный **mock CRM API** с детерминированными данными и REST endpoints;
- настоящий **MCP-сервер** на официальном Java SDK `io.modelcontextprotocol.sdk:mcp` 2.2.0
  (Streamable HTTP на отдельном endpoint `/mcp`) с 5 инструментами, описаниями и JSON-схемами;
- MCP-инструменты реально вызывают REST mock API внутри `execute` и возвращают
  результат или ошибку по протоколу MCP (`CallToolResult.isError`);
- настоящий **MCP-клиент** к собственному серверу: `initialize` → `tools/list` →
  регистрация namespace `mcp__crm__*` → передача схем в model request → tool-loop →
  MCP `tools/call` → результат в модель;
- диагностический API `/api/mcp-server/status|tools|call` и диагностический вызов
  **через MCP-клиент**, без прямого обхода протокола;
- health, redacted-лог model request, журнал tool-вызовов с маскированием секретов.

Локальные инструменты Day 6 (`current_time`, `calculate`, `convert_currency`,
`task_pause`, `task_resume`, `task_transition`) сохранены. Модель видит одновременно
6 локальных и 5 MCP-инструментов.

Сервис: `http://localhost:8095/`.

## Архитектура

```text
Браузер / UI
   │  /api/agent/chat (SSE), /api/mcp-server/*, /api/crm/*
   ▼
Spring Boot day17_mcp_server (порт 8095)
   ├── AgentService ──► AgentLlmClient (DeepSeek)
   │      │  tools[] = 6 LOCAL + 5 mcp__crm__*
   │      └── ToolRegistry ──► McpClientService ──► MCP client (SDK 2.2.0)
   │                                   │  Streamable HTTP
   │                                   ▼
   │                            /mcp  MCP-сервер (SDK 2.2.0)
   │                                   │  execute инструмента
   │                                   ▼
   │                            HttpCrmApiClient ──► REST /api/crm/** (HTTP)
   ├── CrmController / CrmService   (детерминированный mock CRM API)
   └── UI: панель MCP + панель собственного MCP-сервера
```

MCP-сервер и REST mock API живут в том же приложении, но вызовы идут по-настоящему:
модель → backend → MCP-клиент → HTTP `/mcp` → MCP-сервер → HTTP `/api/crm/**`.
Прямого вызова `CrmService` из MCP-инструмента нет.

## Mock CRM API

Данные создаются при старте и детерминированы: 5 клиентов (`C-1001`…`C-1005`) и
6 тикетов (`T-2001`…`T-2006`). Создание тикета — единственная изменяемая операция;
её id и время тоже детерминированы (`T-2007`, `2026-11-24T12:00:00Z`).

| Метод | Путь | Назначение |
|---|---|---|
| `GET` | `/api/crm/summary` | сводка клиентов и тикетов по статусам |
| `GET` | `/api/crm/customers` | все клиенты; `?status=active\|trial\|paused\|churned` |
| `GET` | `/api/crm/customers/{id}` | клиент по id, число открытых тикетов |
| `GET` | `/api/crm/customers/{id}/tickets` | тикеты клиента в стабильном порядке |
| `POST` | `/api/crm/tickets` | создание тикета `{customerId, subject, priority}` |

Ошибки API — JSON с `error` и `code`: неизвестный клиент → `404 CUSTOMER_NOT_FOUND`,
некорректный статус/поля → `400 INVALID_ARGUMENT`.

```bash
curl -s 'localhost:8095/api/crm/customers?status=active'
curl -s localhost:8095/api/crm/customers/C-1001/tickets
```

Клиенты: `ООО «Ромашка»` (C-1001, active, pro), `ИП Соколов` (C-1002, trial),
`ООО «Вектор»` (C-1003, active, enterprise), `Кофейня «Зерно»` (C-1004, paused),
`ООО «Закат»` (C-1005, churned).

## MCP-сервер

**Транспорт: Streamable HTTP** на отдельном servlet endpoint `/mcp` в этом же приложении.
Причина выбора: это рекомендуемый транспорт современного MCP, он не требует дочернего
процесса/Node.js, работает поверх того же порта 8095 и позволяет проверить протокол
обычным HTTP-клиентом. stdio/SSE-транспорты остаются доступны MCP-клиенту через
конфигурацию `app.mcp.transport`/`app.mcp.url` для внешних серверов.

- SDK: `io.modelcontextprotocol.sdk:mcp:2.2.0` (`mcp-core` + Jackson-3 mapper);
- сервер: `McpServer.sync(transportProvider)` + `HttpServletStreamableServerTransportProvider`;
- servlet регистрируется отдельно от `DispatcherServlet` (`ServletRegistrationBean`,
  endpoint `/mcp`), поэтому MCP JSON-RPC не смешивается с REST и UI;
- `initialize` отдаёт protocol `2025-11-25` (поддерживаются также `2025-03-26`,
  `2025-06-18`), serverInfo `crm-mock-server 1.0.0`; capability `tools`;
- закрытие сервера и транспорта — до graceful shutdown веб-сервера
  (`McpShutdownCoordinator`), иначе активная MCP-сессия держит Tomcat-запрос.

### Инструменты

| Инструмент | Required | Что делает |
|---|---|---|
| `get_customer` | `customerId` | `GET /api/crm/customers/{id}`, возвращает компанию, контакт, тариф, открытые тикеты |
| `list_customers` | — | `GET /api/crm/customers` с необязательным `status` |
| `get_customer_tickets` | `customerId` | `GET /api/crm/customers/{id}/tickets` |
| `create_ticket` | `customerId`, `subject` | `POST /api/crm/tickets`; `priority` = low/normal/high |
| `crm_summary` | — | `GET /api/crm/summary` |

У каждого инструмента есть `title`, `description` и JSON-схема `inputSchema`
(`type=object`, `properties`, `required`, enum для статусов/приоритетов). Схемы
проверяются MCP-клиентом при `tools/list` (структура, required) и SDK при вызове
(JSON-schema validation обязательных аргументов).

Внутри `execute` инструмент вызывает `CrmApiClient` (реализация — Spring `RestClient`,
реальный HTTP-запрос к `/api/crm/**`). Маппинг ошибок:

- ошибка предметной области/HTTP mock API → `isError=true`, текст:
  `Ошибка mock CRM API в getCustomer (HTTP 404): Клиент C-9999 не найден в mock CRM API`,
  `structuredContent = {error, code}`;
- отсутствующий обязательный аргумент → MCP-ошибка JSON-schema validation SDK с именем поля;
- пустой обязательный аргумент (например `customerId=""`) → `isError=true`,
  `structuredContent.code=INVALID_ARGUMENTS`;
- значение вне enum (`status`, `priority`) отклоняется JSON-схемой SDK ещё до `execute`;
- семантическая ошибка mock API (например `subject` короче 3 символов) → HTTP 400,
  `isError=true`, `structuredContent.code=INVALID_ARGUMENT`;
- сеть/таймаут mock API → `isError=true`, `code=CRM_UNAVAILABLE`.

Каждый вызов пишется в `McpServerTelemetry`: счётчики по инструментам, последняя ошибка,
ring-buffer последних 50 вызовов. Аргументы и превью результата проходят через
`SecretRedactor` (`api_key`, `token`, `password`, `sk-…`, `Bearer …` маскируются).

## MCP-клиент и смешанный tool loop

`McpClientService` при старте (или по `/api/mcp/reconnect`) открывает настоящую MCP-сессию
официальным клиентом SDK:

1. транспорт `HttpClientStreamableHttpTransport` на `http://127.0.0.1:<фактический порт>/mcp`;
2. `initialize` (clientInfo `day17-mcp-client 1.0.0`);
3. `tools/list` с пагинацией, проверка схем, регистрация инструментов
   `mcp__crm__<tool>` в общем `ToolRegistry`;
4. те же схемы уходят модели в общем `tools[]` вместе с локальными Day 6.

Когда модель выбирает `mcp__crm__get_customer`:

1. backend вызывает `McpSyncClient.callTool("get_customer", arguments)`;
2. MCP-сервер выполняет инструмент и настоящий REST-запрос к mock CRM API;
3. текст/структурированный результат возвращается в модель сообщением `role=tool`;
4. при `isError=true` модель получает фактический текст ошибки, а UI — `tool_result ok=false`;
5. транспортная ошибка вызывает одно переподключение (`reconnect-attempts`).

URL собственного сервера вычисляется из фактического порта (`local.server.port`), поэтому
схема работает и при `server.port=0` в тестах. `MCP_URL`/`app.mcp.url` переопределяет
адрес и позволяет подключить внешний MCP-сервер.

## API

| Метод | Путь | Назначение |
|---|---|---|
| `GET` | `/api/health` | service, mcpState, mcpTools, собственный MCP-сервер (name/endpoint/tools/protocols), CRM-сводка |
| `GET` | `/api/mcp-server/status` | сервер, зарегистрированные инструменты, состояние MCP-клиента, telemetry, CRM, endpoints |
| `GET` | `/api/mcp-server/tools` | инструменты сервера + их `inputSchema`/`required`; `clientTools` из реального `tools/list` |
| `POST` | `/api/mcp-server/call` | `{"tool":"get_customer","arguments":{...}}` — вызов через MCP-клиент; без сессии → 503 |
| `GET` | `/api/mcp/status` | состояние MCP-клиента: READY/FAILED/CLOSED, serverInfo, tools, rejectedTools, счётчики |
| `POST` | `/api/mcp/reconnect` | переподключение MCP-клиента |
| `POST` | `/api/mcp/shutdown` | закрыть MCP-сессию и убрать MCP-инструменты из модели |
| `POST` | `/api/mcp/call` | низкоуровневый диагностический вызов по namespaced-имени |
| `GET` | `/api/model-requests` | список redacted-тел запросов к модели |
| `GET` | `/api/model-requests/{id}` | полное redacted-тело запроса (tools LOCAL+MCP, messages) |
| `GET` | `/api/crm/**` | mock CRM API |

`/api/mcp-server/call` принимает как короткое имя (`get_customer`), так и namespaced
(`mcp__crm__get_customer`). В ответе есть `via="mcp-client"`, `tool`, `transport`,
`server`, а также `ok`, `isError`, `result`, `structuredContent` и `mcp`.

## Конфигурация

```yaml
server:
  port: 8095
app:
  crm:
    base-url: ""                 # CRM_BASE_URL; пусто — этот же процесс
  mcp-server:
    name: crm-mock-server        # MCP_SERVER_INFO_NAME
    version: 1.0.0               # MCP_SERVER_INFO_VERSION
    endpoint: /mcp               # MCP_SERVER_ENDPOINT
    instructions: "..."          # текст initialize.instructions
  mcp:                           # MCP-клиент
    enabled: true                # MCP_ENABLED
    auto-connect: true           # MCP_AUTO_CONNECT
    server-name: crm             # namespace mcp__<server>__<tool>
    transport: http              # stdio | http | sse
    url: ""                      # MCP_URL; пусто/self — собственный /mcp
    request-timeout: 20s
    initialization-timeout: 20s
    reconnect-attempts: 2
    reconnect-delay: 1s
    shutdown-timeout: 5s
    max-tools: 200
    fail-fast: false             # true — недоступный MCP валит приложение
```

## UI

`http://localhost:8095/` → кнопка **MCP Server**. В панели:

- состояние MCP-клиента, server/transport/protocol, `tools/list`, отклонённые схемы;
- блок **«Собственный MCP-сервер: mock CRM API»**: serverInfo, protocol versions,
  endpoint/URL, 5 инструментов со схемами и `required`, telemetry MCP-сервера;
- диагностическая форма: выбрать инструмент, передать JSON-аргументы и вызвать
  **через MCP-клиент** (не напрямую в сервис);
- live-трасса `tool_call`/`tool_result` с пометкой `source=mcp|local`;
- фактическое redacted-тело запроса к модели (`tools[]` LOCAL+MCP, `role=tool`).

Сценарий **«Сценарий Day 17: собственный MCP-сервер CRM»** проходит реальный FSM:
`planning` без утверждения → явное утверждение пользователя → `planning→execution`
через `task_transition` → MCP `get_customer C-1001` + `get_customer_tickets C-1001` +
локальный `calculate 2+2` → проверка фактических `tool_result`, тела запроса и
telemetry сервера. Негативная проверка использует несуществующего клиента `C-9999`:
mock API возвращает HTTP 404, MCP — `isError=true`, модель должна показать фактический
текст ошибки, а не выдумать данные.

## Запуск

Нужны Java 21+ и Maven (Node.js не требуется: MCP-сервер свой, на Java).

```bash
cd day17_mcp_server
export DEEPSEEK_API_KEY="..."     # только для ответов модели
mvn clean package
java -jar target/day17-mcp-server-0.0.1-SNAPSHOT.jar
```

В окружении без записи в `~/.m2` использовался локальный репозиторий:
`mvn -Dmaven.repo.local=/tmp/m2repo clean package`.

Порядок старта: Tomcat → servlet `/mcp` → MCP-клиент `initialize`/`tools/list` →
`READY`, 5 MCP-инструментов в модели. Если MCP-сервер/URL недоступен, приложение
не падает: `FAILED`, локальные инструменты Day 6 продолжают работать,
`/api/mcp-server/status` показывает причину.

## Тесты

```bash
mvn test
```

Покрыто:

- `CrmServiceTest` — детерминированные клиенты/тикеты, фильтры, 404, валидация,
  создание тикета и сводка;
- `CrmControllerTest` — REST mock API: 200/201, 404 `CUSTOMER_NOT_FOUND`,
  400 `INVALID_ARGUMENT`;
- `CrmMcpToolsTest` — описания и JSON-схемы 5 инструментов, `required`, execute
  с вызовом mock API, отсутствующий/пустой аргумент, проброс `CrmNotFoundException`
  и `CrmApiException` как `isError`, маскирование аргументов в telemetry;
- `McpSelfServerIntegrationTest` (RANDOM_PORT) — реальный MCP-клиент SDK к
  собственному `/mcp`: initialize, tools/list 5/5, call `get_customer`/`get_customer_tickets`,
  ошибка 404 из REST API через MCP, отсутствующий required, `create_ticket` → тикет
  виден в REST, raw JSON-RPC `initialize` на `/mcp`, `/api/mcp-server/call` через
  MCP-клиент, смешанное тело запроса (11 tools) и redaction;
- `McpServerApiTest` — `/api/mcp-server/status|tools|call` без сессии (503 вместо обхода),
  health, 5 инструментов и схемы;
- `McpUnavailableStartupTest` — недоступный `MCP_URL`: клиент `FAILED`, MCP-инструментов
  нет, локальные 6 остаются, собственный MCP-сервер жив и показывает 5 инструментов;
- `McpClientServiceTest` — реальный callTool, `isError`, reconnect после транспортной
  ошибки, shutdown, disabled;
- `McpSchemaMapperTest`, `MixedToolsTest` — namespace `mcp__<server>__<tool>`, объединение
  LOCAL+MCP в одном `tools[]`, единая точка execute;
- `ModelRequestLogTest` — redaction ключей/значений, JSONL, лимит истории.

Прогон в этом окружении:

```text
mvn -o -Dmaven.repo.local=/tmp/m2repo clean package
Tests run: 176, Failures: 0, Errors: 0, Skipped: 0
BUILD SUCCESS (Java 21.0.11, Spring Boot 4.1.2, MCP SDK 2.2.0)
```

## Независимая проверка (2026-11-24)

Сборка и тесты:

```text
mvn -o -Dmaven.repo.local=/tmp/m2repo clean package
Tests run: 176, Failures: 0, Errors: 0, Skipped: 0
BUILD SUCCESS (Java 21.0.11, Spring Boot 4.1.2, MCP SDK 2.2.0)
```

Живой запуск на порту 8095 (`java -jar target/day17-mcp-server-0.0.1-SNAPSHOT.jar`) и
независимые проверки:

- **сырой MCP-протокол** (отдельный HTTP-клиент, без вызова сервиса напрямую):
  `initialize` → `200`, `Mcp-Session-Id`, `serverInfo=crm-mock-server 1.0.0`,
  protocol `2025-11-25`; `notifications/initialized` → `202`; `tools/list` → 5
  инструментов с непустыми `description` и `inputSchema` (`type=object`, `required`,
  enum); `tools/call` → 30/30 проверок;
- **возврат mock API данных**: `tools/call get_customer C-1001` вернул
  `ООО «Ромашка»`, контакт `Анна Петрова`, `openTickets=1` — значения совпали с
  ответом `GET /api/crm/customers/C-1001`; собственный MCP-сервер зафиксировал вызов
  в telemetry (`calls +1`); `create_ticket` создал тикет, видимый в REST mock API;
- **ошибки**: `get_customer C-9999` → `isError=true`,
  `Ошибка mock CRM API в getCustomer (HTTP 404): Клиент C-9999 не найден...`,
  `structuredContent.code=CUSTOMER_NOT_FOUND`; отсутствующий `customerId` → ошибка
  JSON-schema validation SDK; `status=bogus` → отклонение enum в `inputSchema`;
  `subject="ab"` → `isError=true`, `code=INVALID_ARGUMENT`; пустой `customerId` →
  `code=INVALID_ARGUMENTS`; соединение MCP осталось `READY`;
- **диагностический API**: `/api/mcp-server/call get_customer C-1001` → `ok=true`,
  `via=mcp-client`, данные `ООО «Ромашка»`; telemetry сервера увеличилась на 1, то есть
  вызов действительно прошёл через `/mcp`; после `POST /api/mcp/shutdown` тот же вызов
  вернул `503 MCP_UNAVAILABLE` (прямого обхода сервиса нет), `POST /api/mcp/reconnect`
  восстановил `READY` и 5 MCP-инструментов;
- **смешанный tool loop**: в окружении нет `DEEPSEEK_API_KEY`, поэтому модель заменена
  детерминированной OpenAI-совместимой заглушкой (только для проверки, вне репозитория).
  Она выбирала инструменты по подсказке сценария, а финальный ответ собирала **только из
  фактических `role=tool` сообщений**. 21/21 проверок: FSM `planning` → явное
  утверждение → `planning→execution`; вызовы `mcp__crm__get_customer`,
  `mcp__crm__get_customer_tickets` (source=mcp) и локального `calculate` (source=local);
  в модель ушли 11 схем (LOCAL 6 + MCP 5); финальный ответ содержит `ООО «Ромашка»`,
  `T-2001` и `4`; негативный прогон `C-9999` вернул `isError=true`, текст `HTTP 404`
  ушёл в модель, ответ не выдумал данные клиента;
- **redaction**: тело запроса к модели и JSONL-лог содержат `***REDACTED***` и не
  содержат `sk-…`, `token=…`, `password=…` из пользовательского сообщения; в теле
  сохранены все 11 tools и `role=tool` сообщения;
- **UI (headless Chromium, 18/18)**: страница `http://localhost:8095/day17/`, кнопка
  **MCP Server** открывает отдельную панель; клиент `READY`, `11 tools: LOCAL 6 · MCP 5`,
  собственный сервер `crm-mock-server` (`streamable-http`, `/mcp`, protocol versions,
  5 инструментов с описаниями, required и `inputSchema`); диагностический вызов
  `get_customer` → `ok=true`, via=mcp-client, фактический ответ mock API; основной
  сценарий **20/20**, негативный **14/14**, live-трасса содержит source=mcp и source=local,
  тело запроса redacted, JS-исключений и console errors нет; панели переключаются;
- **shutdown**: `SIGTERM` → graceful shutdown примерно за 1 с (MCP-клиент и сервер
  закрываются до остановки Tomcat).

Тестовые сессии, временные данные и логи этой проверки удалены; сервис оставлен
запущенным на `http://localhost:8095/`.

Что **не проверено**: ответы реальной модели DeepSeek — в окружении нет
`DEEPSEEK_API_KEY`; tool-loop проверен детерминированной заглушкой модели, реальными
MCP-вызовами и integration-тестами. DSH-web-пилот в этот этап не входит.

## Ограничения

- mock CRM API in-memory: после рестарта данные возвращаются к детерминированному seed;
- один MCP-клиент/один MCP-сервер на экземпляр приложения; namespace настраивается
  `app.mcp.server-name`;
- MCP-сервер и mock API считаются доверенными внутри процесса; аутентификация MCP
  endpoint не включена (демо-модуль);
- текст ошибок mock API и MCP-сервера на русском; секреты маскируются в model request
  логе и журнале tool-вызовов, но не в телах ответов UI-панели;
- без `DEEPSEEK_API_KEY` недоступны ответы модели; MCP-сервер, MCP-клиент, mock API
  и диагностические endpoints работают без ключа.

## Видео

[Демонстрация Day 17](demo17.mp4)
