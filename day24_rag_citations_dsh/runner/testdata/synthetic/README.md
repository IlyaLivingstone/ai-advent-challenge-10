# Synthetic offline fixture (Day 24)

Полностью синтетический набор для CI: нет текста приватного корпуса, индексов,
модели, LLM и секретов.

| Файл | Назначение |
|---|---|
| `chunks.jsonl` | 8 безопасных чанков в формате Day 21 (`Chunk` + derived-поля) |
| `index-meta.json` | reference-метаданные fixture-индекса: `hash-256`, `dim=256`, 8 чанков |

`SyntheticIndexFixture` (test scope) копирует `chunks.jsonl` во временный
каталог, строит Lucene-индекс теми же `Fields`/`Analyzers`, что Day 21, и
пишет `index-meta.json` с реальным SHA-256. Векторы считает
`HashingEmbedder(256)` — детерминированная заглушка, не семантическая модель.

Fixture содержит exact-text кейсы для `/context`:

- NFC (`café`, `naïve`) и CRLF-текст как исходный текст чанка;
- внутренние пробелы, регистр и пунктуация, которые retrieval не нормализует;
- несколько чанков и source/chunk provenance в ответе `/context`.

Тесты `/context` проверяют exact text, стабильный порядок hits и
weak/strong/empty context evidence по max vector similarity.

Literal verification structured answer выполняется Host-side (контракт §9) на
этих же точных текстах.

`index-meta.json` в этом каталоге — справочный (для чтения схемы); тестовый
builder пишет собственные метаданные с фактическим SHA-256. Приёмочный
эксперимент Day 24 выполняется на реальных индексах S1/S2 и bge-m3; fixture
используется только в `mvn test`.
