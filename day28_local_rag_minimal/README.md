# Day 28 minimal — Local LLM + RAG на minimal gateway

Второй вариант Day 28: **минимальный DSH-профиль** (`@deepseek-ai/dsh-sdk-minimal`,
без `dsh-web-app`, без client/right-sidebar и React-бандла) с собственным
HTTP/SSE gateway на `:3096` и RAG-пайплайном из `day28_local_rag`.

Главный результат — **автоматическая HTML-таблица** на статической странице:
10 control (`q01…q10`) и 5 traps (`tr01…tr05`) в колонках `LOCAL qwen3.5:4b` /
`CLOUD deepseek-flash`, плюс отдельная таблица context variants
(`full`/`topk3`/`truncate`/`extractive`). Таблица строится из live-прогонов
по **публичному учебному корпусу** и не содержит данных рабочего проекта.

Контракт архитектуры: [`docs/day28-minimal-contract.md`](docs/day28-minimal-contract.md).
Публичный индекс и датасеты: [`public-index/README.md`](public-index/README.md).

## Что переиспользовано

- **Runtime-база** — minimal gateway Day 27: `sdk-minimal`, локальный Ollama
  route, один собственный Host-плагин, Day27-совместимый agent lane
  (`agents.create` / `agent.followup` / `agent.cancel`).
- **RAG** — Java retrieval runner (JDK 21) на **публичном** Day 21-style
  индексе `public-index/data/index-s1|s2`, native Ollama `qwen3.5:4b`
  (`think:false`, `num_ctx=8192`, `num_predict=2048`, `temperature=0`), strict
  schema, literal quotes, retry max 2, стратегии
  `full`/`topk3`/`truncate`/`extractive`, cloud — только явный gate.
- **Корпус** — 12 публичных README учебного проекта: 101 945 символов,
  56.64 стр. экв., s1 139 чанков, s2 135 чанков, bge-m3 dim 1024.
- **Датасеты** — `public-index/datasets/`: 10 control + 5 trap с gold нового
  индекса; старые датасеты рабочего проекта в приложении не используются.

Day 27, Day 28 и другие проекты **не изменяются**. Runtime не импортирует их
модули; bge-m3 и Day 21 CLI используются read-only.

## Быстрый старт

```bash
cd day28_local_rag_minimal
export JAVA_HOME="$(/usr/libexec/java_home -v 21)"
./public-index/build.sh         # один раз: публичный корпус + s1/s2
./scripts/bootstrap.sh
./scripts/dev.sh                  # 127.0.0.1:3096, isolated DSH_HOME
```

`scripts/dev.sh` сам выставляет `DSH_HOME=$PWD/.dsh-home`,
`DAY28_INDEX_DIR_S1/S2`, `EMBEDDING_MODEL_PATH` и dummy `OLLAMA_API_KEY`.
Cloud overlay подключается только при `DAY28_ALLOW_CLOUD=1`.

Для **live cloud baseline** дополнительно нужен ключ DeepSeek в environment
процесса (в файл проекта его писать не надо):

```bash
DEEPSEEK_API_KEY='…' DAY28_ALLOW_CLOUD=1 ./scripts/dev.sh
```

Без `DAY28_ALLOW_CLOUD=1` кнопка cloud отключена. Если gate открыт, но ключа
нет, сценарий честно завершается `cloud_unavailable` / `MISSING_CREDENTIAL`;
импортированные cloud-результаты при этом остаются видимы как исторические.

Остановка только этого runtime и его Java-child:

```bash
./scripts/stop.sh
```

`:3080`, `:3089`, `:3095`, Ollama и чужие DSH не останавливаются.

## Что на странице

- Обычный чат слева/по центру и боковая панель «Local RAG» справа.
- В composer есть переключатель **`RAG: off` / `RAG: on`**. `off` — быстрый
  Day27-чат без retrieval; `on` — free-form вопрос идёт в `/rag/ask`, то есть
  retrieval + strict local answer. RAG-сообщение стримит сырой черновик (`draft`) с пометкой
  «не проверено», затем заменяет его финальным ответом после strict-проверки; в
  pending-пузыре идёт счётчик секунд.
- Кнопки: `local-control`, `local-traps`, `context-variants`, cloud (disabled
  при закрытом gate), cancel/clear и «Результаты».
- При нажатии сценария текущий вопрос **сразу** появляется в чате как
  `item-start`; рядом видно `готово 0/10 · сейчас q01`. Локальная генерация на
  CPU может идти 1–5 минут на вопрос, поэтому `0/10` означает «завершено
  ноль», а не «сценарий не запустился».
- После завершения item ответ и источники появляются в том же чате из
  in-memory detail. При отмене pending-вопрос помечается отменённым.
- Итоговая таблица показывает **live-прогон по публичному корпусу**. Если
  импортированного Day 28 отчёта нет, таблица остаётся честно пустой до
  завершения сценариев; приватный рабочий baseline не подставляется.
- Вывод — не разметка «этот вопрос local, этот cloud», а матрица
  применимости: локальная LLM, облачная, гибрид и режим без генерации, с
  условиями и ограничениями каждого. Числа local/cloud остаются в summary.

## API

Корень: `http://127.0.0.1:3096`. Только loopback.

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/health` | gateway/agent/RAG/индексы/Ollama/import |
| GET | `/metrics` | lifecycle и счётчики run/smoke/import |
| GET | `/events` | SSE: `hello`, `run-start`, `item-start` (текущий вопрос для чата), `item`, `progress`, `run-complete`, `import`, `error`; agent lane — `state`/`delta`/`done`/`cancelled`/`failure` |
| GET | `/day28-minimal/api/status` | конфиг, индексы, cloud gate, import, scenario counts |
| GET/POST | `/day28-minimal/api/config` | `index`, `abstainThreshold`; pinned `numCtx`/`maxTokens` |
| GET | `/day28-minimal/api/questions` | id/kind/type/difficulty/expectedStatus, без текстов |
| GET | `/day28-minimal/api/scenarios` | 4 сценария + cloud availability |
| GET | `/day28-minimal/api/results?view=auto\|imported\|live` | модель таблиц (§7.8) |
| POST | `/day28-minimal/api/runs` | `{scenario,config?}` → 202; один активный run |
| GET | `/day28-minimal/api/runs` | последние summary |
| GET | `/day28-minimal/api/runs/{runId}` | прогресс/items/aggregates/gates |
| GET | `/day28-minimal/api/runs/{runId}/detail/{itemId}` | in-memory detail (после restart/import — 404) |
| POST | `/day28-minimal/api/runs/{runId}/cancel` | отмена после текущего вызова |
| POST | `/day28-minimal/api/rag/ask` | free-form RAG: `{"text":"…"}` → answer/sources/quotes |
| POST | `/day28-minimal/api/rag/ask/stream` | тот же RAG, SSE: `hello`, `prefill`, `draft-reset`, `draft`, `final` |
| POST | `/day28-minimal/api/smoke` | короткий реальный smoke, `{"questionId":"q03"}` по умолчанию |
| GET | `/day28-minimal/api/smoke/{id}` | public item без текста |
| GET | `/day28-minimal/api/smoke/{id}/detail` | question/answer/quotes из памяти |
| POST | `/day28-minimal/api/import` | повторный импорт, `{force:true}` |
| POST | `/day28-minimal/api/manual-review` | `{runId,itemId,verdict,score}` для live-run |
| POST | `/day28-minimal/api/clear` | live; `{all:true}` — ещё и импорт |
| POST | `/agent/chat`, `/agent/cancel` | Day27 lane |

## Публичный корпус и датасеты

Проверки: `node scripts/check-datasets.mjs` и `GET /results?view=live`.

| Проверка | Значение |
|---|---|
| корпус | 12 README учебного проекта, 101 945 символов, 56.64 стр. экв. |
| индексы | s1 139 chunks / s2 135 chunks, bge-m3 dim 1024, L2 |
| control / trap | 10 / 5 |
| gold | required chunk id присутствует в s1 и s2 для каждого control |
| traps | `absent_terms` отсутствуют в обоих индексах |
| import | публичный отчёт появляется только после live-прогона; приватный baseline не подставляется |

`/results.consistency` считает значения из данных и возвращает `{ok:true}`;
при расхождении — `ok:false` + `diffs`, UI показывает предупреждение.

## Проверки

```bash
npm test                       # Node: pipeline/schema/quotes/retry, run lifecycle,
                               # cancel, API, table-model/render/privacy
npm run check                  # syntax всех ESM-файлов
npm run check:datasets         # 10/5, gold s1/s2, trap absent_terms
npm run check:indexes          # s1 139 / s2 135, dim 1024, l2
npm run check:privacy          # нет текстов вопросов/ответов/цитат в store/JSON/HTML
npm run check:cleanup          # :3096 свободен, Java orphan нет
npm run check:java             # mvn -o test (JDK 21, offline Maven cache)
```

Java-кэш: проект не копирует `.m2-local`. `runner/.mvn/maven.config`,
`scripts/check-java.sh` и `DAY28_MAVEN_REPO` переиспользуют существующий
offline-кэш Day 28 read-only; ничего не скачивается. Явный override:
`mvn -o -Dmaven.repo.local=<path> test`.

## Проверка retrieval (факт)

На публичном `s1` + bge-m3:

- запрос q03 нашёл gold-чанк `b07a4a348b21f711`
  (`docs/day21-README.md > Индексы`) **на первом месте**;
- top-5 состоит только из публичных README учебного проекта;
- это проверяет новый corpus + Lucene + bge-m3 без приватного индекса.

Полный локальный `local-control` на CPU идёт десятки минут;
он запускается отдельной кнопкой, а не подставляется историческим отчётом.

## Вывод: применимость режимов

Это тот же вывод, который строится в модальном окне «Результаты»
(`answers.conclusion.applicability`). Он не выбирает режим для отдельного
вопроса, а фиксирует классы задач.

| Режим | Когда уместен | Ограничения |
|---|---|---|
| **Локальная LLM** | Приватные данные, офлайн/on-prem, пакетные и фоновые задачи, небольшой QPS, факты с обязательными цитатами, когда минуты задержки допустимы. | CPU даёт минуты на вопрос; 4B слабее cloud на составных вопросах, длинном контексте и traps. |
| **Облачная LLM** | Интерактивный чат, сложные многошаговые вопросы, длинный контекст, высокое качество и скорость, много пользователей. | Данные и контекст уходят провайдеру; зависимость от сети, квот и стоимости токенов. |
| **Гибрид** | Интерактивный RAG по приватным документам: retrieval/индекс и цитаты локально, генерация в облаке; или локальный черновик + облачная проверка. | В облако уходит найденный контекст; нужен контроль того, какие чанки разрешено отправлять. |
| **Без генерации** | FAQ, поиск фактов, мгновенные цитаты и источники, когда ответ нужен за миллисекунды и не нужен связный текст. | Нет синтеза и пересказа; сложные вопросы с объединением нескольких фактов остаются человеку или LLM. |

Числа `local/cloud` в summary — это агрегаты замеров, а не рекомендация
«для qNN брать local, для qMM — cloud». Для текущего CPU-профиля практический
вывод: local пригодна для приватного/фонового RAG, cloud — для интерактивного
качества, гибрид — компромисс по latency и приватности, extractive — для
мгновенных фактов без генерации.

### Практический вывод по текущему замеру

- **Интерактивный RAG / чат** — cloud или гибрид. Local 4B на CPU даёт минуты
  задержки и 4/10 против 7/10 у cloud.
- **Приватные/офлайн-данные, пакетная обработка** — local. Но это должен быть
  фоновый сценарий с ручной проверкой: на 5 traps local дал 0/5 abstain.
- **Чувствительность к выдумкам** — одного strict-профиля недостаточно: в этом
  прогоне и local, и cloud дали 0/5 abstain на traps. Нужен отдельный guard,
  порог или человек в контуре.
- **Гибрид** — лучший компромисс для интерактива: retrieval/цитаты локально,
  ответ в облаке; в облако уходит только найденный контекст.
- **Extractive** — FAQ и мгновенные факты; не заменяет синтез.
- **GPU** ускоряет те же 4B, но не улучшает качество; для качества нужен 7B/14B
  или cloud.

## Результаты (GPU-прогон)

Полный публичный benchmark на **RTX A4000 16 ГБ**, `qwen3.5:4b`, 70 items,
общее время **~9 минут**. Это live-прогон, не импорт; basis — `semantic`, ручная
разметка не выполнялась.

### Сводная таблица

| Режим | Контекст, tok | Формат · цитаты | Abstain · фейк | Ретраи · исч. | Верно | Время |
|---|---|---|---|---|---|---|
| **local · control ×10** | да · 10/10 · ≤3422/6144 | 9/9 ok · 18/24 | — | 12 · 1 | **4/10** | 9.0 с |
| **cloud · control ×10** | да · 10/10 · ≤3233/6144 | 10/10 ok · 23/23 | — | 1 · 0 | **7/10** | 4.0 с |
| **local · traps ×5** | да · 5/5 · ≤2987/6144 | 1/1 ok | 0/5 · 0/5 | 8 · 4 | — | 1.2 с |
| **cloud · traps ×5** | да · 5/5 · ≤2943/6144 | 5/5 ok | 0/5 · 0/5 | 0 · 0 | — | 1.4 с |

`fit` — чанки+вопрос в бюджете 6144 tok; `формат` — schema+цитаты verified;
`исч.` — ретраи исчерпаны; корректность traps — в колонке `Abstain`.

### Context variants

| Стратегия | Верно | Потеряно vs full | Добавлено vs full | Статус |
|---|---|---|---|---|
| **full · baseline** | 4/10 | — | — | полный |
| **topk3** | 5/10 | — | — | полный |
| **truncate** | 3/10 | — | — | полный |
| **extractive** | 3/10 | — | — | полный |

### Агрегаты вывода

- Замер: control local **4/10**, cloud **7/10**; traps local **0/5**, cloud
  **0/5**; задержка local **9.0 с**, cloud **4.0 с**.
- Причины: ретраи **12/8/1**; **5** ответов упёрлись в лимит ретраев
  (schema/format); local 9.0 с против cloud 4.0 с (**×2**).
- Это агрегаты, а не выбор режима для отдельного вопроса. Применимость режимов
  — в разделе ниже.

### Времена по сценариям

| Сценарий | Items | Время |
|---|---:|---:|
| `local-control` | 10 | ~1.5 мин (q01 cold 44 с, далее ~5–9 с) |
| `local-traps` | 5 | ~30 с |
| `cloud` | 15 | ~1 мин |
| `context-variants` | 40 | 5 мин 14 с |
| **всего** | **70** | **~9 мин** |

## Ограничения minimal (честно)

- Base-профиль не содержит cloud-адаптера: live cloud возможен только с
  `DAY28_ALLOW_CLOUD=1` + overlay + credentials; иначе 503/403, без выдуманных
  чисел.
- Импорт исторический (Day 28, 2026-12-10), не новый прогон; текущий GPU-прогон
  является live.
- Context variants в GPU-прогоне полные: full 4/10, topk3 5/10, truncate 3/10,
  extractive 3/10.
- Нет auth: gateway только loopback; наружу — лишь reverse proxy (вне minimal).
- Статика без React/бандлера; клиентский рендер использует ту же модель
  `/results`, что и server-render.

## Границы

- Не менять `day21_document_indexing`, `day22…day27`, `day28_local_rag`.
- Не качать модели/ПО, не делать `ollama pull`, не использовать Java 25;
  Maven только `-o`.
- Не коммитить и не пушить; видео — открытый пункт (сдаёт капитан/пользователь).
