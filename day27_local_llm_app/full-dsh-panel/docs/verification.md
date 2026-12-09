# Day 27 — фактические проверки (t2)

Обновлено: 2026-12-09, t2 (backend). Runtime: DSH 0.2.1-rc.3, Ollama-сервер
фактически 0.40.21 (в постановке 0.21.2), Node.js v25.8.1, macOS x86_64,
CPU-only. `DSH_HOME=<project>/.dsh-home`, профиль `day27-local`, порт 3088.
`:3080` не трогался; `:3081` занят чужим проектом и не затрагивался.

Раздел t2 — Host/profile/API/тесты. End-to-end и браузерные скриншоты — t4
(дополняет этот файл); видео — открытый пункт сдачи.

## 1. Профиль и облачная изоляция

```bash
./scripts/bootstrap.sh
DSH_HOME="$PWD/.dsh-home" dsh --profile day27-local --dump-config > /tmp/day27-dump.yml
echo $?   # 0, stderr пуст
```

Наблюдалось:

- composed config 1302 строки, `rc=0`, warning/error нет;
- активный LLM-маршрут один: `llm-pi-ai` → `ollama`, `baseURL:
  http://127.0.0.1:11434/v1`, `apiKeyEnv: OLLAMA_API_KEY`,
  `streamIdleTimeoutMs: 60000`, `retryPolicy {mode: normal, maxRetries: 1,
  retryableCodes:[RATE_LIMIT, SERVER]}`;
- `agent-default-model` → `ollama/qwen2.5-coder:3b`;
- все 11 облачных/телеметрических записей `disabled: true` (таблица —
  [`cloud-isolation.md`](cloud-isolation.md));
- `local-llm-lab` активирован с `inject: [webServer, llm, agents]`.

Автотест профиля: `test/profile.test.js` (5/5). Статическая проверка ловит
случайное включение облачной записи или смену baseURL.

## 2. Маршрут pi-ai → Ollama на нашем профиле

Временный headless-вариант того же patch (bundles `dsh-base` + `dsh-headless`,
создан в `.dsh-home`, затем удалён):

```bash
DSH_HOME="$PWD/.dsh-home" OLLAMA_API_KEY=ollama-local \
  dsh --profile day27-headless-verify --json "Скажи ровно одно слово: привет"
# rc=0
# {"type":"status","phase":"step_end","turn":1,"step":1,
#  "usage":{"inputTokens":2050,"outputTokens":48,"totalTokens":2098}}
```

Это подтверждает, что локальный маршрут работает с нашими моделями/таймаутами/
ретраями, а не только в спайке t1. Модель после проверки выгружена.

## 3. Offline-тесты и проверка синтаксиса

```bash
npm test        # 99 tests, 99 pass, 0 fail (4 s)
npm run check   # syntax ok: 21 files
```

Покрытие (`packages/dsh-local-llm-lab/test/`):

| Файл | Что проверяет |
|---|---|
| `lifecycle.test.js` | state machine `loading→streaming→done` (и `→error/aborted`), запрет нелегальных переходов, журнал чанков, reasoning/tool, store/history |
| `queue.test.js` | FIFO, позиции 1..5, `queue_full` на шестом, remove, preview 80 символов, waitedMs |
| `errors.test.js` | фактические коды спайка → `model_missing`, `unsupported_model`, `cloud_blocked`, `credentials_missing`, `provider_unreachable`, `generation_failed_midstream`, `timeout`, `oom`, `model_load_failed`, `error_unknown`; лимиты 200/300 символов |
| `service.test.js` | инкрементальный стриминг (первый чанк до конца), загрузка по `/api/ps` (3.5 с в live, fake 180 мс), warm, queue FIFO и remove, `queue_full`, cancel закрывает upstream и сохраняет partial, midstream, 404/OOM/loadfail, unreachable, idle/total watchdog, sync, unload, client-gone heartbeat watchdog (host и main chat), cloud guard |
| `observer.test.js` | main chat: `agent/assistant-stream` start/chunk/end + `turn/end`; interrupted→aborted; ошибка turn→матрица; пустой turn→error; abandoned→midstream; несколько attempt в одном turn; `cancelSession`→`agent.cancel`; total/client-gone watchdog; reasoning/tool не смешиваются с текстом; turn/end без start берёт модель из requestHeader/requestContext/live agent, иначе `model=null` (без дефолта) |
| `api.test.js` | health/status/models/state/records, session-scope изоляция (query/header, unscoped агрегаты), prompt 202, queue + remove + 409 queue_full, cancel по recordId (abort upstream) и sessionId (agent.cancel), heartbeat, unload, 400/404/415, loopback guard |
| `profile.test.js` | единственный локальный маршрут, 3 модели, timeout/retry, 11 disabled cloud, package/bundle/client metadata, scripts (DSH_HOME, 3088, dummy key, без скачиваний/установок) |
| `panel.test.js` | client-панель (t3): регистрация sidebar tab, `assistant/live-chunk`, состояния, ошибки, watchdog-индикаторы, abort/beacon, tolerant Host API, отсутствие облака |

## 4. Смоук lifecycle на fake Ollama

```bash
npm run verify
```

Результат: `ok:true`, 7/7 проверок: профиль/облако, cold load → streaming → done
(load detected 180 мс, TTFT 196 мс, 3 чанка), FIFO-очередь, cancel (partial 3
символа, upstream aborted=1), midstream error, idle-timeout (upstream aborted=1),
cloud guard. JSON-отчёт печатается в stdout.

## 5. Live-проверка на реальной Ollama (:3088)

```bash
./scripts/dev.sh            # в отдельном терминале
npm run verify:live
./scripts/stop.sh
```

Результат (2026-12-09):

| Проверка | Наблюдение |
|---|---|
| Host API health/status | 200; `provider=ollama`, `baseURL=127.0.0.1:11434`, Ollama 0.40.21, 3 модели профиля |
| холодная загрузка + стриминг | `loading` видна; `/api/ps` показал модель на **3 506 мс**, TTFT **4 377 мс**, 4 чанка, `done` (Host-проба) |
| cancel реальной генерации | `aborted` после 2 чанков, `partialText` сохранён (2 символа), upstream закрыт |
| unload | `inMemory:false`, `/api/ps` пуст |
| model_missing (live) | `POST /prompt {"model":"llama3:8b"}` → через ~1 с `error/model_missing`, текст «Модель llama3:8b не установлена: выполните `ollama pull llama3:8b`…» |
| второй запрос (live) | во время реальной генерации второй prompt → `state:"queue"`, `queuePosition:1`; `/status.queue` показывает позицию и `waitedMs`; Ollama не параллелит |
| cancel all (live) | `POST /cancel {"all":true}` → `cancelled:2` (1 активная + 1 в очереди), после — `queue:[]`, `active:null`, `lifecycle.state:"aborted"` |
| Ollama недоступна | стенд с `LOCAL_LLM_BASE_URL=http://127.0.0.1:11499`: `/status` → 200 `ok:true`, `ollama.reachable:false` (без зависания, ~1.5 с), `POST /prompt` → `error/provider_unreachable` за 4 мс |
| занятый порт | `PORT=3099 ./scripts/dev.sh` при занятом 3099 → `rc=1`, сообщение «порт 3099 уже занят; Day 27 использует только 3099 и не ищет другой»; другой порт не выбирается |
| alias профиля | `DSH_HOME=.dsh-home dsh --profile local-llm --dump-config` → `rc=0`, `llm-pi-ai` найден (алиас того же профиля) |
| остановка | `:3088` закрыт, `:3080` жив (401 без токена) |

Первый ручной Host-прогон: `loading` 3 чанка, `loadDetectedMs=3506`,
`ttftMs=4172`, `durationMs=4485`, `ollama.loadDurationMs=3335`,
`tokensPerSecond=12.8`. Это подтверждает требование «загрузка модели в память
видна как отдельная фаза».

## 6. Панель и boot (t3, подтверждено frontend)

- `./scripts/dev.sh` после фикса импорта — boot без warnings;
- authenticated `GET /` → 200;
- boot-граф содержит `@ilyalivingstone/dsh-local-llm-lab/client.js`, bundle
  отдаётся (HTTP 200, ~80 KB, маркеры `sidebarRightTabs.register`,
  `assistant/live-chunk`);
- `GET /local-llm/api/status` → 200 с ожидаемой схемой;
- panel-render-smoke на фейковом React (32 теста) — idle/loading/error/aborted,
  Stop только для своей сессии, tolerant-адаптер Host API.

Браузерный визуальный прогон (реальные чанки в UI, закрытие вкладки, скриншоты) —
за t4: в окружении t3 нет playwright/puppeteer/jsdom.

## 7. Матрица сценариев контракта (t2-часть)

| ID | Сценарий | Статус t2 | Где доказательство |
|---|---|---|---|
| T1 | тёплая генерация | passed (fake warm, `warm=true`, TTFT < 500 мс) | `service.test.js`, `verify` |
| T2 | холодная загрузка | passed (live: 3.5 с, `loading→streaming`) | §5 |
| T3 | модель не установлена | passed (fake 404 и live `llama3:8b` → `model_missing`, ~1 с) | `service.test.js`, §5 |
| T4 | модель не в профиле | passed (UNKNOWN_MODEL → `model_missing`) | `errors.test.js` |
| T5 | Ollama выключена | passed (closed port → `provider_unreachable`) | `service.test.js` |
| T6 | обрыв посреди ответа | passed (fake midstream → `generation_failed_midstream`, partial) | `service.test.js`, `verify` |
| T7 | зависание | passed (idle watchdog 60 с; в тесте 150 мс → `timeout`) | `service.test.js`, `verify` |
| T8 | нет ключа | passed (матрица → `credentials_missing`) | `errors.test.js` |
| T9 | OOM | passed на уровне маппинга/fake 500; реальный OOM не запускался (риск для машины) | `errors.test.js`, `service.test.js` |
| T10 | нет файла модели | passed на уровне fake 500 `failed to load model`; удаление файлов запрещено | `service.test.js` |
| T11 | второй запрос | passed (FIFO #1 live, `queue_full` на 6-м offline) | `queue.test.js`, `service.test.js`, `api.test.js`, §5 |
| T12 | отмена | passed (fake и live: `aborted`, partial, upstream закрыт) | §5, `service.test.js` |
| T13 | уход из сессии | passed на уровне `cancelSession`→`agent.cancel` | `observer.test.js` |
| T14 | закрытие вкладки | API/beacon-путь реализован (`POST /cancel`, heartbeat/client-gone); браузерный прогон — t4 | `api.test.js`, `client.js` |
| T15 | облачный провайдер | passed (NO_ADAPTER → `cloud_blocked`, нет сетевого маршрута) | `errors.test.js`, t1 S13 |
| T16 | модель без tools | passed (400 does not support tools → `unsupported_model`) | `errors.test.js`, t1 S9 |
| T17 | рестарт сервера | host-записи живут в памяти; после рестарта панель видит пустую историю, не «вечный streaming»; браузерный прогон — t4 | `state.js`/`api.js` |

## 8. Что не проверено (честно)

- реальный OOM (`deepseek-r1:8b` с огромным `num_ctx`) — не запускался, чтобы не
  подвесить 16 GiB машину; fake-инъекция 500 и маппинг проверены;
- удаление/повреждение файла модели — запрещено без разрешения; fake 500 проверен;
- сетевой контроль `lsof`/`nettop` во время генерации — инструменты недоступны,
  см. [`cloud-isolation.md`](cloud-isolation.md) D6;
- браузерные сценарии (визуальный стриминг, закрытие вкладки, скриншоты) — t4;
- видео — открытый пункт сдачи, не блокер.

## 9. Чистота после проверок

- стенд :3088 остановлен (`scripts/stop.sh`), порт закрыт;
- `:3080` жив (401 без токена), `:3081` не тронут;
- `/api/ps` пуст, модели выгружены (`keep_alive:0` только для трёх моделей профиля);
- временный headless-профиль удалён;
- `git commit/push` не делались; модели не скачивались; ПО не устанавливалось.

## 10. Repair t7 (2026-12-09): session-scoped status и атрибуция turn/end

Исправлены findings ревью F4/F5. `client.js`/`panel.test.js` не трогались
(отдельная задача).

### F4 — `/status` не смешивает сессии

- `GET /status` принимает `?sessionId=` или `x-dsh-session-id`/`x-session-id`
  (query приоритетнее). Со scope `lifecycle/active/history/queue` фильтруются по
  `record.sessionId`; без scope — только агрегаты: `active:null`, `history:[]`,
  `queue:[]`, `lifecycle.aggregate:true`, `sessionId/model:null`, счётчики в
  `scope` (`activeCount/historyCount/queueCount`). `GET /state` и `GET /records`
  также принимают `sessionId`; unscoped `/state` не отдаёт `records/activeChat`.
- Тесты: `service.test.js` «/status is session-scoped…» (две сессии, активная+
  терминальная, очередь по сессиям, запрет строк `secret`/`model-one`/`model-two`
  в unscoped JSON), `api.test.js` «/status and /state are session-scoped…»
  (query + header, unscoped, `/state`, `/records`).
- Live-проверка: Host-проба с `sessionId=live-s1` → scoped status показывает её
  `lifecycle/active/history`; `sessionId=live-s2` → `idle`, `history:[]`; unscoped →
  `active:null`, `history:[]`, `queue:[]`, `lifecycle.aggregate:true`,
  `activeCount:1`, без id/модели/промпта чужой записи.
- Попутно найден и исправлен баг кэша `refreshStatus`: повторный `/status` в
  пределах TTL возвращал `undefined` (`statusCache.value` вместо `statusCache`).
  Именно поэтому тест на две сессии изначально падал; после фикса `#models`
  получает snapshot.

### F5 — модель в `turn/end` не выдумывается

- `DshObserver` при `turn/end` без `start` больше не подставляет
  `service.model`: модель берётся из `session.requestHeader().config.model`, затем
  `session.requestContext().model`, затем `live agent.options.model` (attempt/session),
  иначе остаётся `null`. `record.model === null` означает «неизвестно», а не
  дефолт профиля.
- Тесты `observer.test.js`: не-дефолтная модель в `requestHeader`; `requestContext`;
  live agent с выбранной моделью; полностью отсутствующие метаданные → `null`.
- Существующие live/verify-сценарии не сломаны: `verify --live` 4/4
  (cold load 4267 мс, TTFT 5359 мс, 4 чанка, done; cancel→aborted; unload→ps пуст),
  offline verify 7/7, `npm run check` 21 файл OK, `npm test` 99/99.

После проверок: :3088 закрыт, :3080 жив (401), `/api/ps` пуст; коммитов нет.

## 11. Re-check t8 (2026-12-09): F1–F5 после ремонта

Точечная перепроверка после t6/t7, без повторного полного live-набора.
Итог: **PASS**, регресс основного lifecycle не найден.

### F1/F2 — реальный `user/message` и «Повторить»

- Форма payload подтверждена по persisted `.dsh-home/sessions` (zstd):
  `event.data` = UserMessage, ключи `content/source/role/id`, `data.message`
  отсутствует; `source.kind="user"`.
- Независимый harness на реальном `client.js` (fake loader + fake React):
  `reduceEvent("user/message")` заполняет `lastUserPrompt`; legacy `{message}`
  работает как fallback.
- «Повторить» без prompt: `disabled=true`, клик не отправляет; с prompt:
  `disabled=false`, клик вызывает ровно один
  `binding.session.prompt([{type:"text",text:<тот же prompt>}], "queue")`.
- Браузерный визуальный клик не выполнялся (см. §8); проверен DOM-обработчик
  shipping-кода в harness.

### F3 — панель посреди генерации

- `foldWindow(win, null, now, initial=true)` с durable `turn/start` и
  transient-чанками даёт полный текст (7 символов, 3 чанка), префикс не теряется.
- `mergeHostPrefix` добирает префикс из `status.active.partialText` (полный
  текст 6 символов), не дублирует и не затирает более свежий локальный текст.
  Это harness-level проверка самой функции: в реальном Host `active.partialText`
  пуст до settle, поэтому живой префикс закрывает именно initial fold, а
  `mergeHostPrefix` остаётся страховкой, а не основным механизмом.
- Panel-тесты 37/37; старый delta-only путь запинен тестом.

### F4 — session-scoped status (live)

- `t8-s1`/`t8-s2`: каждая сессия видит только свою history; активная проба
  `t8-s1` видна только в scoped status `t8-s1`, `t8-s2.active=null`.
- Unscoped `/status`: `active:null`, `history:[]`, `queue:[]`,
  `lifecycle.aggregate:true`, `sessionId/model:null`, только счётчики;
  `t8-s1`/`t8-s2` в JSON отсутствуют.
- Header `x-dsh-session-id` работает; `/state`/`/records` scoped;
  unscoped `/state` не отдаёт `records/activeChat`.

### F5 — turn/end без start

- `requestHeader().config.model=deepseek-r1:8b` → record.model=`deepseek-r1:8b`;
  `requestContext().model=qwen:1.8b` → `qwen:1.8b`; метаданных нет → `null`.
  Default `qwen2.5-coder:3b` не подставляется.

### Регресс

- `npm test` **99/99**, `npm run check` 21 файл OK, `npm run verify` **7/7**
  (midstream `generation_failed_midstream`).
- `npm run verify:live` **4/4**: TTFT 502 мс (тёплая), 3 чанка; cancel→aborted
  partial 3; unload→`inMemory:false`.
- Main chat: 55 чанков, `ttftMs=39905`, второй prompt `accepted:true` + pending;
  cancel `navigated-away` → `aborted`, partial 197, Ollama
  `srv stop: cancel task, id_task = 91`.
- Host queue #1: 202 `queuePosition=1`, scoped queue видна, не 409.
- `model_missing` реальный: 6 мс; midstream app-level fake: 1 чанк, 104 мс.
- Локальность: dump-config rc=0, `llm-pi-ai` → `127.0.0.1:11434/v1`;
  modelCatalog `routableProviders=["ollama"]`.

Ограничения: браузерный визуальный прогон не автоматизирован; реальный OOM
не запускался (fake); midstream t8 — app-level fake (реальный TCP-proxy — в
t4-отчёте); ограничение точности фазы loading main chat сохраняется.

После t8: :3088 закрыт, fake-runner остановлен, модели выгружены, :3080 жив
(401), коммитов/скачиваний/установок нет.
