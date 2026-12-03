# Day 23 — verification log (t4)

**Дата:** 2026-12-03 (Europe/Moscow) · **Проверял:** evaluator (t4) · **Коммитов/push нет.**

Проверка end-to-end: Node-тесты, offline Java-тесты, synthetic-матрица, реальная
retrieval-only матрица на Day 21 S1/S2 + bge-m3, Host API и загрузка UI bundle,
Git privacy. Live query rewrite/LLM **не вызывался** — нет разрешения капитана.

## Окружение

| Компонент | Версия / факт |
|---|---|
| Node.js | v25.8.1, npm 11.11.0 |
| Java | OpenJDK 21.0.11 (`java -version`); Maven 3.9.12 запускается на Java 25.0.2 из `JAVA_HOME` |
| DSH CLI | 0.2.1-rc.3 |
| Индексы | `day21_document_indexing/data/index-s1` (98 чанков, structured), `index-s2` (99, fixed) |
| Модель | `~/project/sufler-rc-robot/models/bge-m3` (1024, L2); реальные запросы только к локальной ONNX-модели |
| Порт панели | `127.0.0.1:3084`, отдельный `DSH_HOME=day23_rag_rerank_dsh/.dsh-home` |
| Основной DSH | `127.0.0.1:3080` не останавливался и не конфигурировался |

## 1. Node-тесты и статическая проверка

```bash
cd day23_rag_rerank_dsh
npm test        # 51 tests, pass 51, fail 0, skipped 0, duration ~607 ms
npm run check   # node --check всех packages/dsh-rerank-lab/src/*.js, exit 0
```

Покрыты state/config, API, aggregation/merge, rewrite, run/cancel/session, retrieval.
Тесты не требуют сети, модели или LLM.

## 2. Java offline-тесты

```bash
cd day23_rag_rerank_dsh/runner
mvn -o test
```

Результат: `Tests run: 43, Failures: 0, Errors: 0, Skipped: 0`, `BUILD SUCCESS`
(~8.9 s). Maven работает offline из локального `runner/.m2-local` (git-ignored,
создан Maven, не скопирован из Day 22). Тесты используют synthetic Lucene-индекс
с `hash-256`; `EMBEDDING_MODEL_PATH`, сеть и DeepSeek API не нужны.

## 3. Offline synthetic-матрица

Временный fixture собран тестовым helper'ом (`SyntheticIndexFixture`, hash-256)
в `/tmp`; файлы проекта не менялись. Запрос: 3 synthetic-вопроса × 4 варианта ×
1 индекс, `candidatePool=6, preTopK=6, postTopK=5, threshold=0.35`,
`rewritten_queries` — stub-переформулировки.

- `Day23Cli batch`: **12 items, 4 aggregates, errors 0**, `ok=true`.
- V4 `vector-rewrite` со stub: все элементы `status=ok`, `rewritten=true`;
  `query_hash` V4 отличается от V1 для s01/s02/s03 → используется именно
  переданный rewrite.
- V4 без `rewritten_queries`: элемент `status=error`, `error_code=rewrite_missing`,
  `returned` пуст, метрик нет; агрегат `planned=1, evaluated=0, errors=1`.
  Тихого fallback на исходный запрос нет.
- Synthetic-числа (V1 3/3, V2 1/3, V3 3/3, V4 3/3 по hit) служат только проверкой
  механики: hash-embedder и 6 чанков не отражают retrieval-качество.

## 4. Реальная retrieval-only матрица

Запрос: 10 вопросов q01–q10 × `vector`, `vector-filter-rerank`, `hybrid-bm25`
× S1/S2; `candidatePool=50, preTopK=10, postTopK=5, similarityThreshold=0.35,
rrfK=60`; bge-m3; без LLM.

```bash
cd day23_rag_rerank_dsh/runner
export RERANK_INDEX_DIR_S1="<abs>/day21_document_indexing/data/index-s1"
export RERANK_INDEX_DIR_S2="<abs>/day21_document_indexing/data/index-s2"
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"
java -cp <runner classes + .m2-local jars> \
  com.ilyalivingstone.aiadvent.day23.Day23Cli batch \
  --request /tmp/.../batch-real.json --index s1 --index s2 --out /tmp/.../real-batch.json
```

- **60 items, 6 aggregates, errors 0**, общее время ~12.9 s.
- Каждая комбинация `question × index × variant` присутствует ровно один раз.
- Независимый пересчёт по items (отдельный скрипт, не код проекта) подтвердил:
  `required_ranks`, `first_required_rank`, hit/coverage @1/@3/@5/postK, noise,
  MRR contribution и все агрегаты (`mrr_sum`, суммы hit/coverage/noise/returned).
  Итог: `INDEPENDENT_RECOMPUTE_OK`.
- В ответе нет ключа `text`, текстов вопросов, полей expected answer и прочих
  приватных полей; есть только chunk ids, ранги и числовые метрики.

Ключевые агрегаты (`hit@postK` / `coverage@postK` / MRR / noise):

| Вариант | S1 structured | S2 fixed |
|---|---|---|
| V1 vector | 10 / 10 / 0.870 / 38 | 10 / 7 / 0.883 / 32 |
| V2 filter+rerank | 9 / 9 / 0.720 / 39 | 10 / 6 / 0.695 / 33 |
| V3 hybrid BM25 | 9 / 9 / 0.725 / 39 | 10 / 6 / 0.875 / 34 |

Победитель S1/S2: V1 → **S1** (coverage 10 vs 7), V2 → **S2** (hit 9 vs 10),
V3 → **S2** (hit 9 vs 10), итог **S2 2:1**. При этом суммарный coverage
S1 28/30 против S2 19/30, а MRR sum 23.150 против 24.533 — S2 чаще даёт
хотя бы один required-чанк, но реже полный набор. Подробности и per-question
таблицы — `reports/day23-comparison.md`, машинные данные —
`reports/day23-results.json`.

`vector-filter-rerank` при threshold 0.35 не отфильтровал ни одного кандидата
(`filtered_out_total=0`): минимальная `vector_similarity` в top-5 — 0.382,
порог ниже всех кандидатов. На этой матрице V2 отличается от V1 только
переупорядочиванием heuristic rerank.

## 5. Host API, run state и UI bundle

Запуск отдельного DSH-профиля (не `:3080`):

```bash
cd day23_rag_rerank_dsh
export DSH_HOME="$PWD/.dsh-home" \
       RERANK_RUNNER_HOME="$PWD/runner" \
       RERANK_QUESTIONS_FILE="$PWD/runner/questions.json" \
       RERANK_INDEX_DIR_S1="$PWD/../day21_document_indexing/data/index-s1" \
       RERANK_INDEX_DIR_S2="$PWD/../day21_document_indexing/data/index-s2" \
       EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"
./scripts/bootstrap.sh
dsh --profile rerank-lab --no-open --port 3084
```

Проверено по HTTP:

- `GET /` — 200, 38 218 байт; plugin bundle из boot graph — 200, 2 047 319 байт,
  содержит `Rerank Lab`, `candidatePool`, `preTopK`, `postTopK`,
  `similarityThreshold`, S1/S2 и `rerank-lab/api`.
- `GET /rerank-lab/api/status` — 200; S1/S2 `available=true` (98/99 чанков,
  bge-m3, dim 1024), 10 вопросов (только ids), `liveLlmPermitted=false`.
- `GET /rerank-lab/api/questions` — 200; 10 вопросов, только id/type/difficulty
  и счётчики gold, без текста вопросов и expected answer.
- `POST /rerank-lab/api/run` — 202, `runId=373eaa41-1792-4142-9148-df675140261e`,
  `totalItems=60`; polling до `completed`, `60/60`, 6 агрегатов, `errors=[]`.
- Агрегаты Host run совпадают с прямым Java batch по всем метрикам
  (`hostAggregatesMatchJavaBatch=true`; расходятся только `duration_ms`,
  потому что это отдельные прогоны).
- Summary `$DSH_HOME/rerank-lab/runs/<runId>.json` содержит только
  `config/progress/aggregates/winner/rewrite/errorCodes`; нет `items`,
  `questions`, `rewritten_queries`, текстов ответов.
- Негативные проверки: неверный top-K → `400 config_invalid`; `POST /rewrite`
  без `RERANK_ALLOW_LIVE_LLM=1` → `403 rewrite_not_permitted`; `DELETE /status`
  → `405` с `Allow: GET`; cancel завершённого run → `409 run_terminal`;
  невалидный runId → `400 run_id_invalid`.
- Остановка DSH: Java-retrieval-процесс завершился, `:3084` освобождён,
  посторонних процессов не осталось. `:3080` до и после проверки отвечал
  `401` (не тронут).

Браузерный клик-тест панели не автоматизировался: проверены загрузка bundle,
наличие в нём контролов и все API-вызовы, которые панель делает.

## 6. Git privacy

```bash
cd "AI Advent Challenge"
git check-ignore -v day23_rag_rerank_dsh/.dsh-home/... \
  day23_rag_rerank_dsh/data/... day23_rag_rerank_dsh/runner/target/... \
  day23_rag_rerank_dsh/runner/.m2-local/... day23_rag_rerank_dsh/node_modules/... \
  day23_rag_rerank_dsh/.env
```

- `.dsh-home/`, `data/`, `node_modules/`, `dist/`, `runner/target/`,
  `runner/.m2-local/`, `.env*`, модели и индексы покрыты `.gitignore`.
- `git status --porcelain -uall day23_rag_rerank_dsh | grep -E
  '\.dsh-home|\.m2-local|/target/|/data/|\.env|\.onnx|credentials|\.log'` → **0**.
- `git ls-files day23_rag_rerank_dsh` → **0** (каталог untracked, ничего не
  добавлялось в индекс).
- HEAD остался `9f910db Add Day 22 demo video and update course index`;
  `git status -sb` — `main...origin/main` без ahead; `git commit`/`git push`
  не выполнялись.
- `day22_rag_query_dsh` и `day22_rag_query`: файлов новее старта Day 23
  (2026-12-03 01:27) — **0**; содержимое не менялось.
- DSH boot создал в git-ignored `.dsh-home/` локальный `.credentials.yaml`
  (161 B) и `.anonymous-user-id`; в Git candidates они не попадают.
  После проверки `.dsh-home` удалён, чтобы не оставлять credentials и runtime
  в рабочем каталоге; `scripts/bootstrap.sh` создаёт его заново.

## 7. Что не проверено

1. **Live query rewrite / LLM** — не вызывался: нужно отдельное разрешение
   капитана. Проверены только offline stub, строгая валидация и отказ
   `403 rewrite_not_permitted` при выключенном gate. V4 в реальной матрице
   отсутствует.
2. **Браузерный рендер и клики панели** — автоматизации нет; проверены
   HTTP-загрузка bundle, наличие контролов в bundle и все API-вызовы.
3. **Статистическая значимость** — 10 вопросов, один вопрос = 10 п.п.;
   выводы не обобщаются за пределы этого корпуса и двух индексов Day 21.
4. **Влияние threshold/candidatePool** — один прогон на фиксированных
   параметрах; зависимость не исследовалась.

## Артефакты

- `reports/day23-comparison.md` — сравнительный отчёт (агрегаты, per-question,
  S1 vs S2, ограничения).
- `reports/day23-results.json` — машинно-читаемые агрегаты, per-item chunk ids
  и метрики, offline synthetic-проверки, список проверок.
- Временные запросы/ответы матрицы и helper'ы — только в `/tmp/day23-verify`,
  в проект не добавлялись. DSH-сервер остановлен.

## 8. Дополнение v2: ручной чат с panel config

Добавлены preset `rerank-lab-chat`, scoped `rerank_search`, Host
`POST /chat-search` и Java `POST /context`. Проверка 2026-12-03:

- `npm test` — **58/58**, `npm run check` — exit 0;
- `cd runner && mvn -o test` — **51/51**, BUILD SUCCESS;
- profile dump содержит `rerank-lab-chat` и `@ilyalivingstone/dsh-rerank-chat`;
  import plugin из profile node_modules успешен;
- isolated DSH_HOME, Web `:3085`: UI bundle 200 и содержит `Ручной чат`,
  `chatVariant`, `chatIndex`, `rerank_search`;
- live local Host→Java без LLM: сохранены V2/S2 с `candidatePool=30, preTopK=6,
  postTopK=3, threshold=0.65`; `/chat-search` вернул именно эти variant/index/
  params, 0 hits после реального фильтра;
- затем сохранены V3/S1 с `20/4/2/threshold=0.9`; tool `rerank_search` через
  настоящий Host вернул 2 hits, `variant=hybrid-bm25`, `index=s1` и текст чанков;
- текст не выводился в проверочный лог и не добавлялся в matrix summary/Git;
  тестовый DSH и Java остановлены, изолированный DSH_HOME и `/tmp` удалены;
  работающие пользовательские `:3084` и основной `:3080` не останавливались.

Реальный LLM-ответ в чате и live V4 rewrite отдельно не запускались; механика
rewrite проверена Node fake и Java offline-тестами.

### chatQueryMode (v3)

Добавлен выбор режима запроса в tool:

- `agent` — используется необязательный аргумент `query`, который сформировала
  модель;
- `original` — tool читает последнее `user/message` с `source.kind=user` из
  `exec.agent.session`, игнорируя query модели.

Проверки: `npm test` — **65/65**, `npm run check` — exit 0; Host-тест
подтвердил, что в `original` Java получает исходный текст, а не
переформулированный query; tool-тесты проверяют извлечение human-сообщения,
работу без аргумента query, отсутствие synthetic-контекста и схему без
`query` в original-режиме. Плагин перерегистрирует schema при смене режима
(config poll 250 мс), поэтому новый чат/перезапуск не требуется. Реальный
DSH tool-call с этим режимом в браузере не автоматизирован.

### Eager warm-up

Java-сервис теперь стартует при загрузке Host-плагина, не дожидаясь первого
`/run` или `rerank_search`.

- `warmupNow()` открывает все доступные S1/S2; если сервис уже открыт с
  надмножеством индексов, последующий run с подмножеством переиспользует его
  без перезапуска;
- status отдаёт `warmup.state = starting|ready|failed|unavailable`, список
  индексов и timestamps; панель опрашивает status раз в секунду, пока идёт
  прогрев;
- isolated smoke на `:3085`: `warmup.state=ready`, индексы `s1,s2`,
  фактическое время прогрева **~9.7 s**; Web UI был доступен раньше;
- `npm test` после изменения — **64/64**, `npm run check` — exit 0;
- smoke-сервер и Java-child остановлены, `:3085` свободен; `:3080`/`:3084`
  не трогались.
