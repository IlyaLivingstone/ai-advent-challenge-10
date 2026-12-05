# Synthetic offline fixture (Day 25)

Полностью синтетический набор для CI: нет текста приватного корпуса, индексов,
модели, LLM и секретов.

| Файл | Назначение |
|---|---|
| `chunks.jsonl` | 8 безопасных чанков в формате Day 21 (`Chunk` + derived-поля) |
| `comparison-chunks.jsonl` | 8 синтетических чанков для тестов raw/restored comparison |
| `index-meta.json` | reference-метаданные fixture-индекса: `hash-256`, `dim=256`, 8 чанков |

`SyntheticIndexFixture` (test scope) копирует выбранный `*.jsonl` во временный
каталог, строит Lucene-индекс теми же `Fields`/`Analyzers`, что Day 21, и
пишет `index-meta.json` с реальным SHA-256. Векторы считает
`HashingEmbedder(256)` — детерминированная заглушка, не семантическая модель.

`FixtureIndexBuilder` (main scope) умеет собрать такой же временный индекс из
каталога fixture для диагностического `serve/search --allow-fixture-index
--embedder hash-256`; репозиторий при этом не пишется (системный temp).

Тесты проверяют:

- `/health` без token, `/search` и `/compare` без текста чанков;
- `/context` с точным текстом, `context_similarity = max(vector_similarity)`;
- `/compare`: raw miss → restored hit, both hit, no hit, empty required → null,
  порядок/дедупликацию и hit/coverage/MRR;
- `vector_similarity = 2 * vector_score - 1`, 401/405/413, `normalize != l2` → 409.

`index-meta.json` в этом каталоге — справочный (для чтения схемы); тестовый
builder и `FixtureIndexBuilder` пишут собственные метаданные с фактическим
SHA-256. Приёмочный эксперимент Day 25 выполняется на реальных индексах S1/S2 и
bge-m3; fixture используется только в `mvn test` и offline smoke.
