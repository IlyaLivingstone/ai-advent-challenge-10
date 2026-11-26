# Day 19 — Композиция MCP-инструментов

Независимый Spring Boot-модуль (Java 21, Spring Boot 4.1.2, официальный Java MCP SDK 2.2.0), который показывает, как модель запускает **локальный** инструмент `run_pipeline`, а backend сам выполняет цепочку

```
search → summarize → saveToFile
```

через настоящий MCP-клиент и настоящий Streamable HTTP MCP-сервер на `/mcp`. Фактический структурированный результат каждого шага передаётся на вход следующему. Пустой поиск и ошибка суммаризации останавливают цепочку до `saveToFile`, ошибка не маскируется успехом.

Модуль самостоятельный: он не использует DSH и не зависит от Day 18 во время работы (Day 18 — только исходная база для памяти/профилей/инвариантов/FSM/сессий). Порт — **8097**.

## Быстрый старт

```bash
cd day19_mcp_composition
mvn test
DEEPSEEK_API_KEY=sk-... mvn spring-boot:run
```

Без `DEEPSEEK_API_KEY` приложение тоже запускается: MCP-сервер, MCP-клиент, определения пайплайнов, `execute`, файлы и UI работают; недоступен только чат с моделью (tool-loop).

Если Maven не может писать в `~/.m2` (sandbox/offline), укажите локальный репозиторий, например от Day 18:

```bash
mvn -o -Dmaven.repo.local=../day18_scheduler_mcp/.m2repo test
```

Открыть UI: <http://127.0.0.1:8097/day19/>. Health: <http://127.0.0.1:8097/api/health>.

## Что сохранено из Day 18

- Память: краткосрочная/рабочая/долговременная, типизированные факты, конфликты и журнал.
- Профили пользователя и их автоматическое пополнение.
- Инварианты: system-блок в каждом запросе, кодовый guard до выдачи ответа, аудит проверок.
- FSM задачи: `planning → execution → validation → done`, пауза/продолжение, журнал переходов.
- Сессии: персистентность, история, ветвление, сжатие контекста.
- Безопасный redacted-лог фактических запросов к модели.

Планировщик Day 18 не переносился: его место занимает композиция MCP-инструментов. Истории запусков пайплайна (`PipelineRun`) и отдельного хранилища запусков **нет** — `execute` и `run_pipeline` возвращают текущий результат.

## Архитектура

```
Браузер / UI (static/day19)
        │ REST + SSE
        ▼
Spring Boot 8097
  ├─ AgentService (tool-loop модели, память/профиль/инварианты/FSM/сессии)
  │      └─ ToolRegistry: Day 6 + локальные list_pipelines/run_pipeline + mcp__composition__*
  ├─ McpClientService ── Streamable HTTP ──► собственный MCP-сервер /mcp
  │                                              └─ CompositionMcpTools
  │                                                   ├─ search
  │                                                   ├─ summarize
  │                                                   └─ saveToFile
  └─ PipelineOrchestrator (запускается локальным run_pipeline)
  ├─ PipelineDefinitionStore → data/composition/pipeline-definitions.json
  └─ CompositionFileStore    → data/composition/files/
```

Ключевой момент: `PipelineOrchestrator` **не вызывает Java-сервисы напрямую**. Он вызывает `McpToolInvoker.call("mcp__composition__" + toolName, args)`, то есть проходит `initialize/tools/call` по Streamable HTTP. Поэтому вложенные вызовы видны в MCP telemetry и в live-трассе.

### Модель и код

- MCP-сервер `/mcp` отдаёт только `search`, `summarize`, `saveToFile`.
- `list_pipelines` и `run_pipeline` — локальные инструменты агента: модель видит их рядом с Day 6, но они не входят в `tools/list` MCP-сервера.
- Модель сопоставляет имя/ID пайплайна через `list_pipelines` и вызывает **только** `run_pipeline`.
- Модель не должна вызывать `search`, `summarize`, `saveToFile` вручную внутри задачи-пайплайна: порядок шагов определяет код.
- Результат `run_pipeline` возвращается модели обычным tool result; итоговый ответ модели идёт в обычный чат и сохраняется как обычное сообщение сессии.
- `summary` может строиться LLM внутри инструмента (`app.composition.summarize.use-llm=true` + ключ), но порядок шагов всё равно задаёт код; по умолчанию используется детерминированная экстрактивная сводка.

## Инструменты

Локальные инструменты агента:

| Инструмент | Аргументы | Результат |
|---|---|---|
| `list_pipelines` | `{}` | `count`, `definitions[]` c id/name/version/steps |
| `run_pipeline` | `definitionId: string`, `input: string` | `PipelineRunResult`: `ok`, `status`, `steps[]`, `summary`, `file`, `durationMs`; при сбое `isError=true` |

MCP-инструменты сервера `/mcp`:

| Инструмент | Аргументы (JSON schema) | Успешный результат | Ошибка |
|---|---|---|---|
| `search` | `query: string` required, `mode: normal|empty|negative|error` | `count`, `empty`, `results[]` (детерминированный mock-корпус) | невалидный mode → isError |
| `summarize` | `text: string` required, `mode: normal|error` | `summary`, `sourceIds`, `sourceCount`, `inputChars`, `empty`, `model` | пустой вход, `mode=error`, маркер `[[summarize-error]]` → isError |
| `saveToFile` | `content: string` required, `filename?`, `format: json|text` | `filename`, `path`, `bytes`, `sha256`, `atomic=true` | пустой content, небезопасное имя, ошибка записи → isError |

`search` — детерминированный mock-корпус без сети и случайности. Запрос без совпадений возвращает **успешный** ответ `empty=true, count=0`; именно его orchestrator считает пустым результатом и останавливает цепочку. Диагностический документ `doc-error` с маркером `[[summarize-error]]` помечен `negativeOnly`: обычный поиск (включая естественные запросы «Сделай отчёт для пользователя», «Обработай тему для отчёта», «подготовь сводку для меня») его **не возвращает**. Он появляется только при `mode=negative`, `mode=error` или явном query `summarize-error`/`negative`.

`saveToFile` пишет только в отдельный каталог `data/composition/files` (настраивается), атомарно: temp-файл + `ATOMIC_MOVE`. Имя проверяется шаблоном `[A-Za-z0-9][A-Za-z0-9._-]{0,119}`; `../`, слэши и выход за каталог запрещены.

## Определения пайплайнов

Файл по умолчанию: `data/composition/pipeline-definitions.json` (настраивается `app.composition.definitions-file`). При первом старте создаются два определения: `knowledge-report` («Отчёт по знаниям») и `quick-summary` («Краткая сводка»), оба — `search → summarize → saveToFile`.

```json
{
  "definitions": [
    {
      "id": "knowledge-report",
      "name": "Отчёт по знаниям",
      "version": 1,
      "description": "Поиск → сводка → атомарная запись JSON",
      "createdAt": "2026-11-26T19:00:00Z",
      "updatedAt": "2026-11-26T19:00:00Z",
      "steps": [
        {"order": 1, "toolName": "search",     "inputFrom": "input",    "onEmpty": "stop", "onError": "stop"},
        {"order": 2, "toolName": "summarize",  "inputFrom": "previous", "onEmpty": "stop", "onError": "stop"},
        {"order": 3, "toolName": "saveToFile", "inputFrom": "previous", "onEmpty": "skip", "onError": "stop"}
      ]
    }
  ]
}
```

- `order` уникален; шаги вызываются строго по возрастанию, независимо от порядка в массиве.
- В дефолтных определениях у `saveToFile` стоит `onEmpty=skip` (страховка от пустого файла), `onError=stop`. До этого шага пустой `search` или ошибка `summarize` не доходят: цепочка уже остановлена.
- `inputFrom=input` — исходный ввод пользователя; `inputFrom=previous` — фактический `structuredContent` предыдущего шага.
- `onEmpty` / `onError`: `stop` (по умолчанию) или `skip`.
- Первый шаг обязан читать `input`.
- `version` начинается с 1. Обновление требует `expectedVersion`, совпадающий с текущей версией; иначе HTTP 409. Успешное обновление увеличивает версию на 1.
- Определения читаются из файла при старте: рестарт приложения сохраняет и порядок, и версии.

## Семантика сбоев

1. **Пустой search** (`count=0`, `empty=true`) при `onEmpty=stop` → статус `stopped_empty`, шаг `search` имеет статус `empty`. `summarize` и `saveToFile` не вызываются, файл не создаётся.
2. **Ошибка summarize** (`isError=true`, в том числе `mode=error` или маркер `[[summarize-error]]`) при `onError=stop` → статус `stopped_error`, шаг `summarize` имеет статус `error` и фактический текст ошибки. `saveToFile` не вызывается.
3. Локальный `run_pipeline` возвращает `isError=true`, если пайплайн не завершился; ошибка не превращается в «успешную» сводку.
4. Ошибка транспорта на любом шаге также останавливает цепочку и возвращается как `stopped_error`.
5. `saveToFile` остаётся обязательным результатом happy path: если определение содержит шаг сохранения, а файла нет, `ok=false`.

## REST API

| Метод и путь | Назначение |
|---|---|
| `GET /api/health` | Сводный статус: MCP state/tools, сервер, определения, файлы |
| `GET /api/composition/definitions` | Список определений с шагами и файлом хранилища |
| `GET /api/composition/definitions/{id}` | Одно определение |
| `POST /api/composition/definitions` | Создать (version=1); дубликат id → 409 |
| `PUT /api/composition/definitions/{id}` | Обновить по `expectedVersion`; конфликт → 409 |
| `POST /api/composition/execute` | `{definitionId,input}` — выполнить сейчас, без сохранения истории запусков |
| `GET /api/composition/status` | Статус MCP-клиента, сервера, определений и файлов |
| `GET /api/composition/tools` | tools/list MCP-клиента + схемы сервера |
| `GET /api/composition/files` | Список файлов saveToFile: имя, байты, sha256, ссылка |
| `GET /api/composition/files/{filename}` | Скачать/открыть фактический файл |
| `GET /api/composition/health` | Локальный health композиции |
| `GET /api/mcp/status` | Состояние MCP-клиента, tools, rejected схемы, счётчики |
| `GET /api/mcp/tools` | Инструменты, зарегистрированные для модели |
| `POST /api/mcp/reconnect` | Переподключить MCP-клиент |
| `POST /api/mcp/shutdown` | Закрыть MCP-клиент (без удаления сервера) |
| `GET /api/mcp-server/status` | Состояние собственного MCP-сервера, telemetry, определения |
| `GET /api/mcp-server/tools` | tools/list собственного сервера |
| `POST /api/mcp-server/call` | Диагностический вызов MCP-инструмента через клиент |
| `GET /api/model-requests` | Redacted-лог фактических запросов к модели |
| `GET /api/model-requests/{id}` | Полное redacted-тело запроса |

Пример happy path через API:

```bash
curl -s -X POST http://127.0.0.1:8097/api/composition/execute \
  -H 'Content-Type: application/json' \
  -d '{"definitionId":"knowledge-report","input":"MCP композиция инструментов"}' | jq

curl -s http://127.0.0.1:8097/api/composition/files | jq
```

Тот же вызов через настоящий MCP-клиент:

```bash
curl -s -X POST http://127.0.0.1:8097/api/mcp-server/call \
  -H 'Content-Type: application/json' \
  -d '{"tool":"search","arguments":{"query":"MCP композиция"}}' | jq
```

Негативные проверки:

```bash
# пустой search → stopped_empty, summarize/saveToFile не вызывались
curl -s -X POST http://127.0.0.1:8097/api/composition/execute \
  -H 'Content-Type: application/json' \
  -d '{"definitionId":"knowledge-report","input":"нет совпадений 42"}' | jq '.status,.steps[].toolName'

# summarize error → stopped_error, файла нет
curl -s -X POST http://127.0.0.1:8097/api/composition/execute \
  -H 'Content-Type: application/json' \
  -d '{"definitionId":"knowledge-report","input":"summarize-error"}' | jq '.status,.stopReason,.file'
```

## UI

`/day19/` — рабочее место с чатом и панелью **«Композиция»**:

1. кнопки сценариев (основной, пустой search, сбой summarize, живой сценарий в чате);
2. список доступных MCP-инструментов со схемами;
3. сохранённые пайплайны: добавление, редактирование JSON, удаление; порядок шагов виден в карточке;
4. плашка токенов;
5. результат эксперимента.

Сценарии пишут в чат естественную пользовательскую фразу, например:

```text
Пользователь: «Обработай документ «MCP и композиция инструментов»
через пайплайн «Отчёт по знаниям»».
```

Модель получает локальные `list_pipelines`/`run_pipeline`, выбирает определение и запускает его. Backend выполняет `search → summarize → saveToFile` через MCP. В чате видны tool calls, pipeline-трасса и финальный ответ модели. Отдельного `PipelineRun`-хранилища нет.

В панели **«Задача»** есть выключатель `task_transition`; по умолчанию он выключен, и при выключенном состоянии инструмент не попадает в model request.
