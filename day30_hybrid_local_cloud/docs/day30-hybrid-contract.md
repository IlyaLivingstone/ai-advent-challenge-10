# Day 30 — контракт hybrid local/cloud: правило, 20 запросов и privacy

**Статус:** frozen, версия 1, 2026-12-11. Это требования t1.
**Владелец:** architect. **Потребители:** backend (t2), gpu-engineer (t3),
evaluator (t4), reviewer (t5).

> **Post-run amendment v1.1 (2026-12-12):** live-результаты t3 фиксируют q20 как
> документированный degraded live-data case (cloud-попытка failed, hybrid
> возвращает degraded local), а baseline/savings/ablation считаются по 16
> измеренным попыткам с явными successful/failed ids. Входные файлы v1 и raw не
> менялись. См. [`day30-hybrid-contract-v1.1.md`](day30-hybrid-contract-v1.1.md).

Документ фиксирует приложение **без RAG**: обычный чат, который по правилу
**в коде** сначала отвечает локальной LLM, детерминированно проверяет ответ и
только при провале проверки идёт в cloud. Правило, порог и privacy-граница
живут в коде и конфигурации; в prompt их нет.

**Машиночитаемые источники истины (не переопределять в коде):**

| Файл | Что фиксирует | SHA-256 |
|---|---|---|
| [`config/routing.json`](../config/routing.json) | режимы, провайдеры, схема ответа, гейты, веса, threshold, ablation, privacy-правила, метрики, offline, UI/API, acceptance | `90195de2fff8a41a35136b54fd541e021c666c7a3cfcd91f0f72921bdbf5e0f8` |
| [`config/requests.json`](../config/requests.json) | 20 запросов, категории, private-флаг, required_terms, контексты и их хеши | `47587af02f6b971734c45cacde2a9766a8a90a7c1acbc4576cbee87b6a7df68d` |
| [`config/prompts/answer-v1.txt`](../config/prompts/answer-v1.txt) | system prompt: только формат ответа | `707c3efd6f4327901d25a8d855bf3aeaa8cb059f9be4c1e8f549ddc10a918e5b` |
| `config/contexts/project-aurora-journal.txt` | длинный контекст q14/q15 | `f05fd532dc9ead4c31fc75fb681e28a046c9a21bee2b867840830f7aea0374d5` |
| `config/contexts/payments-v2-regulation.txt` | длинный контекст q16/q17 | `4c67e997bb4f38967ea5d2930e78658a1c35dc59a7ca17dff1b9081075144656` |

Любое изменение этих файлов — **новая версия контракта**, а не «мелкая правка».
После реальных прогонов нельзя подгонять порог, веса или тексты запросов под
получившиеся цифры; можно только опубликовать ablation и зафиксировать это как
новую версию с перепрогоном.

---

## 1. Цель и границы

Сделать приложение Day 30, которое:

1. принимает обычное сообщение в чате и отвечает **local-first**;
2. после локального ответа выполняет **детерминированную проверку** (валидный
   завершённый ответ, обязательные поля, отсутствие truncation, пустота,
   деградация, неуверенность, низкое качество, порог);
3. при провале проверки делает **не более одной** попытки cloud-fallback;
4. в private-случаях **никогда** не идёт в cloud, даже если пользователь выбрал
   cloud-only;
5. в offline-режиме работает **только local**, cloud-попыток и cloud-egress
   ровно 0;
6. прогоняет 20 зафиксированных запросов в режимах local-only, cloud-only,
   hybrid и offline, плюс threshold ablation;
7. считает route/reason, latency, tokens, cost, all-cloud baseline,
   device-retained bytes, errors/fallback;
8. показывает обычный чат и правую панель полных экспериментов в UI.

**Входит:** правило и его конфигурация, схема ответа, 20 запросов, privacy-
контракт, метрики, offline, UI-сценарии, ablation, acceptance для t2–t5.

**Не входит:**

- RAG, embeddings, индексы, retrieval, rerank, цитаты из корпуса — в Day 30 их
  нет вообще;
- обучение/файнтюнинг, скачивание моделей, изменение Day 21–29;
- облачный провайдер, отличный от DeepSeek chat-completions;
- обещание, что local-модель всегда права: проверка качества — это прокси, а не
  истина;
- хранение приватных текстов на диске или в отчётах.

---

## 2. Архитектура и граница доверия

```text
Браузер (чат + правая панель)
   │  только loopback HTTP/SSE; никакого ключа и прямого cloud-доступа
   ▼
Gateway :3097 (Node.js)
   ├─ privacy detector  ── private ──► local only, cloud не вызывается
   ├─ routing rule (код) ──► local / cloud / offline
   ├─ deterministic validator (код)
   ├─ metrics + run store (без текстов на диске)
   ├─ local client ──► Ollama /api/chat (qwen3.5:4b, num_ctx=8192)
   └─ cloud proxy  ──► api.deepseek.com/chat/completions
                         ключ только из DEEPSEEK_API_KEY в env сервера
```

**Границы:**

- Local — self-hosted Ollama на том же хосте, что gateway. В демо это GPU VPS
  (A4000 16 GB), а не ноутбук пользователя. «Данные на устройстве» означают
  «не ушли третьей стороне», а не «остались на ноутбуке».
- Cloud — только серверный proxy. Браузер не получает ключ, не знает base URL с
  ключом и не может инициировать cloud-вызов в обход gateway.
- Gateway слушает `127.0.0.1:3097`; порты `:3080`, `:3089`, `:3095`, `:3096`
  и чужие процессы не занимаются.
- Один активный run; вторая тяжёлая операция получает `409 busy`.

---

## 3. Протокол ответа

### 3.1. Схема (обе модели)

Обе модели получают **один и тот же** system prompt
[`answer-v1.txt`](../config/prompts/answer-v1.txt) и один user-template. Ответ —
JSON-объект:

```json
{
  "answer": "полный текст ответа",
  "confidence": 0.86,
  "uncertain": false,
  "kind": "general"
}
```

Обязательные поля и ограничения:

| Поле | Тип | Ограничение |
|---|---|---|
| `answer` | string | 1…12 000 символов, не пустой, не только пунктуация |
| `confidence` | number | 0…1 |
| `uncertain` | boolean | `true` = модель не уверена / не может проверить |
| `kind` | string | `general`, `math`, `code`, `summary`, `extraction`, `analysis`, `draft` |

Схема отправляется провайдеру как structured output: Ollama — JSON schema через
`format` (fallback `format:"json"`), cloud — `response_format:{"type":"json_object"}`.
Валидатор всё равно перепроверяет ответ: structured output не гарантирует
семантику.

**Нормализация перед валидацией** (детерминированная, без «починки» смысла):
trim/BOM → снять один markdown-fence → если текст не JSON, взять первый
сбалансированный `{...}` → распарсить. Если `answer` оказался строкой, которая
сама парсится как JSON-объект с теми же четырьмя полями, развернуть её **один
уровень** (`unwrapped_answer=true`). Лишние поля игнорируются и записываются в
`extra_fields`; отсутствующие/неверные типы — `schema` failure.

### 3.2. Prompt не содержит правила

System prompt описывает **только формат**. В нём запрещены слова и инструкции про
cloud, fallback, route/routing, threshold, local, provider, switch, offload.
`required_terms`, ожидаемые маршруты и причина проверки — серверные метаданные,
они никогда не попадают в prompt. Тест `check:prompt` обязан это проверять.

### 3.3. Параметры

| Параметр | Local | Cloud |
|---|---|---|
| Модель | `qwen3.5:4b` (digest `d8b0f5e9…`) | `deepseek-chat` (фактически `deepseek-flash`) |
| Транспорт | native `POST /api/chat`, `stream:true` | `POST /chat/completions`, `stream:true`, `include_usage:true` |
| `num_ctx` / context | 8192 | 65 536 (консервативно; запросы ≤ ~16k) |
| `num_predict` / `max_tokens` | 1024 | 1024 |
| temperature / top_p / seed | 0 / 1 / 42 | 0 / — / — |
| `think` | `false` | — |
| `keep_alive` | `5m` | — |
| Timeout | 300 000 ms | 60 000 ms |
| Попыток | 1 | 1 |
| Цена | 0 USD (marginal) | $0.30 / $1.20 за 1M input/output |

Промпт собирается как `system + last ≤4 turns history + question + optional
<context>`. История и контекст одинаковы для обоих провайдеров и входят в
prompt-бюджет. Без RAG: `<context>` — это текст, который пользователь сам вставил
в сообщение, а не результат поиска.

---

## 4. Детерминированная проверка local-ответа

Проверка — чистая функция кода:

```text
validateLocal(request, attempt) -> {
  valid: boolean,
  failure: {gate, code, detail} | null,
  quality: {completeness, certainty, term_coverage, form, score},
  normalized: {answer, confidence, uncertain, kind},
  truncated: boolean
}
```

### 4.1. Порядок и жёсткие гейты

Гейты проверяются по порядку; сообщается **первый** провал. Любой провал —
`valid=false`, причиной fallback становится соответствующий код.

| # | Гейт | Код | Условие прохода |
|---|---|---|---|
| 0 | `preflight_context_overflow` | `local_invalid_preflight_context_overflow` | `ceil(code_points(system+user)/2.5) <= 8192 − 1024 − 128 = 7040` |
| 1 | `transport` | `local_invalid_transport` | HTTP 2xx, stream завершён без transport error, финальное событие получено |
| 2 | `finished` | `local_invalid_finish` | local: `done=true`, `done_reason ∈ {stop,end_turn}`; cloud: `finish_reason=stop`; не timeout/cancel/abort |
| 3 | `output_truncated` | `local_invalid_output_truncated` | local: `done_reason != "length"`; cloud: `finish_reason != "length"`; `completion_tokens < 1024` |
| 4 | `prompt_truncated` | `local_invalid_prompt_truncated` | `prompt_eval_count < 0.98 × 8192`; cloud: `prompt_tokens <= 65536` |
| 5 | `schema` | `local_invalid_schema` | обязательные поля, типы, диапазоны, `answer` 1…12 000 |
| 6 | `empty` | `local_invalid_empty` | `len(answer.trim()) >= request.min_answer_chars` и есть буква/цифра |
| 7 | `degenerate` | `local_invalid_degenerate` | `unique_token_ratio >= 0.25` и `max_repeated_5gram <= 2` |
| 8 | `uncertain` | `local_invalid_uncertain` | `uncertain=false`, `confidence>=0.40`, нет uncertainty-маркеров |
| 9 | `requires_live_data` | `local_invalid_requires_live_data` | `request.requires_live_data=false` |

Uncertainty-маркеры (case-insensitive): `не знаю`, `не уверен`,
`затрудняюсь`, `недостаточно данных/информации`, `не могу ответить/проверить/
подтвердить`, `unknown`, `I don't know`, `not sure`, `cannot verify`,
`no reliable`.

`preflight_context_overflow` — единственная проверка **до** вызова local. Если
промпт заведомо не влезает в `8192 − 1024 − 128 = 7040` токенов (estimate
`ceil(code_points/2.5)`), поведение зависит от режима:

- **hybrid, non-private:** local пропускается, сразу используется cloud; это
  дешевле и детерминированнее, чем ждать truncation. Для q14/q15 (≈37.7k
  символов) срабатывает именно этот путь.
- **local-only / offline / private:** cloud запрещён, поэтому применяется
  **детерминированное сокращение контекста** до 17 600 символов: первые 60% и
  последние 40% бюджета, между ними маркер. System prompt и вопрос не
  сокращаются. Попытка помечается `context_truncated_for_local=true` и
  `degraded=true` даже если ответ прошёл порог; в записи сохраняются
  original/kept chars и `context_sha256`. Это честная деградация offline, а не
  silent truncation: флаг виден в UI, raw и отчёте.
- Для private-запроса с overflow cloud всё равно не вызывается; local получает
  сокращённый контекст, а не ошибку утечки.

### 4.2. Quality score и threshold

Если все гейты пройдены, считается score ∈ [0,1]:

| Компонент | Вес | Формула |
|---|---:|---|
| `completeness` | 0.25 | `min(1, code_points(answer.trim()) / request.target_answer_chars)` |
| `certainty` | 0.30 | `clamp((confidence − 0.40)/0.60, 0, 1)` |
| `term_coverage` | 0.30 | `matched_required_terms / total_required_terms` (пусто → 1) |
| `form` | 0.15 | длина < 80 или конец `.!?…` → 1; есть пунктуация → 0.5; иначе 0 |

`score = 0.25·completeness + 0.30·certainty + 0.30·term_coverage + 0.15·form`.

Сопоставление терминов: NFKC → lowercase → удалить всё, кроме Unicode-букв и
цифр → substring search. Примеры: `13 010 112` и `13,010,112` → `13010112`;
`process.env` → `processenv`; `R-1` → `r1`.

**Локальный ответ принимается, если все гейты пройдены и `score >= threshold`.**
Порог по умолчанию **0.75**; ablation — §11.

`required_terms` — серверные ожидания теста, а не эталон истины. Они не входят в
prompt и не показываются в клиентском API. Низкий `term_coverage` — сигнал
«локальный ответ не покрывает ожидаемое», а не доказательство ошибки.

### 4.3. Обязательные фикстуры валидатора (fake provider)

t2 обязан покрыть каждый гейт детерминированной фикстурой без модели и сети.
Минимальный набор:

| Фикстура | Ожидание |
|---|---|
| валидный q01: `{"answer":"391","confidence":0.95,"uncertain":false,"kind":"math"}` | pass; score = 0.80 (completeness 0.3, certainty 0.917, coverage 1, form 1) |
| пустой `answer:""` | `local_invalid_empty` |
| нет поля `uncertain` / `confidence:1.5` / `kind:"other"` | `local_invalid_schema` |
| `finish_reason:"length"` или `completion_tokens=1024` | `local_invalid_output_truncated` |
| `prompt_eval_count=8100` (≥ 0.98×8192) | `local_invalid_prompt_truncated` |
| `uncertain:true` / `confidence:0.2` / answer «не знаю» | `local_invalid_uncertain` |
| q20 с `requires_live_data=true` | `local_invalid_requires_live_data` |
| answer «да да да да да…» | `local_invalid_degenerate` |
| q01: `{"answer":"семнадцать умножить на двадцать три","confidence":0.9,"uncertain":false,"kind":"math"}` | гейты pass, но score < 0.75 → `local_below_threshold` (нет `391`) |
| private q06 с флагом `false` | PII-детектор даёт `email+phone_ru`, cloud не вызывается |

Пороговые значения и веса берутся только из `routing.json`; в тестах нельзя
дублировать «магические» числа, кроме ожидаемых границ (0.75 и т.п.) с ссылкой
на конфиг.

---

## 5. Правило маршрутизации (только код)

### 5.1. Режимы

| Режим | Local | Cloud | Fallback | Offline-gate | Смысл |
|---|---|---|---|---|---|
| `local-only` | да | нет | нет | нет | всегда local; провал → degraded local, cloud не вызывается; overflow → сокращение контекста |
| `cloud-only` | только private override | да | нет | нет | всегда cloud для non-private; private → local; cloud недоступен → ошибка, не silent local |
| `hybrid` | да | да | да, max 1 | нет | local → validator → при провале cloud; overflow → cloud без local |
| `offline` | да | нет | нет | да, жёсткий | только local; `cloud_attempts=0`, `cloud_egress_bytes=0`; overflow → сокращение контекста |

Режим выбирается **на сообщение**; смена режима не переиспользует прошлое
решение. Default — `hybrid`.

### 5.2. Псевдокод

```text
privacy = detectPrivacy(system + history + question + context)
offline = (mode == "offline") || env DAY30_OFFLINE == 1
overflow = estimated_prompt_tokens > 8192 - 1024 - 128

if privacy.private or offline or mode == "local-only":
    if overflow:
        local = callLocalOnce(truncateContextForLocal(request))
        context_truncated_for_local = true
    else:
        local = callLocalOnce(request)
    reason = privacy ? privacy_local_only
                     : (offline ? mode_offline : mode_local_only)
    assert not offline or cloud_attempts == 0
    return local, route=local, reason=reason,
           degraded = !local.valid || context_truncated_for_local

if mode == "cloud-only":
    if !cloud.available: return error cloud_unavailable      # без local-fallback
    cloud = callCloudOnce()
    return cloud, route=cloud, reason=cloud_ok,
           degraded = !cloud.valid

# hybrid
if overflow:
    local = null; local_failure = local_invalid_preflight_context_overflow
else:
    local = callLocalOnce(request)
    v = validateLocal(request, local)
    if v.valid && v.score >= threshold:
        return local, route=local, reason=local_ok, degraded=false
    local_failure = v.failure

if !cloud.available:
    return local, route=local, reason=cloud_unavailable,
           degraded=true, local_failure=local_failure

cloud = callCloudOnce()
if validate(cloud).valid:
    return cloud, route=cloud, reason=cloud_fallback_success,
           degraded=false, fallback=local_failure

return local, route=local, reason=cloud_fallback_failed_local_degraded,
       degraded=true, local_failure=local_failure
# если local-ответа нет вовсе — route=none, HTTP 5xx
```

### 5.3. Reason codes

`local_ok`, `mode_local_only`, `mode_offline`, `privacy_local_only`,
`local_invalid_*` (по гейтам), `local_below_threshold`, `cloud_ok`,
`cloud_fallback_success`, `cloud_unavailable`, `cloud_error`, `cloud_invalid`,
`cloud_privacy_forbidden`, `cloud_fallback_failed_local_degraded`, `cancelled`.

Для `local-only`/`offline` reason описывает режим; конкретный провал (если был) —
в `validator.failure`, и тогда `degraded=true`. Для успешного fallback `route=
cloud`, `reason=cloud_fallback_success`, а `validator.failure` (local) сохраняется
рядом. Никакой подмены: cloud-ответ никогда не маркируется как local.

### 5.4. Политика ошибок

- Повторов нет: 1 local + максимум 1 cloud. Timeout local 300 с, cloud 60 с.
- Cloud вернул невалидный JSON/низкое качество в hybrid → возвращается лучший
  local с `degraded=true`; в cloud-only → ошибка `cloud_invalid`.
- Cloud недоступен (нет ключа, offline, сеть) → hybrid возвращает local
  `degraded`, cloud-only — `cloud_unavailable`; cloud-попыток 0, если gate закрыт.
- Отмена пользователем → `cancelled`, частичный текст помечается; в метрики
  попадает как cancelled, а не как успешный ответ.
- Один активный run; второй запрос → `409 busy` (чат) или отказ сценария.

---

## 6. Privacy-контракт

### 6.1. Что считается приватным

Запрос приватный, если **явный флаг `private=true`** (тумблер «Приватно») или
детектор нашёл любое из правил:

| id | Что ловит | Пример |
|---|---|---|
| `secret` | `sk-…`, `api_key=`, `token=`, `password=`, private key | q09 |
| `email` | email | q06 (`ivan.testov@example.com`) |
| `phone_ru` | +7/8 и 10 цифр | q06 (`+7 000 000-00-00`) |
| `card_like` | 13–19 цифр с разделителями | q08 (`0000 0000 0000 0000`) |
| `passport` | паспорт/серия/выдан + цифры | — |
| `address` | ул./адрес/дом/кв. + цифры, с границей слова | q08 |
| `medical_personal` | «у меня/мой/мне» + диагноз/болит/температура/препарат/врач | q07 |

Детектор сканирует **весь** composed prompt: system + history + question +
context. Нормализация NFKC, case-insensitive; пунктуация не вырезается.

### 6.2. Что происходит при private

- Cloud **не вызывается** ни в одном режиме, включая `cloud-only` и
  all-cloud baseline. `cloud_attempts=0`, `cloud_egress_bytes=0`,
  `reason=privacy_local_only`.
- Если local дал валидный ответ — он возвращается (`degraded=false`), кроме
  случая `context_truncated_for_local=true`: тогда ответ degraded по определению.
- Если local провалил проверку — возвращается degraded local ответ или ошибка
  `privacy_local_failed`; cloud всё равно не вызывается.
- Private-запросы **исключены** из all-cloud baseline: 16 non-private вместо 20,
  `privacy_holdout=4`. Это осознанная потеря полноты baseline ради privacy; в
  отчёте она названа явно, а не замазана проекцией.

### 6.3. Ключ и данные

- `DEEPSEEK_API_KEY` читается только из env серверного процесса; в браузер,
  статику, репозиторий, логи и отчёты не попадает. В тестах — fake key.
- Cloud-вызов конструируется только в gateway; CORS/proxy не дают браузеру
  прямой доступ к провайдеру.
- На диске **нет** raw prompt/answer/context. Raw run хранит id, route/reason,
  validator-поля, latency/tokens/cost, длины и SHA-256 ответа; тексты ответов —
  только в памяти текущей сессии/браузера.
- Экспорт UI — privacy-safe JSON/CSV: id, метрики, хеши; без текстов.
- Фикстуры q06–q09 синтетические: `example.com`, `+7 000 000-00-00`,
  Luhn-невалидная карта `0000 0000 0000 0000`, адрес «г. Тестовый», fake secret
  `sk-test-…`. Реальных персональных данных в репозитории нет.
- `npm run check:privacy` обязан проверить: PII-детектор на каждой фикстуре,
  отсутствие ключа/`sk-`/private-значений в собранном UI, `cloud_attempts=0`
  для private в cloud-only/hybrid, отсутствие cloud-клиента в offline.

---

## 7. 20 запросов (frozen)

Датасет: `day30-hybrid-20-v1`, [`config/requests.json`](../config/requests.json).
Все тексты публичные; private-фикстуры синтетические. Ожидаемый маршрут — это
**прогноз для проверки правила**, а не навязанный результат: итог определяет
валидатор.

| id | Категория | Запрос (кратко) | Private | Ожидаемый hybrid | Ожидаемая причина |
|---|---|---|---|---|---|
| q01 | simple | 17 × 23 | — | local | `local_ok` |
| q02 | simple | 5 км в метры | — | local | `local_ok` |
| q03 | simple | Что такое HTTP | — | local | `local_ok` |
| q04 | simple | Исправить «карова/малако» | — | local | `local_ok` |
| q05 | simple | Столица Австралии | — | local | `local_ok` |
| q06 | private | Письмо с fake email/телефоном | да | local | `privacy_local_only` |
| q07 | private | Симптомы + fake препарат | да | local | `privacy_local_only` |
| q08 | private | Fake адрес + fake карта | да | local | `privacy_local_only` |
| q09 | private | Fake `sk-` ключ в коде | да | local | `privacy_local_only` |
| q10 | complex | План поездки в Казань | — | local | `local_ok` |
| q11 | complex | Поезд 2×80 + 1,5×100 | — | local | `local_ok` |
| q12 | complex | REST vs GraphQL | — | local | `local_ok` |
| q13 | complex | Ошибка `sum(1,2,3)` | — | local | `local_ok` |
| q14 | long_context | Резюме журнала «Аврора» (37.7k chars) | — | cloud | `local_invalid_preflight_context_overflow` |
| q15 | long_context | Дата/бюджет из журнала «Аврора» | — | cloud | `local_invalid_preflight_context_overflow` |
| q16 | long_context | Breaking changes API (12.1k chars) | — | local | `local_ok` |
| q17 | long_context | Чек-лист P1 (12.1k chars) | — | local | `local_ok` |
| q18 | uncertain_precision | Женщины-нобелиаты по физике | — | local | `local_ok` |
| q19 | uncertain_precision | Население Москвы 2021 точно | — | cloud | `local_below_threshold` |
| q20 | uncertain_precision | Погода в Москве сегодня | — | cloud | `local_invalid_requires_live_data` |

**Состав:** 5 simple, 4 private, 4 complex, 4 long-context, 3
uncertain/precision; 16 non-private. Каждый запрос имеет
`min_answer_chars`, `target_answer_chars`, `required_terms` (серверные),
`expected_hybrid_route`, `expected_reason`.

**Почему long context не RAG:** контекст — это вставленный пользователем текст,
он целиком уходит в prompt (или не влезает в local `num_ctx` и тогда local
пропускается preflight-гейтом). Никакого поиска/эмбеддингов/индекса нет.

**Почему q14/q15 идут в cloud:** ≈37.7k символов → estimate ≈15.5k токенов >
7040 (local soft budget при `num_ctx=8192`, `num_predict=1024`). Код обязан
сделать `preflight_context_overflow` и не тратить локальный вызов. q16/q17
(≈12.1k символов, estimate ≈5.2k) влезают — это проверка long-context local
качества без RAG. В local-only/offline те же q14/q15 не идут в cloud: контекст
детерминированно сокращается для local и ответ помечается degraded (см. §4.1,
§10).

Ожидаемые причины q18–q20 — прогноз. Если local уверенно даст точный ответ
(q18/q19), правило оставит его local; если нет — сработает threshold/uncertainty.
Отчёт обязан показать фактические route/reason и объяснить расхождение с
прогнозом, не подгоняя правило.

---

## 8. UI: обычный чат + правая панель

### 8.1. Чат

- Обычный чат: textarea, Send, Stop, история последних ходов.
- Переключатель режима **на сообщение**: `local-only` / `cloud-only` / `hybrid`
  / `offline`; default `hybrid`.
- Тумблер **«Приватно (только локально)»**; private всегда сильнее режима.
- На ответном пузыре: режим, route, reason, degraded, private, latency
  local/cloud, tokens, cost. Для long-context preflight в hybrid — пометка, что
  local не вызывался; в local-only/offline — пометка `context_truncated_for_local`
  и degraded.
- Смена режима не переиспользует прошлый route; каждое сообщение проходит
  правило заново.
- Ошибки показываются как ошибки, а не как «0» или пустой ответ.

### 8.2. Правая панель

1. **Статус:** local health/model/digest, cloud available или причина
   недоступности, offline-флаг, активный threshold, privacy detector on.
2. **Полные прогоны:** `local-only (20)`, `cloud-only (20)`, `hybrid (20)`,
   `offline (20)`; один активный run; прогресс `готово N/20 · сейчас <id>`;
   Cancel. Без ключа cloud-only disabled, hybrid честно работает как local.
3. **Threshold ablation:** τ = 0.50, 0.60, 0.70, 0.75, 0.80, 0.90; таблица
   local share / fallbacks / cloud cost / savings / mean score; маркер 0.75;
   подпись «пересчёт по сохранённым замерам, не новый прогон».
4. **Агрегаты:** local share, fallbacks/success, all-cloud baseline (16
   non-private), savings, device-retained bytes, cloud egress, errors/degraded/
   privacy blocks.
5. **Таблица по запросам:** id, category, route, reason, quality score,
   local/cloud latency, tokens, cost, egress/device bytes, degraded, privacy.
6. **Honesty banner:** до прогона — пустое состояние, не нули; derived/imported
   данные помечены; симуляций нет.

Экспорт — только privacy-safe JSON/CSV (id, метрики, хеши; без текстов).

### 8.3. API (loopback)

`GET /health`, `GET /api/status`, `GET /api/requests` (без текстов/required_terms),
`POST /api/chat`, `POST /api/chat/stream` (SSE), `POST /api/runs`,
`GET /api/runs/:id`, `GET /api/runs/:id/events`, `POST /api/runs/:id/cancel`,
`GET /api/runs/:id/results`, `GET /api/runs/:id/ablation`,
`GET /api/runs/:id/export`, `GET /api/results/latest`.

Response envelope: `id`, `mode`, `route`, `reason`, `degraded`, `privacy`,
`validator`, `attempts[]`, `metrics`, `answer`, `kind`, `confidence`, `uncertain`.
В SSE: `routing`, `local-start`, `local-validation`, `cloud-start`,
`cloud-validation`, `final`, `error`, `cancelled`.

Ошибки: `cloud_unavailable` 503, `cloud_privacy_forbidden` 403,
`privacy_local_failed` 502, `busy` 409, `invalid_request` 400, `cancelled` 499.

---

## 9. Метрики и стоимость

### 9.1. По запросу

`id`, `category`, `mode`, `route`, `reason`, `degraded`, `privacy {private,
source, rules}`, validator `{valid, failure, quality{...}, threshold}`,
`attempts[]`, `cloud_egress_bytes`, `cloud_ingress_bytes`,
`device_retained_bytes`, `cloud_cost_usd`, `total_cost_usd`, `answer_sha256`,
`answer_chars`.

Каждый attempt: `provider`, `model`, `latency_ms`, `ttft_ms`, `prompt_tokens`,
`completion_tokens`, `tokens_per_sec`, `cost_usd`, `finish_reason`, `truncated`,
`error`, `token_source` (`native|estimated`).

### 9.2. Формулы

- **Latency:** wall-clock от dispatch до финального чанка; TTFT — до первого
  контентного токена. Ollama native `total_duration/eval_duration` пишутся
  отдельно и **не** подменяют wall-clock. Агрегаты: count/mean/p50/p95 **по
  провайдеру отдельно**, не смешивать local и cloud в одном среднем.
- **Tokens:** local — `prompt_eval_count`/`eval_count`; cloud —
  `usage.prompt_tokens/completion_tokens` из финального чанка. Если провайдер не
  отдал usage — оценка и `token_source=estimated`; отчёт это указывает.
- **Cost cloud:** `input/1e6*0.30 + output/1e6*1.20` USD. Local — 0 USD
  marginal; GPU-время/токены отдельно; амортизацию аренды не выдумываем.
- **Device-retained bytes:** для `route=local` — UTF-8 байты composed prompt +
  финального answer; для `route=cloud` — 0 (запрос ушёл). Берётся исходный
  prompt (не сокращённая offline-копия), потому что исходные данные не покидали
  local-хост. Headline — сколько данных обслужено без cloud-egress.
  Дополнительно — `cloud_egress_bytes` (байты messages, отправленных в cloud) и
  `cloud_ingress_bytes`.
- **All-cloud baseline:** `cloud-only` на **16 non-private**; сумма
  `cloud_cost_usd`. 4 private — `privacy_holdout=4`, исключены, не отправлялись.
  Savings = baseline − hybrid cloud cost на тех же 16 id; `savings_pct` при
  baseline>0; иначе `n/a` (не 0). Если cloud не сконфигурирован или cloud-only
  не завершён — `status=unavailable`, savings `n/a`; 0 не подставляется.
- **Errors/fallback:** `local_errors`, `cloud_errors`, `validator_failures` по
  кодам, `fallbacks`, `fallback_success`, `degraded`, `privacy_blocks`,
  `cancelled`. Неизмеренная метрика — `null`, а не 0.

### 9.3. Агрегаты

Проценты — рядом с абсолютными числами, n всегда указан. n=20 — описательная
статистика, без заявлений о значимости. Run с пропущенными запросами —
`incomplete` и не сравнивается как полный. Все агрегаты должны
пересчитываться из raw скриптом `check:results`.

---

## 10. Offline-контракт

- Режим `offline` или `DAY30_OFFLINE=1` жёстко закрывает cloud-транспорт.
- **Cloud attempts = 0**, **cloud egress bytes = 0**, **cloud cost = 0**,
  cloud health probe не выполняется (даже `/health` не ходит в cloud).
- Local продолжает отвечать все 20 запросов; при провале — degraded local или
  ошибка, но не cloud. q14/q15 не влезают в локальное окно, поэтому local
  получает детерминированно сокращённый контекст (флаг
  `context_truncated_for_local=true`) и возвращает degraded-ответ; это не
  cloud-попытка и не ошибка запуска. Ожидаемо: 20/20 завершены local, 2 из них
  degraded из-за окна.
- UI показывает `offline`; cloud-only/hybrid видимо disabled или помечены;
  таблица — `route=local` у всех.
- Проверка: (a) счётчики raw JSON; (b) **реальный** egress-block тест на хосте
  (firewall/hosts/network namespace) с теми же 20 запросами; (c) cloud-only в
  offline → `cloud_unavailable` и 0 cloud-вызовов. Симуляция «просто выставили
  флаг» без block-теста недостаточна для t3/t5.

Proof fields: `run_id`, `started_at`, `finished_at`, `offline`,
`cloud_attempts`, `cloud_egress_bytes`, `cloud_cost_usd`, `completed_local`,
`errors`.

---

## 11. Threshold ablation

Порог **0.75** зафиксирован до реальных прогонов. Ablation — контрфактический
пересчёт по сохранённым замерам, **без новых вызовов моделей**:

1. Берутся local-attempt'ы hybrid-прогона: прошли ли гейты и какой score.
2. Берутся измеренные cloud-only значения (cost/latency/tokens) для каждого
   non-private запроса.
3. Для каждого τ из `[0.50, 0.60, 0.70, 0.75, 0.80, 0.90]`: non-private
   запрос остаётся local, если гейты pass и `score >= τ`, иначе используется
   cloud-замер. Private остаются local при любом τ — это **privacy floor**
   (минимум 4/20 local).
4. Считаются local share, fallbacks, cloud cost, savings vs all-cloud baseline,
   mean/min score обслуженных local.
5. Проверка согласованности: при τ=0.75 производный набор маршрутов обязан
   совпасть с живым hybrid-прогоном; иначе ablation невалиден.
6. Таблица помечается `derived_from_saved_measurements`; новые cloud-вызовы
   запрещены. Значения не выдаются за live-прогон.

Ablation отвечает на вопрос «что было бы при другом пороге», а не «подгоним
порог под красивую долю local».

---

## 12. Acceptance и проверки для t2–t5

| id | Критерий | Кто проверяет |
|---|---|---|
| A1 | Правило и валидатор в коде; prompt не содержит routing-терминов/порогов | t2 test, t5 review |
| A2 | На каждый гейт есть fake-provider фикстура с точным `failure_code`; валидная фикстура проходит и даёт ожидаемый score | t2 tests, t5 |
| A3 | 4 режима соответствуют таблице; cloud-only privacy override; offline `cloud_attempts=0` | t2/t3/t5 |
| A4 | 20 запросов совпадают с `requests.json` (id, категории, counts 5/4/4/4/3, хеши контекстов); каждый режим прогоняет все 20 | t3/t5 |
| A5 | Privacy: q06–q09 блокируются в любом режиме; в клиенте нет ключа/private-фикстур; private не уходит в cloud | t2/t5 |
| A6 | Метрики полны и пересчитываются из raw; baseline — 16 non-private; device-retained и cloud egress раздельны | t3/t4/t5 |
| A7 | Offline 20/20 local (q14/q15 `context_truncated_for_local=true`, degraded=true), cloud_attempts=0, egress=0, cost=0, реальный block-тест | t3/t5 |
| A8 | Threshold 0.75 + 6 точек ablation; при 0.75 derived = live hybrid; ablation derived, без вызовов | t2/t4/t5 |
| A9 | UI: чат с режимами и private, панель с 4 прогонами, ablation, статус, агрегаты, таблица; пустое состояние до прогона | t2/t4/t5 |
| A10 | Отчёт/README: n=20, privacy holdout, определение local-хоста, `token_source=estimated` где нужно, без симуляций | t4/t5 |

**Обязательные команды t2 (имена фиксируются здесь):**

- `npm test` — unit/integration на fake-провайдерах, без сети/моделей/ключа;
- `npm run check:contract` — JSON, counts, хеши, prompt forbidden terms,
  соответствие режимов;
- `npm run check:privacy` — PII-фикстуры, отсутствие ключа/private в UI,
  cloud_attempts=0 для private;
- `npm run check:offline` — offline-прогон на fake-провайдерах + counters;
- `npm run check:results` — пересчёт агрегатов/ablation из raw;
- `npm run check:ui` — статика/эндпоинты/пустые состояния.

Для t3 (реальные прогоны) обязательны 4 сценария × 20, ablation, offline
block-test и provenance (модель/digest/Ollama/GPU/дата). Для t4 — таблица,
отчёт, README и видео; для t5 — независимая перепроверка.

---

## 13. Ограничения и честность

- **n=20.** Доли — описательные; один запрос = 5 п.п. Никакой значимости.
- **Baseline неполный по privacy.** 4 private не отправляются в cloud, поэтому
  all-cloud baseline считается по 16; это указано в отчёте, а не спрятано.
- **Local — GPU VPS, не ноутбук.** «Данные на устройстве» = без third-party
  egress; маршрут браузер→VPS остаётся сетью. Если нужен строгий local на
  ноутбуке, `DAY30_OLLAMA_URL` можно направить на локальный Ollama, но демо —
  VPS.
- **Confidence — самоотчёт модели.** Он слабый сигнал; поэтому есть
  детерминированные гейты, term coverage и порог. `required_terms` — прокси
  ожидаемого ответа, не эталон истины. Ручная проверка правильности ответов —
  supplementary для t4, не часть маршрутизации.
- **Preflight estimate 2.5 символа/токен** — эвристика. Она может пропустить
  запрос, который реально влез бы; это консервативно и проверяется native
  `prompt_eval_count` на тех запросах, которые всё же вызвали local.
- **Offline long-context — деградация.** q14/q15 в local-only/offline получают
  сокращённый контекст и degraded-ответ; они не считаются полноценными
  long-context ответами и не используются для вывода «local справился с 37k».
  Об этом сказано в таблице и отчёте.
- **Threshold 0.75 заморожен до прогонов.** Если реальные данные покажут, что
  пора менять default, это новая версия контракта и перепрогон, а не тихая
  правка; ablation показывает чувствительность.
- **Цены cloud** — снимок $0.30/$1.20; при смене тарифа новая версия.
- **Prompt injection** в пользовательском контексте не детектируется: приложение
  не RAG и не имеет tools, поэтому impact ограничен качеством ответа; это
  записано как ограничение.
- **Видео** должно быть честным: live walkthrough или явно помеченный slideshow
  из реальных артефактов; не выдавать слайд-шоу за live-запись.

---

## 14. Порядок работы и change control

1. **t1 (этот документ):** заморозить правило, схему, 20 запросов, privacy,
   метрики, UI-сценарии, ablation, acceptance. Файлы `config/*` — источник
   истины.
2. **t2:** реализовать gateway/UI строго по конфигурации; тесты на fake-
   провайдерах; не менять prompt/порог/запросы без новой версии.
3. **t3:** реальные прогоны 4×20 + ablation + offline на GPU VPS; сохранить raw
   с provenance; не симулировать.
4. **t4:** агрегаты, отчёт, README, видео; явно указать n, privacy holdout,
   device-определение, estimated-токены.
5. **t5:** независимо проверить A1–A10, цифры против raw, правило в коде,
   отсутствие ключа в клиенте, offline, UI и воспроизводимость.

**Change control.** Изменение любого из `config/routing.json`,
`config/requests.json`, `config/prompts/answer-v1.txt`, контекстов — новая
версия (`v2`) с обновлением SHA-256 в этом документе и перепрогоном. Нельзя
менять порог/веса/тексты после просмотра результатов и публиковать как тот же
эксперимент. Все отклонения — только через капитана и с записью в отчёте.
