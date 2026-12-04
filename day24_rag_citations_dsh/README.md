# Day 24 — Citation Lab (DSH)

Самостоятельное DSH-приложение «Цитаты, источники и анти-галлюцинации»: structured
answer с обязательными `sources` и дословными `quotes`, literal-проверка цитат,
abstain при слабом контексте, trap-набор из 5 вопросов, метрики источников/цитат и
semantic match, правая панель и ручной chat preset.

Контракт: [`docs/day24-contract.md`](docs/day24-contract.md). Java retrieval и
`datasets/control-questions.json` поставляет retrieval-задача (t2); этот каталог —
Host/панель/чат и Node-тесты.

## Что где

```text
apps/dsh-profile-citation-lab/   профиль citation-lab (bundles + preset citation-lab-chat)
packages/dsh-citation-lab/       Host: config, API, pipeline, verification, metrics, run, панель
packages/dsh-citation-chat/      scoped tool citation_answer для preset
scripts/bootstrap.sh             локальные symlink-и в изолированный .dsh-home
scripts/dev.sh                   запуск DSH Web на 3086
scripts/check-trap-absence.mjs   локальная проверка absent_terms по индексам (вне Git)
scripts/check-syntax.mjs         npm run check
datasets/trap-questions.json     5 trap-вопросов
docs/day24-contract.md           контракт (источник истины)
```

## Архитектура

```text
DSH Web :3086 (.dsh-home, профиль citation-lab)
  └─ @ilyalivingstone/dsh-citation-lab
       ├─ /citation-lab/api/*  (loopback JSON)
       ├─ AnswerPipeline: retrieval → generation → literal verification → metrics
       ├─ RunStore + summary ($DSH_HOME/citation-lab)
       ├─ ctx.llm (только при CITATION_ALLOW_LIVE_LLM=1)
       └─ RetrievalClient → один тёплый Java-процесс (эфемерный порт, token)
  ├─ правая панель «Citation Lab»
  └─ preset citation-lab-chat + tool citation_answer
```

Панель не создаёт чаты/сессии и не отправляет вопросы в модель. Run summary на
диске по-прежнему не содержит текста вопросов, ответов и цитат. По клику на
`id` панель запрашивает детали **только из памяти текущего процесса DSH**:
вопрос, ответ, источники и цитаты; после перезапуска DSH эти детали недоступны.
Ручной чат — отдельный preset.

## Быстрый старт

Day 24 требует **JDK 21** для Maven и Java-retrieval-сервиса: на Java 25
libonnxruntime давал интермиттирующий SIGSEGV (review F2/F3). `dev.sh` сам
выставляет `JAVA_HOME` через `/usr/libexec/java_home -v 21` (если доступен) и
падает с понятным сообщением, если JDK 21 не найден; Maven под Java 25 не
запускается.

```bash
cd day24_rag_citations_dsh
export JAVA_HOME="$(/usr/libexec/java_home -v 21)"   # macOS; или свой JDK 21
export PATH="$JAVA_HOME/bin:$PATH"
java -version                                          # ожидается 21.x

export CITATION_INDEX_DIR_S1="../day21_document_indexing/data/index-s1"
export CITATION_INDEX_DIR_S2="../day21_document_indexing/data/index-s2"
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"
./scripts/bootstrap.sh
PORT=3086 ./scripts/dev.sh
```

Открыть `http://127.0.0.1:3086`, вкладка **Citation Lab** в правой панели.
Профиль и порт изолированы: `:3080` и `:3084` не затрагиваются.

Переменные: `DSH_HOME` (по умолчанию `./.dsh-home`), `PORT=3086`,
`CITATION_RUNNER_HOME=./runner`, `CITATION_CONTROL_FILE`, `CITATION_TRAP_FILE`,
`CITATION_INDEX_DIR_S1/_S2`, `EMBEDDING_MODEL_PATH`,
`CITATION_ALLOW_LIVE_LLM` (`0` по умолчанию), `CITATION_LLM_PROVIDER/MODEL`,
`CITATION_JUDGE_PROVIDER/MODEL`, `CITATION_API_BASE` (для chat tool).

## Host API

Loopback-only, JSON, успех — `ok:true` и `schemaVersion:1`, ошибка —
`{ok:false, error:<code>, code:<code>, message}`.

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/citation-lab/api/status` | конфиг, 10+5 вопросов, индексы, Java-сервис, gate |
| GET/POST | `/citation-lab/api/config` | чтение/partial patch настроек |
| GET | `/citation-lab/api/questions` | только id/kind/type/difficulty/expectedStatus |
| POST | `/citation-lab/api/run` | запуск 15 вопросов (`202`), `config` опционально |
| GET | `/citation-lab/api/run/{runId}` | прогресс, items-флаги, агрегаты, gates |
| GET | `/citation-lab/api/run/{runId}/item/{questionId}` | вопрос/ответ/цитаты из памяти процесса; 404 `run_detail_unavailable` после restart |
| POST | `/citation-lab/api/run/{runId}/cancel` | остановка активного run |
| POST | `/citation-lab/api/answer` | ручной чат: structured answer, не персистится |

`/answer` использует сохранённую конфигурацию панели, дожидается/open'ит
выбранный индекс (S1→S2 без перезапуска DSH) и возвращает
`503 index_unavailable`, если retrieval-сервис ещё не готов.

Настройки: `index=s1|s2`, `topK=1..10` (5), `abstainThreshold=0.40` (число `[0,1]`,
`null` запрещён), `generator=extractive|llm`, `judgeMode=deterministic|llm`,
`chatQueryMode=agent|original`.
В панели генератор переключается явными кнопками **extractive / LLM**; выбор
применяется и к проверке, и к ручному чату. LLM-пункт disabled, пока DSH
запущен без `CITATION_ALLOW_LIVE_LLM=1`; API в этом случае возвращает
`403 llm_not_permitted`. Для ручного чата отдельный toggle **исходный вопрос /
аргумент модели** управляет `chatQueryMode`: `original` передаёт последнее
сообщение сразу в retrieval, `agent` позволяет модели передать уточнённый
`question` (без него — fallback на исходное сообщение).
LLM generation: `temperature=0`, `maxTokens=8000` (contract v4; q07 упирался в
`finish=max-tokens` и при 4000), timeout 60 с, без retry;
LLM judge: `temperature=0`, `maxTokens=4000` (contract v6; при 2000 q07 получил
`judge_error`/max-tokens), timeout 30 с. `maxAnswerChars=1200`, `maxSources=5` не изменялись. `maxQuotes=5` — cap
нормализации (contract v5): >5 валидных quotes проходят strict validation и
детерминированно обрезаются до первых 5; это не protocol failure, `sources` не
капятся. Ответ модели может быть одним JSON-объектом в fence/с ведущим/
замыкающим prose; извлекается ровно один объект, затем strict schema (несколько
объектов/неJSON/неизвестные поля отклоняются).

## Диагностика LLM-сбоев

`GET /run/{id}` и summary содержат `errors[]` с записью
`{questionId, kind, code, diagnostic}`. Для `llm_error` и LLM-сбоя judge
`diagnostic` — только closed-list факты:

```json
{ "finish": "max-tokens|error|aborted|tool-calls|stop|none",
  "providerCode": "RATE_LIMIT|null",
  "httpClass": "2xx|3xx|4xx|5xx|timeout|network|none|unknown" }
```

Для `invalid_structured_answer` и JSON/verdict/schema-сбоя judge —
`{ "stage": "parse|schema", "shape": "<closed shape>", "field":
"status|answer|clarification|sources|quotes|keys|verdict|covered_facts|contradicted_facts|reason|null" }`
без текста ответа. Для `field="quotes"` добавляются `reason`
(`max_quotes|not_array|entry_not_object|chunk_id_not_string|quote_empty`) и
`count` (число записей/1-based позиция; 0 для not_array). Провайдерский текст, prompt, answer, quotes, chunk text и
значения полей в `diagnostic` не попадают; для прочих ошибок `diagnostic=null`.
Панель показывает эти поля в баннере ошибок. `POST /answer` при LLM-сбое
возвращает 500 без приватного текста; live-серия t20 читает диагностику из run
errors.

## Structured answer

Ровно пять ключей; `answered` требует 1..5 source'ов и 1..5 дословных quotes,
`abstain` — `answer="Не знаю."`, пустые `sources/quotes` и уточняющий вопрос:

```json
{
  "status": "answered",
  "answer": "Fixture corpus хранит raw evidence 14 дней.",
  "clarification": null,
  "sources": [{ "source": "docs/fixture-guide.md", "section": "Retention", "chunk_id": "0000000000000002" }],
  "quotes": [{ "chunk_id": "0000000000000002", "quote": "The fixture corpus keeps raw evidence for 14 days." }]
}
```

Проверка: chunk-текст → NFC + CRLF→LF; quote → trim (и та же NFC/LF-нормализация),
точная подстрока, 20..400 символов, `chunk_id` из контекста и из `sources`.
Source/section берутся канонически из чанка; дубликаты схлопываются, source без
verified quote и quote без source удаляются. Нет проверяемой цитаты — нет ответа.

`vector_similarity = 2 * vector_score - 1` (6 знаков); `contextSimilarity =
max(similarity)`; `contextSimilarity < abstainThreshold` → принудительный abstain
`weak_context` **до** вызова генератора. Пустой контекст — `empty_context`.
Java считает `vector_similarity` из сырого Lucene score и публикует
`vector_score` округлённым до 6 знаков, поэтому Host использует явное поле
similarity (с допуском `2e-6` к `2*vector_score-1`), а не пересчитывает его
из округлённого score.

## Метрики и gates

Панель/`GET /run` отдают только счётчики и флаги: control (`sourcesPresenceRate`,
`quotesPresenceRate`, `answeredWith*Rate`, `semanticMatchPassRate`, `meanFactRecall`),
trap (`trapAbstainRate`, `trapFabricationRate`, `trapDraftAnswerRate`,
`trapClarificationRate`), quotes (`draft/verified/unsupported`, `quoteLossRate`,
`finalUnsupportedQuoteCount=0`), clarification и `errorsByCode`. Gates:
`allEvaluated`, `sourcesPresentOnAnswered`, `quotesPresentOnAnswered`,
`finalUnsupportedQuotes=0`, `trapFabricationRate=0`, `clarificationPresent`,
`semanticMatchPassRate>=0.8`.

## Панель

Заголовок «Citation Lab» + «Day 24 / DSH», статус S1/S2/Java/live-LLM, настройки
(index, topK, abstainThreshold 0.30–0.70 с шагом 0.05, явный toggle
**extractive / LLM** и judgeMode; LLM disabled без gate), блок **Ручной чат** с
toggle **исходный вопрос / аргумент модели**, кнопка
«Запустить проверку» / «Остановить», прогресс
`completed/15`, текущий вопрос, таблица control (id/status/src/quotes/unsupported/
semantic/ms), trap-блок (abstain/FABRICATION/reason/clarification) и блок ИТОГО с
gates. Клик по `id` control/trap раскрывает вопрос, ответ, источники и цитаты из
памяти процесса; summary и отчёты приватного текста не содержат.
Polling 1000 мс; `sessionId → runId` в `localStorage`
(`citation-lab:session-run:v1:<sessionId>`), активный run восстанавливается после
перезагрузки; ошибки — баннер с кодом.

## Chat preset

`citation-lab-chat` (`Citation Lab · chat`, default для новых сессий): persona +
time-context + scoped tool `citation_answer`.
В режиме `chatQueryMode=original` tool не имеет аргумента `question` и передаёт
Host последнее human-сообщение как `originalQuestion` — retrieval получает
исходный текст сразу. В режиме `agent` `question` необязателен: модель может
уточнить поисковый запрос, иначе используется исходное сообщение.
Схема tool перерегистрируется при смене режима в панели (polling 250 мс).
Tool вызывает `POST /citation-lab/api/answer` с текущей сохранённой конфигурацией
панели и возвращает модели structured answer и summary проверки. Сырой контекст
чанков агенту не возвращается, ответы никуда не пишутся. При `generator=llm` без
gate — `403 llm_not_permitted`, tool показывает причину и не подменяет ответ.

## Тесты и проверки

```bash
npm test        # node --test packages/*/test/*.test.js (offline, без сети/LLM/корпуса)
npm run check   # syntax всех src-файлов
node scripts/check-trap-absence.mjs   # локально, нужны data/index-s1|s2 (вне Git)
cd runner && mvn test                 # Java-тесты поставляет t2
```

Node-тесты покрывают config/state, strict schema, literal quotes (NFC/CRLF,
границы 20/400, дубликаты, неизвестный chunk), abstain-причины и clarification,
метрики/gates, Host API (loopback, 404/405/415/413, gate, privacy), run state и
cancel, Java retrieval client, session isolation, trap-набор и chat tool.

## Приватность и Git

В Git не попадают `.dsh-home/`, `data/`, модели, индексы, raw prompts/answers,
`expected_answer`/`required_facts` (кроме фиксированного
`datasets/control-questions.json`, который создаёт t2), `runner/target/`,
`runner/.m2-local/`, credentials. Commit/push не выполнялись.

## Ограничения

- Live LLM не запускался: headline-серия — `generator=extractive`,
  `judgeMode=deterministic`; LLM-режимы только после явного разрешения и
  `CITATION_ALLOW_LIVE_LLM=1`.
- `generator=extractive` — консервативный структурный baseline: на
  перефразированных контрольных вопросах он может abstain (`generator_abstain`),
  и это не заменяет live LLM-серию; отчёт t4 обязан публиковать фактические
  значения без подгонки.
- Deterministic semantic match лексический и не заменяет смысловую оценку;
  `abstainThreshold=0.40` — априорный guard, не калибровка по gold.
- Java-сервис, реальные индексы и `datasets/control-questions.json` приходят из
  t2; локальный retrieval smoke и live LLM — зона t4.
