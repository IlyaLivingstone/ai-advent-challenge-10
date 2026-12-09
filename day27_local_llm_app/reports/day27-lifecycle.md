# Day 27 — end-to-end проверка lifecycle и отказов (t4)

Дата: 2026-12-09. Исполнитель: evaluator (t4). Ветка: **GO**.
Стенд: DSH 0.2.1-rc.3, Node.js v25.8.1, macOS x86_64 26.6.2, 16 GiB RAM,
12 CPU, Ollama-сервер 0.40.21. `DSH_HOME=<project>/.dsh-home`, профиль
`day27-local`, порт **3088**. `:3080` и `:3081` не затрагивались.
Промпты и ответы модели в отчёт не включены (только метрики, коды и длины).

**Итог: PASS с одним ограничением точности фазы loading в основном чате
(см. §11).** Все обязательные сценарии воспроизведены на реальном Ollama;
отказы, которые нельзя безопасно вызвать на живой машине (OOM, битый файл
модели), инжектированы fake-Ollama и явно помечены как имитация. Браузерный
визуальный прогон не автоматизировался и остаётся за пользователем (§11).

---

## 1. Сводка проверок

| Проверка | Результат | Доказательство |
|---|---|---|
| `npm test` | **88/88 pass, 0 fail** | §2 |
| `npm run check` | **21 file syntax ok** | §2 |
| `npm run verify` (offline) | **7/7 checks** | §2 |
| `npm run verify:live` | **4/4 checks**, 2.1 с | §2 |
| Профиль только локальный | **pass** | §3 |
| Запросы реально на `127.0.0.1:11434/v1` | **pass** | §3 |
| Нет fallback на облако при мёртвом Ollama | **pass** | §8.3 |
| Стриминг: инкрементальные кадры | **pass**, 39 кадров / 35 text-delta | §4 |
| Загрузка модели: loading + секунды | **pass**, load 4007 мс, TTFT 5139 мс | §5 |
| Предупреждение r1:8b ~114 с | **pass** (UI/модельный каталог) | §5.2 |
| Сценарий 1: второй запрос → queue #1, не 409 | **pass** | §6 |
| Сценарий 2: уход/закрытие → upstream оборван, aborted | **pass** | §7 |
| Сценарий 3: model_missing / model_load_failed / unreachable | **pass** | §8 |
| Сценарий 4: OOM безопасно, ошибка видна | **pass** (имитация) | §9 |
| Сценарий 5: обрыв посреди ответа, partial сохранён | **pass** (реальный обрыв через TCP-proxy) | §10 |
| Очистка: `:3088` закрыт, модели выгружены, `:3080` жив | **pass** | §12 |
| Коммиты / скачивания моделей / установки ПО | **не выполнялись** | §12 |

---

## 2. Автотесты и проверки

```bash
cd day27_local_llm_app
npm test          # 88 tests, 88 pass, 0 fail, 4.26 s
npm run check     # [local-llm-lab] syntax ok: 21 files
npm run verify    # offline fake Ollama: ok:true, 7/7
./scripts/dev.sh  # отдельный терминал, :3088
npm run verify:live
```

`npm test` включает 32 panel-теста (`test/panel.test.js`), observer, state machine,
queue, errors, API, profile. `npm run verify` — fake-Ollama сценарии
cold load/streaming, FIFO, cancel, midstream, idle-timeout, cloud guard.

`verify:live` фактический результат (реальный Ollama, реальный профиль):

| Live-проверка | Наблюдение |
|---|---|
| Host API health/status | 200; `provider=ollama`, `baseURL=127.0.0.1:11434`, Ollama 0.40.21, 3 модели |
| локальный prompt стримится | `done`, 3 чанка, TTFT 470 мс, `loadDetectedMs=5` (модель была тёплой) |
| cancel реальной генерации | `aborted`, 2 чанка, partial 2 символа |
| unload | `inMemory:false`, `/api/ps` пуст |

JSON-отчёт: `ok:true`, `mode:"live"`, `durationMs:2095`, 4/4 `passed`.

---

## 3. Локальность профиля и отсутствие облака

### 3.1. Composed config

```bash
DSH_HOME="$PWD/.dsh-home" dsh --profile day27-local --dump-config \
  > /tmp/day27-normal-dump.yml
echo $?   # 0; stderr пуст
```

Факты по dump: 1302 строки, 192 entry, `rc=0`, warning/error нет.

- единственный LLM-провайдер: `llm-pi-ai` (`@deepseek-ai/dsh-llm-pi-ai`) с
  одним маршрутом `ollama → http://127.0.0.1:11434/v1`,
  `apiKeyEnv: OLLAMA_API_KEY`, `streamIdleTimeoutMs: 60000`,
  `retryPolicy {maxRetries:1, retryableCodes:[RATE_LIMIT,SERVER]}`;
- `agent-default-model` → `ollama/qwen2.5-coder:3b`;
- 11 облачных/телеметрических записей `disabled: true`: `llm-deepseek`,
  `llm-deepseek-account`, `deepseek-account`, `web-search-deepseek`,
  `web-deepseek-api`, `account-controller`, `session-title-llm`,
  `session-log-deepseek`, `plugin-package-inventory-deepseek`, `otel`,
  `session-telemetry-otel`;
- единственный не-loopback URL в dump — `https://dsh-otel-collector.deepseeksvc.com/v1/logs`
  внутри **disabled** `otel`; активного сетевого маршрута к нему нет.

### 3.2. Модельный каталог через реальный RPC

`session/modelCatalog` (HTTP POST `/api/session/modelCatalog`, cookie от
`/connect`, профиль `day27-local`):

```json
{
  "default": {"provider": "ollama", "model": "qwen2.5-coder:3b"},
  "routableProviders": ["ollama"],
  "groups": [{
    "id": "ollama", "name": "Ollama (local)",
    "models": ["qwen2.5-coder:3b", "deepseek-r1:8b", "qwen:1.8b"]
  }],
  "failures": []
}
```

То есть в GUI нет ни одной облачной модели и нет второго provider'а.

### 3.3. Куда реально идут запросы

Во время реальной генерации основного чата `lsof -p <dsh-pid> -iTCP:11434`
показывал установленное соединение `127.0.0.1:<ephemeral> → 127.0.0.1:11434`
(например, `50867->11434`); после cancel долгоживущее соединение исчезло.
Ollama-сервер логирует эти запросы как
`POST "/v1/chat/completions"` с клиента `127.0.0.1`. Внешних TCP-соединений
у процесса DSH при этом не наблюдалось.

---

## 4. Стриминг: протокольные кадры, а не «финальное сообщение»

Стриминг проверен на реальном основном чате DSH. Сессия создана через
официальный RPC (`session/create`), prompt отправлен через `session/prompt`,
а поток читался по WebSocket `session/follow` с `assistantStream:true`.
Это тот же поток, из которого официальный клиент строит
`assistant/live-chunk` (в `@deepseek-ai/dsh-api-session-controller`), а панель
подписывается на `binding.eventSource` и обрабатывает
`assistant/live-chunk` (`packages/dsh-local-llm-lab/src/client.js`: case
`assistant/live-chunk`, `reduceEvent`).

Фактические кадры тёплой генерации (turn 2):

- `assistant-stream` start → 39 chunk-кадров → end `committed`;
- из них **35 `text-delta`**, первый на `t=44 455 мс`, последний на
  `t=49 922 мс` от открытия follow; текст растёт монотонно;
- `turn/end {reason:{kind:"completed"}}`;
- Host-запись observer: `state=done`, `chunks=35`, `ttftMs=43 608`,
  `durationMs=49 245`, `finishReason=stop`.

Холодная генерация turn 1: 23 `text-delta` чанка, `ttftMs=45 784`,
`durationMs=49 199`, `state=done`. Модель на полном DSH-промпте иногда отвечает
текстом, похожим на JSON tool-call, — это качество `qwen2.5-coder:3b`
(известное ограничение t1), а не сбой lifecycle.

Панель ведёт собственный журнал: Host-запись хранит `chunkLog` с
`index/at/atMs/type/chars/text` (например, 23 и 52 записи в проверенных
записях), а `client.js` строит отдельный ledger из live-чанков и сохраняет
`partialText` после `aborted/error` (см. также 32 panel-теста).

---

## 5. Загрузка модели и предупреждение о r1:8b

### 5.1. Холодная загрузка на реальном Ollama (Host API)

Модель выгружена (`POST /local-llm/api/unload` → `/api/ps` пуст), затем
`POST /local-llm/api/prompt` с коротким промптом. Наблюдение по
`GET /status?refresh=1`:

| Момент | state / phase | chunks |
|---|---|---|
| старт | `loading / model-load` | 0 |
| +4.0 с | `loading / prefill`, `loadDetectedMs=4007` | 0 |
| +5.1 с | first chunk, `ttftMs=5139` | 1 |
| +5.5 с | `done / done` | 3 |

Итог записи: `loadDetectedMs=4007`, `ttftMs=5139`, `durationMs=5509`,
`ollama.loadDurationMs=3844`, 3 чанка, usage 42 in / 4 out, `warm=false`.
То есть индикатор `loading` виден до первого токена, а загрузка весов
занимает **~4 секунды** (несколько секунд, как требуется).

На холодном основном чате DSH `loading` также виден до первого токена:
turn 1 — `loading/model-load` с 18:42:15 до 18:43:01, затем `streaming`,
TTFT 45 784 мс. Основная часть этого времени — prefill большого DSH-промпта
на CPU, а не загрузка весов (см. ограничение §11).

### 5.2. Предупреждения по моделям

В панели (`client.js`, `MODEL_HINTS`) и в `/local-llm/api/models`:

- `deepseek-r1:8b` — quality-опция с предупреждением **«~114 с на короткий
  промпт (thinking)»**; в модельном каталоге профиля это же имя/описание;
- `qwen:1.8b` — предупреждение «не поддерживает tools; основной чат вернёт 400
  does not support tools»;
- default — `qwen2.5-coder:3b` (tools, быстрый lifecycle).

Реальный запуск r1:8b на 114 с в t4 не повторялся: это уже измерено в t1,
а для t4 достаточно зафиксировать предупреждение в UI/каталоге и default-модель.
`qwen:1.8b` как модель чата не выбиралась (ожидаемый 400 проверен в t1/t2).

---

## 6. Сценарий 1 — второй запрос во время генерации

### 6.1. Host API: явная позиция в очереди, не 409

Во время реальной генерации `qwen2.5-coder:3b` (state `streaming`) отправлен
второй `POST /local-llm/api/prompt`:

```json
HTTP 202
{
  "ok": true,
  "status": "queued",
  "state": "queue",
  "queuePosition": 1,
  "queue": [{"position": 1, "source": "host", "waitedMs": 1, "preview": "…"}]
}
```

`GET /status` в этот момент: `active.state="streaming"`, `queue[0].position=1`,
`queue[0].waitedMs=39`. Ответа 409 «busy» нет; 409 возможен только на шестой
запрос (`queue_full`), что покрыто offline-тестами и `verify`.

### 6.2. Основной чат DSH: второй prompt принят и поставлен в очередь

Во время стриминга turn 3 отправлен второй `session/prompt`:

- HTTP 200, `{"accepted": true}` — не 409 и не потеря промпта;
- в `session/follow` пришёл `agent/inbox/spliced` с `target:"next-turn"` и
  вставленным сообщением (id `141d…`), то есть DSH поставил его в pending-очередь;
- панель строит очередь из `sessionSnapshot.pendingSubmissions` и присваивает
  позиции `items.length + 1` (`buildQueue` в `client.js`), поэтому второй
  запрос отображается как `#1`.

После отмены активного turn (сценарий 2) DSH сообщил
`session/queue-item-not-found` на попытку удалить этот pending item — очередь
была снята вместе с отменой, нового «фантомного» turn не осталось.

---

## 7. Сценарий 2 — уход/закрытие во время генерации

Основной чат генерировал ответ (turn 3, 52 чанка). Отмена выполнена тем же
путём, которым пользуется панель при уходе/закрытии панели/вкладки:

```bash
POST /local-llm/api/cancel
{"sessionId":"session-…","reason":"navigated-away"}
```

Результат:

- Host API: `ok:true, found:true, cancelled:1`, запись `chat:…:3`;
- lifecycle: **`aborted`**, `cancelReason="navigated-away"`, `cancelRequested=true`,
  `chunks=52`, `partialText` = 177 символов уже показанного текста,
  `durationMs=47 908`;
- `session/follow`: последний chunk на `t=48 617 мс`, затем `end` и
  `turn/end {reason:{kind:"aborted", reason:{kind:"user"}}}` — приложение не
  висит и не ждёт таймаут;
- Ollama-сервер: `srv stop: cancel task, id_task = 13` и
  `stop processing: n_tokens = 2103, truncated = 0` — upstream-генерация
  реально остановлена, а не просто «забыта» клиентом;
- долгоживущее TCP-соединение `127.0.0.1:50867 → 127.0.0.1:11434`
  исчезло; после отмены остались только короткие запросы `/api/ps|version|tags`.

UI-пути закрытия/ухода реализованы и покрыты тестами: `pagehide` и
`visibilitychange` → `navigator.sendBeacon('/local-llm/api/cancel', …)` плюс
`binding.session.cancel()`; unmount панели → `session.cancel()` +
`POST /cancel` с `reason:"navigated-away"`. Браузерное визуальное подтверждение
закрытия вкладки оставлено пользователю (§11), серверный путь отмены проверен
фактически.

---

## 8. Сценарий 3 — модель не запустилась / Ollama недоступна

### 8.1. Модель не установлена (реальный Ollama)

`POST /local-llm/api/prompt {"model":"llama3:8b"}` на реальном Ollama:

- `state="error"`, `errorCode="model_missing"` за **7 мс**;
- сообщение: «Модель llama3:8b не установлена: выполните `ollama pull llama3:8b`
  (скачивание — только с вашего разрешения)»;
- `providerText="model 'llama3:8b' not found"`, chunks 0, action
  `retry-after-install`. Приложение сообщает об ошибке, не висит.

### 8.2. Модель не загрузилась в память (fake-Ollama, имитация)

Fake-Ollama с HTTP 500 `failed to load model: invalid gguf header` через
Host API приложения:

- `state="error"`, `errorCode="model_load_failed"` за **7 мс**;
- сообщение «Модель не загрузилась в память», action `unload-and-retry`.

Это имитация битого файла/неудачной загрузки; удалять реальные файлы моделей
запрещено, реальный OOM/битый gguf не запускались.

### 8.3. Ollama недоступна: ошибка, а не молчаливый облачный fallback

Временный overlay профиля (`--patch`, не меняет исходники проекта) перевёл
`llm-pi-ai` на закрытый порт `127.0.0.1:11499/v1`; запущен тот же профиль на
`:3088`. Реальный `POST session/prompt` в основной чат:

- `session/follow`: `assistant/attempt` → `finish {kind:"error", code:"TRANSPORT",
  message:"Connection error."}`, `turn/end {reason:{kind:"error", error:{code:"TRANSPORT"}}}`;
- lifecycle-запись: `state="error"`, `errorCode="provider_unreachable"`,
  `durationMs=213`, chunks 0;
- ответа модели нет, облачного ответа тоже нет; modelCatalog по-прежнему
  `routableProviders:["ollama"]`, а в dump нет активного облачного маршрута;
- у процесса DSH не было внешних TCP-соединений (только `:3088`).

Это подтверждает: при недоступном Ollama приложение явно показывает
`provider_unreachable`, не переключается на облако и не зависает.

---

## 9. Сценарий 4 — нехватка RAM (безопасная имитация)

Реальный OOM на 16 GiB машине **не запускался** (риск подвесить машину;
`deepseek-r1:8b`/`qwen2.5:14b` не загружались). Вместо этого fake-Ollama
вернул HTTP 500 `failed to allocate memory for model` через Host API
приложения:

- `state="error"`, `errorCode="oom"` за **15 мс**;
- сообщение: «Не хватило памяти на модель qwen2.5-coder:3b. Выгрузите модели
  или выберите модель меньше»;
- action `unload-or-smaller-model`, chunks 0.

Машина не нагружалась, зависания не было. Это именно имитация отказов
провайдера; маппинг `oom` и пользовательский текст проверены также в
`test/errors.test.js` и `test/service.test.js`.

---

## 10. Сценарий 5 — генерация упала посреди ответа (реальный обрыв)

Для настоящего обрыва (а не fake-сервера) между DSH и Ollama поставлен
TCP-proxy `127.0.0.1:11435 → 11434`, который после **3 SSE-событий** ответа
`POST /v1/chat/completions` уничтожал оба сокета. Профиль был временно
направлен на `11435` через `--patch`; Ollama оставался настоящим.

Результат основного чата:

- lifecycle: `state="error"`, `errorCode="generation_failed_midstream"`,
  `durationMs=3816`, `ttftMs=3406`, `chunks=3`;
- `partialText` = 8 символов (фрагмент уже показанного текста), `providerText="terminated"`;
- сообщение: «Генерация прервалась на 3 чанках. Ответ неполный», action `retry`;
- proxy-лог: `chat POST detected → sse events 3 → destroying both sockets`;
- Ollama: `POST "/v1/chat/completions" 3.74 s`, затем
  `srv stop: cancel task, id_task = 27`, `stop processing: n_tokens = 2054`.

Приложение показало ошибку через ~3.8 с, сохранило частичный текст в журнале
панели (Host-запись `chunkLog` + `partialText`) и не зависло. Это самый
сильный вариант сценария: реальный сетевой обрыв, реальная Ollama.

---

## 11. Ограничения и что осталось пользователю

1. **Браузерный визуальный прогон не выполнялся.** В окружении нет
   playwright/puppeteer/jsdom, а установка ПО без разрешения запрещена.
   Протокольные кадры (`assistant-stream` → официальный клиент превращает их
   в `assistant/live-chunk`) и код UI проверены; фактический вид панели,
   закрытие вкладки и скриншоты должен подтвердить пользователь.
2. **Точность фазы loading в основном чате.** Observer делает один запрос
   `/api/ps` на старте attempt и не опрашивает его дальше; на холодном
   основном чате фаза остаётся `model-load` до первого токена (45.8 с),
   хотя веса загрузились примерно за 4 с, а остальное — prefill большого
   DSH-промпта. Это не зависание и не ошибка lifecycle, но секунды загрузки
   именно модели точнее показывает Host-проба (4007 мс). Если нужна
   раздельная фаза model-load/prefill и для основного чата, стоит добавить
   polling `/api/ps` в observer (вне scope t4, кандидат на follow-up).
3. **Качество `qwen2.5-coder:3b` на полном DSH-промпте** иногда выглядит как
   JSON tool-call в тексте ответа (известно из t1). Для демонстрации lifecycle
   это не мешает; для «красивого» ответа лучше r1:8b (~114 с) или более
   крупная модель.
4. **Ошибки OOM/битого файла имитированы** (fake-Ollama) — реальный OOM
   сознательно не запускался из-за риска для машины. Это отмечено в §9/§8.2.

---

## 12. Очистка и чистота

- `./scripts/stop.sh`: SIGTERM только профилю `day27-local`, затем
  `keep_alive:0` для `qwen2.5-coder:3b`, `deepseek-r1:8b`, `qwen:1.8b`;
- `:3088` закрыт; `:3080` отвечает `401` (жив, не тронут); `:3081` не
  затрагивался;
- `curl http://127.0.0.1:11434/api/ps` → `{"models":[]}`;
- временные proxy/fake-runner процессы остановлены; в проекте нет
  тестовых артефактов, кроме `reports/`;
- `git commit`/`push` не выполнялись; модели не скачивались; ПО не
  устанавливалось. Последний коммит репозитория — Day 26.

---

## 13. Воспроизведение (кратко)

```bash
cd day27_local_llm_app
npm test && npm run check && npm run verify
./scripts/dev.sh                         # :3088, отдельный терминал
# токен печатает dsh; для RPC нужен cookie:
# curl -c cookies.txt "http://127.0.0.1:3088/connect?token=<token>"
npm run verify:live
./scripts/stop.sh
```

Сценарии отказа, не требующие реального OOM:

- `model_missing`: `POST /local-llm/api/prompt {"model":"llama3:8b"}`;
- `provider_unreachable`: временный `--patch` с `baseURL` на закрытый порт
  + prompt в основной чат (или `LOCAL_LLM_BASE_URL` на закрытый порт);
- OOM / model_load_failed: fake-Ollama с 500 и Host API приложения;
- midstream: TCP-proxy с обрывом после 2–3 SSE-событий и `--patch` на порт
  proxy (см. §10).

Точные JSON-результаты и метрики — [`day27-results.json`](day27-results.json).

---

## 14. Повторная проверка t8 после ремонта F1–F5

Дата: 2026-12-09, после t6/t7. Полный live-набор не перезапускался; ниже —
точечные проверки на реальном Ollama 0.40.21 и на реальном client-bundle
(без браузерной автоматизации). Итог: **PASS**, findings F1–F5 закрыты,
регресс основного lifecycle не найден.

### 14.1. F1/F2 — реальный `user/message`, «Повторить» и клик

Проверено на **реальном persisted payload** из `.dsh-home/sessions`
(`session.v4.jsonl.zstd`): у `event.data` ключи `content/source/role/id`,
поля `data.message` **нет**; `source.kind="user"`. Независимый harness
материализовал реальный `client.js` (fake loader + fake React, как в
`panel.test.js`) и подал именно эту форму из лога:

| Проверка | Результат |
|---|---|
| `reduceEvent("user/message")` | `lastUserPrompt` заполнен текстом payload (non-empty, length 30) |
| legacy fallback `{message}` | тоже работает (совместимость) |
| кнопка «Повторить» без prompt | `disabled=true`, `data-local-llm-retry="disabled"`; клик не отправляет prompt |
| кнопка с prompt | `disabled=false`, `data-local-llm-retry="enabled"` |
| клик по кнопке | ровно один вызов `binding.session.prompt([{type:"text",text:<тот же prompt>}], "queue")` |

То есть кнопка не просто «включена»: клик проходит через настоящий
`handleRetry` shipping-кода и отправляет тот же текст в чат. Браузерный
визуальный клик не выполнялся (см. §11), но DOM-обработчик и binding
проверены в harness.

### 14.2. F3 — панель, открытая посреди генерации

Через реальный bundle-export `foldWindow`:

- initial snapshot (`initial=true`) с durable `user/message` + `turn/start` и
  transient-чанками `При/вет/!` даёт **полный текст длиной 7** и `chunks=3`,
  префикс не теряется;
- старый delta-only путь (`initial=false`) остаётся быстрым для последующих
  `append` и сохраняет префикс;
- `mergeHostPrefix` для локального рекорда с одним последним чанком и
  `status.active.partialText` из Host-журнала даёт полный текст длиной 7,
  без дублирования и без затирания более свежего локального текста. Оговорка:
  это проверка функции на harness-уровне; в реальном Host `active.partialText`
  пуст до settle, поэтому живой префикс даёт initial fold, а merge остаётся
  страховкой.

Panel-тесты: 37/37 (в составе `npm test` 99/99), включая mid-stream открытие.

### 14.3. F4 — session-scoped `/status` (live)

На реальном `:3088` созданы две Host-пробы с `sessionId=t8-s1` и `t8-s2`
(обе завершены), затем активная длинная проба в `t8-s1`:

| Запрос | Наблюдение |
|---|---|
| `/status?sessionId=t8-s1` | `sessionId=t8-s1`, history=1, все записи только `t8-s1` |
| `/status?sessionId=t8-s2` | `sessionId=t8-s2`, history=1, все записи только `t8-s2` |
| `/status` без scope | `active=null`, `history=[]`, `queue=[]`, `lifecycle.aggregate=true`, `lifecycle.sessionId=null`, `model=null`; в JSON нет `t8-s1`/`t8-s2`; `scope.historyCount=2` — только счётчик |
| заголовок `x-dsh-session-id: t8-s2` | `sessionId=t8-s2`, history только `t8-s2` |
| активная проба `t8-s1` | scoped `active.id` виден только в `t8-s1`; `t8-s2.active=null`; unscoped `active=null` |

`/state` и `/records` также принимают scope; unscoped `/state` не отдаёт
`records/activeChat` (покрыто `api.test.js`/`service.test.js`). Чужие id,
модели и промпты в unscoped JSON не появляются.

### 14.4. F5 — `turn/end` без `start` не подставляет default-модель

Независимый вызов `DshObserver.onSessionEvent` с `turn/end` без `start`:

- `session.requestHeader()` → `deepseek-r1:8b`: record.model=`deepseek-r1:8b`,
  не default `qwen2.5-coder:3b`;
- `session.requestContext()` → `qwen:1.8b`: record.model=`qwen:1.8b`;
- метаданных нет: record.model=`null` («unknown»), не default;
- live agent `options.model` fallback покрыт `observer.test.js`.

### 14.5. Регресс основного lifecycle

| Проверка | Результат |
|---|---|
| `npm test` | **99/99 pass**, 0 fail |
| `npm run check` | **21 файл OK** |
| `npm run verify` (offline) | **7/7**, в т.ч. midstream `generation_failed_midstream` |
| `npm run verify:live` | **4/4**, TTFT 502 мс (тёплая), 3 чанка; cancel→aborted partial 3; unload→`inMemory:false` |
| Локальность | dump-config rc=0, `llm-pi-ai` → `127.0.0.1:11434/v1`; modelCatalog: `routableProviders=["ollama"]`, default `qwen2.5-coder:3b`, 3 локальные модели |
| Стриминг main chat | follow: 55 чанков, scoped record `streaming`/`ttftMs=39905`; второй prompt принят `accepted:true` и вставлен в pending (`agent/inbox/spliced`) |
| Cancel main chat | `aborted`, 55 чанков, partial 197 символов, `cancelReason=navigated-away`; Ollama `srv stop: cancel task, id_task = 91`, `stop processing: n_tokens = 2106` |
| Queue #1 | Host API второй prompt → HTTP 202 `queued`, `queuePosition=1`, scoped `/status.queue[0]`, не 409 |
| model_missing | реальный `llama3:8b` → `model_missing` за 6 мс, chunks=0 |
| Midstream | app-level fake-Ollama (midstream) → `generation_failed_midstream`, 1 чанк, partial 2, 104 мс; t4-проверка реальным TCP-proxy остаётся в §10 |

### 14.6. Что осталось ограничением после t8

- **Браузерный визуальный прогон** (реальный DOM/скриншоты/закрытие вкладки)
  по-прежнему не автоматизирован; F1/F2/F3 проверены на реальном bundle
  harness, а не глазами пользователя.
- **Реальный OOM** не запускался (риск для 16 GiB машины); OOM по-прежнему
  проверен fake-Ollama и маппингом (§9).
- **Midstream в t8** проверен app-level fake-Ollama; реальный обрыв TCP-proxy
  был в t4 (§10) и остаётся действительным для той же реализации.
- Точность фазы `loading` в основном чате (model-load vs prefill) не менялась:
  см. §11, ограничение сохраняется.

**Очистка t8:** `:3088` закрыт, fake-runner остановлен, модели выгружены
(`/api/ps` пуст), `:3080` жив (401), коммитов/скачиваний/установок нет.
