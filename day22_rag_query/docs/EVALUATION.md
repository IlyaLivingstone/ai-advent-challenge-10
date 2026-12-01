# Оценка Day 22: контрольный набор, метрики и разбор ошибок

Документ — оценочный контракт t1. Он определяет, **что именно** считается
hit'ом, правильным ответом и ошибкой, чтобы t4 (`evaluation-integrator`) и
t5 (`rag-reviewer`) считали одно и то же, а вердикты можно было перепроверить
по исходникам вручную. Канонический набор — [questions.json](../questions.json);
этот документ объясняет его устройство и правила подсчёта.

## 1. Что оценивается

Один эксперимент: 10 вопросов × 2 режима одной LLM (`rag`, `no-rag`) =
20 ответов. Для каждого вопроса:

1. **Retrieval** выполняется один раз на выбранном индексе (S1) с `top_k=5`.
   Считаются `hit@k`, `coverage@k`, MRR и **ручная содержательная проверка**
   (попал ли в top-k чанк, в котором реально есть ответ).
2. **Generation** в обоих режимах: одна модель, `temperature=0`,
   `max_tokens=1024`, одинаковый вопрос. В `rag` передаются найденные чанки,
   в `no-rag` — нет.
3. **Correctness** определяется по `required_facts` и ручному rubric
   (п. 4), а не по «похожести» ответа.
4. **Ошибка** каждого ответа относится ровно к одной категории из
   `correct | retrieval_miss | generation_miss | none` (п. 5).

LLM-as-judge **не используется как единственный вердикт**. Допустим только
как вспомогательный сигнал; расхождение с ручным rubric трактуется в пользу
ручного вердикта, а спорные случаи перепроверяет t5.

## 2. Состав набора (ровно 10 вопросов)

Все вопросы проверены по исходникам 2026-12-01. `answer_documents` и
`locator.path` — относительно корня корпуса (`chunk_path_base` =
`rc-robot/course-corpus`), как поле `path` в `chunks.jsonl` Day 21.

| id | Тип | Сложность | Документ | locator | required_facts | gold S1 (required) |
|---|---|---|---|---|---:|---|
| q01 | readme_fact | easy | `README.md` | 25–29 | 3 | 1 |
| q02 | article_fact | medium | `docs/articles/rc-robot-modules-overview.md` | 36–37 | 3 | 1 |
| q03 | article_table_multi | easy | `docs/articles/rc-robot-modules-overview.md` | 5–20 | 2 | 1 |
| q04 | pdf_method_multi | medium | `docs/pdf/rag-chunk-size-controlled-study.md` | 140–171 | 3 | 1 |
| q05 | pdf_results_multi | medium | `docs/pdf/rag-chunk-size-controlled-study.md` | 185–205 | 4 | 1 |
| q06 | pdf_limitations_multi | hard | `docs/pdf/rag-chunk-size-controlled-study.md` | 223–237 | 4 | 1 |
| q07 | java_behavior | hard | `src/main/java/ru/a3lab/transport/process/sftp/SftpInboundPaths.java` | 118–146 | 4 | 2 |
| q08 | java_multi | medium | `src/main/java/ru/a3lab/transport/config/s3/S3StorageClient.java` | 63–102 | 3 | 2 |
| q09 | bpmn_process | medium | `process/SftpFileDRInbound.bpmn` | 3–38 | 3 | 1 (synthetic summary) |
| q10 | process_rule_multi | hard | `docs/articles/sftp-rules-dr.md` | 10–23 | 5 | 1 |

Покрытие типов: README-факт (q01), статья/архитектура (q02), таблица с
несколькими фактами (q03), PDF-метод (q04), PDF-результаты (q05),
PDF-ограничения (q06), Java-поведение/метод (q07), Java-перегрузки (q08),
BPMN-процесс (q09), эксплуатационное правило с несколькими фактами (q10).
Девять вопросов имеют ≥ 3 `required_facts`; q03 — два порта, q08 — две
перегрузки, то есть тоже многофакторные по смыслу.

### 2.1. Полные формулировки и ожидания

Ниже — краткие ожидания; полные `expected_answer` и `required_facts` —
в `questions.json`. Формулировки — собственные paraphrase, без длинных
цитат из приватных источников.

- **q01.** Формула `pages_equivalent = chars / 1800`; минимум 30 стр. экв.;
  целевой диапазон 35–45. Ответ проверен по разделу «Формула
  page-equivalent».
- **q02.** `rc-robot-scenario-srv` — этап 4; вход
  `registry.ready.for.scenario`, выход `registry.ready.for.output.control`.
- **q03.** `rc-robot-core-srv` — 8081 (mgmt 8088);
  `rc-robot-output-control-srv` — 8083 (mgmt 8090).
- **q04.** `all-MiniLM-L6-v2`; FAISS `IndexFlatIP` по L2-нормализованным
  векторам (cosine); `Answer-in-Context@k` (`Grounded@k`) для k ∈ {1, 2, 4}.
- **q05.** `Grounded@1`: large 84.7%, small/medium 84.3%; `Grounded@2` 91.0%
  у всех; `Grounded@4` 95.0% у всех; вывод — размер чанка важен только при
  k = 1.
- **q06.** Один домен SQuAD v1.1; только fixed-size word-based chunking;
  answer-string containment не измеряет генерацию; индекс из выборочных
  контекстов, без большого разнородного корпуса.
- **q07.** `typeTokenOf`: basename, `.csv` без учёта регистра, split по `_`,
  ≥ 5 непустых частей, префикс RC/A3, дата `yyyyMMdd`, направление I/O,
  тип только из `A,R,F,DR,D,D1,DC,D0`; `DX` → `null`.
- **q08.** `upload(InputStream, String)` → `readAllBytes` + `fromBytes`
  (в память); `upload(InputStream, long, String)` → `fromInputStream` с
  `contentLength`; обе вызывают `ensureBucketExists`, ошибки → `S3Exception`.
- **q09.** `StartEvent_1` → загрузка DR (`sftpUploadFileDRInboundProcess`) →
  `Gateway_ready`; `ready == true` → отправка
  (`sftpInboundRegistrySendProcess`) → `Event_1cyqydw`; `ready == false` →
  `sftpInboundErrorProcess` → тот же end event.
- **q10.** `RC_DR_<yyyyMMdd>_<I|O>_<sendNo>[_<version>].csv` (точный DR);
  S3 `DR_yyyy_MM_dd/<fileId>`; Kafka `transport.file.transaction.registry`;
  журнал `transport.transport_journal`; `D/D1/DC/D0` — out-of-scope.

### 2.2. Почему именно эти вопросы

- Три источника разной природы: README/статьи, PDF, Java-код, BPMN — чтобы
  RAG проверялся не на одном типе контента.
- Есть «точные» факты (числа, имена, порты) — их легко проверить
  детерминированно, — и «объяснительные» (q06, q07, q09), где важна полнота
  `required_facts`.
- q08 требует два разных чанка: это проверяет `coverage`, а не только
  `hit`.
- q09 — процесс; S1-сводка synthetic, поэтому корректность проверяется по
  исходному BPMN, а не по сводке.
- Нет вопросов, ответ на которые в S1 отсутствует: это проверено по
  `chunks.jsonl` (см. `tools/validate_questions.sh`).

## 3. Retrieval-метрики

Для каждого вопроса задан `gold[<index>]`:

- `chunk_ids` — все чанки, где есть evidence (может быть > 1, особенно у S2);
- `required_chunk_ids` — минимальный набор, вместе покрывающий все
  `required_facts`.

Определения (k ∈ {1, 3, 5}; основной `top_k = 5`):

| Метрика | Формула | Смысл |
|---|---|---|
| `hit@k` | 1, если в top-k есть **хотя бы один** `required_chunk_id` | «нужное evidence вообще нашлось» |
| `coverage@k` | 1, если **все** `required_chunk_ids` в top-k | «нашлось всё, что нужно для полного ответа» |
| `MRR` | `1 / rank` первого required-чанка, среднее по 10 | качество ранжирования |
| `manual_hit@k` | `yes` / `partial` / `no` после чтения top-k вручную | содержательное попадание, не только id |

Правила:

- `hit@k` и `coverage@k` считаются только по required-чанкам; gold-чанки,
  не входящие в required, не дают hit.
- `manual_hit@k` — обязательная проверка: gold-id мог быть построен по
  locator'у, а соседний чанк может содержать тот же факт. Если ручная
  проверка говорит `yes`, но id не совпал, это фиксируется как
  `gold_gap` (диагностический флаг), а не молчаливое «hit».
- `partial` — в top-k есть часть evidence, но для полного ответа не хватает
  другого required-чанка.
- Основной отчёт: `hit@5` и `coverage@5`; `hit@1`/`hit@3` и MRR — для
  диагностики. При `top_k=5` hit@5 — верхняя граница; если она низкая,
  дальше анализируется retrieval (индекс, embedding, BM25/RRF).

### 3.1. Pilot выбора индекса

Pilot (2026-12-01) — dense-only косинус по `vectors.jsonl`, bge-m3, top-5,
10 вопросов, gold = required. Он не является финальным hybrid-замером; это
обоснование выбора S1. Результаты — в
[ARCHITECTURE.md §3](ARCHITECTURE.md):

| Индекс | hit@1 | hit@3 | hit@5 | coverage@1 | coverage@3 | coverage@5 | MRR |
|---|---:|---:|---:|---:|---:|---:|---:|
| **S1** | 8/10 | 9/10 | 10/10 | **7/10** | **9/10** | **10/10** | 0.870 |
| S2 | 8/10 | 10/10 | 10/10 | 2/10 | 7/10 | 7/10 | 0.883 |

Финальный retrieval-замер t2/t4 выполняется hybrid-поиском на S1; ожидание —
`hit@5 ≥ 9/10`, `coverage@5 ≥ 9/10`. Если hybrid хуже dense-pilot — это
дефект реализации, а не повод менять вопросы. Pilot считался до t7-уточнения
q07 gold (добавлен второй required-чанк с константами); финальные hybrid
hit/coverage/MRR — в §13. S2 выбран не был: его
`coverage@5 = 7/10`, потому что один факт размазан по нескольким окнам
(q05, q06, q09); «любой hit» и MRR у S2 не хуже, но для prompt нужен полный
набор evidence.

## 4. Correctness по `required_facts` и ручному rubric

### 4.1. Матрица фактов

Для каждой пары (вопрос, режим) ревьюер заполняет по каждому
`required_fact`:

- `1` — факт присутствует и сформулирован верно (допускаются синонимы,
  другой порядок, иная единица измерения при том же значении);
- `0` — факта нет, он искажён или противоречит источнику.

`facts_hit` в rubric — список fact-id (например, `q05.f1`) или текстов
фактов, по которым `1`. `correctness`:

| Вердикт | Условие |
|---|---|
| `correct` | все `required_facts` = 1; нет противоречий; для RAG citations валидны |
| `partial` | ≥ 1 факт = 1, но не все; противоречий нет |
| `incorrect` | есть противоречие любому required-факту, или 0 фактов при содержательном ответе |
| `none` | пустой ответ, отказ («не знаю», «в контексте нет данных»), timeout/HTTP-ошибка после retries, `finish_reason=length` с пустым текстом |

Дополнительная информация правильному ответу не мешает: если все факты
верны, ответ `correct`, даже если модель добавила корректные детали.
Противоречие хотя бы одному факту — `incorrect`, даже если остальные верны.
Если все факты верны, но в RAG citations невалидны, это `partial`
(факты есть, groundedness нет), а не `correct`.

### 4.2. Ручной rubric

`reports/rubric.json` (коммитится, без приватного текста):

```jsonc
{
  "schema_version": 1,
  "experiment_id": "2026-12-01-live-s1-k5",
  "model": "deepseek-chat",
  "temperature": 0.0,
  "top_k": 5,
  "index": "s1",
  "answers": [
    {
      "question_id": "q01",
      "mode": "rag",
      "facts_hit": ["q01.f1", "q01.f2", "q01.f3"],
      "correctness": "correct",
      "error_category": "correct",
      "citations_valid": true,
      "correct_without_required_gold_in_prompt": false,
      "unsupported_by_context": false,
      "rationale": "формула и оба порога названы верно" // ≤ 200 символов, без цитат
    }
  ]
}
```

Правила rubric:

- вердикт ставится по локальному исходнику, а не по ответу модели;
- `rationale` — короткая paraphrase, без дословных цитат приватного текста;
- для RAG `facts_hit` проверяются против фактически переданного
  prompt-контекста (top-k с учётом `RAG_CONTEXT_CHARS`); если факт есть в
  ответе, но его нет в переданном контексте, это отмечается
  `unsupported_by_context=true` (диагностика, не отдельная категория);
- `expected_answer` не передаётся модели и не используется как эталон
  строки; он нужен ревьюеру;
- повторная проверка: t5 независимо проверяет минимум 5 ответов и **все**
  спорные; расхождение решается по исходнику, решение фиксируется в
  `reports/manual_review.md`.

## 5. Взаимоисключающая классификация ошибок

Каждый ответ получает **ровно одну** категорию. Приоритет:

1. `none` — ответа нет (пусто/отказ/timeout/HTTP после retries/пустой
   `length`). Категория `none` важнее retrieval-факта: даже если контекст
   был неполным, мы не называем это retrieval_miss, потому что модель не
   дала ответа. Retrieval-метрики при этом всё равно считаются отдельно.
2. `retrieval_miss` — ответ есть, но **хотя бы один**
   `required_chunk_id` отсутствует в top-k (`coverage@k = 0`). Это включает
   частичный retrieval: если найден один из двух нужных чанков, а ответ
   неполный из-за отсутствующего — это retrieval_miss, а не
   generation_miss. Правило осознанно консервативное: не обвинять генерацию
   в том, что evidence не был доставлен.
   - Если модель ответила правильно, но coverage = 0, категория всё равно
     `retrieval_miss`; выставляется флаг
     `correct_without_required_gold_in_prompt=true`, и такой ответ **не**
     входит в строгий `correct_category`. Он остаётся в
     `factual_correct`, потому что фактическая правильность и строгая
     категория — разные метрики.
   - Флаг `correct_without_required_gold_in_prompt` также ставится, когда
     все required gold есть в top-5, но не все дошли до prompt из-за
     `RAG_CONTEXT_CHARS` (например q04), при условии, что ответ фактически
     верен и поддержан альтернативным prompt-контекстом. Это не «ответ без
     evidence».
3. `generation_miss` — coverage = 1 (все required-чанки в top-k), но ответ
   `partial` или `incorrect` (или citations невалидны при фактических
   утверждениях). Evidence был, генерация им не воспользовалась.
4. `correct` — coverage = 1, `correctness=correct`, citations валидны.

`correctness=correct` — это **factual_correct** (все `required_facts`, нет
противоречий, citations по текущему parser). Строгая категория `correct`
дополнительно требует coverage@5=1. Поэтому `factual_correct` может быть
больше `correct_category`: q06 фактически верен, но required gold вне top-5
→ `retrieval_miss`. Обратная ситуация тоже возможна: q04 фактически верен и
строго `correct`, хотя required gold не дошёл до prompt, потому что факты
продублированы в другом prompt-чанке.

Следствия:

- для вопросов с одним required-чанком `hit@k = coverage@k`, и правило
  буквально совпадает с формулировкой «gold найден / не найден»; для
  нескольких required-чанков «gold найден» означает «найдены все»;
- для multi-chunk вопросов (q07, q08; в S2 — q04, q05, q06, q07, q09, q10)
  сначала проверяется полнота evidence, потом качество ответа;
- `partial` и `incorrect` — это `correctness`, а не категории ошибки; в
  отчёте они показываются отдельно, но в сумму категорий не входят.

### 5.1. `no-rag`

В `no-rag` retrieval нет, поэтому `retrieval_miss` невозможен:

- `correct` — все факты верны;
- `generation_miss` — ответ содержательный, но `partial`/`incorrect`;
- `none` — отказ/пусто/timeout.

Сравнение режимов: `factual_correct` (correctness=correct, не `partial`) в
RAG и no-RAG, плюс дискордантные пары:
`rag_only = RAG factual_correct & no-RAG not`,
`no_rag_only = no-RAG factual_correct & RAG not`. Строгая
`correct_category` показывается отдельно и может быть меньше
`factual_correct` (q06). McNemar exact (two-sided) можно посчитать как дополнительный
показатель, но при n=10 он маломощный; основной вывод — по абсолютным
числам и разбору ошибок, без заявления статистической значимости.

## 6. Citations

Для RAG:

- каждый `[n]` должен указывать на реально переданный prompt-блок
  (`1..prompt_blocks`; при обрезанном контексте это меньше top-k);
- `citations_valid=true`, если все номера валидны и для фактических
  утверждений есть хотя бы одна ссылка; пустой/отказной ответ без
  утверждений — `true` (вакуумно), но `correctness=none`;
- `citations_valid=false`, если есть номер вне диапазона, ссылка на чанк,
  не содержащий утверждение, или фактические утверждения без ссылок;
- ответ с невалидными citations не может быть `correct` в RAG;
- `report` пересчитывает citations из `answer` текущим `Citations.extract`
  (код/массивные индексы маскируются, prose `[0]` остаётся невалидным);
  stored citations в raw evidence не меняются, расхождение фиксируется в
  `stored_citations_mismatch` (в прогоне — q07: stored `[1,3,0,2]`, parsed
  `[1,3]`);
- метрика: `citations_valid / число содержательных RAG-ответов`.

## 7. Агрегаты и отчёт

Обязательные числа в `reports/results.json` / `reports/summary.md`:

```jsonc
{
  "questions": 10,
  "index": "s1",
  "top_k": 5,
  "retrieval": {
    "hit_at_1": "6/10", "hit_at_3": "8/10", "hit_at_5": "9/10",
    "coverage_at_1": "4/10", "coverage_at_3": "8/10", "coverage_at_5": "9/10",
    "mrr": 0.725,
    "prompt_evidence_at_5": "8/10",
    "manual_hit_at_5": {"yes": 10, "partial": 0, "no": 0},
    "questions": {
      "q07": {
        "required_ranks": [1, 3],
        "prompt_blocks": 3,
        "gold_in_prompt": ["d061ec4d851d012b", "4c904a1ec4c957a8"],
        "required_in_prompt": ["d061ec4d851d012b", "4c904a1ec4c957a8"],
        "all_required_in_prompt": true,
        "required_missing_from_prompt": []
      }
    }
  },
  "rag": {
    "factual_correct": 6, "correct": 6,
    "partial": 4, "incorrect": 0, "none": 0,
    "retrieval_miss": 1, "generation_miss": 4,
    "strict_correct_category": 5, "correct_category": 5,
    "factual_correct_not_strict": 1,
    "correct_without_required_gold_in_prompt": 2,
    "citations_valid": "10/10",
    "citations_reparsed_from_answer": true,
    "stored_citations_mismatch": ["q07"]
  },
  "no_rag": {
    "factual_correct": 0, "correct": 0,
    "partial": 1, "incorrect": 0, "none": 9,
    "generation_miss": 1, "correct_category": 0
  },
  "comparison": {
    "delta_correct": 6, "delta_strict_correct": 5,
    "rag_only": 6, "no_rag_only": 0
  }
}
```

Числа выше — **фактический прогон 2026-12-01**, не пример. Инварианты:

- `rag.correct_category + rag.retrieval_miss + rag.generation_miss +
  rag.none = 10`;
- `rag.correct_category <= rag.factual_correct`; разница может быть больше
  нуля (q06), но не равна автоматически
  `correct_without_required_gold_in_prompt`: q04 строго correct, хотя его
  required gold не в prompt;
- `rag.factual_correct = rag.correct` (алиас для обратной совместимости);
- `rag.factual_correct_not_strict = rag.factual_correct - rag.strict_correct_category`
  (в прогоне 1: q06); это не то же число, что
  `correct_without_required_gold_in_prompt` (2: q04 и q06);
- `no_rag.generation_miss + no_rag.correct_category + no_rag.none = 10`;
- `retrieval.hit_at_k` не зависит от ответа модели;
- `retrieval_miss` невозможен при `coverage@5=1`; при `coverage@5=0` он
  возможен только если ответ не `none`;
- `prompt_evidence_at_5` — доля вопросов, где **все** required gold реально
  вошли в prompt (не просто в top-5);
- `correct_without_required_gold_in_prompt` требует
  `correctness=correct` и `all_required_in_prompt=false`; q04 и q06 — оба
  ответа фактически верны, но required gold не в prompt;
- все 20 вердиктов присутствуют ровно один раз (qid × mode);
- `citations_valid` знаменатель — содержательные RAG-ответы (не `none`);
  источник — `Citations.extract(answer)`, а не stored citations.

## 8. Воспроизводимость эксперимента

Параметры (фиксируются в evidence и отчёте):

| Параметр | Значение |
|---|---|
| index | `s1` (`data/index-s1`), 98 чанков |
| top_k | 5 |
| embedder | bge-m3, `EMBEDDING_MODEL_PATH`, CLS+L2, dim 1024 |
| retrieval | BM25 + kNN + RRF k=60, candidate pool 50 |
| model | `deepseek-chat` (одна для обоих режимов) |
| temperature | 0.0 |
| max_tokens | 1024 |
| context limit | 6000 символов |
| questions | `questions.json`, 10 |
| answers | 20 (10 × rag/no-rag) |
| prompt | SHA-256 в evidence; system/user сохраняются в raw |

Команды (пример; точные — в README t4):

```bash
cd day22_rag_query
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"
: "${DEEPSEEK_API_KEY:?ключ только в env; значение не печатать}"

# retrieval-only по всем вопросам (t4; t2 даёт search --query для одного запроса)
mvn -q exec:java -Dexec.args="eval --questions questions.json --index s1 \
  --index-key s1 --top-k 5 --retrieval-only \
  --out-dir data/raw/retrieval-live-s1-k5"

# полный live-прогон (t4)
mvn -q exec:java -Dexec.args="eval --questions questions.json --index s1 \
  --index-key s1 --top-k 5 --modes rag,no-rag --llm live \
  --out-dir data/raw/experiment-live-s1-k5 \
  --experiment-id 2026-12-01-live-s1-k5 --resume"

# агрегаты и rubric (t4)
mvn -q exec:java -Dexec.args="report \
  --experiment data/raw/experiment-live-s1-k5 \
  --rubric reports/rubric.json --out reports"
```

`--resume` обязателен для повторного запуска: уже успешная пара
`(question_id, mode)` не оплачивается повторно. Ошибки API сохраняются как
`error` в evidence и не подменяются mock-ответом. Если ключа нет — прогон
не выполняется, фиксируется blocker; fake-режим не считается live.

## 9. Offline end-to-end (CI) и синтетический fixture

`testdata/synthetic/` содержит 6 чанков, 3 вопроса, fake-ответы и rubric.
Ожидаемые результаты `SyntheticEndToEndTest`:

- retrieval: `hit@5 = 3/3`, `coverage@5 = 3/3`;
- RAG: `correct=1` (s01), `generation_miss=1` (s02: ответ говорит `top-3`
  вместо `top-5`), `none=1` (s03: пустой ответ);
- no-RAG: `none=3` (отказ «Не знаю»), `correct=0`;
- citations: 2/2 содержательных ответа с валидными ссылками;
- `retrieval_miss=0`, потому что fixture-индекс детерминированно содержит
  нужные чанки; если тест получает `retrieval_miss`, это дефект fixture или
  retrieval, а не допустимый вариант.

Проверки CI не используют сеть, модель, приватный корпус и ключи.
`hash-256` — только fixture; приёмочный прогон на `hash-256` запрещён
(исключение — offline-тест, где это явно помечено).

## 10. Приватность evidence и отчётов

| Где | Что можно | Что нельзя |
|---|---|---|
| `data/raw/**` (git-ignored) | prompt, ответ, контекст, приватные фрагменты, usage | коммитить |
| `reports/summary.md` | агрегаты, id, относительные пути, категории | цитаты, полные ответы, абсолютные домашние пути |
| `reports/results.json` | те же числа машинно | текст чанков/ответов |
| `reports/manual_review.md` | короткие paraphrase-rationale (≤ 200 символов), id, вердикты | дословные цитаты, секреты |
| `reports/rubric.json` | вердикты, `facts_hit`, rationale | приватный текст, ключи |
| `questions.json` | вопросы, paraphrase-ответы, факты, gold ids | длинные цитаты, секреты |

Правила: `expected_answer` — собственная формулировка фактов; в отчётах нет
абсолютных путей, `Authorization`, `sk-…`, `.env`; `git check-ignore`
подтверждает, что `data/`, `reports/raw/`, `models/`, `.env*` не попадают в
коммит. Секреты не печатаются в консоль и не попадают в Maven-логи.

## 11. Угрозы валидности и ограничения

- **n = 10** — малая выборка; проценты вроде «60%» нестабильны. Отчёт
  приводит абсолютные числа; статистическая значимость не заявляется.
- **Один корпус, один язык, один домен** — выводы не обобщаются на другие
  корпуса. S1 покрывает 76.5% символов; вопросы подобраны так, чтобы ответ
  был в чанках, — это selection bias в пользу RAG, и он признаётся.
- **Gold по locator'ам** — приближение: evidence может быть в соседнем
  чанке. Поэтому обязательна ручная `manual_hit@k`; `gold_gap`
  фиксируется, а не замалчивается.
- **Ручной rubric субъективен.** Смягчение: явные `required_facts`,
  одинаковые правила для обоих режимов, независимая перепроверка t5,
  решения по исходнику, rationale без цитат.
- **temperature=0 не гарантирует побайтовую детерминированность** у
  провайдера. Один прогон на пару; вердикт — по фактам, а не по
  формулировке; повторные платные прогоны без причины запрещены.
- **no-RAG может знать факты из pretraining** (особенно публичный PDF и
  общие Java-паттерны). Это не ошибка эксперимента, но усложняет атрибуцию
  выигрыша RAG; поэтому q01/q02/q03/q10 (приватный корпус) важнее для
  вывода, чем публичный PDF.
- **PDF-текст** извлечён PDFBox 3.0.5; возможны переносы/артефакты. Факты
  q04–q06 проверены по извлечённому тексту, который и проиндексирован.
- **BPMN q09** опирается на S1 synthetic-сводку; корректность проверена по
  исходному BPMN, но сам чанк — не дословный срез. Это ограничение S1.
- **Модель/провайдер** фиксируются в отчёте; смена модели или base URL
  делает сравнение с прежним прогоном некорректным.
- **Один top_k = 5.** RAG-режим не оптимизирует k; вывод про «RAG лучше»
  относится к этому budget, а не к любому k.
- **LLM-as-judge** не используется как вердикт; если применяется как
  вспомогательный сигнал, это явно помечается и не влияет на числа.

## 12. Критерии приёмки t4

1. Ровно 10 вопросов из `questions.json`, все с `expected_answer`,
   `required_facts`, `answer_documents`, gold/locator; `validate_questions`
   проходит для S1 (и S2, если включён).
2. Выполнен реальный retrieval всех 10 вопросов на S1; `hit@5`,
   `coverage@5` и `prompt_evidence@5` посчитаны по gold; ручная проверка
   содержательного попадания зафиксирована. q07 S1 required содержит оба
   реально нужных чанка (метод + константы), locators/source_check и
   S1/S2-валидаторы проходят.
3. Выполнены 20 live-ответов (10 × 2) одной моделью, temperature=0,
   top_k=5; model/latency/prompt hash/usage/retrieved ids сохранены в
   git-ignored evidence; `--resume` не дублирует оплаченные вызовы.
4. Все 20 ответов размечены по `required_facts` и rubric; каждый получил
   ровно одну строгую категорию; суммы сходятся; `factual_correct` и
   `strict correct_category` показаны отдельно; RAG `correct` требует
   coverage top-5 и валидных citations по текущему parser. Флаг
   `correct_without_required_gold_in_prompt` объяснён, а не выдан за
   «ответ без evidence».
5. `retrieval_miss` и `generation_miss` взаимоисключающие; для RAG
   приведены обе группы и их размеры; для no-RAG — `generation_miss`/`none`.
6. Отчёты агрегированы, без приватного текста, абсолютных путей и
   секретов; raw остаётся в `data/`.
7. `mvn test` и synthetic e2e зелёные без модели/сети/ключа.
8. t5 может пересчитать все числа из `results.json` + `rubric.json`
   (включая prompt evidence и citations из answer) и независимо проверить
   минимум 5 ответов по локальным исходникам.

## 13. Фактический приёмочный прогон 2026-12-01

Параметры: S1 (98 чанков), top-k=5, bge-m3, BM25+kNN+RRF (k=60, pool 50),
`deepseek-chat` (ответы фактически пришли от `deepseek-flash`),
temperature=0, max_tokens=1024, RAG_CONTEXT_CHARS=6000. Прогон:
`data/raw/experiment-live-s1-k5/` (git-ignored), rubric и агрегаты —
[reports/](../reports/).

| Блок | Результат |
|---|---|
| Retrieval | hit@1/3/5 = 6/8/9 из 10; coverage@1/3/5 = **4/8/9**; MRR 0.725 |
| Prompt evidence | **8/10**; q04 и q06: required gold не в prompt |
| Manual hit@5 | yes 10/10; `gold_gap = [q06]` |
| RAG | factual_correct 6, partial 4, incorrect 0, none 0; retrieval_miss 1, generation_miss 4, strict correct_category 5; correct_without_required_gold_in_prompt 2; citations_valid **10/10** |
| no-RAG | factual_correct 0, partial 1, incorrect 0, none 9; generation_miss 1 |
| Сравнение | delta factual_correct +6, delta strict +5; rag_only 6; no_rag_only 0; both 0; neither 4 |

Разбор ошибок:

- **q06 — retrieval_miss.** Required-чанк `55908077f9019232` не в top-5
  (диагностический top-k=6 даёт rank 6), но в top-5 rank4 и блоках 1–3
  prompt есть те же ограничения. Ручная проверка — `yes` (`gold_gap`),
  ответ фактически верный (`correct_without_required_gold_in_prompt=true`),
  однако строгая категория остаётся `retrieval_miss`: coverage@5=0.
  `top-k` не менялся после просмотра результатов.
- **q07 — generation_miss.** После исправления parser citations `[1,3]`
  валидны (citations 10/10). Но f2 не засчитан: не названы RC/A3 и
  `yyyyMMdd`; фактически 3 из 4 фактов, поэтому `partial` /
  `generation_miss` из-за неполноты фактов, а не citations. Gold S1
  расширен до `d061ec4d851d012b` + `4c904a1ec4c957a8` (ranks 1 и 3), старый
  required сохранён; `required_facts` не менялись.
- **q08, q09, q10 — generation_miss.** Facts hit частично: не названы
  `S3Exception`, delegate-имена `sftpInbound*Process` и журнал
  `transport.transport_journal` соответственно.
- **no-RAG.** q06 — `partial` (общие методологические соображения, без
  выборочного индекса); остальные девять — отказы `none`, фактов нет.

Ограничение бюджета: в RAG-prompt q04/q05/q06/q07 вошло 2/2/3/3 блока из
5 из-за `RAG_CONTEXT_CHARS=6000`. Retrieval-метрики считаются по top-5 и от
этого не зависят; `prompt_evidence@5=8/10`. У q04 required rank4 не в
prompt, но факты продублированы в rank2; у q06 required rank6 вне top5, но
факты есть в top-5 rank4. Это альтернативный поддерживающий контекст, а не
отсутствие evidence. Видео не записывалось; сценарий —
[VIDEO_SCRIPT.md](../VIDEO_SCRIPT.md).
