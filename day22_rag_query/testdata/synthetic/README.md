# Synthetic offline fixture (Day 22)

Этот каталог — полностью синтетический набор для CI. В нём **нет** текста
приватного корпуса, индексов, модели и секретов.

| Файл | Назначение |
|---|---|
| `chunks.jsonl` | 6 безопасных чанков в формате Day 21 (`Chunk` + derived-поля) |
| `index-meta.json` | метаданные fixture-индекса: `hash-256`, `dim=256`, 6 чанков |
| `questions.synthetic.json` | 3 вопроса с `required_facts` и gold chunk ids |
| `llm/responses.jsonl` | детерминированные ответы `FakeLlmClient` для обоих режимов |
| `rubric.json` | ожидаемые retrieval/answer вердикты и агрегаты |

## Как используется

1. `SyntheticIndexFixture` (test scope) копирует `chunks.jsonl` и
   `index-meta.json` во временный каталог и строит Lucene-индекс теми же
   `Fields`/`Analyzers`, что и Day 21, с векторами `HashingEmbedder(256)`.
2. `HybridRetriever` открывает этот индекс с `--embedder hash-256`.
3. `FakeLlmClient` читает `llm/responses.jsonl` по паре
   `(question_id, mode)`; сети нет.
4. `SyntheticEndToEndTest` сверяет фактические вердикты с `rubric.json`:
   `s01` → `correct`, `s02` → `generation_miss`, `s03` → `none`.

`hash-256` — детерминированная заглушка, а не семантическая модель. Она
годится только для offline-проверок; приёмочный эксперимент выполняется на
`bge-m3` и реальном индексе Day 21.

## Почему в fixture есть «плохие» ответы

`rubric.json` намеренно содержит:

- `s02`: evidence найден, но fake-ответ противоречит факту (`top-3` вместо
  `top-5`) → `generation_miss`;
- `s03`: пустой ответ при найденном evidence → `none` (приоритет `none` над
  `generation_miss`, см. `docs/EVALUATION.md`);
- `no-rag`: отказ «Не знаю» → `none`, а не `generation_miss`.

Так offline-тест проверяет не только happy path, но и взаимоисключающую
классификацию ошибок.
