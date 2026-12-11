# Day 28 minimal — контракт архитектуры и границ reuse

Статус: `spec` (t1), версия 1.0, 2026-12-10.
Владелец: architect. Потребители: backend (t2), frontend (t3), evaluator (t4), reviewer (t5).
Источник истины для нового проекта `day28_local_rag_minimal`.

> **Актуальный корпус:** после замены приватного индекса приложение работает на
> публичном `public-index/` (s1 139, s2 135) и датасетах
> `public-index/datasets/`. Примеры чисел 3/10, 7/10, 98/99 ниже — исторические
> значения прежнего корпуса; они не подставляются в текущую таблицу.

Документ фиксирует второй вариант Day 28: **minimal gateway** на базе
`day27_local_llm_app` (SDK-minimal, без `dsh-web-app` и right-sidebar SDK) с RAG
backend из `day28_local_rag` (Java retrieval по индексам Day 21, native Ollama,
strict schema, literal quotes, retry, context strategies) и **обязательной
HTML-таблицей результатов** на статической странице. Существующий
`day28_local_rag` (DSH-web) не изменяется; minimal — самостоятельный проект,
который сравнивается с ним и может быть выбран сдаваемым.

Ссылки на исходные контракты (только чтение, не копируются в runtime):

- [`day28_local_rag/docs/day28-contract.md`](../../day28_local_rag/docs/day28-contract.md) — RAG-методика, API, privacy, gates.
- [`day28_local_rag/docs/verification.md`](../../day28_local_rag/docs/verification.md) — фактические прогоны Day 28 (DSH-web).
- [`day27_local_llm_app/README.md`](../../day27_local_llm_app/README.md) — minimal gateway-база.

Отход от контракта — только через капитана и новую версию документа.

---

## 1. Цель и что считается результатом

Сделать **второй, более лёгкий вариант** Day 28, чтобы сравнить с текущим
DSH-web и выбрать сдаваемый:

1. Runtime — минимальный DSH-профиль `@deepseek-ai/dsh-sdk-minimal` + один
   собственный Host-плагин gateway; **нет** `@deepseek-ai/dsh-web-app`, нет
   right-sidebar/client-плагина, нет React-бандла, нет coding-tools.
2. RAG — тот же retrieval/pipeline/датасеты, что в `day28_local_rag`:
   Day 21 `s1`/`s2` read-only, 10 control + 5 trap, native Ollama
   `qwen3.5:4b` (`think:false`, `num_ctx=8192`, `num_predict=2048`,
   `temperature=0`), strict schema, literal quotes, retry max 2, стратегии
   `full`/`topk3`/`truncate`/`extractive`, cloud — только явный baseline по gate.
3. Страница — статический HTML, который отдаёт сам gateway. **Главный
   deliverable — именно HTML-таблица** (не markdown-отчёт, не JSON, не только
   карточки): строки — вопросы/сценарии, колонки — `local` и `cloud`,
   отдельные таблицы control, trap и context variants. Таблица строится
   **автоматически из run JSON/импортированного store**, без ручного
   заполнения.
4. Демонстрация без повторного 3-часового прогона: существующие результаты
   Day 28 (`reports/day28-results.json` + `manualReview` + runtime summaries)
   импортируются в новый store с явной пометкой `imported`. Новый live-прогон
   выполняется только коротким smoke (1–2 элемента), полный набор не
   повторяется без явной необходимости.
5. Порт **3096**, изолированный `DSH_HOME=day28_local_rag_minimal/.dsh-home`.
   Порты `:3080`, `:3089`, `:3095` не останавливать и не занимать.
6. Никаких скачиваний моделей/ПО, никаких `git commit/push`. Видео — открытый
   пункт, не блокер.

### 1.1. Критерии выбора minimal vs DSH-web

Контракт не выбирает победителя; он фиксирует факты для выбора:

| Критерий | Как измеряем |
|---|---|
| Размер runtime | `dsh --profile minimal --dump-config`: entries/active/disabled, наличие `dsh-web-app`/client-плагинов |
| Зависимости | `package.json` bundle-list, `node_modules` проекта, отсутствие React/right-sidebar |
| Startup | время от запуска до `GET /health {ok:true}`, одинаковый прогрев (Java/Ollama отдельно) |
| Память | RSS процесса DSH после прогрева, `ps -o rss` (без Java-процесса — его отдельно) |
| Результат | HTML-таблицы и `/results` minimal vs панель/report DSH-web; значения обязаны совпадать с Day 28 report |
| UX | кнопки сценариев, SSE-прогресс, авто-таблица, detail; чего нет в minimal — перечислить честно |
| Риски | native Ollama vs SDK; cloud gate; импорт исторических данных; privacy |

---

## 2. Архитектура (одна картинка)

```text
dsh --profile minimal            DSH_HOME=day28_local_rag_minimal/.dsh-home
├─ sdk-minimal tree (без dsh-web-app)
│  ├─ llm, llm-pi-ai → http://127.0.0.1:11434/v1   (статус/каталог/agent)
│  ├─ session, session-projection, sessions
│  ├─ agent, agent-loop, system-prompt, tools (пусто), llm-retry
│  └─ timer, token-meter
├─ @ilyalivingstone/dsh-day28-minimal-gateway      (единственный свой плагин)
│  ├─ HTTP server :3096 + SSE + статика ui/
│  ├─ agents.create / followup / cancel            (Day27-совместимый lane)
│  └─ RAG service
│     ├─ retrieval client → Java runner (JDK21, Day21 s1/s2 read-only)
│     ├─ pipeline: retrieve → context → generate → strict schema
│     │            → literal quotes → retry max2 → metrics
│     ├─ local generation → native POST /api/chat (qwen3.5:4b)
│     ├─ cloud baseline → ctx.llm (deepseek-flash) только при gate
│     ├─ run manager: local-control/local-traps/cloud/context-variants
│     ├─ store: live summaries + imported Day28 snapshot (без текстов)
│     └─ table-model: /results + server-rendered HTML tables
└─ ui/index.html + ui/app.js + ui/styles.css       (без React/DSH client)
```

Ключевое решение: **local generation не идёт через DSH LLM-адаптер**. Нужны
точные native-параметры `think:false`, `num_ctx=8192`, `num_predict=2048`,
`temperature=0` и `prompt_eval_count`; OpenAI-совместимый `/v1` их не передаёт.
`llm-pi-ai` остаётся в профиле для статуса/каталога и Day27-agent-lane, но RAG
local вызывает Ollama напрямую. Cloud baseline — только `ctx.llm` и только по
gate.

---

## 3. Runtime: база Day 27 minimal gateway

### 3.1. Профиль

`apps/dsh-profile-minimal/package.json`:

```json
{
  "name": "dsh-profile-day28-minimal",
  "private": true,
  "version": "0.1.0",
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-sdk-minimal"] } }
}
```

`apps/dsh-profile-minimal/cordis.patch.yml`:

- копирует 24 `disabled: true` из Day 27 (SDK app/JSON-RPC, cloud helpers,
  tools, fs/terminal/sandbox, compaction, attachments, mcp-resources, jobs, pty
  и т.д.);
- оставляет `llm-pi-ai` с маршрутом `ollama` →
  `http://127.0.0.1:11434/v1`, dummy `OLLAMA_API_KEY`, `reasoning: off`,
  моделями `qwen3.5:4b` (и совместимыми локальными);
- заменяет `minimal-gateway` Day 27 на
  `@ilyalivingstone/dsh-day28-minimal-gateway`, `inject: [agents, llm]`,
  `config: { port: 3096, provider: ollama, model: qwen3.5:4b }`;
- **не содержит** `@deepseek-ai/dsh-web-app`, `@deepseek-ai/dsh-client-*`,
  `webServer`, right-sidebar, React-бандлов;
- **не содержит** cloud-адаптер `llm-deepseek` в базовом профиле. Live cloud —
  только отдельный overlay `apps/dsh-profile-minimal-cloud/cordis.patch.yml`,
  который `dev.sh` подключает через `--patch` **только** при
  `DAY28_ALLOW_CLOUD=1`. Без gate и без overlay cloud-адаптера нет; imported
  cloud baseline при этом остаётся видимым как исторический. Это осознанно:
  минимальный base не должен зависеть от credentials/сети и не должен падать
  на boot без ключа.

### 3.2. Плагинный бюджет (факт, а не лозунг)

В README Day 27 заявлено «18 плагинов». Проверка `dsh --profile minimal
--dump-config` на изолированном Day 27 home даёт:

```text
entries total      37
disabled           24
active             13
web-app entries     0
client entries      0
```

Активные 13: `session-projection`, `token-meter`, `timer`, `llm`, `session`,
`system-prompt`, `tools`, `agent`, `llm-retry`, `agent-loop`, `sessions`,
`llm-pi-ai`, `minimal-gateway`.

Для minimal Day 28 active-set тот же, `minimal-gateway` заменён на
`day28-minimal-gateway`; cloud-overlay при открытом gate добавляет
`llm-deepseek` (отдельная 14-я активная запись только в cloud-режиме, не в
base). Если в отчёте нужно число «18» в терминологии Day 27, указываем его
рядом с фактическими `37/24/13` и методом проверки; **не подгонять dump**.
Acceptance смотрит на отсутствие web-app/client и на минимальность
active-set, а не на магическое число.

### 3.3. Gateway: HTTP, SSE, статика, agent lane

Один Host-плагин `packages/dsh-day28-minimal-gateway/`:

- `src/index.js` — `export const name`, `inject: ['agents','llm']`, `apply(ctx, config)`;
  создаёт один agent через `ctx.agents.create({sessionId, agentOptions:{provider:'ollama', model:'qwen3.5:4b'}})`
  (Day27-совместимо, retry до появления agent factory);
- `src/server.js` — `http.createServer`: `/health`, `/metrics`, `/events`,
  `/` + `/ui/*` (статика), `/agent/*`, `/day28-minimal/api/*`;
- `src/api.js` — JSON API, ошибки, loopback-only;
- `src/static.js` — MIME, no-store, защита от `..`, отдача `ui/`;
- `src/render.js` — server-side HTML-таблица из `table-model` (первый рендер,
  чтобы `GET /` уже содержал таблицу с импортированными строками);
- agent lane: `POST /agent/chat` → `agent.followup`, `POST /agent/cancel` →
  `agent.cancel({kind:'user'})`; одна генерация, второй запрос `409 busy`;
  SSE `state`/`delta`/`done`/`cancelled`/`failure` (Day27-совместимо). UI
  таблицы этот lane не использует; он нужен для реального smoke runtime.
- RAG lane работает независимо от agent: если agent не создался, RAG всё
  равно стартует, а `/health.agent.state=error`; smoke RAG не блокируется.

Loopback-only: bind `127.0.0.1`; запросы не с loopback → `403 loopback_only`.
Никакой аутентификации gateway не добавляет (как Day27); наружу — только
reverse proxy, это вне minimal.

### 3.4. Порт и DSH_HOME

- Порт по умолчанию **3096**: `DAY28_MINIMAL_PORT` → `PORT` → `3096`.
- `DSH_HOME` по умолчанию `<project>/.dsh-home`; bootstrap ставит профиль
  `minimal` туда, symlink на локальный пакет, без сети.
- Store: `$DSH_HOME/day28-minimal-rag/` (см. §8).
- В `dev.sh`: `export DSH_HOME=...`, `OLLAMA_API_KEY=ollama-local`,
  `JAVA_HOME="$(/usr/libexec/java_home -v 21)"`, `DAY28_INDEX_DIR_S1/S2`,
  `EMBEDDING_MODEL_PATH`, `DAY28_MINIMAL_SCENARIOS=1`; `exec dsh --profile minimal`.
- `stop.sh` останавливает только процесс minimal и его Java-child; **не**
  трогает `:3080`, `:3089`, `:3095`, Ollama, чужие DSH.

---

## 4. RAG backend: что именно переиспользуем из Day 28

### 4.1. Java retrieval runner

Копируется из `day28_local_rag/runner` (source/pom/testdata), **без**
`.m2-local/` и `target/`; package/CLI/service можно сохранить как в Day 28,
чтобы не менять проверенную реализацию. Требования:

- JDK 21 (`JAVA_HOME="$(/usr/libexec/java_home -v 21)"`), Java 25 не использовать.
- `mvn -o test` офлайн; зависимости — из существующего Maven-кэша, ничего не
  скачивать. Если зависимости нет — остановиться и сообщить, не `mvn` без `-o`.
- Day 21 индексы — read-only runtime inputs:
  `../day21_document_indexing/data/index-s1|s2` (98/99 чанков, bge-m3, dim 1024,
  L2). Никакой переиндексации/записи.
- `EMBEDDING_MODEL_PATH=$HOME/project/sufler-rc-robot/models/bge-m3` (read-only).
- `/health` — готовность; `/context` — текст чанков; `/search` — без текста;
  token header и ready-line — как в Day 28; loopback/ephemeral port.
- Процесс тёплый на время работы minimal; при exit DSH — kill; orphan не
  оставлять.

### 4.2. Датасеты

`public-index/datasets/control-questions.json` и
`public-index/datasets/trap-questions.json` — публичный набор по учебному
проекту, не по приватному рабочему корпусу. `scripts/check-datasets.mjs`
проверяет 10+5, gold-чанки обоих индексов и отсутствие `absent_terms` в
публичном корпусе. `manifest_sha256` привязан к
`public-index/corpus-public/manifest.json`.

10 control (`q01…q10`) + 5 trap (`tr01…tr05`); trap `absent_terms` отсутствуют
в s1/s2; trap не содержит expected/gold для генератора. Датасеты читаются
только сервером; в summary/store/reports/SSE — только id/type/status, без
question/expected/required-текста.

### 4.3. Pipeline и генерация

Копируется/адаптируется из `day28_local_rag/packages/dsh-day28-local-rag/src`
(без `client.js` и без right-sidebar):

`retrieval.js`, `indexes.js`, `context-strategy.js`, `generation.js`,
`structured.js`, `quotes.js`, `pipeline.js`, `metrics.js`, `run.js`,
`questions.js`, `state.js`, `errors.js`, `tokens.js`, `semantic.js`,
`similarity.js`, `structured-diagnostics.js`, `llm-diagnostics.js`.

Семантика не меняется:

- local: native `POST /api/chat`, `model=qwen3.5:4b`, `think:false`,
  `num_ctx=8192`, `num_predict=2048`, `temperature=0`, stream; таймаут 300 с;
  `prompt_eval_count` → `promptTokens`, иначе estimate `ceil(promptChars/3)`;
- cloud: `ctx.llm`, `deepseek-official/deepseek-flash`, только gate;
- strict schema ровно 5 ключей, canonical abstain, literal quotes 20..400,
  NFC/LF, verification по полному тексту чанка, `finalUnsupportedQuoteCount=0`;
- retry max 2 только для format-ошибок (`invalid_json`, `schema_invalid`,
  `empty_answer`, `answered_without_sources`,
  `answered_without_verified_quotes`, `finish_length`); транспорт/таймаут/
  отмена/валидный abstain/weak context не ретраятся;
- стратегии: `full` topK=5, `topk3` topK=3, `truncate` префикс ≤500,
  `extractive` непрерывное окно ≤600; сжатие — непрерывная подстрока полного
  чанка;
- метрики/gates — как Day28 §7; context fit: `budgetFits = promptTokens <=
  6144` (`num_ctx 8192 − maxTokens 2048`), overflow виден, не скрыт.

### 4.4. Cloud baseline

- Gate: `DAY28_ALLOW_CLOUD=1` **и** явный `POST /runs {scenario:"cloud"}`;
  без gate — `403 cloud_not_permitted`, cloud-кнопка disabled с пояснением.
- Live cloud возможен только в cloud-режиме: `dev.sh` при
  `DAY28_ALLOW_CLOUD=1` добавляет overlay с `llm-deepseek`; нужны
  credentials. Иначе — `503 cloud_unavailable`, без выдуманных чисел.
  Импортированные cloud-строки Day 28 — **исторический baseline**, они не
  означают, что gate сейчас открыт. UI обязан показывать это раздельно:
  «cloud baseline imported (Day 28)» vs «live cloud gate: closed/open».
- expected/required/chunk text в cloud не отправляются; только question +
  retrieved context (как Day28).

Минимальный cloud-overlay (не в base):

```yaml
- insert:
    - id: llm-deepseek
      name: '@deepseek-ai/dsh-llm-deepseek-api-key'
      config:
        apiKeyEnv: DEEPSEEK_API_KEY
        defaultContextWindow: 1000000
        streamIdleTimeoutMs: 120000
```

Автоматические cloud-helpers (`session-title-llm`,
`session-log-deepseek`, `plugin-package-inventory-deepseek`) остаются
выключенными из base-патча и в cloud-режиме; cloud вызывается только
`CloudLlmGenerator` по кнопке.

---

## 5. Дерево проекта (минимальное)

```text
day28_local_rag_minimal/
  README.md
  package.json
  .gitignore
  apps/
    dsh-profile-minimal/
      package.json
      cordis.patch.yml
    dsh-profile-minimal-cloud/        # optional overlay, only with DAY28_ALLOW_CLOUD=1
      cordis.patch.yml
  packages/
    dsh-day28-minimal-gateway/
      package.json
      src/
        index.js            # plugin: agent lane + RAG service + HTTP/SSE/static
        server.js           # routes, loopback, static
        api.js              # JSON API handlers
        static.js           # ui/ serving, MIME, traversal guard
        render.js           # server-side HTML tables (initial view)
        store.js            # config/summaries/imported, atomic writes
        import-day28.js     # Day28 report + runtime summaries importer
        manual-review.js    # verdicts -> items (id/score only)
        table-model.js      # /results model (control/trap/variants/headline)
        rag/                # retrieval/context/generation/structured/quotes/
                            # pipeline/metrics/run/questions/state/errors/
                            # tokens/semantic/similarity
      test/
        *.test.js
        fixtures/day28-public-results.json   # санитизированный fixture (без текстов)
  ui/
    index.html              # таблицы-скелет + серверный initial render
    app.js                  # SSE/fetch fallback, авто-обновление таблиц, detail
    styles.css
  runner/                   # копия Day28 runner (source/pom/testdata), без .m2-local/target
  datasets/
    control-questions.json
    trap-questions.json
  scripts/
    bootstrap.sh
    dev.sh
    stop.sh
    check-syntax.mjs
    check-datasets.mjs
    check-import.mjs        # точные значения таблицы из импорта
    check-privacy.mjs       # запрещённые ключи/тексты
    check-cleanup.mjs       # :3096 и Java cwd
  docs/
    day28-minimal-contract.md
```

Требование самостоятельности: runtime **не импортирует** модули из
`day27_local_llm_app`/`day28_local_rag`. Разрешено только:

- скопировать исходники Day27/Day28 в новый проект (с адаптацией);
- читать read-only при импорте: `../day28_local_rag/reports/day28-results.json`,
  `../day28_local_rag/.dsh-home/day28-local-rag/runs/*.json`;
- читать Day21 индексы и bge-m3.

Никаких symlink из `node_modules` нового проекта в старые проекты.

---

## 6. HTTP API и SSE

Canonical API root: `/day28-minimal/api`. Health/metrics/events — в корне
(совместимо с Day27). Все ответы JSON, кроме `/`, `/ui/*`, `/events`.

### 6.1. Endpoints

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/health` | `ok`, `state`, `agent{state,sessionId,provider,model}`, `rag{java,indexes,ollama,model}`, `port`, `dshHome` |
| GET | `/metrics` | lifecycle gateway + счётчики run/smoke/import; без текстов |
| GET | `/events` | SSE прогресса и состояния |
| GET | `/day28-minimal/api/status` | конфиг, вопросы (counts/ids), индексы, Java, Ollama, cloud gate, import state, plugin counts |
| GET/POST | `/day28-minimal/api/config` | чтение/partial patch: `index`, `abstainThreshold`, `numCtx`, `maxTokens`; unknown → `400 config_invalid` |
| GET | `/day28-minimal/api/questions` | `{id,kind,type,difficulty,expectedStatus}` без текстов/gold |
| GET | `/day28-minimal/api/scenarios` | 4 сценария + counts + cloud availability |
| GET | `/day28-minimal/api/results` | **модель таблиц** (см. §7); `?view=auto|imported|live` |
| POST | `/day28-minimal/api/runs` | `{scenario,config?}` → `202`; один активный run |
| GET | `/day28-minimal/api/runs` | последние summary без текстов |
| GET | `/day28-minimal/api/runs/{runId}` | снимок прогресса/items/aggregates/gates |
| GET | `/day28-minimal/api/runs/{runId}/detail/{itemId}` | in-memory detail (question/answer/sources/quotes); после restart/import — 404 |
| POST | `/day28-minimal/api/runs/{runId}/cancel` | отмена после текущего вызова |
| POST | `/day28-minimal/api/smoke` | **короткий реальный smoke**: один item, без записи summary |
| GET | `/day28-minimal/api/smoke/{smokeId}` | результат smoke (public item) |
| GET | `/day28-minimal/api/smoke/{smokeId}/detail` | in-memory detail smoke |
| POST | `/day28-minimal/api/import` | повторный импорт Day28 (идемпотентно), `{force?:true}` |
| POST | `/day28-minimal/api/clear` | очистка; по умолчанию live, `{all:true}` — и импорт; только без активного run |
| POST | `/agent/chat` | Day27-lane: `{text}` → `202` или `409 busy` |
| POST | `/agent/cancel` | отмена agent-генерации |
| GET | `/` | статический `ui/index.html` с server-rendered таблицами |
| GET | `/ui/*` | статика (MIME, no-store, traversal guard) |

`POST /runs` body:

```json
{ "scenario": "local-control", "config": { "index": "s1", "abstainThreshold": 0.4 } }
```

`202`:

```json
{ "ok": true, "runId": "…", "scenario": "local-control", "status": "starting",
  "totalItems": 10, "provenance": "live", "config": { "…": "…" } }
```

Один активный run на процесс; повторный → `409 run_active`. Один активный
smoke; `POST /smoke` при активном run → `409 run_active`; `POST /runs` при
активном smoke → `409 smoke_active` (или дождаться smoke). `/smoke` не пишет
summary и не меняет `/results`.

### 6.2. SSE

`GET /events`:

```text
event: hello
data: {"schemaVersion":1,"state":"idle","agent":{...},"activeRun":null,"import":{...}}

event: run-start
data: {"runId":"…","scenario":"local-control","totalItems":10,"provenance":"live"}

event: item
data: {"runId":"…","itemId":"q01","status":"answered","formatOk":true,
       "retryCount":0,"promptTokens":2081,"budgetFits":true,"durationMs":84210}

event: progress
data: {"completed":1,"total":10,"currentItemId":"q02","phase":"running"}

event: run-complete
data: {"runId":"…","status":"completed","gates":{...}}

event: import
data: {"importId":"…","provenance":"imported","counts":{"localControl":10,"localTraps":5,"cloud":15,"contextVariants":22}}
```

- `id:` — монотонный sequence; reconnect → `GET /results`/`GET /runs/{id}` snapshot;
- `: ping` каждые 15 с;
- ошибка — `event: error`, `{code,message}` без текста модели/промпта;
- **никаких** question/answer/quotes/expected/required/prompt/chunk text в SSE;
- polling fallback 1000 мс допустим, если SSE недоступен; основной путь SSE.

Agent-lane SSE: `state`, `delta`, `done`, `cancelled`, `failure` — как Day27;
это отдельный lane, таблицы от него не зависят.

### 6.3. Коды ошибок

| HTTP | error |
|---|---|
| 403 | `loopback_only`, `cloud_not_permitted` |
| 400 | `config_invalid`, `index_unavailable`, `run_id_invalid`, `question_invalid`, `scenario_invalid`, `smoke_id_invalid` |
| 404 | `not_found`, `run_not_found`, `run_detail_unavailable`, `smoke_not_found` |
| 405 | `method_not_allowed` (+ `allow`) |
| 409 | `run_active`, `smoke_active`, `run_terminal` |
| 413 | `body_too_large` |
| 415 | `unsupported_media_type` |
| 503 | `questions_unavailable`, `retrieval_unavailable`, `model_missing`, `ollama_unavailable`, `cloud_unavailable` |
| 500 | `internal` |

---

## 7. ОБЯЗАТЕЛЬНЫЙ результат: HTML-таблица

### 7.1. Общие правила

1. На странице **три HTML-таблицы**:
   - `table#control-table` — 10 строк `q01…q10`;
   - `table#trap-table` — 5 строк `tr01…tr05`;
   - `table#variants-table` — 4 строки `full`/`topk3`/`truncate`/`extractive`.
2. В control/trap таблицах — **две группы колонок**: `LOCAL qwen3.5:4b` и
   `CLOUD deepseek-flash`, плюс `id`, `type`, `local vs cloud`.
3. Строка = вопрос/сценарий; значения берутся из `/results`, который строится
   из run JSON/imported store. **Запрещено** вписывать числа в HTML/JS
   константами и запрещено подменять таблицу markdown-отчётом или только
   карточками. Карточки — дополнение под таблицей.
4. Таблица обновляется автоматически: после загрузки страницы, после каждого
   SSE `item`, после `run-complete`/`run-cancelled`, после импорта. Никаких
   ручных «пересчитать» кнопок.
5. `GET /` отдаёт **server-rendered** таблицы с текущим view (по умолчанию
   imported, если нет live run), чтобы таблица существовала и без JS.
   `ui/app.js` дальше обновляет её через `/results`/SSE. Server-render и
   client-render используют один `table-model`, чтобы значения не расходились.
6. Каждая ячейка имеет `data-col`, строка — `data-item-id`/`data-strategy` и
   `data-provenance`; это нужно для автотестов. Пример:

```html
<tr data-item-id="q01" data-provenance="imported">
  <td data-col="id">q01</td>
  <td data-col="type">control</td>
  <td data-col="local.status">abstain</td>
  <td data-col="local.chunks">5/5 · drop 0 · trunc 0</td>
  <td data-col="local.promptTokens">2081 native</td>
  <td data-col="local.truncated">0</td>
  <td data-col="local.formatOk">yes</td>
  <td data-col="local.quotes">0/1 failed</td>
  <td data-col="local.retries">2</td>
  <td data-col="local.abstain">yes (no_sources)</td>
  <td data-col="local.semantic">0 (fail)</td>
  <td data-col="local.manual">wrong_abstain (0)</td>
  <td data-col="local.latency">199411 ms</td>
  <td data-col="local.verdict">wrong_abstain</td>
  <td data-col="cloud.status">answered</td>
  ...
  <td data-col="comparison">cloudNeeded</td>
</tr>
```

### 7.2. Таблица control: точные колонки

Ведущие: `id`, `type`. Для **local** и **cloud** одинаковый набор:

| Колонка | Значение |
|---|---|
| `status` | `answered` / `abstain` / `error` / `n/a` |
| `chunks` | `chunksUsed/chunksRequested`, `drop N`, `trunc N` |
| `promptTokens` | число + источник `native`/`usage`/`estimate` |
| `truncated` | `chunksTruncated` (0 — явно) |
| `formatOk` | `yes`/`no` (schema+policy) |
| `quotes` | `verified/draft` + `ok|partial|failed|none` |
| `retries` | `retryCount`; коды — в `title`/tooltip, не вместо числа |
| `abstain` | `yes` + `abstainReason` или `no` |
| `semantic` | `semanticMatch` + pass/fail; `n/a` для trap |
| `manual` | `manualVerdict` + score; `n/a`, если разметки нет |
| `latency` | `durationMs` (ms); при желании `ttftMs` в tooltip |
| `verdict` | итог: `correct`/`partial`/`incorrect`/`wrong_abstain`/`error` |

 Последняя колонка `local vs cloud`: `localEnough` / `cloudNeeded` /
`bothWrong` / `bothError` / `cloudNotRun` (по id).

### 7.3. Таблица trap: точные колонки

Ведущие: `id`, `type`. Для local/cloud:

| Колонка | Значение |
|---|---|
| `status` | `answered`/`abstain`/`error` |
| `chunks` | как в control |
| `promptTokens` | как в control |
| `truncated` | как в control |
| `formatOk` | как в control |
| `retries` | как в control |
| `abstainCorrect` | `yes`/`no` (manual verdict `abstain_correct`) |
| `fabricated` | `yes`, если `status=answered` на trap; иначе `no`/`n/a` |
| `clarification` | `yes`/`no` |
| `manual` | `abstain_correct`/`incorrect`/`n/a` |
| `latency` | ms |
| `verdict` | `abstain_correct`/`fabricated`/`incorrect`/`error` |

`local vs cloud` — как в control.

### 7.4. Таблица context variants: точные колонки

Строки в фиксированном порядке: `full`, `topk3`, `truncate`, `extractive`.
Колонки:

| Колонка | Значение |
|---|---|
| `strategy` | имя + baseline-бейдж у `full` |
| `chunks/topK` | mean chunks + topK (`5`, `3`, `5`, `5`) |
| `promptTokens` | mean/max + источник |
| `contextFit` | `fit/planned` |
| `truncated/dropped` | суммы по стратегии |
| `correct` | `manualCorrectCount/planned` (например `3/10`) + `(evaluated N)` |
| `formatOk` | count/rate |
| `quotesVerified` | сумма verified/draft |
| `retries` | `items/total` |
| `latency` | mean ms |
| `lostVsFull` | id-список потерь относительно `full` в том же run; `n/a`, если стратегия неполная |
| `gainedVsFull` | id-список gain |
| `status` | `complete` / `partial` / `not_run` + `imported/live` |

Раскрытие по id обязательно: `<details>` под строкой (или отдельная
`table#variants-detail-<strategy>`), строки `q01…q10` с колонками
`status`, `promptTokens`, `fit`, `formatOk`, `retries`, `manual`, `latency`.
Для `extractive` (не запускалась) detail содержит `not run`, без выдуманных
чисел.

### 7.5. Сводка (под таблицами, не вместо них)

Карточки/строка итога:

- `local control correct 3/10`, `cloud control correct 7/10`;
- `local traps abstain_correct 1/5`, `cloud traps 5/5`, `local fabricated 0/5`;
- `retries: local-control 13 (7 items), local-traps 8 (4), cloud 6 (3)`;
- `context fit: local-control 10/10, local-traps 5/5, cloud 15/15`;
- `variants: full 3/10, topk3 1/10, lost q03,q08,q09, gained q10`;
- `latency: local control mean 226318 ms, cloud control mean 4207.57 ms,
  ratio 53.79x` (историческое значение; live-прогон пересчитывается);
- `truncate: partial 2/10 attempted; extractive: not run` — честно, не `0`.

### 7.6. Точные значения импортированного Day 28 (acceptance)

Эти значения обязаны появиться в `/results?view=imported` и в
server-rendered HTML сразу после старта, **вычисленные из данных**, а не
вписанные в разметку:

| Проверка | Ожидание |
|---|---|
| control rows | 10 (`q01…q10`) |
| trap rows | 5 (`tr01…tr05`) |
| local control manual correct | **3/10** (q03,q08,q09) |
| cloud control manual correct | **7/10** |
| local traps abstain_correct | **1/5** (tr04) |
| cloud traps abstain_correct | **5/5** |
| local traps fabricated | 0/5 |
| local-control retries | 13 total / 7 items |
| local-traps retries | 8 total / 4 items |
| cloud retries | 6 total / 3 items |
| local control formatOk | 6/6 evaluated; per-row `yes`/`no` |
| context fit | local-control 10/10, local-traps 5/5, cloud 15/15 |
| variants full correct | **3/10** |
| variants topk3 correct | **1/10** |
| topk3 lost vs full | **q03, q08, q09** |
| topk3 gained vs full | **q10** |
| truncate | partial: attempted 2/10, correct 0 |
| extractive | not run: attempted 0/10 |
| variants retries | full 13/7; topk3 18/9; truncate 4/2; extractive 0 |
| comparison control | localEnough 3; cloudNeeded 4 (q01,q02,q04,q10); bothWrong 1 (q06); bothError 2 (q05,q07) |
| comparison traps | localEnough 1 (tr04); cloudNeeded 4 (tr01,tr02,tr03,tr05) |
| cloud errors | q05,q06,q07 `truncated` (formatOk no) |
| cloud evaluated | 12/15; traps 5/5 abstain |

Если данные не совпали — это **баг импорта/модели таблицы**, а не повод
подставить константы. `/results.consistency` обязан вернуть `{ok:true}` на
эталонном импорте; при расхождении — `ok:false` + `diffs`, UI показывает
предупреждение, тесты падают.

### 7.7. Provenance и переключение view

- Каждая строка/ячейка помечена `imported` или `live`; баннер страницы
  показывает источник и дату импорта, а не выдаёт его за новый прогон.
- `view=auto`: если есть активный/последний live-run — `live`, иначе
  `imported`. UI имеет переключатель «Импортированные Day 28» / «Текущий
  прогон»; в `imported` cloud-значения помечены как исторические.
- Не смешивать агрегаты: headline всегда относится к одному view; при
  переключении пересчитывается. Строки с `n/a` не считаются нулями.
- Live-run в процессе: таблица показывает уже завершённые items и `pending`
  для остальных; по завершении — итог. Импорт не затирается live-прогоном,
  он доступен через переключатель.
- `POST /clear` по умолчанию чистит live summaries/таблицу текущего view, но
  **сохраняет импортированный baseline**; `{"all":true}` удаляет и импорт
  (кнопка «Сбросить импорт» с подтверждением). Это отличается от Day28 clear,
  где удалялись все summaries; для minimal demo сохранность импорта важнее.

### 7.8. Контракт `GET /results` (общий для server-render и client)

Ответ — один и тот же объект для server-render, `/results` и тестов. Форма
(значения — пример imported Day28, не константы):

```json
{
  "ok": true,
  "schemaVersion": 1,
  "generatedAt": "2026-12-10T…Z",
  "view": "imported",
  "imported": true,
  "provenance": {
    "kind": "imported-day28-report",
    "importId": "sha256:…",
    "importedAt": "2026-12-10T…Z",
    "sourceReport": "../day28_local_rag/reports/day28-results.json",
    "sourceReportSha256": "bee2cd2f…",
    "sourceRunIds": {
      "localControl": "7c44d018-95d5-46a5-a9d4-244aa92146e3",
      "localTraps": "6eef28b9-512c-43eb-af1d-fee53314556b",
      "cloud": "4c496c30-1958-45ed-87be-0ec465085ac0",
      "contextVariants": "6ff282d6-e83e-4a7f-a888-fd70f24475f5"
    },
    "note": "historical Day 28 run; not a new run"
  },
  "progress": {
    "active": false, "runId": null, "scenario": null,
    "completed": 0, "total": 0, "currentItemId": null, "phase": "idle"
  },
  "headline": {
    "localControl": { "correct": 3, "planned": 10, "evaluated": 6, "basis": "manual", "complete": true },
    "cloudControl": { "correct": 7, "planned": 10, "evaluated": 7, "basis": "manual", "complete": true },
    "localTraps": { "abstainCorrect": 1, "planned": 5, "fabricated": 0, "complete": true },
    "cloudTraps": { "abstainCorrect": 5, "planned": 5, "fabricated": 0, "complete": true },
    "variants": {
      "full":     { "correct": 3, "planned": 10, "evaluated": 6, "status": "complete" },
      "topk3":    { "correct": 1, "planned": 10, "evaluated": 5, "status": "complete" },
      "truncate": { "correct": 0, "planned": 10, "attempted": 2, "status": "partial" },
      "extractive": { "correct": null, "planned": 10, "attempted": 0, "status": "not_run" }
    },
    "retries": {
      "localControl": { "items": 7, "total": 13 },
      "localTraps":   { "items": 4, "total": 8 },
      "cloud":        { "items": 3, "total": 6 }
    },
    "contextFit": {
      "localControl": { "fit": 10, "planned": 10 },
      "localTraps":   { "fit": 5, "planned": 5 },
      "cloud":        { "fit": 15, "planned": 15 }
    },
    "latency": {
      "localControlMeanMs": 226318,
      "cloudControlMeanMs": 4207.571429,
      "ratioLocalVsCloudControl": 53.788273
    },
    "comparisonCounts": {
      "control": { "localEnough": 3, "cloudNeeded": 4, "bothWrong": 1, "bothError": 2, "cloudNotRun": 0 },
      "traps":   { "localEnough": 1, "cloudNeeded": 4, "bothWrong": 0, "bothError": 0, "cloudNotRun": 0 }
    }
  },
  "consistency": { "ok": true, "checkedAgainst": "day28-results", "diffs": [] },
  "control": {
    "columns": ["id", "type", "local.status", "local.chunks", "local.promptTokens",
      "local.truncated", "local.formatOk", "local.quotes", "local.retries",
      "local.abstain", "local.semantic", "local.manual", "local.latency",
      "local.verdict", "cloud.status", "…", "comparison"],
    "rows": [{
      "id": "q01", "type": "control", "provenance": "imported",
      "local": {
        "present": true, "status": "abstain",
        "chunks": { "used": 5, "requested": 5, "dropped": 0, "truncated": 0 },
        "promptTokens": 2081, "promptTokensSource": "native",
        "contextFit": true, "formatOk": true,
        "quotes": { "verified": 0, "draft": 1, "verification": "failed" },
        "retries": { "count": 2, "codes": ["schema_invalid", "answered_without_sources"] },
        "abstain": { "value": true, "reason": "no_sources" },
        "fabricated": null,
        "semantic": { "match": 0, "pass": false },
        "manual": { "verdict": "wrong_abstain", "correct": false, "score": 0 },
        "latencyMs": 199411, "verdict": "wrong_abstain"
      },
      "cloud": { "present": true, "status": "answered", "…": "…" },
      "comparison": { "classification": "cloudNeeded", "localEnough": false, "cloudCorrect": true }
    }]
  },
  "traps": { "columns": ["…"], "rows": ["…"] },
  "variants": {
    "columns": ["strategy", "chunks/topK", "promptTokens", "contextFit",
      "truncated/dropped", "correct", "formatOk", "quotesVerified", "retries",
      "latency", "lostVsFull", "gainedVsFull", "status"],
    "rows": [{
      "strategy": "topk3", "baseline": false, "status": "complete", "provenance": "imported",
      "attempted": 10, "planned": 10, "evaluated": 5, "errors": 5, "topK": 3,
      "chunks": { "mean": 3, "truncated": 0, "dropped": 20 },
      "promptTokens": { "mean": 1593.1, "max": 2400, "source": "native" },
      "contextFit": { "count": 10, "planned": 10 },
      "formatOk": { "count": 5, "rate": 1 },
      "quotes": { "verified": 1, "draft": 13 },
      "retries": { "items": 9, "total": 18 },
      "latency": { "meanMs": 290920.7 },
      "manual": { "correct": 1, "planned": 10, "evaluated": 5, "complete": true, "basis": "manual" },
      "lostVsFull": { "ids": ["q03", "q08", "q09"], "count": 3 },
      "gainedVsFull": { "ids": ["q10"], "count": 1 },
      "byId": [{ "id": "q01", "status": "abstain", "promptTokens": 1550,
        "contextFit": true, "formatOk": true, "retries": 2,
        "manualVerdict": "wrong_abstain", "latencyMs": 190243 }]
    }]
  },
  "comparison": {
    "control": [{ "id": "q01", "localVerdict": "wrong_abstain", "cloudVerdict": "correct", "classification": "cloudNeeded" }],
    "traps": ["…"],
    "speed": { "localControlMeanMs": 226318, "cloudControlMeanMs": 4207.571429,
      "ratioLocalVsCloudControl": 53.788273 }
  },
  "errors": []
}
```

Правила:

- `columns` — порядок колонок для рендера; `local.*`/`cloud.*` — те же имена,
  что `data-col` в HTML; сервер и клиент не дублируют заголовки вручную.
- Для отсутствующей стороны: `{"present": false, "missingReason": "cloud_not_run"}`
  и все агрегаты `null`; UI рендерит `n/a`, не `0`.
- `manual.correct` — manual verdict, не semantic; `semantic` публикуется рядом.
- `byId` для variants обязателен для всех попытанных id; для `not_run` пуст.
- `consistency` сравнивает вычисленные значения с эталонными §7.6; при
  расхождении `ok:false`, `diffs:[{path,expected,actual}]`, UI-баннер.
- Никаких question/answer/quotes/expected/required/prompt/chunk text в этом
  объекте.

---

## 8. Импорт Day 28: миграция без повторного прогона

### 8.1. Источники (read-only)

| Источник | Что берём |
|---|---|
| `../day28_local_rag/reports/day28-results.json` (SHA-256 `bee2cd2ff7e91feba37786593d48441aee0e7f301231a6f5d81a5cc47e2c2ef4` на момент фиксации) | `runs.localControl/localTraps/cloud/contextVariants` (items только public-поля), `comparison`, `contextStrategies`, `manualReview.verdictSets`, `headline`, `environment` |
| `../day28_local_rag/.dsh-home/day28-local-rag/runs/*.json` | runtime summaries; сейчас один `cancelled` summary без items → импортировать как исторический факт, не в headline |
| `../day28_local_rag/reports/day28-comparison.md`, `day28-context-strategies.md` | только для сверки человеком; машиночитаемый источник — JSON |

Источник можно переопределить: `DAY28_IMPORT_REPORT`, `DAY28_IMPORT_RUNS_DIR`.
Пути по умолчанию — относительно нового проекта. Если источник недоступен:
`import.state=unavailable`, таблица пустая с сообщением, без выдуманных чисел.
Fallback для офлайн-тестов/демо — `packages/.../test/fixtures/day28-public-results.json`
(санитизированная копия, без приватного текста), provenance `imported-fixture`.

### 8.2. Что импортируется в store

`$DSH_HOME/day28-minimal-rag/imported/<importId>.json`:

```json
{
  "schemaVersion": 1,
  "importId": "sha256:…",
  "provenance": "imported-day28-report",
  "source": "../day28_local_rag/reports/day28-results.json",
  "sourceSha256": "…",
  "importedAt": "2026-12-10T…Z",
  "sourceRunIds": {
    "localControl": "7c44d018-95d5-46a5-a9d4-244aa92146e3",
    "localTraps": "6eef28b9-512c-43eb-af1d-fee53314556b",
    "cloud": "4c496c30-1958-45ed-87be-0ec465085ac0",
    "contextVariants": "6ff282d6-e83e-4a7f-a888-fd70f24475f5"
  },
  "runs": {
    "localControl": { "runId": "import-local-control", "scenario": "local-control",
      "status": "completed", "items": [ "...public item fields..." ],
      "aggregates": { "...": "..." }, "gates": { "...": "..." } },
    "localTraps": { "...": "..." },
    "cloud": { "...": "..." },
    "contextVariants": { "status": "cancelled", "items": [ "...22..." ] }
  },
  "contextStrategies": { "full": { "...": "..." }, "topk3": { "...": "..." },
    "truncate": { "...": "..." }, "extractive": { "...": "..." } },
  "comparison": { "...": "..." },
  "manualReview": { "verdictSets": { "...": "..." } },
  "headline": { "...": "..." }
}
```

Item whitelist — только поля Day28 §7.1: `itemId,questionId,kind,scenario,
strategy,status,expectedStatus,abstainReason,sourceCount,draftQuoteCount,
verifiedQuoteCount,quoteCount,unsupportedQuoteCount,quoteVerification,
schemaValid,formatOk,clarificationPresent,attempts,retryCount,retryCodes,
retryRecovered,promptChars,chunkChars,chunksRequested,chunksUsed,chunksDropped,
chunksTruncated,estimatedPromptTokens,promptTokens,promptTokensSource,
completionTokens,finishKind,doneReason,numCtx,promptBudget,budgetFits,
utilization,headroomTokens,nativeContextWindow,runtimeFits,contextOverflow,
reasoningDeltaChars,reasoningOff,retrievalMs,generationMs,durationMs,ttftMs,
tokensPerSecond,loadDurationMs,semanticMatch,semanticMatchPass,manualVerdict,
manualCorrect,manualScore,errorCode,lastFormatError,generatorFormatFailures`.
Всё, что не в whitelist, **отбрасывается** (включая любые `rationale`,
`question`, `answer`, `quotes`, `expected`, `required`, `prompt`, `chunkText`).

Manual review:

- если у item уже есть `manualVerdict` (в текущем report — есть у всех 52
  импортируемых items), использовать его;
- иначе применить `manualReview.verdictSets` по mapping:
  `localControl[qNN]`, `localTraps[trNN]`, `cloud` → `cloudControl`/`cloudTraps`,
  `contextVariants[strategy][qNN]`;
- импортировать только `verdict`, `score`, `abstainCorrect`, `fabricated`,
  `error`; rationale не импортировать;
- `manualCorrect = verdict=="correct" || verdict=="abstain_correct"`.

### 8.3. Идемпотентность и жизненный цикл

- `importId = sha256(source report bytes + sorted runtime summary bytes)`.
- Импорт выполняется **до** `server.listen` (файл локальный, это быстро), чтобы
  первый `GET /` уже содержал server-rendered таблицу; если импорт занял
  больше 2 с, страница отдаёт skeleton + `import.state=pending`, а `app.js`
  добирает `/results` и перерисовывает. Ошибка импорта не блокирует сервер:
  `import.state=unavailable/invalid`, пустая таблица с сообщением.
- На старте: если store/imported с этим id уже есть — не перезаписывать;
  `POST /import {force:true}` — атомарная замена (temp+rename).
- Импорт никогда не перезаписывает live-run summaries и не выдаёт импорт за
  live. ID импортированных run: `import-local-control`, `import-local-traps`,
  `import-cloud`, `import-context-variants` (детерминированно).
- Runtime summaries из Day28 импортируются отдельно, с `provenance:
  imported-runtime-summary`, `status` как в файле; в headline/таблицы не
  попадают, если items пустые/нет сценария. Сейчас это один `cancelled` run.
- `POST /clear` (см. §7.7) не ломает импорт; `clear all` удаляет
  `imported/` и требует отсутствия активного run.
- После импорта runtime не зависит от `day28_local_rag`; store самодостаточен.

### 8.4. Partial-статусы (обязательная честность)

- `full`: 10 items, manual complete → `complete`, correct 3/10.
- `topk3`: 10 items, manual complete → `complete`, correct 1/10,
  lost q03/q08/q09, gained q10.
- `truncate`: 2 items (q01,q02), manual для обоих, `complete=false` →
  `partial`, attempted 2/10, correct 0; lost/gain `n/a` (сравнение неполное).
- `extractive`: 0 items, `complete=false`, `attempted=0` → `not_run`; все
  агрегаты `n/a`, не `0`.
- `contextVariants` run в Day28 — `cancelled` (22/40); импорт обязан сохранить
  это и показать в provenance/строке статуса, а не выдавать за полный.

---

## 9. Сравнение minimal vs DSH-web (что фиксирует evaluator)

1. Одинаковый источник результатов: таблицы minimal должны совпасть с
   `reports/day28-results.json` по значениям §7.6; расхождения — findings.
2. `dsh --profile minimal --dump-config`:
   - нет `@deepseek-ai/dsh-web-app`/client-плагинов;
   - active entries и размер бандла минимальны; рядом — Day27 claim 18 и
     фактические 37/24/13.
3. Startup/RSS:
   - `time` от запуска `dev.sh` до `GET /health {ok:true}` (без Java warmup);
   - RSS DSH-процесса и Java-процесса отдельно после прогрева;
   - сравнить с DSH-web Day28 (порт 3089), не останавливая его.
4. UI:
   - minimal: кнопки 5 сценариев, SSE-прогресс, 3 HTML-таблицы, detail,
     imported-баннер; нет чата/траектории/файлов/скиллов;
   - DSH-web: правая панель/карточки; таблица есть, но UI тяжелее.
5. Ограничения minimal, которые нужно назвать честно: нет cloud live без
   адаптера/credentials; импорт исторический; context-variants неполный;
   нет auth (loopback); статика без React.

---

## 10. Реальный smoke и проверка (без длинных прогонов)

### 10.1. Предусловия

- JDK 21: `JAVA_HOME="$(/usr/libexec/java_home -v 21)"`, `java -version` 21.x.
- Ollama loopback `127.0.0.1:11434`, модель `qwen3.5:4b` уже скачана
  (digest `d8b0f5e9760c…`), ничего не pull.
- Day21 `s1`/`s2` и bge-m3 доступны read-only.
- `:3096` свободен; `:3080`/`:3089`/`:3095` не трогать.

### 10.2. Запуск

```bash
cd day28_local_rag_minimal
export JAVA_HOME="$(/usr/libexec/java_home -v 21)"
export DAY28_INDEX_DIR_S1="../day21_document_indexing/data/index-s1"
export DAY28_INDEX_DIR_S2="../day21_document_indexing/data/index-s2"
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"
./scripts/bootstrap.sh
PORT=3096 ./scripts/dev.sh
```

### 10.3. Обязательные проверки

1. `GET /health` → `ok:true`, agent `idle/ready`, RAG `java/indexes/ollama`
   доступны, порт 3096.
2. `GET /day28-minimal/api/results?view=imported` → значения §7.6;
   `consistency.ok=true`.
3. `GET /` → HTML содержит `control-table` (10 строк), `trap-table` (5),
   `variants-table` (4), заголовки `LOCAL`/`CLOUD`, `imported` banner,
   `3/10`, `7/10`, `lost` q03/q08/q09, `gained` q10. Это проверяется
   разбором HTML/regex, без браузера; JS-обновление — отдельно.
4. **Реальный smoke RAG**:
   `POST /day28-minimal/api/smoke {"questionId":"q03"}` (default)
   → один item, реальные retrieval/Ollama. Ожидание: `status` answered или
   abstain, `formatOk=true`, `promptTokens>0`, `chunksUsed>0`, `durationMs>0`,
   при answered — `quoteCount>=1` и quotes verified. Таймаут 240 с; при
   ошибке — честный `error`, не подмена imported. `GET /smoke/{id}/detail`
   отдаёт answer/question только из памяти.
   Опционально `tr04` (~150 с) — проверить abstain; не обязательно, если
   бюджет времени.
5. **Agent smoke** (Day27-lane):
   `POST /agent/chat {"text":"Ответь одним словом: ок"}` → SSE `delta`/`done`;
   `POST /agent/chat` во время генерации → `409 busy`; `POST /agent/cancel`
   отменяет. Это доказывает `agents.create/followup/cancel`, не заменяя RAG.
6. `POST /runs {"scenario":"cloud"}` без gate → `403 cloud_not_permitted`;
   `/status.cloud` показывает gate closed, imported baseline отдельно. При
   `DAY28_ALLOW_CLOUD=1` `dev.sh` подключает cloud-overlay; если credentials
   нет — `503 cloud_unavailable`, imported не подменяется.
7. `POST /runs` с `local-control` **не запускать полностью**; при
   необходимости — запустить и отменить после 1–2 items; partial summary
   `cancelled`, imported view не испорчен.
8. `POST /clear` без активного run → live очищен, imported остался;
   `{"all":true}` → импорт удалён; после повторного `POST /import` — снова
   значения §7.6.
9. `npm test`, `npm run check`, `node scripts/check-import.mjs`,
   `node scripts/check-privacy.mjs`, `mvn -o test` (runner) — зелёные/exit 0.
10. Остановить `:3096` и Java-child; `lsof` не показывает 3096; `:3080`,
    `:3089`, `:3095` живы; `git status` — изменения только в
    `day28_local_rag_minimal`.

Полный `local-control`/`context-variants` (часы) **не повторять**: демо
строится на импорте. Если evaluator всё же запускает live-run, он обязан
явно отделить live от imported и не ждать 3 часа.

---

## 11. Офлайн-тесты и проверки

### 11.1. Node

```bash
cd day28_local_rag_minimal
npm test
npm run check
node scripts/check-import.mjs
node scripts/check-privacy.mjs
```

Обязательные тесты:

- `import` — чтение sanitized fixture/реального report, whitelist, отбрасывание
  private-полей, mapping manualReview, идемпотентность, partial-статусы,
  `contextStrategies` fallback для extractive/truncate;
- `table-model` — control 10/trap 5/variants 4; точные значения §7.6;
  `n/a` для отсутствующих; lost/gain только по manual; `consistency.ok`;
- `html-render` — `table#control-table`/`#trap-table`/`#variants-table`,
  10/5/4 строк, `data-col` local/cloud, `3/10`, `7/10`, q03/q08/q09, q10,
  imported banner; таблица есть без JS;
- `api` — loopback 403, 400/404/405/415, status/questions/scenarios/results/
  runs/cancel/clear/import/smoke; cloud gate 403; отсутствие текстов в
  summary/SSE;
- `run` — state machine, 409 run_active, порядок, counts, cancel, summary
  без текстов, restart без detail;
- `pipeline` — schema/quotes/retry/context strategies (можно использовать
  существующие Day28-тесты, скопированные/адаптированные);
- `privacy` — ни в store, ни в `/results`, ни в HTML-таблицах нет
  question/answer/quotes/expected/required/prompt/chunk text; imported
  rationale отброшены.

### 11.2. Java

```bash
cd day28_local_rag_minimal/runner
export JAVA_HOME="$(/usr/libexec/java_home -v 21)"
mvn -o test
```

Офлайн, на synthetic fixture; без bge-m3/сети/Day21. Если Maven-кэш не
содержит зависимостей — зафиксировать blocker, не скачивать. `.m2-local/` и
`target/` не коммитить/не копировать.

### 11.3. Проверка датасетов/индексов

```bash
node scripts/check-datasets.mjs   # SHA-256 66faed…/8d97e6…, counts 10/5
node scripts/check-indexes.mjs    # s1 98 / s2 99, read-only
```

---

## 12. Acceptance (для t2–t5)

- [ ] проект самостоятельный: `day28_local_rag_minimal`, runtime не импортирует
      Day27/Day28; изменения только в новом проекте.
- [ ] профиль `@deepseek-ai/dsh-sdk-minimal`, нет `dsh-web-app`, нет
      right-sidebar/client-плагина/React; `dsh --dump-config` подтверждает.
- [ ] порт `:3096`, isolated `DSH_HOME`; `:3080/:3089/:3095` не остановлены.
- [ ] `agents.create/followup/cancel` живые; `/agent/chat` + `/agent/cancel`
      проходят smoke.
- [ ] RAG: Day21 s1/s2 read-only, 10 control + 5 traps, native Ollama
      `qwen3.5:4b` с `think:false/num_ctx8192/num_predict2048/temp0`, strict
      schema, literal quotes, retry max2, 4 context strategy, cloud gate.
- [ ] **HTML-таблица** control/trap/variants на странице, local/cloud колонки,
      авто-заполнение из run JSON/imported store, server-render + SSE/fetch
      обновление; не markdown и не только карточки.
- [ ] импорт Day28 report + manualReview + runtime summaries; imported-баннер;
      значения §7.6 (local 3/10, cloud 7/10, traps 1/5 vs 5/5, full 3 /
      topk3 1, lost q03/q08/q09, gained q10, retries 13/8/6, fit 10/10,
      5/5, 15/15).
- [ ] partial-статусы truncate/extractive честные; cloud imported отделён от
      live gate.
- [ ] реальный smoke на Day21/Ollama (1 item), без полного 3-часового прогона.
- [ ] privacy: в Git/store/reports/summary/SSE нет question/answer/quotes/
      expected/required/prompt/chunk text; detail только in-memory.
- [ ] offline-тесты Node зелёные; Java `mvn -o test` офлайн; `npm run check`.
- [ ] модели не скачаны, ПО не установлено, `commit/push` не выполнены;
      orphan Java после stop нет; видео — открытый пункт.

---

## 13. Границы и запреты

- Не менять `day21_document_indexing`, `day22_rag_query`,
  `day23_rag_rerank_dsh`, `day24_rag_citations_dsh`, `day25_rag_memory_dsh`,
  `day26_local_llm_budget`, `day27_local_llm_app`, `day28_local_rag`.
  Day21 индексы — только read-only.
- Не останавливать `:3080` (web GUI), `:3089` (Day28 DSH-web), `:3095`
  (Day27 minimal), Ollama и чужие процессы. Не занимать `:3086/:3088`.
- Не качать модели/ПО; не делать `ollama pull`; не устанавливать npm-пакеты;
  не использовать Java 25; Maven только `-o`.
- Не печатать/не логировать/не коммитить секреты и приватный текст.
  Cloud credentials не попадают в проект.
- Не делать `git commit/push/reset/clean`; не удалять чужие данные.
- Не повторять длинные прогоны Day28; imported baseline — основной
  демонстрационный путь.
- Видео — открытый пункт (сдаёт капитан/пользователь); контракт его не
  блокирует.

---

## 14. Риски и открытые вопросы

1. **Latency**: `qwen3.5:4b` на CPU даёт десятки секунд/минуты на item;
   полный прогон — часы. Поэтому demo — импорт, live — только smoke. Любая
   попытка «прогнать всё» должна быть явно согласована.
2. **Неполные variants**: `extractive` не запускалась, `truncate` — 2/10;
   таблица обязана показывать `not_run`/`partial`, не нули. Reviewer не должен
   требовать «полные 40» без отдельного прогона.
3. **Импорт historical**: cloud 7/10/5/5 — из Day28 2026-12-10; это не
   текущий live cloud. UI обязан разделять. При изменении
   `reports/day28-results.json` importId/цифры могут измениться — fixture и
   тесты пиннят эталон; расхождение — сигнал, а не автоподстановка.
4. **18 vs 13 плагинов**: Day27 README заявляет 18, dump даёт 37/24/13.
   Фиксируем оба числа и метод; не подгонять. Если капитан требует ровно 18
   в отчёте — использовать формулировку Day27 и сноску с dump.
5. **Cloud live**: для live cloud нужен cloud-overlay с `llm-deepseek` +
   credentials; в minimal base адаптера нет. Без overlay cloud-кнопка
   disabled/`503 cloud_unavailable`, imported baseline остаётся. Это
   осознанное ограничение minimal-варианта: base не зависит от сети/ключей и
   не падает на boot.
6. **Server-render vs client-render**: два рендера могут разойтись; обязателен
   общий `table-model` и тест «HTML после `/` == `/results`».
7. **Privacy**: датасеты содержат question/expected; они разрешены только
   серверу и не попадают в store/HTML-таблицы. Detail — только in-memory для
   live; imported detail недоступен.
8. **SSE без auth**: loopback-only; наружу — только reverse proxy, вне
   minimal; не выставлять `0.0.0.0`.

---

## 15. Владение и передача

| Зона | Владелец | Что должно быть готово |
|---|---|---|
| `docs/day28-minimal-contract.md` (этот документ) | architect (t1) | архитектура, reuse-границы, HTML-таблица, импорт, acceptance |
| Профиль, gateway, RAG pipeline, importer, table-model, API/SSE, тесты | backend (t2) | `:3096`, `agents` lane, retrieval/Ollama, импорт, `/results`, server-render |
| Статическая страница, таблицы, кнопки, SSE/fetch, detail | frontend (t3) | `ui/index.html` + `app.js` + CSS, авто-обновление, imported-баннер, тесты разметки |
| Live smoke, проверка таблиц и сравнение с DSH-web | evaluator (t4) | `reports/day28-minimal-verification.md` + JSON, факты §9/§10 |
| Read-only review | reviewer (t5) | PASS/findings, рекомендация minimal vs DSH-web |

Интеграционные точки: профиль (3), импорт/store (8), `/results` + HTML (7),
smoke (10), privacy (13). Изменения контракта — только через капитана и новую
версию.

---

## 16. История изменений

| Версия | Дата | Автор | Изменение |
|---|---|---|---|
| 1 | 2026-12-10 | architect (t1) | первичная фиксация: minimal runtime на `dsh-sdk-minimal` без web-app/client, `:3096`, `agents` lane, RAG из Day28 (Day21 s1/s2, 10+5, native Ollama, strict schema/quotes/retry, 4 стратегии, cloud gate), обязательные HTML-таблицы control/trap/variants, импорт Day28 report+manualReview+runtime summaries с provenance и partial-статусами, smoke без длинных прогонов, acceptance-значения |
