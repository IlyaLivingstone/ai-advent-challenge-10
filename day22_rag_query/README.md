# День 22. Первый RAG-запрос: retrieval → prompt → LLM, с RAG и без RAG

Самодостаточный Java 21/Maven-проект поверх готовых Lucene-индексов Дня 21:
для каждого из 10 контрольных вопросов выполняется гибридный retrieval
(BM25 + kNN bge-m3 + RRF), затем **одна и та же модель** отвечает дважды —
с найденным контекстом (`rag`) и без него (`no-rag`). Ответы размечаются по
`required_facts`, ошибки делятся на взаимоисключающие `retrieval_miss` /
`generation_miss` / `none` / `correct`.

Проект не зависит от `day21-document-indexing` через Maven: индекс Дня 21 —
runtime-вход через `--index`/`RAG_INDEX_DIR`, модель — через
`EMBEDDING_MODEL_PATH`. Нет donor JAR, `indexer.jar`, `SUFLER_HOME` и
`java -jar`; только `mvn test` и `mvn exec:java`. Происхождение скопированных
классов — [NOTICE.md](NOTICE.md), архитектура и API — [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md),
оценочный контракт — [docs/EVALUATION.md](docs/EVALUATION.md).

## Быстрый старт

```bash
cd day22_rag_query

# CI: без модели, сети и ключа; 3 synthetic вопроса × 2 режима
./run.sh --offline

# Реальный прогон: 10 вопросов × 2 режима на S1 + bge-m3 + DeepSeek
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"
# DEEPSEEK_API_KEY — только в env; в файлы/логи/отчёты не попадает
./run.sh --live --resume

# только retrieval по 10 gold-вопросам (без LLM и без ключа)
mvn -q exec:java -Dexec.args="eval --questions questions.json \
  --index s1 --index-key s1 --top-k 5 --retrieval-only \
  --out-dir data/raw/retrieval-live-s1-k5"
```

`run.sh --offline` выполняет `mvn test` → synthetic fixture `hash-256` +
fake LLM → `report`; `--live` — `mvn test` → проверку `questions.json` и
gold S1 → live `eval` 10×2 с `--resume` → `report`. Подробнее — [run.sh](run.sh).

## Быстрый просмотр результата

`report` после агрегатов по умолчанию печатает в stdout компактные карточки
и ИТОГО, а те же карточки пишет в локальный git-ignored `reports/review.md`
(полные ответы, не коммитится). `--no-cards` отключает оба вывода,
`--cards-out FILE` меняет путь.

```text
ВОПРОС: <текст вопроса>
ОЖИДАНИЕ: <краткий expected_answer из questions.json>
В КАКОМ ДОКУМЕНТЕ ФАКТИЧЕСКИ: <answer_documents, relative path+locator>
ОТВЕТ БЕЗ RAG: <полный ответ no-rag из raw evidence>
ОТВЕТ С RAG: <полный ответ rag>
ОЦЕНКА (верно/неверно): RAG — верно|неверно; без RAG — верно|неверно
ПОПАЛ НУЖНЫЙ ЧАНК В ВЫДАЧУ (да/нет): да|нет

ИТОГО:
    ВОПРОСОВ: 10
    ОТВЕТИЛ ВЕРНО С RAG: 6/10
    ОТВЕТИЛ ВЕРНО БЕЗ RAG: 0/10
    НЕ НАШЁЛСЯ ЧАНК: 1
    НЕ НАШЛИ НУЖНЫЙ КУСОК: 1
    НАШЛИ, НО ОТВЕТИЛИ НЕ ВЕРНО: 4
```

Семантика: «верно» — только `correctness=correct`; `partial`/`incorrect`/
`none` дают «неверно» (в `results.json`/`manual_review.md` partial остаётся).
«Попал нужный чанк» — все required gold реально покрыты top-k
(`coverage@5=1`), а не prompt evidence. `НЕ НАШЁЛСЯ ЧАНК` = `НЕ НАШЛИ
НУЖНЫЙ КУСОК` = RAG `retrieval_miss`: обе подписи печатаются с одним числом.
`НАШЛИ, НО ОТВЕТИЛИ НЕ ВЕРНО` = RAG `generation_miss`; no-RAG correctness
берётся из rubric и в эти группы не примешивается. q06 при `correct` +
`retrieval_miss` печатается как «RAG — верно», «попал — нет» и не входит в
`generation_miss`. Числа считаются из актуальных evidence/rubric и не
хардкодятся.

## Фактический прогон 2026-12-01

Параметры зафиксированы до прогона: S1 (structure-aware, 98 чанков,
bge-m3 1024), `top-k=5`, BM25 + kNN + RRF (`k=60`, pool 50),
`deepseek-chat` (провайдер фактически вернул `deepseek-flash`),
`temperature=0`, `max_tokens=1024`, `RAG_CONTEXT_CHARS=6000`.
10 вопросов × 2 режима = 20 ответов, ошибок API — 0. Evidence:
`data/raw/experiment-live-s1-k5/` (git-ignored).

| Метрика | Значение |
|---|---|
| hit@1 / hit@3 / hit@5 | **6/10 / 8/10 / 9/10** |
| coverage@1 / @3 / @5 | **4/10 / 8/10 / 9/10** |
| MRR | **0.725** |
| Ручное попадание в top-5 | yes 10/10; `gold_gap = [q06]` |
| RAG: factual_correct / partial / incorrect / none | **6 / 4 / 0 / 0** |
| RAG: retrieval_miss / generation_miss / strict correct_category | **1 / 4 / 5** |
| RAG: correct_without_required_gold_in_prompt / citations_valid | **2** / **10 из 10** |
| no-RAG: correct / partial / incorrect / none | **0 / 1 / 0 / 9** |
| delta factual_correct (RAG − no-RAG), rag_only | **+6**, 6 |

Вывод по этому прогону: RAG даёт +6 фактически верных ответов из 10
(`factual_correct`); после строгого правила «correct только при полном
coverage top-5 gold и валидных citations» `strict correct_category` остаётся
5/10. Разница — q06: ответ фактически верен, но required-чанк вне top-5.
Флаг `correct_without_required_gold_in_prompt=2` (q04, q06) означает, что не
все required gold попали в prompt; это не «ответ без evidence» — у q04 факты
продублированы в rank2, у q06 — в top-5 rank4. no-RAG не отвечает ни на один
приватный вопрос (9 отказов `none`) и один раз даёт общий `partial` (q06).
n=10, поэтому это абсолютные числа, а не статистически значимый эффект.

### Разбор ошибок RAG

| Вопрос | Вердикт | Причина |
|---|---|---|
| q01–q05 | correct | формула/пороги, модуль и Kafka-топики, порты, метод PDF, результаты PDF — всё названо верно, citations валидны. У q04 required rank4 не вошёл в prompt из-за лимита, но факты продублированы в rank2 (флаг `correct_without_required_gold_in_prompt`) |
| q06 | **retrieval_miss** | required-чанк `55908077f9019232` не в top-5 (диагностический `top-k=6` → rank 6), но в top-5 rank4 и в prompt-блоках 1–3 есть те же ограничения: `manual_hit=yes`, `gold_gap`, ответ фактически верный (`correct_without_required_gold_in_prompt=true`). Строгая категория не меняется: coverage@5=0 |
| q07 | generation_miss | после исправления parser citations `[1,3]` валидны (10/10), но f2 не засчитан: не названы RC/A3 и `yyyyMMdd`; `partial` из-за неполноты фактов, а не citations |
| q08 | generation_miss | обе перегрузки и `readAllBytes`/`fromInputStream` верны, не названа `S3Exception` |
| q09 | generation_miss | путь и условия шлюза верны, не названы delegate-имена `sftpInbound*Process` |
| q10 | generation_miss | маска, S3-префикс, Kafka-топик и out-of-scope верны, не назван журнал `transport.transport_journal` |

`retrieval_miss` и `generation_miss` взаимоисключающие: если required-чанк
не найден, это retrieval_miss независимо от того, угадала ли модель; если
все required-чанки в top-5, но ответ неполный — generation_miss.

### Ограничения прогона

- **n=10, один корпус/домен.** Вопросы подобраны так, чтобы ответ был в
  S1-чанках, — это selection bias в пользу RAG; выводы не обобщаются.
- **Один top-k=5, одна модель, temperature=0, одни max_tokens/context.**
  `top-k` зафиксирован до live-прогона и не подгонялся под gold.
- **Контекстный бюджет и prompt evidence.** В prompt q04/q05/q06/q07 вошло
  2/2/3/3 блока из 5 из-за `RAG_CONTEXT_CHARS=6000` (блоки не обрезаются,
  лишние отбрасываются). `prompt_evidence@5=8/10`: у q04 required rank4 и у
  q06 required rank6 не попали в prompt; при этом факты q04 дублируются в
  rank2, а q06 — в top-5 rank4, поэтому это не отсутствие evidence.
  Retrieval-метрики считаются по top-5, на генерацию бюджет влияет; см.
  [reports/summary.md](reports/summary.md).
- **q07 gold исправлен после t5.** S1 required теперь `d061ec4d851d012b` +
  `4c904a1ec4c957a8` (ranks 1 и 3); исходный required сохранён, `required_facts`
  не менялись. Поэтому coverage@1=4/10 (q07 требует два чанка), coverage@3=8/10,
  coverage@5=9/10, MRR не изменился (0.725): hit@5/MRR не подгонялись.
- **q06 — gold-gap.** Ручная проверка показала: evidence есть в соседнем
  top-5 чанке, но required-id — rank 6. Это ограничение gold по locator'у,
  а не повод менять вопрос или top-k после результата; строгая категория
  остаётся `retrieval_miss`.
- **no-RAG может знать публичные факты** из pretraining; здесь он всё равно
  отказался на всех 10, но на другом корпусе это не гарантировано.
- **Ответы провайдера фактически пришли от `deepseek-flash`** при
  параметре `deepseek-chat`; фактические имена моделей записаны в
  `reports/results.json` (`response_models`).
- **Видеодемонстрация:** [demo22.mp4](demo22.mp4) (3 мин 13 с); сценарий —
  [VIDEO_SCRIPT.md](VIDEO_SCRIPT.md).
- **Ручной rubric субъективен.** Вердикты поставлены по локальным исходникам
  и `required_facts`; LLM-as-judge не использовался как вердикт. Полные
  rationale — [reports/manual_review.md](reports/manual_review.md).
- **S1 покрывает 76.5% символов корпуса;** вопросы проверены по исходникам и
  S1-чанкам. S2 не выбран: coverage@5=7/10 из-за размазанных окон.

## Что реализовано

| Блок | Реализация |
|---|---|
| Индекс | готовый Lucene 10.1.0 Дня 21, S1 по умолчанию; проверка `index-meta.json`, `chunks.jsonl` (SHA-256), dim и наличия векторов |
| Retrieval | BM25 по `Fields.QUERY_FIELDS`/`QUERY_BOOSTS` + `KnnFloatVectorQuery` по bge-m3 + RRF k=60; детерминированный tie-break; `top-k` 1..20, candidate pool |
| Prompt | `PromptBuilder`: no-RAG — только вопрос; RAG — нумерованные блоки `[n] file/section/chunk_id/lines` + текст; лимит 6000 символов целыми блоками |
| LLM | OpenAI-совместимый DeepSeek (`/chat/completions`), JDK `HttpClient` + Jackson; retry только 429/5xx/IO; ключ только из env |
| Режимы | `rag` и `no-rag` одной моделью/температурой/top-k; `no-rag` не требует индекса и эмбеддера |
| Эксперимент | `eval`: один retrieval на вопрос, `--resume` по успешным парам qid+mode, ошибки API сохраняются как `error`, без mock-подмены |
| Оценка | hit@1/3/5, coverage@1/3/5, MRR, manual_hit, prompt evidence, `required_facts`, factual vs strict категории, citations по текущему parser |
| Отчёты | `report`: `results.json`, `summary.md`, `manual_review.md` — детерминированы, без приватного текста и абсолютных путей; отдельно `QuestionCardsRenderer` печатает карточки/ИТОГО и пишет git-ignored `review.md` с полными ответами |
| Offline | `run.sh --offline` + `SyntheticEndToEndTest`: fixture-индекс hash-256 и fake LLM, 3 вопроса × 2 режима |
| Тесты | **131** JUnit, 0 failures/errors, 1 skipped (ONNX без модели); с `EMBEDDING_MODEL_PATH` — те же 131, 0 skipped |

Команды и API: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (§4, §6).
Оценка и разбор ошибок: [docs/EVALUATION.md](docs/EVALUATION.md).
Машинные результаты: [reports/results.json](reports/results.json);
агрегаты: [reports/summary.md](reports/summary.md); ручная проверка:
[reports/manual_review.md](reports/manual_review.md); rubric:
[reports/rubric.json](reports/rubric.json).

## Проверка

```bash
cd day22_rag_query
mvn -q test                                  # 131 тест, без модели/сети
./run.sh --offline                           # synthetic end-to-end + report
bash -n run.sh
tools/validate_questions.sh --questions questions.json --expect 10 \
  --chunks data/index-s1/chunks.jsonl --index-key s1
git check-ignore data/ reports/raw/ reports/review.md models/ .env
```

## Приватность

В Git попадают только исходники, `pom.xml`, тесты, synthetic fixture,
`questions.json`, docs и агрегированные отчёты без текста. Не коммитятся:
корпус, индексы (`data/`), модель (`models/`, `*.onnx`), raw prompts/answers
(`data/raw/`, `reports/raw/`), `reports/review.md` (полные ответы для
локального экрана), `.env*` и ключи. `run.sh` проверяет `git check-ignore`;
`report` отказывается писать коммитируемый отчёт с `sk-…`, `/Users/…` или
`Authorization: Bearer` (review.md — отдельный локальный файл и этой
проверке не подвергается).
