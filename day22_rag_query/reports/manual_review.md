# Day 22 — ручная проверка ответов

Эксперимент: `2026-12-01-live-s1-k5`; модель: `deepseek-chat`; top-k=5; индекс: `s1`.

Вердикты поставлены по локальным исходникам и `required_facts`, а не по сходству формулировок. Rationale — короткий paraphrase без цитат; полные ответы и контекст остаются в git-ignored `data/raw/`. Citations пересчитаны из answer текущим parser.

## q01 — readme_fact (easy)

- документ: `README.md:25-29`
- retrieval: required ranks=[1], hit@5=yes, coverage@5=yes, ручная проверка=yes — Нужный раздел README найден на rank 1.
- prompt: blocks=5/5, required в prompt=[4fca291c14204662], all required=yes, missing=[]
- RAG: correct / correct; citations=valid; facts=[q01.f1, q01.f2, q01.f3] — Формула, минимум 30 и диапазон 35–45 названы верно; ссылка валидна.
- no-RAG: none / none; facts=[] — Отказ: модель не знает внутреннюю методику, фактов нет.

## q02 — article_fact (medium)

- документ: `docs/articles/rc-robot-modules-overview.md:36-37`
- retrieval: required ranks=[1], hit@5=yes, coverage@5=yes, ручная проверка=yes — Описание модуля найдено на rank 1.
- prompt: blocks=5/5, required в prompt=[79ec336dcf585c9e], all required=yes, missing=[]
- RAG: correct / correct; citations=valid; facts=[q02.f1, q02.f2, q02.f3] — Модуль и оба Kafka-топика названы верно.
- no-RAG: none / none; facts=[] — Отказ без фактов.

## q03 — article_table_multi (easy)

- документ: `docs/articles/rc-robot-modules-overview.md:5-20`
- retrieval: required ranks=[2], hit@5=yes, coverage@5=yes, ручная проверка=yes — Сводная таблица найдена на rank 2.
- prompt: blocks=5/5, required в prompt=[10c650e9eb39dac2], all required=yes, missing=[]
- RAG: correct / correct; citations=valid; facts=[q03.f1, q03.f2] — Оба HTTP- и management-порта совпадают с таблицей.
- no-RAG: none / none; facts=[] — Отказ без фактов.

## q04 — pdf_method_multi (medium)

- документ: `docs/pdf/rag-chunk-size-controlled-study.md:140-171`
- retrieval: required ranks=[4], hit@5=yes, coverage@5=yes, ручная проверка=yes — Required rank4 не вошёл в prompt (лимит), но факты дублируются в rank2.
- prompt: blocks=2/5, required в prompt=[], all required=no, missing=[1517e69033b75d0c]
- RAG: correct / correct; citations=valid; facts=[q04.f1, q04.f2, q04.f3] — Факты верны; required rank4 не вошёл в prompt (лимит), но те же факты дублируются в rank2; ответ поддержан.
- no-RAG: none / none; facts=[] — Отказ без фактов.
- флаги: [correct_without_required_gold_in_prompt]

## q05 — pdf_results_multi (medium)

- документ: `docs/pdf/rag-chunk-size-controlled-study.md:185-205`
- retrieval: required ranks=[2], hit@5=yes, coverage@5=yes, ручная проверка=yes — Таблица результатов найдена на rank 2.
- prompt: blocks=2/5, required в prompt=[7a58a7a11db227e9], all required=yes, missing=[]
- RAG: correct / correct; citations=valid; facts=[q05.f1, q05.f2, q05.f3, q05.f4] — Все три значения и вывод про k=1 верны.
- no-RAG: none / none; facts=[] — Отказ без фактов.

## q06 — pdf_limitations_multi (hard)

- документ: `docs/pdf/rag-chunk-size-controlled-study.md:223-237`
- retrieval: required ranks=[0], hit@5=no, coverage@5=no, ручная проверка=yes — Required rank6 вне top5/prompt; те же ограничения есть в top5 rank4.
- prompt: blocks=3/5, required в prompt=[], all required=no, missing=[55908077f9019232]
- RAG: correct / retrieval_miss; citations=valid; facts=[q06.f1, q06.f2, q06.f3, q06.f4] — Факты верны; required rank6 вне top5/prompt, но те же ограничения есть в top5 rank4; strict retrieval_miss.
- no-RAG: partial / generation_miss; facts=[q06.f1, q06.f2, q06.f3] — Домены, chunking и метрика верны; про выборочный индекс не сказано.
- флаги: [correct_without_required_gold_in_prompt]

## q07 — java_behavior (hard)

- документ: `src/main/java/ru/a3lab/transport/process/sftp/SftpInboundPaths.java:118-146`
- retrieval: required ranks=[1, 3], hit@5=yes, coverage@5=yes, ручная проверка=yes — Метод rank1 и константы rank3; оба required в prompt.
- prompt: blocks=3/5, required в prompt=[d061ec4d851d012b, 4c904a1ec4c957a8], all required=yes, missing=[]
- RAG: partial / generation_miss; citations=valid; facts=[q07.f1, q07.f3, q07.f4] — f2 не засчитан: не названы RC/A3 и yyyyMMdd; citations после parser [1,3] валидны.
- no-RAG: none / none; facts=[] — Отказ без фактов.

## q08 — java_multi (medium)

- документ: `src/main/java/ru/a3lab/transport/config/s3/S3StorageClient.java:63-102`
- retrieval: required ranks=[1, 2], hit@5=yes, coverage@5=yes, ручная проверка=yes — Обе перегрузки upload найдены на rank 1–2.
- prompt: blocks=5/5, required в prompt=[bdc1903d388f2858, cd453acd7590a201], all required=yes, missing=[]
- RAG: partial / generation_miss; citations=valid; facts=[q08.f1, q08.f2] — Обе перегрузки и readAllBytes/fromInputStream верны; S3Exception не названа.
- no-RAG: none / none; facts=[] — Модель отказалась от конкретики класса; фактов нет.

## q09 — bpmn_process (medium)

- документ: `process/SftpFileDRInbound.bpmn:3-38`
- retrieval: required ranks=[1], hit@5=yes, coverage@5=yes, ручная проверка=yes — Сводка процесса найдена на rank 1.
- prompt: blocks=5/5, required в prompt=[7e3713b7016c4bb8], all required=yes, missing=[]
- RAG: partial / generation_miss; citations=valid; facts=[q09.f1] — Путь и условия верны, delegate-имена sftpInbound*Process не названы.
- no-RAG: none / none; facts=[] — Отказ без фактов.

## q10 — process_rule_multi (hard)

- документ: `docs/articles/sftp-rules-dr.md:10-23`
- retrieval: required ranks=[1], hit@5=yes, coverage@5=yes, ручная проверка=yes — Раздел правила найден на rank 1.
- prompt: blocks=5/5, required в prompt=[a8dd29c8d9109ad3], all required=yes, missing=[]
- RAG: partial / generation_miss; citations=valid; facts=[q10.f1, q10.f2, q10.f3, q10.f5] — Маска, S3, Kafka и out-of-scope верны; журнал transport.transport_journal не назван.
- no-RAG: none / none; facts=[] — Отказ без фактов.

