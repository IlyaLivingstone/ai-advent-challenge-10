# Day 24 — verification record (t4 + live t8…t26 + prompt-v7 t29)

Дата: 2026-12-04. Контракт: [`day24-contract.md`](day24-contract.md) **v7**
(generator 8000, judge 4000, quote cap 5, prompt v7). Исполнитель: evaluator.
Коммит/push не выполнялись; код Day 24 этой задачей не изменялся. Live LLM
выполнялся по явному разрешению пользователя: t8 (700), t11 (700),
t14 (4000/600), t17 (4000/2000), t20 (8000/2000), t23 (8000/2000),
t26 (8000/4000, prompt pre-v7), **t29 — semantic-quality series, prompt v7**.
Провайдер `deepseek-official`, модель `deepseek-flash`, `temperature=0`.

## 1. Итог

- Offline Node/Java тесты, syntax, trap-absence, независимая synthetic-серия,
  local retrieval smoke, repair-проверка F1/F4 и DSH :3086 — **все проверки
  прошли**.
- **Свежая live t29 (prompt v7)**: run `0e60990c…` завершился `completed`
  за ≈102.4 с; **`evaluated=15`, `errors=0`**, `allEvaluated=true`;
  **10/10 control answered**; LLM judge 5×1.0 + 5×0.5 →
  **`semanticMatchPassRate=0.5`**; `meanFactRecall=0.826667`; trap 5/5 abstain,
  fabrication 0, clarification 1.
- **Protocol acceptance пройдена**: все 15 элементов оценены, 0 ошибок,
  sources/quotes на всех answered, `finalUnsupportedQuoteCount=0`,
  `trapAbstainRate=1`, `trapFabricationRate=0`, `clarificationPresent=true`.
- **Semantic gate не пройдена**: 0.5 < 0.8 — единственная непройденная планка,
  `gates.pass=false`. Это фактическая семантика; 0.4→0.5 после prompt v7.
- **q06** — `partial`: draft 3 → verified 2 → final 2, unsupported 1,
  `quoteVerification=partial`, `finalUnsupported=0` — live-отсечение
  невалидной цитаты.
- **q07** answered (5 literal quotes, semantic 0.5), **q09** answered (0.5):
  generation 8000 / judge 4000 / quote cap / prompt v7 закрыли прежние ошибки.
- t8…t26 сохранены отдельной историей; offline extractive baseline — отдельная
  серия; offline за live не выдавался.
- F1–F4 resolved; F5 protocol pass/semantic below 0.8; F6–F12 resolved;
  **F13 open** (semantic quality 0.5, improved from 0.4).
- **:3084 был уже не запущен до старта t29**; task его не стартовал и не
  останавливал. :3080 не затронут.

Отчёты: [`../reports/day24-comparison.md`](../reports/day24-comparison.md),
[`../reports/day24-results.json`](../reports/day24-results.json).

## 2. Окружение

| Параметр | Значение |
|---|---|
| Node / npm | v25.8.1 / 11.11.0 |
| Maven | 3.9.12 |
| Java для DSH/live | 21.0.5 (`JAVA_HOME=/Library/Java/JavaVirtualMachines/jdk-21.jdk/Contents/Home`, pin в `scripts/dev.sh`) |
| Java по умолчанию у bare `mvn` | 25.0.2 (Homebrew); для bge-m3/onnxruntime использовать `dev.sh` |
| DSH CLI | 0.2.1-rc.3 |
| Индексы | Day 21 `index-s1` (98, structured, bge-m3, dim 1024, l2), `index-s2` (99, fixed, bge-m3, dim 1024, l2) |
| Модель эмбеддингов | bge-m3 (локальный путь вне репозитория) |
| DSH_HOME t29 | `/tmp/day24-eval/dsh-live-home8` (вне Git); существующий `~/.dsh` credentials store скопирован, ключ не печатался, копия удалена |
| LLM | `deepseek-official` / `deepseek-flash`, temperature 0, **generator 8000 / judge 4000 (contract v7), prompt v7** |
| Порт | 3086; :3080 не затронут; **:3084 уже был down до t29** |

`runner/.m2-local` и `runner/target` — gitignored runtime, в Git не входят.

## 3. Команды и результаты

| # | Команда | Результат | Exit |
|---|---|---|---|
| 1 | `cd day24_rag_citations_dsh && npm test` | 136 tests, 136 pass, 0 fail (t28 prompt v7, budget v7, R1/R2) | 0 |
| 2 | `npm run check` | syntax ok, 43 files | 0 |
| 3 | `CITATION_INDEX_DIR_S1=… CITATION_INDEX_DIR_S2=… node scripts/check-trap-absence.mjs` | s1 98 / s2 99 чанков; 35 absent_terms; найдено 0 | 0 |
| 4 | `cd runner && mvn -o test` | 15 tests, 0 failures, 0 errors (ContextEvidenceTest 3, CitationServerTest 8, VectorRetrieverTest 4) | 0 |
| 5 | `node /tmp/day24-eval/offline-eval.mjs` | 30 independent checks passed | 0 |
| 6 | `node /tmp/day24-eval/local-smoke.mjs` | 17 checks passed; s1 ×2 + s2 runs | 0 |
| 7 | `node /tmp/day24-eval/repair-check.mjs` | 6/6: normalize, warmup, `/answer` до run, S1→S2, shutdown→503 | 0 |
| 8 | Live t29 DSH :3086: `GET /status`, UI root, panel bundle, `POST /run` (llm/llm), polling | 6/6: live gate, панель, run completed, privacy, Java 21 | 0 |
| 9 | Live t29 snapshot/summary privacy scan | errors пуст; нет answer/quotes[array]/question/text/expected; scan 0 | 0 |
| 10 | `node /tmp/day24-eval/retrieval-parity.mjs` | q01 top-1 `4fca291c14204662`, tr01 top-1 `10c650e9eb39dac2`, `/search` без text | 0 |

Команды 5–7, 10 — независимые harness'ы evaluator'а; они находятся в `/tmp`
(вне репозитория), импортируют shipped-модули `packages/dsh-citation-lab/src/*`
и не добавляют файлов в проект.

## 4. Offline synthetic evaluation (30 checks)

Проверены все обязательные ветви на синтетических чанках (`The fixture corpus…`,
`café`, CRLF, 400/401 символов) без сети, модели и LLM:

- strict schema: ровно 5 ключей; лишние/недостающие ключи, `null`-массивы,
  непустой clarification у answered — ошибка; canonical abstain «Не знаю.»,
  clarification-fallback, отбрасывание citation-полей у abstain;
- literal quotes: exact substring; регистр/внутренние пробелы/пунктуация/`…`
  не проходят; NFC и CRLF→LF проходят; 20/400 — границы; неизвестный chunk;
  quote без source; дубликаты; source без quote; >5 цитат → partial;
  детерминированный порядок; `finalUnsupportedQuoteCount=0`;
- pipeline branches: `empty_context`, `weak_context`, строгая граница 0.40,
  `generator_abstain`, `no_sources` (repaired §8.2), partial verification,
  answered control semantic, trap answered → fabrication, malformed draft →
  `invalid_structured_answer`, LlmError → `llm_error`, retrieval error →
  `service_error`/`index_error`, manual `/answer`;
- metrics/gates: формулы, нулевые знаменатели → `null`, error-items вне
  знаменателей, все условия gates, `pass=false` при fabrication/semantic;
- RunManager: 15 items в порядке `q01…q10, tr01…tr05`, чистые gates,
  privacy-safe snapshot/summary, unsupported draft rate 0.5 при
  `finalUnsupportedQuoteCount=0`, `run_active` 409, cancel/terminal, LLM gate
  403, t10 LLM diagnostics, t16 structured diagnostics, t19 judge diagnostics,
  t22 quote-cap/count diagnostics, t28 prompt v7 pin, R1/R2.

## 5. Local retrieval smoke (реальные индексы, без LLM)

3 полных offline run'а (s1, повтор s1, s2): `completed`, 15/15 evaluated,
0 errors, `trapAbstainRate=1`, `trapFabricationRate=0`,
`clarificationPresenceRate=1`, `finalUnsupportedQuoteCount=0`,
`abstainReasons.generator_abstain=15`; повтор s1 детерминирован без
`meanDurationMs`; s2 — отдельная sensitivity-серия.

| Проверка | Результат |
|---|---|
| `/status` | s1/s2 available, 98/99 чанков, 10+5 вопросов, `normalize=l2` |
| `/questions` | только `id/kind/type/difficulty/expectedStatus`, без текста |
| similarity | `2*vector_score-1` на каждом hit, `lucene-cosine` |
| topK | ровно 5 hits на вопрос |
| weak context | similarity 0.483757…0.759655, ниже 0.40 — 0; manual marker 0.360405 → `weak_context` |
| trap | все 5 abstain, reason `generator_abstain` (не `weak_context`), sources/quotes пусты |
| clarification | все abstain с валидным `?` |
| determinism | повторный s1: идентичные items и агрегаты без `meanDurationMs` |
| forced-draft citations | q01/q06/tr01: quote — точная подстрока реального `/context`, source/section канонизированы, `quoteVerification=ok`, forged path отброшен |
| privacy | snapshot/summary без `answer`/`quotes[array]`/`question`/`text` |
| Java routes | без token → 401; `/search` без text; `/context` с text; `/verify-citations` удалён в t7 (404) |

Примечание: offline extractive-генератор на реальных вопросах вернул `abstain`,
поэтому `draftQuoteCount=0`. Offline-ответы с citations проверены forced-draft
(3/3) и synthetic (10/10).

## 6. Repair-проверка F1–F4 и t10/t13/t16/t19/t22/t25/t28

| Finding | Статус | Проверка |
|---|---|---|
| F1 `/answer` 500 во время прогрева | resolved (t6) | repair-check 6/6: `/answer` до run → 200 abstain; S1→S2 ensure; shutdown → 503 `index_unavailable` |
| F2 SIGSEGV libonnxruntime под Java 25 | resolved/mitigated (t6) | live t29 warmup на Java 21.0.5 ready, `hs_err` нет |
| F3 mvn по умолчанию Java 25 | resolved в лаунчере (t6) | `dev.sh` пинит JDK 21; live-лог: `java version "21.0.5"` |
| F4 `/status` без `normalize` | resolved (t6) | live `/status`: `normalize=l2` для s1/s2 |
| t10 LLM diagnostics | работает | t29 errors пуст |
| t13 budget 4000 | работает | generation max-tokens устранён |
| t16 structured parsing/diagnostics | работает | safe shapes |
| t19 judge diagnostics | работает | judge failures closed shape |
| t22 quote normalization | работает | t29 q06 partial/unsupported 1, final 0 |
| t25 judge 4000 | работает | t29 10/10 judge successes |
| t28 prompt v7 | работает | t29 10/10 control answered, semantic 0.4→0.5 |

## 7. DSH :3086 и live t29

1. `scripts/bootstrap.sh` с `DSH_HOME=/tmp/day24-eval/dsh-live-home8` собрал
   профиль `citation-lab`; credentials store скопирован из существующего `~/.dsh`.
2. `scripts/dev.sh` с `CITATION_ALLOW_LIVE_LLM=1`, `PORT=3086`,
   `JAVA_HOME=jdk-21`: `GET /status` → `liveLlmPermitted=true`, s1/s2
   available (98/99), `normalize=l2`, 10+5 вопросов.
3. UI root :3086 → 200 с `__DSH_BOOT__`; бандл панели → 200; маркеры
   `Citation Lab`, `Day 24 / DSH`, `sidebarRightTabs.register`,
   `sidebar.right.pane.tab`, `citation-lab/api`, `trapAbstainRate`,
   `semanticMatchPassRate`, `setInterval(tick, 1000)`,
   `citation-lab:session-run:v1`, `diagnosticLabel`, `stage=`, `shape=`,
   `reason`, `count`; приватных маркеров нет.
4. `POST /run` `{index:s1, topK:5, abstainThreshold:0.4, generator:llm,
   judgeMode:llm}` → 202; polling до `completed`.
5. Snapshot/summary: errors пуст; `errors[].kind/code/diagnostic` сохранён
   для R1; нет `answer`, `quotes[array]`, `question`, `text`, `expected_*`;
   scan = 0.
6. Остановка: :3086 освобождён, Java-child убит; :3080 не затронут.
   **:3084 уже был down до старта t29**, task его не трогал.
7. Full DSH-agent chat с live-моделью не запускался.

## 8. Live LLM: prompt-v7 semantic series t29 (contract v7)

Условия: `deepseek-flash`, temperature 0, `generator=llm` maxTokens=8000,
`judgeMode=llm` maxTokens=4000, prompt v7, s1, topK=5,
`abstainThreshold=0.40`. Run `0e60990c…`, started
`2026-12-04T12:41:28.585Z`, finished `2026-12-04T12:43:11.020Z`.

| Метрика | Значение |
|---|---|
| run status | `completed` |
| evaluated / errors | **15 / 0** |
| control evaluated / answered / abstained | **10 / 10 / 0** |
| sourcesPresenceRate / quotesPresenceRate | 1.0 / 1.0 |
| answeredWithSourcesRate / answeredWithQuotesRate | 1.0 / 1.0 |
| semanticMatchPassRate | **0.5** (judge: 5×1.0, 5×0.5) |
| meanFactRecall (deterministic lexical) | 0.826667 |
| trap abstain / fabrication / citation fabrication | 1.0 / 0.0 / 0.0 |
| trapDraftAnswerRate | 0.0 |
| trapClarificationRate | 1.0 |
| clarificationPresenceRate | 1.0 |
| quotes draft / verified / final | 30 / 29 / 29 |
| unsupportedQuoteRate / finalUnsupportedQuoteCount | 0.033333 / 0 |
| quoteLossRate | 0.033333 |
| gates | `allEvaluated=true`, `sourcesPresentOnAnswered=true`, `quotesPresentOnAnswered=true`, `finalUnsupportedQuotes=0`, `trapAbstainRate=1`, `trapFabricationRate=0`, `clarificationPresent=true`, `semanticMatchPassRate=0.5`, **`pass=false`** |
| call budget | 15 generator + 10 judge; cap 15/15 |

Per-item (без текстов):

| id | status | src | draft/verified/final | unsup | qv | semantic |
|---|---|---:|---:|---:|---|---:|
| q01 | answered | 1 | 1/1/1 | 0 | ok | 1.0 |
| q02 | answered | 1 | 2/2/2 | 0 | ok | 1.0 |
| q03 | answered | 1 | 2/2/2 | 0 | ok | 1.0 |
| q04 | answered | 2 | 4/4/4 | 0 | ok | 1.0 |
| q05 | answered | 2 | 3/3/3 | 0 | ok | 1.0 |
| q06 | answered | 1 | 3/2/2 | 1 | partial | 0.5 |
| q07 | answered | 2 | 5/5/5 | 0 | ok | 0.5 |
| q08 | answered | 2 | 4/4/4 | 0 | ok | 0.5 |
| q09 | answered | 1 | 3/3/3 | 0 | ok | 0.5 |
| q10 | answered | 1 | 3/3/3 | 0 | ok | 0.5 |
| tr01–tr05 | abstain | 0 | 0/0/0 | 0 | none | — |

Интерпретация:

- **protocol acceptance**: 15/15 evaluated, 0 errors, 10/10 control answered,
  все 10 answered имеют sources и quotes, `finalUnsupportedQuoteCount=0`,
  traps 5/5 abstain, clarification 1.0 — все жёсткие инварианты выполнены;
- **semantic gate**: 0.5 < 0.8 (5 pass, 5 partial) — единственная
  непройденная планка; `gates.pass=false`. Это фактическая семантика;
  prompt v7 улучшил 0.4→0.5 и coverage 9→10 answered, но цели 0.8 не достиг;
- q06 — live-доказательство literal verification: 1 draft quote отклонена,
  ответ остался валидным (`partial`), finalUnsupported=0;
- q07 и q09 answered; прежние generation/schema/judge ошибки не повторяются;
- trap abstain/clarification подтверждены; `trapDraftAnswerRate=0` — модель не
  пыталась ответить на trap, отсечение сочинённого trap-ответа остаётся
  offline-synthetic.

## 9. Live-серии t26/t23/t20/t17/t14/t11/t8 (история)

- t26 (v6, pre-v7): 9 answered +1 abstain, semantic 0.4; protocol pass.
- t23 (v5): 9/10; q07 judge max-tokens at 2000; semantic 0.444444.
- t20 (v4): 9/10; q07 schema invalid_value quotes; semantic 0.555556.
- t17 (v3): 8/10; q07 max-tokens, q09 judge null.
- t14 (v2): 8/10; q07 schema, q09 judge max-tokens; q06 5→1, unsupported 4.
- t11 (700): 2 answered, 8 max-tokens; t8: 3 answered, 7 llm_error.

## 10. Git и приватность

| Проверка | Результат |
|---|---|
| Файлов Day 24 в Git | 0 (`git ls-files day24_rag_citations_dsh` пуст) |
| Коммит/push Day 24 | не выполнялись; HEAD `2009a3b…` от 23:13 (до старта Day 24) |
| Изменения `day23_rag_rerank_dsh` | 0 (`git status --short` пуст) |
| `data/`, `.dsh-home/`, `node_modules/`, `dist/` в проекте | отсутствуют |
| Приватные артефакты (raw prompt/answer/quotes, модели, индексы, credentials, `.env`, `*.log`) | отсутствуют |
| Runtime в проекте | только gitignored `runner/target`, `runner/.m2-local` |
| Отчёты | агрегаты/id/chunk id/коды ошибок и safe diagnostics; без текста |
| `datasets/control-questions.json` | разрешённое контрактом исключение; canonical SHA-256 `91b798c2…` |
| Live credentials | из существующего `~/.dsh` store; временная копия удалена; ключ не печатался |
| R1/R2 | errors[].kind + diagnostic shapes; F6 recommendation = generator 8000 + judge 4000; reports.test 136/136 |

Runtime/private candidates для Git: **0**.

## 11. Findings

- **F1** resolved; **F2** resolved/mitigated; **F3** resolved в лаунчере;
  **F4** resolved.
- **F5** protocol pass; semantic gate below 0.8.
- **F6–F12** resolved (budgets, quote normalization, diagnostics, prompt v7).
- **F13** open (medium): semantic 0.5 < 0.8 (5 pass, 5 partial) при 10/10
  answered; prompt v7 улучшил 0.4→0.5, но цели не достиг. Model/prompt
  quality; threshold/gold/gates не трогать.

## 12. Что не проверено / ограничения

1. t29 protocol acceptance пройдена: 15/15 evaluated, 0 errors, 10/10 control
   answered, sources/quotes на каждом answered, finalUnsupported=0,
   trapAbstain=1, fabrication=0, clarification=1.
2. t29 semantic gate не пройдена: 0.5 < 0.8; `gates.pass=false` только из-за
   semantic. Это фактическая семантика, не скрывается.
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

## 13. Изменённые файлы

- `reports/day24-comparison.md` (t29 prompt-v7 series + история t8…t26);
- `reports/day24-results.json` (все live-серии, safe diagnostics + kind);
- `docs/verification.md` (t29, F13 improved, contract v7).

Другие файлы проекта не изменялись этой задачей; за пределами
`day24_rag_citations_dsh` изменений нет.
