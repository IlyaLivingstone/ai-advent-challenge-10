# Synthetic offline fixture (Day 23)

Полностью синтетический набор для CI: нет текста приватного корпуса, индексов,
модели и секретов.

| Файл | Назначение |
|---|---|
| `chunks.jsonl` | 6 безопасных чанков в формате Day 21 (`Chunk` + derived-поля) |
| `index-meta.json` | reference-метаданные fixture-индекса: `hash-256`, `dim=256`, 6 чанков |
| `questions.synthetic.json` | 3 вопроса с gold chunk ids для offline-матрицы |

`SyntheticIndexFixture` (test scope) копирует `chunks.jsonl` во временный
каталог, строит Lucene-индекс теми же `Fields`/`Analyzers`, что Day 21, и
пишет `index-meta.json` с реальным SHA-256. Векторы считает
`HashingEmbedder(256)` — детерминированная заглушка, не семантическая модель.

`index-meta.json` в этом каталоге — справочный (для чтения схемы); тестовый
builder пишет собственные метаданные с фактическим SHA-256 и нужной
`strategy`/`normalize`. Приёмочный эксперимент Day 23 выполняется на реальных
индексах S1/S2 и bge-m3; fixture используется только в `mvn test`.
