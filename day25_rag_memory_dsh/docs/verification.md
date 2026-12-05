# Day 25 — verification (t5 + t8 + t10 live)

Дата: **2026-12-04** (Europe/Moscow).
Итог: offline-проверки зелёные, после t7 `b05` исправлен; t10 выполнил **один
авторизованный live A+B прогон** через обычный центральный DSH-чат. Оба
сценария завершены, gate §12.2 `pass=true`, 2 видимые сессии, скрытых чатов 0,
`restoredHits=10/10`, `goalRetention=true`. Повторных live-серий не было.

## 1. Окружение

| Параметр | Значение |
|---|---|
| workspace | `day25_rag_memory_dsh` |
| Node / npm | v25.8.1 / 11.11.0 |
| DSH | 0.2.1-rc.3 |
| JDK | 21.0.5 (Oracle, `/Library/Java/JavaVirtualMachines/jdk-21.jdk`) |
| Maven | offline, project-local `.m2-local` |
| индексы | `day21_document_indexing/data/index-s1` (98 chunks, structured), `index-s2` (99, fixed) |
| embedder | bge-m3, dim 1024, normalize l2 |
| live LLM | `deepseek-official / deepseek-flash`, температура не задавалась (default) |
| gate | `MEMORY_ALLOW_LIVE_LLM=1` только для тестового запуска `:3087` |
| порт | `3087`; `:3080` (PID 609) не трогали; `:3084` не слушал; `:3086` уже не слушал до t10 |

## 2. Offline-проверки (t8, после t7)

| Команда | Результат |
|---|---|
| `npm test` | **131/131 pass**, 0 fail/cancelled/skipped, 846 ms |
| `npm run check` | **35 files syntax ok** |
| `node scripts/check-scenarios.mjs` | **OK**: 2 сценария, 30 сообщений, 10 follow-up; gold/expected не утекают |
| `cd runner && mvn -o test` | **30/30 pass**, 0 failures/errors, BUILD SUCCESS |

После live-прогона (изменялись только reports/docs) повторно: `npm test`
**131/131**, `npm run check` **35 files**, `mvn -o test` **30/30**.

Offline smoke (deterministic, без чата) на всех 30 сообщениях `s1`/`s2`:
`s1` A/B restoredHits 5/5, `b05` required chunk rank 3; `s2` A 3/5, B 5/5
(sensitivity). Сценарии/gold/gates не менялись; t7 затронул только
`dsh-memory-core/src/restore.js` и `test/restore.test.js`.

## 3. Live A+B прогон (t10)

### 3.1 Как запускался видимый чат

Панель UI не кликалась; использован тот же **Client Session Controller seam**,
что и в панели (`ctx.sessions.create` → `retain` → последовательные
`session.prompt`), через обычное API-answer подключение к `:3087`. Это не
Host-only генерация и не скрытые чаты на вопрос: созданы ровно две обычные
DSH-сессии, обе persistятся в каталоге чатов; Host-run (`/run`, `/bind`,
`/turn`, `/goal-check`) записал privacy-safe метрики. Панель при необходимости
открыла бы эти сессии через `ctx.uiWorkspace.openSession(sessionId)`.

Setup note: первый boot был без `DEEPSEEK_API_KEY`; первый ход завершился
`MISSING_CREDENTIAL` без ответа ассистента. Его две setup-сессии и
interrupted-summary удалены; затем `:3087` перезапущен с существующим ключом
из DSH credentials (ключ не печатался), и выполнен **один** live A+B прогон.
Повторных live-серий не было.

### 3.2 Run и сессии

| Параметр | Значение |
|---|---|
| runId | `45f5d46f-9e34-46eb-9870-502747f9363a` |
| status | `completed` |
| started/finished | `2026-12-04T20:17:48.197Z` / `2026-12-04T20:21:24.032Z` |
| duration | ~216 s |
| scenario A session | `session-157c53f8-542b-4596-825b-ee3e73853edf` |
| scenario B session | `session-0c1c6f3d-1704-4467-a75e-a387d59cfb41` |
| pre-existing sessions | 0 |
| extra/subagent/hidden sessions | 0 / 0 / 0 |
| final catalog | ровно две созданные сессии, обе visible |

Аудит session-логов (без текста): на каждый сценарий — 15 человеческих
`user/message` с `source.kind=user` и точным текстом сценария, 15
`memory_search` tool calls/results, 15 `turn/start`/`turn/end`, 30
`assistant/message` (16 non-empty), 0 `subagent/*`; по 2 injected user-role
context сообщения (`source.kind≠user`) не входят в человеческие ходы.
Независимый аудит цитат: 15/15 tool results содержат по 5 sources, 15/15
финальных assistant-сообщений содержат `chunk_id` одного из sources.

### 3.3 Агрегаты live

| scenario | messages | RAG/sources | citations | weak/empty | raw hits | restored hits | raw cov | restored cov | raw→restored | mean raw MRR | mean restored MRR | hitGain |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 15/15 | 15/15 | 15/15 | 0/0 | 3/5 | **5/5** | 3/5 | 5/5 | 2 | 0.4500 | 0.7167 | +2 |
| B | 15/15 | 15/15 | 15/15 | 0/0 | 2/5 | **5/5** | 2/5 | 5/5 | 3 | 0.1400 | 0.4733 | +3 |
| **A+B** | **30/30** | **30/30** | **30/30** | **0/0** | **5/10** | **10/10** | **5/10** | **10/10** | **5** | **0.2950** | **0.5950** | **+5** |

Память: A goal set, constraints=7, clarified=3, goalChanged=0; B goal set,
constraints=8, clarified=3, goalChanged=0.

### 3.4 Follow-up (live, s1)

| scenario | message | reason | raw hit/rank | restored hit/rank | required chunk ids |
|---|---|---|---|---:|---|
| A | `a03` | resolved_pronoun | true / 1 | true / 1 | `092d7b55e2839363` |
| A | `a05` | resolved_ellipsis | true / 4 | true / 3 | `59886a6a00306f2b` |
| A | `a06` | resolved_pronoun | true / 1 | true / 1 | `a8dd29c8d9109ad3` |
| A | `a08` | resolved_ellipsis | false / 0 | true / 1 | `7e3713b7016c4bb8` |
| A | `a10` | resolved_ellipsis | false / 0 | true / 4 | `a8dd29c8d9109ad3` |
| B | `b03` | resolved_ellipsis | false / 0 | true / 3 | `06141d741e828975` |
| B | `b05` | resolved_reference | false / 0 | **true / 3** | `1517e69033b75d0c` |
| B | `b08` | resolved_ellipsis | false / 0 | true / 1 | `7a58a7a11db227e9` |
| B | `b10` | resolved_pronoun | true / 2 | true / 5 | `55908077f9019232` |
| B | `b12` | resolved_ellipsis | true / 5 | true / 2 | `55908077f9019232` |

Все 10 follow-up: `restore.changed=true`, `fallback=false`; `b05` required chunk
rank 3, blocker t5 закрыт. Raw hits — shadow; агенту уходят только restored
hits/sources; Host сравнивает `/compare` и `/context`, расхождений нет.

### 3.5 Goal retention (live)

| scenario | message | goalRetained | matched/missing | citedSource |
|---|---|---|---:|---|
| A | `a15` | true | 7 / 0 | true |
| B | `b15` | true | 7 / 0 | true |

Текст 15-го ответа передан только в память процесса Host (goal-check) и не
сохранён в summary/отчётах/логах harness.

### 3.6 Gates

```json
{
  "allMessagesCompleted": true,
  "visibleSessions": true,
  "oneSessionPerScenario": true,
  "userSourceKind": true,
  "assistantEvents": true,
  "ragOnEveryTurn": true,
  "sourcesOnEveryTurn": true,
  "assistantCitations": true,
  "followups": 10,
  "restoreOnFollowups": true,
  "restoredFollowupHits": 10,
  "restoredFollowupCoverage": 10,
  "goalRetention": true,
  "weakContextTurns": 0,
  "emptyContextTurns": 0,
  "errors": 0,
  "pass": true
}
```

## 4. Приватность

- В `reports/**` и этом документе нет question/answer/restored/memory/чанк-
  текста, prompt'ов и сырых ответов; только ids, флаги, счётчики, ранги,
  `chunk_id`, коды и режимы.
- Host run summary `$DSH_HOME/memory-lab/runs/45f5….json` содержит только
  `messageId`, флаги, счётчики, `sources` (file/section/chunk_id), restore/
  comparison ranks и gates; текст вопроса/ответа/памяти/чанков отсутствует.
- Сырые ответы остаются в обычных DSH-сессиях (`.dsh-home/sessions/**`,
  gitignored) — это видимый чат, не отчёт.
- Raw hits не возвращаются агенту; tool result содержит только restored
  hits/sources. Секреты (DSH auth token, Java token, `DEEPSEEK_API_KEY`) в
  отчёты/логи не попали.

## 5. Cleanup и Git

DSH `:3087` остановлен, day25 Java-процесс завершён; `:3087` свободен.
`:3080` (PID 609) продолжает слушать; `:3084` не слушал; `:3086` уже не слушал
до t10, t10 сигналов ему не посылал. `day22`/`day23`/`day24` не менялись.
Commit/push не выполнялись.

## 6. Ограничения

- 2 сценария × 15 сообщений / 5 follow-up — малая выборка; выводы не
  обобщать.
- Один live A+B прогон; повторных серий не было. Модель/температура — default
  DSH-агента; недетерминизм ответов не оценивался.
- `restoreMode=deterministic`; live LLM-restore не использовался.
- Панель UI не кликалась; использован тот же Client Session Controller seam,
  что и у панели. Сессии — обычные видимые DSH-чаты.
- Offline `s2` sensitivity (не live): A 3/5, B 5/5; headline — `s1`.

## 7. Вывод

Live A+B прогон успешен: 2 видимые сессии, 30/30 последовательных user/assistant
ходов, `memory_search`/RAG и sources на каждом ходе, 10/10 restored follow-up
hits, `b05` rank 3, goal retention на 15-м, gates `pass=true`, скрытых чатов 0.
Offline-тесты и privacy-инварианты также проходят. Статус t10: **completed**.

## 8. Generator increment (Day 24 → Day 25)

Добавлен Node-генератор `extractive|llm`, structured answer, обязательные
sources/verbatim quotes, literal verification и panel toggle. DSH-агент
публикует проверенный результат в видимом чате без переписывания.

Проверки:

- `npm test` — **138/138**;
- `npm run check` — **43 файла**;
- отдельные tests: extractive generation, invented quote rejection,
  unsupported draft → abstain, strict LLM JSON через fake stream, panel toggle;
- реальный Java + S1/S2 + bge-m3 smoke по всем 30 сообщениям:
  `errors=0`, `answered=3`, `abstain=27` (extractive baseline),
  `answeredWithSources=3/3`, `answeredWithQuotes=3/3`,
  `draft=7`, `verified=7`, `finalUnsupported=0`;
- restored retrieval в том же smoke: A `5/5`, B `5/5`.

Live A+B с `generator=llm` — отдельная авторизованная серия; результат будет
добавлен после завершения. Предыдущая live t10 серия выше относится к версии без
Node-генератора и не подменяется.

## 9. Первая live generator=llm серия: findings и fixes

Run `ac040037-012d-4939-acdc-4c67fdff3a96` — одна авторизованная серия A+B,
две видимые сессии, 30/30 сообщений. Итог `failed`, повторного live не было.

Фактические counters:

- A: 18 `memory_search`, 12 answered, restored 4/5;
- B: 17 `memory_search`, 13 answered, restored 5/5;
- все answered с sufficient context имели sources и literal quotes;
- `finalUnsupportedQuoteCount=0`; goal retention `a15/b15=true`;
- A `a03`: три `invalid_structured_answer`; B `b01`: `llm_error` с последующим
  успешным вызовом; B `b15`: `invalid_structured_answer` с последующим успехом.

Найденные и исправленные дефекты:

1. **SessionRunner `messageOf`** читал только `event.data.message`, тогда как
   Session v4 кладёт message прямо в `event.data`. Из-за этого
   `userSourceKind=false` при фактически корректных 30/30 `source.kind=user`.
   Исправлено на `data.message ?? data`, добавлен direct-payload regression.
2. **Диагностика generator errors** теряла безопасные поля. Теперь
   `invalid_structured_answer`/`llm_error` включают только closed-list
   `{stage,shape,field}` или `{finish,providerCode,httpClass}` без model text.

После fixes: **140/140 Node**, syntax 43. Повторная live-серия требует нового
явного разрешения; первая серия не выдаётся за PASS.

Дополнительно перед контрольной серией:

- `summarizeTurnEvents` теперь извлекает `toolErrorCode` из scoped tool result
  и передаёт его в `api.turn`, поэтому tool failures попадают в run gates;
- tool formatter содержит явный `publicationRule`: answer/sources/quotes
  публикуются дословно без сокращений и добавлений;
- итог offline после всех fixes: **141/141 Node**, syntax 43.

## 10. Контрольная recheck серия и terminal-stop fix

Run `7b6f6b7e-f260-40a9-a2e2-bc7f18d3059f` — единственная разрешённая
recheck-серия. A01 завершился `invalid_structured_answer` с safe diagnostic
`{stage:"schema",shape:"invalid_value",field:"answer"}`.
`userSourceKind=true`, host `errors=1` и independent tool error согласованы.

Найден ещё один product bug: SessionRunner проигнорировал terminal `api.turn` и
отправил A02 прежде чем упасть с `run_terminal`. Исправлено:

- terminal `failed/cancelled/interrupted` останавливает сценарий сразу;
- `completed` раньше последнего сообщения тоже stop;
- повторный `postErrorTurn` на `run_terminal` не отправляется;
- regression: `prompts=1`, `turnCalls=1`.

Для `answer` добавлены safe reasons `answer_empty`, `answer_too_long`,
`answer_code_fence`, `answer_json_wrapper`; prompt явно ограничивает answer
1200 символами без JSON/markdown-обёртки. После fixes: **143/143 Node**,
syntax 43. Recheck не выдаётся за PASS; новая серия требует отдельного
разрешения.

## 11. Память в панели и scenario read-only

- in-memory `GET /run/{id}` отдаёт `scenario.memory` с полным `goal`,
  `constraints[]`, `clarified[]`; summary на диске содержит только счётчики;
- панель показывает полный текст памяти для A и B;
- `runId` записывается в `localStorage` не только control-сессии, но и каждой
  scenario-сессии при bind;
- панель в scenario-сессии открывается read-only: прогресс/память/таблица
  видны, запуск/настройки/остановка отключены;
- scenario-панель при активном run не вызывает `interrupt`: reconnect
  прерывает только control-сессию; regression закреплён panel test;
- над таблицей добавлена легенда всех колонок и агрегатов; detail в
  scenario-панели берёт текст вопроса из `/scenarios`;
- in-memory `GET /run/{id}/item/{messageId}` отдаёт question, restoredQuestion,
  generatedAnswer, assistantAnswer, quotes, sources и memory; summary на диске
  этих полей не содержит; scenario-панель загружает detail по клику;
- инструментальная ошибка с успешным retry не валит ход: `toolErrorCode`
  определяется только по **последнему** `memory_search`; regression покрывает
  error→success и проверяет `toolErrorCode=null`;
- tests: **144/144** Node, syntax 43; summary без memory text.
