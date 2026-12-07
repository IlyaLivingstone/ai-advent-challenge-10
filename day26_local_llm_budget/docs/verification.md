# Day 26 — verification (t3/t6): фактические команды и результаты

Документ фиксирует, что именно запускал evaluator, с какими кодами возврата, какие числа получились
и какие отклонения/артефакты обнаружены. Все замеры — на этой машине, Ollama 0.21.2, CPU-only.
Текст промптов и ответов в документ не переносится: только ID, хэши и агрегаты.

## 0. Итог

- Основной прогон: `node src/cli.js bench --allow-download`, exit code **0**, длительность **63.4 мин**
  (из них скачивание `qwen2.5:14b` — **18.4 мин**, замеры — ~45 мин).
- Отчёты: `reports/day26-results.json` (валиден, `validateResults().ok === true`) и
  `reports/day26-benchmarks.md` (13 обязательных разделов + раздел 14 с пересчётом revalidate).
  После ремонта harness (t5) отчёты **перегенерированы из существующего JSON** командой
  `npm run revalidate` (t6); новый полный bench не запускался.
- Все три установленные модели получили полный cold/warm, S/L и quality-блок; 8b прошёл model sweep;
  для границы по размеру модели скачана ровно одна модель `qwen2.5:14b` (9.0 GB, разрешение
  пользователя), она же стала `smallestFailing` — но её полная загрузка не подтверждена
  (`loadConfirmed=false`, footprint 84.5% весов).
- Числовые границы: context `slowdownStart=512` (изолированный провал 1.8b; см. §6),
  `failureAt=16384` (8b, safety-guard); prompt-length `slowdownStart=512` (8b: TTFT 64.7 s уже на
  первой точке 512 — абсолютный критерий §5.8), `failureAt=2048` (8b timeout; 1.8b — slowdown 2048,
  timeout на 7000); model size `largestPassing=deepseek-r1:8b` (4.87 GiB весов),
  `smallestFailing=qwen2.5:14b` (8.37 GiB весов, safety-guard `swapDelta>2GiB`,
  `loadConfirmed=false` — верхняя граница по весам, не доказанный OOM).
- Cleanup выполнен: `/api/ps` пуст, `ollama runner` нет, `:3080` жив, `:3087` как и до замеров — down.
- `qwen2.5:14b` после замеров **не удалялась** (как требует контракт), занимает 9.0 GB на диске.

## 1. Окружение

```bash
ollama --version
ollama list
df -h /Users/krylov
sysctl -n vm.swapusage
vm_stat
```

Ключевой вывод:

| Проверка | Результат |
|---|---|
| Ollama CLI / API | `0.21.2` / `0.21.2` |
| Node.js | `v25.8.1` |
| ОС / хост | macOS 26.6.2 (25G83), MacBookPro16,1 |
| CPU | Intel Core i7-9750H, 6 физ. / 12 лог. ядер |
| RAM | 17 179 869 184 B (16 GiB) |
| GPU | AMD Radeon Pro 5300M 4 GB; `usedByOllama=false`, Ollama PROCESSOR = `100% CPU` |
| Swap на момент проверки | total 7168 MiB, used 5481 MiB |
| Свободный диск после замеров | 106 GiB |
| `ollama list` после замеров | `qwen2.5:14b`, `qwen:1.8b`, `qwen2.5-coder:3b`, `deepseek-r1:8b` |
| Сервер Ollama | запущен до harness (`serverPreexisting=true`), harness его не останавливал |

Baseline основного прогона (из `reports/day26-results.json`): occupied **9.11 GiB**,
swap **5516 MiB / 7168 MiB**, memory-free proxy **43.05%** (`(free+inactive+speculative)/ramTotal`).

## 2. Сборка и тесты

```bash
npm test
npm run check
```

Результат после всех правок harness:

- `npm test`: **49 pass, 0 fail** (offline, без Ollama; после t5/t6).
- `npm run check`: `check-syntax: 29 file(s) OK`.

## 3. Исправления harness, найденные при замерах

Замеры выявили два дефекта, из-за которых отчёт получал ложные `failed`/нулевые footprint. Правки
минимальные, в пределах `day26_local_llm_budget/`; тесты и syntax-check после них зелёные.

### 3.1. Unload незагруженной модели запускал её заново

`src/lib/bench.js`, `unloadAndBaseline()`. До правки harness всегда вызывал
`POST /api/generate {keep_alive:0}`. На Ollama 0.21.2 для модели, которой нет в памяти, такой вызов
мог поднять runner именно этой модели; `waitUnloaded(30 s)` не успевал, и блок получал
`status=failed`, `stopReason=model-not-unloaded` без единого замера (в run1 так пропал весь 8b).
После правки harness сначала смотрит `/api/ps`: если модели нет — unload не отправляется, а
ожидается только завершение чужого runner'а (до 20 s); если модель всё ещё в списке — поведение
прежнее. Это не меняет критерии и не «подгоняет» числа: 8b просто получает шанс измериться.

### 3.2. Сэмплер мог привязаться к ушедшему pid

`src/lib/sampler.js`, `_resolvePid()`. Раньше pid кэшировался навсегда; если runner успевал
перезапуститься, `footprint` мерился у мёртвого/чужого процесса (наблюдался пик 1.3 MiB для 8b).
Теперь pid перепроверяется на каждом тике и сбрасывается, если процесса больше нет. Это убирает
грубые артефакты, но не устраняет выбор «обёртки» вместо рабочего процесса в двух точках
prompt-length для 1.8b (см. §11).

## 4. Основной прогон

```bash
node src/cli.js bench --allow-download
```

- exit code **0**;
- `reports/day26-results.json` + `reports/day26-benchmarks.md`;
- `validateResults()`: `{"ok":true,"errors":[]}`;
- `truncatedByTimeBudget=false`;
- длительность 63.4 мин, из них pull `qwen2.5:14b` — 1103.7 s (18.4 мин);
- скачивание: `ollama pull qwen2.5:14b`, digest `7cdf5a0187d5...`, weights **8 988 110 688 B**
  (8.37 GiB / 9.0 GB), disk free 113.8 → 106.5 GiB;
- cleanup в JSON: `modelsUnloaded=true`, `runnerProcessesAfter=0`, `serverPreexisting=true`,
  `portsChecked={3080:"up",3087:"down"}`.

## 5. Ключевые замеры

### 5.1. Cold vs warm (S, num_ctx=4096, num_predict=128)

| model | cold load ms | cold gen tok/s | warm gen tok/s (median) | warm load ms | peak footprint | occupied peak (Δ) | swap Δ |
|---|---|---|---|---|---|---|---|
| qwen:1.8b | 1777 | 27.69 | 27.91 | 133 | 1949.4 MiB | 9.00 GiB (1.86) | 0 |
| qwen2.5-coder:3b | 2540 | 14.08 | 13.66 | 141 | 2129.6 MiB | 9.76 GiB (2.53) | 0 |
| deepseek-r1:8b | 3259 | 5.16 | 4.82 | 189 | 5738.9 MiB | 10.67 GiB (2.99) | 318 MiB |

Warm load 133–189 ms (< 500 ms), т.е. повторные вызовы заметно дешевле первого. Warm prompt tok/s
завышен кэшем префикса Ollama (warning `prompt_cache_likely`); для сравнения длин промптов
используются cold-значения.

### 5.2. Короткий S vs длинный L (L ≈ 1024 токена)

| model | S tokens | L tokens | S prompt tok/s → L prompt tok/s | Δ | S gen tok/s → L gen tok/s | Δ | L TTFT |
|---|---|---|---|---|---|---|---|
| qwen:1.8b | 42 | 1033 | 93.75 → 80.34 | −14.3% | 27.91 → 21.29 | −23.7% | 13.0 s |
| qwen2.5-coder:3b | 60 | 1053 | 45.45 → 32.91 | −27.6% | 13.66 → 11.15 | −18.4% | 32.2 s |
| deepseek-r1:8b | 33 | 1026 | 15.43 → 9.56 | −38.0% | 4.82 → 4.01 | −16.8% | 108.1 s |

Деградация prompt tok/s растёт с размером модели; у 8b длинный промпт уже даёт TTFT > 60 s, т.е.
формально «заметное торможение» по TTFT.

### 5.3. Context sweep (num_ctx), ось A

| model | footprint 512 → 32768 | gen tok/s диапазон | итог |
|---|---|---|---|
| qwen:1.8b | 1227 → 7273 MiB | 17.53–24.82 | все точки ok; после 2048 скорость возвращается к 22–25 |
| qwen2.5-coder:3b | 1928 → 3055 MiB | 9.64–12.64 | все точки ok, slowdown не достигнут |
| deepseek-r1:8b | 5133 → 7357 MiB | 2.76–3.68 | 512/1024/2048/4096/8192 ok; **16384 aborted** (`swapDelta>2GiB`, 2153.5 MiB) |

На 16384 у 8b зафиксирован safety-guard: литерального OOM/kill не было, но swap Δ превысил 2 GiB.
Точка 32768 после этого не проверялась по правилу «после первой плохой точки дальше не идти».

### 5.4. Prompt-length sweep, ось B (num_ctx=8192, num_predict=64)

| model | target | actual | TTFT | prompt tok/s | gen tok/s | status |
|---|---|---|---|---|---|---|
| qwen:1.8b | 512 | 523 | 9.6 s | 79.58 | 20.26 | ok |
| qwen:1.8b | 2048 | 2043 | 57.9 s | 36.78 | 9.89 | ok |
| qwen:1.8b | 4096 | 4063 | 219.9 s | 18.67 | 15.04 | ok |
| qwen:1.8b | 7000 | — | — | — | — | failed, timeout 300 s |
| deepseek-r1:8b | 512 | 516 | 64.7 s | 9.30 | 4.01 | ok |
| deepseek-r1:8b | 2048 | — | — | — | — | failed, timeout 300 s |

Для 1.8b slowdown фиксируется на 2048 (TTFT 57.9 s + падение gen до 48.8% от базы 512), отказ — на
7000 (timeout). Для 8b slowdown фиксируется уже на **512** (`slowdownStartPromptTokens=512`):
TTFT 64.7 s > 60 s — абсолютный критерий §5.8 применяется и к первой точке; 2048 не укладывается
в 300 s.

### 5.5. Quality (P1/P2/P3)

- qwen:1.8b — 3/3 pass;
- qwen2.5-coder:3b — 3/3 pass;
- deepseek-r1:8b — P2 и P3 pass; P1 `inconclusive` (`done_reason=length`, thinking-модель израсходовала
  `num_predict=512` на reasoning, пустой финальный ответ). Это не подгонялось: verdict оставлен
  `inconclusive`, как в контракте.

### 5.6. Model sweep

| model | weights | cold load | footprint | occupied peak (Δ) | swap Δ | gen tok/s | status |
|---|---|---|---|---|---|---|---|
| qwen:1.8b | 1.04 GiB | 1777 ms | 1949 MiB | 9.00 GiB (1.86) | 0 | 27.91 | ok |
| qwen2.5-coder:3b | 1.80 GiB | 2540 ms | 2130 MiB | 9.76 GiB (2.53) | 0 | 13.66 | ok |
| deepseek-r1:8b | 4.87 GiB | 3259 ms | 5739 MiB | 10.67 GiB (2.99) | 318 MiB | 4.82 | ok |
| qwen2.5:14b | 8.37 GiB | — | 7244 MiB | 13.52 GiB (2.25) | **2689 MiB** | — | aborted, safety-guard |

`qwen2.5:14b`: coldLoadMs отсутствует, footprint 7.24 GiB меньше весов 8.37 GiB (84.5%), поэтому полная загрузка **не подтверждена** (`loadConfirmed=false`); на первом же cold-запросе swap Δ превысил 2 GiB;
status=`aborted`, литерального OOM не наблюдалось. Следовательно, граница по критериям §5.9
(abort safety-guard) на этой машине лежит между 8b (4.87 GiB весов, проходит) и 14b (8.37 GiB весов);
это верхняя граница по весам, а не доказательство полной загрузки 14b. Context stress
для 14b не выполнялся, потому что core-точка уже `aborted`.

## 6. Как читать границы

- `boundaries.context.slowdownStartNumCtx=512` — это **минимум по трём моделям**, а не монотонная
  деградация: у 1.8b первые две точки (17.5 и 17.2 tok/s) ниже базы 27.9, затем 2048–32768 дают
  19.9–24.8. У 3b slowdown не достигнут ни на одной точке. У 8b провал на 1024 (2.76 tok/s) —
  изолированный, затем 3.33–3.68. Поэтому «границу по скорости контекста» на этой машине следует
  читать как «не достигнута до 32768 у 1.8b/3b; у 8b — RAM-guard на 16384», а не как «512 токенов
  уже медленно».
- `failureAtNumCtx=16384` — 8b, safety-guard по swap; KV-кэш + веса + baseline (9.1 GiB) не
  оставляют запаса. Это и есть измеренная граница «модель+контекст».
- `failureAtPromptTokens=2048` — худший случай (8b, timeout 300 s); у 1.8b отказ на 7000.
  `slowdownStartPromptTokens=512` — 8b: уже первая точка 512 даёт TTFT 64.7 s (>60 s); у 1.8b
  slowdown на 2048 (TTFT 57.9 s + падение gen); длинный промпт 1024 у 8b уже даёт TTFT 108 s.
  (После t5 абсолютный критерий применяется и к первой точке; см. §13.)
- `largestPassing=deepseek-r1:8b`, `smallestFailing=qwen2.5:14b` — измеренная граница по размеру
  модели. 8b — не «комфортная» модель: 4.82 tok/s warm, footprint 5.7 GiB, swap Δ 318 MiB, а при
  длинном промпте TTFT 108 s.
- Итог по бюджету железа: на 16 GiB с текущим baseline (~9 GiB занято DSH/системой) практический
  предел — 8b Q4_K_M (≈4.9 GiB весов); 14b (≈9 GiB весов) уже не проходит по swap. Контекст 16384
  для 8b — предел по RAM, а не по CPU; 1.8b/3b выдерживают 32768.

## 7. Контрольные и промежуточные прогоны

Основной отчёт — только run4. Остальные прогоны использовались для диагностики и в JSON не попали:

- **run1** (25.9 мин, до правок): 8b core упал как `model-not-unloaded`, model sweep дал ложный
  `smallestFailing=deepseek-r1:8b`; отчёт сохранён в `/tmp/day26-run1/`.
- **run2**: остановлен вручную после повторного ложного падения 8b; отчёт не записан.
- **run3** (26.9 мин, после первой версии правки): 3b core сорвался по `swapDelta>2GiB` из-за
  накопленного swap, 8b core — на long prompt; отчёт сохранён капитаном в
  `/tmp/day26-run3-backup/`.
- **Изолированный контроль 8b** (`--models deepseek-r1:8b --skip-*`, отдельный процесс): 8b
  полностью прошёл — cold load 4335 ms, cold gen 4.10 tok/s, warm gen 3.78 tok/s, warm load 238 ms,
  footprint 6 016 909 312 B (5.60 GiB), swap Δ 1 525 940 224 B (1.42 GiB); P2/P3 pass, P1
  inconclusive; CLI-проверка 8b упёрлась в 300 s (reasoning-модель), HTTP-проверка вернула пустой
  ответ. Это подтверждает: 8b работает, но находится на границе, и результат зависит от состояния
  swap/page cache. В run4 8b прошёл полностью, поэтому контроль в отчёт не включался.

## 8. Валидация артефактов

```bash
node -e "import('./src/lib/report.js').then(...validateResults...)"
grep -RniE "17 \* 23|quick brown fox|Local language models|sky is blue|Python function add" reports/
shasum -a 256 reports/day26-results.json reports/day26-benchmarks.md
```

- `validateResults`: `{"ok":true,"errors":[]}`;
- grep по характерным фразам промптов: **0 совпадений**;
- SHA256 run4:
  - `day26-results.json` — `b01b9e1a12d43b0aaabe4d5d2e1809d05c5d4f3a34e6d7b3fb6b6a17283cbad0`
  - `day26-benchmarks.md` — `abf32a9d3a9d1c61e86bb2cbdca4e25e4320b76e813602d0a9f96c15cbb67925`
    (с добавленным вручную разделом 14; хэш сгенерированной harness'ом версии до раздела 14 —
    `3b39d326882fdf3c61d49adc52768ad73a38607a05626cb22e705d2a5bfe0479`);
- JSON не содержит `promptText`/`responseText`/`thinking` (проверяется валидатором).

## 9. Cleanup и состояние после замеров

```bash
curl -s http://127.0.0.1:11434/api/ps          # {"models":[]}
pgrep -fl "ollama runner"                       # пусто
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3080   # 401 (жив)
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3087   # 000 (down, как и до замеров)
du -sk ~/.ollama/models/blobs                   # 16859088 KiB
df -h /Users/krylov                             # 106 GiB free
```

- `cleanup.modelsUnloaded=true`, `runnerProcessesAfter=0`;
- `:3080` отвечает (401 — auth), `:3087` не поднимался и не трогался;
- `qwen2.5:14b` оставлена на диске (9.0 GB), удаление не выполнялось.

## 10. Probe после скачивания 14b

```bash
npm run probe
```

- 4 модели: `qwen:1.8b` 1.043 GiB, `qwen2.5-coder:3b` 1.797 GiB, `deepseek-r1:8b` 4.867 GiB,
  `qwen2.5:14b` 8.371 GiB (weights 8 988 110 688 B);
- store: `uniqueBytes=17 263 655 955 B` (16.08 GiB), `duBlobsBytes=17 263 706 112 B`,
  расхождение **0.0003%** (≤1%);
- `qwen2.5:14b` context length = 32768 (в таблице 2 отчёта `ctx` пуст, потому что `/api/show`
  для неё вызывался только после pull; post-run probe это значение знает).

## 11. Ограничения, отклонения и известные артефакты

1. **Baseline памяти шумный**: DSH, Telegram-мост и swap уже занимают ~9 GiB; абсолютные значения
   occupied не эталон, сравнения — внутри одного прогона. Из-за этого safety-guard `swapDelta>2GiB`
   срабатывает недетерминированно: run3 и run4 при одном коде дали разный статус 3b/8b.
2. **Safety-guard — не OOM**: при `aborted` машина продолжала отвечать, литерального kill/OOM не
   было. В отчёте это записано как `aborted`, а не как доказанный OOM.
3. **Footprint в двух точках prompt-length 1.8b (512/2048) = 1.6 MiB — артефакт**: сэмплер
   привязался к короткоживущему процессу-обёртке, а не к рабочему runner'у. После t5 эти ячейки
   помечены `memorySource=footprint_unverified`, `peakModelFootprintBytes=null`, raw сохранён в
   `rawSampledFootprintBytes`, и исключены из RAM-выводов; валидные значения: cold S 1949 MiB,
   context 4096 — 1896 MiB, prompt-length 4096 — 2718 MiB.
4. **Store в таблице 1 отчёта — снимок на старте прогона** (3 модели, 7.71 GiB): 14b скачана уже
   после probe. Актуальный post-run probe — §10.
5. **14b context stress не снят**: core-точка 14b `aborted`, поэтому 8192/16384/32768 для неё не
   запускались. Зафиксирован abort по safety-guard; полная загрузка 14b не подтверждена
   (`loadConfirmed=false`), это верхняя граница по весам между 8b и 14b, а не доказанный OOM.
6. **Warm prompt tok/s** завышен кэшем префикса Ollama (`prompt_cache_likely`), поэтому S/L и
   prompt-length сравнения построены на cold-значениях.
7. **Page cache не сбрасывается без sudo**, поэтому «cold» — это `coldUnloaded`, а не гарантированно
   cold-from-disk; повторный cold может быть быстрее первого.
8. **Thermal drift**: final gen tok/s 1.8b 24.18 vs initial 27.91 (Δ13.4%), порог 20% не превышен;
   `thermalDrift=false`, но i7-9750H в MBP греется, и это ещё один источник разброса.
9. **14b осталась на диске** (9.0 GB) — это осознанно, по контракту; в `cleanup` она не выгружалась
   только потому, что не была загружена после abort (в `/api/ps` её не было).
10. **Видео не записано** — это открытый пункт сдачи (и после t3, и после t6); план демонстрации —
    в README. Код и отчёты готовы, но формат сдачи «видео + код» без видео не закрыт.

## 12. Воспроизведение

```bash
cd "day26_local_llm_budget"
npm test && npm run check
npm run probe
npm run ask -- --model qwen:1.8b --prompt "<P1>"
npm run bench -- --allow-download
npm run revalidate -- --in reports/day26-results.json --out-dir reports
npm run cleanup
```

Полный прогон на этой машине: ~45 мин без скачивания и ~63 мин с `qwen2.5:14b`; лимит suite —
120 мин. Повторный прогон может дать другой статус 8b/14b из-за состояния swap (см. §11.1);
именно поэтому в отчёте сохранены ошибки/abort'ы, а не только «успешные» точки.

## 13. Repair t5: пересчёт из уже собранных данных (F1–F5)

Полный 63-минутный прогон **не повторялся**. Вместо этого добавлен режим
`npm run revalidate -- --in reports/day26-results.json --out-dir reports` (алиас
`report-from-results`), который пересчитывает границы и оба отчёта из существующего JSON без
запросов к LLM. Команда выполнена 2026-12-07 после исправлений; `reports/day26-results.json` и
`reports/day26-benchmarks.md` обновлены, в JSON есть блок `revalidation`.

- **F1 (high):** первый пункт prompt-length теперь проверяется по абсолютным критериям §5.8
  (`checkSlowdown(point, baseline ?? {})`). Для 8b точка 512 токенов имеет TTFT 64 700 ms, поэтому
  `slowdownStartPromptTokens` стал **512** (было `null` из-за отсутствия baseline), в том числе
  `promptLengthByModel['deepseek-r1:8b'].slowdownStartPromptTokens=512`. Глобальная граница
  prompt-length: slowdownStart=512, failureAt=2048.
- **F2 (medium):** в `scenarios.modelSweep[]` добавлены явные признаки `coldLoadMs`,
  `footprintToWeightsRatio`, `footprintVsWeightsBytes`, `loadConfirmed`, `partialLoad`,
  `loadEvidence`. Для `qwen2.5:14b`: `coldLoadMs=null`, footprint 7 595 511 808 B < weights
  8 988 110 688 B (84.5%), `loadConfirmed=false`, `partialLoad=true`. В отчёте больше **не**
  утверждается, что 14b «загрузилась и укладывается в RAM»: это abort по safety-guard и верхняя
  граница по весам, а не доказанный OOM. Раздел 14 отчёта перегенерирован с этой формулировкой.
- **F3 (medium):** сэмплер сверяет pid с digest blob'а весов модели через `pgrep -f <weights-digest>`
  (fallback — только диагностический, footprint не доверяется); footprint меньше половины весов
  отбрасывается. В старых данных две точки 1.8b prompt-length 512/2048 (1 695 744 B) помечены
  `memorySource=footprint_unverified`, `peakModelFootprintBytes=null`, raw сохранён в
  `rawSampledFootprintBytes`; в таблице 7 они теперь «—». Точечный перемер 1.8b 512/2048 после
  исправления подтвердил привязку: `pidVerified=true`, footprint 2 848 944 128 / 2 850 062 336 B
  (совпадает по порядку с `/api/ps` 2.55 GB), `footprintVerified=true`; полный bench не запускался.
- **F4 (low):** `swapUsedPercent` считается от наблюдаемого пула
  `max(baseline swap total, peak used)` и ограничен 100%; старое значение 110.9% больше не
  эмитируется. Сырое отношение к baseline total удалено, чтобы не смешивать семантику; границы и
  safety-guard (swap Δ > 2 GiB) не менялись.
- **F5 (low):** безусловный `client.unload()` в конце `measurePoint` заменён на
  `unloadModelIfLoaded`: выгрузка выполняется только если `/api/ps` подтверждает загрузку модели,
  иначе harness ждёт завершения runner'ов и не поднимает новый runner ради выгрузки. То же
  применено к checks/core/cleanup.

Проверки t5: `npm test` — 49 тестов зелёные, `npm run check` — 29 файлов OK; `npm run revalidate`
на реальном JSON — exit 0, validation ok, missing=[]; `npm run bench -- --models qwen:1.8b
--skip-context --prompt-length-targets 512,2048 --skip-model-sweep --out-dir /tmp/t5-remeasure` —
точечный перемер (не полный прогон), exit 0, затем модели выгружены (`/api/ps` пуст).

## 14. Repair t6: перегенерация отчётов и провенанс

Новый полный `bench` **не запускался**. Отчёты перегенерированы только из уже собранного
`reports/day26-results.json`:

```bash
npm run revalidate -- --in reports/day26-results.json --out-dir reports
# exit 0, written=true, validation.ok=true, missing=[], changes:
#  - F2: qwen2.5:14b loadConfirmed=false
#  - F1: prompt-length slowdownStartPromptTokens=512
#  - F3: неподтверждённых footprint-точек: 2
#  - F4: swapUsedPercent пересчитан от observed pool (≤100%)
```

`revalidation.at` последнего пересчёта — **2026-12-07T19:56:17.918Z** (22:56 MSK). В JSON блок
`revalidation` содержит `source=day26-results.json`, `missingData=[]`, список изменений.
`npm test` — **49/49**, `npm run check` — **29 файлов OK**.

### 14.1. Что пересчитано, а что перемерено

- **Пересчитано из существующего JSON** (без запросов к LLM): границы context/prompt-length/model
  size, флаги `slowdown`/`slowdownReasons`, `promptLengthByModel`, признаки загрузки
  `loadConfirmed`/`partialLoad`/`footprintToWeightsRatio`, `swapUsedPercent`, верификация footprint,
  warnings. Исходные измерения (cold/warm, sweep-точки, quality, download) не менялись.
- **Перемерено точечно** (t5, не полный прогон): 1.8b prompt-length 512/2048 после фикса F3 —
  `pidVerified=true`, footprint 2 848 944 128 / 2 850 062 336 B. Это диагностический прогон; в
  `reports/day26-results.json` он **не включался**, чтобы не смешивать происхождение данных.
  Поэтому в отчёте у этих двух точек `peakModelFootprintBytes=null`, `memorySource=footprint_unverified`,
  и явно написано, что пик RAM для них **не подтверждён** (см. таблицу 7 и §14 в benchmarks.md).
- **Новый полный прогон не выполнялся**; `generatedAt`, `durationMs` и все сценарии — от run4.
- Правки t6 затронули только рендеринг отчётов (`src/lib/report.js`, `src/lib/revalidate.js`):
  шапка «Прогон начат…» + пояснение про `generatedAt`, сноска под таблицей 7 про неподтверждённый
  footprint, блок провенанса в §14. Сценарии, числа и границы не менялись.

### 14.2. Провенанс и времена (сверка с замечанием капитана)

- `generatedAt=2026-12-07T18:25:21.035Z` — это **время старта run4** (21:25:21 MSK), а не время
  записи отчёта. В шапке benchmarks.md теперь стоит «Прогон начат…» и пояснение.
- `durationMs=3 806 215` (63.4 мин) → финиш run4 ≈ **19:28:47.250Z** (22:28:47 MSK).
- `downloads[0]`: 19:09:53.794Z → 19:28:17.473Z (1103.7 s), то есть внутри интервала run4.
- Пересчёт границ — 19:56:17.918Z (22:56 MSK), уже после финиша run4.
- Таким образом `generatedAt` (старт) < download (внутри прогона) < финиш < revalidation —
  противоречия нет; прежняя путаница была из-за того, что `generatedAt` читался как «время отчёта».
  История run4 не переписывалась.

### 14.3. Проверка findings после перегенерации

- **F1 (closed):** `promptLengthByModel['deepseek-r1:8b'].slowdownStartPromptTokens=512` (TTFT
  64 700 ms > 60 s на первой точке), `qwen:1.8b=2048`; глобальный
  `slowdownStartPromptTokens=512`. Таблица 7, §9, §11 и §14 benchmarks.md согласованы с §5.8.
- **F2 (closed):** у `qwen2.5:14b` `coldLoadMs=null`, footprint 7 595 511 808 B < weights
  8 988 110 688 B (84.5%), `loadConfirmed=false`, `partialLoad=true`; в §8/§9/§14 отчёта
  сформулировано «полная загрузка не подтверждена, это верхняя граница по весам, а не OOM».
- **F3 (closed с явной оговоркой):** две точки 1.8b prompt-length 512/2048 имеют
  `peakModelFootprintBytes=null`, `memorySource=footprint_unverified`, raw 1 695 744 B; в таблице 7
  стоит «—», под таблицей и в §14 написано, что пик RAM не подтверждён и перемер t5 не включён.
- **F4 (closed):** максимум `swapUsedPercent` по всем точкам = **100**, значений >100 нет;
  `110.9%` осталось только как историческое упоминание в §13.
- **Открытый пункт сдачи:** видео не записано (см. §11.10); план — в README.

### 14.4. Состояние после t6

`revalidate` не загружает модели и не обращается к LLM: `/api/ps` пуст, `ollama runner` нет;
`:3080` жив, `:3087` down (как и до замеров). `qwen2.5:14b` по-прежнему на диске (9.0 GB),
новых скачиваний/установок не было. Коммитов нет.

SHA256 после последней перегенерации:

- `reports/day26-results.json` — `b93ec86ba0cb99534fbdbe40db9fcca644b2f584c4f6cdf6fa7ad2e29e8ea64a`
- `reports/day26-benchmarks.md` — `9ce3b274d71ea5615dd83623eef60ff761c6735817a2ba5d7c1400c8422ce2a4`
