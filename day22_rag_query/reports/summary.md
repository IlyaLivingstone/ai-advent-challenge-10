# Day 22 — RAG vs no-RAG: агрегированный отчёт

Эксперимент: `2026-12-01-live-s1-k5`; набор: `day22-rag-query-gold-set-v1` (10 вопросов); индекс: `s1` (98 чанков, bge-m3); top-k: 5; RRF k=60, pool=50.

LLM-клиент: `deepseek-chat`; модельный параметр: `deepseek-chat`; фактические ответы: {deepseek-flash=20}, temperature=0.0, max_tokens=1024, context_chars=6000. Оба режима используют один и тот же вопрос/модель/бюджет; RAG отличается только наличием контекста. Сырые prompt'ы и ответы не входят в отчёт и лежат в git-ignored `data/raw/`.

## Retrieval

| вопрос | required ranks | hit@5 | coverage@5 | prompt blocks | required в prompt | all required | ручная проверка |
|---|---|---|---|---|---|---|---|
| q01 | [1] | yes | yes | 5/5 | [4fca291c14204662] | yes | yes |
| q02 | [1] | yes | yes | 5/5 | [79ec336dcf585c9e] | yes | yes |
| q03 | [2] | yes | yes | 5/5 | [10c650e9eb39dac2] | yes | yes |
| q04 | [4] | yes | yes | 2/5 | [] | no | yes |
| q05 | [2] | yes | yes | 2/5 | [7a58a7a11db227e9] | yes | yes |
| q06 | [0] | no | no | 3/5 | [] | no | yes |
| q07 | [1, 3] | yes | yes | 3/5 | [d061ec4d851d012b, 4c904a1ec4c957a8] | yes | yes |
| q08 | [1, 2] | yes | yes | 5/5 | [bdc1903d388f2858, cd453acd7590a201] | yes | yes |
| q09 | [1] | yes | yes | 5/5 | [7e3713b7016c4bb8] | yes | yes |
| q10 | [1] | yes | yes | 5/5 | [a8dd29c8d9109ad3] | yes | yes |

hit@1=6/10, hit@3=8/10, hit@5=9/10, coverage@1=4/10, coverage@3=8/10, coverage@5=9/10, MRR=0.725; prompt evidence@5=8/10.

Ручная проверка top-5: yes=10, partial=0, no=0, not_reviewed=0. gold-gap (ручное попадание есть, required-id нет): [q06].

## Prompt evidence

| вопрос | blocks | required в prompt | missing required | заметка |
|---|---:|---|---|---|
| q01 | 5/5 | [4fca291c14204662] | [] | Нужный раздел README найден на rank 1. |
| q02 | 5/5 | [79ec336dcf585c9e] | [] | Описание модуля найдено на rank 1. |
| q03 | 5/5 | [10c650e9eb39dac2] | [] | Сводная таблица найдена на rank 2. |
| q04 | 2/5 | [] | [1517e69033b75d0c] | Required rank4 не вошёл в prompt (лимит), но факты дублируются в rank2. |
| q05 | 2/5 | [7a58a7a11db227e9] | [] | Таблица результатов найдена на rank 2. |
| q06 | 3/5 | [] | [55908077f9019232] | Required rank6 вне top5/prompt; те же ограничения есть в top5 rank4. |
| q07 | 3/5 | [d061ec4d851d012b, 4c904a1ec4c957a8] | [] | Метод rank1 и константы rank3; оба required в prompt. |
| q08 | 5/5 | [bdc1903d388f2858, cd453acd7590a201] | [] | Обе перегрузки upload найдены на rank 1–2. |
| q09 | 5/5 | [7e3713b7016c4bb8] | [] | Сводка процесса найдена на rank 1. |
| q10 | 5/5 | [a8dd29c8d9109ad3] | [] | Раздел правила найден на rank 1. |

## Ответы

| вопрос | RAG factual | RAG strict category | citations | no-RAG factual | no-RAG category |
|---|---|---|---|---|---|
| q01 | correct | correct | valid | none | none |
| q02 | correct | correct | valid | none | none |
| q03 | correct | correct | valid | none | none |
| q04 | correct | correct | valid | none | none |
| q05 | correct | correct | valid | none | none |
| q06 | correct | retrieval_miss | valid | partial | generation_miss |
| q07 | partial | generation_miss | valid | none | none |
| q08 | partial | generation_miss | valid | none | none |
| q09 | partial | generation_miss | valid | none | none |
| q10 | partial | generation_miss | valid | none | none |

## Агрегаты

| показатель | RAG | no-RAG |
|---|---:|---:|
| factual_correct (все required_facts, citations по текущему parser) | 6 | 0 |
| partial | 4 | 1 |
| incorrect | 0 | 0 |
| none | 0 | 9 |
| retrieval_miss | 1 | — |
| generation_miss | 4 | 1 |
| strict correct_category | 5 | 0 |
| factual_correct_not_strict | 1 | — |
| correct_without_required_gold_in_prompt | 2 | — |
| citations_valid (пересчитано из answer) | 10/10 | — |

## Сравнение режимов

- RAG factual_correct: **6/10**, no-RAG factual_correct: **0/10**; delta=6.
- RAG strict correct_category: **5/10**; q06 фактически верен, но остаётся retrieval_miss, потому что required gold не в top-5.
- `correct_without_required_gold_in_prompt=2` (q04, q06): ответ фактически верен, но не все required gold попали в prompt. Это не «ответ без evidence»: у q04 факты продублированы в rank2, у q06 — в top-5 rank4.
- Только RAG верно: 6; только no-RAG верно: 0; верно в обоих: 0; неверно в обоих: 4.

## Разбор ошибок

### retrieval_miss (RAG)

- rag: [q06] ([q06 ranks=[0]])
### generation_miss (RAG)

- rag: [q07, q08, q09, q10]
### generation_miss (no-RAG)

- no-rag: [q06]
### none (RAG)

- rag: нет
### none (no-RAG)

- no-rag: [q01, q02, q03, q04, q05, q07, q08, q09, q10]
### correct (RAG)

- rag: [q01, q02, q03, q04, q05]
### correct (no-RAG)

- no-rag: нет

## Ограничения

- n=10: абсолютные числа важнее процентов, статистическая значимость не заявляется.
- Один приватный корпус, один язык/домен; вопросы подобраны так, чтобы ответ был в S1-чанках, поэтому сравнение смещено в пользу RAG.
- Зафиксированы один top-k=5, одна модель, temperature=0.0 и context_chars=6000; выводы не обобщаются на другие бюджеты.
- no-RAG может знать часть фактов из pretraining (особенно публичный PDF и общие Java-паттерны), поэтому выигрыш RAG важнее смотреть на приватных README/статьях/процессах.
- retrieval_miss по required-чанкам: [q06]; ответ модели не меняет эту метрику.
- RAG_CONTEXT_CHARS=6000: в prompt не все top-k блоки у [q04 (2/5), q05 (2/5), q06 (3/5), q07 (3/5)]; retrieval-метрики при этом считаются по top-k.
- prompt evidence@5=8/10: не все required gold попали в prompt у [q04, q06]. У q04 факты дублируются в rank2, у q06 — в top-5 rank4; это альтернативный поддерживающий контекст, а не отсутствие evidence.
- Ручной rubric — первичный источник factual correctness; строгая категория учитывает coverage gold; LLM-as-judge не использовался как вердикт.
