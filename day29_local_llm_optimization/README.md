# Day 29 — оптимизация локальной LLM: квантование, размер, контекст, prompt

Day 29 сравнивает одну и ту же локальную LLM на **10 контрольных вопросах**
публичного учебного корпуса Day 28, меняя **одну переменную за раз**:
квантование, размер модели, `num_ctx`, system prompt. Плюс supplementary-точка
«2b Q8_0» и drift check `C1b`. Реальные прогоны — только на GPU VPS
(NVIDIA RTX A4000 16 GB, Ollama 0.40.22); Mac использовался только для
`validate`/`preflight`/`retrieve` и разметки.

**Статус: эксперимент завершён.** Слепая ручная разметка 70 ответов выполнена
(t4), агрегаты пересчитаны из raw JSON, конфигурация выбрана по
зафиксированному правилу. Headline — `correct_manual/10`, `correct_auto/10`
публикуется рядом как воспроизводимый прокси.

**Видео:** [`Demo29.mov`](Demo29.mov) — narrated slideshow (3:45) из реальных
артефактов, **не live screen recording**; сценарий и честная рамка —
[`VIDEO_SCRIPT.md`](VIDEO_SCRIPT.md).

## Интерактивный UI (сохранённые результаты)

```bash
npm run ui
# http://127.0.0.1:8090
```

Это чат по **сохранённым** отчётам Day 29 плюс правая панель с C1–C6/C1b,
компактной таблицей и деталями выбранной конфигурации. **Никакие модели,
retrieval или run не запускаются**: источник — `reports/day29-table.json`.
Кнопка «Полный отчёт» открывает исходную статическую страницу.

Ответы в чате детерминированные: C4, Q4/Q8, 2B, контекст, prompt, VRAM,
TTFT, drift и методология. Это не LLM и не новая генерация.

## Итог

**Рекомендация (quality-first): C4 — `qwen3.5:4b-q4_K_M`, Q4_K_M, `num_ctx=6144`,
`strict-v1`.**

| Метрика | C4 |
|---|---|
| `correct_manual/10` | **7/10**, Wilson 95% CI **0.397–0.892** |
| `correct_auto/10` | 4/10 |
| VRAM peak / RSS peak | 4000 MiB / 4102 MiB |
| TTFT p50 / p95 | 364.5 / 933.5 ms |
| gen / prompt tok/s | 94.58 / 5325.70 |
| format_ok / retries / retry_exhausted | 8/10 / 12 / 3 |
| terminal errors / truncation | 0/10 / 0/10 |
| GPU offload / system RAM / swap | 100% / 22.72% / 0 B |
| Гейты | G1–G5 pass; G6/G7 global pass |

**Бюджетный выбор — та же C4.** Среди прошедших гейты и отстающих не более чем
на 1 correct дешевле по VRAM никого нет: C1 — 4068 MiB / 7 correct, C2 —
5818 MiB / 6, C4 — 4000 MiB / 7. C6 (2b Q8_0) дешевле (3216 MiB), но отстаёт
на 2 correct и в бюджетное правило не попадает; это отдельная альтернатива,
если нужен меньший footprint (см. ниже).

### Сравнительная таблица

| Config | Модель · квант | ctx | Prompt | manual/10 | 95% CI | auto/10 | format/10 | retries/rex | errors | trunc | VRAM MiB | RSS MiB | TTFT p50/p95 ms | gen tok/s | Гейты | Решение |
|---|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| C1 | `qwen3.5:4b-q4_K_M` · Q4_K_M | 8192 | strict-v1 | 7 | 0.397–0.892 | 4 | 8 | 12/3 | 0 | 0 | 4068 | 4107 | 375 / 919 | 95.02 | G1–G5 pass | candidate |
| C2 | `qwen3.5:4b-q8_0` · Q8_0 | 8192 | strict-v1 | 6 | 0.313–0.832 | 6 | 9 | 8/4 | 0 | 0 | 5818 | 4635 | 711 / 904 | 68.60 | G1–G5 pass | candidate |
| C3 | `qwen3.5:2b-q4_K_M` · Q4_K_M | 8192 | strict-v1 | 5 | 0.237–0.763 | 2 | 5 | 12/5 | 0 | 0 | 2512 | 2247 | 281 / 359 | 170.45 | **G5 fail** | excluded |
| C4 | `qwen3.5:4b-q4_K_M` · Q4_K_M | 6144 | strict-v1 | **7** | 0.397–0.892 | 4 | 8 | 12/3 | 0 | 0 | **4000** | 4102 | 365 / 934 | 94.58 | G1–G5 pass | **primary + budget** |
| C5 | `qwen3.5:4b-q4_K_M` · Q4_K_M | 8192 | strict-compact-v2 | 5 | 0.237–0.763 | 2 | 7 | 10/4 | 0 | 0 | 4068 | 3934 | 713 / 910 | 95.30 | **G5 fail** | excluded |
| C6 | `qwen3.5:2b-q8_0` · Q8_0 | 8192 | strict-v1 | 5 | 0.237–0.763 | 3 | 8 | 8/4 | 0 | 0 | 3216 | 2279 | 322 / 400 | 130.85 | G1–G5 pass | candidate |
| C1b | как C1 (повтор) | 8192 | strict-v1 | 7 | — | 4 | 8 | 12/3 | 0 | 0 | 4068 | 4107 | 388 / 1004 | 92.77 | drift pass | вне выбора |

`C1b` — drift check; G7 pass: `correct_manual` 7 = 7, gen tok/s −2.37% (допуск
±10%), VRAM +0% (допуск ±5%). Полные метрики и item-матрица —
[`reports/day29-table.md`](reports/day29-table.md) и [`ui/index.html`](ui/index.html).

### Дельты к baseline C1 (4b Q4_K_M / 8192 / strict-v1)

| Config | Δ manual | Δ auto | Δ VRAM | Δ RSS | Δ TTFT p50 | Δ gen tok/s | Δ prompt tok/s | Комментарий |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| C2 (Q8_0) | **−1** | +2 | +1750 MiB (+43.0%) | +528 MiB | +336 ms (+89.6%) | −26.42 (−27.8%) | −588.77 | Q8 не дала качества, стоила памяти и скорости |
| C3 (2b Q4) | **−2** | −2 | −1556 MiB (−38.3%) | −1860 MiB | −94 ms (−25.1%) | +75.43 (+79.4%) | +4396.42 | дешевле и быстрее, но format 5/10 → G5 fail |
| C4 (ctx 6144) | 0 | 0 | −68 MiB (−1.7%) | −5 MiB | −10.5 ms (−2.8%) | −0.44 (−0.5%) | +37.64 | качества не потерял, экономия в пределах шума |
| C5 (compact) | **−2** | −2 | 0 | −173 MiB | +338 ms (+90.1%) | +0.28 (+0.3%) | −990.94 | system prompt −25.8%, но quality/format хуже, TTFT не лучше |
| C6 (2b Q8) | **−2** | −1 | −852 MiB (−20.9%) | −1828 MiB | −53.5 ms (−14.3%) | +35.83 (+37.7%) | +5331.89 | бюджетная точка: gates pass, но −2 correct |

## Ответы на обязательные вопросы (§9.4)

### 1. Потеря качества при грубом квантовании

`Q4_K_M` (C1, 7/10) против `Q8_0` (C2, 6/10): **Δ = −1 вопрос (−10 п.п.)**,
то есть Q8_0 не улучшила ручной результат; интервалы широко пересекаются
(0.397–0.892 против 0.313–0.832), n=10. Q8_0 стоила **+1750 MiB VRAM
(+43.0%)**, **−26.42 gen tok/s (−27.8%)** и **+336 ms TTFT p50 (+89.6%)**.
Правило §9.3 (Q8 только при `correct(C2) ≥ correct(C1)+1`) не выполнено →
**Q4_K_M**. «Потеря от Q4» вручную не наблюдается; гипотеза H1 опровергнута.

Auto-метрика показывает обратное (C2 6 vs C1 4, +2), но это артефакт
лексического прокси: C1 теряет auto на q03/q04/q07, где ответы вручную верны
(см. [review notes](reports/day29-review-notes.md), §4). Headline — manual.

### 2. При нехватке памяти: сжать 4b или взять 2b

- **2b Q4_K_M (C3):** 5/10 против 7/10 у 4b Q4 — **−2 вопроса**, VRAM 2512 MiB
  (**−38.3%**), gen tok/s 170.45 (**+79.4%**), но `format_ok=5/10` →
  **G5 fail** и 5 item'ов `retry_exhausted`. Как деплой-конфигурация не годится.
- **2b Q8_0 (C6):** 5/10, VRAM 3216 MiB (**−20.9%**), 130.85 tok/s
  (**+37.7%**), `format_ok=8/10`, G1–G5 pass. Это **рабочая бюджетная
  альтернатива**, но она тоже на 2 вопроса ниже 4b Q4.
- Правило §9.3 (`4b лучше, если correct(C1) ≥ correct(C3)+2 и VRAM(C1) ≤ 2×
  VRAM(C3)`): 7 ≥ 5+2 и 4068 ≤ 2×2512 → **выгоднее сжать/оставить большую
  модель (4b Q4)**, а не брать 2b. 2b Q8 закрывает часть разрыва (5 vs 5 у 2b
  Q4), но не весь (5 vs 7 у 4b Q4).

Итог: на этой задаче **сжать 4b до Q4 и остаться на 4b** выгоднее, чем брать
2b; если нужен меньший footprint — 2b Q8_0 (C6), но с потерей 2 вопросов.
Гипотеза H2 (2b теряет ≥2) подтверждена; H5 (C3 ≤ C6 ≤ C1: 5 ≤ 5 ≤ 7) —
подтверждена.

### 3. Контекст 6144 против 8192

C4 (6144) = **7/10**, как C1 (8192); `context_truncated=0/10`, максимальный
prompt **3422** токена при soft budget **4096** (запас 674). VRAM 4000 против
4068 MiB (**−68 MiB, −1.7%**), TTFT p50 364.5 против 375 ms (**−2.8%**),
p95 933.5 против 919.4 (**+1.5%**), gen tok/s 94.58 против 95.02 (−0.5%).
**6144 безопасен и качества не теряет**; выигрыш небольшой и лежит в пределах
drift-допуска, но правило §9.3 (G2 pass, quality не ниже, VRAM ≤) выбирает
**6144**. 8192 — равнозначная альтернатива. Гипотеза H3 подтверждена.

### 4. Prompt: помог ли compact

Compact `strict-compact-v2` (C5): **5/10** против 7/10 у `strict-v1`,
`format_ok=7/10` → **G5 fail**; system prompt 989 → 734 символа (**−25.8%**),
но максимальный prompt 3337 против 3422 токенов (**−2.5%** от общего), TTFT
p50 713 против 375 ms (**хуже на 90.1%**), gen tok/s 95.30 против 95.02
(+0.3%, шум). **Compact не помог**: качество и strict-формат упали, ускорения
нет. Остаётся `strict-v1`. Гипотеза H4 опровергнута.

### 5. Итоговая конфигурация

**C4: `qwen3.5:4b-q4_K_M` (Q4_K_M), `num_ctx=6144`, `strict-v1`** —
7/10 (95% CI 0.397–0.892), auto 4/10, VRAM 4000 MiB, RSS 4102 MiB,
TTFT 364.5/933.5 ms, 94.58 gen tok/s, format 8/10, retries 12/3, errors 0,
truncation 0, offload 100%, G1–G5 pass, G6/G7 global pass. **Бюджетный выбор — та же C4.**
Если нужен меньший footprint: **C6 (2b Q8_0, 8192, strict-v1)** — 3216 MiB,
5/10, 130.85 tok/s, gates pass, но −2 correct.

### 6. Честность

n=10: один вопрос = 10 п.п.; Wilson 95% CI приведён для каждой доли; разница
в 1 вопрос не объявляется значимой, но правило выбора применялось к
зафиксированной метрике. Учтены все retries/errors: terminal errors = 0,
`retry_exhausted` = 3–5 на конфигурацию: это не terminal error, но и не correct
(в headline такой item идёт в неверные).
Provenance: A4000 16 GB (16376 MiB), driver 595.45.04, Ollama 0.40.22,
digests моделей совпали с матрицей, retrieval snapshot с VPS
(`cv8479809.novalocal`), индекс s1 139 chunks. C1b подтвердил
сопоставимость (G7 pass). Расхождения auto/manual перечислены по item id с
причиной.

## Матрица (frozen, t1)

| Config | Модель · квант | `num_ctx` | Prompt | Роль |
|---|---|---|---|---|
| `C1` | `qwen3.5:4b-q4_K_M` | 8192 | `strict-v1` | baseline |
| `C2` | `qwen3.5:4b-q8_0` | 8192 | `strict-v1` | квантование |
| `C3` | `qwen3.5:2b-q4_K_M` | 8192 | `strict-v1` | размер модели |
| `C4` | `qwen3.5:4b-q4_K_M` | 6144 | `strict-v1` | контекстное окно |
| `C5` | `qwen3.5:4b-q4_K_M` | 8192 | `strict-compact-v2` | prompt |
| `C6` | `qwen3.5:2b-q8_0` | 8192 | `strict-v1` | supplementary trade-off |
| `C1b` | `C1` повторно | 8192 | `strict-v1` | drift check, вне выбора |

- Матрица: [`config/matrix.json`](config/matrix.json) — sha256 в каждом отчёте.
- Правила/гейты/выбор: [`config/evaluation.json`](config/evaluation.json).
- Prompt-файлы: [`config/prompts/`](config/prompts/) — sha256 и длина
  проверяются; `strict-v1` побайтово совпадает с `LLM_SYSTEM_PROMPT` Day 28.
- Проектный документ t1: [`docs/day29-experiment-matrix.md`](docs/day29-experiment-matrix.md).

## Ручная разметка (t4)

- 70 item'ов (7 конфигураций × 10 control), слепой порядок
  `sha256(config_id + item_id)`, метки конфигураций скрыты до фиксации
  вердиктов; после join вердикты не менялись.
- Вердикты: C1 7/10, C2 6/10, C3 5/10, C4 7/10, C5 5/10, C6 5/10, C1b 7/10;
  файл [`reports/day29-verdicts.json`](reports/day29-verdicts.json) (только
  id/вердикт/reviewer/method).
- Все **42 принятых strict-ответа** (`status=answered`) признаны `correct`;
  ни один accepted-ответ не оказался `partial`/`incorrect`. Различия между
  конфигурациями — это прежде всего надёжность strict-формата (C3 `format_ok`
  5/10, C5 7/10) и доля `wrong_abstain` (C2/C6 — по 3), а не фактические
  ошибки в принятых ответах. Поэтому `correct_manual` здесь почти равен числу
  принятых ответов: C1/C4 7, C2 6, C3/C5/C6 5.
- `correct_auto` = 25/70, `correct_manual` = 42/70. 17 расхождений — все
  `auto=false → manual=correct`: лексические артефакты (`dim`/«размерность»,
  `quotes`/«цитаты»), extra required-fact, которого нет в `expected_answer`,
  и формулировки, передающие смысл без literal-токена. Полный список с
  причинами — [`reports/day29-review-notes.md`](reports/day29-review-notes.md).
- `retry_exhausted` (принятого strict-ответа нет) и `wrong_abstain` (abstain на
  answerable control) **не считаются correct**: в headline оба идут в неверные,
  но различаются в `review-notes`. В этом прогоне 26 item'ов с
  `retry_exhausted`: 17 размечены `incorrect` (status=error) и 9 —
  `wrong_abstain` (status=abstain, canonical abstain после исчерпания
  ретраев); ещё 2 `wrong_abstain` — generator abstain без `retry_exhausted`.
  Тексты ответов в коммитируемых отчётах отсутствуют.

## Гейты и drift

| Config | G1 tag/digest | G2 context | G3 errors | G4 memory | G5 format | G6 privacy |
|---|---|---|---|---|---|---|
| C1 | pass | pass | pass | pass | pass | pass |
| C2 | pass | pass | pass | pass | pass | pass |
| C3 | pass | pass | pass | pass | **fail** (5/10) | pass |
| C4 | pass | pass | pass | pass | pass | pass |
| C5 | pass | pass | pass | pass | **fail** (7/10) | pass |
| C6 | pass | pass | pass | pass | pass | pass |

G7 (drift C1/C1b): **pass** — `correct_manual` 7 = 7, gen tok/s −2.37%
(допуск ±10%), VRAM +0% (допуск ±5%). G4: VRAM ≤ 13926 MiB, system RAM
≤ 85%, swap 0, offload 100% у всех. G6: privacy dev и final pass;
private-файлы удалены перед финальной проверкой.

## Что измеряется

На каждый item (10 control × каждая конфигурация):

- **native tokens** из финального NDJSON `/api/chat`: `prompt_eval_count`,
  `eval_count`, `done_reason`;
- **TTFT** — клиентское время от POST до первого непустого
  `message.content`; для item берётся принятая попытка, TTFT каждой попытки
  сохраняется отдельно;
- **gen tok/s** = `eval_count / eval_duration` (native), плюс wall cross-check;
- **prompt tok/s** = `prompt_eval_count / prompt_eval_duration`;
- **latency** = replay-retrieval + все попытки + проверка схемы/цитат;
- **память**: `nvidia-smi` global 1 Гц (VRAM peak минус baseline после
  unload), `VmRSS`/`VmHWM` процессов Ollama runner 2 Гц, `/proc/meminfo`
  1 Гц (system RAM, swap delta), `/api/ps` size/size_vram → GPU-offload %;
- **ретраи/ошибки**: коды Day 28 (`invalid_json`, `schema_invalid`,
  `empty_answer`, `answered_without_sources`,
  `answered_without_verified_quotes`, `finish_length`), максимум 3 попытки;
  terminal-ошибки: timeout/transport/provider/model_missing/retrieval/
  `context_truncated`; `retry_exhausted` — не correct, но не terminal error;
- **контекст**: soft budget `num_ctx − num_predict`, hard limit `num_ctx`,
  `budget_exceeded` и `context_truncated` (включая native
  `prompt_eval_count`).

Всё, что попадает в `reports/*.json|md` и `ui/index.html`, не содержит текста
вопросов, ответов, цитат, prompt'ов и секретов. Текстовые private-артефакты
лежат только в `reports/private/` (git-ignored) и удаляются до финальной
проверки.

## Correctness

- **Headline** — `correct_manual/10`: слепая ручная разметка
  (`correct | partial | incorrect | wrong_abstain`), порядок items
  рандомизирован по `sha256(config_id + item_id)`, метки конфигураций скрыты
  до фиксации вердиктов. `wrong_abstain` и `retry_exhausted` не считаются
  correct (в headline оба — неверные ответы; различие — в review-notes).
- **Auto** — воспроизводимый прокси, не заменяющий ручную проверку:
  strict five-key schema + literal quotes + required-fact recall ≥ 0.8
  (+ нет truncation).
- Принудительный abstain Day 28 при слабом контексте (< 0.4) сохраняется: item
  не уходит в модель, считается wrong_abstain для всех конфигураций и исключён
  из model-effect дельт, но остаётся в знаменателе 10. В Day 29 forced abstain
  не сработал: все 10 control получили strong context (similarity 0.546–0.737).
- Wilson 95% CI считается и печатается; 1 вопрос = 10 п.п., значимость по
  одному item не заявляется. Выбор — по заранее зафиксированному правилу.

## Гейты и выбор

`G1` 10/10 + tag/digest; `G2` нет truncation; `G3` нет terminal errors;
`G4` VRAM ≤ 13926 MiB, system RAM ≤ 85%, swap ≤ 2 GiB, GPU-offload ≥ 99%;
`G5` format_ok ≥ 8/10; `G6` privacy (сканирование отчётов);
`G7` drift check `C1b` (correct равен, tok/s ±10%, VRAM ±5%).

Выбор: лексикографически максимизировать `correct_manual`, затем
`correct_auto`, затем минимизировать VRAM → RSS → TTFT p50, затем
максимизировать tok/s → минимизировать размер модели → id. Дополнительно
печатается **budget pick**: среди прошедших гейты и отстающих не более чем на
1 correct — минимальный VRAM, затем TTFT, затем tok/s. Решения по осям
(квантование, 2b vs 4b, 6144 vs 8192, compact prompt, memory trade-off)
печатаются с цифрами и причиной.

## Быстрый старт (Mac: без моделей)

Нужен только Node.js ≥ 22.

```bash
cd day29_local_llm_optimization
npm test                 # 77 тестов без Ollama/GPU/Java
npm run check            # syntax всех ESM-файлов
node src/cli.js validate --json
```

`validate` проверяет: sha256 matrix/evaluation, 10 control и их sha, оба prompt
файла, 139 chunks + `chunks.jsonl` sha, наличие frozen-модулей Day 28 и
побайтовое совпадение `strict-v1` с Day 28.

`preflight` (на машине прогона) дополнительно проверяет Ollama, GPU, теги и
digest моделей, snapshot контекста и готовность retrieval:

```bash
node src/cli.js preflight --json
node src/cli.js preflight --offline --json   # без запросов к Ollama
```

## Полный цикл на GPU VPS

Модели **не скачиваются** harness'ом: `ollama pull` — отдельный явный шаг
эксплуатации.

```bash
# 0. Модели (только на VPS)
ollama pull qwen3.5:4b-q4_K_M
ollama pull qwen3.5:4b-q8_0
ollama pull qwen3.5:2b-q4_K_M
ollama pull qwen3.5:2b-q8_0

# 1. Контекст retrieval снимается один раз и переигрывается всеми конфигурациями
export JAVA_HOME="$(/usr/libexec/java_home -v 21 2>/dev/null || echo /usr/lib/jvm/java-21-openjdk-amd64)"
node src/cli.js retrieve
# → reports/private/day29-context.json (10 вопросов, top-5, gold 10/10)

# 2. Все конфигурации в зафиксированном порядке C1,C2,C3,C4,C5,C6,C1b
node src/cli.js run --all --reset-private
# → reports/raw/<config>.json + reports/day29-items.json
#   + reports/day29-matrix.json + reports/day29-table.md + day29-table.json

# 3. (t4) слепая ручная разметка → verdicts → пересборка таблицы и UI
node src/cli.js verdict --config C1 --item q01 --verdict correct
node src/cli.js aggregate --verdicts reports/day29-verdicts.json
node src/cli.js table --rebuild --verdicts reports/day29-verdicts.json
npm run check:results    # независимый пересчёт из raw + сверка выбора
npm run build:ui         # ui/index.html из reports/day29-table.json

# 4. Приватность
node scripts/check-privacy.mjs --phase dev     # во время разметки
node scripts/check-privacy.mjs --phase final   # после удаления reports/private/
```

### Layout на VPS

По умолчанию Day 28 ищется как сестринский каталог
(`../day28_local_rag_minimal` от проекта Day 29). Если Day 28 лежит отдельно
(например, `/opt/day28` — корень проекта Day 28), задайте:

```bash
export DAY29_DAY28_ROOT=/opt/day28
# при необходимости:
export DAY29_INDEX_DIR=/opt/day28/public-index/data/index-s1
export DAY29_RUNNER_HOME=/opt/day28/runner
export DAY29_EMBEDDING_MODEL_PATH=/opt/models/bge-m3
export DAY29_MAVEN_REPO=/opt/day28/runner/.m2-local
export DAY29_OLLAMA_BASE_URL=http://127.0.0.1:11434
```

Если на VPS Java/Maven/bge-m3 недоступны, snapshot можно снять на другой
машине и перенести:

```bash
node src/cli.js retrieve --from-file /path/to/day29-context.json
```

Provenance (`host`, `createdAt`) сохраняется в snapshot и в отчёте: retrieval
одинаков для всех конфигураций, поэтому сравнение TTFT/tok/s остаётся
корректным, но `latency` содержит заимствованный `retrieval_ms`.

### Полезные флаги `run`

```text
--all | --config C1 --config C2   порядок всегда нормализуется к frozen order
--snapshot <file>                 другой snapshot (по умолчанию reports/private/…)
--retrieval java                  считать retrieval на месте, без snapshot
--out-dir <dir>                   куда писать raw (по умолчанию reports/raw)
--force                           перезаписать существующие raw
--limit N                         частичный smoke; selection будет невозможен
--append-private                  не очищать private answers перед прогоном
--base-url http://127.0.0.1:11434
--skip-aggregate                  только raw, без таблицы
```

## Read-only Day 28

Day 29 ничего не пишет в Day 21–Day 28. Используются только чтение и импорт
замороженных модулей:

- `day28_local_rag_minimal/public-index/datasets/control-questions.json`
  (sha256 `6ebb6f3a…`, ровно 10 control);
- `day28_local_rag_minimal/public-index/data/index-s1` (139 chunks, sha256
  `68154fb4…`);
- Day 28 runner (JDK 21 + Maven) — только для `retrieve`;
- frozen-модули Day 28 (`day28_local_rag_minimal/packages/dsh-day28-minimal-gateway/src/rag`)
  — strict schema, literal quotes, deterministic required-fact coverage,
  context similarity, user prompt/repair suffix. Это чистые ESM-модули без
  зависимостей; при отдельном layout их расположение задаётся через
  `DAY29_DAY28_ROOT`.

Проверка неизменности подложки:

```bash
node scripts/check-scope.mjs   # сверяет git status day21..day28 с baseline
```

Baseline зафиксирован на старте Day 29:
[`reports/day29-scope-baseline.json`](reports/day29-scope-baseline.json).

## API

Публичный JS API — [`src/index.js`](src/index.js): `openProject`,
`runMatrix`, `Scorer`, `OllamaClient`, `MemorySampler`, `aggregateMatrix`,
`renderTable`, `checkPrivacy` и др. CLI — тонкая обёртка над ним.

## Артефакты

| Файл | Содержимое | Коммитится |
|---|---|---|
| `reports/raw/<config>.json` | сырой прогон: items, память, provenance модели/GPU | нет (git-ignored) |
| `reports/day29-items.json` | 70 privacy-safe item-строк + вердикты | да |
| `reports/day29-matrix.json` | агрегаты, гейты, drift, выбор | да |
| `reports/day29-table.md` | автоматическая таблица + обоснование | да |
| `reports/day29-table.json` | модель для README/UI | да |
| `reports/day29-verdicts.json` | 70 ручных вердиктов (только id/вердикт) | да |
| `reports/day29-review-notes.md` | метод разметки + расхождения auto/manual | да |
| `Demo29.mov` | narrated slideshow 3:45 из реальных артефактов, не live recording | да |
| `VIDEO_SCRIPT.md` | сценарий, раскадровка, полный текст озвучки, сборка | да |
| `ui/index.html` | статическая таблица/выводы, без текстов и секретов | да |
| `reports/private/*` | текст ответов/цитат, snapshot контекста | **нет**, удалить до final |

`reports/day29-matrix.json` — источник чисел для README/UI; таблица
генерируется из него командой `table`, UI — командой `build:ui`, а не
пишется руками.

## Проверки (факт)

Выполнено на этой машине (Mac, без запуска моделей; raw-прогоны скопированы
с GPU VPS):

- `npm test` — **77/77** тестов: matrix/prompt/dataset hashes, Day 28
  совместимость, native-стрим (native tokens, TTFT, done_reason, HTTP/stream
  ошибки, unload), memory-парсеры и гейты, pipeline-ретраи/truncation/forced
  abstain, агрегаты/Wilson/выбор/оси, snapshot, privacy, CLI end-to-end на
  синтетических raw, e2e `run --all` на fake Ollama;
- `npm run check` — syntax ok;
- `node src/cli.js validate --json` — `ok:true`, 10 control, 7 конфигов,
  139 chunks, 2 prompt;
- `node src/cli.js aggregate --verdicts reports/day29-verdicts.json` —
  агрегаты пересчитаны из raw, selection `decided`, G7 pass;
- `node src/cli.js table --rebuild --verdicts reports/day29-verdicts.json` —
  таблица и JSON-модель пересобраны, privacy pass;
- `npm run check:results` — **348 проверок, 0 расхождений**: независимый
  пересчёт статусов/format/auto/retries/VRAM/RSS/RAM/swap/offload/TTFT
  p50/p95/gen tok/s/prompt tok/s/latency/promptTokensMax из `reports/raw/*.json`,
  сверка вердиктов/Wilson CI и повторный расчёт primary/budget по §9.1–9.2;
- `npm run build:ui` — UI собран из таблицы (7 конфигов, 70 item'ов,
  primary C4, budget C4, GPU total 16376 MiB); inline JSON/JS проверены
  `node --check`;
- `npm run build:video` — `Demo29.mov` собран из `day29-table.json` и
  `raw/C4.json` (8 слайдов, 225 с, H.264/AAC, SHA-256 в
  `reports/day29-video.json`); кадры и аудиодорожка проверены `ffmpeg`;
- `npm run check:video` — `Demo29.mov`/`VIDEO_SCRIPT.md` на месте, SHA-256,
  размер, длительность и 8 слайдов совпадают с `reports/day29-video.json`,
  дисклеймер «не live screen recording» сохранён;
- `node scripts/check-privacy.mjs --phase dev` — pass; `--phase final` — pass
  после удаления `reports/private/` (текстовые артефакты разметки не входят в
  публичную поставку; видео содержит только агрегаты);
- `node scripts/check-scope.mjs` — day21..day28 совпадают с baseline.

## Ограничения

- Модели не запускаются на Mac/CPU; benchmark — только GPU VPS.
- `correct_auto` — детерминированный лексический прокси, а не семантический
  судья; headline — manual. Auto занижает manual на 17/70 (см. review notes).
- Retrieval одинаков для всех конфигураций (snapshot), поэтому различия
  TTFT/tok/s относятся к генерации; retrieval_ms — provenance, не headline.
- `C1b` — только drift check, вне основной таблицы и выбора.
- `C6` (2b Q8_0) меняет две переменные и не используется для причинных
  выводов «одна переменная».
- C1 и C4 различаются на 68 MiB VRAM (1.7%) и −2.8% TTFT p50 — это в пределах
  drift-допуска; правило выбирает C4, но C1 (8192) равнозначна.
- C3 (2b Q4) отвечает верно на 5/10, но `format_ok=5/10` (G5 fail) — в деплой
  не идёт; вывод «2b хуже» относится к качеству+надёжности strict-формата.
- `n=10`: интервалы широкие, выбор — по pre-registered rule, не по p-value.
- Day 28 и Day 29 несравнимы напрямую: Day 28 GPU-таблица — semantic basis
  (4/10), импорт Day 28 — manual CPU (3/10); Day 29 C1 — новый прогон на GPU
  по этому протоколу, только он является базой для Δ.
