# Day 20 — Оркестрация MCP на базе Day 19

Модуль `day20_orchestration_mcp` сделан как развитие **Day 19**: сохранены его интерфейс,
сессии, память, профили, инварианты, FSM, чат и MCP-композиция, а поверх них добавлена
оркестрация **трёх MCP-серверов**:

- собственный `projects` — Streamable HTTP `/mcp/projects`;
- собственный `crm` — Streamable HTTP `/mcp/crm`;
- **сторонний** `@modelcontextprotocol/server-filesystem` — stdio через `npx`.

Java 21, Spring Boot 4.1.2, официальный Java MCP SDK 2.2.0. Порт — **8098**.
UI: <http://127.0.0.1:8098/>, также <http://127.0.0.1:8098/day20/>.

## Что взято из Day 19

- общий каркас UI: сессии слева, чат в центре, рабочая панель справа;
- persistent-сессии, история, ветвление, сжатие контекста;
- память, профили, инварианты и FSM задачи;
- MCP-композиция Day 19 (`/mcp`, `search → summarize → saveToFile`) и её панель «Композиция»;
- настоящий DeepSeek tool-loop и redacted-лог запросов.

Day 20 добавляет к этому отдельный слой `orchestration`, не ломая существующий
MCP-клиент композиции.

## Архитектура

```text
Браузер / UI (static/day20)
       │ REST + SSE
       ▼
Spring Boot 8098
  ├─ AgentService (наследие Day 19: сессии, память, профиль, инварианты, FSM)
  │      └─ ToolRegistry
  │           ├─ локальные инструменты Day 6
  │           ├─ mcp__composition__*  (Day 19, /mcp)
  │           └─ mcp__projects__* / mcp__crm__* / mcp__filesystem__*  (Day 20)
  ├─ OrchestrationManager
  │      ├─ McpConnection(projects)    ── HTTP ──► /mcp/projects
  │      ├─ McpConnection(crm)         ── HTTP ──► /mcp/crm
  │      └─ McpConnection(filesystem)  ── stdio ─► npx @modelcontextprotocol/server-filesystem
  ├─ OrchestrationController
  │      └─ статус, tools/list, reconnect/shutdown, длинный сценарий
  └─ DiagnosticScenarioService
         └─ projects → crm → filesystem (write + read)
```

Ключевые инварианты:

1. Все три соединения имеют собственные state, lock, сессию, таймауты и транспорт.
2. Инструменты попадают в единый каталог для модели как `mcp__<server>__<remoteTool>`.
3. Вызов маршрутизируется по namespace в конкретное соединение; fallback на другой сервер запрещён.
4. Одинаковый `search` на `projects` и `crm` — штатная коллизия, разрешаемая именами
   `mcp__projects__search` и `mcp__crm__search`.
5. Ошибка или shutdown одного сервера снимает только его инструменты. Модель получает
   фактический `isError=true, unavailable=true`, данные не выдумываются.
6. При остановке приложения закрываются все MCP-клиенты и stdio-процесс.

## Три MCP-сервера

| Сервер | Тип | Транспорт | Инструменты |
|---|---|---|---|
| `projects` | собственный, Java MCP SDK | Streamable HTTP `/mcp/projects` | `search`, `get_project` (2) |
| `crm` | собственный, Java MCP SDK | Streamable HTTP `/mcp/crm` | `search`, `get_customer`, `get_customer_tickets`, `create_ticket` (4) |
| `filesystem` | сторонний npm-пакет | stdio `npx` | 16 инструментов пакета (`write_file`, `read_file`, `list_directory`, …) |

Итого **22** инструмента оркестрации. В каталоге модели к ним добавляются локальные
инструменты и три `mcp__composition__*` из Day 19.

Данные проектов и CRM детерминированы:

- проекты `P-1001…P-1005`, у каждого есть `customerId`;
- клиенты `C-2001…C-2005`, тикеты `T-3001…T-3006`.

Сторонний filesystem получает доступ только к
`data/orchestration/files`. Там лежат исходные карточки проектов и создаётся
`workspace-report.json`.

## Длинный сценарий

`POST /api/orchestration/scenario` — диагностический API с тем же маршрутом
(`{"mode":"normal"}` или `{"mode":"failure"}`). UI-кнопки запускают сценарий иначе:
отправляют промпт в чат, чтобы инструменты выбирал сам агент.

Normal проходит шесть зависимых шагов через настоящий MCP-клиент:

```text
mcp__projects__search
  → mcp__projects__get_project
  → mcp__crm__get_customer
  → mcp__crm__get_customer_tickets
  → mcp__filesystem__write_file
  → mcp__filesystem__read_file
```

Аргументы следующего шага берутся из фактического `structuredContent` предыдущего.
После `read_file` проверяются наличие файла, размер, sha256 и `verified=true`.

Failure-сценарий можно проверить двумя способами:

- из чата: кнопка `Тот же отчёт при недоступном crm` переводит crm в `FAILED`,
  не убирая его инструменты из каталога. Модель сама вызывает
  `mcp__crm__get_customer`, получает `unavailable` и сообщает фактическую ошибку;
  `projects` продолжает работать, отчёт не создаётся;
- через диагностический `POST /api/orchestration/scenario` с `mode=failure`:
  backend закрывает crm и выполняет детерминированные шаги.

Восстановление после любого варианта:

```bash
curl -s -X POST http://127.0.0.1:8098/api/orchestration/connections/crm/reconnect
```

## Устойчивость и lifecycle

Состояния каждого соединения независимы: `DISABLED`, `IDLE`, `CONNECTING`, `READY`,
`FAILED`, `CLOSED`. Подключение выполняется параллельно при старте. Недоступность
одного сервера не мешает остальным; `reconnect` и `shutdown` затрагивают только
указанный сервер. В интеграционном тесте проверено и поведение при выключенном
filesystem: сценарий честно останавливается на `filesystem:write_file:unavailable`.

При штатном SIGTERM `OrchestrationShutdownCoordinator` закрывает все три соединения
до остановки Tomcat. Живая проверка: stdio-процесс завершился с кодом 143, в логе
`Все MCP-соединения оркестрации закрыты` появилось до `graceful shutdown`,
порт освободился за ~1 с, осиротевших `npx/node` не осталось.

## UI

Стартовая страница открывает панель **«Оркестрация MCP»**:

- кнопка `Собрать отчёт по проекту` отправляет в основной чат естественный
  бизнес-промпт (только цель, без имён инструментов и порядка шагов), после чего
  модель сама выбирает инструменты и выполняет tool-loop;
- кнопка `Тот же отчёт при недоступном crm` переводит crm в `FAILED`, сохраняя
  его инструменты в каталоге, и отправляет тот же промпт в чат: агент сам
  выбирает `mcp__crm__get_customer`, получает фактический `unavailable` и
  останавливается; после проверки crm возвращается кнопкой Reconnect;
- три карточки соединений: endpoint/url/command, transport, toolCount, serverInfo,
  lastError и кнопки Reconnect/Shutdown;
- сводка READY/FAILED/CLOSED/tools/collisions;
- единый каталог namespaced-инструментов с JSON Schema и баннером коллизии `search`;
- в чате видны user prompt, каждый `tool_call`/`tool_result`, reasoning/API-шаги
  и финальный ответ модели; история сохраняется в текущей сессии;
- промпт сценария не проговаривает цель «длинный сценарий», не перечисляет
  namespaced-инструменты и не задаёт последовательность вызовов.

Слева сохранены сессии Day 19, в центре — основной чат. Кнопка **«Композиция»**
открывает унаследованную панель Day 19, **«MCP Server»** — диагностику MCP-клиента.
Сообщения и tool-calls агента отображаются в обычном чате.

Пример запроса в чат:

```text
Подготовь отчёт по проекту «Атлас CRM»: кто заказчик, его контактные данные
и текущие обращения. Сохрани отчёт в JSON-файл в рабочей папке и покажи,
что записал.
```

Имена MCP-инструментов и порядок шагов в пользовательском промпте не задаются:
маршрутизацию и выбор инструментов выполняет агент по фактическим данным.

Модель сама выбирает нужные namespaced-инструменты. Инструкция агенту отдельно
разрешает выполнять задачи Day 20 сразу, без перехода FSM в утверждение плана.

## Запуск

Требования: JDK 21+, Maven, Node.js/npx — для стороннего filesystem-сервера.

```bash
cd day20_orchestration_mcp
mvn -o -Dmaven.repo.local=../day18_scheduler_mcp/.m2repo test
mvn -o -Dmaven.repo.local=../day18_scheduler_mcp/.m2repo -DskipTests package
DEEPSEEK_API_KEY=... java -jar target/day20-mcp-orchestration-0.0.1-SNAPSHOT.jar
```

Без `DEEPSEEK_API_KEY` приложение и панель оркестрации работают, но чат с моделью
показывает честный отказ. Для реального tool-loop ключ передаётся только через
переменную окружения и не хранится в репозитории.

Если `npx` не может запуститься, задайте кэш:

```bash
ORCH_NPM_CACHE="$PWD/data/npm-cache" java -jar target/day20-mcp-orchestration-0.0.1-SNAPSHOT.jar
```

## REST API

| Метод | Путь | Назначение |
|---|---|---|
| `GET` | `/api/orchestration/status` | Три соединения, состояния, serverInfo, collisions, trace |
| `GET` | `/api/orchestration/tools` | Единый namespaced-каталог, схемы и collisions |
| `POST` | `/api/orchestration/connections/{server}/reconnect` | Переподключить только один сервер |
| `POST` | `/api/orchestration/connections/{server}/shutdown` | Закрыть только один сервер |
| `POST` | `/api/orchestration/connections/{server}/simulate-failure` | Перевести сервер в `FAILED`, сохранив каталог tools (диагностика отказа из чата) |
| `POST` | `/api/orchestration/scenario` | `{"mode":"normal"}` или `{"mode":"failure"}` |
| `GET` | `/api/agent/meta` | Инструменты модели, включая 22 orchestration tools |
| `POST` | `/api/agent/chat` | SSE-чат DeepSeek с tool-loop |
| `GET` | `/api/agent/sessions` | Сессии Day 19 |

Унаследованные API Day 19 (`/api/composition/*`, `/api/mcp/*`, `/api/mcp-server/*`,
память, профили, инварианты, FSM) сохранены.

## Конфигурация

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `DEEPSEEK_API_KEY` | — | ключ модели; без него работает диагностика и MCP |
| `DEEPSEEK_MODEL` | `deepseek-flash` | модель |
| `ORCH_AUTO_CONNECT` | `true` | подключить три сервера при старте |
| `ORCH_FILESYSTEM_ENABLED` | `true` | включить сторонний filesystem |
| `ORCH_FS_COMMAND` | `npx` | команда стороннего MCP-сервера |
| `ORCH_REPORT_DIR` | `data/orchestration/files` | разрешённый корень и каталог отчёта |
| `ORCH_NPM_CACHE` | `data/npm-cache` | кэш `npx` |
| `ORCH_RECONNECT_ATTEMPTS` | `2` | повторы подключения |
| `ORCH_INIT_TIMEOUT` | `30s` | таймаут initialize |
| `SERVER_PORT` | `8098` | порт приложения |

## Тесты

```bash
mvn -o -Dmaven.repo.local=../day18_scheduler_mcp/.m2repo test
```

Полный набор — **177 тестов**. Он включает 176 тестов, унаследованных от Day 19,
и интеграционный `OrchestrationIntegrationTest`, который поднимает приложение на
случайном порту и проверяет:

- `projects` и `crm` становятся READY и дают 6 namespaced-инструментов;
- коллизия `search` разрешается namespace'ом;
- агент видит новые `mcp__projects__*`/`mcp__crm__*` инструменты;
- длинный сценарий честно останавливается при недоступном filesystem;
- независимый shutdown/reconnect `crm` меняет каталог 6 → 2 → 6.

Вручную/E2E дополнительно проверены реальный сторонний filesystem-сервер,
normal-сценарий с `verified=true`, failure-сценарий и восстановление `crm`.
