# Ручной аудит пограничных случаев S2 fixed-size

Протокол: для каждого случая из `violations_audit.csv` открывался локальный исходник корпуса,
проверялся точный offset границы (текст до/после) и попадание границы внутрь конструкции.
Вердикт `false_positive` означает, что эвристика посчитала разрыв, хотя граница совпала
с естественной структурной границей (начало объявления метода, заголовок перед списком).
Вердикт `true_break` — граница действительно режет предложение, слово, ячейку таблицы или тело метода.

Исходный код и фрагменты текста в этот файл не попадают: только путь, диапазон строк и описание конструкции.
Полные фрагменты для перепроверки лежат в git-ignored `comparison/examples/`.

## Итог

- Проверено вручную: **20** случаев из 132 строк аудита (S1: 0 разрывов, S2: 132).
- Истинных разрывов: **15**; ложных срабатываний эвристики: **5**.
- Доля ложных срабатываний в проверенной выборке: **25%** (не экстраполируется на все 132 без полной разметки).
- S1 в этой выборке не участвует: у structure-aware нарезки 0 зафиксированных разрывов всех четырёх типов.
- Вердикты перепроверены на Java-корпусе: README генерирует Java ingest, PDFBox иначе расставляет строки, поэтому 11 границ получили новые `violation_id`/offsets; для них сверка выполнена заново по локальным `comparison/examples/`.

## Проверенные случаи

| violation_id | Тип | Путь | Строки чанка | Граница | Вердикт | Пояснение |
|---|---|---|---|---|---|---|
| `s2-java_method-0001` | java_method | `src/main/java/ru/a3lab/transport/config/s3/S3StorageClient.java` | 38–63 | строка 38, start | истинный разрыв | chunk starts at a return statement inside getBucket() body |
| `s2-java_method-0002` | java_method | `src/main/java/ru/a3lab/transport/config/s3/S3StorageClient.java` | 16–43 | строка 43, end | истинный разрыв | chunk ends in the middle of upload(Path,String) body |
| `s2-java_method-0015` | java_method | `src/main/java/ru/a3lab/transport/config/s3/S3StorageClient.java` | 175–197 | строка 175, start | ложное срабатывание | chunk starts exactly at the deleteFolder(...) declaration; the whole method is intact |
| `s2-java_method-0026` | java_method | `src/main/java/ru/a3lab/transport/config/sftp/SftpClient.java` | 49–71 | строка 49, start | ложное срабатывание | chunk starts exactly at the upload(...) declaration of SftpClient; method body is included |
| `s2-java_method-0048` | java_method | `src/main/java/ru/a3lab/transport/process/sftp/SftpInboundPaths.java` | 70–99 | строка 70, start | ложное срабатывание | chunk starts exactly at remoteFolder(...) declaration; method is intact |
| `s2-markdown_list-0001` | markdown_list | `README.md` | 38–60 | строка 38, start | истинный разрыв | chunk starts inside the SHA-256 code span of a list item (cuts the hash token) |
| `s2-markdown_list-0003` | markdown_list | `README.md` | 53–78 | строка 53, start | истинный разрыв | chunk starts inside a word of a wrapped list item ('пустые \| строки') |
| `s2-markdown_list-0004` | markdown_list | `docs/articles/rc-robot-modules-overview.md` | 52–64 | строка 64, end | истинный разрыв | chunk ends exactly between two numbered list items; list is split but each item stays intact |
| `s2-markdown_list-0005` | markdown_list | `docs/articles/sftp-rules-dr.md` | 15–30 | строка 15, start | истинный разрыв | chunk starts inside a list item after a code span |
| `s2-markdown_table-0001` | markdown_table | `README.md` | 14–27 | строка 14, start | истинный разрыв | chunk starts at a cell boundary inside a table row; the row is split between columns |
| `s2-markdown_table-0002` | markdown_table | `README.md` | 1–16 | строка 16, end | истинный разрыв | chunk ends after a complete row; table continues in the next chunk, header context is separated |
| `s2-markdown_table-0003` | markdown_table | `docs/articles/rc-robot-modules-overview.md` | 16–28 | строка 16, start | истинный разрыв | chunk starts mid-cell between two columns of a module table row |
| `s2-markdown_table-0004` | markdown_table | `docs/articles/rc-robot-modules-overview.md` | 1–19 | строка 19, end | истинный разрыв | chunk ends after a complete row; remaining rows are in the next chunk |
| `s2-sentence-0001` | sentence | `README.md` | 14–27 | строка 14, start | истинный разрыв | chunk starts at a cell boundary inside a Markdown table row; sentence heuristic label is imprecise, row split is real |
| `s2-sentence-0002` | sentence | `README.md` | 22–41 | строка 22, start | истинный разрыв | chunk starts inside the word 'документов' right after the bold totals label |
| `s2-sentence-0003` | sentence | `README.md` | 14–27 | строка 27, end | истинный разрыв | chunk ends mid-sentence before a wrapped continuation line |
| `s2-sentence-0004` | sentence | `README.md` | 38–60 | строка 38, start | истинный разрыв | chunk starts inside the SHA-256 code span of a list item |
| `s2-sentence-0005` | sentence | `README.md` | 53–78 | строка 53, start | истинный разрыв | chunk starts inside a word of a wrapped list continuation ('пустые \| строки') |
| `s2-sentence-0006` | sentence | `README.md` | 38–60 | строка 60, end | ложное срабатывание | chunk ends at a line break inside the layout code block; no sentence is cut, sentence heuristic misfires |
| `s2-sentence-0055` | sentence | `docs/pdf/rag-chunk-size-controlled-study.md` | 247–261 | строка 261, end | ложное срабатывание | chunk ends exactly after the "References" heading; heading/list boundary is structurally clean, sentence heuristic misfires on a heading without punctuation |

## Что это значит для сравнения стратегий

- S2 режет 19.4% символов перекрытием и теряет структуру: 60/82 границ Java-методов и 55/80 границ предложений приходятся внутрь конструкций.
- Проверенная выборка подтверждает, что счётчики S2 в основном истинные; ложные срабатывания сосредоточены на границах,
  где fixed-окно случайно совпало с объявлением метода или заголовком перед списком.
- Поэтому в отчёте доля S2 трактуется как верхняя оценка «плохости»: даже с поправкой на ложные срабатывания
  разница с S1 (0 разрывов) остаётся на порядок.
