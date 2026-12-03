# Day 23 — сравнение retrieval-вариантов и chunking-стратегий

**Дата:** 2026-12-03 · **Проект:** `day23_rag_rerank_dsh` · **Статус:** retrieval-only, live LLM не вызывался.

## Что измерялось

Матрица **10 контрольных вопросов (q01–q10) × 3 retrieval-варианта × 2 индекса = 60 элементов**.
Каждый элемент — отдельный retrieval-запрос; ответы модели не генерировались и не оценивались.
Gold-набор фиксирован (`runner/questions.json`), required-gold берётся отдельно для S1 и S2.

| Параметр | Значение |
|---|---|
| Индексы | S1 — structured (98 чанков), S2 — fixed (99 чанков) |
| Варианты | V1 `vector`, V2 `vector-filter-rerank`, V3 `hybrid-bm25` |
| candidatePool / preTopK / postTopK | 50 / 10 / 5 |
| similarityThreshold | 0.35 (к `vector_similarity = 2·cosine − 1`) |
| RRF k | 60 |
| Модель эмбеддингов | bge-m3 (1024, L2); live LLM не использовался |
| Ошибки | 0 из 60 элементов |

V4 `vector-rewrite` в реальную матрицу не включался: live rewrite требует `RERANK_ALLOW_LIVE_LLM=1`
и отдельного разрешения капитана. V4 проверен только offline-заглушкой (см. «Offline-проверка»).

## Агрегаты variant × index

| Вариант | Индекс | hit@1 | hit@3 | hit@5 | hit@postK | cov@1 | cov@3 | cov@5 | cov@postK | MRR | noise | noise ratio | filtered out | errors |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| V1 vector | S1 (structured) | 8 | 9 | 10 | 10 | 6 | 8 | 10 | 10 | 0.87 | 38 | 0.76 | 0 | 0 |
| V1 vector | S2 (fixed) | 8 | 10 | 10 | 10 | 2 | 7 | 7 | 7 | 0.883 | 32 | 0.64 | 0 | 0 |
| V2 filter+rerank | S1 (structured) | 6 | 8 | 9 | 9 | 4 | 8 | 9 | 9 | 0.72 | 39 | 0.78 | 0 | 0 |
| V2 filter+rerank | S2 (fixed) | 5 | 8 | 10 | 10 | 2 | 5 | 6 | 6 | 0.695 | 33 | 0.66 | 0 | 0 |
| V3 hybrid BM25 (RRF) | S1 (structured) | 6 | 8 | 9 | 9 | 4 | 8 | 9 | 9 | 0.725 | 39 | 0.78 | 0 | 0 |
| V3 hybrid BM25 (RRF) | S2 (fixed) | 8 | 9 | 10 | 10 | 3 | 4 | 6 | 6 | 0.875 | 34 | 0.68 | 0 | 0 |

`hit@postK` и `coverage@postK` при `postTopK=5` численно совпадают с `hit@5`/`coverage@5`.
`coverage` — все required-чанки попали в top-K; `noise` — чанки вне полного per-index gold `chunk_ids`;
`noise ratio` — средняя доля мусора в выдаче; MRR — среднее `1/firstRequiredRank` (0 при промахе).

## S1 vs S2

Победитель по контракту §8.3 (лексикографически: hit@postK → coverage@postK → MRR → меньше noise → меньше errors):

- **V1 vector — S1**: hit@postK 10 vs 10, coverage 10 vs 7 → S1.
- **V2 filter+rerank — S2**: hit@postK 9 vs 10 → S2.
- **V3 hybrid BM25 — S2**: hit@postK 9 vs 10 → S2.
- **Итог: S2 (fixed) побеждает в 2 вариантах из 3.**

Суммы по трём вариантам:

| Метрика | S1 structured | S2 fixed |
|---|---:|---:|
| hit@postK (из 30) | 28 | 30 |
| coverage@postK (из 30) | 28 | 19 |
| MRR sum | 23.15 | 24.533 |
| noise count total | 116 | 99 |

**Интерпретация.** S2 выигрывает по попаданию хотя бы одного required-чанка (30/30 против 28/30)
и по MRR, но заметно проигрывает по coverage — полный набор required-чанков оказался в top-5
только в 19/30 случаев против 28/30 у S1. Причина — fixed-нарезка S2 чаще разносит обязательные
факты по нескольким чанкам, поэтому один и тот же ответ «находится», но контекст реже содержит
все обязательные фрагменты. Итоговый вывод зависит от целевой метрики: для «хотя бы один
релевантный чанк» лучше S2, для полноты контекста — S1.

## Сравнение вариантов

- **V1 vector** — лучший по hit и coverage на обоих индексах (S1: 10/10 и 10/10; S2: 10/10 и 7/10),
  MRR S1 0.870 / S2 0.883.
- **V2 filter+rerank** при threshold 0.35 не отфильтровал ни одного кандидата
  (`filtered_out_total = 0` на всех 20 элементах; минимальная similarity в top-5 — 0.382).
  То есть на этой матрице V2 отличается от V1 только переупорядочиванием heuristic rerank;
  на S1 он теряет q04 (hit@postK 9 vs 10), на S2 — не теряет, но coverage падает до 6/10.
- **V3 hybrid BM25+RRF** на S1 теряет q06 (hit@postK 9 vs 10); на S2 hit@postK 10/10,
  но coverage 6/10 и MRR 0.875 — ниже V1 (0.883). Явного выигрыша от BM25 на этой выборке нет.
- Шум: S2 даёт меньше мусорных чанков (99 против 116 суммарно) и меньшую среднюю долю мусора
  (0.64–0.68 против 0.76–0.78), что согласуется с более мелкими fixed-чанками.

## Детализация по вопросам

### V1 vector

| Вопрос | S1 hit@postK | S1 first required rank | S1 noise | S1 MRR | S2 hit@postK | S2 first required rank | S2 noise | S2 MRR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| q01 | ✓ | 1 | 4 | 1 | ✓ | 1 | 3 | 1 |
| q02 | ✓ | 1 | 4 | 1 | ✓ | 1 | 4 | 1 |
| q03 | ✓ | 1 | 4 | 1 | ✓ | 3 | 4 | 0.333 |
| q04 | ✓ | 1 | 4 | 1 | ✓ | 1 | 3 | 1 |
| q05 | ✓ | 2 | 4 | 0.5 | ✓ | 2 | 4 | 0.5 |
| q06 | ✓ | 5 | 4 | 0.2 | ✓ | 1 | 4 | 1 |
| q07 | ✓ | 1 | 3 | 1 | ✓ | 1 | 3 | 1 |
| q08 | ✓ | 1 | 3 | 1 | ✓ | 1 | 2 | 1 |
| q09 | ✓ | 1 | 4 | 1 | ✓ | 1 | 2 | 1 |
| q10 | ✓ | 1 | 4 | 1 | ✓ | 1 | 3 | 1 |

### V2 filter+rerank

| Вопрос | S1 hit@postK | S1 first required rank | S1 noise | S1 MRR | S2 hit@postK | S2 first required rank | S2 noise | S2 MRR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| q01 | ✓ | 1 | 4 | 1 | ✓ | 1 | 3 | 1 |
| q02 | ✓ | 2 | 4 | 0.5 | ✓ | 1 | 4 | 1 |
| q03 | ✓ | 1 | 4 | 1 | ✓ | 2 | 4 | 0.5 |
| q04 | ✗ | — | 5 | 0 | ✓ | 5 | 4 | 0.2 |
| q05 | ✓ | 2 | 4 | 0.5 | ✓ | 2 | 4 | 0.5 |
| q06 | ✓ | 5 | 4 | 0.2 | ✓ | 1 | 4 | 1 |
| q07 | ✓ | 1 | 3 | 1 | ✓ | 4 | 3 | 0.25 |
| q08 | ✓ | 1 | 3 | 1 | ✓ | 2 | 2 | 0.5 |
| q09 | ✓ | 1 | 4 | 1 | ✓ | 1 | 2 | 1 |
| q10 | ✓ | 1 | 4 | 1 | ✓ | 1 | 3 | 1 |

### V3 hybrid BM25 (RRF)

| Вопрос | S1 hit@postK | S1 first required rank | S1 noise | S1 MRR | S2 hit@postK | S2 first required rank | S2 noise | S2 MRR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| q01 | ✓ | 1 | 4 | 1 | ✓ | 1 | 3 | 1 |
| q02 | ✓ | 1 | 4 | 1 | ✓ | 1 | 4 | 1 |
| q03 | ✓ | 2 | 4 | 0.5 | ✓ | 1 | 4 | 1 |
| q04 | ✓ | 4 | 4 | 0.25 | ✓ | 4 | 4 | 0.25 |
| q05 | ✓ | 2 | 4 | 0.5 | ✓ | 1 | 4 | 1 |
| q06 | ✗ | — | 5 | 0 | ✓ | 1 | 4 | 1 |
| q07 | ✓ | 1 | 3 | 1 | ✓ | 1 | 4 | 1 |
| q08 | ✓ | 1 | 3 | 1 | ✓ | 2 | 3 | 0.5 |
| q09 | ✓ | 1 | 4 | 1 | ✓ | 1 | 1 | 1 |
| q10 | ✓ | 1 | 4 | 1 | ✓ | 1 | 3 | 1 |


## Offline-проверка (synthetic, без модели и сети)

Synthetic fixture (`runner/testdata/synthetic`, hash-256, 3 вопроса, 1 индекс):
12 элементов (3 × 4 варианта), 4 агрегата, 0 ошибок.

- V4 `vector-rewrite` со stub-`rewritten_queries`: все элементы evaluated,
  `query_hash` отличается от V1 для s01/s02/s03 — переданный rewrite действительно используется.
- V4 без `rewritten_queries`: элемент `status=error`, `error_code=rewrite_missing`,
  агрегат `planned=1, evaluated=0, errors=1` — тихого fallback нет.
- Synthetic-числа не предназначены для сравнения качества: hash-embedder и 6 чанков
  проверяют механику, а не retrieval-качество.

## Ограничения

- 10 вопросов — малая выборка; разница в один вопрос = 10 п.п., статистическая значимость не заявляется.
- Один корпус и две стратегии нарезки Day 21; выводы не обобщаются на другие корпуса.
- Live query rewrite / LLM не проверялся (нет разрешения капитана); V4 в реальной матрице отсутствует.
- Браузерный клик-тест панели не автоматизирован: проверены HTTP-загрузка bundle и все API-вызовы панели.
- Один прогон на фиксированных параметрах; зависимость от threshold/candidatePool не исследовалась.

## Воспроизведение

```bash
cd day23_rag_rerank_dsh
npm test && npm run check
(cd runner && mvn -o test)

export RERANK_INDEX_DIR_S1="../day21_document_indexing/data/index-s1"
export RERANK_INDEX_DIR_S2="../day21_document_indexing/data/index-s2"
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"
./scripts/bootstrap.sh
PORT=3084 ./scripts/dev.sh
# панель: Rerank Lab → Запустить; либо POST /rerank-lab/api/run
```

Сырые факты проверки — `docs/verification.md`; машинно-читаемые результаты — `reports/day23-results.json`.
