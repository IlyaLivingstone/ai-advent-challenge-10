# VIDEO_SCRIPT — Day 22 «Первый RAG-запрос»

Статус: **видео не записано**. Ниже — готовый сценарий на ~6 минут; ссылки на
видео нет, потому что запись не выполнялась. Все числа взяты из фактического
прогона 2026-12-01 ([reports/summary.md](reports/summary.md)); команды
воспроизводимы, ключ и приватный текст в кадр не попадают.

## 0:00–0:30. Вступление

**На экране:** корень `day22_rag_query/`, `README.md`, `reports/summary.md`.

**Голос:**

> День 22 — первый RAG-запрос. У нас уже есть Lucene-индекс Дня 21: 98
> structure-aware чанков, bge-m3, dim 1024. Сегодня мы для каждого из 10
> вопросов делаем гибридный retrieval, собираем prompt и задаём один и тот же
> вопрос одной модели дважды: с найденным контекстом и без него. Смотрим не
> «похоже ли», а по фактам: hit@k, coverage, correctness и взаимоисключающие
> retrieval_miss / generation_miss / none.

## 0:30–1:40. Offline-прогон: CI без модели, сети и ключа

**Команда:**

```bash
cd day22_rag_query
./run.sh --offline
```

**На экране:** этапы `JUnit → synthetic fixture → eval → report`, строки
`retrieval: hit@1=3/3 ... mrr=1.000`, `factual_correct=1 strict_correct=1 prompt_evidence=3/3`.

**Голос:**

> Offline-режим полностью детерминирован: `mvn test`, затем synthetic
> fixture-индекс на hash-256 и fake LLM. Три вопроса, шесть ответов.
> RAG: correct 1, generation_miss 1, none 1; no-RAG: три отказа. Это не
> приёмочный результат, а проверка, что весь конвейер и классификация ошибок
> работают без модели и ключа.

**Показать:** `data/raw/synthetic-e2e/reports/summary.md`, затем повторный
`eval` с `--resume` (та же команда, что в `run.sh --offline`, плюс
`--resume`): в выводе `answers_written=0 answers_reused=6`, платных вызовов
нет.

## 1:40–2:50. Live retrieval: что реально находит S1

**Подготовка (ключ не показывать):**

```bash
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"
[ -n "$DEEPSEEK_API_KEY" ] && echo "key: present in env"   # значение не печатаем
```

**Команда:**

```bash
mvn -q exec:java -Dexec.args="eval --questions questions.json \
  --index s1 --index-key s1 --top-k 5 --retrieval-only \
  --out-dir data/raw/retrieval-live-s1-k5"
```

**На экране:** `hit@1=6/10 hit@3=8/10 hit@5=9/10 coverage@1=4/10 coverage@3=8/10 coverage@5=9/10 mrr=0.725`.

**Голос:**

> top-k зафиксирован до прогона: пять. Девять из десяти вопросов получают
> нужный required-чанк в top-5. q03 — rank 2, q04 — rank 4, q05 — rank 2.
> q06 — единственный miss: required-чанк не входит в top-5, при
> диагностическом top-k=6 он шестой. Это borderline RRF, и мы не подгоняем
> k под gold: q06 остаётся retrieval_miss в основном отчёте.

## 2:50–4:10. Live-ответы: 10 вопросов × 2 режима

**Команда:**

```bash
./run.sh --live --resume
```

**На экране:** строки `[q01] rag: ok model=deepseek-flash ...`,
`[q01] no-rag: ok ...`, в конце `answers_written=20 errors=0`,
`retrieval: hit@1=6/10 ...`.

**Голос:**

> Одна модель, temperature=0, max_tokens=1024, одинаковый top-k. В rag уходит
> контекст, в no-rag — только вопрос. Ответы и prompt'ы лежат в git-ignored
> `data/raw/`; в кадр они не попадают. Ключ читается только из env. Если
> ответ уже сохранён, `--resume` не отправляет его повторно. Провайдер вернул
> `deepseek-flash` при параметре `deepseek-chat` — фактические имена моделей
> записаны в `results.json`.

## 4:10–5:30. Отчёт, карточки и разбор ошибок

**На экране:** конец `./run.sh --live --resume` — карточки `report` в
терминале, затем `reports/review.md` (тот же текст), `reports/summary.md`,
`reports/manual_review.md`.

**Строки карточек (реальный прогон, q01):**

```text
ВОПРОС: Какая формула page-equivalent и какие обязательный минимум и целевой диапазон установлены для корпуса?
ОЖИДАНИЕ: pages_equivalent = chars / 1800, где chars — длина нормализованного текста без строк-маркеров страниц; обязательный минимум — 30 стр. экв., целевой диапазон — 35–45 стр. экв.
В КАКОМ ДОКУМЕНТЕ ФАКТИЧЕСКИ: README.md (README.md:25-29)
ОТВЕТ БЕЗ RAG: Я не знаю, о какой именно методике или стандарте идёт речь — …
ОТВЕТ С RAG: Формула: `pages_equivalent = chars / 1800`, где `chars` — длина нормализованного текста без строк-маркеров `<!-- page: N -->` [1]. Обязательный минимум — 30, целевой диапазон — [35, 45] стр. экв. [1].
ОЦЕНКА (верно/неверно): RAG — верно; без RAG — неверно
ПОПАЛ НУЖНЫЙ ЧАНК В ВЫДАЧУ (да/нет): да
```

```text
ИТОГО:
    ВОПРОСОВ: 10
    ОТВЕТИЛ ВЕРНО С RAG: 6/10
    ОТВЕТИЛ ВЕРНО БЕЗ RAG: 0/10
    НЕ НАШЁЛСЯ ЧАНК: 1
    НЕ НАШЛИ НУЖНЫЙ КУСОК: 1
    НАШЛИ, НО ОТВЕТИЛИ НЕ ВЕРНО: 4
```

**Голос:**

> `report` печатает компактные карточки: вопрос, ожидание, документ и
> locator, оба ответа, вердикт и попал ли required-чанк в top-5. Внизу
> ИТОГО: 6 верных с RAG, 0 без RAG, 1 retrieval_miss и 4 generation_miss.
> Те же карточки лежат в `reports/review.md` — он git-ignored, потому что
> содержит полные ответы. q06 здесь «RAG — верно», но «попал — нет»: ответ
> фактически верен, а required-чанк вне top-5, поэтому в generation_miss он
> не входит.
>
> RAG: 6 фактически верных из 10 (`factual_correct`). no-RAG: 0 верных,
> 9 отказов и один partial. Строгий `correct_category` — только 5: нужен
> полный coverage top-5 gold и валидные citations.
>
> q07 — после исправления parser citations `[1,3]` валидны, citations 10/10.
> Но f2 не засчитан: не названы RC/A3 и `yyyyMMdd`; поэтому partial и
> generation_miss из-за неполноты фактов, а не из-за ссылок.
>
> q08, q09, q10 — partial: не названы `S3Exception`, delegate-имена
> `sftpInbound*Process` и журнал `transport.transport_journal`.
>
> prompt evidence@5 = 8/10: в prompt q04/q05/q06/q07 вошло 2/2/3/3 блока из
> 5 из-за лимита 6000 символов. У q04 required rank4 не попал в prompt, но
> факты дублируются в rank2; у q06 required rank6 вне top5, но факты есть в
> top-5 rank4. Это альтернативный контекст, а не отсутствие evidence.

## 5:30–6:00. Закрытие

**На экране:** `mvn -q test` → `tests 131, failures 0, skipped 1`;
`bash -n run.sh`; `git status --short`.

**Голос:**

> Проверка: 131 тест без модели и сети, один ONNX-тест пропускается без
> `EMBEDDING_MODEL_PATH`. Отчёты детерминированы, приватный текст и ключи в
> Git не попадают. Ограничения: n=10, один корпус, один top-k, один прогон на
> пару; статистическую значимость не заявляем. Видео не записывалось — это
> только сценарий.

## Что не показывать в кадре

- значение `DEEPSEEK_API_KEY` и любые `Authorization`-заголовки;
- содержимое `data/raw/**`, кроме явно показанного экрана карточек из
  `reports/review.md` в 4:10 (prompt'ы и приватный контекст не показываем);
- абсолютные домашние пути в терминале (по возможности `cd` в проект);
- полные ответы модели за пределами этого экрана: `review.md` — локальный
  git-ignored файл, в Git он не попадает.
