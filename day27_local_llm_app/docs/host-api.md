# Host API «Local LLM» — контракт для правой панели

Base: `/local-llm/api` на том же origin, что DSH Web (`http://127.0.0.1:3088`).
Только loopback (`127.0.0.0/8`, `::1`), JSON, `cache-control: no-store`. Ошибки —
`{ok:false, code, message, providerText?}`; успех всегда содержит `ok:true` и
`schemaVersion:1`, где это уместно. Все поля, кроме `ok`, опциональны для панели:
чего нет — показывайте «н/д», не блокируйтесь.

Реализация: `packages/dsh-local-llm-lab/src/api.js`; сервис:
`src/service.js`; наблюдение чата: `src/observe.js`.

## `GET /health`

```json
{ "ok": true, "schemaVersion": 1, "provider": "ollama",
  "model": "qwen2.5-coder:3b", "baseURL": "http://127.0.0.1:11434",
  "time": "2026-12-09T15:29:16.247Z" }
```

## `GET /status[?sessionId=<id>&refresh=1]`

Главный endpoint панели. `sessionId` принимается query-параметром или заголовком
`x-dsh-session-id` / `x-session-id` (query имеет приоритет). Панель всегда передаёт
свой `sessionId`. `refresh=1` игнорирует кэш (250 мс при активной генерации, 2 с в
idle). Не падает при выключенной Ollama: отдаёт `ok:true`,
`ollama.reachable:false`, модели из статического каталога профиля.

### Изоляция сессий

- **Со scope** (`?sessionId=s1` или header): `lifecycle`, `active`, `history` и
  `queue` содержат только записи этой сессии (`record.sessionId === s1`); чужие
  id/модели/промпты не попадают в ответ. `history` — все записи сессии (активная
  включена), `queue` — только Host-элементы с этим `sessionId`.
- **Без scope**: ответ — только агрегаты. `active:null`, `history:[]`, `queue:[]`;
  `lifecycle` содержит `aggregate:true`, `sessionId:null`, `model:null`, суммарные
  `chunks` и `activeCount`; подробности других сессий не раскрываются. Счётчики —
  в `scope`. Это позволяет health/verify-проверкам работать, не показывая чужое
  состояние.
- `scope: {scoped, sessionId, activeCount, historyCount, queueCount}` есть всегда.

```json
{
  "ok": true, "schemaVersion": 1,
  "provider": "ollama",
  "baseURL": "http://127.0.0.1:11434",
  "model": "qwen2.5-coder:3b",
  "sessionId": null,
  "scope": { "scoped": false, "sessionId": null, "activeCount": 0,
             "historyCount": 0, "queueCount": 0 },
  "models": [
    { "id": "qwen2.5-coder:3b", "name": "qwen2.5-coder:3b",
      "inMemory": false, "sizeBytes": 1929912626, "inMemorySizeBytes": null,
      "contextWindow": 32768, "maxTokens": 2048,
      "tools": true, "reasoning": false, "note": "default chat model…" },
    { "id": "deepseek-r1:8b", "...": "..." },
    { "id": "qwen:1.8b", "tools": false, "...": "..." }
  ],
  "ollama": { "reachable": true, "version": "0.40.21", "error": null,
              "checkedAt": "2026-12-09T15:29:16.290Z",
              "psReachable": true, "tagsReachable": true },
  "queue": [
    { "position": 1, "itemId": "host-…", "id": "host-…",
      "model": "qwen2.5-coder:3b", "prompt": "…до 80 символов…",
      "preview": "…", "source": "host", "sessionId": null,
      "enqueuedAt": "2026-12-09T15:29:20.000Z", "waitedMs": 1200 }
  ],
  "lifecycle": {
    "id": "chat:sess-1:3", "source": "dsh-chat", "provider": "ollama",
    "model": "qwen2.5-coder:3b", "aggregate": false,
    "sessionId": "sess-1", "turn": 3,
    "state": "loading|streaming|done|aborted|error|idle",
    "phase": "model-load|prefill|generate|done|aborted|error|idle",
    "startedAt": "2026-12-09T15:29:24.335Z", "startedAtMs": 1796830164335,
    "firstChunkAt": null, "finishedAt": null,
    "chunks": 0, "textChunks": 0, "reasoningChunks": 0, "toolCallChunks": 0,
    "chars": 0, "warm": null, "ttftMs": null, "loadDetectedMs": null,
    "durationMs": null, "errorCode": null, "errorMessage": null,
    "providerText": null, "cancelReason": null, "promptPreview": "", "partialText": "",
    "idle": true
  },
  "active": null,
  "history": [ { "id": "…", "state": "done", "chunks": 3, "…": "…" } ],
  "config": { "queueMax": 5, "streamIdleTimeoutMs": 60000,
              "firstTokenTimeoutMs": 90000, "totalTimeoutMs": 300000,
              "psPollMs": 250, "clientGoneMs": 60000 }
}
```

Семантика `lifecycle`:

- приоритет: активная генерация **main chat** (`source:"dsh-chat"`), иначе активная
  Host-проба, иначе последняя запись (state `done|aborted|error`, `idle:true`),
  иначе `state:"idle"`, `phase:"idle"`;
- `model` и `sessionId` позволяют панели отличить генерацию текущей сессии от
  чужой: Stop показывайте только при `active.sessionId === текущая сессия`;
- `phase`: `model-load` — модели нет в `/api/ps`; `prefill` — модель в памяти, но
  первого чанка ещё нет; `generate` — идёт стриминг; терминальные — `done`,
  `aborted`, `error`;
- `warm`: `true`, если модель уже была в памяти и TTFT < 500 мс; `false` — холодная
  загрузка; `null` — неизвестно;
- `loadDetectedMs` — когда `/api/ps` показал модель (может быть `null`, если модель
  уже была в памяти до старта);
- `partialText` — сохранённый Host-журнал для `aborted`/`error` (DSH не хранит
  частичный текст после обрыва).

## `GET /state[?sessionId=<id>]`

То же, что `/status` (включая правила scope), плюс `records` (последние 20
summary) и `activeChat` (активные записи main chat). Без `sessionId` — только
агрегаты: `records:[]`, `activeChat:[]`. Удобно для отладки; панели достаточно
`/status`.

## `GET /models`

```json
{ "ok": true, "provider": "ollama", "baseURL": "http://127.0.0.1:11434",
  "model": "qwen2.5-coder:3b", "models": [ … ], "ollama": { … } }
```

## `GET /records?limit=20&source=host|dsh-chat&sessionId=<id>`

`{ok:true, schemaVersion:1, sessionId, records:[summary…]}`. `limit` 1..100 (по
умолчанию 20). `sessionId` фильтрует записи; без него endpoint остаётся
диагностическим и возвращает все записи (loopback-only), поэтому панель
использует `/status`/`/state` со scope.

## `GET /records/:id`

`{ok:true, schemaVersion:1, record:{…}}` — полный record, включая `text`,
`reasoning`, `partialText`, `providerText`, `chunkLog`, `attemptIds`, `ollama`
(usage/load_duration/eval_count/tok/s), `watchdog`. 404 `not_found` для неизвестного id.

Полная схема record (все поля, кроме `id/state/model/startedAt`):

```json
{
  "id": "host-…", "source": "host|dsh-chat", "provider": "ollama",
  "model": "qwen2.5-coder:3b", "sessionId": null, "turn": null,
  "state": "loading|streaming|done|aborted|error",
  "phase": "model-load|prefill|generate|done|aborted|error",
  "startedAt": "ISO", "startedAtMs": 0, "firstChunkAt": "ISO|null",
  "finishedAt": "ISO|null", "chunks": 0, "textChunks": 0,
  "reasoningChunks": 0, "toolCallChunks": 0, "chars": 0,
  "warm": false, "ttftMs": 0, "loadDetectedMs": 0, "durationMs": 0,
  "finishReason": "stop|max-tokens|null",
  "errorCode": null, "errorMessage": null, "errorAction": null,
  "cancelReason": null, "cancelRequested": false,
  "promptPreview": "…", "partialText": "",
  "text": "…", "reasoning": "…", "providerText": null,
  "rawErrorCode": null, "modelInMemoryAtStart": false,
  "attemptIds": [], "chunkLog": [
    { "index": 0, "at": "ISO", "atMs": 0, "type": "text-delta",
      "chars": 3, "text": "При" }
  ],
  "usage": { "inputTokens": 42, "outputTokens": 4, "totalTokens": 46 },
  "ollama": { "loadDurationMs": 3335, "promptEvalCount": 42,
              "evalCount": 4, "evalDurationMs": 312,
              "tokensPerSecond": 12.8, "doneReason": "stop",
              "totalDurationMs": 4477 },
  "watchdog": null, "interrupted": false
}
```

Ограничения памяти журнала: последние 2000 чанков, текст чанка в журнале ≤500
символов; `text`/`partialText` не обрезаются.

`record.model` может быть `null`: если `turn/end` пришёл без `start`/attempt и у
сессии нет `request/header`/`request/context`, Host честно помечает модель
неизвестной, а не подставляет профиль по умолчанию.

## `POST /prompt` — Host-проба lifecycle

Тело: `{prompt, model?, sessionId?, clientId?}`; `prompt` 1..8000 символов,
`model` — имя локальной модели (любая установленная в Ollama, чтобы можно было
проверить `model_missing`); URL из тела невозможен.

Ответы:

- `202 {ok:true, status:"loading", state:"loading", recordId, record:summary}` —
  генерация стартовала;
- `202 {ok:true, status:"queued", state:"queue", recordId, queuePosition, queue:[…]}`
  — идёт другая генерация, промпт в FIFO;
- `409 {ok:false, code:"queue_full", message:"Очередь заполнена (5)"}` — шестой
  запрос отклонён явно;
- `?mode=sync`: если свободно — `200 {ok:true, status:"done|error|aborted",
  record:{…}}`; если занято — `409 {ok:false, code:"busy"}`.

Это поверхность для verify/инъекций; основной чат DSH — отдельный, настоящий путь
интеграции (`assistant/live-chunk`). Панель может не использовать `/prompt`.

## `POST /cancel` — отмена генерации

Тело: `{recordId? | sessionId? | all?:true, reason?, clientId?}`.

- `recordId` — отменить активную Host-пробу или убрать её из очереди;
- `sessionId` — `ctx.agents.get(sessionId).cancel({kind:"user"})` для live-агента
  DSH; активные lifecycle-записи этой сессии помечаются `cancelRequested` и после
  `turn/end aborted` получают `state:"aborted"`, `cancelReason` = переданная причина;
- `all:true` — все активные Host-пробы + все live-сессии main chat;
- без полей — только активная Host-проба.

Ответ всегда `200` (в т.ч. для неизвестного sessionId, чтобы beacon не ломался):

```json
{ "ok": true, "found": true, "cancelled": 1,
  "records": ["chat:sess-1:3"], "sessions": [ {"sessionId":"sess-1","found":true,"cancelled":1} ],
  "reason": "navigated-away" }
```

Идемпотентно с `binding.session.cancel()`: первый cause wins, повторный вызов —
no-op. `sendBeacon('/local-llm/api/cancel', {sessionId, reason:'beacon'})` безопасен.

## `POST /queue/remove`

`{"itemId":"host-…"}` → `200 {"ok":true,"removed":true|false,"itemId":"…"}`.
Удаляет только Host-FIFO; DSH-chat очередь управляется в чате.

## `POST /heartbeat`

`{"clientId":"panel-…","sessionId":"…"}` раз в 15 с. Host-пробы, начатые этим
`clientId`, при отсутствии heartbeat 60 с отменяются как `aborted/client-gone`.
Для main chat heartbeat запоминается только у **уже начатой** записи этой сессии:
если панель присылала heartbeat во время генерации и пропала более чем на 60 с,
Host вызывает `agent.cancel({kind:'user'})` как fallback (`aborted/client-gone`).
Если heartbeat не присылался вовсе, чужую генерацию не трогаем — основной путь
отмены остаётся `navigator.sendBeacon` + `binding.session.cancel()`.

Ответ: `{ok:true, clientId, sessionId, lastSeenAt:"ISO"}`.

## `POST /unload`

`{"model":"qwen2.5-coder:3b"}` → `POST http://127.0.0.1:11434/api/generate
{"model":…,"keep_alive":0}`.

```json
{ "ok": true, "model": "qwen2.5-coder:3b", "inMemory": false,
  "ps": [], "ollama": { "reachable": true, "checkedAt": "ISO" } }
```

Неизвестная/нелокальная модель → `400 {"ok":false,"code":"invalid_model"}`.

## Коды ошибок (совпадают с контрактом §10)

`model_missing`, `model_load_failed`, `oom`, `generation_failed_midstream`,
`timeout`, `provider_unreachable`, `credentials_missing`, `unsupported_model`,
`cloud_blocked`, `queue_full`, `cancelled`, `error_unknown` (+ HTTP-специфичные
`invalid_request`, `payload_too_large`, `unsupported_media_type`, `not_found`,
`busy`, `invalid_model`, `ollama_unreachable`, `internal_error`).

Матрица маппинга и русские тексты: `packages/dsh-local-llm-lab/src/errors.js`.

## Примеры

```bash
API=http://127.0.0.1:3088/local-llm/api

curl -s "$API/status" | jq '{model, ollama, lifecycle: .lifecycle.state, models: [.models[] | {id, inMemory}]}'

curl -s -X POST "$API/prompt" -H 'content-type: application/json' \
  -d '{"prompt":"Скажи ровно одно слово: привет"}'

curl -s "$API/records/<id>" | jq '.record | {state, chunks, ttftMs, loadDetectedMs, text}'

curl -s -X POST "$API/cancel" -H 'content-type: application/json' \
  -d '{"sessionId":"<sessionId>","reason":"beacon"}'

curl -s -X POST "$API/unload" -H 'content-type: application/json' \
  -d '{"model":"qwen2.5-coder:3b"}'
```

## Границы

- API регистрируется только на loopback и отвергает не-loopback `remoteAddress`.
- Никакого облачного провайдера, URL из тела запроса или fallback нет:
  `OllamaClient` принимает только `127.0.0.1`/`localhost`/`::1` и падает
  `invalid_base_url` на всё остальное.
- Модели не скачиваются: `model_missing` показывает подсказку `ollama pull`, но
  автоматического скачивания нет.
