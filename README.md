# AI Advent Challenge — 10 поток

Решения заданий челленджа.

## Задания

### Задание 1. Первый запрос к LLM через API

Python CLI отправляет запрос в облачную модель DeepSeek через REST API и выводит ответ в терминал.

- [Код и инструкция](day01_llm_api/README.md)
- [Видеодемонстрация](day01_llm_api/demo.mp4)

### Задание 2. Управление форматом ответа LLM

Spring Boot-сервис сравнивает один запрос на пяти уровнях контроля: от свободного ответа до JSON Schema, с метриками парсинга и валидации.

- [Код и инструкция](day02_response_control/README.md)
- [Видеодемонстрация](day02_response_control/demo.mp4)

### Задание 3. Разные способы рассуждения

Сравнение четырёх способов промптинга при выключенном и максимальном reasoning: точность, токены и время.

- [Код и инструкция](day03_reasoning_lab/README.md)
- [Видеодемонстрация](day03_reasoning_lab/demo.mp4)
- Отдельный сервис: `http://localhost:8081/`

### Задание 4. Температура

Сравнение `temperature = 0 / 0.7 / 1.2` на точном ответе и генерации названий, по 5 прогонов на комбинацию.

- [Код и инструкция](day04_temperature_lab/README.md)
- [Видеодемонстрация](day04_temperature_lab/demo.mp4)
- Отдельный сервис: `http://localhost:8082/`

### Задание 5. Версии моделей

Одинаковые 7 задач на локальной Qwen 3B, DeepSeek Flash и Kimi K3.1 Pro: точность, время, токены и стоимость.

- [Код и инструкция](day05_model_versions/README.md)
- [Видеодемонстрация](day05_model_versions/demo.mp4)
- Отдельный сервис: `http://localhost:8083/`

### Задание 6. Первый агент

Чат с агентом, который сам вызывает `current_time`, `calculate` и `convert_currency`, получает результаты и формулирует финальный ответ.

- [Код и инструкция](day06_agent_chat/README.md)
- Отдельный сервис: `http://localhost:8084/`

### Задание 7. Сохранение контекста

Агент сохраняет полную историю диалога в JSON, включая tool calls и результаты, и продолжает разговор после перезапуска.

- [Код и инструкция](day07_context_persistence/README.md)
- Отдельный сервис: `http://localhost:8085/`

### Задание 8. Работа с токенами

Подсчёт токенов текущего запроса, всей истории и ответа модели; рост контекста и остановка при превышении лимита.

- [Код и инструкция](day08_token_budget/README.md)
- Отдельный сервис: `http://localhost:8086/`

### Задание 9. Сжатие истории

Агент хранит последние 8 сообщений целиком, старые сворачивает в отдельное summary и продолжает помнить ключевые детали.

- [Код и инструкция](day09_context_compression/README.md)
- [Видеодемонстрация](day09_context_compression/demo9.mp4)
- Отдельный сервис: `http://localhost:8087/`

### Задание 10. Сравнение стратегий контекста

Sliding Window, Sticky Facts и Summary + ветвление диалога с чекпоинтами.

- [Код и инструкция](day10_context_strategies/README.md)
- [Видеодемонстрация](day10_context_strategies/demo10.mp4)
- [Результаты эксперимента](day10_context_strategies/experiment-report.png)
- Отдельный сервис: `http://localhost:8088/`

### Задание 11. Модель памяти ассистента

Три независимых слоя памяти: краткосрочная, рабочая и долговременная.

- [Код и инструкция](day11_memory_layers/README.md)
- [Видеодемонстрация](day11_memory_layers/demo11.mp4)
- Отдельный сервис: `http://localhost:8089/`

### Задание 12. Персонализация ассистента

Профиль пользователя поверх модели памяти: стиль, длина, тон, код и ограничения; профиль применяется к каждому запросу и пополняется из диалога.

- [Код и инструкция](day12_personalization/README.md)
- [Видеодемонстрация](day12_personalization/demo12.mp4)
- Отдельный сервис: `http://localhost:8090/`

### Задание 13. Состояние задачи (Task State Machine)

Кодовый конечный автомат задачи `planning → execution → validation → done` с возвратом `validation → execution` при провале: текущий шаг и ожидаемое действие, пауза/продолжение, запрещённые переходы отклоняются с `409` без изменения состояния; память и профили сохранены.

- [Код и инструкция](day13_task_state/README.md)
- [Видеодемонстрация](day13_task_state/demo13.mp4)
- Отдельный сервис: `http://localhost:8091/`

### Задание 14. Инварианты и ограничения состояния

Отдельное хранилище инвариантов проекта с журналом изменений «что и на что заменено»: активные инварианты идут в каждый запрос к модели, кодовый guard проверяет ответ до выдачи пользователю и не пропускает нарушающие решения; изменение инвариантов — только явной командой, есть панель и сценарий из 10 попыток обхода.

- [Код и инструкция](day14_invariants/README.md)
- [Видеодемонстрация](day14_invariants/demo14.mp4)
- Отдельный сервис: `http://localhost:8092/`

### Задание 15. Устаревание и конфликты памяти

Spring Boot-сервис поверх Дня 14: долговременная память хранится версионированными типизированными фактами с правилами `REPLACE`, `APPEND` и `DELETE_ON_DONE` и timestamp у каждого факта. Более поздняя запись заменяет старую, каждая замена пишет `old → new` в append-only журнал; при завершении задачи (`done`) рабочая память и временные факты очищаются, долговременная сохраняется. Существующая панель «Память» дополнена сценарием конфликтов, новая кнопка «Память» не добавлялась.

- [Код и инструкция](day15_memory_conflicts/README.md)
- [Видеодемонстрация](day15_memory_conflicts/demo15.mp4)
- Отдельный сервис: `http://localhost:8093/`

### Задание 16. Подключение MCP

Spring Boot-сервис поверх Дня 15: при старте открывает MCP-сессию с публичным filesystem-сервером (`@modelcontextprotocol/server-filesystem`, stdio), получает `tools/list` и регистрирует 16 инструментов как `mcp__filesystem__*` рядом с 6 локальными. Модель получает 22 схемы, выбирает инструменты, backend выполняет настоящий MCP `callTool` и возвращает результат в модель; в UI — панель MCP, объединённый tools/list, live tool loop и фактическое redacted-тело запроса.

- [Код и инструкция](day16_mcp/README.md)
- [Видеодемонстрация](day16_mcp/demo16.mp4)
- Отдельный сервис: `http://localhost:8094/`

### Задание 17. Первый инструмент MCP

Spring Boot-сервис поверх Дня 16: собственный MCP-сервер на официальном Java SDK вокруг mock CRM API (`/api/crm/**`, 5 клиентов и 6 тикетов), Streamable HTTP на `/mcp` с 5 инструментами, описаниями и входными JSON-схемами. Инструменты реально вызывают REST mock API и возвращают данные или `isError` по протоколу MCP. MCP-клиент агента открывает настоящую сессию `initialize → tools/list`, регистрирует `mcp__crm__*` рядом с 6 локальными инструментами Day 6, backend выполняет `callTool`, а результат уходит модели сообщением `role=tool`. В UI — отдельная панель **MCP Server** со схемами, диагностическим вызовом через MCP-клиент, live tool loop и redacted-телом запроса; сценарий Day 17 и негативный путь `C-9999` проверяют фактический ответ mock API и ошибку HTTP 404.

- [Код и инструкция](day17_mcp_server/README.md)
- [Видеодемонстрация](day17_mcp_server/demo17.mp4)
- Отдельный сервис: `http://localhost:8095/`

### Задание 18. Планировщик и фоновые задачи

Spring Boot-сервис поверх Дня 17: пользователь задаёт периодическую задачу на человеческом языке, а фоновый планировщик по расписанию (cron, fixed delay, fixed rate) сам отправляет prompt модели. В tool-loop модель выбирает MCP-инструменты собственного сервера: `get_periodic_data` (детерминированный mock-датчик), `save_run_result` (атомарный JSON на каждый запуск, включая ошибки), `read_run_results` (все запуски периода), `save_summary`/`read_summary` (LLM-отчёт с полным перечнем `runIds`). Планировщик не обходит MCP: запуски и отчёты идут через настоящий MCP-клиент Streamable HTTP `/mcp`, а инструменты — через REST `/api/scheduler-data/**`. Поддерживаются pause/resume, восстановление расписания после рестарта, запрет overlap одной задачи и graceful shutdown. Отдельный `reportCron` собирает LLM-сводку по всем запускам периода, а не только по последнему. В UI — панель «Планировщик»: создание задачи из текста, запуски с `toolTrace`, накопленные данные, отчёты и живой сценарий нескольких автономных запусков.

- [Код и инструкция](day18_scheduler_mcp/README.md)
- [Видеодемонстрация](day18_scheduler_mcp/demo18.mp4)
- Отдельный сервис: `http://localhost:8096/`

### Задание 19. Композиция MCP-инструментов

Spring Boot-сервис поверх Дня 18: локальные инструменты агента `list_pipelines` и `run_pipeline` запускают сохранённый пайплайн; собственный MCP-сервер `/mcp` отдаёт только `search`, `summarize` и `saveToFile`. Модель сама вызывает `list_pipelines` и **только** `run_pipeline`; дальнейшую цепочку `search → summarize → saveToFile` выполняет `PipelineOrchestrator` строго по сохранённому определению (id, version, `order`, `inputFrom`, `onEmpty`, `onError`) через настоящий MCP-клиент Streamable HTTP и передаёт фактический `structuredContent` предыдущего шага следующему. Пустой `search` останавливает цепочку на шаге 1, ошибка `summarize` — на шаге 2: `isError=true`, явный `stopReason` в статусе каждого шага, без последующего `saveToFile` и без выдуманного результата. `saveToFile` пишет JSON атомарно в отдельный каталог; определения переживают рестарт. Отдельной истории `PipelineRun` нет: текущий запуск виден в live-трассе панели «Композиция», финальный ответ модели — в обычном чате. В UI — кнопки сценариев, список MCP-инструментов, пайплайны с добавлением/редактированием/удалением, токены и результат; живой сценарий идёт в чат.

- [Код и инструкция](day19_mcp_composition/README.md)
- Отдельный сервис: `http://localhost:8097/`

### Задание 20. Оркестрация трёх MCP-серверов

Модуль сделан **на базе Day 19**: сохранены сессии, чат, память, профили, инварианты, FSM и MCP-композиция, а поверх добавлена оркестрация трёх серверов. Два собственных Streamable HTTP MCP-сервера — `projects` (`/mcp/projects`; `search`, `get_project`) и `crm` (`/mcp/crm`; `search`, `get_customer`, `get_customer_tickets`, `create_ticket`) — и сторонний `@modelcontextprotocol/server-filesystem` по stdio (`npx`, разрешён один каталог `data/orchestration/files`). Три независимых соединения сведены в единый каталог модели: 22 namespaced-инструмента `mcp__<server>__<remoteTool>`; вызов маршрутизируется по имени в конкретное соединение. Одинаковый `search` на `projects` и `crm` разрешается namespace'ом. У каждого сервера свои `READY`/`FAILED`/`CLOSED`, `reconnect`/`shutdown` и корректное закрытие при остановке; отказ одного не мешает остальным, а модель получает фактический `isError=true, unavailable=true`. Длинный сценарий проходит `projects search → get_project → crm get_customer → get_customer_tickets → filesystem write_file → read_file` и проверяет отчёт; failure выключает `crm` и останавливается на `crm:get_customer:unavailable`. Основной UI повторяет Day 19: сессии слева, чат в центре, панель «Оркестрация MCP» справа; кнопки сценария отправляют промпт в чат, и инструменты выбирает сам агент. `mvn test` — 177 тестов, из них 176 унаследованы от Day 19 и один интеграционный тест оркестрации; внешний filesystem проверен E2E.

- [Код и инструкция](day20_orchestration_mcp/README.md)
- Отдельный сервис: `http://localhost:8098/`

### Задание 21. Индексация документов

Самодостаточный Java 21/Maven-проект: корпус из приватного `rc-robot-transport-srv` (10 документов, 73 938 символов, 41.08 стр. экв.: README, 2 статьи, PDF на 9 страниц, 4 Java-файла, 2 BPMN) собирается Java ingest без donor JAR и `SUFLER_HOME`. Две стратегии нарезки — structure-aware (Markdown H1–H3, Java AST через JDK compiler API, BPMN-сводки; 98 чанков, 7 synthetic, 91 точный срез) и fixed-size 1000 code points с overlap 200 и выравниванием по `\n` (99 чанков, покрытие 99.99%). Метаданные (`source/title/file/section/chunk_id`, offsets, synthetic-пометки), `--same-files`-валидация, два раздельных Lucene-индекса одной моделью bge-m3 (dim 1024, `maxTokens=512`, `batch=8`, `embeddingContext=path+symbol+fqn+title+section-v1`), детерминированный `vectors.jsonl` (`--strict`, SHA-256, L2) и независимый `verify-index` (38 проверок: stored-поля, документы, кэш, векторы Lucene, matchAll/BM25/kNN) выполнены на Java. `run.sh` вызывает только `mvn test` и `mvn exec:java`; модель передаётся через `EMBEDDING_MODEL_PATH`. Детерминированный отчёт сравнивает размеры, покрытие/overlap, разрывы предложений/Java-методов/таблиц/списков и context-loss; ручной аудит — 20 из 132 границ (15 истинных, 5 ложных). 143 JUnit-теста без модели / 149 с моделью; устаревший Python-слой удалён, synthetic fixtures сохранены. Видеодемонстрация — `demo21.mov` (3 мин 04 с), сценарий — `VIDEO_SCRIPT.md`.

- [Код и инструкция](day21_document_indexing/README.md)
- [Отчёт сравнения](day21_document_indexing/comparison/report.md)
- [Видеодемонстрация](day21_document_indexing/demo21.mov)
- [Сценарий записи](day21_document_indexing/VIDEO_SCRIPT.md)

### Задание 22. Первый RAG-запрос

Самодостаточный Java 21/Maven-проект поверх готовых индексов Дня 21: для 10 контрольных вопросов выполняется гибридный retrieval (BM25 + kNN bge-m3 + RRF, S1, top-k=5), затем одна и та же модель (`deepseek-chat`; провайдер фактически вернул `deepseek-flash`) отвечает дважды — с контекстом (`rag`) и без него (`no-rag`), temperature=0, max_tokens=1024, context=6000 символов. Ответы размечены по `required_facts`; ошибки взаимоисключающие (`none` > `retrieval_miss` > `generation_miss` > `correct`), LLM-as-judge не используется как вердикт. Фактический прогон 2026-12-01: hit@1/3/5 = 6/8/9 из 10, coverage@1/3/5 = **4/8/9**, MRR 0.725, ручное попадание в top-5 10/10 с `gold_gap=q06`. RAG: **factual_correct 6**, 4 partial, 0 incorrect, 0 none; strict `correct_category` 5, retrieval_miss 1 (q06: required-чанк rank 6 при диагностическом top-k=6, но evidence есть в соседнем top-5 rank4), generation_miss 4 (q07 — неполнота фактов f2; q08–q10 — неполнота фактов), citations_valid **10/10** после исправления parser. Флаг `correct_without_required_gold_in_prompt=2` (q04, q06): required gold не попал в prompt (q04 — лимит context, q06 — rank 6), но ответы поддержаны альтернативным контекстом (q04 rank2, q06 top-5 rank4); prompt_evidence@5=8/10. no-RAG: 0 factual_correct, 1 partial, 9 отказов. delta factual_correct +6 (rag_only 6, no_rag_only 0), delta strict +5. q07 S1 gold исправлен: required `d061ec4d851d012b` + `4c904a1ec4c957a8` (ranks 1 и 3), исходный required сохранён, `required_facts` не менялись; поэтому coverage@1 снизился с 5/10 до 4/10, а hit@5/MRR не подгонялись. В prompt q04/q05/q06/q07 вошло 2/2/3/3 блока из 5 из-за лимита 6000 символов — ограничение бюджета, отражённое в отчёте. `run.sh --offline` (synthetic fixture hash-256 + fake LLM, 3×2) не требует модели/сети/ключа; `--live` читает `DEEPSEEK_API_KEY` только из env и использует `--resume`, чтобы не оплачивать сохранённые ответы повторно. 131 JUnit-тест без модели (1 ONNX skip); с `EMBEDDING_MODEL_PATH` — те же 131, 0 skip; raw prompts/answers, индексы и модель остаются git-ignored. Видеодемонстрация — `demo22.mp4` (3 мин 13 с), сценарий — `VIDEO_SCRIPT.md`.

- [Код и инструкция](day22_rag_query/README.md)
- [Агрегированный отчёт](day22_rag_query/reports/summary.md)
- [Машинные результаты](day22_rag_query/reports/results.json)
- [Ручная проверка ответов](day22_rag_query/reports/manual_review.md)
- [Видеодемонстрация](day22_rag_query/demo22.mp4)
- [Сценарий записи](day22_rag_query/VIDEO_SCRIPT.md)
