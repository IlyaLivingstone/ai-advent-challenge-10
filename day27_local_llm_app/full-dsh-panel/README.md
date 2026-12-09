> **Справочный вариант.** Сдаваемый результат Day 27 — минимальный чат в
> родительском каталоге (`../`). Этот полный DSH-профиль с панелью
> `local-llm-lab` оставлен для сравнения и истории решения.

# Day 27 — Local LLM App (DSH)

Самостоятельное DSH-приложение «Интеграция локальной LLM в приложение»: основной чат
DSH работает на локальной Ollama через `@deepseek-ai/dsh-llm-pi-ai`, а правая панель
«Local LLM» показывает полный жизненный цикл запроса — загрузку модели в память,
инкрементальный стриминг, очередь второго запроса, отмену, ошибки и таймауты.

Ветка реализации: **GO** (подтверждена спайком t1). Fallback-CLI не включался.
Контракт: [`docs/day27-contract.md`](docs/day27-contract.md). Host API для панели:
[`docs/host-api.md`](docs/host-api.md). Аудит «нет облака»:
[`docs/cloud-isolation.md`](docs/cloud-isolation.md). Проверки t2:
[`docs/verification.md`](docs/verification.md).

## Что где

```text
apps/dsh-profile-local-llm/       профиль day27-local: base + web-app + local-llm-lab,
                                  единственный LLM-маршрут — Ollama 127.0.0.1:11434/v1
packages/dsh-local-llm-lab/       Host-плагин + client-панель:
  src/index.js                    apply(): observer, lifecycle service, loopback API
  src/service.js                  lifecycle-движок Host-проб (queue, watchdogs, cancel)
  src/observe.js                  наблюдение основного чата DSH:
                                  agent/assistant-stream + session/turn/end
  src/state.js                    state machine loading→streaming→done|aborted|error
  src/queue.js                    FIFO max 5, позиция, queue_full
  src/errors.js                   матрица errorCode §10 + русские сообщения
  src/ollama.js                   /api/version, /api/ps, /api/tags, /api/chat NDJSON
  src/api.js                      loopback API /local-llm/api/*
  src/client.js                   правая панель (assistant/live-chunk)
  test/                           offline node:test (state, queue, observer, API, panel)
scripts/bootstrap.sh              копирует профиль и линкует плагин в изолированный .dsh-home
scripts/dev.sh                    DSH_HOME=.dsh-home, OLLAMA_API_KEY=dummy, порт 3088
scripts/stop.sh                   мягкая остановка + выгрузка только трёх моделей профиля
scripts/verify.mjs                offline smoke / --live против Host API на 3088
fixtures/fake-ollama.mjs          локальный Ollama-стенд: loading/midstream/hang/404/500
```

## Архитектура

```text
DSH Web :3088  (DSH_HOME=<project>/.dsh-home, профиль day27-local)
  ├─ @deepseek-ai/dsh-llm-pi-ai → http://127.0.0.1:11434/v1   (единственный LLM-маршрут)
  │    default model qwen2.5-coder:3b (tools); deepseek-r1:8b — quality-опция
  ├─ основной чат: assistant/live-chunk → streaming в браузере
  └─ @ilyalivingstone/dsh-local-llm-lab
       ├─ DshObserver: agent/assistant-stream (start/chunk/end), session/turn/end
       │               → lifecycle records + собственный журнал чанков
       ├─ LifecycleService: /api/ps polling, watchdogs 90/60/300 с, FIFO-очередь,
       │                    cancel через AbortController → закрытие HTTP-потока
       └─ Host API /local-llm/api/*  → правая панель «Local LLM»
```

Важно: DSH не сохраняет частичный текст при обрыве посреди ответа, поэтому Host
ведёт собственный журнал чанков. После `aborted`/`error` панель показывает уже
пришедший текст с пометкой «ответ неполный».

## Быстрый старт

Требования уже установлены: DSH 0.2.1-rc.3, Node.js ≥ 22 (проверено на v25.8.1),
Ollama-сервер (фактически 0.40.21) и модели `qwen2.5-coder:3b`, `deepseek-r1:8b`,
`qwen:1.8b`. **Модели не скачиваются и ПО не устанавливается** скриптами.

### Запуск

Перед стартом убедитесь, что Ollama отвечает и модели на месте:

```bash
curl -s http://127.0.0.1:11434/api/version    # ожидается {"version":"…"}
ollama list                                    # qwen2.5-coder:3b, deepseek-r1:8b, qwen:1.8b
```

В переднем плане — токен и URL печатаются сразу:

```bash
cd day27_local_llm_app
./scripts/dev.sh
```

Вывод заканчивается строкой вида
`dsh web: http://127.0.0.1:3088/?token=…` — откройте её.

Фоном, если нужен свободный терминал:

```bash
cd day27_local_llm_app
nohup ./scripts/dev.sh > /tmp/day27.log 2>&1 &
grep -o 'http://127.0.0.1:3088/?token=[A-Za-z0-9]*' /tmp/day27.log | tail -n 1
```

`dev.sh` сам вызывает `bootstrap.sh`, выставляет `DSH_HOME=<project>/.dsh-home`,
dummy `OLLAMA_API_KEY=ollama-local` и запускает `dsh --profile day27-local --no-open
--port 3088`. Порт занят — падает с понятной ошибкой, другой порт не выбирает.
Профиль также установлен под алиасом `local-llm`: `PROFILE=local-llm ./scripts/dev.sh`.

### Вариант без инструментов (для чата)

`day27-chat` — тот же локальный маршрут и та же панель, но все tool-плагины
отключены. У модели нет ростера инструментов, поэтому маленькая code-модель
отвечает текстом, а не копирует JSON tool-call:

```bash
PROFILE=day27-chat PORT=3089 ./scripts/dev.sh
# открыть http://127.0.0.1:3089/?token=… (печатает DSH)
```

Почему так: `qwen2.5-coder:3b` при большом tool-ростере имитирует tool-call как
обычный текст (`send_message`, `working_directory` в markdown-блоке). Без
каталога инструментов она ведёт себя как чат-модель. Сервис `tools` при этом
остаётся смонтированным — он обязателен для `agent-loop`, — но каталог пуст.

`day27-local` (`:3088`) остаётся вариантом с инструментами для сценариев
разработки. Оба профиля обслуживает один и тот же `.dsh-home`.

Профиль `day27-chat` поднимает собственный preset **Local Chat**: только persona
и time-context, без tool-плагинов и без персоны «coding agent». Preset по
умолчанию применяется к **новым** сессиям; старые сессии остаются на `standard`,
поэтому после переключения создайте новый чат.

### Минимальный профиль

`day27-minimal` — тот же локальный чат и панель, но из профиля вырезано всё, что
относится к coding-agent: **110 плагинов отключены, 83 осталось**.

```bash
PROFILE=day27-minimal PORT=3090 ./scripts/dev.sh
```

Что вырезано: skills, goals, plan mode, subagents, workflow/PTC, jobs, web/mcp/schedule,
телеметрия и аналитика, сайдбары files/browser/terminal/document-preview,
workspace/deliverables/trajectory, вложения и file-references в composer,
пресеты `standard`/`ptc`/`minimal`, `harness-dev-context`, time-context.

Что осталось: `llm` + `llm-pi-ai` (Ollama), session/storage, `agent-loop`,
`system-prompt`, сервис `tools` (пустой каталог), web-UI чата и правая панель
`local-llm-lab`, preset `local-chat`.

Что нельзя вырезать без поломки boot:

- `tools` — обязателен для `agent-loop` (отключать сам сервис нельзя);
- `commands` — от него зависит `file-upload`;
- `attachment-local` + `workspace` — от них зависит `session-controller`
  (`attachments`, `fileUploads`, `workspaceRegistry`).

Профиль проверен на boot: `:3090` поднимается без warnings, health и UI-страница
отвечают 200. Визуально в браузере минимальный профиль ещё не прогонялся.

После открытия: правый сайдбар → **Local LLM**. Первый холодный prompt в основном
чате идёт ~40 с (загрузка весов + prefill); для быстрого демо отправьте короткое
«привет» и дождитесь ответа — модель останется в памяти.

### Проверка, что всё поднялось

```bash
lsof -nP -iTCP:3088 -sTCP:LISTEN          # node слушает 127.0.0.1:3088
curl -s http://127.0.0.1:3088/local-llm/api/health
# {"ok":true,…,"provider":"ollama","model":"qwen2.5-coder:3b"}
```

### Остановка

```bash
cd day27_local_llm_app
./scripts/stop.sh        # SIGTERM только профилю day27-local/local-llm + keep_alive:0
```

Проверка после остановки:

```bash
lsof -nP -iTCP:3088 -sTCP:LISTEN          # пусто
curl -s http://127.0.0.1:11434/api/ps     # ожидается {"models":[]}
```

`:3080` (основной GUI пользователя) и занятый чужим проектом `:3081` не
затрагиваются.

## Правая панель «Local LLM»

1. Правый сайдбар → Guide → карточка **Local LLM** (или «+» → Local LLM). Панель
   session-scoped: показывает текущую сессию DSH.
2. Холодная модель: отправьте prompt в основной чат — панель покажет `loading` с
   секундами и подписью, что происходит («веса читаются в RAM; ожидаемо ~N с» либо
   «модель в памяти, обрабатываю промпт»), затем `streaming` (чанки/символы/скорость/
   TTFT из `assistant/live-chunk`) и `done`.
3. Второй prompt во время генерации не теряется: блок «Очередь» показывает `#1`,
   `#2`, … (FIFO; шестой — `queue_full`). Политика: Ollama сериализует запросы к
   одной модели, поэтому параллельного выполнения нет.
4. «Стоп / Abort» → `session.cancel()` + `POST /local-llm/api/cancel`; статус
   `aborted`, частичный текст помечен «ответ неполный». Уход из сессии / закрытие
   вкладки / закрытие панели отменяют генерацию (`navigator.sendBeacon` + cancel) —
   приложение не висит; watchdog 90 с loading / 60 с тишины стрима / 300 с total
   переводит запись в `error`.
5. Ошибки: `model_missing`, `model_load_failed`, `oom`, `generation_failed_midstream`,
   `timeout` (+ `provider_unreachable`, `credentials_missing`, `unsupported_model`,
   `cloud_blocked`, `queue_full`, `error_unknown`) — код + человеческий текст + сырой
   текст провайдера ≤300 символов; у ошибок есть «Повторить».
6. `deepseek-r1:8b` — quality-опция с предупреждением ~114 с на промпте DSH;
   `qwen:1.8b` — предупреждение «не поддерживает tools» (400). Default —
   `qwen2.5-coder:3b`.
7. «Выгрузить модель» (блок «Модель и память») делает `keep_alive: 0`, поэтому
   следующий prompt честно показывает `loading`.

## Контракт жизненного цикла (реализовано)

| Механизм | Реализация |
|---|---|
| Состояния | `loading → streaming → done \| aborted \| error`; `queue` — отдельная запись FIFO, не состояние |
| Загрузка модели | poll `GET /api/ps` каждые 250 мс + preflight; `loading` не заканчивается по `/api/ps`, только по первому чанку; `warm` при модели в памяти и TTFT < 500 мс |
| Стриминг | Host-проба: NDJSON `/api/chat` чанк за чанком; основной чат: `agent/assistant-stream` chunk-frames; собственный журнал чанков у Host |
| Второй запрос | FIFO max 5, позиция `#1..#5`, шестой — явный `queue_full` (409), без 409 «busy» и без потери промпта |
| Отмена | `AbortController` закрывает HTTP-поток к Ollama (проверено: следующий запрос стартует сразу); для чата — `agent.cancel({kind:'user'})`; причины `user`, `navigated-away`, `tab-closed`, `beacon`, `client-gone` |
| Таймауты | first-token 90 000 мс → `model_load_failed`; stream idle 60 000 мс → `timeout`; total 300 000 мс → `timeout`; heartbeat 15 с, client-gone 60 с |
| Ретраи | нет скрытых повторов: Host-проба делает ровно один запрос; в профиле `retryPolicy {mode: normal, maxRetries: 1, retryableCodes:[RATE_LIMIT, SERVER]}` |
| Облако | нет ни одного активного облачного маршрута; Host API принимает только loopback-URL; запрос к нелокальному провайдеру даёт `NO_ADAPTER` → `cloud_blocked` |

Подробные схемы и ошибки — в [`docs/day27-contract.md`](docs/day27-contract.md) и
[`docs/host-api.md`](docs/host-api.md).

## Host API (кратко)

Base: `/local-llm/api`, только loopback, JSON. `GET /health`, `GET /status`,
`GET /state`, `GET /models`, `GET /records`, `GET /records/:id`,
`POST /prompt`, `POST /cancel`, `POST /queue/remove`, `POST /heartbeat`,
`POST /unload`. Полные схемы, примеры curl и семантика — [`docs/host-api.md`](docs/host-api.md).

Панель использует `GET /status?sessionId=…` (модели/память/очередь/`lifecycle`;
без `sessionId` — только агрегаты, без деталей чужих сессий), `POST /cancel`
(в т.ч. beacon), `POST /unload`, `POST /queue/remove`, `POST /heartbeat`.
Для verify-сценариев есть `POST /prompt` (Host-проба lifecycle, не замена основному
чату). `record.model` может быть `null`, если модель не удалось атрибутировать, —
значение не выдумывается.

## Проверки

```bash
npm test                       # offline node:test: state machine, queue, cancel,
                               # midstream, время/ошибки, observer, API, панель, профиль
npm run check                  # node --check по всем Host/fixture/script файлам
npm run verify                 # offline smoke на fake Ollama (loading/stream/queue/
                               # cancel/midstream/timeout/cloud guard), JSON-отчёт
./scripts/dev.sh               # отдельный терминал
npm run verify:live            # против реальной Ollama и Host API на :3088
```

Фактический прогон t2 (2026-12-09, DSH 0.2.1-rc.3, Ollama 0.40.21, Node v25.8.1):

- headless-проверка того же локального маршрута: `exit 0`, usage 2050 in / 48 out;
- `verify --live`: cold load detected **3 509 мс**, TTFT **4 579 мс**, 3 чанка,
  `done`; отмена на 2-м чанке → `aborted`, частичный текст сохранён, upstream закрыт;
  `unload` → `/api/ps` пуст;
- после остановки: `:3088` закрыт, `:3080` жив (401 без токена), `/api/ps` пуст.

Подробные команды и результаты — [`docs/verification.md`](docs/verification.md)
(раздел t2; t4 дополняет e2e-сценариями и браузерными скриншотами).

## Ограничения и честные замечания

- В постановке указана Ollama **0.21.2**, фактически сервер **0.40.21** (обновился
  после Day 26). OpenAI-совместимый API и `/api/ps` ведут себя как ожидается; на
  контракт это не влияет.
- `:3081` занят другим проектом; Day 27 использует только `:3088`.
- Скорость CPU-only (i7-9750H): `qwen2.5-coder:3b` ≈ 35 с на полный промпт DSH,
  `deepseek-r1:8b` ≈ 114 с; для быстрой прокрутки lifecycle лучше coder:3b.
- `qwen:1.8b` не поддерживает tools — это учебный пример `unsupported_model`, а не
  модель чата.
- Видео демонстрации — открытый пункт сдачи (не блокер). Браузерный визуальный
  стриминг подтверждается в t4; Host/движок и panel-render-smoke покрыты тестами.
- Никаких `git commit/push`, скачиваний моделей и установок ПО в рамках задачи не
  выполнялось.

## Диагностика

| Симптом | Что проверить |
|---|---|
| `MISSING_CREDENTIAL` / `No API key for provider: ollama` | `OLLAMA_API_KEY` не выставлен; `dev.sh` ставит dummy автоматически |
| Модель не установлена (`model_missing`) | `ollama list`; скачивание — только с разрешения пользователя |
| `provider_unreachable` | `curl http://127.0.0.1:11434/api/version`; сервер Ollama не запущен |
| `:3088` занят | `./scripts/stop.sh`, затем `./scripts/dev.sh`; другой порт не выбирается молча |
| Панель пишет «Host API недоступен» | `curl http://127.0.0.1:3088/local-llm/api/health`; плагин не активировался — смотрите boot-лог DSH |
| Модель долго грузится / «вечный» spinner | watchdog 90 с переведёт в `model_load_failed`; проверьте RAM и `/api/ps` |
