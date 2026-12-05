# Day 25 — Memory Lab: мини-чат с RAG + памятью (DSH)

Самостоятельный проект на базе `day24_rag_citations_dsh`. Эксперимент идёт через
**обычный центральный DSH-чат**: один сценарий = одна видимая chat session, 15
последовательных `user`/`assistant` сообщений, на каждом вопросе — обязательный
`memory_search` (RAG + источники), восстановление standalone-вопроса из истории
и память задачи (`goal`/`constraints`/`clarified`). Для пяти неполных follow-up
сравнивается raw- и restored-retrieval по gold chunk ids, на 15-м сообщении
проверяется удержание цели. Host генерирует structured answer и проверяет
источники/дословные цитаты до выдачи агенту; скрытых чатов нет, DSH-агент
публикует проверенный результат в видимой сессии без переписывания.

Подробный контракт — [`docs/day25-contract.md`](docs/day25-contract.md).

## Состав

```text
day25_rag_memory_dsh/
  apps/dsh-profile-memory-lab/     профиль `memory-lab` + preset `memory-chat`
  packages/dsh-memory-core/        история, restore, память задачи (t3)
  packages/dsh-memory-chat/        scoped tool `memory_search` (t3)
  packages/dsh-memory-lab/         Host API + правая панель + SessionRunner (t4)
  runner/                          Java 21 retrieval: /health,/search,/context,/compare
  datasets/                        два авторских сценария по 15 сообщений / 5 follow-up
  scripts/                         bootstrap, dev, проверки
  docs/                            контракт Day 25
```

Корпус, Lucene-индексы, bge-m3, `.dsh-home/`, `data/`, `target/`, Maven-кэш и
сырые ответы в Git не входят. `:3080` (основной DSH), `:3084` (Day 23) и `:3086`
(Day 24) не затрагиваются.

## Запуск

```bash
cd day25_rag_memory_dsh
export JAVA_HOME="$(/usr/libexec/java_home -v 21)"
export MEMORY_INDEX_DIR_S1="/abs/path/to/day21_document_indexing/data/index-s1"
export MEMORY_INDEX_DIR_S2="/abs/path/to/day21_document_indexing/data/index-s2"
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"
./scripts/bootstrap.sh
PORT=3087 ./scripts/dev.sh
```

`dev.sh` требует JDK 21 (Java 25 не поддерживается), поднимает изолированный
`DSH_HOME=.dsh-home`, профиль `memory-lab` и Web GUI на `:3087`. Java-сервис
греется в фоне; его статус виден в панели.

Live chat/LLM **не входит** в обычный запуск: видимый DSH-чат и `restoreMode=llm`
требуют явного разрешения и `MEMORY_ALLOW_LIVE_LLM=1`. Генератор ответа теперь
находится в Node Host: `extractive` работает offline, `llm` использует тот же
gate. Sources и дословные quotes проверяются до выдачи агенту; неподтверждённые
цитаты отбрасываются, при отсутствии проверенных — canonical abstain.

## Панель «Memory Lab»

Правая панель максимально похожа на Day 24:

- статус S1/S2, Java-сервис, `liveLlmPermitted`, `restoreMode`;
- настройки: index S1/S2, `topK` 1..10, `abstainThreshold` 0.30–0.70 шаг 0.05,
  `chatQueryMode` (`original|agent`), `restoreMode` (`deterministic|LLM`),
  **генератор `extractive|LLM`**; LLM-генератор disabled без gate;
- запуск A / B / A+B и «Остановить»; один сценарий = ровно одна видимая сессия
  через `ctx.sessions.create({ cwd, agentPreset: "memory-chat" })`, `retain`
  (`source: "gateway"`) и последовательные `session.prompt` — без fork и скрытых
  чатов;
- live progress `completed/15`, текущий message id, статус run;
- session id сценария и кнопка «Открыть чат» (`ctx.uiWorkspace.openSession`);
- в scenario-сессии панель открывается в **read-only** режиме: виден тот же
  live-прогресс, память и таблица, но запуск и настройки доступны только в
  control-сессии; открытие scenario-панели не прерывает активный run;
- таблица сообщений: follow-up, RAG, sources count, citation, weak/empty,
  raw/restored hit@topK, restored ranks, duration; над таблицей есть легенда
  всех колонок и агрегатов; клик раскрывает вопрос из `/scenarios`, restored
  question, ответ, источники и память **из памяти панели**;
- агрегаты follow-up (`rawHits/5`, `restoredHits/5`, `hitGain`,
  `rawMissRestoredHit`, coverage, MRR), блок **«Память задачи»** с полным
  `goal`, списками `constraints` и `clarified`, `goalRetained` и gates;
- polling 1000 мс; после reload run честно помечается `interrupted`, видимые
  чаты остаются в каталоге DSH.

Панель хранит только `sessionId → runId` в
`localStorage["memory-lab:session-run:v1:<sessionId>"]`: для control-сессии и
для обеих scenario-сессий. Полный текст памяти приходит в in-memory
`GET /run/{id}` для отображения; в summary, localStorage, отчёты и логи он не
пишется.

## Host API

Loopback-only, JSON, `ok:true`/`schemaVersion:1`; ошибки — закрытый код.

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/memory-lab/api/status` | конфиг, сценарии, индексы, Java, gate |
| GET/POST | `/memory-lab/api/config` | чтение/partial patch настроек |
| GET | `/memory-lab/api/scenarios` | id/turn/kind/followup/text без gold |
| POST | `/memory-lab/api/run` | запуск A/B/both (`202`, нужен gate) |
| GET | `/memory-lab/api/run/{runId}` | прогресс, items-флаги, агрегаты, gates |
| GET | `/memory-lab/api/run/{runId}/item/{messageId}` | live-detail хода: вопрос, restored question, ответ, sources, quotes, memory; только память процесса |
| POST | `/memory-lab/api/run/{runId}/bind` | scenario → sessionId |
| POST | `/memory-lab/api/run/{runId}/turn` | флаги завершённого хода без текста |
| POST | `/memory-lab/api/run/{runId}/goal-check` | удержание цели на 15-м |
| POST | `/memory-lab/api/run/{runId}/cancel` | остановка run |
| POST | `/memory-lab/api/run/{runId}/interrupt` | reload/потеря panel-loop → `interrupted` |
| POST | `/memory-lab/api/memory-search` | restore + memory + retrieval (tool/smoke) |

`interrupt` — минимальное расширение §12.1: у Host нет иного способа отличить
перезагрузку панели от долгого хода, поэтому панель при reconnect явно
переводит активный run в честный `interrupted` (промпты не продолжаются,
частичные агрегаты сохраняются). `POST /turn` дополнительно принимает
`userSourceKindOk`/`assistantEventsOk` — privacy-safe booleans проверок раннера.

`/memory-search` выполняет restore, retrieval, генерацию и literal verification.
Агент получает restoredQuestion, память и проверенный `structured` ответ со
`sources`/`quotes`, плюс `verification` и `generator`. Raw hits, gold и
comparison остаются shadow-слоем Host: панель видит только ids/ранги/флаги.
Перед retrieval restore выполняется из истории видимой сессии; память
обновляется после retrieval. Расхождение restored hits между `/compare` и
`/context` — `500 retrieval_mismatch`, ответ не подставляется.

## Проверки

```bash
cd day25_rag_memory_dsh
npm test                 # Node: state/scenarios/metrics/api/runner/panel/session + t3
npm run check            # node --check всех packages/*.js
node scripts/check-scenarios.mjs
cd runner && mvn -o test # Java retrieval (fixture + hash-256, без сети/LLM)
```

Offline-тесты не требуют сети, модели, корпуса или LLM. Локальный retrieval
smoke без чата: `GET /status`, `GET /scenarios`, `POST /run → 403`, затем
`POST /memory-search` в deterministic-режиме на follow-up с authored history —
restore меняет вопрос, restored hits/sources непусты, comparison считается,
summary не содержит приватного текста.

Live chat (только с явным разрешением):

```bash
MEMORY_ALLOW_LIVE_LLM=1 PORT=3087 ./scripts/dev.sh
```

В отчёт идут только агрегаты, ids, chunk ids, session ids, коды и режимы — без
question/answer/restored/memory/чанк-текста. Без разрешения в отчёте явно
указывается «live chat не проверялся».

## Git

`.gitignore` покрывает `.dsh-home/`, `data/`, `node_modules/`, `dist/`,
`runner/target/`, `runner/.m2-local/`, Maven-кэш, `*.log`, `.env*`, `.DS_Store`,
`*.tmp`. Commit/push в рамках Day 25 не выполняются.
