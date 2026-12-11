# Day 29 — сравнение локальной LLM: квантование, размер, контекст, prompt

Автоматически сгенерированная таблица harness Day 29. Headline-метрика — **correct_manual/10** (слепая ручная проверка); auto-колонка — детерминированный воспроизводимый прокси (strict format + required-fact recall), а не семантический судья.

Дата отчёта: 2026-12-11T19:27:12.532Z

## Provenance

| Поле | Значение |
|---|---|
| GPU | NVIDIA RTX A4000 · 16376 MiB · driver 595.45.04 |
| Ollama | 0.40.22 · base URL http://127.0.0.1:11434 |
| Node / OS | v22.24.0 · linux x64 |
| Индекс | s1 · 68154fb49c6b · 139 chunks |
| Dataset sha256 | 6ebb6f3a4001 |
| Matrix sha256 | cd9bead8093f |
| Evaluation sha256 | 5ef91fe76406 |
| Prompts | strict-v1: 97e3754b469d · strict-compact-v2: 500160f22747 |
| Retrieval | snapshot · cv8479809.novalocal (linux 6.8.0-106-generic) · snapshot 2026-12-11T18:40:27.617Z |
| Порядок прогонов | C1 → C2 → C3 → C4 → C5 → C6 → C1b |
| Пакетирование моделей | template/parameters layer совпадают у всех тегов |

## Итоговая таблица (вариант → quality / RAM / TTFT / tok/s)

| Config | Модель · квант | ctx | Prompt | correct_manual/10 | correct_auto/10 | VRAM peak, MiB | RSS peak, MiB | TTFT p50, ms | gen tok/s | Гейты | Решение |
|---|---|---|---|---|---|---|---|---|---|---|---|
| C1 | qwen3.5:4b-q4_K_M · Q4_K_M | 8192 | strict-v1 | 7/10 | 4/10 | 4068 | 4107 | 375 | 95.02 | G1–G5 pass | candidate |
| C2 | qwen3.5:4b-q8_0 · Q8_0 | 8192 | strict-v1 | 6/10 | 6/10 | 5818 | 4635 | 711 | 68.60 | G1–G5 pass | candidate |
| C3 | qwen3.5:2b-q4_K_M · Q4_K_M | 8192 | strict-v1 | 5/10 | 2/10 | 2512 | 2247 | 281 | 170.45 | G5 fail | excluded |
| C4 | qwen3.5:4b-q4_K_M · Q4_K_M | 6144 | strict-v1 | 7/10 | 4/10 | 4000 | 4102 | 365 | 94.58 | G1–G5 pass | primary |
| C5 | qwen3.5:4b-q4_K_M · Q4_K_M | 8192 | strict-compact-v2 | 5/10 | 2/10 | 4068 | 3934 | 713 | 95.30 | G5 fail | excluded |
| C6 | qwen3.5:2b-q8_0 · Q8_0 | 8192 | strict-v1 | 5/10 | 3/10 | 3216 | 2279 | 322 | 130.85 | G1–G5 pass | candidate |
| C1b | qwen3.5:4b-q4_K_M · Q4_K_M | 8192 | strict-v1 | 7/10 | 4/10 | 4068 | 4107 | 388 | 92.77 | drift (вне выбора) | candidate |

Wilson 95% CI для correct_manual/10: C1 0.397–0.892; C2 0.313–0.832; C3 0.237–0.763; C4 0.397–0.892; C5 0.237–0.763; C6 0.237–0.763. n=10: один вопрос = 10 п.п., интервал не делает разницу в 1 вопрос значимой.

## Полные метрики

| config_id | model_tag | quant | num_ctx | prompt_id | correct_manual/10 | correct_auto/10 | format_ok/10 | abstain/10 | retries | retry_exhausted | errors/10 | gpu_offload_pct | context_truncated/10 | vram_peak_mib | vram_delta_mib | rss_peak_mib | system_ram_peak_gib | ttft_p50_ms | ttft_p95_ms | gen_tps_mean | prompt_eval_tps_mean | latency_mean_ms | prompt_tokens_max | gates | decision |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| C1 | qwen3.5:4b-q4_K_M | Q4_K_M | 8192 | strict-v1 | 7/10 | 4/10 | 8/10 | 1/10 | 12 | 3 | 0/10 | 100.0% | 0/10 | 4068 | 4068 | 4107 | 7.11 | 375 | 919 | 95.02 | 5288.06 | 10212 | 3422 | G1–G5 pass | candidate |
| C2 | qwen3.5:4b-q8_0 | Q8_0 | 8192 | strict-v1 | 6/10 | 6/10 | 9/10 | 3/10 | 8 | 4 | 0/10 | 100.0% | 0/10 | 5818 | 5818 | 4635 | 6.91 | 711 | 904 | 68.60 | 4699.29 | 10663 | 3422 | G1–G5 pass | candidate |
| C3 | qwen3.5:2b-q4_K_M | Q4_K_M | 8192 | strict-v1 | 5/10 | 2/10 | 5/10 | 0/10 | 12 | 5 | 0/10 | 100.0% | 0/10 | 2512 | 2512 | 2247 | 5.42 | 281 | 359 | 170.45 | 9684.48 | 10710 | 3462 | G5 fail | excluded |
| C4 | qwen3.5:4b-q4_K_M | Q4_K_M | 6144 | strict-v1 | 7/10 | 4/10 | 8/10 | 1/10 | 12 | 3 | 0/10 | 100.0% | 0/10 | 4000 | 4000 | 4102 | 7.12 | 365 | 934 | 94.58 | 5325.70 | 10170 | 3422 | G1–G5 pass | primary |
| C5 | qwen3.5:4b-q4_K_M | Q4_K_M | 8192 | strict-compact-v2 | 5/10 | 2/10 | 7/10 | 2/10 | 10 | 4 | 0/10 | 100.0% | 0/10 | 4068 | 4068 | 3934 | 6.96 | 713 | 910 | 95.30 | 4297.12 | 7660 | 3337 | G5 fail | excluded |
| C6 | qwen3.5:2b-q8_0 | Q8_0 | 8192 | strict-v1 | 5/10 | 3/10 | 8/10 | 3/10 | 8 | 4 | 0/10 | 100.0% | 0/10 | 3216 | 3216 | 2279 | 5.33 | 322 | 400 | 130.85 | 10619.95 | 11013 | 3422 | G1–G5 pass | candidate |
| C1b | qwen3.5:4b-q4_K_M | Q4_K_M | 8192 | strict-v1 | 7/10 | 4/10 | 8/10 | 1/10 | 12 | 3 | 0/10 | 100.0% | 0/10 | 4068 | 4068 | 4107 | 7.16 | 388 | 1004 | 92.77 | 5024.05 | 10430 | 3422 | drift | candidate |

`vram_delta_mib` — прирост VRAM относительно baseline после unload (это и есть `vram_peak_mib`); `gen_tps` — `eval_count / eval_duration` из финального native-чанка Ollama; `latency_mean_ms` включает replay-retrieval и все попытки.

## Матрица по вопросам (privacy-safe)

Формат ячейки: `status · manual · a<попытки>/r<ретраи> · TTFT ms · gen tok/s · fact recall · auto · trunc`. Тексты вопросов, ответов и цитат в отчёте отсутствуют.

### C1 — baseline · qwen3.5:4b Q4_K_M · ctx 8192 · strict-v1

| Item | Результат |
|---|---|
| q01 | answered · correct · a1/r0 · 896 ms · 95.0 tok/s · fact 1.00 · auto yes · trunc no |
| q02 | answered · correct · a1/r0 · 932 ms · 95.0 tok/s · fact 1.00 · auto yes · trunc no |
| q03 | answered · correct · a1/r0 · 797 ms · 95.6 tok/s · fact 0.75 · auto no · trunc no |
| q04 | answered · correct · a3/r2 · 339 ms · 96.4 tok/s · fact 0.67 · auto no · trunc no |
| q05 | answered · correct · a2/r1 · 361 ms · 95.5 tok/s · fact 1.00 · auto yes · trunc no |
| q06 | error · incorrect · a3/r2 · 360 ms · 97.4 tok/s · fact 0.00 · auto no · trunc no |
| q07 | answered · correct · a3/r2 · 363 ms · 95.4 tok/s · fact 0.67 · auto no · trunc no |
| q08 | answered · correct · a2/r1 · 387 ms · 92.6 tok/s · fact 1.00 · auto yes · trunc no |
| q09 | error · incorrect · a3/r2 · 372 ms · 93.3 tok/s · fact 0.00 · auto no · trunc no |
| q10 | abstain · wrong_abstain · a3/r2 · 362 ms · 94.7 tok/s · fact 0.00 · auto no · trunc no |

### C2 — qwen3.5:4b Q8_0 · ctx 8192 · strict-v1

| Item | Результат |
|---|---|
| q01 | answered · correct · a1/r0 · 883 ms · 68.3 tok/s · fact 1.00 · auto yes · trunc no |
| q02 | answered · correct · a1/r0 · 918 ms · 68.3 tok/s · fact 1.00 · auto yes · trunc no |
| q03 | answered · correct · a1/r0 · 788 ms · 68.5 tok/s · fact 1.00 · auto yes · trunc no |
| q04 | error · incorrect · a3/r2 · 349 ms · 69.1 tok/s · fact 0.00 · auto no · trunc no |
| q05 | abstain · wrong_abstain · a3/r2 · 366 ms · 68.8 tok/s · fact 0.00 · auto no · trunc no |
| q06 | answered · correct · a1/r0 · 723 ms · 68.3 tok/s · fact 1.00 · auto yes · trunc no |
| q07 | abstain · wrong_abstain · a3/r2 · 353 ms · 68.7 tok/s · fact 0.00 · auto no · trunc no |
| q08 | answered · correct · a1/r0 · 711 ms · 68.7 tok/s · fact 1.00 · auto yes · trunc no |
| q09 | answered · correct · a1/r0 · 623 ms · 69.1 tok/s · fact 0.80 · auto yes · trunc no |
| q10 | abstain · wrong_abstain · a3/r2 · 366 ms · 68.7 tok/s · fact 0.00 · auto no · trunc no |

### C3 — qwen3.5:2b Q4_K_M · ctx 8192 · strict-v1

| Item | Результат |
|---|---|
| q01 | error · incorrect · a3/r2 · 179 ms · 169.2 tok/s · fact 0.00 · auto no · trunc no |
| q02 | error · incorrect · a3/r2 · 189 ms · 169.2 tok/s · fact 0.00 · auto no · trunc no |
| q03 | answered · correct · a1/r0 · 370 ms · 169.6 tok/s · fact 1.00 · auto yes · trunc no |
| q04 | answered · correct · a1/r0 · 281 ms · 172.0 tok/s · fact 0.67 · auto no · trunc no |
| q05 | answered · correct · a1/r0 · 314 ms · 170.4 tok/s · fact 0.75 · auto no · trunc no |
| q06 | error · incorrect · a3/r2 · 181 ms · 168.7 tok/s · fact 0.00 · auto no · trunc no |
| q07 | answered · correct · a2/r1 · 182 ms · 169.6 tok/s · fact 0.33 · auto no · trunc no |
| q08 | error · incorrect · a3/r2 · 172 ms · 170.8 tok/s · fact 0.00 · auto no · trunc no |
| q09 | answered · correct · a2/r1 · 215 ms · 170.6 tok/s · fact 1.00 · auto yes · trunc no |
| q10 | error · incorrect · a3/r2 · 187 ms · 170.0 tok/s · fact 0.00 · auto no · trunc no |

### C4 — qwen3.5:4b Q4_K_M · ctx 6144 · strict-v1

| Item | Результат |
|---|---|
| q01 | answered · correct · a1/r0 · 914 ms · 93.7 tok/s · fact 1.00 · auto yes · trunc no |
| q02 | answered · correct · a1/r0 · 944 ms · 94.2 tok/s · fact 1.00 · auto yes · trunc no |
| q03 | answered · correct · a1/r0 · 802 ms · 94.6 tok/s · fact 0.75 · auto no · trunc no |
| q04 | answered · correct · a3/r2 · 353 ms · 95.5 tok/s · fact 0.67 · auto no · trunc no |
| q05 | answered · correct · a2/r1 · 360 ms · 94.6 tok/s · fact 1.00 · auto yes · trunc no |
| q06 | error · incorrect · a3/r2 · 352 ms · 96.3 tok/s · fact 0.00 · auto no · trunc no |
| q07 | answered · correct · a3/r2 · 353 ms · 95.3 tok/s · fact 0.67 · auto no · trunc no |
| q08 | answered · correct · a2/r1 · 368 ms · 94.4 tok/s · fact 1.00 · auto yes · trunc no |
| q09 | error · incorrect · a3/r2 · 364 ms · 94.8 tok/s · fact 0.00 · auto no · trunc no |
| q10 | abstain · wrong_abstain · a3/r2 · 361 ms · 94.3 tok/s · fact 0.00 · auto no · trunc no |

### C5 — qwen3.5:4b Q4_K_M · ctx 8192 · strict-compact-v2

| Item | Результат |
|---|---|
| q01 | answered · correct · a1/r0 · 903 ms · 93.9 tok/s · fact 1.00 · auto yes · trunc no |
| q02 | answered · correct · a1/r0 · 913 ms · 94.5 tok/s · fact 0.67 · auto no · trunc no |
| q03 | error · incorrect · a3/r2 · 382 ms · 94.3 tok/s · fact 0.00 · auto no · trunc no |
| q04 | answered · correct · a3/r2 · 349 ms · 96.0 tok/s · fact 0.67 · auto no · trunc no |
| q05 | error · incorrect · a3/r2 · 361 ms · 95.3 tok/s · fact 0.00 · auto no · trunc no |
| q06 | abstain · wrong_abstain · a1/r0 · 713 ms · 98.4 tok/s · fact 0.00 · auto no · trunc no |
| q07 | answered · correct · a1/r0 · 609 ms · 95.0 tok/s · fact 0.67 · auto no · trunc no |
| q08 | answered · correct · a1/r0 · 713 ms · 94.8 tok/s · fact 1.00 · auto yes · trunc no |
| q09 | error · incorrect · a3/r2 · 350 ms · 95.0 tok/s · fact 0.00 · auto no · trunc no |
| q10 | abstain · wrong_abstain · a3/r2 · 365 ms · 94.7 tok/s · fact 0.00 · auto no · trunc no |

### C6 — qwen3.5:2b Q8_0 · ctx 8192 · strict-v1

| Item | Результат |
|---|---|
| q01 | answered · correct · a1/r0 · 413 ms · 130.2 tok/s · fact 0.67 · auto no · trunc no |
| q02 | abstain · wrong_abstain · a3/r2 · 182 ms · 130.4 tok/s · fact 0.00 · auto no · trunc no |
| q03 | answered · correct · a1/r0 · 375 ms · 129.9 tok/s · fact 1.00 · auto yes · trunc no |
| q04 | answered · correct · a1/r0 · 274 ms · 131.9 tok/s · fact 0.67 · auto no · trunc no |
| q05 | answered · correct · a1/r0 · 298 ms · 131.6 tok/s · fact 1.00 · auto yes · trunc no |
| q06 | abstain · wrong_abstain · a1/r0 · 350 ms · 130.3 tok/s · fact 0.00 · auto no · trunc no |
| q07 | abstain · wrong_abstain · a3/r2 · 167 ms · 131.9 tok/s · fact 0.00 · auto no · trunc no |
| q08 | answered · correct · a1/r0 · 345 ms · 130.7 tok/s · fact 1.00 · auto yes · trunc no |
| q09 | error · incorrect · a3/r2 · 166 ms · 130.6 tok/s · fact 0.00 · auto no · trunc no |
| q10 | error · incorrect · a3/r2 · 179 ms · 130.2 tok/s · fact 0.00 · auto no · trunc no |

### C1b — drift check · baseline · qwen3.5:4b Q4_K_M · ctx 8192 · strict-v1

| Item | Результат |
|---|---|
| q01 | answered · correct · a1/r0 · 952 ms · 91.8 tok/s · fact 1.00 · auto yes · trunc no |
| q02 | answered · correct · a1/r0 · 1032 ms · 91.9 tok/s · fact 1.00 · auto yes · trunc no |
| q03 | answered · correct · a1/r0 · 873 ms · 93.4 tok/s · fact 0.75 · auto no · trunc no |
| q04 | answered · correct · a3/r2 · 364 ms · 93.7 tok/s · fact 0.67 · auto no · trunc no |
| q05 | answered · correct · a2/r1 · 392 ms · 92.7 tok/s · fact 1.00 · auto yes · trunc no |
| q06 | error · incorrect · a3/r2 · 374 ms · 94.4 tok/s · fact 0.00 · auto no · trunc no |
| q07 | answered · correct · a3/r2 · 380 ms · 93.1 tok/s · fact 0.67 · auto no · trunc no |
| q08 | answered · correct · a2/r1 · 384 ms · 92.8 tok/s · fact 1.00 · auto yes · trunc no |
| q09 | error · incorrect · a3/r2 · 370 ms · 93.2 tok/s · fact 0.00 · auto no · trunc no |
| q10 | abstain · wrong_abstain · a3/r2 · 381 ms · 92.8 tok/s · fact 0.00 · auto no · trunc no |

## Гейты

| Config | G1 tag/digest | G2 context | G3 errors | G4 memory | G5 format | G6 privacy |
|---|---|---|---|---|---|---|
| C1 | pass | pass | pass | pass | pass | pass |
| C2 | pass | pass | pass | pass | pass | pass |
| C3 | pass | pass | pass | pass | fail | pass |
| C4 | pass | pass | pass | pass | pass | pass |
| C5 | pass | pass | pass | pass | fail | pass |
| C6 | pass | pass | pass | pass | pass | pass |

G7 (drift check): **pass** — C1b воспроизводит C1: correct равен, tok/s и VRAM в допуске

## Drift check C1 vs C1b

| Метрика | C1 | C1b | Δ | Допуск | Статус |
|---|---|---|---|---|---|
| correct_manual/10 | 7 | 7 | равно | равенство | pass |
| gen tok/s, mean | 95.02 | 92.77 | -2.37% | ±10% | pass |
| VRAM peak, MiB | 4068 | 4068 | +0% | ±5% | pass |

Итог drift check: **pass** — C1b воспроизводит C1: correct равен, tok/s и VRAM в допуске

C1b — drift check · baseline · qwen3.5:4b Q4_K_M · ctx 8192 · strict-v1 (вне основной таблицы и выбора).

## Выбор конфигурации

Статус выбора: **decided**

**Рекомендация:** C4 — qwen3.5:4b Q4_K_M · ctx 6144 · strict-v1. correct_manual 7/10 [95% CI 0.397–0.892], correct_auto 4/10, VRAM 4000 MiB, TTFT p50 365 мс, 94.58 tok/s.

**Бюджетный выбор (в пределах 1 correct от лидера):** C4 — VRAM 4000 MiB, TTFT p50 365 мс, 94.58 tok/s.

### Решения по осям

| Ось | Решение | Цифры | Правило / причина |
|---|---|---|---|
| quantization | Q4_K_M | qualityGainC2MinusC1=-1; correctC1=7; correctC2=6; vramDeltaMiB=1750; c2GatesPass=true | прирост качества -1 < +1 — точность не оправдывает VRAM |
| smallerModel | Q4_K_M_4b | correctC1=7; correctC3=5; lossC1MinusC3=2; vramRatioC3toC1=0.618; vramC1Mib=4068; vramC3Mib=2512 | 2b теряет >=2 correct — не замена 4b (меньшая модель теряет >=2 correct: на этой задаче она не замена 4b) |
| contextWindow | 6144 | correctC1=7; correctC4=7; contextTruncatedC4=0; vramC1Mib=4068; vramC4Mib=4000; ttftP50C1Ms=375 | 6144 не теряет correct и даёт выигрыш по VRAM или TTFT |
| prompt | strict-v1 | correctC1=7; correctC5=5; ttftP50C1Ms=375; ttftP50C5Ms=713; genTpsC1=95.02; genTpsC5=95.3 | compact-промпт теряет качество — остаётся strict-v1 |
| memoryTradeoff | compress_larger | correctC1=7; correctC3=5; correctC6=5; vramC1Mib=4068; vramC3Mib=2512; vramC6Mib=3216 | 4b Q4_K_M даёт >=+2 correct и занимает не более 2× VRAM — выгоднее сжимать большую модель |

### Обоснование

- Лучшая по правилу: C4 (qwen3.5:4b Q4_K_M · ctx 6144 · strict-v1) — correct_manual 7/10 [95% CI 0.397–0.892], correct_auto 4/10, VRAM 4000 MiB, TTFT p50 364.5 мс, 94.58 tok/s.
- quantization: Q4_K_M — прирост качества -1 < +1 — точность не оправдывает VRAM
- smallerModel: Q4_K_M_4b — 2b теряет >=2 correct — не замена 4b
- contextWindow: 6144 — 6144 не теряет correct и даёт выигрыш по VRAM или TTFT
- prompt: strict-v1 — compact-промпт теряет качество — остаётся strict-v1
- memoryTradeoff: compress_larger — 4b Q4_K_M даёт >=+2 correct и занимает не более 2× VRAM — выгоднее сжимать большую модель
- Исключены из выбора: C3 (G5: format_ok=5/10 < 8); C5 (G5: format_ok=7/10 < 8).

### Исключённые конфигурации

- C3: G5: format_ok=5/10 < 8
- C5: G5: format_ok=7/10 < 8

## Методика и ограничения

- Реальные прогоны выполняются только на GPU VPS (A4000 16 GB); CPU/Mac — только validate/preflight/retrieval, без измерения качества.
- Одна переменная за конфигурацию: квантование (C2), размер модели (C3), `num_ctx` (C4), system prompt (C5); C6 — supplementary trade-off (две переменные); C1b — drift check, вне основной таблицы.
- Контекст retrieval одинаков для всех конфигураций (snapshot/replay), поэтому различия в TTFT и tok/s относятся к генерации, а не к поиску.
- `correct_auto` — воспроизводимый прокси (strict schema + literal quotes + required-fact recall ≥ 0.8), он не заменяет ручную проверку; headline — manual.
- Слепая разметка: порядок items рандомизирован по sha256(config_id + item_id), метки конфигураций скрыты до фиксации вердиктов.
- Приватность: в этом отчёте нет текста вопросов, ответов, цитат, промптов и ключей; private-файлы существуют только на машине прогона и удаляются до финальной проверки.

