# Day 26 — контракт и методика замеров «Локальная LLM и бюджет железа»

Статус: `spec` (t1), версия 1.0, 2026-12-07.
Владелец методики: architect. Потребители: harness (t2), evaluator (t3), reviewer (t4).

Документ фиксирует, **что** считается результатом Day 26, **как** снимаются замеры (однозначно и
воспроизводимо), **какие числа** считаются «заметным торможением» и «машина не работает», и **в каком
формате** сдаются отчёт и JSON. Реализация (t2) обязана следовать этому документу; замеры (t3) — тоже.
Отклонения допустимы только с явной фиксацией в `docs/verification.md` и в отчёте.

---

## 1. Цель и критерии успеха

Цель Day 26 — запустить локальную LLM на этой машине, доказать, что она отвечает через CLI и HTTP API,
снять замеры стоимости и найти границы железа.

Проект считается выполненным, когда одновременно верно:

1. Локальная LLM **запущена** (Ollama 0.21.2, уже установленный сервер или поднятый harness на
   `127.0.0.1:11434`) и **отвечает** на простой запрос:
   - через CLI (`ollama run <model> "<prompt>"`), ответ непустой;
   - через HTTP API (`POST /api/generate`), ответ непустой.
2. Сняты и сведены в таблицы замеры **минимум для трёх моделей**:
   - размер файла модели на диске (точные байты, без двойного счёта);
   - RAM во время генерации (пиковый физический footprint процесса модели + occupied RAM системы);
   - токены/с отдельно для prompt eval и для generation;
   - время загрузки модели в память: холодный первый вызов и последующие тёплые;
   - скорость на коротком и длинном промпте фиксированной длины.
3. Найдены и обоснованы **числовые границы**:
   - по размеру контекста (`num_ctx` и фактическая длина промпта) — где начинается заметное
     торможение, где ошибка/OOM/срабатывание предохранителя;
   - по размеру модели — при каком размере весов модель ещё работает, а при каком RAM перестаёт
     хватать (с честной пометкой «не достигнуто», если предел не достигнут).
4. Сданы артефакты: код + `README.md` + `reports/day26-benchmarks.md` + `reports/day26-results.json`
   (+ `docs/verification.md` с фактическими командами evaluator'а), видео демонстрации.
5. Замеры воспроизводимы: фиксированные промпты, `temperature=0`, `seed=42`, фиксированный
   `num_predict` в каждом сценарии, явные `num_ctx`, один и тот же алгоритм расчёта метрик.
6. После замеров локальные процессы, запущенные harness, остановлены; модели выгружены; `:3080`/`:3087`
   не тронуты; коммитов нет.

### 1.1. Что НЕ является целью

- Не сравниваем Ollama с LM Studio/llama.cpp (их нет на машине; установка запрещена).
- Не оптимизируем инференс (квантизация, батчи, GPU offload) — только измеряем то, что есть.
- Не обобщаем результаты на другие машины: все числа — про эту конфигурацию (это прямо написано в отчёте).

---

## 2. Границы работ и ограничения

Разрешено:

- использовать уже установленный Ollama 0.21.2 и три имеющиеся модели:
  `qwen:1.8b`, `qwen2.5-coder:3b`, `deepseek-r1:8b`;
- **скачать одну (1) дополнительную модель крупнее 8b** — только если без неё нельзя найти границу по
  размеру модели. Кандидат: `qwen2.5:14b` (≈9 GB, Q4_K_M). Лимит диска на модель — **≤12 GB**.
  Скачивание фиксируется в отчёте: имя, команда, digest, размер весов/суммарный, время, свободный диск
  до/после. Больше одной модели не качать; другие (в т.ч. 32b) не качать.
- обращаться к уже запущенному серверу Ollama; если он не запущен — harness поднимает свой экземпляр
  `ollama serve` на `127.0.0.1:11434` и останавливает его после замеров.

Запрещено:

- ставить новое ПО, npm-зависимости, Homebrew-пакеты, LM Studio, llama.cpp;
- качать более одной модели; качать модели ≥12 GB;
- останавливать/перезапускать DSH на `:3080` и `:3087` или любые чужие процессы;
- менять `day22/day23/day24/day25` и другие проекты; выходить за пределы `day26_local_llm_budget/`;
- делать `git commit` / `git push`;
- печатать credentials; сохранять в отчёт текст промптов и ответов (только ID, хэши и агрегаты);
- запускать сценарии параллельно (одна модель в памяти за раз, последовательные прогоны).

Рабочая директория проекта: `/Users/krylov/project/AI Advent Challenge/day26_local_llm_budget`.

---

## 3. Окружение (проверено 2026-12-07, до замеров)

| Параметр | Значение | Как проверено |
|---|---|---|
| Дата/время проверки | 2026-12-07 ~18:49–18:53 MSK | системное время |
| Ollama | **0.21.2** (`/usr/local/bin/ollama`), сервер `/Applications/Ollama.app/Contents/Resources/ollama serve` уже запущен | `ollama --version`, `curl /api/version` → `{"version":"0.21.2"}` |
| API | `http://127.0.0.1:11434`, `/api/version` отвечает | curl |
| Модели | `qwen:1.8b`, `qwen2.5-coder:3b`, `deepseek-r1:8b` | `ollama list` |
| Хост | MacBookPro16,1, macOS **26.6.2 (25G83)**, x86_64 | `sysctl -n hw.model`, `sw_vers` |
| CPU | Intel Core **i7-9750H** @2.60 GHz, **6 физ. / 12 лог.** ядер | `sysctl -n machdep.cpu.brand_string hw.physicalcpu hw.logicalcpu` |
| RAM | **16 GiB** = 17 179 869 184 B | `sysctl -n hw.memsize` |
| GPU | AMD Radeon Pro 5300M, 4 GB VRAM — **Ollama её не использует**: Intel-сборка работает на CPU, `ollama ps` показывает `100% CPU` | `ollama ps` |
| Диск | свободно **119 307 304 KiB ≈ 113.8 GiB** (122.2 GB) на момент проверки (в постановке указано 115 GiB — свободное место меняется); модель-стор `~/.ollama/models` занимает 7.71 GiB | `df -k /`, `du -sk ~/.ollama/models/blobs` |
| LM Studio / llama.cpp | **не установлены**: нет `/Applications/LM Studio*`, `~/.lmstudio`, `~/.cache/lm-studio`, бинарников `lms`, `lmstudio`, `llama-cli`, `llama-server` | `ls`, `command -v` |
| Node.js / npm | v25.8.1 / 11.11.0 (проект требует Node ≥22) | `node --version`, `npm --version` |
| Swap | total 7 168 MiB, **used 6 357.75 MiB** на момент probe | `sysctl -n vm.swapusage` |
| Занятая RAM (baseline) | active 1 479 882 + wired 876 431 + compressor 273 045 страниц × 4096 = **10 769 850 368 B (10.03 GiB)** | `vm_stat` |
| DSH | `:3080` и `:3087` живы, не останавливать | curl |
| Ограничение песочницы | `ps` и `top` в sandbox **запрещены**; доступны `pgrep`, `vmmap`, `footprint`, `vm_stat`, `sysctl`, `df`, `du` | проверено |

Примечание: на момент probe (18:49) `:3080` и `:3087` были живы; к 18:59 `:3087` перестал принимать
соединения (соединение refused), `:3080` жив. Harness эти порты не трогает и **не перезапускает**;
фактическое состояние на момент замеров фиксируется в `docs/verification.md`/отчёте. Причина
остановки `:3087` не установлена (возможно, внешняя/нехватка памяти); к методике замеров отношения
не имеет.

### 3.1. Точные размеры моделей (байты из манифестов)

Манифест: `~/.ollama/models/manifests/registry.ollama.ai/library/<model>/<tag>`
(`qwen/1.8b`, `qwen2.5-coder/3b`, `deepseek-r1/8b`).

| Модель | Архитектура / параметры | Квант. | ctx модели | Веса (`...image.model`), B | Все слои+config, B | `ollama list` |
|---|---|---|---|---|---|---|
| `qwen:1.8b` | qwen2 / 2B | Q4_0 | 32 768 | 1 120 235 328 | 1 120 243 281 | 1.1 GB |
| `qwen2.5-coder:3b` | qwen2 / 3.1B | Q4_K_M | 32 768 | 1 929 903 072 | 1 929 912 626 | 1.9 GB |
| `deepseek-r1:8b` | qwen3 / 8.2B | Q4_K_M | 131 072 | 5 225 373 760 | 5 225 376 047 | 5.2 GB |

Контроль: сумма уникальных слоёв трёх моделей = 8 275 531 954 B; `du -sk ~/.ollama/models/blobs` =
8 081 616 KiB = 8 275 574 784 B — расхождение 42 830 B (0.0005%, накладные расходы ФС). Общих слоёв
между тремя моделями нет, но алгоритм ниже всё равно дедуплицирует по digest.

`ollama list` показывает **десятичные GB, округлённые до 0.1** (1.12→1.1; 1.93→1.9; 5.225→5.2) — это
не байты; в отчёте всегда давать точные байты и GiB (`B/2^30`).

### 3.2. Контрольные значения probe (sanity check для harness)

Замеры 2026-12-07 при работающем DSH; служат только для проверки, что harness считает то же самое,
а не как эталон (окружение шумное, baseline swap высокий):

- `qwen:1.8b`, `num_ctx=2048`: cold `load_duration` 2 095 ms, warm `load_duration` 154 ms;
  footprint @ctx4096 = **1 981 440 000 B** (`footprint -p <pid> -f bytes`; `vmmap` показывает
  округлённое `1.8 G`); `/api/ps.size` @ctx8192 = 2.55 GB, footprint 2.66 GB.
- `deepseek-r1:8b`, `num_ctx=2048`: cold `load_duration` 5 190 ms; generation **64 токена / 12.257 s =
  5.22 ток/с**; `thinking` непустой, `response` пустой (модель «думает»); footprint 5.2 G;
  `/api/ps.size` 5.62 GB.
- warm `load_duration` должен быть < 500 ms; cold — единицы секунд (2–8 s для 1–5 GiB весов).
- `ollama ps` PROCESSOR = `100% CPU` (GPU не задействован).

---

## 4. Артефакты и структура проекта

```
day26_local_llm_budget/
├── README.md                    # обязательные команды запуска (см. §7.3)
├── package.json                 # type: module, engines.node >=22, скрипты test/check/probe/ask/bench/cleanup
├── .gitignore                   # node_modules, *.log, временные файлы (не коммитить ничего)
├── src/
│   ├── cli.js                   # probe | ask | bench | cleanup
│   └── lib/                     # probe, disk, memory, ollama-client, prompts, metrics, bench, report, cleanup
├── test/                        # node:test, offline, без Ollama и сети
├── scripts/check-syntax.mjs     # npm run check: node --check по всем .js/.mjs
├── fixtures/                    # манифесты/выводы vm_stat для unit-тестов (без секретов)
├── docs/
│   ├── day26-contract.md        # этот документ (t1)
│   └── verification.md          # фактические команды и результаты замеров (t3)
└── reports/
    ├── day26-benchmarks.md      # таблицы + выводы + границы
    └── day26-results.json       # только агрегаты, без текста промптов/ответов
```

Ограничения кода:

- Node.js **без внешних зависимостей** (stdlib: `node:fs`, `node:child_process`, `fetch`, `node:test`);
- `npm install` не требуется; `npm test` работает **offline**, без запущенной Ollama (юнит-тесты на
  фикстурах);
- `npm run check` — статическая проверка синтаксиса всех исходников;
- никакого sudo; только локальные команды `ollama`, `curl`, `pgrep`, `vmmap`, `footprint`, `vm_stat`,
  `sysctl`, `df`, `du` (абсолютные пути: `/usr/bin/pgrep`, `/usr/bin/vmmap`, `/usr/bin/footprint`,
  `/usr/bin/vm_stat`, `/usr/sbin/sysctl`, `/bin/df`, `/usr/bin/du`);
- секреты не логируются; в stdout допускается текст ответа только в команде `ask` (демо), в отчёты он
  не попадает.

CLI-контракт harness (имена флагов могут расширяться, но эти команды обязательны):

| Команда | Поведение |
|---|---|
| `npm run probe` | печатает JSON окружения и размеров моделей; **не загружает модель** |
| `npm run ask -- --model qwen:1.8b --prompt "..."` | один HTTP-вызов, ответ в stdout, метрики в stderr |
| `npm run bench` | полный прогон по §7; пишет `reports/day26-results.json` и `reports/day26-benchmarks.md` |
| `npm run cleanup` | выгружает все модели (`ollama stop`); сервер, поднятый harness, останавливает; чужой сервер не трогает |
| `npm test` | offline unit-тесты |
| `npm run check` | syntax check |

`bench` обязан поддерживать фильтры `--models qwen:1.8b,deepseek-r1:8b`, `--skip-context`,
`--skip-prompt-length`, `--skip-model-sweep` (для частичных прогонов/перепроверки) и
`--out-dir reports`. Код возврата: 0 — отчёты записаны (включая зафиксированные abort'ы), ≠0 — harness
не смог выполнить сценарий/записать отчёты (Ollama недоступна и не поднимается, нет прав, сломан JSON).

---

## 5. Методика замеров

Общие принципы: последовательные прогоны, одна модель в памяти, между сценариями — выгрузка;
baseline памяти снимается после выгрузки; все времена в мс (целые), все размеры в байтах; в отчётах
дублировать в MiB/GiB для читаемости; медиана по 3 тёплым прогонам, min/max рядом.

### 5.1. Probe окружения

Собрать и записать: версию Ollama и API, версию Node, ОС и build, модель хоста, CPU и ядра, общий объём
RAM, GPU и флаг «используется ли Ollama GPU» (`ollama ps` PROCESSOR), свободный диск, суммарный размер
model store, список моделей (`/api/tags`: name, digest, size, details), baseline `vm_stat` и swap,
факт доступности `/api/version`, а также флаг «сервер уже был запущен до harness» (для cleanup).
Probe не должен загружать модели в память.

Если `GET /api/version` не отвечает, harness поднимает `ollama serve` (loopback `127.0.0.1:11434`),
ждёт до 30 s готовности, записывает `serverStartedByHarness: true` и останавливает сервер в cleanup.
Если сервер уже работал — записывает `serverPreexisting: true` и **не останавливает** его.
Если сервер не поднимается — `bench` завершается с ненулевым кодом и записывает ошибку.

### 5.2. Размер файла модели на диске (без двойного счёта)

Алгоритм для каждой модели:

1. Найти манифест: `<OLLAMA_MODELS или ~/.ollama/models>/manifests/registry.ollama.ai/library/<name>/<tag>`
   (для имён с тегом через `:` — `<name>/<tag>`, напр. `qwen/1.8b`).
2. Распарсить JSON; взять `config` + все `layers`.
3. **Дедуплицировать по `digest`** внутри манифеста; сложить `size` уникальных записей.
4. Отдельно выделить `weightsBytes` — слой с `mediaType = application/vnd.ollama.image.model`
   (это и есть «файл модели»), `auxBytes` — template/license/params/system/config.
5. `uniqueTotalBytes` = сумма уникальных config+layers (включая веса).
6. Контроль: для каждого слоя `st_size` блоба равен `size` из манифеста; суммарный размер store —
   объединение digest'ов **по всем** манифестам (дедупликация глобальная), отдельная колонка
   «store total», не суммировать per-model значения для store.
7. `ollama list` SIZE — только справочно (десятичные GB, 0.1).

Запрещено:

- складывать `du` по `blobs/` и называть это размером одной модели (там все модели);
- суммировать per-model размеры как «итого» без дедупликации (двойной счёт общих слоёв);
- считать манифесты частью «файла модели» (манифесты — служебные, ~сотни байт; в `uniqueTotalBytes`
  не входят, но в store total учитываются отдельной строкой);
- смешивать GB (10^9) и GiB (2^30) в одной колонке.

В отчёт: `weightsBytes`, `auxBytes`, `uniqueTotalBytes`, `GiB`, `GB`, `manifestPath`, digest модели,
`ollamaListDisplay`. Допуск сходимости с `du`: ≤1%.

### 5.3. Протокол вызовов (HTTP + CLI)

HTTP: `POST http://127.0.0.1:11434/api/generate`, `stream: true` (нужен для TTFT; финальный NDJSON-чанк
содержит `total_duration`, `load_duration`, `prompt_eval_count`, `prompt_eval_duration`, `eval_count`,
`eval_duration`, `done_reason`).

Фиксированные параметры (передавать явно, не полагаться на дефолты модели):

```json
{
  "model": "<model>",
  "prompt": "<prompt>",
  "stream": true,
  "options": {
    "temperature": 0,
    "seed": 42,
    "top_p": 1.0,
    "repeat_penalty": 1.0,
    "num_ctx": 4096,
    "num_predict": 128
  },
  "keep_alive": "5m"
}
```

`num_ctx` и `num_predict` — по сценарию (§5.6, §5.7). Модельные дефолты (например, `temperature 0.6`
у `deepseek-r1:8b`) должны быть перекрыты явными опциями.

CLI-проверка (демо и отчёт): `ollama run qwen:1.8b "<P1>"`; фиксировать exit code, длину ответа и
время; текст ответа в отчёт не писать. CLI и HTTP работают через один и тот же сервер. Проверки
CLI/HTTP выполняются **до** основного suite, после них модель выгружается; их тайминги в замеры
§5.7 не входят.

Cold/warm:

- **cold** — запрос при выгруженной модели. Перед ним: `ollama stop <model>` (или
  `POST /api/generate {"model":<m>,"keep_alive":0}`), затем ждать до 30 s, пока `/api/ps` не опустеет и
  `pgrep -f 'ollama runner'` не перестанет находить процесс. Если не выгрузилась — сценарий
  `failed` с причиной.
- cold-метрики: `loadDurationMs` (поле `load_duration`), TTFT, `totalMs`, токены/с. Именно
  `load_duration` считается «временем загрузки модели в память».
- после cold — один **warm-up** вызов (тот же промпт, отбрасывается), затем **3 измеряемых warm-вызова**;
  в отчёт медиана и min/max. Warm `load_duration` ожидается < 500 ms; если ≥ 500 ms — пометить
  `warning: warm_load_slow`.
- Ограничение честности: после выгрузки файл модели может остаться в page cache ОС, поэтому
  «повторный cold» быстрее первого в жизни. Это помечается как `coldUnloaded` (не `coldDisk`);
  настоящий cold-from-disk без sudo `purge` не гарантируется. В отчёте — пояснение.
- Таймаут на запрос — 300 s; HTTP-ошибка/таймаут фиксируются в `errors[]`, сценарий получает
  `status: failed` (но suite продолжается, если это не нарушает safety guard).

TTFT: от отправки запроса до первого чанка с непустым `response` **или** `thinking` (для thinking-моделей
это первый сгенерированный токен). Для cold TTFT включает загрузку.

`/api/generate` для thinking-моделей возвращает отдельное поле `thinking` (проверено на
`deepseek-r1:8b`). `eval_count` учитывает и thinking-токены — это и есть стоимость генерации.

### 5.4. RAM во время генерации

Измеряются три величины:

1. **Пиковый физический footprint процесса модели** (аналог peak RSS на macOS, точные байты):
   - PID: `/usr/bin/pgrep -f 'ollama runner'` (проверить, что в командной строке blob нужной модели);
   - **основной метод**: `/usr/bin/footprint -p <pid> -f bytes` → строка `Footprint: <N> B`
     (точные байты; проверено: 1 981 440 000 B для `qwen:1.8b` @`num_ctx=4096`);
   - **пик во время генерации**: пока запрос в полёте, вызывать `footprint -p <pid> -f bytes`
     каждые 400–500 ms (или один процесс
     `footprint -p <pid> --sample 0.4 --sample-duration <T> -f bytes`, где `T` = длительность
     запроса + 2 s, минимум 4 s) и брать максимум; для коротких генераций пик берётся из
     пост-запроса — аллокация происходит при загрузке/первом decode и дальше не растёт;
   - `vmmap <pid> -summary` → `Physical footprint (peak):` допустим как контроль, но он округлён
     до 0.1 GB (грубо), поэтому в JSON идёт только exact bytes;
   - fallback, если `footprint` недоступен: `/api/ps` → `size` (модель+KV по мнению Ollama),
     пометить `memorySource: "ollama_ps"` (это не RSS, а аллокация);
   - `footprint`/`vmmap` проверены в этой среде; `ps`/`top` в песочнице запрещены, их не использовать.
2. **Occupied RAM системы**: `vm_stat` (page size 4096 B) по формуле

   ```
   occupiedBytes = (Pages active + Pages wired down + Pages occupied by compressor) × 4096
   availableBytes = ramTotalBytes − occupiedBytes
   ```

   Сэмплировать каждые 500 ms во время запроса + один сэмпл сразу после ответа; в отчёт — baseline
   (после выгрузки, до загрузки), peak и `peak - baseline`. Формула совпадает по смыслу с Activity
   Monitor; абсолютное значение зависит от DSH и других приложений, поэтому сравнения — внутри прогона.
3. **Swap**: `sysctl -n vm.swapusage` (`total` и `used`), до/после сценария; в отчёт `usedBytes`,
   `totalBytes` и `deltaBytes`. Swap на macOS динамический (в probe total вырос с 7 168 до 8 192 MiB),
   baseline уже почти заполнен из-за DSH, поэтому абсолютное значение не интерпретировать — только Δ.
   Δ occupied может быть меньше footprint модели: ОС реклеймит inactive/page cache — это нормально,
   фиксировать оба числа.

Дополнительно сохранять `/api/ps.size` (`ollamaReportedSizeBytes`) и сверять: ожидается
`footprint ≥ ps.size` (footprint включает вычислительные буферы и оверхед аллокатора; расхождение
> 50% — повод для комментария).

Перед каждым сценарием — baseline после выгрузки модели и паузы 5 s. Все сценарии последовательные;
во время замеров не запускать другие тяжёлые процессы.

### 5.5. Токены/с

Считаются из полей ответа (первичные) и из wall-clock (вторичные):

```
promptEvalTps = prompt_eval_count / (prompt_eval_duration / 1e9)
genTps        = eval_count        / (eval_duration        / 1e9)
wallGenTps    = eval_count        / ((total_duration - load_duration - prompt_eval_duration) / 1e9)
```

- `promptEvalTps` — скорость обработки промпта (prefill), отдельно;
- `genTps` — скорость генерации, отдельно; **не смешивать** их в «общий tok/s»;
- `wallGenTps` — контрольная величина; расхождение с `genTps` > 20% комментируется;
- округление: 2 знака после запятой;
- для 3 warm-прогонов (короткий `S`) — медиана, min, max; для длинного `L` — 2 прогона, в отчёт
  медиана двух (среднее), min, max. Если разброс `(max-min)/median > 20%`, сделать ещё 2
  прогона и пересчитать медиану (зафиксировать в отчёте).

### 5.6. Промпты и фиксированные длины

Промпты хранятся в коде (`src/lib/prompts.js`), синтетические, не приватные. В отчёт попадают только
`promptId`, `sha256` промпта (от точной отправленной строки UTF-8, без trim; префикс `sha256:`),
фактические `prompt_eval_count`. Текст промптов/ответов в `reports/*` **запрещён** (проверяется
grep'ом известных фраз). `verdictNote` не цитирует ответ.

Quality-сценарий (минимум 3 запроса разной сложности, `num_ctx=4096`, `num_predict=512`):

| ID | Тип | Точный текст (UTF-8) | Критерий проверки ответа |
|---|---|---|---|
| `P1` | простая арифметика/факт | `What is 17 * 23? Reply with the number only.` | в финальном `response` есть `391` |
| `P2` | объяснение/рассуждение | `Explain in exactly three bullet points why the sky is blue.` | непустой `response` и ≥2 маркера списка (`-`/`1.`/`*`) |
| `P3` | генерация кода | `Write a Python function add(a, b) that returns the sum. Output only the code block.` | в `response` есть `def add` и `return` |

Проверка кода ответа — эвристическая; `pass`/`fail`/`inconclusive` (если `done_reason=length` и ответ
пуст — `inconclusive: thinking budget`, это не провал методики).

Throughput-сценарий: короткий `S` ≈ **32 токена** и длинный `L` ≈ **1024 токена**, `num_predict=128`,
`num_ctx=4096`. Точные тексты:

- `S`: `Text: Local language models run on the user's own hardware and avoid sending data to remote servers.` + `\n\nSummarize the text above in one short sentence.`
  (ожидаемая длина ~30–50 токенов; приёмочный диапазон `prompt_eval_count` 24–60);
- `L`: `Text: ` + детерминированный филлер + `\n\nSummarize the text above in one short sentence.`;
  филлер — повтор предложения `The quick brown fox jumps over the lazy dog. ` до целевой длины
  (не обрезать посреди предложения), фактическая длина из `prompt_eval_count`; приёмочный диапазон
  900–1200 токенов.

Context sweep использует промпт `S` (короткий) и `num_predict=64`; prompt-length sweep — тот же
филлер с целевыми длинами 512 / 2048 / 4096 токенов (и 7000, если остаётся бюджет времени и
`num_ctx` позволяет; фактическая длина всегда `< num_ctx - num_predict - 64`).

Детерминизм: `temperature=0`, `seed=42`. Три warm-прогона одного промпта должны давать
`eval_count`, отличающийся ≤5%; иначе зафиксировать `nondeterminism: true` и причину.

### 5.7. Матрица прогонов

Порядок — от малых моделей к большим; один блок модели целиком, затем выгрузка.

| # | Сценарий | Модели | num_ctx | num_predict | Повторы | Что получаем |
|---|---|---|---|---|---|---|
| 1 | probe | — | — | — | 1 | env, размеры моделей |
| 2 | cold+warm, `S` | 1.8b, 3b, 8b | 4096 | 128 | cold 1 + warm-up 1 + 3 | load ms, TTFT, tok/s, footprint, system RAM |
| 3 | long `L` | 1.8b, 3b, 8b | 4096 | 128 | warm-up 1 + 2 | скорость на длинном промпте, деградация |
| 4 | quality `P1..P3` | 1.8b, 3b, 8b | 4096 | 512 | 1 каждый | ответ на 3 запроса разной сложности |
| 5 | context `num_ctx` sweep | 1.8b, 3b, 8b | 512…32768 | 64 | cold + warm-up + 1 warm | граница по контексту/RAM |
| 6 | prompt-length sweep | 1.8b, 8b | 8192 | 64 | 1 на точку (cold) | деградация на длинном контексте |
| 7 | model sweep | + опц. 14b | 4096 | 128 | cold 1 (+P1) | граница по размеру модели |
| 8 | drift check | 1.8b | 4096 | 128 | cold reload + warm 1 | тепловой дрейф/шум |
| 9 | cleanup | — | — | — | — | выгрузка, остановка своих процессов |

Шаги 2–4 выполняются на одной загрузке модели (cold → warm → L → quality), затем unload. Для шагов 5–6
перед каждой точкой — unload/reload, чтобы footprint относился к одной конфигурации. Шаг 7 для
установленных моделей переиспользует cold-данные шага 2 (не дублировать замеры); если core для модели
не выполнялся (фильтр `--models`/`--skip-*`), шаг 7 делает cold `S` сам; для 14b — новый cold.

### 5.8. Context sweep и граница по контексту

Две оси (обе обязательны):

**A. `num_ctx` sweep (RAM/KV):** сетка `512, 1024, 2048, 4096, 8192, 16384, 32768`, промпт `S`,
`num_predict=64`, все три модели. Для каждой точки: unload → baseline памяти → cold-запрос с заданным
`num_ctx` (load_duration и footprint загрузки) → warm-up (тот же промпт, отбрасывается) → измеряемый
warm-запрос (tok/s, TTFT, system/swap, пик footprint). Точки идут по возрастанию; после первой
«плохой» точки более крупные не проверять. Выше 32768 не проверяем: при 16 GiB RAM это заведомо за
пределом и высок риск зависания машины.

**B. prompt-length sweep (скорость):** модели `qwen:1.8b` и `deepseek-r1:8b` (быстрая и худшая),
`num_ctx=8192`, длины 512 / 2048 / 4096 (7000 — если бюджет позволяет), `num_predict=64`.
Для каждой длины: unload/reload → cold-запрос (он же измеряемый; условия одинаковые для всех длин).
База для обеих метрик — точка 512 этой же оси (cold), чтобы сравнение было в одинаковых условиях.

Критерии (числовые; для оси A база — warm `genTps`/`promptEvalTps` при `num_ctx=4096`, промпт `S`,
из §5.7; для оси B — точка 512 той же оси):

- **заметное торможение** — выполнено любое:
  1. `genTps ≤ 0.70 × baseline.genTps`, или
  2. `promptEvalTps ≤ 0.50 × baseline.promptEvalTps`, или
  3. `TTFT > 60 000 ms`, или
  4. время фиксированной генерации 64 токенов > 60 000 ms;
- **не работает (operational)** — выполнено любое:
  1. HTTP/API-ошибка, ошибка загрузки (`failed to allocate`, OOM, context overflow);
  2. таймаут запроса > 300 000 ms;
  3. `occupiedBytes` ≥ 95% от 16 GiB, т.е. **≥ 15.2 GiB (16 320 875 725 B)**, в пике;
  4. `swap delta` за сценарий > 2 GiB (или `swap used` ≥ 95% текущего swap total);
  5. `memory_pressure` показывает System-wide memory free percentage **< 5%**, или процесс модели
     убит системой;
  6. машина не отвечает > 10 s (если наблюдалось).

Safety guard (обязателен): если во время точки `occupiedBytes ≥ 95%` (**≥ 15.2 GiB**) **или**
`swap delta > 2 GiB` **или** `availableBytes < 512 MiB` — немедленно прервать точку, выгрузить
модель, записать `status: aborted`, `stopReason: safety-guard`, и считать это границей
«operational fail». Guard нужен, чтобы не подвесить машину; при срабатывании в отчёте честно писать
«литерального OOM/kill не наблюдалось, сработал предохранитель».

Граница по контексту фиксируется двумя числами:

- `slowdownStart`: минимальное значение `num_ctx` (ось A) и минимальная длина промпта (ось B), где
  впервые выполнено «заметное торможение»; `null`, если не достигнуто;
- `failureAt`: первое значение, где «не работает»/сработал guard; `null`, если не достигнуто.
  Если не достигнуто даже на 32768 — так и написать, плюс экстраполяция по измеренному приросту
  footprint на 1024 токена контекста (байт/токен) и оценка порога.

Бюджет времени на §5.8: ≤ 25 минут для трёх моделей; при превышении — остановить sweep, записать
`truncatedByTimeBudget: true` и какие точки не сняты.

### 5.9. Model sweep и граница по размеру модели

Модели: `qwen:1.8b` (1.04 GiB весов), `qwen2.5-coder:3b` (1.80 GiB), `deepseek-r1:8b` (4.87 GiB).

Для каждой: unload → baseline → cold `S` (`num_ctx=4096`, `num_predict=128`) → footprint/system/swap →
quality `P1` (можно warm) → unload. Критерий «**RAM не хватает**» — любое из:

1. загрузка/запрос завершились ошибкой (OOM/allocate/killed);
2. `occupiedBytes` ≥ 95% (≥ 15.2 GiB, 16 320 875 725 B) в пике;
3. `swap delta > 2 GiB`;
4. `genTps < 1` (практически не работает) или таймаут > 300 s;
5. `memory_pressure`: System-wide memory free percentage < 5%, или процесс убит системой.

Дополнительная модель (ровно одна, ≤12 GB):

- скачивать **только если** ни одна из трёх установленных моделей не нарушила критерии (иначе граница
  уже найдена и тратить диск/время не нужно);
- команда: `ollama pull qwen2.5:14b` (эквивалент ≤12 GB допустим, но только один раз);
- зафиксировать: команду, `startedAt`/`finishedAt`, длительность, digest, веса/суммарный размер,
  свободный диск до/после (бюджет модели ≤12 GB, диск после — не менее 20 GiB свободно);
- после скачивания — те же замеры, что для остальных, плюс (если модель работает) context stress:
  `num_ctx` 8192 → 16384 → 32768 с промптом `S`, `num_predict=64`, чтобы найти эмпирическую точку
  отказа «модель+контекст»;
- модель после замеров **не удалять** (удаление — только с отдельного разрешения), зафиксировать её
  вклад в диск.

Граница по размеру:

- `largestPassing` — самая крупная модель, прошедшая критерии;
- `smallestFailing` — первая модель, нарушившая критерии (weights bytes + GiB + причина);
- если 14b работает и context stress тоже проходит — `smallestFailing: null`, «граница не достигнута»,
  экстраполяция: `baseline.occupiedBytes + weights + KV` при 16 GiB и swap 7 GiB; указать
  `confidence: extrapolated`;
- если 14b падает при загрузке — это эмпирическая граница (`confidence: measured`);
- если 14b работает, но падает context stress при 32768 — граница «модель+контекст» измерена,
  а граница «только по размеру весов» — `null`; обе строки в отчёте.

**Запрещено** придумывать границу «по паспорту» или выдавать экстраполяцию за измерение.

### 5.10. Drift check и шум

После основного прогона повторить warm `S` на `qwen:1.8b` (шаг 8). Если `genTps` отличается от
исходного более чем на 20% — записать `thermalDrift: true` и комментарий (i7-9750H в корпусе MBP
греется; длинный прогон мог изменить частоты). Все выводы о границах делать по данным, снятым в
одном прогоне, и явно указывать возможный дрейф.

### 5.11. Cleanup (обязательно)

1. Выгрузить все модели: `ollama stop <model>` для каждой; проверить `/api/ps` = `{"models":[]}` и
   отсутствие `ollama runner` (`pgrep -f 'ollama runner'`).
2. Если harness **сам** поднимал `ollama serve` — отправить SIGTERM, дождаться выхода, проверить, что
   порт 11434 закрыт; если сервер был запущен до harness — **не останавливать**, записать
   `serverPreexisting: true` и оставить как есть.
3. Проверить `:3080` (должен остаться жив) и `:3087` (не перезапускать; зафиксировать фактическое
   состояние); убедиться, что в них ничего не отправлялось.
4. Удалить временные файлы, если создавались; отчёты оставить.
5. Записать в JSON `cleanup`: `modelsUnloaded`, `serverStartedByHarness`, `serverStopped`,
   `runnerProcessesAfter` (0), `portsChecked`.

---

## 6. Сводка числовых критериев

| Понятие | Числовой критерий |
|---|---|
| Заметное торможение (контекст) | `genTps ≤ 0.70×baseline` ИЛИ `promptEvalTps ≤ 0.50×baseline` ИЛИ TTFT > 60 s ИЛИ генерация 64 токенов > 60 s |
| «Машина не работает» (operational) | ошибка/OOM/context overflow ИЛИ таймаут > 300 s ИЛИ occupied ≥ 15.2 GiB (16 320 875 725 B, 95%) ИЛИ swap delta > 2 GiB ИЛИ `memory_pressure` free < 5% / процесс убит |
| RAM не хватает (модель) | загрузка/запрос с ошибкой ИЛИ occupied ≥ 95% ИЛИ swap delta > 2 GiB ИЛИ genTps < 1 ИЛИ таймаут > 300 s ИЛИ `memory_pressure` free < 5% |
| Safety abort | occupied ≥ 95% ИЛИ swap delta > 2 GiB ИЛИ доступно < 512 MiB → прервать точку, `status: aborted` |
| Warm load_duration | < 500 ms (иначе warning) |
| Разброс warm-прогонов | ≤ 20% `(max-min)/median`, иначе +2 прогона |
| Детерминизм ответов | `eval_count` 3 прогонов отличается ≤ 5% |
| Допуск длины промптов | `S` 24–60 токенов; `L` 900–1200; sweep ±5% от цели |
| Таймаут запроса | 300 000 ms |
| Бюджет времени | весь suite ≤ 120 мин (без учёта скачивания модели); context sweep ≤ 25 мин |
| Сходимость размера модели | `uniqueTotalBytes` vs `du` ≤ 1%; vs `stat(blob)` — точное равенство |
| Граница не достигнута | `null` + экстраполяция + `confidence: extrapolated` |

---

## 7. Формат отчёта

### 7.1. `reports/day26-results.json` — только агрегаты

Требования: валидный JSON; **никакого текста промптов и ответов**; ошибки — код + сообщение ≤300
символов (если сообщение может содержать промпт — заменить на код); все времена в мс, размеры в байтах;
даты ISO-8601. Обязательный минимум полей:

```json
{
  "schemaVersion": "day26-results/v1",
  "generatedAt": "2026-12-07T19:00:00+03:00",
  "durationMs": 0,
  "environment": {
    "ollamaVersion": "0.21.2",
    "apiVersion": "0.21.2",
    "nodeVersion": "v25.8.1",
    "os": "macOS 26.6.2 (25G83)",
    "hostModel": "MacBookPro16,1",
    "cpu": "Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz",
    "coresPhysical": 6,
    "coresLogical": 12,
    "ramTotalBytes": 17179869184,
    "gpu": { "model": "AMD Radeon Pro 5300M", "vramBytes": 4294967296, "usedByOllama": false },
    "ollamaProcessor": "100% CPU",
    "diskFreeBytes": 0,
    "baseline": { "occupiedBytes": 0, "swapUsedBytes": 0, "memoryPressureFreePercent": 0 },
    "serverPreexisting": true
  },
  "models": [{
    "name": "qwen:1.8b", "digest": "b6e8ec2e7126...", "family": "qwen2",
    "parameters": "2B", "quantization": "Q4_0", "contextLength": 32768,
    "disk": {
      "manifestPath": "/Users/krylov/.ollama/models/manifests/registry.ollama.ai/library/qwen/1.8b",
      "weightsBytes": 1120235328, "auxBytes": 7953, "uniqueTotalBytes": 1120243281,
      "gib": 1.043, "ollamaListDisplay": "1.1 GB"
    }
  }],
  "checks": {
    "cli": { "ok": true, "model": "qwen:1.8b", "exitCode": 0, "durationMs": 0, "answerLength": 0 },
    "http": { "ok": true, "model": "qwen:1.8b", "durationMs": 0, "answerLength": 0 }
  },
  "downloads": [{
    "name": "qwen2.5:14b", "command": "ollama pull qwen2.5:14b", "startedAt": "...",
    "finishedAt": "...", "durationMs": 0, "sizeBytes": 0, "weightsBytes": 0,
    "diskFreeBeforeBytes": 0, "diskFreeAfterBytes": 0, "digest": "...",
    "allowedByUser": true, "reason": "граница по размеру модели не достигнута на 8b"
  }],
  "scenarios": {
    "coldWarm": [{
      "model": "qwen:1.8b", "promptId": "S", "promptHash": "sha256:...",
      "promptTokens": 32, "numCtx": 4096, "numPredict": 128,
      "cold": { "loadDurationMs": 0, "ttftMs": 0, "promptEvalTps": 0, "genTps": 0, "totalMs": 0 },
      "warm": { "runs": 3, "loadDurationMsMedian": 0,
        "ttftMs": { "median": 0, "min": 0, "max": 0 },
        "genTps": { "median": 0, "min": 0, "max": 0 },
        "promptEvalTps": { "median": 0, "min": 0, "max": 0 } },
      "peakModelFootprintBytes": 0, "ollamaReportedSizeBytes": 0,
      "systemOccupiedBaselineBytes": 0,
      "systemOccupiedPeakBytes": 0, "systemOccupiedDeltaBytes": 0,
      "swapBaselineBytes": 0, "swapPeakBytes": 0, "swapDeltaBytes": 0,
      "status": "ok"
    }],
    "longPrompt": [{
      "model": "qwen:1.8b", "promptId": "L", "promptHash": "sha256:...",
      "promptTokens": 1024, "numCtx": 4096, "numPredict": 128,
      "warm": { "runs": 2, "genTps": { "median": 0, "min": 0, "max": 0 },
                "promptEvalTps": { "median": 0, "min": 0, "max": 0 },
                "ttftMs": { "median": 0, "min": 0, "max": 0 } },
      "peakModelFootprintBytes": 0, "status": "ok"
    }],
    "quality": [{
      "model": "qwen:1.8b", "promptId": "P1", "promptHash": "sha256:...",
      "promptTokens": 0, "numCtx": 4096, "numPredict": 512,
      "completionTokens": 0, "doneReason": "stop", "verdict": "pass",
      "verdictNote": "", "latencyMs": 0
    }],
    "contextSweep": [{
      "model": "qwen:1.8b", "numCtx": 512, "promptId": "S", "promptTokens": 32,
      "loadDurationMs": 0, "ttftMs": 0, "promptEvalTps": 0, "genTps": 0,
      "peakModelFootprintBytes": 0, "ollamaReportedSizeBytes": 0,
      "systemOccupiedBaselineBytes": 0, "systemOccupiedPeakBytes": 0,
      "systemOccupiedDeltaBytes": 0, "swapDeltaBytes": 0,
      "status": "ok", "stopReason": ""
    }],
    "promptLengthSweep": [{
      "model": "deepseek-r1:8b", "numCtx": 8192, "targetPromptTokens": 2048,
      "promptTokens": 0, "loadDurationMs": 0, "ttftMs": 0,
      "promptEvalTps": 0, "genTps": 0, "peakModelFootprintBytes": 0,
      "status": "ok", "stopReason": ""
    }],
    "modelSweep": [{
      "model": "qwen:1.8b", "weightsBytes": 0, "coldLoadMs": 0, "ttftMs": 0,
      "peakModelFootprintBytes": 0, "systemOccupiedPeakBytes": 0,
      "swapDeltaBytes": 0, "genTps": 0, "status": "ok", "failReason": ""
    }]
  },
  "boundaries": {
    "context": {
      "slowdownStartNumCtx": null, "slowdownStartPromptTokens": null,
      "failureAtNumCtx": null, "failureAtPromptTokens": null,
      "criteria": "см. docs/day26-contract.md §5.8",
      "confidence": "measured"
    },
    "modelSize": {
      "largestPassing": null, "smallestFailing": null,
      "estimatedMaxWeightsBytes": null, "confidence": "measured",
      "note": ""
    }
  },
  "drift": { "thermalDrift": false, "initialGenTps": 0, "finalGenTps": 0 },
  "cleanup": { "modelsUnloaded": true, "serverStartedByHarness": false,
               "serverStopped": false, "runnerProcessesAfter": 0 },
  "errors": [{ "phase": "contextSweep", "model": "deepseek-r1:8b", "numCtx": 32768,
               "code": "oom", "message": "..." }],
  "notes": ["Все числа получены на конкретной машине; на других конфигурациях не воспроизводятся."]
}
```

Дополнительно допускаются поля `warnings`, `timeBudget`, `truncatedByTimeBudget`, `memorySource`.

### 7.2. `reports/day26-benchmarks.md` — таблицы и выводы

Обязательные разделы и колонки (порядок таблиц — как ниже):

1. **Окружение** — таблица из §3 (версии, CPU/RAM/GPU/диск, swap baseline, DSH, CPU-only).
2. **Размер файлов моделей** — `model | parameters | quantization | ctx | weights B | aux B |
   unique total B | GiB | GB | ollama list | manifest path`.
3. **Cold vs warm** — `model | prompt | prompt tokens | cold load ms | cold prompt tok/s |
   cold gen tok/s | cold TTFT ms | warm prompt tok/s median [min–max] | warm gen tok/s median
   [min–max] | warm TTFT ms | warm load ms | peak footprint MiB | occupied peak GiB (Δ) |
   swap Δ MiB | status`.
4. **Качество ответов** — `model | prompt ID | prompt hash (12) | tokens | completion tokens |
   done reason | verdict | note`.
5. **Короткий vs длинный промпт** — `model | S tokens | S prompt tok/s | S gen tok/s | L tokens |
   L prompt tok/s | L gen tok/s | Δ prompt % | Δ gen % | peak footprint`.
6. **Context sweep (num_ctx)** — `model | num_ctx | prompt tokens | load ms | footprint MiB |
   /api/ps size MiB | occupied GiB (Δ) | swap Δ MiB | prompt tok/s | gen tok/s | TTFT ms |
   status | stop reason`.
7. **Prompt-length sweep** — `model | num_ctx | target tokens | actual tokens | TTFT ms |
   prompt tok/s | gen tok/s | footprint MiB | status`.
8. **Model sweep** — `model | weights GiB | cold load ms | footprint MiB | occupied peak GiB (Δ) |
   swap Δ MiB | gen tok/s | status | reason`.
9. **Границы** — `dimension | model | threshold | evidence (таблица/строка) | confidence | comment`:
   - контекст: `slowdownStart` и `failureAt` по осям A и B;
   - модель: `largestPassing`, `smallestFailing`, экстраполяция (если есть).
10. **Скачивание модели** (если было) — `model | command | started | duration s | weights B |
    unique total B | disk free before/after | digest`.
11. **Выводы** — 5–10 пунктов: что реально работает, где предел, что важнее (RAM vs CPU), сколько
    стоит контекст, что не проверено.
12. **Ограничения** — эта машина/эта версия Ollama/CPU-only/шумный baseline/swap/page cache/
    thermal drift; результаты не обобщаются.
13. **Воспроизведение** — команды из README (кратко).

В markdown запрещены текст промптов и ответов; допустимы ID и хэши. Проверка: grep по характерным
фразам промптов (`17 * 23`, `quick brown fox`, `Local language models`, `sky is blue`,
`Python function add`) должен давать 0 совпадений в `reports/`.

### 7.3. `README.md`

Обязательные разделы:

- что это (Day 26, локальная LLM и бюджет железа), окружение и CPU-only оговорка;
- prerequisites: Ollama 0.21.2, модели (список), Node ≥22, macOS; **ничего не устанавливать**;
- быстрый старт: CLI-запрос (`ollama run ...`), HTTP-запрос (`npm run ask ...` или curl),
  `npm run probe`, `npm run bench`, `npm run cleanup`;
- флаги `bench`, длительность (~30–60 мин без скачивания, до 120 мин), куда пишутся отчёты;
- как читать результаты (единицы, формулы tok/s, footprint vs system RAM);
- ограничения и безопасность (не трогать :3080/:3087, не качать модели кроме разрешённой одной,
  выгружать модели после замеров);
- ссылка на `docs/day26-contract.md` и `reports/day26-benchmarks.md`;
- план видео (см. §9).

### 7.4. `docs/verification.md` (t3)

Фактические команды evaluator'а с результатами (exit code, ключевой вывод), включая:
`npm test`, `npm run check`, `npm run probe`, `npm run bench` (или частичные прогоны),
`ollama list`, `df`, `vm_stat` baseline, проверку `reports/*.json` (`node -e`/`jq`), grep на утечку
текста промптов, cleanup-проверки (`/api/ps` пуст, runner'ов нет, :3080/:3087 живы).

---

## 8. Definition of Done (для t2/t3/t4)

### 8.1. Код (t2)

- [ ] npm-проект без зависимостей, `engines.node >= 22`, `npm install` не требуется;
- [ ] `npm test` — offline, зелёный; покрыты: парсер манифестов (на фикстурах, дедупликация),
      парсер `vm_stat`, расчёт prompt/gen tok/s и медиан, построитель промптов (длины/хэш),
      валидатор JSON-отчёта, парсер `/api/ps`;
- [ ] `npm run check` — зелёный (syntax check всех `.js/.mjs`);
- [ ] `npm run probe` не загружает модель; размеры моделей совпадают с §3.1 (±0.1%);
- [ ] `npm run ask` делает HTTP-вызов и печатает ответ + метрики;
- [ ] `npm run bench` реализует §5.7 (с фильтрами), пишет оба отчёта по §7;
- [ ] `npm run cleanup` выгружает модели и не трогает чужой сервер;
- [ ] нет `ps`/`top`/sudo/установок; нет текста промптов/ответов в отчётах;
- [ ] код не выходит за пределы `day26_local_llm_budget/`.

### 8.2. Замеры (t3)

- [ ] probe и точные размеры моделей на диске (веса + суммарно + GiB), сходимость с du ≤1%;
- [ ] cold+warm для трёх моделей; warm load < 500 ms либо warning;
- [ ] 3 quality-запроса на модель (P1/P2/P3), verdicts без подгонки;
- [ ] S vs L для трёх моделей, фактические длины в допусках, деградация в %;
- [ ] context sweep A (num_ctx) для трёх моделей, В (prompt length) для 1.8b и 8b;
- [ ] model sweep; при необходимости — ровно одна модель ≤12 GB, с логом скачивания;
- [ ] числовые границы (`slowdownStart`, `failureAt`, `largestPassing`, `smallestFailing`) с
      evidence-ссылками; `null` + экстраполяция, если не достигнуто;
- [ ] reports JSON валиден, без текста промптов/ответов; md-таблицы полны;
- [ ] cleanup выполнен, процессы остановлены, :3080/:3087 живы;
- [ ] `docs/verification.md` с фактическими командами.

### 8.3. Ревью (t4)

- [ ] методика соответствует §5 (нет двойного счёта, RSS во время генерации, cold/warm разделены,
      prompt/gen tok/s не смешаны);
- [ ] воспроизводимость: промпты фиксированы, temperature 0, seed 42, фиксированный num_predict;
- [ ] границы выведены из данных, а не из предположений; есть evidence;
- [ ] отчёт и JSON согласованы; нет приватного текста; нет изменений в других проектах;
- [ ] `npm test`/`npm run check` зелёные; процессы остановлены;
- [ ] отмечено, что результаты специфичны для этой машины.

---

## 9. Демонстрация (видео, ≤5 мин)

1. `ollama list` + `npm run probe` — окружение, модели, размеры.
2. CLI: `ollama run qwen:1.8b "<P1>"` → ответ.
3. HTTP: `npm run ask -- --model qwen:1.8b --prompt "<P1>"` → ответ + TTFT/tok/s.
4. `npm run bench` (можно ускоренно, показать лог и тайминги) → открыть
   `reports/day26-benchmarks.md`: cold/warm, S vs L, context sweep.
5. Показать границы: при каком `num_ctx`/модели торможение/отказ; честно сказать, что измерено,
   а что экстраполировано.
6. `npm run cleanup`: `/api/ps` пуст, runner'ов нет, `:3080`/`:3087` живы.

---

## 10. Риски и как их снимаем

| Риск | Проявление | Мера |
|---|---|---|
| Шумный baseline (DSH, swap 6+ GiB) | абсолютная occupied RAM скачет | baseline перед сценарием, оперировать Δ; footprint процесса — первичная метрика |
| Page cache после выгрузки | повторный cold быстрее | помечать `coldUnloaded`, не называть cold-from-disk |
| CPU throttling (i7-9750H) | поздние прогоны медленнее | drift check, комментарий; не смешивать данные разных прогонов |
| Модель «думает» (`deepseek-r1`) | пустой `response` при `done_reason=length` | verdict `inconclusive`, не считать провалом; thinking учтён в eval_count |
| Большой num_ctx → swap/freeze | машина виснет | safety guard §5.8, abort + честная запись |
| Двойной счёт размера | завышенный «размер модели» | дедупликация digest, веса отдельно, сверка с du |
| Параллельные тяжёлые процессы | искажение RAM/tok/s | последовательные прогоны, фиксировать baseline/окружение |
| Sandbox запрещает `ps`/`top` | нет RSS | `pgrep` + `footprint -p <pid> -f bytes` (точные байты; сэмплирование во время генерации), `vmmap -summary` — контроль |

---

## 11. Явное разрешение на одну модель

Пользователь разрешил скачать **одну** модель крупнее 8b (например `qwen2.5:14b` ≈9 GB) **только**
для нахождения границы по размеру модели. Условия: ≤12 GB, ровно одна, фиксация в отчёте (имя,
размер, время, digest, диск), `confidence: measured|extrapolated` в границах, не выдавать
экстраполяцию за измерение. Скачивание выполняется отдельной документированной командой (не
автоматически внутри `npm test`); после замеров модель остаётся на диске (удаление — только с
отдельного разрешения).

---

## 12. Ссылки на проверенные команды

```bash
# окружение
ollama --version && ollama list
curl -s http://127.0.0.1:11434/api/version
sysctl -n hw.model machdep.cpu.brand_string hw.physicalcpu hw.logicalcpu hw.memsize
sysctl -n vm.swapusage
vm_stat
df -k /
du -sk ~/.ollama/models/blobs

# размеры моделей (пример для qwen:1.8b)
cat ~/.ollama/models/manifests/registry.ollama.ai/library/qwen/1.8b

# RAM процесса модели (после запроса, пока модель загружена)
PID=$(pgrep -f 'ollama runner')
/usr/bin/footprint -p "$PID" -f bytes            # точные байты
/usr/bin/footprint -p "$PID" -f bytes -j /tmp/fp.json
/usr/bin/footprint -p "$PID" --sample 0.4 --sample-duration 4 -f bytes   # пик во время генерации
/usr/bin/vmmap "$PID" -summary | grep -i 'Physical footprint'           # контроль (округлено)
curl -s http://127.0.0.1:11434/api/ps

# выгрузка модели
ollama stop qwen:1.8b
```

Проверено 2026-12-07: `vmmap`/`footprint`/`pgrep`/`vm_stat` работают в песочнице, `ps`/`top` —
запрещены; `ollama stop` выгружает модель за ~1 s, `/api/ps` и `pgrep` это подтверждают.
