# Day 29 — ручная разметка: метод, вердикты и расхождения с auto

**Reviewer:** evaluator (t4), 2026-12-11.
**Вход:** `reports/private/day29-answers.jsonl` (70 ответов, 7 конфигураций × 10 control).
**Выход:** `reports/day29-verdicts.json` (70 записей, поля `configId`, `questionId`, `verdict`, `reviewer`, `reviewedAt`, `method`).
**Артефакт:** эта записка; тексты вопросов/ответов/цитат в ней отсутствуют.

## 1. Слепой порядок

Порядок показа item'ов — `sha256(config_id + question_id)`, по возрастанию;
метки конфигураций были скрыты, пока все 70 вердиктов не зафиксированы. После
фиксации выполнено join с метриками (`reports/day29-items.json`), вердикты не
менялись. Полный набор вердиктов — 10 item'ов на каждую из 7 конфигураций;
`C1b` размечен теми же правилами (drift check).

## 2. Rubric (как применялся)

- `correct` — strict-format ответ покрывает факты `expected_answer` для
  заданных частей вопроса, без противоречий и внешних фактов.
- `partial` — ответ на вопрос есть, но неполный/с неточной формулировкой,
  которая меняет смысл, либо содержит неподтверждённое утверждение.
- `incorrect` — противоречивый/неверный ответ, либо `retry_exhausted`,
  размеченный как `incorrect` (status=error, принятого strict-ответа нет).
- `wrong_abstain` — abstain на answerable control, включая canonical abstain
  после исчерпания ретраев (status=abstain, `retry_exhausted=true`).

`retry_exhausted` сам по себе не является вердиктом: в этом прогоне 26 item'ов
с `retry_exhausted` — 17 `incorrect` и 9 `wrong_abstain`; ещё 2 `wrong_abstain`
пришли из generator abstain без исчерпания ретраев. Ни один из этих вариантов
не считается correct.

`correct_auto` — отдельная метрика (strict schema + literal quotes +
required-fact recall ≥ 0.8); ручная разметка не обязана повторять её
лексические совпадения. Все расхождения перечислены в §4 с причиной.

## 3. Итоговые вердикты

| Config | correct | partial | incorrect | wrong_abstain | correct/10 |
|---|---:|---:|---:|---:|---:|
| C1 | 7 | 0 | 2 | 1 | **7/10** |
| C2 | 6 | 0 | 1 | 3 | **6/10** |
| C3 | 5 | 0 | 5 | 0 | **5/10** |
| C4 | 7 | 0 | 2 | 1 | **7/10** |
| C5 | 5 | 0 | 3 | 2 | **5/10** |
| C6 | 5 | 0 | 2 | 3 | **5/10** |
| C1b | 7 | 0 | 2 | 1 | **7/10** (drift) |

Матрица `q01…q10 × C1…C6,C1b` — в `reports/day29-table.md` и `ui/index.html`.
`C` = correct, `P` = partial, `I` = incorrect, `WA` = wrong_abstain:

```text
      q01 q02 q03 q04 q05 q06 q07 q08 q09 q10
C1     C   C   C   C   C   I   C   C   I   WA
C2     C   C   C   I   WA  C   WA  C   C   WA
C3     I   I   C   C   C   I   C   I   C   I
C4     C   C   C   C   C   I   C   C   I   WA
C5     C   C   I   C   I   WA  C   C   I   WA
C6     C   WA  C   C   C   WA  WA  C   I   I
C1b    C   C   C   C   C   I   C   C   I   WA
```

`I` на `q01/q02/q06/q08/q10` у C3 и `q04/q09/q10` у C6 — это
`retry_exhausted` (нет принятого strict-ответа), а не «модель ответила неверно»;
в таблице такие item'ы имеют `status=error`, `errors=0` (не terminal error).
`WA` с `retry_exhausted` — это canonical abstain после исчерпания ретраев
(`status=abstain`), то есть тоже неверный ответ на answerable control.

## 4. Расхождения auto/manual (все 17)

Auto-метрика строже по лексике; ниже — каждый item, где `correct_auto=false`,
а ручной вердикт `correct`, с причиной. Обратных расхождений (`auto=true`,
manual≠correct) нет: все auto-верные item'ы вручную тоже `correct`.

| Config/item | auto (recall) | manual | Причина ручного `correct` |
|---|---|---|---|
| C1 q03, C1b q03, C4 q03 | no (0.75) | correct | Факт «dim 1024» передан как «размерность: 1024»; literal-токен `dim` отсутствует. |
| C1 q04, C1b q04, C4 q04 | no (0.67) | correct | В `expected_answer` два факта вопроса — число последних сообщений (8) и размер порции summary (10); оба присутствуют. `required_facts` добавляет ещё один факт (сохранение полной истории), которого нет в `expected_answer`; формулировка про «порции по 8» неточная, но числа и механизм переданы. |
| C3 q04, C5 q04, C6 q04 | no (0.67) | correct | То же: оба факта `expected_answer` покрыты; отсутствует только extra required-fact про сохранение полной истории. |
| C1 q07, C1b q07, C4 q07, C5 q07 | no (0.67) | correct | В ответе есть код 409 и указание на одну генерацию — это и есть суть; отсутствие очереди следует из отказа. |
| C3 q07 | no (0.33) | correct | Ответ фиксирует, что второй запрос блокируется (не ставится в очередь) — эквивалент требуемого факта. |
| C5 q02 | no (0.67) | correct | Вопрос спрашивает окно и overlap — оба верны (1000 / 200); выравнивание по `\n` не спрошено, хотя входит в `expected_answer`. |
| C6 q01 | no (0.67) | correct | «диапазоном 35–45» вместо literal-токена «диапазон»; все три факта покрыты. |
| C3 q05 | no (0.75) | correct | «1..5 дословных цитат» вместо literal-токена `quotes`; все четыре факта покрыты. |

Итог: auto = 25/70, manual = 42/70; разница 17 item'ов объясняется выше.
Это ожидаемое свойство прокси, а не подгонка: headline — manual.

## 5. Что важно для интерпретации

- C1/C4/C1b дают одинаковые ответы (C4 — тот же 4b Q4_K_M, `num_ctx=6144`;
  C1b — повтор C1), поэтому их manual-вердикты совпадают: 7/10.
- C2 (Q8_0) теряет `q04` (schema после 3 попыток) и абстенится на
  `q05/q07/q10`; выигрывает `q06` и `q09`. Итог 6/10 — на один вопрос ниже
  C1, при +1750 MiB VRAM и −27.8% gen tok/s.
- C3 (2b Q4) отвечает верно на 5/10, но 5 item'ов — `retry_exhausted`;
  `format_ok=5/10` → G5 fail. Это цена strict-формата у 2b, а не «ноль
  качества». В ответе C3/q07 есть лишняя деталь про очистку истории; на
  основной ответ она не влияет и в вердикте не используется.
- C5 (compact prompt) 5/10, `format_ok=7/10` → G5 fail; `q03/q05/q09` —
  schema/JSON-провалы, `q06/q10` — wrong abstain.
- C6 (2b Q8) 5/10, gates pass: `q02/q06/q07` — wrong abstain, `q09/q10` —
  `retry_exhausted`; это лучшая бюджетная точка, но на 2 вопроса ниже C4.

## 6. Приватность

Вердикты и эта записка содержат только id, счётчики и краткие факты; текстов
вопросов, ответов и цитат нет. `reports/private/` остаётся git-ignored и должен
быть удалён до финальной проверки (`node scripts/check-privacy.mjs --phase final`).
