# Сценарий видео Дня 21 (5–8 минут)

Статус: **видео не записано**. Это сценарий записи, а не ссылка на готовый ролик.
Публичная ссылка появится в README только после реальной записи и загрузки; фиктивных
ссылок и «демо»-файлов в репозитории нет.

Формат: запись экрана + голос, один непрерывный прогон терминала. Допустимы ускорение
и паузы, но не монтаж «с нуля»: все числа на экране должны быть получены в кадре.

## Правила приватности в кадре

- Корпус собран из приватных локальных репозиториев. **Не открывать**
  `corpus-java/raw/**`, `corpus-java/rc-robot/**`, `data/*-chunks.jsonl`,
  `comparison/examples/**` и не прокручивать исходный код в редакторе.
- Показывать только агрегаты: `corpus-java/manifest.json` (без путей к приватным
  исходникам), `index-meta.json`, `vectors-diagnostics.json`,
  `comparison/report.md`, `comparison/violations_audit.csv` (в CSV нет текста
  исходников).
- Если нужно показать чанк — показывать только `chunk_id`, `path`, `lines`,
  `chars`, `source`, `title`, `section`; сам `text` не раскрывать.
- Не показывать `.env`, ключи, URL с токенами, `EMBEDDING_MODEL_PATH` целиком и
  вывод `env`.

## Подготовка (до записи, не в кадре)

```bash
cd "$HOME/project/AI Advent Challenge/day21_document_indexing"
export RC_ROBOT_TRANSPORT_ROOT="$HOME/project/A3Lab/rc-robot/rc-robot-transport-srv"
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"
./run.sh --clean          # холодный прогон, чтобы в кадре были реальные тайминги
```

Терминал: крупный шрифт, окно уже 120 колонок; браузер с README не нужен.

## 0:00–0:30. Задача и рамка

На экране: `pwd`, `ls -1`, `sed -n '1,40p' README.md`.

Говорим:
- день 21: один корпус, две стратегии нарезки, два независимых индекса;
- это самодостаточный Java 21/Maven-проект: donor JAR, `indexer.jar`,
  `sufler.jar` и `SUFLER_HOME` не используются;
- S1 — structure-aware (Markdown/Java AST/BPMN), S2 — fixed-size 1000 code
  points, overlap 200, выравнивание по `\n`;
- обе версии — одна модель bge-m3, dim 1024, `maxTokens=512`, `batch=8`;
- корпус приватный: в Git только агрегаты, исходники и чанки — git-ignored.

## 0:30–1:30. Корпус и манифест

```bash
grep -E '"(documents|chars|pages|pages_equivalent)"' corpus-java/manifest.json
grep -A 6 '"by_source_type"' corpus-java/manifest.json
grep -A 8 '"sources"' corpus-java/manifest.json
```

Что должно быть видно: 10 документов, 73 938 символов, 9 страниц PDF,
41.08 стр. экв. при 1800 симв./стр., 4 типа источников
(`readme/article/pdf/code`), commit SHA транспорта `53c49eab…`, у docs —
`null` (не git). PDF: Zenodo DOI, CC-BY-4.0, raw SHA-256.

Не показывать: таблицу документов с путями приватных исходников (прокрутить мимо).

## 1:30–2:30. S1: structure-aware

```bash
mvn -q exec:java -Dexec.args="chunk-structured \
  --manifest corpus-java/manifest.json --out data/s1-raw.jsonl"
mvn -q exec:java -Dexec.args="add-meta --strategy s1 \
  --in data/s1-raw.jsonl --out data/s1-chunks.jsonl \
  --manifest corpus-java/manifest.json"
mvn -q exec:java -Dexec.args="validate data/s1-chunks.jsonl \
  --manifest corpus-java/manifest.json --config config/corpus.json \
  --same-files data/s2-chunks.jsonl"
```

Показать: `files=10 chunks=98 synthetic=7`, `exact=91`, `unique_ids=98`,
`files=10/10`, `[ok] all checks passed`.
Пояснить: 7 synthetic-сводок (class/interface/process) помечены и исключены из
offset-метрик; Java AST построен штатным JDK compiler API, без JavaParser.

## 2:30–3:15. S2: fixed-size

```bash
mvn -q exec:java -Dexec.args="chunk-fixed --config config/fixed.json \
  --manifest corpus-java/manifest.json --out data/s2-raw.jsonl"
mvn -q exec:java -Dexec.args="add-meta --strategy s2 \
  --in data/s2-raw.jsonl --out data/s2-chunks.jsonl \
  --manifest corpus-java/manifest.json"
mvn -q exec:java -Dexec.args="validate data/s2-chunks.jsonl \
  --manifest corpus-java/manifest.json --config config/corpus.json \
  --same-files data/s1-chunks.jsonl"
```

Показать: `documents=10 chunks=99 window=1000 overlap=200 align=newline`,
`chars utf-16: ... max=999`, `exact=99 synthetic=0`, `files=10/10` и `[ok]`.
Подчеркнуть: S1 и S2 покрывают один и тот же набор из 10 файлов (`--same-files`).

## 3:15–4:45. Два Lucene-индекса и метаданные

```bash
mvn -q exec:java -Dexec.args="index \
  --chunks data/s1-chunks.jsonl --index data/index-s1 --max-tokens 512 --batch 8"
mvn -q exec:java -Dexec.args="index \
  --chunks data/s2-chunks.jsonl --index data/index-s2 --max-tokens 512 --batch 8"
cat data/index-s1/index-meta.json
cat data/index-s2/index-meta.json
```

Показать в обоих meta: `chunks=98/99`, `indexedDocuments=98/99`, `dim=1024`,
`embedder=bge-m3`, `maxTokens=512`, `batchSize=8`, `pooling=cls`,
`normalize=l2`, `embeddingContext=path+symbol+fqn+title+section-v1`,
`durationMs`.

Пояснить: модель одна и та же, флаги одинаковые, отличаются только
`--chunks/--index`; путь к модели приходит из `EMBEDDING_MODEL_PATH`, а не из
кода. Повторный `index` берёт векторы из `vectors.bin`
(`embedded=0, fromCache=chunks`), поэтому warm-прогон занимает секунды, а не
минуты.

## 4:45–5:30. JSON-экспорт и независимая проверка

```bash
mvn -q exec:java -Dexec.args="export-vectors \
  --index data/index-s1 --chunks data/s1-chunks.jsonl --strict"
mvn -q exec:java -Dexec.args="export-vectors \
  --index data/index-s2 --chunks data/s2-chunks.jsonl --strict"
mvn -q exec:java -Dexec.args="verify-index \
  --index data/index-s1 --chunks data/s1-chunks.jsonl --require-export \
  --report data/index-s1/verify-report.json"
mvn -q exec:java -Dexec.args="verify-index \
  --index data/index-s2 --chunks data/s2-chunks.jsonl --require-export \
  --report data/index-s2/verify-report.json"
```

Показать: `records=98/99, dim=1024`, SHA-256 `vectors.jsonl`
(`b001e6c9…` / `721b713c…`), `[verify] ok` и 38 проверок: meta, копия
`chunks.jsonl`, stored-поля каждого документа, `cache.vectorsMatchLucene`,
`export.vectorsJsonl`, `matchAll`, BM25 `TermQuery`, kNN `topScore=1.0`,
`lucene.integrity`. Пояснить: verify заново открывает Lucene и не использует
`sufler info`.

## 5:30–6:40. Сравнение и ручной аудит

```bash
mvn -q exec:java -Dexec.args="compare \
  --s1 data/s1-chunks.jsonl --s2 data/s2-chunks.jsonl --corpus corpus-java \
  --index-s1 data/index-s1 --index-s2 data/index-s2 --out comparison --strict"
sed -n '1,120p' comparison/report.md
sed -n '1,50p' comparison/manual_audit.md
```

Показать таблицы: S1 98 чанков, p95 2663 CP, coverage 76.5%, 0 разрывов;
S2 99 чанков, p95 995 CP, coverage 99.99%, overlap 19.4%, sentence 55/80,
java_method 60/82, table 4/26, list 13/80, context-loss text 87.1% /
effective 85.9%; cosine mean S1 0.884 / S2 0.925. Показать итог ручной
проверки: 20 из 132 случаев, 15 истинных разрывов, 5 ложных срабатываний.

## 6:40–7:30. Воспроизведение одной командой

```bash
./run.sh --clean
```

Показать итоговый `[run] OK`, строки `[verify] ok`, `index-s1/index-s2` meta и
`[run] finished`. Затем:

```bash
find data comparison -maxdepth 2 -type f | sort | sed -n '1,40p'
mvn -q -DskipTests package
ls -l target/day21-document-indexing.jar
```

Показать: оба индекса, `vectors.jsonl`, diagnostics, `verify-report.json`,
`comparison/report.md|json`, `violations_audit.csv`, `manual_audit.md` на
диске. `package` собирает обычный self-contained jar, но pipeline запускается
через `exec:java`, а не через `java -jar`.

## 7:30–8:00. Ограничения и честный статус

Проговорить:
- полный pipeline требует локальный приватный корпус
  (`RC_ROBOT_TRANSPORT_ROOT`) и модель bge-m3 (`EMBEDDING_MODEL_PATH`,
  ≈2,7 ГБ); donor JAR и `SUFLER_HOME` не нужны;
- без них воспроизводятся JUnit-тесты на synthetic fixtures (143 без модели,
  149 с моделью);
- корпус, чанки, индексы, кэш и `comparison/examples/**` не коммитятся;
- PDFBox 3.0.5 даёт extracted-текст той же длины (16 535), но не побайтово
  равный историческому `pypdf`-прогону — это честно зафиксировано;
- видео пока не записано; сценарий — `VIDEO_SCRIPT.md`, ссылка появится после
  записи;
- Lucene + JSON, без FAISS: осознанный выбор, чтобы не дублировать bge-m3.

Финальный кадр: `git status --short` курсового репозитория (только разрешённые
файлы дня 21; `corpus-java`, `data`, `logs`, `target`, `.m2-local`,
`comparison/examples` — ignored).
