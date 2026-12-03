# Day 23 / DSH Rerank Lab

Эксперимент «Реранкинг и фильтрация»: retrieval-матрица сравнивает чанки,
которые попадают в контекст при разных стратегиях поиска, а ручной DSH-чат
позволяет задавать свои вопросы с теми же настройками.
Проект — самостоятельное DSH-приложение: все необходимые исходники, Java-код,
профиль, тестовые данные и конфигурация находятся внутри этого каталога.

Контракт эксперимента и точная семантика вариантов:
[`docs/day23-contract.md`](docs/day23-contract.md).

## Что реализовано

```text
Rerank Lab panel (:3084, DSH_HOME=.dsh-home)
  → POST /rerank-lab/api/run
  → Host: конфиг, вопросы, rewrite, run state, агрегаты, winner
  → один тёплый Java retrieval-процесс (loopback, эфемерный порт, token)
       GET  /health
       POST /search   (диагностика)
       POST /batch    (10 вопросов × варианты × индексы)
  → live-статистика в правой панели DSH
```

- матрица `10 вопросов × выбранные варианты × выбранные индексы`;
- варианты `vector`, `vector-filter-rerank`, `hybrid-bm25`,
  `vector-rewrite`;
- индексы S1 (structured) и S2 (fixed), по отдельности или оба;
- `candidatePool`, `preTopK`, `postTopK`, `similarityThreshold`;
- метрики `hit@postK`, `coverage@postK`, MRR, noise, errors;
- победитель S1/S2 по каждому варианту и итоговая chunking-стратегия;
- сохранение config и summary run в `$DSH_HOME/rerank-lab/`;
- preset `rerank-lab-chat` и tool `rerank_search` для ручных вопросов;
- отдельные `chatVariant`/`chatIndex` и режим запроса `agent`/`original`;
- общие Top-K/threshold для чата;
- eager warm-up Java-сервиса при старте DSH;
- query rewrite через DSH `ctx.llm` (`deepseek-flash`, temperature 0) — только
  при `RERANK_ALLOW_LIVE_LLM=1` и явном разрешении капитана.

Матрица не создаёт чаты и сессии агентов. Панель не показывает текст вопросов,
expected answer, текст чанков, prompt'ы и переформулировки. Ручной чат —
отдельный штатный DSH agent preset, а не часть matrix run.

## Требования

- Node.js >= 22;
- Java 21 и Maven;
- DSH CLI `0.2.1-rc.3` в `PATH`;
- готовые индексы Day 21 и bge-m3 ONNX (вне Git).

## Запуск

```bash
cd "/Users/krylov/project/AI Advent Challenge/day23_rag_rerank_dsh"

export RERANK_INDEX_DIR_S1="../day21_document_indexing/data/index-s1"
export RERANK_INDEX_DIR_S2="../day21_document_indexing/data/index-s2"
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"

./scripts/bootstrap.sh
PORT=3084 ./scripts/dev.sh
```

LLM credentials — стандартная настройка DSH-провайдера, а не часть проекта.
Ключ настраивается в DSH для изолированного профиля и не коммитится в Git.
Он нужен для ручного LLM-чата и V4 query rewrite; для retrieval-only матрицы
V1–V3 не требуется. Если deployment передаёт ключ через окружение, DSH может
прочитать стандартный `DEEPSEEK_API_KEY`, но проект его не требует и не хранит.
Для V4 дополнительно нужен `RERANK_ALLOW_LIVE_LLM=1`.

`dev.sh` поднимает отдельный Web GUI на `http://127.0.0.1:3084` со своим
`DSH_HOME=.dsh-home`, чтобы не конфликтовать с основным DSH `:3080`.

При старте Host сразу запускает Java-сервис со всеми доступными индексами.
Web UI не ждёт его: в панели отображается «прогревается…», после загрузки
Lucene и bge-m3 — «тёплый: s1, s2». Первый retrieval после этого не платит
за старт JVM.

Панель: правая панель DSH → guide → **Rerank Lab**.

## Ручные вопросы через чат

1. В блоке **«Ручной чат»** выберите `chatVariant`, `chatIndex` и режим
   **«Запрос в tool»**:
   - `аргумент модели` — retrieval получает query, который сформировал агент;
   - `исходный вопрос` — tool вообще не имеет аргумента `query` и берёт
     последнее human-сообщение из DSH-сессии.
   Схема tool автоматически обновляется при смене режима; перезапуск или новая
   сессия не требуются.
2. При необходимости измените `candidatePool`, top-K до/после и threshold.
   Настройки сохраняются автоматически.
3. Создайте новую сессию: в профиле Day 23 preset **Rerank Lab · chat**
   используется по умолчанию. В уже созданной сессии выберите его вручную в
   переключателе agent preset.
4. Задайте вопрос обычным сообщением. В ходе должны появиться
   `rerank_search`/`Think`/ответ, но не `Bash`, `Grep` или `Search` из Standard.

Перед ответом модель вызывает `rerank_search`. В режиме `original` tool вообще
не имеет аргумента `query` и читает последнее human-сообщение через
`exec.agent.session`; в режиме `agent` доступен необязательный `query`.
Tool при каждом вызове читает
актуальную `$DSH_HOME/rerank-lab/config.json` через Host `/chat-search`, поэтому
следующий вопрос использует последние настройки панели. Ответ должен ссылаться
на `[n]`, файл и строки. При пустом контексте модель обязана сказать о
недостаточности данных.

Матрица и чат имеют независимые выборы: чат всегда использует ровно один
`chatVariant` и один `chatIndex`, даже если в матрице выбрано несколько
вариантов или `both`. V4 `vector-rewrite` требует live LLM gate; V1–V3 rewrite не вызывают.

Текст чанков нужен модели и виден в tool output чата, но не записывается в
matrix summary, `reports/` или Git.

## Переменные окружения

| Переменная | Значение по умолчанию |
|---|---|
| `DSH_HOME` | `<project>/.dsh-home` |
| `PORT` | `3084` |
| `RERANK_RUNNER_HOME` | `<project>/runner` |
| `RERANK_QUESTIONS_FILE` | `<project>/runner/questions.json` |
| `RERANK_INDEX_DIR_S1` | `<project>/data/index-s1` |
| `RERANK_INDEX_DIR_S2` | `<project>/data/index-s2` |
| `EMBEDDING_MODEL_PATH` | обязателен для vector/hybrid |
| LLM credentials | стандартная настройка DSH-провайдера; вне проекта и Git |
| `RERANK_ALLOW_LIVE_LLM` | `0`; `1` разрешает live query rewrite |
| `RERANK_REWRITE_PROVIDER` | `deepseek-official` |
| `RERANK_REWRITE_MODEL` | `deepseek-flash` |

Относительные пути индексов Host резолвит от корня проекта и передаёт Java
абсолютными. Matrix API и run summary не содержат текста чанков и сырых
переформулировок. Исключение — loopback-only `POST /chat-search`: он возвращает
текст только для scoped `rerank_search` и не сохраняет его в run state.

## API

Только loopback, JSON, `schemaVersion: 1`:

```text
GET  /rerank-lab/api/status
GET  /rerank-lab/api/config
POST /rerank-lab/api/config
GET  /rerank-lab/api/questions          # только id/type/gold-счётчики
POST /rerank-lab/api/run                # 202, один активный run
GET  /rerank-lab/api/run/{runId}
POST /rerank-lab/api/run/{runId}/cancel
POST /rerank-lab/api/rewrite            # диагностика, только при live-разрешении
POST /rerank-lab/api/chat-search        # вопрос + текущая config; chunks для chat tool
```

Run state: `starting → running → completed | failed | cancelled`.
Один активный run на процесс; summary терминального run пишется в
`$DSH_HOME/rerank-lab/runs/<runId>.json` без items, вопросов и ответов.

## Проверка

Offline, без сети, модели и LLM:

```bash
npm test        # node --test packages/*/test/*.test.js
npm run check   # node --check всех src/*.js
```

Java-часть и её тесты — в `runner/` (зона retrieval). Live-smoke и отчёт —
в `docs/verification.md` (зона evaluator).

## Git

`.dsh-home/`, `data/`, `node_modules/`, модели, индексы, `runner/target/`,
Maven-кэш, логи, `.env*` и credentials не коммитятся. `git commit` и
`git push` в рамках Day 23 не выполняются.
