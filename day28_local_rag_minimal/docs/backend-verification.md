# Day 28 minimal — backend verification (t2)

> **Legacy:** проверки ниже относятся к прежнему приватному корпусу Day 21.
> Актуальный публичный корпус и индексы — `public-index/` (s1 139, s2 135),
> актуальные датасеты — `public-index/datasets/`. Числа 3/10, 7/10 и 98/99
> здесь оставлены только как история; приложение их больше не использует.

Дата: 2026-12-10. Исполнитель: backend. Проект: `day28_local_rag_minimal`.
Контракт: [`day28-minimal-contract.md`](day28-minimal-contract.md).

Здесь зафиксированы только факты проверок. Тексты вопросов, ответов, цитат и
чанков не приводятся.

## 1. Состав runtime

- Профиль `apps/dsh-profile-minimal`: bundle `@deepseek-ai/dsh-sdk-minimal`,
  один собственный плагин `@ilyalivingstone/dsh-day28-minimal-gateway`,
  `llm-pi-ai` → `http://127.0.0.1:11434/v1`, без `dsh-web-app`/client/React.
- `dsh --profile minimal --dump-config` (isolated DSH_HOME):
  `entries 37`, `disabled 24`, `active 13`, `dsh-web-app 0`, `dsh-client 0`.
  Активный gateway заменяет Day27 `minimal-gateway`.
- Cloud overlay `apps/dsh-profile-minimal-cloud` добавляет `llm-deepseek`
  только при `DAY28_ALLOW_CLOUD=1`; dump с overlay: `entries 38`,
  `disabled 24`, `active 14`.
- Порт `3096`, bind `127.0.0.1`; isolated `DSH_HOME=.dsh-home`.
- Store: `$DSH_HOME/day28-minimal-rag/` (`config.json`, `runs/`, `imported/`,
  `runtime/`, `manual-review.json`).

## 2. Импорт Day 28

Источники read-only:

- `../day28_local_rag/reports/day28-results.json`
  SHA-256 `bee2cd2ff7e91feba37786593d48441aee0e7f301231a6f5d81a5cc47e2c2ef4`;
- `../day28_local_rag/.dsh-home/day28-local-rag/runs/*.json` (1 cancelled
  runtime summary импортирован отдельно, в headline не входит).

`POST /day28-minimal/api/import` → `state=ready`, counts
`localControl=10, localTraps=5, cloud=15, contextVariants=22`,
provenance `imported-day28-report`.

`GET /results?view=imported` + `scripts/check-import.mjs`:

| Показатель | Значение |
|---|---|
| consistency | `ok:true`, diffs `[]` |
| control rows / trap rows / variants rows | 10 / 5 / 4 |
| local control manual correct | 3/10 |
| cloud control manual correct | 7/10 |
| local traps abstain_correct | 1/5 |
| cloud traps abstain_correct | 5/5 |
| local traps fabricated | 0 |
| retries local-control / local-traps / cloud | 13 (7 items) / 8 (4) / 6 (3) |
| context fit local-control / local-traps / cloud | 10/10 / 5/5 / 15/15 |
| variants full / topk3 | 3/10 / 1/10 |
| topk3 lost / gained | `q03,q08,q09` / `q10` |
| truncate / extractive | `partial` 2/10 / `not_run` |
| comparison control | localEnough 3, cloudNeeded 4, bothWrong 1, bothError 2 |
| comparison traps | localEnough 1, cloudNeeded 4 |
| latency mean local / cloud / ratio | 226318 ms / 4207.571429 ms / 53.788273 |

Server-rendered `GET /` (same renderer as client, `ui/server-render.mjs`):
`table#control-table` 10 строк, `table#trap-table` 5, `table#variants-table` 4,
`data-col="local.contextFit"`/`cloud.contextFit`, visible `3/10`, `7/10`,
`1/5`, `5/5`, lost `q03, q08, q09`, gained `q10`, imported banner,
summary под таблицами, marker не остаётся. `GET /ui/app.js`,
`/ui/styles.css`, `/ui/table-render.js` отдают 200 с правильным MIME
(`text/javascript`, `text/css`), `/ui/ui/app.js` — 404, traversal — 404/403;
root HTML ссылается только на `/ui/styles.css` и `/ui/app.js`.

## 3. Реальный smoke (Day21 s1 + native Ollama qwen3.5:4b)

`POST /smoke {"questionId":"q03"}` (202, `smokeId`), затем poll:

- `status=completed`, `item.status=answered`, `formatOk=true`,
  `promptTokens=1424 native`, `chunksUsed=5`, `chunksRequested=5`,
  `quoteCount=2`, `verifiedQuoteCount=2`, `quoteVerification=ok`,
  `retryCount=0`, `reasoningDeltaChars=0`, `durationMs≈71296`.
- `GET /smoke/{id}/detail` вернул `question`, `answer`, `sources`, `quotes`,
  `requiredFacts` только из памяти. В public smoke JSON этих текстов нет.
- SMOKE не пишет run summary и не меняет `/results` (после smoke
  `view=imported`).

Повторный smoke на финальной сборке: `durationMs=71296`; первый прогон —
`78839`. Оба завершились `answered`/`formatOk=true` с 2 verified quotes.

## 4. Agent lane (Day27-совместимый)

- `POST /agent/chat {"text":"…"}` → `202 running`;
- второй `POST /agent/chat` во время генерации → `409 busy`;
- `POST /agent/cancel` → `{"state":"cancelling"}`, затем
  `/health.agent.state=idle`, `/health.agent.turn.state=cancelled`;
- SSE `/events`: `hello`, `state`, `turn`, `agent-state`, `delta`/`done` или
  `cancelled`; отдельный lane, таблицы от него не зависят.

## 5. Run lifecycle и cancel (live + fake)

- Live `POST /runs {"scenario":"local-traps"}` → 202; после 1 item —
  `POST /runs/{id}/cancel`; терминальный `status=cancelled`,
  `progress.completedItems=1`, `phase=cancelled`, gates `pass=false`;
  `/results?view=imported` остался `consistency.ok=true` (3/10, 7/10).
- `POST /clear {}` очистил live, imported preserved (`view=auto` → `imported`).
- `POST /clear {"all":true}` удалил импорт; `/results` → `empty:true` без
  выдуманных чисел; повторный `POST /import {"force":true}` вернул значения
  §7.6.
- Fake-pipeline тесты: state machine, 409 run_active, порядок items, cancel,
  summary без текстов, restart без detail, manual-review apply.

## 6. Cloud gate

- Без `DAY28_ALLOW_CLOUD=1`: `POST /runs {"scenario":"cloud"}` → `403
  cloud_not_permitted`; `/status.cloud.permitted=false`, а
  `cloud.importedBaseline.present=true` — historical baseline отделён от
  текущего gate.
- `/scenarios`: cloud `available=false`, reason `требуется DAY28_ALLOW_CLOUD=1`;
  local сценарии `available=true` при найденной модели.
- Gate open, но overlay не смонтирован: `/status.cloud` →
  `permitted=true, overlay=false, liveAvailable=false`; `POST /runs
  {"scenario":"cloud"}` → `503 cloud_unavailable`, без 15 выдуманных ошибок.
- Cloud overlay compose проверен `--dump-config` (14-я активная запись
  `llm-deepseek`); credentialed live cloud не запускался (ключей в проекте нет).

## 7. Команды и результаты

```text
npm test                                 85/85 pass
npm run check                            ok, 56 files
node scripts/check-datasets.mjs          SHA-256 ok, 10/5
node scripts/check-indexes.mjs           s1 98 / s2 99, dim 1024, l2
node scripts/check-import.mjs            ok, consistency true
node scripts/check-privacy.mjs           ok: no private text/keys
node scripts/check-cleanup.mjs           :3096 free, Java orphan none,
                                         :3080/:3089/:3095 alive
mvn -o test (runner, JDK21)              ok
ui npm test (frontend integration)       16/16 pass
```

Остановка: `scripts/stop.sh` завершил gateway и Java-child; `lsof :3096`
пуст; защищённые порты живы. Модели не скачивались, ПО не устанавливалось,
commit/push не выполнялись.

## 8. Известные ограничения

- Импорт исторический; cloud 7/10/5/5 — Day 28 baseline, не live.
- `truncate` — 2/10, `extractive` — not run; таблица честно `partial`/`not_run`.
- Live cloud требует overlay + credentials; base без них не падает.
- Gateway без auth, только loopback.
- Maven offline cache переиспользуется read-only из существующего Day 28
  кэша (`runner/.mvn/maven.config`, `scripts/check-java.sh`,
  `DAY28_MAVEN_REPO`); `.m2-local`/`target` не копируются.
