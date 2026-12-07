# Day 26 — локальная LLM и бюджет железа

Практический проект: запускаем локальную LLM через **Ollama 0.21.2**, доказываем, что она
отвечает через **CLI** и **HTTP API**, и снимаем замеры стоимости: размер модели на диске,
RAM во время генерации, токены/с, время загрузки (cold/warm), деградация на длинном контексте,
границы по `num_ctx` и по размеру модели.

Всё измеряется на этой машине: **MacBookPro16,1, Intel Core i7-9750H, 16 GiB RAM, macOS 26.6.2,
CPU-only** (Ollama показывает `100% CPU`, AMD GPU не используется). Числа не переносятся на другие
конфигурации.

## Prerequisites

- macOS, Node.js **≥ 22** (проверено на v25.8.1);
- уже установленный **Ollama 0.21.2** (`ollama --version`);
- уже скачанные модели: `qwen:1.8b`, `qwen2.5-coder:3b`, `deepseek-r1:8b`;
- **ничего устанавливать не нужно**: npm-зависимостей нет, `npm install` не требуется.

Опционально: одна дополнительная модель `qwen2.5:14b` (≤12 GB) — только с флагом
`--allow-download` и только если граница по размеру модели не достигнута. Скачивание выполняется
через `ollama pull` и фиксируется в отчёте; после замеров модель остаётся на диске.

## Быстрый старт

```bash
# 1. Окружение, модели, точные размеры файлов (модель не загружается)
npm run probe

# 2. CLI-запрос (ответ печатает Ollama)
ollama run qwen:1.8b "What is 17 * 23? Reply with the number only."

# 3. HTTP-запрос: ответ в stdout, метрики (TTFT, tok/s, load) в stderr
npm run ask -- --model qwen:1.8b --prompt "What is 17 * 23? Reply with the number only."

# 4. Полный прогон замеров → reports/day26-results.json + reports/day26-benchmarks.md
npm run bench

# 5. Выгрузка моделей и проверка, что локальные runner'ы остановлены
npm run cleanup

# 6. Пересчёт границ и отчёта из уже собранного JSON, без запросов к LLM
npm run revalidate -- --in reports/day26-results.json --out-dir reports

# 7. Offline-тесты и статическая проверка синтаксиса
npm test
npm run check
```

`npm run probe` сам поднимает `ollama serve` на `127.0.0.1:11434`, если сервер не запущен, и
останавливает **только свой** процесс. `bench` делает то же и всегда выполняет cleanup в конце.

## Флаги `bench`

```bash
npm run bench -- \
  --models qwen:1.8b,deepseek-r1:8b \
  --skip-context \
  --skip-prompt-length \
  --skip-model-sweep \
  --out-dir reports \
  --ctx-grid 512,4096 \
  --prompt-length-targets 512,2048,4096 \
  --time-budget-min 120 \
  --ctx-budget-min 25
```

| Флаг | Значение |
|---|---|
| `--models a,b` | подмножество моделей (по умолчанию три установленные) |
| `--skip-context` | не делать context sweep по `num_ctx` |
| `--skip-prompt-length` | не делать sweep по длине промпта |
| `--skip-model-sweep` | не делать model sweep |
| `--allow-download` | разрешить скачать ровно одну модель `qwen2.5:14b`, если граница не достигнута |
| `--out-dir DIR` | куда писать отчёты (по умолчанию `reports`) |
| `--ctx-grid a,b` | переопределить сетку context sweep (по умолчанию 512…32768) |
| `--prompt-length-targets a,b` | переопределить длины prompt-length sweep (по умолчанию 512/2048/4096 + 7000 при бюджете) |
| `--time-budget-min N` | бюджет всего прогона, по умолчанию 120 мин |
| `--ctx-budget-min N` | бюджет context/prompt-length sweep, по умолчанию 25 мин |

`npm run revalidate` (алиас `report-from-results`) пересчитывает границы и оба отчёта из уже
собранного `reports/day26-results.json` без запуска модели. Это полезно после исправления формул
границ: данные не перемеряются, а отчёт приводится в соответствие с текущей методикой.

Полный прогон на этой машине: ориентировочно **30–60 минут** без скачивания модели (жёсткий лимит — 120 минут).
Частичные прогоны (`--models ... --skip-*`) позволяют перепроверить отдельный сценарий.

Код возврата: `0` — отчёты записаны (включая честно зафиксированные abort'ы); `≠0` — harness не смог
поднять Ollama, выполнить сценарий или записать отчёты.

## Как читать результаты

- **Размер модели**: точные байты из манифеста Ollama; `weightsBytes` — только слой весов
  (`application/vnd.ollama.image.model`), `uniqueTotalBytes` — веса + config/template/license/params
  после дедупликации по digest. `GiB = B/2^30`, `GB = B/10^9`; `ollama list` — справочно.
- **RAM**: `peak footprint` — точные байты `footprint -p <pid> -f bytes` во время генерации;
  `occupied` — `(active + wired + compressor) × page_size` из `vm_stat`, сравнивать нужно **Δ**
  относительно baseline, а не абсолют (baseline шумный: DSH, swap).
- **Токены/с**: `promptEvalTps = prompt_eval_count / prompt_eval_duration`,
  `genTps = eval_count / eval_duration`; они **не смешиваются**. `wallGenTps` — контроль.
- **Cold/warm**: cold — запрос при выгруженной модели (`load_duration` — время загрузки в память),
  затем warm-up (отбрасывается) и 3 измеряемых warm-вызова; в отчёт идут медиана и min–max.
  Cold здесь — `coldUnloaded`: page cache ОС не сбрасывается, поэтому повторный cold быстрее первого.
- **Границы**: «заметное торможение» — `genTps ≤ 70%` baseline, или `promptEvalTps ≤ 50%`, или
  TTFT > 60 с, или 64 токена дольше 60 с. «Не работает» — ошибка/OOM/context overflow, таймаут > 300 с,
  occupied ≥ 95% RAM (≥ 15.2 GiB), swap Δ > 2 GiB, memory free < 5%. Safety guard прерывает точку
  раньше, чтобы не подвесить машину; это честно пишется как `aborted`, а не как «OOM».
- `reports/day26-benchmarks.md` — таблицы и выводы; `reports/day26-results.json` — только агрегаты,
  ID и хэши промптов, без текста промптов и ответов.

## Ограничения и безопасность

- Только loopback Ollama (`127.0.0.1:11434`); никаких внешних API и credentials.
- Не трогаем DSH на `:3080`/`:3087`; cleanup только проверяет их доступность.
- Не останавливаем чужой `ollama serve`: если сервер работал до harness, он остаётся.
- Не используем `ps`/`top`/sudo; только `pgrep`, `footprint`, `vmmap` (контроль), `vm_stat`,
  `sysctl`, `df`, `du`, `ollama`.
- Все прогоны последовательные: одна модель в памяти за раз; после замеров модели выгружаются.
- Результаты специфичны для этой машины, версии Ollama и CPU-only режима.

## Документация

- Методика и контракт: [`docs/day26-contract.md`](docs/day26-contract.md).
- Фактические команды, коды возврата и проверки evaluator'а: [`docs/verification.md`](docs/verification.md).
- Отчёт с замерами: [`reports/day26-benchmarks.md`](reports/day26-benchmarks.md) (создаётся `npm run bench`).
- Машинный отчёт: [`reports/day26-results.json`](reports/day26-results.json).

## План демонстрации (видео, ≤5 минут)

1. `ollama list` + `npm run probe` — окружение, модели, точные размеры.
2. CLI: `ollama run qwen:1.8b "<P1>"` — ответ.
3. HTTP: `npm run ask -- --model qwen:1.8b --prompt "<P1>"` — ответ и метрики.
4. `npm run bench` (ускоренный/частичный прогон) → открыть `reports/day26-benchmarks.md`:
   cold/warm, короткий/длинный промпт, context sweep.
5. Показать границы: где начинается торможение и где отказ; сказать, что измерено, а что
   экстраполировано.
6. `npm run cleanup`: `/api/ps` пуст, runner'ов нет, `:3080`/`:3087` не тронуты.
