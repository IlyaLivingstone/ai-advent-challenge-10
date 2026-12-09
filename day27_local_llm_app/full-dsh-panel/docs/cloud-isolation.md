# Аудит облачной изоляции Day 27

Статус: t2 (implementation), 2026-12-09. Проверки — на изолированном
`DSH_HOME=day27_local_llm_app/.dsh-home`, профиль `day27-local`. Никакие другие
проекты и `:3080` не затрагивались.

Цель: в профиле Day 27 есть **ровно один** LLM-маршрут — локальная Ollama
(`http://127.0.0.1:11434/v1`), и ни один запрос не может незаметно уйти в облако.

## 1. Что выключено в профиле

Файл: `apps/dsh-profile-local-llm/cordis.patch.yml`. Все записи ниже имеют
`disabled: true` (проверяется `packages/dsh-local-llm-lab/test/profile.test.js`).

| Запись | Что делает в стоке | Статус Day 27 |
|---|---|---|
| `llm-deepseek` | маршрут `deepseek-official` | `disabled: true` |
| `llm-deepseek-account` | аккаунтная авторизация DeepSeek | `disabled: true` |
| `deepseek-account` | платформенный аккаунт | `disabled: true` |
| `web-search-deepseek` | облачный web search | `disabled: true` |
| `web-deepseek-api` | облачный web fetch | `disabled: true` |
| `account-controller` | pending-аккаунт, boot-warning | `disabled: true` |
| `session-title-llm` | авто-заголовок через LLM (лишний вызов) | `disabled: true` |
| `session-log-deepseek` | досыл хвоста лога в официальный API | `disabled: true` |
| `plugin-package-inventory-deepseek` | инвентарь пакетов в официальный API | `disabled: true` |
| `otel` | OTLP-экспорт | `disabled: true` |
| `session-telemetry-otel` | OTel-телеметрия сессии | `disabled: true` |
| `desktop-product-telemetry` / `product-analytics` | продуктовая телеметрия | `disabled` вне desktop (по стоку; отдельно не включались) |

Активны только:

- `llm-pi-ai` с единственным провайдером `ollama`
  (`api: openai-completions`, `baseURL: http://127.0.0.1:11434/v1`,
  `apiKeyEnv: OLLAMA_API_KEY`, `streamIdleTimeoutMs: 60000`,
  `retryPolicy {mode: normal, maxRetries: 1, retryableCodes:[RATE_LIMIT, SERVER]}`,
  3 локальные модели);
- `agent-default-model` → `ollama/qwen2.5-coder:3b`;
- `local-llm-lab` (наш Host-плагин; LLM-маршрутов не регистрирует).

## 2. Доказательства

### D1. `--dump-config`: единственный LLM-адаптер — `llm-pi-ai/ollama`

```bash
cd day27_local_llm_app
export DSH_HOME="$PWD/.dsh-home"
./scripts/bootstrap.sh
dsh --profile day27-local --dump-config > /tmp/day27-dump.yml 2>/tmp/day27-dump.err
echo $?                        # 0
cat /tmp/day27-dump.err        # пусто: ни warning, ни error
grep -nE 'id: (llm-pi-ai|llm-deepseek|deepseek-account|agent-default-model|local-llm-lab)' /tmp/day27-dump.yml
```

Наблюдалось (2026-12-09):

- `rc=0`, stderr пуст, 1302 строки composed config;
- `llm-pi-ai` — активная запись с `baseURL: http://127.0.0.1:11434/v1`;
- `llm-deepseek`, `llm-deepseek-account`, `deepseek-account` — `disabled: true`;
- `agent-default-model` — `provider: ollama`, `model: qwen2.5-coder:3b`;
- `local-llm-lab` — активная host-строка, `inject: [webServer, llm, agents]`.

Проверка «нет другого активного адаптера»: в patch нет ни одного `name:`, кроме
`@deepseek-ai/dsh-llm-pi-ai` и `@deepseek-ai/dsh-agent-default-model`, для LLM-строк;
все облачные записи несут `disabled: true`. Автотест:
`test/profile.test.js` — «one local Ollama route…» и «all cloud routes/helpers are
explicitly disabled».

### D2. Runtime-проба маршрута pi-ai → Ollama

Временный headless-вариант **того же** профиля (bundles `dsh-base` + `dsh-headless`,
тот же `cordis.patch.yml`; создан в `.dsh-home`, после проверки удалён):

```bash
DSH_HOME="$PWD/.dsh-home" OLLAMA_API_KEY=ollama-local \
  dsh --profile day27-headless-verify --json "Скажи ровно одно слово: привет"
# exit 0; usage: {"inputTokens":2050,"outputTokens":48,"totalTokens":2098}
```

Это подтверждает, что маршрут `llm-pi-ai` → `127.0.0.1:11434/v1` работает с
нашими моделями и настройками (ретраи/таймауты), а не только в спайке t1.

### D3. Облачный провайдер не имеет маршрута

Из спайка t1 (S13) на том же профиле:
`agent-default-model: deepseek-official/deepseek-flash` →
`NO_ADAPTER: no adapter registered for provider "deepseek-official"` — это не
сетевой отказ, а отсутствие адаптера. В нашем UI/API этот код маппится в
`cloud_blocked` (см. `src/errors.js` и `test/errors.test.js`).

### D4. Host API не принимает нелокальный endpoint

`OllamaClient` в `src/ollama.js` валидирует base URL при создании:

```js
new OllamaClient({ baseURL: 'http://api.deepseek.com/v1' })
// throws InvalidBaseUrlError: разрешён только loopback (Ollama на 127.0.0.1)
```

Разрешены только `127.0.0.1`, `localhost`, `::1`; URL из тела HTTP-запроса не
принимается вообще (модель — только имя модели, `POST /prompt` не содержит URL).
Автотесты: `test/service.test.js` — «rejects empty prompts and non-local base URLs»,
`test/profile.test.js`.

### D5. Реальный статус Host API показывает только локальный endpoint

```bash
curl -s http://127.0.0.1:3088/local-llm/api/status | jq '{baseURL, provider, ollama, model}'
```

Наблюдалось: `baseURL:"http://127.0.0.1:11434"`, `provider:"ollama"`,
`ollama.version:"0.40.21"`, `model:"qwen2.5-coder:3b"`; в `models[]` ровно три
локальные модели профиля.

### D6. Сетевой контроль во время генерации

Инструменты `lsof`/`nettop` в песочнице недоступны, поэтому **честно: не
проверено** в t2. Косвенные факты: (а) в composed config нет активного облачного
адаптера; (б) runtime-проба D2 прошла к 127.0.0.1; (в) Host API использует только
loopback URL. t4 может дополнить `nettop`/сетевым логом на своей машине.

## 3. Остаточные риски (честно)

1. `web-fetch`/`http`-инструменты по прямому URL модели/пользователя — это сеть, но
   не LLM-провайдер; в профиле `tool-web` не активен, `web-search-deepseek` выключен. Если
   пользователь явно вызовет web-инструмент, это не «облачная модель».
2. Marketplace/plugin-manager могут ходить в npm-реестр при установке плагинов; в
   Day 27 установок нет, `scripts/bootstrap.sh` работает только с локальными
   symlink-ами.
3. Телеметрия DSH-клиента отключается в профиле (`otel`, `session-telemetry-otel`),
   но полностью гарантировать отсутствие posthog-подобных вызовов нельзя —
   фиксируется как ограничение, не как «облачная модель».
4. `OLLAMA_HOST` не переопределяется в `dev.sh`; `baseURL` — только
   `127.0.0.1:11434/v1`.

## 4. Вывод

Профиль Day 27 облачно-чистый по конфигурации и по коду: единственный LLM-маршрут —
локальная Ollama, облачные адаптеры отключены, Host API не может создать соединение
с нелокальным провайдером. Runtime-сетевой контроль (D6) остаётся пунктом для t4.
