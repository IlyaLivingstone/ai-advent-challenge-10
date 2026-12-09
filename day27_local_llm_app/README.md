# Day 27 — локальная LLM в приложении (минимальный чат)

Сдаваемый результат: чат на DeepSeek Harness и локальной Ollama (**18 плагинов**),
без web-app bundle, без cloud-провайдеров, без coding-tools. Вместо полного
web-UI — Host-плагин-gateway и одна статическая страница с lifecycle-панелью и
кнопками-сценариями отказов.

Полный DSH-вариант с панелью `local-llm-lab` лежит в
[`full-dsh-panel/`](full-dsh-panel/README.md) как справочный: он тяжелее (~100
плагинов) и не является сдаваемым результатом.

## Зачем

Полный `@deepseek-ai/dsh-web-app` — это ~150 плагинов: workspace, files, terminal,
trajectory, skills, goals, plan mode, subagents, telemetry. Для чата на VPS они не
нужны. Здесь дерево собрано из `@deepseek-ai/dsh-sdk-minimal` (готовый минимальный
Cordis-профиль без `dsh-base` и web), а UI-слой — свой плагин.

```text
dsh --profile minimal
├─ llm, llm-pi-ai → http://127.0.0.1:11434/v1   (единственный маршрут)
├─ session, sessions, session-projection
├─ agent, agent-loop, system-prompt, tools (пустой каталог)
├─ sandbox, filesystem, subprocess, timer, llm-retry
└─ minimal-gateway                              (HTTP + SSE + UI)
```

## Запуск локально

```bash
cd day27_local_llm_app
./scripts/dev.sh
# http://127.0.0.1:3095
```

Требования: `dsh` в PATH, Ollama на `127.0.0.1:11434`, модель
`qwen3.5:4b` (3.3 GB). Другая модель — `MINIMAL_MODEL=qwen3.5:2b ./scripts/dev.sh`
или правка `apps/dsh-profile-minimal/cordis.patch.yml`.

Остановка:

```bash
./scripts/stop.sh
```

## API

| Метод | Что делает |
|---|---|
| `GET /health` | состояние, модель, накопленный текст |
| `GET /events` | SSE: `state`, `ready`, `delta`, `done`, `cancelled`, `error` |
| `POST /chat` | `{"text":"…"}` → `202` или `409 busy` |
| `POST /cancel` | `agent.cancel({kind:'user'})`, частичный текст сохраняется |
| `GET /metrics` | lifecycle-метрики: TTFT, чанки, симв/с, загрузка модели, история, busy-отказы |
| `POST /history/clear` | очистить историю ходов в памяти процесса |

Политика второго запроса: **одна генерация, второй → 409 busy**. Для чата это
честнее очереди: пользователь видит «занято» и жмёт «Стоп».

## Lifecycle-панель

Справа от чата — панель показателей:

- состояние (`idle/loading/streaming/done/error`), модель, политика очереди;
- загрузка модели: `0 мс` если модель уже в памяти, иначе время до появления
  в `/api/ps`;
- TTFT, чанки, симв/с, длительность хода;
- число `busy`-отказов;
- история последних 10 ходов; кнопка **Очистить** в заголовке истории
  сбрасывает её (и `last`) без перезапуска, `POST /history/clear`.

Во время холодного хода панель показывает «модель загружается / prefill… N с»,
после первого токена — «стриминг, TTFT …». Источник цифр — gateway: он считает
время по кадрам `agent/assistant-stream` и опрашивает `/api/ps` каждые 300 мс.

Замеры на этой машине (`qwen3.5:4b`, CPU):

| Сценарий | load | TTFT | chunks | длительность |
|---|---|---|---|---|
| холодный «17*23» | 7.98 с | 8.83 с | 3 | 9.2 с |
| тёплый «привет» | 0 мс | 0.87 с | 24 | 4.2 с |

## Кнопки-сценарии

При `MINIMAL_SCENARIOS=1` (локальный `dev.sh` ставит сам) в панели появляется
блок **Сценарии**:

| Кнопка | Что делает |
|---|---|
| Холодная загрузка | `keep_alive:0`, затем запрос → панель показывает `loading` |
| Занято (2-й запрос) | длинный запрос + второй через 0.5 с → `409 busy` |
| Обрыв посреди ответа | ждёт первые чанки и убивает `llama-server` → `TRANSPORT` |
| Модель не запустилась | запрос к Ollama с `qwen3.5:2b` (нет на диске) → 404 |
| Пользователь ушёл | закрывает SSE как при уходе → `cancelled` |

Это **не** имитация в UI: кнопки дергают реальные процессы и Ollama, а ошибки
проходят через тот же путь, что и обычные. На VPS сценарии выключены:
`deploy/minimal-dsh.service` ставит `MINIMAL_SCENARIOS=0`, endpoints отвечают
`403 scenarios_disabled`.

Подробные CLI-рецепты — [`docs/repro-failures.md`](docs/repro-failures.md).

Отмена:

- кнопка «Стоп» → `POST /cancel`;
- уход со страницы (`pagehide`) → `sendBeacon('/cancel')`;
- upstream закрывается через `agent.cancel`, а не только UI.

## Почему не SDK-протокол

`dsh-sdk-minimal` отдаёт stdio JSON-RPC, но **в протоколе нет prompt-cancel**:
агент живёт до shutdown. Поэтому gateway — обычный Host-плагин с доступом к
`ctx.agents`, где `cancel` есть. SDK-сервер и startup в профиле отключены.

## VPS

### 1. Подготовка

```bash
# Node.js 22+, Ollama
curl -fsSL https://ollama.com/install.sh | sh
ollama pull qwen2.5-coder:3b
# dsh
npm i -g @deepseek-ai/dsh
```

Модель по RAM:

| RAM | Модель | Комментарий |
|---|---|---|
| 4 GB | `qwen3.5:0.8b` | 1.2 GB, быстро |
| 8 GB | `qwen3.5:4b` | 3.3 GB, впритык с контекстом |
| 16 GB | `qwen3.5:4b` / `qwen3.5:9b` | 4b для скорости, 9b для качества |

`qwen3.5` по умолчанию генерирует thinking-блок, и тогда пользователь видит
пустой ответ, пока модель «думает». Провайдер настроен на `reasoning: off`,
который уходит в Ollama как `reasoning_effort: "none"`; без этого DSH-запрос
висел без текста.

### 2. Установка проекта

```bash
sudo mkdir -p /opt/minimal-dsh /var/lib/minimal-dsh
sudo rsync -a ./ /opt/minimal-dsh/
cd /opt/minimal-dsh
MINIMAL_DSH_HOME=/var/lib/minimal-dsh ./scripts/bootstrap.sh
```

### 3. systemd

```bash
sudo cp deploy/minimal-dsh.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now minimal-dsh
```

Ollama должен слушать только loopback:

```ini
# /etc/systemd/system/ollama.service.d/override.conf
[Service]
Environment="OLLAMA_HOST=127.0.0.1:11434"
```

### 4. Reverse proxy

Gateway не имеет своей аутентификации — наружу только через proxy с auth.

```bash
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo caddy hash-password --plaintext 'change-me'   # вставить в Caddyfile
sudo systemctl reload caddy
```

### 5. Firewall

```bash
sudo ufw allow 80,443/tcp
sudo ufw deny 3095/tcp
sudo ufw deny 11434/tcp
```

## Ограничения

- одна сессия на процесс; после рестарта история не восстанавливается;
- нет auth в gateway — только reverse proxy;
- нет tools, файлов, терминала — это чат, а не coding agent;
- CPU-only: 3B ≈ 5–15 tok/s в зависимости от vCPU;
- `qwen3.5:4b` на CPU отвечает ~2 c на «привет» и ~13 c на два предложения
  про TCP/UDP; thinking выключен намеренно, иначе ответ начинается только
  после длинного thought-блока.

## Проверки

```bash
npm test     # gateway: health, streaming, busy, cancel, пустой prompt
npm run check
```
