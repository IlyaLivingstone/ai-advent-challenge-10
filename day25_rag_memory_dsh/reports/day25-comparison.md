# Day 25 — raw vs restored retrieval comparison (live A+B)

Дата: **2026-12-04** · режим: **live LLM** · один авторизованный прогон A+B
через обычный центральный DSH-чат. Модель: `deepseek-official / deepseek-flash`
(температура не задавалась — default провайдера/DSH-агента).

Источник данных: два видимых DSH-чата, созданных через Client Session
Controller (`ctx.sessions.create` + `retain` + последовательные `prompt`), по
15 сообщений; на каждом вопросе — `memory_search`/RAG и источники. Индекс `s1`
(98 chunks, structured, bge-m3, topK=5, deterministic restore). В отчёте только
ids/флаги/счётчики/ранги/chunk ids, без question/answer/restored/memory/чанк-
текста.

## 1. Сессии и видимость

| scenario | session id | сообщений | user source.kind=user | assistant/message | memory_search | turn start/end | subagent |
|---|---|---:|---:|---:|---:|---:|---:|
| A | `session-157c53f8-542b-4596-825b-ee3e73853edf` | 15/15 | 15/15 | 30 (16 non-empty) | 15 | 15/15 | 0 |
| B | `session-0c1c6f3d-1704-4467-a75e-a387d59cfb41` | 15/15 | 15/15 | 30 (16 non-empty) | 15 | 15/15 | 0 |

Оба session id видны в `session/list`; каталог после прогона содержит ровно эти
две сессии (`extraSessions=0`, `subagentSessions=0`, `hiddenSessions=0`).
По 2 дополнительных `user/message` на сессию — injected user-role context
(working-directory/system), `source.kind≠user`; в 15 человеческих ходов не
входят.

## 2. Агрегаты follow-up (live, s1)

| scenario | follow-ups | restore applied | raw hits | restored hits | raw cov | restored cov | raw→restored | mean raw MRR | mean restored MRR | hitGain |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 5 | 5/5 | 3/5 | **5/5** | 3/5 | 5/5 | 2 | 0.4500 | 0.7167 | +2 |
| B | 5 | 5/5 | 2/5 | **5/5** | 2/5 | 5/5 | 3 | 0.1400 | 0.4733 | +3 |
| **A+B** | **10** | **10/10** | **5/10** | **10/10** | **5/10** | **10/10** | **5** | **0.2950** | **0.5950** | **+5** |

RAG/sources: `ragCallRate=1.0`, `sourcePresenceRate=1.0`,
`assistantCitationRate=1.0`; `weakContextTurns=0`, `emptyContextTurns=0`.
Retrieval вызывался ровно 15 раз на сценарий; на каждом ходе 5 sources.
Независимый аудит session-логов: 15/15 tool results на сценарий содержат 5
sources, 15/15 финальных assistant-сообщений содержат `chunk_id` источника.

## 3. Follow-up детали (live, s1)

`raw rank`/`restored rank` — 1-based позиция required chunk в top-5; `0` = miss.

| scenario | message | reason | raw hit | raw rank | restored hit | restored rank | required chunk ids |
|---|---|---|---|---:|---|---:|---|
| A | `a03` | resolved_pronoun | true | 1 | true | 1 | `092d7b55e2839363` |
| A | `a05` | resolved_ellipsis | true | 4 | true | 3 | `59886a6a00306f2b` |
| A | `a06` | resolved_pronoun | true | 1 | true | 1 | `a8dd29c8d9109ad3` |
| A | `a08` | resolved_ellipsis | false | 0 | true | 1 | `7e3713b7016c4bb8` |
| A | `a10` | resolved_ellipsis | false | 0 | true | 4 | `a8dd29c8d9109ad3` |
| B | `b03` | resolved_ellipsis | false | 0 | true | 3 | `06141d741e828975` |
| B | `b05` | resolved_reference | false | 0 | **true** | **3** | `1517e69033b75d0c` |
| B | `b08` | resolved_ellipsis | false | 0 | true | 1 | `7a58a7a11db227e9` |
| B | `b10` | resolved_pronoun | true | 2 | true | 5 | `55908077f9019232` |
| B | `b12` | resolved_ellipsis | true | 5 | true | 2 | `55908077f9019232` |

`b05` required chunk `1517e69033b75d0c` — rank 3 в restored top-5; blocker t5
закрыт. Raw hits остаются shadow-диагностикой и не уходят агенту; comparison
считается Host'ом по gold ids. На всех 10 follow-up `restore.changed=true`,
`fallback=false`.

## 4. Goal retention и память (live)

| scenario | goal check | matched groups | missing | cited source | memory |
|---|---|---|---:|---|---|
| A | `a15`, `goalRetained=true` | 7/7 | [] | true | goal set, constraints=7, clarified=3, goalChanged=0 |
| B | `b15`, `goalRetained=true` | 7/7 | [] | true | goal set, constraints=8, clarified=3, goalChanged=0 |

Проверка выполнена на 15-м ответе DSH-агента; текст ответа передан только в
память процесса Host и не сохранён в summary/отчётах. Гейт `goalRetention=true`.

## 5. Гейты прогона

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

Run `45f5d46f-9e34-46eb-9870-502747f9363a` — `completed`, 30/30 сообщений,
длительность ~216 с.

## 6. Ограничения и приватность

- 2 сценария × 15 сообщений / 5 follow-up — малая выборка; выводы не
  обобщать.
- Один live-прогон; повторных серий не было. Предварительный setup boot без
  `DEEPSEEK_API_KEY` дал `MISSING_CREDENTIAL` без ответа ассистента; его две
  setup-сессии и interrupted summary удалены до единственного live-прогона.
- `restoreMode=deterministic`; live LLM-restore не использовался.
- Offline sensitivity `s2` (не live) остаётся A 3/5, B 5/5; headline — `s1`.
- В отчёте нет question/answer/restored/memory/чанк-текста, prompt'ов и
  сырых ответов; только ids/флаги/счётчики/ранги/chunk ids/коды.
- DSH `:3087` и Java остановлены; `:3080` не трогали; `:3084` не слушал;
  `:3086` уже не слушал до t10, сигналов ему не посылали. Commit/push не
  выполнялись.

## 7. Статус

Live A+B прогон завершён, gate §12.2 `pass=true`, `restoredHits=10/10`,
`restoredCoverage=10/10`, `goalRetention=true`, sessions visible, hidden chats 0.
Report: `reports/day25-results.json`, verification: `docs/verification.md`.

## 8. Generator increment: offline/local evidence

Node-генератор `extractive|llm`, structured answer, обязательные sources и
дословные quotes добавлены как развитие Day 24. Literal verification выполняется
до выдачи агенту; видимые DSH-чаты сохраняются.

| Проверка | Результат |
|---|---|
| Node tests | **143/143** |
| Syntax | **43 файла** |
| Real Java S1/S2 + bge-m3, 30 сообщений | `errors=0` |
| Extractive answered / abstain | 3 / 27 |
| Answered с sources / quotes | 3/3 / 3/3 |
| Draft / verified quotes | 7 / 7 |
| `finalUnsupportedQuoteCount` | **0** |
| Restored hits A / B | 5/5 / 5/5 |

Extractive — консервативный offline baseline, поэтому 27 abstain не выдаются за
качество LLM. Live A+B с `generator=llm` выполняется отдельной разрешённой
серией; предыдущая серия t10 не подменяется и не смешивается с новой.

## 9. Первая live generator=llm серия

Run `ac040037-012d-4939-acdc-4c67fdff3a96` завершён со статусом **failed**.
Две видимые сессии, 30/30 сообщений; повторного live не было.

| Scenario | memory_search | Answered | Restored hits |
|---|---:|---:|---:|
| A | 18 | 12 | 4/5 |
| B | 17 | 13 | 5/5 |

Все answered с sufficient context имели sources и literal quotes;
`finalUnsupportedQuoteCount=0`; `a15/b15` goal retention `true`.
Обнаружены и исправлены SessionRunner `messageOf` (direct Session v4 payload) и
потеря safe diagnostic в generator errors. После fixes — **140/140 Node**.
Первая серия не выдаётся за PASS; повторная требует отдельного разрешения.

## 10. Recheck: diagnostic и terminal stop

Run `7b6f6b7e-f260-40a9-a2e2-bc7f18d3059f` — `failed` на `a01`:
`invalid_structured_answer`, diagnostic `{stage:schema, shape:invalid_value,
field:answer}`. `userSourceKind=true`, `errors=1` согласованы с tool result.

После terminal `api.turn` runner отправил A02 до `run_terminal`; это исправлено.
Теперь terminal status немедленно останавливает prompts, duplicate error turn не
создаётся. Добавлены answer-specific safe reasons и prompt limit 1200 без
JSON/markdown-обёртки. Итог offline: **143/143 Node**, syntax 43.
Recheck не выдаётся за PASS.
