# Day 30 — hybrid local/cloud (без RAG)

Обычный чат, который по правилу **в коде** сначала отвечает локальной LLM,
детерминированно проверяет ответ и только при провале делает **не более одной**
попытки cloud-fallback. Слева — чат, справа — панель полных экспериментов:
четыре прогона по 20 запросов, агрегаты, all-cloud baseline, device-retained
байты и derived threshold ablation.

Контракт и 20 запросов заморожены в [`docs/day30-hybrid-contract.md`](docs/day30-hybrid-contract.md)
и [`config/`](config/). Итоговый отчёт — [`docs/day30-report.md`](docs/day30-report.md),
live-видео — [`Demo30.mov`](Demo30.mov), сценарий — [`VIDEO_SCRIPT.md`](VIDEO_SCRIPT.md).
Все цифры ниже — из сохранённых live-замеров t3 на GPU VPS, без симуляций.

## Итоги (live, 4 × 20 запросов)

| scenario | local / cloud / none | local share | cloud fallback | cloud cost | savings vs all-cloud | device-retained | cloud egress |
|---|---|---:|---:|---:|---|---:|---:|
| cloud-only | 4 / 15 / 1 | 20 % | 0 | $0.015157 | n/a (baseline) | 6 451 B | 196 334 B |
| local-only | 20 / 0 / 0 | 100 % | 0 | $0 | n/a | 207 665 B | 0 B |
| **hybrid** | **15 / 5 / 0** | **75 %** | **6 попыток / 5 ok** | **$0.009761** | **$0.005396 = 35.60 %** | **65 635 B** | **141 870 B** |
| offline | 20 / 0 / 0 | 100 % | 0 | $0 | n/a | 207 665 B | 0 B |

Baseline — cloud-only на 16 non-private измеренных попытках (15 ok + failed q20),
$0.015157. Private q06–q09 не уходят в cloud ни в одном режиме: 0 cloud attempts,
0 B egress. Offline — реальный iptables-block non-loopback egress. Подробности,
причины переключения, ablation и ограничения — в
[`docs/day30-report.md`](docs/day30-report.md).

## Что важно

- **RAG нет:** ни embeddings, ни индексов, ни retrieval. `<context>` — это текст,
  который пользователь вставил в сообщение сам.
- **Ключ только на сервере.** `DEEPSEEK_API_KEY` читается из env gateway; в
  браузер, статику, репозиторий, логи и отчёты не попадает. В UI нет
  cloud-клиента и нет base URL с ключом.
- **Local-first.** Local (`qwen3.5:4b` через native Ollama `/api/chat`) вызывается
  первым. Cloud — максимум один раз и только после провала проверки.
- **Privacy > mode.** Приватный запрос (тумблер или PII-детектор) не уходит в
  cloud ни в `cloud-only`, ни в `hybrid`, ни в all-cloud baseline.
- **Offline — жёсткий gate.** `mode=offline`: routing никогда не вызывает cloud
  (ноль попыток, egress и стоимости); серверный cloud-клиент может быть создан
  при старте, если в env есть ключ, но в этом режиме он не используется.
  `DAY30_OFFLINE=1` дополнительно не создаёт cloud-клиент вовсе.
- **Никаких симуляций в цифрах.** До прогона — пустое состояние, не нули.
  Ablation — пересчёт по сохранённым замерам, без новых вызовов моделей.
  В UI есть отдельная карточка «Итоги t3/t4»: она читает
  `reports/day30-t4-summary.json`, пересчитанный из `reports/raw/*.json`, а не
  вписанные вручную числа. Живые прогоны в панели показывают свои цифры.
- **На диске нет текстов.** Raw-записи содержат id, route/reason, validator,
  latency/tokens/cost, длины и SHA-256; prompt/answer/context тексты не пишутся.

## Запуск

Требования: Node.js >= 22, доступный Ollama с моделью `qwen3.5:4b` на том же
хосте (в демо — GPU VPS). Cloud опционален.

```bash
cd day30_hybrid_local_cloud
npm run dev          # http://127.0.0.1:3097
# или npm run ui / npm start
```

Опциональный `.env` в каталоге приложения (git-ignored, `npm run dev` читает его
через `process.loadEnvFile`):

```dotenv
DEEPSEEK_API_KEY=...                 # только серверный env, не коммитить
DEEPSEEK_BASE_URL=https://api.deepseek.com
DAY30_OLLAMA_URL=http://127.0.0.1:11434
# DAY30_OFFLINE=1                    # offline hard gate
# DAY30_CLOUD_INPUT_USD_PER_1M=0.30
# DAY30_CLOUD_OUTPUT_USD_PER_1M=1.20
# DAY30_OLLAMA_FORMAT=json           # если установленный Ollama не принимает JSON schema
```

Без `DEEPSEEK_API_KEY` UI честно показывает cloud как недоступный, кнопка
`cloud-only` выключена, `hybrid` работает как local-only. В offline отключены
`cloud-only` и `hybrid`, `local-only`/`offline` работают, длинный контекст
детерминированно сокращается.

Порт `3097` и bind `127.0.0.1` зафиксированы контрактом; чужие порты
(`3080`, `3089`, `3095`, `3096`) не занимаются.

## Режимы (выбираются на каждое сообщение)

| Режим | Local | Cloud | Fallback | Offline gate |
|---|---|---|---|---|
| `local-only` | да | нет | нет | нет |
| `cloud-only` | только private override | да | нет | нет |
| `hybrid` | да | да | max 1 cloud | нет |
| `offline` | да | нет | нет | жёсткий |

Подробности и reason codes — §5 контракта и `config/routing.json`.
`hybrid` при переполнении локального окна (q14/q15) не тратит local-вызов:
preflight-гейт сразу отправляет в cloud. В `local-only`/`offline` те же запросы
получают детерминированно сокращённый контекст (60% head + 40% tail, marker),
флаг `context_truncated_for_local=true` и `degraded=true`.

## Проверки

Все проверки ниже работают **без сети, моделей и ключа** — на fake-провайдерах.

```bash
npm test               # unit/integration: text, prompt, privacy, validator, routing, runs, server
npm run check          # syntax всех модулей
npm run check:contract # JSON, counts, hashes, prompt hygiene, modes, gates, API/UI surface
npm run check:privacy  # PII-фикстуры, q06-q09 в 4 режимах, нет ключа/PII в UI, DAY30_OFFLINE=1 без cloud-клиента
npm run check:offline  # offline 20/20, counters=0, cloud-only → 503
npm run check:results  # пересчёт aggregate/proof/ablation из raw (без raw — self-test)
npm run report:build   # reports/day30-t4-summary.json из 4 live raw
npm run check:report   # отчёт/UI-summary/raw согласованы, артефакты существуют
npm run check:ui       # статика, rule card, saved results, API прогонов, exports, ablation
npm run check:final-privacy  # финальный скан артефактов: нет ключей/PII/текстов
```

`npm test` покрывает каждый жёсткий гейт фикстурой с точным `failure_code`
(§4.3 контракта), включая score `0.80` для валидного q01 и `local_below_threshold`
для ответа без `391`.

## Итоги t3/t4 в UI и видео

- В правой панели появились две карточки: **«Правило в коде»** (privacy > mode,
  local-first, один fallback, offline gate) и **«Итоги t3/t4»** — таблица
  четырёх сохранённых прогонов, baseline, savings, private egress, consistency
  ablation. Данные берутся из `/saved-results.json` (файл
  `reports/day30-t4-summary.json`, генерируется `npm run report:build`).
- Ссылки «Отчёт» и «Видео» ведут на `/report` и `/video`; это read-only
  артефакты проекта, не API-эндпоинты и не часть замороженного `api.endpoints`.
- `Demo30.mov` — **честная live-запись** реального gateway с настоящими
  local/cloud вызовами, а не slideshow: 3:07, 1440×900, H.264, без монтажа.
  Числа в видео — демо-прогон (cloud-only $0.015145, hybrid 15/20, $0.009763);
  числа отчёта — неизменённые t3 raw на VPS ($0.015157 / $0.009761 / 35.60 %),
  и это подписано в кадре. Сценарий, команды и что именно видно на экране —
  [`VIDEO_SCRIPT.md`](VIDEO_SCRIPT.md).

## API

Loopback-only, префикс `http://127.0.0.1:3097`:

- `GET /health`, `GET /api/status`, `GET /api/requests`
  (`id/category/label` only — без текстов, `required_terms`, expected route);
- `POST /api/chat`, `POST /api/chat/stream` (SSE: `routing`, `local-start`,
  `local-validation`, `cloud-start`, `cloud-validation`, `final`, `error`,
  `cancelled`; дополнительно `delta` для посимвольного вывода в чате);
- `POST /api/runs` (`{scenario, threshold?}`, один активный run) → 202;
- `GET /api/runs/:id`, `GET /api/runs/:id/events` (SSE progress),
  `POST /api/runs/:id/cancel`, `GET /api/runs/:id/results`,
  `GET /api/runs/:id/ablation`, `GET /api/runs/:id/export?format=json|csv`;
- `GET /api/results/latest` — последний завершённый run.

Ошибки: `400 invalid_request`, `409 busy`, `503 cloud_unavailable`,
`403 cloud_privacy_forbidden` (defensive guard), `502 privacy_local_failed` /
`cloud_invalid`, `499 cancelled`. Ответы чата — envelope из §8.3 контракта.
`/api/requests` намеренно не отдаёт вопрос, `required_terms` и expected route:
правило живёт на сервере, а не в клиенте.

## Прогоны 20 запросов и t3

Кнопки правой панели запускают сценарии `local-only (20)`, `cloud-only (20)`,
`hybrid (20)`, `offline (20)`; один активный run, прогресс `готово N/20 · сейчас
<id>`, Cancel. После завершения панель загружает `/results` и (для hybrid)
`/ablation`; экспорт — privacy-safe JSON/CSV.

Для реальных прогонов на GPU VPS (t3) удобно сохранить raw через API:

```bash
npm run collect:run -- --scenario local-only
npm run collect:run -- --scenario cloud-only
npm run collect:run -- --scenario offline
npm run collect:run -- --scenario hybrid
# файлы: reports/raw/<scenario>.json (privacy-safe, без текстов)
npm run check:results
```

`check:results` пересчитывает aggregate/proof/ablation из raw и падает при
расхождении. Raw-файлы содержат `schema`, `run_id`, `scenario`, `mode`,
`threshold`, `status`, timestamps, `offline`, `provenance`, `proof`, `records`,
`aggregate`, `ablation`.

## Метрики и честность

- n=20; доли описательные, один запрос = 5 п.п.; никакой значимости.
- Live-цифры hybrid: local 15/20 (75 %), fallbacks 6 (5 success, q20 failed →
  degraded local), cloud cost $0.009761, savings $0.005396 (35.60 %), device
  65 635 B, egress 141 870 B. Local-only/offline: 20/20 local, $0, egress 0,
  degraded 7 (q14/q15 truncated). Cloud-only: 15 cloud + 4 private local +
  q20 failed attempt, $0.015157, egress 196 334 B.
- All-cloud baseline v1.1 — **16 non-private измеренных попыток**, 4 private
  исключены (`privacy_holdout=4`) и никогда не отправлялись. Baseline доступен,
  если у всех 16 есть измеренная cloud-попытка (стоимость известна), включая
  неудачную: live q20 — failed cloud attempt 0.0001941 USD, явно в
  `failed_ids=["q20"]`, `successful_ids` (15) и `cloud_cost_usd=0.015157`.
  `record.error` больше не делает baseline all-or-nothing; отсутствующая
  стоимость даёт `unavailable` с явными `missing_ids`, а не 0.
- Hybrid savings — baseline total − hybrid cloud cost на **тех же 16 measured
  attempts** (включая failed q20): live **0.005396 USD / 35.60 %**. Для
  остальных сценариев — `n/a: not_hybrid`, не «100 % экономии».
- q20 (`requires_live_data`) — документированный degraded-кейс v1.1: в
  cloud-only это failed cloud (`cloud_invalid_uncertain`), в hybrid — degraded
  local после failed fallback. Он не считается успешным cloud-ответом; raw не
  переписывается. См. [`docs/day30-hybrid-contract-v1.1.md`](docs/day30-hybrid-contract-v1.1.md).
- `privacy_blocks` — приватные запросы в режимах, где политика допускает cloud
  (`cloud-only`/`hybrid`), по одному на запрос: граница приватности не дала этому
  режиму его cloud-путь, `cloud_attempts` при этом 0.
- `device_retained_bytes` — байты composed prompt + answer для `route=local`,
  0 для `route=cloud`; отдельно `cloud_egress_bytes` и `cloud_ingress_bytes`.
  «Данные на устройстве» = без third-party egress; local-хост — GPU VPS, а не
  ноутбук (это указано в контракте §13).
- Latency — wall-clock; Ollama native duration пишется рядом и не подменяет
  wall-clock. Токены — native usage; если провайдер их не отдал,
  `token_source=estimated`.
- Ablation v1.1: τ ∈ `[0.50, 0.60, 0.70, 0.75, 0.80, 0.90]`, private остаются
  local при любом τ (privacy floor 4/20). Для non-private при провале local
  моделируется один cloud fallback, стоимость измеренной попытки входит в
  `cloud_cost_usd` даже при провале; failed fallback с local answer даёт derived
  degraded local (live q20). При τ=0.75 derived routes обязаны совпасть с живым
  hybrid (`consistency.valid=true`); mismatch на τ=0.90 (q01,q02,q05,q12,q18) —
  ожидаемый контрфакт другого порога, не нарушение.
- Порог 0.75 и 20 запросов заморожены до реальных прогонов; менять их после
  просмотра результатов — новая версия контракта и перепрогон.

## Структура

```text
day30_hybrid_local_cloud/
├── config/                  # frozen contract: routing.json, requests.json, prompt, contexts
├── docs/                    # contract v1/v1.1 + day30-report.md (t4)
├── src/
│   ├── config.js            # loader + hash verification
│   ├── text.js              # code points, terms, truncation, normalization, hashing
│   ├── privacy.js           # PII detector from routing.json
│   ├── prompt.js            # format-only system prompt + user template
│   ├── validator.js         # 10 hard gates + quality score
│   ├── provider-ollama.js   # native local streaming provider
│   ├── provider-deepseek.js # server-side cloud proxy provider
│   ├── providers.js         # factory; env offline (DAY30_OFFLINE=1): no cloud client
│   ├── router.js            # local-first rule, privacy precedence, fallback
│   ├── store.js             # in-memory runs, busy gate
│   ├── scenarios.js         # 4×20 runner
│   ├── metrics.js           # aggregates, baseline, savings, ablation
│   ├── export.js           # privacy-safe JSON/CSV
│   ├── server.js            # HTTP/SSE + static UI
│   └── static/              # chat + right panel (vanilla JS, no build)
├── scripts/                 # check:*, dev, collect-run, report:build, record-demo
├── test/                    # fake-provider tests, privacy tests
├── reports/                 # raw (privacy-safe), provenance, t4 summary, privacy scan
├── Demo30.mov               # live demo recording (t4)
├── VIDEO_SCRIPT.md          # demo scenes, commands, honesty notes
└── README.md
```

## Ограничения

- Ответы local-модели не гарантированно верны: проверка — детерминированный
  прокси (гейты + `required_terms` + порог), а не эталон истины.
- `required_terms` — серверные ожидания теста; они не входят в prompt и не
  отдаются клиенту.
- Preflight-оценка контекста — эвристика 2.5 символа/токен; она консервативна.
- У свободного чата нет замороженного `target_answer_chars`: для качества берётся
  target 240 символов. Поэтому очень короткие ответы могут не добрать completeness
  и в `hybrid` уйти в cloud (в `local-only`/`offline` — вернуться degraded). У 20
  замороженных запросов target свой (§7 контракта), это влияет только на чат.
- Offline q14/q15 — честная деградация (сокращённый контекст), а не ответ на
  37k символов; эти два запроса не используются для вывода «local справился с
  длинным контекстом».
- Prompt injection в пользовательском тексте не детектируется: нет RAG и нет
  tools, impact ограничен качеством ответа.
- Реальные прогоны, отчёт, README-аналитика и видео — t3/t4; этот README
  описывает приложение, финальные цифры и проверки.
