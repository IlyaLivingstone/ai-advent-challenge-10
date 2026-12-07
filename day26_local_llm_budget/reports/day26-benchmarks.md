# Day 26 — локальная LLM и бюджет железа: замеры

Прогон начат: 2026-12-07T18:25:21.035Z; длительность: 63.4 мин.
`generatedAt` — время старта прогона, а не время записи отчёта; границы могли быть пересчитаны через `revalidate` (см. раздел 14).
Все числа получены на конкретной машине (см. таблицу 1); на других конфигурациях не воспроизводятся.

## 1. Окружение

| Параметр | Значение |
|---|---|
| Дата прогона | 2026-12-07T18:25:21.714Z |
| Ollama (CLI / API) | 0.21.2 / 0.21.2 |
| Node.js | v25.8.1 |
| ОС | macOS 26.6.2 (25G83) |
| Хост | MacBookPro16,1 |
| CPU | Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz |
| Ядра (физ./лог.) | 6 / 12 |
| RAM | 17179869184 B (16 GiB) |
| GPU | AMD Radeon Pro 5300M (4 GB); usedByOllama=false |
| Ollama PROCESSOR | 100% CPU |
| Свободный диск | 113.9 GiB |
| Swap baseline (used/total) | 5516 MiB / 7168 MiB |
| Occupied baseline | 9.11 GiB |
| Memory free proxy | 43.05% (vm_stat: (free+inactive+speculative)/ramTotal) |
| Сервер был запущен до harness | true |
| Model store (уникальные blob) | 7.71 GiB; du: 7.71 GiB; расхождение 0.0005% |

## 2. Размер файлов моделей

| model | parameters | quantization | ctx | weights B | aux B | unique total B | GiB | GB | ollama list | manifest path |
|---|---|---|---|---|---|---|---|---|---|---|
| qwen:1.8b | 2B | Q4_0 | 32768 | 1120235328 | 7953 | 1120243281 | 1.043 | 1.12 | 1.1 GB | /Users/krylov/.ollama/models/manifests/registry.ollama.ai/library/qwen/1.8b |
| qwen2.5-coder:3b | 3.1B | Q4_K_M | 32768 | 1929903072 | 9554 | 1929912626 | 1.797 | 1.93 | 1.9 GB | /Users/krylov/.ollama/models/manifests/registry.ollama.ai/library/qwen2.5-coder/3b |
| deepseek-r1:8b | 8.2B | Q4_K_M | 131072 | 5225373760 | 2287 | 5225376047 | 4.867 | 5.225 | 5.2 GB | /Users/krylov/.ollama/models/manifests/registry.ollama.ai/library/deepseek-r1/8b |
| qwen2.5:14b | 14.8B | Q4_K_M | — | 8988110688 | 13381 | 8988124069 | 8.371 | 8.988 | 9.0 GB | /Users/krylov/.ollama/models/manifests/registry.ollama.ai/library/qwen2.5/14b |

## 3. Cold vs warm

| model | prompt | prompt tokens | cold load ms | cold prompt tok/s | cold gen tok/s | cold TTFT ms | warm prompt tok/s median [min–max] | warm gen tok/s median [min–max] | warm TTFT ms | warm load ms | peak footprint MiB | occupied peak GiB (Δ) | swap Δ MiB | status |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| qwen:1.8b | S | 42 | 1777 | 93.75 | 27.69 | 2230 | 1166.67 [1024.39–1166.67] | 27.91 [26.98–27.96] | 178 [170–182] | 133 | 1949.4 | 9 (1.86) | 0 | ok |
| qwen2.5-coder:3b | S | 60 | 2540 | 45.45 | 14.08 | 3866 | 750 [722.89–789.47] | 13.66 [13.65–13.86] | 226 [219–226] | 141 | 2129.6 | 9.76 (2.53) | 0 | ok |
| deepseek-r1:8b | S | 33 | 3259 | 15.43 | 5.16 | 5831 | 154.93 [145.37–165.83] | 4.82 [4.69–4.95] | 815 [784–840] | 189 | 5738.9 | 10.67 (2.99) | 318 | ok |

Warm prompt tok/s может быть завышен кэшем префикса Ollama: первый вызов считается cold, последующие — warm. Для сравнения длин промптов используйте cold-значения (таблицы 5 и 7).

## 4. Качество ответов

| model | prompt ID | prompt hash (12) | tokens | completion tokens | done reason | verdict | note |
|---|---|---|---|---|---|---|---|
| qwen:1.8b | P1 | c4bb9a68ecea | 25 | 12 | stop | pass | expected value present |
| qwen:1.8b | P2 | d8e547cb6dcd | 21 | 168 | stop | pass | bullet markers: 3 |
| qwen:1.8b | P3 | 534666347ade | 29 | 94 | stop | pass | function signature and return present |
| qwen2.5-coder:3b | P1 | c4bb9a68ecea | 45 | 4 | stop | pass | expected value present |
| qwen2.5-coder:3b | P2 | d8e547cb6dcd | 42 | 65 | stop | pass | bullet markers: 3 |
| qwen2.5-coder:3b | P3 | 534666347ade | 49 | 17 | stop | pass | function signature and return present |
| deepseek-r1:8b | P1 | c4bb9a68ecea | 18 | 512 | length | inconclusive | empty response, thinking consumed num_predict |
| deepseek-r1:8b | P2 | d8e547cb6dcd | 15 | 368 | stop | pass | bullet markers: 3 |
| deepseek-r1:8b | P3 | 534666347ade | 22 | 307 | stop | pass | function signature and return present |

## 5. Короткий vs длинный промпт

| model | S tokens | S prompt tok/s | S gen tok/s | L tokens | L prompt tok/s | L gen tok/s | Δ prompt % | Δ gen % | peak footprint |
|---|---|---|---|---|---|---|---|---|---|
| qwen:1.8b | 42 | 93.75 | 27.91 | 1033 | 80.34 | 21.29 | -14.3% | -23.7% | 1949.4 |
| qwen2.5-coder:3b | 60 | 45.45 | 13.66 | 1053 | 32.91 | 11.15 | -27.6% | -18.4% | 2129.6 |
| deepseek-r1:8b | 33 | 15.43 | 4.82 | 1026 | 9.56 | 4.01 | -38% | -16.8% | 5738.9 |

Prompt tok/s для `L` взят из первого (cold) вызова этого промпта; warm-значения могут быть завышены кэшем префикса Ollama. Gen tok/s — медиана warm-прогонов.

## 6. Context sweep (num_ctx)

| model | num_ctx | prompt tokens | load ms | footprint MiB | /api/ps size MiB | occupied GiB (Δ) | swap Δ MiB | prompt tok/s | gen tok/s | TTFT ms | status | stop reason |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| qwen:1.8b | 512 | 42 | 3234 | 1227.3 | 991.7 | 7.26 (1.46) | 0 | 792.45 | 17.53 | 297 | ok | — |
| qwen:1.8b | 1024 | 42 | 2666 | 1322.6 | 1087.7 | 7.56 (1.43) | 0 | 700 | 17.21 | 285 | ok | — |
| qwen:1.8b | 2048 | 42 | 2631 | 1514.9 | 1279.7 | 7.81 (1.44) | 0 | 857.14 | 21.88 | 309 | ok | — |
| qwen:1.8b | 4096 | 42 | 2463 | 1895.8 | 1663.7 | 8.17 (1.88) | 0 | 954.55 | 19.93 | 223 | ok | — |
| qwen:1.8b | 8192 | 42 | 3194 | 2665 | 2431.7 | 9.19 (2.75) | 0 | 875 | 22.55 | 236 | ok | — |
| qwen:1.8b | 16384 | 42 | 4158 | 4199.6 | 3967.7 | 10.21 (3.74) | 743 | 1050 | 24.82 | 208 | ok | — |
| qwen:1.8b | 32768 | 42 | 7441 | 7273 | 7039.7 | 10.51 (3.51) | 116.3 | 1076.92 | 24.78 | 201 | ok | — |
| qwen2.5-coder:3b | 512 | 60 | 2641 | 1927.7 | 1852.8 | 9.93 (2.02) | 0 | 740.74 | 12.64 | 298 | ok | — |
| qwen2.5-coder:3b | 1024 | 60 | 2412 | 1945.5 | 1870.8 | 10.22 (2.09) | 0 | 714.29 | 11.98 | 265 | ok | — |
| qwen2.5-coder:3b | 2048 | 60 | 2763 | 1980.4 | 1906.8 | 10.51 (2.08) | 0 | 521.74 | 9.64 | 330 | ok | — |
| qwen2.5-coder:3b | 4096 | 60 | 2826 | 2045.9 | 1978.8 | 10.42 (1.83) | 0 | 638.3 | 10.41 | 312 | ok | — |
| qwen2.5-coder:3b | 8192 | 60 | 3126 | 2190.9 | 2122.8 | 10.53 (1.92) | 0 | 674.16 | 11.17 | 292 | ok | — |
| qwen2.5-coder:3b | 16384 | 60 | 3065 | 2477.5 | 2410.8 | 10.6 (2.16) | 0 | 681.82 | 11.5 | 291 | ok | — |
| qwen2.5-coder:3b | 32768 | 60 | 3460 | 3055.3 | 2986.8 | 10.47 (1.67) | 950.8 | 705.88 | 11.86 | 272 | ok | — |
| deepseek-r1:8b | 512 | 33 | 3060 | 5132.6 | 5146.1 | 10.24 (2.34) | 0 | 120.88 | 3.65 | 1022 | ok | — |
| deepseek-r1:8b | 1024 | 33 | 4324 | 5206.5 | 5218.6 | 10.57 (2.91) | 0 | 82.71 | 2.76 | 1670 | ok | — |
| deepseek-r1:8b | 2048 | 33 | 5377 | 5348.8 | 5363.6 | 12.04 (4.25) | 911 | 128.4 | 3.68 | 1008 | ok | — |
| deepseek-r1:8b | 4096 | 33 | 5252 | 5638.6 | 5653.6 | 10.45 (4.96) | 1365 | 127.91 | 3.59 | 1095 | ok | — |
| deepseek-r1:8b | 8192 | 33 | 5209 | 6213.3 | 6233.6 | 10.2 (4.24) | 0 | 102.48 | 3.33 | 1248 | ok | — |
| deepseek-r1:8b | 16384 | — | — | 7356.8 | 7393.6 | 12.65 (5.82) | 2153.5 | — | — | — | aborted | safety-guard: swapDelta>2GiB |

## 7. Prompt-length sweep

| model | num_ctx | target tokens | actual tokens | TTFT ms | prompt tok/s | gen tok/s | footprint MiB | status |
|---|---|---|---|---|---|---|---|---|
| qwen:1.8b | 8192 | 512 | 523 | 9620 | 79.58 | 20.26 | — | ok |
| qwen:1.8b | 8192 | 2048 | 2043 | 57886 | 36.78 | 9.89 | — | ok |
| qwen:1.8b | 8192 | 4096 | 4063 | 219897 | 18.67 | 15.04 | 2718.4 | ok |
| qwen:1.8b | 8192 | 7000 | — | — | — | — | 2718.8 | failed |
| deepseek-r1:8b | 8192 | 512 | 516 | 64700 | 9.3 | 4.01 | 6309.9 | ok |
| deepseek-r1:8b | 8192 | 2048 | — | — | — | — | 6301.6 | failed |

`—` в колонке footprint означает, что значение не подтверждено (`memorySource=footprint_unverified`) и в RAM-выводы не входит; сырое значение сохранено в JSON как `rawSampledFootprintBytes`.

## 8. Model sweep

| model | weights GiB | cold load ms | footprint MiB | occupied peak GiB (Δ) | swap Δ MiB | gen tok/s | status | reason |
|---|---|---|---|---|---|---|---|---|
| qwen:1.8b | 1.04 | 1777 | 1949.4 | 9 (1.86) | 0 | 27.91 | ok | — |
| qwen2.5-coder:3b | 1.8 | 2540 | 2129.6 | 9.76 (2.53) | 0 | 13.66 | ok | — |
| deepseek-r1:8b | 4.87 | 3259 | 5738.9 | 10.67 (2.99) | 318 | 4.82 | ok | — |
| qwen2.5:14b | 8.37 | — | 7243.6 | 13.52 (2.25) | 2689 | — | aborted | safety-guard: swapDelta>2GiB |

Признаки загрузки модели (footprint против весов); `loadConfirmed=false` означает, что полная загрузка не подтверждена:

- qwen:1.8b: coldLoadMs=1777, footprint/weights=182.5%, loadConfirmed=true
- qwen2.5-coder:3b: coldLoadMs=2540, footprint/weights=115.7%, loadConfirmed=true
- deepseek-r1:8b: coldLoadMs=3259, footprint/weights=115.2%, loadConfirmed=true
- qwen2.5:14b: coldLoadMs=null, footprint/weights=84.5%, loadConfirmed=false

## 9. Границы

| dimension | model | threshold | evidence | confidence | comment |
|---|---|---|---|---|---|
| context num_ctx | qwen:1.8b, qwen2.5-coder:3b, deepseek-r1:8b | 512 | таблица 6 | measured | — |
| context num_ctx | qwen:1.8b, qwen2.5-coder:3b, deepseek-r1:8b | 16384 | таблица 6 | measured | — |
| context num_ctx (extrapolation) | qwen:1.8b, qwen2.5-coder:3b, deepseek-r1:8b | — | прирост footprint на 1024 токена | not-measured | граница достигнута, экстраполяция не нужна |
| context prompt length | qwen:1.8b, deepseek-r1:8b | 512 | таблица 7 | measured | — |
| context prompt length | qwen:1.8b, deepseek-r1:8b | 2048 | таблица 7 | measured | — |
| model size | deepseek-r1:8b | weights 4.87 GiB | таблица 8 | measured | largestPassing |
| model size | qwen2.5:14b | weights 8.37 GiB | таблица 8 | measured | safety-guard: swapDelta>2GiB; loadConfirmed=false |
| model size (extrapolation) | — | — | формула | measured | граница по размеру модели зафиксирована по abort: qwen2.5:14b (coldLoadMs=null, footprint=7595511808 B, weights=8988110688 B, footprint/weights=84.5%, loadConfirmed=false); полная загрузка не подтверждена, поэтому это верхняя граница по весам, а не доказанный OOM |

## 10. Скачивание модели

| model | command | started | duration s | weights B | unique total B | disk free before/after | digest |
|---|---|---|---|---|---|---|---|
| qwen2.5:14b | ollama pull qwen2.5:14b | 2026-12-07T19:09:53.794Z | 1103.7 | 8988110688 | 8988124069 | 113.8 GiB / 106.5 GiB | 7cdf5a0187d5 |

## 11. Выводы

- CLI и HTTP: CLI ответил, HTTP API ответил; ответы не цитируются по условиям отчёта.
- Cold/warm снят для 3 из 3 конфигураций; warm load_duration — медиана по 3 прогонам.
- Качество: 8 pass из 9; провалы и inconclusive перечислены в таблице 4 без подгонки.
- Граница по контексту (num_ctx): slowdownStart = 512, failureAt = 16384.
- Граница по длине промпта: slowdownStart = 512, failureAt = 2048.
- Граница по размеру модели: largestPassing = deepseek-r1:8b, smallestFailing = qwen2.5:14b; confidence = measured; загрузка smallestFailing не подтверждена (loadConfirmed=false), это верхняя граница по весам, не доказанный OOM.
- Стоимость контекста видна в таблицах 6–7: footprint и TTFT растут с num_ctx/длиной промпта; сравнивать нужно внутри одного прогона. Warm prompt tok/s может быть завышен кэшем префикса Ollama — для длин промпта в таблицах 5 и 7 используются cold-значения.
- Ограничение методики: после выгрузки модели page cache ОС не сбрасывается без sudo, поэтому «cold» — это coldUnloaded, а не гарантированный cold-from-disk.
- CPU-only: Ollama в этой Intel-сборке показывает 100% CPU; GPU (если есть) не используется, поэтому числа зависят от CPU и памяти.
- Не проверено: другие машины, GPU-инференс, кванты кроме установленных, поведение при параллельных нагрузках.

## 12. Ограничения

- Результаты специфичны для этой машины, этой версии Ollama и CPU-only режима.
- Baseline памяти шумный (DSH и другие процессы); comparisons — внутри прогона, absolute occupied RAM не эталон.
- Swap на macOS динамический; интерпретировать только Δ. Если `swap used` достигал ≥95% total, это записано предупреждением, а не отказом: baseline swap на этой машине уже высок; отказ определяется Δ > 2 GiB и safety guard.
- Page cache может делать повторный cold быстрее; это помечено как coldUnloaded.
- Возможен thermal drift i7-9750H; см. блок drift в JSON.

## 13. Воспроизведение

```bash
npm test && npm run check
npm run probe
ollama run qwen:1.8b "<fixed prompt P1>"
npm run ask -- --model qwen:1.8b --prompt "<fixed prompt P1>"
npm run bench
npm run cleanup
```

Подробная методика: `docs/day26-contract.md`.

## 14. Пересчёт границ из day26-results.json (revalidate)

Сгенерировано revalidate в 2026-12-07T19:56:17.918Z без новых запросов к LLM; числа взяты из уже собранного JSON. Раздел не является результатом нового прогона.

- **Происхождение.** Исходные замеры — run4: `generatedAt`=2026-12-07T18:25:21.035Z — это время старта прогона, не время записи отчёта; финиш ≈ 2026-12-07T19:28:47.250Z, durationMs=3806215 (63.4 мин). Скачивание qwen2.5:14b: 2026-12-07T19:09:53.794Z → 2026-12-07T19:28:17.473Z (1103.7 s). Границы пересчитаны revalidate в 2026-12-07T19:56:17.918Z из этого JSON; новый полный bench не запускался, к LLM запросов не было.
- **Context num_ctx.** slowdownStart=512, failureAt=16384. По моделям: qwen:1.8b: slowdown=512, failure=—; qwen2.5-coder:3b: slowdown=—, failure=—; deepseek-r1:8b: slowdown=1024, failure=16384.
- **Prompt length.** slowdownStart=512, failureAt=2048. По моделям: qwen:1.8b: slowdown=2048, failure=7000; deepseek-r1:8b: slowdown=512, failure=2048. Абсолютный критерий TTFT>60 s применяется и к первой точке, поэтому 8b slowdown начинается с 512 токенов.
- **Model size.** largestPassing=deepseek-r1:8b, smallestFailing=qwen2.5:14b, confidence=measured.
  Для qwen2.5:14b: coldLoadMs=null, footprint=7595511808 B, weights=8988110688 B, footprint/weights=84.5%, loadConfirmed=false. Полная загрузка не подтверждена: footprint меньше весов или coldLoadMs отсутствует; abort по safety-guard нельзя выдавать за доказанный OOM, это верхняя граница по весам.
- **Footprint.** Исключены неподтверждённые значения: qwen:1.8b prompt target 512 (raw 1695744 B); qwen:1.8b prompt target 2048 (raw 1695744 B). Для RAM-выводов используются только verified footprint. Пик RAM для этих точек в отчёте **не подтверждён** (`peakModelFootprintBytes=null`). Точечный перемер t5 (1.8b, targets 512/2048) дал ~2.85 GB и подтвердил привязку pid, но был диагностическим и в results.json не включался, чтобы не смешивать происхождение данных.
- **Swap.** Проценты пересчитаны от наблюдаемого размера пула (max(baseline total, peak used)) и ограничены 100%; границы не менялись.
- **Ограничения.** Store в таблице 1 — снимок на старте; 14b скачана позже. Baseline памяти/swap шумный; повторный прогон может изменить статус 8b/14b.
