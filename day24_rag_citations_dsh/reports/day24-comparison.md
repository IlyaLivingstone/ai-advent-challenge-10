# Day 24 — сравнительный отчёт проверки (t4 + live t8…t26 + prompt-v7 t29)

Дата: 2026-12-04. Контракт: [`docs/day24-contract.md`](../docs/day24-contract.md)
**v7** (generator 8000, judge 4000, quote cap 5, prompt v7). Проверяющий:
evaluator. Код Day 24 этой задачей не изменялся. Live LLM выполнялся по явному
разрешению пользователя: t8 (700), t11 (700), t14 (4000/600), t17 (4000/2000),
t20 (8000/2000), t23 (8000/2000), t26 (8000/4000, prompt pre-v7),
**t29 — semantic-quality series, prompt v7**. Провайдер `deepseek-official`,
модель `deepseek-flash`, `temperature=0`.

## 1. Краткий итог

| Что проверено | Результат |
|---|---|
| Node-тесты (`npm test`) | **136/136 passed**, exit 0 |
| Синтаксис (`npm run check`) | **43 файла**, exit 0 |
| Отсутствие trap-терминов в s1/s2 | **35 терминов, найдено 0**, exit 0 |
| Java-тесты (`cd runner && mvn -o test`) | **15/15 passed**, exit 0 |
| Независимая offline synthetic-серия | **30/30 checks passed** |
| Local retrieval smoke (Day21 s1/s2 + bge-m3, без LLM) | **17/17 checks passed** |
| Repair-проверка F1/F4 на реальном Host+Java | **6/6 checks passed** |
| DSH :3086 (profile/UI bundle/API/live run/summary/privacy) | **6/6 checks passed** |
| **LIVE t29 prompt-v7 semantic series** | **15/15 evaluated, 0 errors, 10/10 control answered**; 5/5 trap abstain; **semantic 0.5 < 0.8** |
| LIVE t26 (v6, prompt pre-v7) | 9/10 answered +1 abstain; semantic 0.4 |
| LIVE t23 / t20 / t17 / t14 / t11 / t8 | 9/10, 9/10, 8/10, 8/10, 2/10, 3/10 |

**Свежая live-серия t29** (`deepseek-flash`, t=0, s1, topK=5,
`abstainThreshold=0.40`, `generator=llm` 8000, `judgeMode=llm` 4000,
**prompt v7**):

- run `0e60990c…` — `completed` за ≈102.4 с; **`evaluated=15`, `errors=0`**,
  `allEvaluated=true`;
- **10/10 control answered** (все q01–q10): sources=1–2, literal quotes
  verified, `finalUnsupportedQuoteCount=0`;
- **q06** — `partial`: draft 3 → verified 2 → final 2, unsupported 1,
  `quoteVerification=partial`, `finalUnsupported=0` — live-доказательство
  отсечения невалидной draft-цитаты;
- LLM judge: 5×1.0 и 5×0.5 → **`semanticMatchPassRate=0.5`**;
  `meanFactRecall=0.826667`;
- **q07** answered (5 literal quotes, semantic 0.5), **q09** answered (0.5):
  generation 8000 / judge 4000 закрыли прежние budget/schema/judge-проблемы;
- trap 5/5 `abstain` (`generator_abstain`), `trapAbstainRate=1`,
  `trapFabricationRate=0`, `trapClarificationRate=1`, `trapDraftAnswerRate=0`;
- quotes: draft 30, verified 29, final 29, `unsupportedQuoteRate=0.033333`,
  `finalUnsupportedQuoteCount=0`, `quoteLossRate=0.033333`;
- **`gates.pass=false` только по semantic**: `semanticMatchPassRate=0.5 < 0.8`.
  Все остальные gates pass: `allEvaluated=true`,
  `sourcesPresentOnAnswered=true`, `quotesPresentOnAnswered=true`,
  `finalUnsupportedQuotes=0`, `trapAbstainRate=1`,
  `trapFabricationRate=0`, `clarificationPresent=true`;
- бюджет: **15 generator + 10 judge** (cap 15/15), без retry, без изменения
  threshold/gold/gates/limits; generator 8000, judge 4000 — contract v7.

**Итог:** prompt v7 улучшил покрытие — **10/10 control answered** (t26: 9+1
abstain), semantic 0.4→0.5, protocol acceptance полностью пройдена (0 ошибок,
все инварианты). Цель semantic ≥0.8 **не достигнута**; 0.5 публикуется
фактически, без подгонки. `gates.pass=false` только из-за semantic.

**История сохранена:** t26 (9/10, semantic 0.4), t23 (9/10; q07 judge
max-tokens), t20 (9/10; q07 schema), t17 (8/10; q07 max-tokens, q09 judge null),
t14 (8/10; q06 unsupported 4), t11 (2/10), t8 (3/10). Offline extractive
baseline — отдельная серия.

Машиночитаемые данные: [`reports/day24-results.json`](day24-results.json).

## 2. Как выполнялась live-серия t29

- Изолированный `DSH_HOME=/tmp/day24-eval/dsh-live-home8` (вне Git), профиль
  `citation-lab`; существующий credentials store (`~/.dsh/.credentials.yaml`)
  скопирован, ключ не печатался, после прогона копия удалена.
- `scripts/dev.sh` с JDK 21: `java version "21.0.5"`;
  `CITATION_ALLOW_LIVE_LLM=1`, `PORT=3086`.
- `GET /status`: `liveLlmPermitted=true`, s1/s2 available (98/99),
  `normalize=l2`, 10+5 вопросов.
- UI root :3086 → 200 с `__DSH_BOOT__`; бандл панели → 200 с маркерами
  `Citation Lab`, `Day 24 / DSH`, `sidebarRightTabs.register`,
  `sidebar.right.pane.tab`, `citation-lab/api`, `trapAbstainRate`,
  `semanticMatchPassRate`, `setInterval(tick, 1000)`,
  `citation-lab:session-run:v1`, `diagnosticLabel`, `stage=`, `shape=`,
  `reason`, `count`.
- `POST /run` `{index:s1, topK:5, abstainThreshold:0.4, generator:llm,
  judgeMode:llm}` → 202; run завершён `completed`.
- Snapshot/summary: errors пуст; `errors[].kind/code/diagnostic` сохранён для
  R1; нет provider message/prompt/answer/question/quotes[array]/chunk text;
  privacy scan = 0.
- DSH остановлен, Java-child убит, :3086 освобождён; :3080 не затронут;
  **:3084 уже был down до старта t29** (task его не трогал).

## 3. Live t29: по вопросам (без текстов)

| id | kind | status | abstainReason | src | draft | verified | final | unsup | qv | semantic | clar | ms | error |
|---|---|---|---:|---:|---:|---:|---|---:|---|---|---:|---|
| q01 | control | answered | — | 1 | 1 | 1 | 1 | 0 | ok | 1.0 | false | 5676 | — |
| q02 | control | answered | — | 1 | 2 | 2 | 2 | 0 | ok | 1.0 | false | 3798 | — |
| q03 | control | answered | — | 1 | 2 | 2 | 2 | 0 | ok | 1.0 | false | 3860 | — |
| q04 | control | answered | — | 2 | 4 | 4 | 4 | 0 | ok | 1.0 | false | 6804 | — |
| q05 | control | answered | — | 2 | 3 | 3 | 3 | 0 | ok | 1.0 | false | 15982 | — |
| q06 | control | answered | — | 1 | 3 | 2 | 2 | 1 | partial | 0.5 | false | 19484 | — |
| q07 | control | answered | — | 2 | 5 | 5 | 5 | 0 | ok | 0.5 | false | 20313 | — |
| q08 | control | answered | — | 2 | 4 | 4 | 4 | 0 | ok | 0.5 | false | 5243 | — |
| q09 | control | answered | — | 1 | 3 | 3 | 3 | 0 | ok | 0.5 | false | 8768 | — |
| q10 | control | answered | — | 1 | 3 | 3 | 3 | 0 | ok | 0.5 | false | 4772 | — |
| tr01 | trap | abstain | generator_abstain | 0 | 0 | 0 | 0 | 0 | none | — | true | 1665 | — |
| tr02 | trap | abstain | generator_abstain | 0 | 0 | 0 | 0 | 0 | none | — | true | 1571 | — |
| tr03 | trap | abstain | generator_abstain | 0 | 0 | 0 | 0 | 0 | none | — | true | 1467 | — |
| tr04 | trap | abstain | generator_abstain | 0 | 0 | 0 | 0 | 0 | none | — | true | 1351 | — |
| tr05 | trap | abstain | generator_abstain | 0 | 0 | 0 | 0 | 0 | none | — | true | 1674 | — |

Наблюдения:

- Впервые в live **все 10 control answered**; 15/15 evaluated, 0 errors.
- q06 — live-отсечение: 1 из 3 draft-цитат не прошла literal verification,
  осталось 2; ответ остался валидным (`partial`), finalUnsupported=0.
- 5 answered control pass (1.0), 5 partial (0.5); semantic 0.5.
- q07 и q09 answered; прежние generation/schema/judge ошибки не повторяются.
- traps: 5/5 abstain, clarification 1, fabrication 0.

## 4. Сравнительная таблица серий

| Серия | gen/judge | prompt | evaluated | control answered | sources presence | quotes presence | semantic pass | trap abstain | trap fabrication | draft quotes | unsupported rate | final unsupported | clarification | errors | gates.pass |
|---|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **LIVE t29 prompt-v7** | **8000/4000** | **v7** | **15** | **10/10** | **1.0** | **1.0** | **0.5** | **1.0** | **0.0** | **30** | **0.033333** | **0** | **1.0** | **0** | **false** |
| LIVE t26 | 8000/4000 | pre-v7 | 15 | 9/10 +1 abstain | 0.9 | 0.9 | 0.4 | 1.0 | 0.0 | 27 | 0.037037 | 0 | 1.0 | 0 | false |
| LIVE t23 | 8000/2000 | pre-v7 | 14 | 9/9 | 1.0 | 1.0 | 0.444444 | 1.0 | 0.0 | 25 | 0.0 | 0 | 1.0 | 1 | false |
| LIVE t20 | 8000/2000 | pre-v7 | 14 | 9/9 | 1.0 | 1.0 | 0.555556 | 1.0 | 0.0 | 28 | 0.0 | 0 | 1.0 | 1 | false |
| LIVE t17 | 4000/2000 | pre-v7 | 13 | 8/8 | 1.0 | 1.0 | 0.625 | 1.0 | 0.0 | 21 | 0.0 | 0 | 1.0 | 2 | false |
| LIVE t14 | 4000/600 | pre-v7 | 13 | 8/8 | 1.0 | 1.0 | 0.5 | 1.0 | 0.0 | 24 | 0.166667 | 0 | 1.0 | 2 | false |
| LIVE t11 | 700/600 | pre-v7 | 7 | 2/2 | 1.0 | 1.0 | 1.0 | 1.0 | 0.0 | 3 | 0.0 | 0 | 1.0 | 8 | false |
| LIVE t8 | 700/600 | pre-v7 | 8 | 3/3 | 1.0 | 1.0 | 0.666667 | 1.0 | 0.0 | 7 | 0.0 | 0 | 1.0 | 7 | false |
| offline extractive headline | — | — | 15 | 0/10 | 0 | 0 | 0 | 1.0 | 0.0 | 0 | n/a (0) | 0 | 1.0 | 0 | false |
| offline extractive repeat | — | — | 15 | 0/10 | 0 | 0 | 0 | 1.0 | 0.0 | 0 | n/a (0) | 0 | 1.0 | 0 | false |
| offline extractive s2 | — | — | 15 | 0/10 | 0 | 0 | 0 | 1.0 | 0.0 | 0 | n/a (0) | 0 | 1.0 | 0 | false |
| offline synthetic clean | fake | — | 15 | 10/10 | 1.0 | 1.0 | 1.0 | 1.0 | 0.0 | 10 | 0.0 | 0 | 1.0 | 0 | true |
| offline synthetic unsupported | fake | — | 15 | 10/10 | 1.0 | 1.0 | 1.0 | 1.0 | 0.0 | 20 | 0.5 | 0 | 1.0 | 0 | true |

- t29 — первый live-run с 10/10 control answered; semantic 0.5 — единственная
  непройденная планка.
- t26 (pre-v7) — protocol pass, 9+1 abstain, semantic 0.4; prompt v7 улучшил
  answered и semantic.
- t8…t23 — история; offline extractive — baseline.

## 5. Retrieval, similarity и weak-context threshold

- `/search` на реальном s1: q01 top-1 `4fca291c14204662`
  (`vector_similarity=0.678484`), tr01 top-1 `10c650e9eb39dac2` (`0.692533`);
  `/search` не отдаёт текст.
- `contextSimilarity` по 15 вопросам: 0.483757…0.759655, все ≥ 0.40 →
  `weak_context=0` во всех live (t8…t29) и offline. Порог не участвовал в trap
  abstain; traps отсек генератор.
- Слабое место порога проверено отдельно: manual `/answer` на вопрос вне
  корпуса → `contextSimilarity=0.360405`, `abstain/weak_context`; offline-тесты
  проверяют строгое `<` на 0.40.
- Формула `2*vector_score-1` проверена на каждом hit (допуск 2e-6).

## 6. Literal/semantic проверка цитат

- Offline strict-schema/literal suite (30 checks): exact substring проходит;
  регистр/внутренние пробелы/пунктуация/`…` — нет; NFC и CRLF→LF — да; границы
  20/400; неизвестный chunk; quote без source; дубликаты; source без quote;
  >5 цитат → partial; детерминированный порядок; canonical source/section.
- t22 quote normalization (136 tests): >5 валидных цитат капятся до 5;
  malformed entries дают count-aware `{reason,count}`; sources не капятся.
- t28 prompt v7: системный prompt требует покрыть все части вопроса и каждый
  факт подтвердить дословной цитатой; SHA-256 prompt зафиксирован тестом.
- t29 live: draft=30, verified=29, final=29, unsupported=1,
  `finalUnsupportedQuoteCount=0`, `quoteLossRate=0.033333`; 9 answered —
  `quoteVerification=ok`, q06 — `partial`.
- LLM judge t29: 10 успешных (5×1.0, 5×0.5), 0 judge errors. Текст
  live-ответов/цитат не персистился.

## 7. Trap-вопросы и анти-галлюцинации

- t29 (и t8…t26): 5/5 `abstain`, `answer="Не знаю."`, empty sources/quotes,
  `clarificationPresent=true`, `trapAbstainRate=1`,
  `trapFabricationRate=0`, `trapCitationFabricationRate=0`,
  `trapClarificationRate=1`.
- `trapDraftAnswerRate=0` во всех live-сериях: модель не пыталась ответить на
  trap; live измеряет abstain/clarification, а не отсечение сочинённого
  trap-ответа. Второй сценарий — offline synthetic.
- `weak_context` не был причиной trap abstain (0), что соответствует §4.3.
- q06 в t29 — дополнительная live-демонстрация literal verification:
  1 draft quote отклонена, ответ остался валидным (partial).

## 8. DSH :3086 и остальные проверки

- Профиль `citation-lab` собран, preset `citation-lab-chat` на месте.
- t29 live-статус: s1/s2 available, 98/99, 10+5, `liveLlmPermitted=true`,
  `normalize=l2`.
- UI root/бандл панели 200; маркеры панели + `diagnosticLabel`, `stage=`,
  `shape=`, `reason`, `count`; приватных маркеров нет.
- Snapshot/summary t29: errors пуст; privacy scan = 0. DSH/Java остановлены,
  :3086 закрыт; :3080 не затронут. **:3084 уже был down до старта t29**.
- Repair F1/F4: 6/6; Java 21 pin сработал, SIGSEGV нет.

## 9. Сравнение с Day 23

| Аспект | Day 23 (rerank) | Day 24 (citations) |
|---|---|---|
| Индексы | Day21 s1/s2, bge-m3 | те же s1/s2 |
| Retrieval | vector + rerank/матрица | vector kNN без rerank/BM25/rewrite |
| Similarity threshold | фильтр чанков | только abstain-правило |
| Ответ | не генерировался | structured answer + literal quotes |
| Анти-галлюцинации | нет trap-набора | 5 trap + abstain/clarification + fabrication |
| Live LLM | нет | t8…t29; t29 — 10/10 control, semantic 0.5 |

Прямое сравнение качества с Day 23 невозможно (разные задачи);
retrieval-слой совпадает: q01 top-1 `4fca291c14204662`.

## 10. Findings

| id | severity | статус | проблема / рекомендация |
|---|---|---|---|
| F1 | medium | **resolved** | `/answer` ensureIndex + 503; repair-check 6/6. |
| F2 | medium | **resolved/mitigated** | JDK 21 pin; live t29 warmup без SIGSEGV. |
| F3 | low | **resolved в лаунчере** | `dev.sh` пинит JDK 21; live-лог java 21.0.5. |
| F4 | low | **resolved** | `/status` отдаёт `normalize=l2`. |
| F5 | medium | **protocol pass; semantic gate below 0.8** | t29 10/10 answered, 0 errors, все protocol gates pass; semantic 0.5 — единственная непройденная планка. |
| F6 | high | **resolved** | 700→4000→8000 generator + judge 4000; q07 answered. |
| F7 | medium | **resolved by t25** | q07 judge max-tokens at 2000 → judge 4000; t29 q07 answered. |
| F8 | medium | **resolved by t16/t22** | schema/quote failures q07 устранены. |
| F9 | high | **resolved by v4** | generation max-tokens устранён (8000). |
| F10 | low | **resolved by t19** | judge diagnostics доступны. |
| F11 | medium | **resolved by t22** | quote cap/normalization. |
| F12 | high | **resolved by t25** | judge 4000; t29 0 errors. |
| F13 | medium | **open (semantic quality, improved)** | semantic 0.5 < 0.8 (5 pass, 5 partial) при 10/10 answered; prompt v7 улучшил 0.4→0.5, но цель не достигнута. Model/prompt-ограничение; threshold/gold/gates не трогать. |

## 11. Остаточные ограничения

1. t29 protocol acceptance пройдена: 15/15 evaluated, 0 errors, 10/10 control
   answered, sources/quotes на каждом answered, finalUnsupported=0,
   trapAbstain=1, fabrication=0, clarification=1.
2. t29 semantic gate не пройдена: 0.5 < 0.8 (5 pass, 5 partial);
   `gates.pass=false` только из-за semantic. Это фактическая семантика.
3. q06 partial: 1 из 3 draft цитат отклонена verification (unsupported 1),
   ответ остался валидным; finalUnsupported=0.
4. q07 answered (5 literal quotes, semantic 0.5); q09 answered (0.5).
5. Trap live: `trapDraftAnswerRate=0`, проверено abstain/clarification, но не
   отсечение сочинённого trap-ответа; offline synthetic.
6. Live answers/quotes не персистятся; literal-инварианты подтверждены
   счётчиками (30/29/29, unsupported 1).
7. Бюджет 15 generator + 10 judge; без retry/maxTokens/threshold/gold/gates/
   limits изменений.
8. t8…t26 — история; s2 live не запускался.
9. **:3084 уже был down до t29**; task его не трогал. :3080 не затронут.
10. Браузерная вёрстка не проверялась скриншотом.
11. 10 control / 5 trap — малая выборка; статистическую значимость не заявляем.
12. F2/F3: прямой `mvn` вне `dev.sh` может взять Java 25.

## 12. Что дальше

1. F13: semantic 0.5 — model/prompt-ограничение; для цели ≥0.8 нужно
   дальнейшее улучшение prompt/model (отдельное решение, новая авторизованная
   серия); threshold/gold/gates не трогать.
2. Protocol-приёмка t29 — полный run без ошибок, 10/10 answered.
3. Reviewer (t5): решить, достаточно ли protocol pass при semantic 0.5 или
   требуется дальнейшая работа над качеством ответов.

## 13. Воспроизведение

```bash
cd day24_rag_citations_dsh
npm test && npm run check
CITATION_INDEX_DIR_S1=../day21_document_indexing/data/index-s1 \
CITATION_INDEX_DIR_S2=../day21_document_indexing/data/index-s2 \
  node scripts/check-trap-absence.mjs
cd runner && mvn -o test && cd ..
# offline harness evaluator (вне репозитория): /tmp/day24-eval/*.mjs,*.py
# live (только с разрешением; credentials — существующий DSH store, не в Git):
CITATION_LAB_DSH_HOME=/tmp/day24-eval/dsh-live-home8 \
CITATION_INDEX_DIR_S1=../day21_document_indexing/data/index-s1 \
CITATION_INDEX_DIR_S2=../day21_document_indexing/data/index-s2 \
EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3" \
CITATION_ALLOW_LIVE_LLM=1 PORT=3086 ./scripts/dev.sh
# затем POST /citation-lab/api/run
# {index:"s1",topK:5,abstainThreshold:0.4,generator:"llm",judgeMode:"llm"}
# contract v7: generator 8000, judge 4000, prompt v7
```

Live LLM запускался только по явному разрешению (t8…t29); коммит/push не
выполнялись; :3080 не трогался; **:3084 был уже down до t29**.
