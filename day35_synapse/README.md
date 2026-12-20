# Second Brain · День 35 — Synapse

День 35 — отдельная копия исходников Web/PWA, API и поиска дня 34. Старые дни, их базы, аккаунты, модели, видео и `.env` не используются. Контракт карты и потока — в [SYNAPSE_CONTRACT.md](SYNAPSE_CONTRACT.md).

**Поиск и индексация настоящие, LLM — локальный детерминированный имитатор.** По вопросу «Что известно про Synapse?» имитатор запрашивает инструмент `search_notes` у настоящего API. Бэкенд индексирует и ищет заметки в PostgreSQL/pgvector, передаёт фрагменты генератору, а интерфейс отображает точные ссылки на найденные, переданные в контекст и процитированные чанки. Карта отображает структуру заметок; геометрическая раскладка не измеряет семантическую близость.

## Локальный стенд

Из этого каталога, с запущенным Docker Desktop:

```bash
bash lab.sh up --build -d --wait --wait-timeout 180
curl -q --noproxy '*' -fsS http://127.0.0.1:18535/api/v1/health
python3 tests/synapse_demo.py
```

Скрипт каждый раз регистрирует новый синтетический аккаунт и сохраняет шесть заметок через обычный API. Он ждёт индексации, а затем проверяет порядок RAG-событий и совпадение ссылок с картой; `--seed-only` пропускает запрос к чату. Для показа войдите в <http://127.0.0.1:18535/> с напечатанными тестовыми данными, откройте «Чат → Synapse», исследуйте карту и задайте вопрос из вывода. Кнопка «На карте» у источника выбирает его версионный фрагмент.

Хосту виден только Caddy на `127.0.0.1:18535` (не порты дня 34). Postgres, API, Web и имитатор не публикуют порты напрямую; API, база и имитатор не имеют внешнего выхода. Если нужен другой **локальный Unix**-контекст Docker, передайте `DAY35_DOCKER_CONTEXT=<имя>`; удалённые контексты отклоняются. Для ручной регистрации в этом изолированном стенде код приглашения `synthetic-day35-invite`. Не добавляйте реальные заметки и пароли.

Тариф и лимит дневного бюджета в локальном Compose — симуляция, не реальные расходы. Лимит настроен для заполнения стенда и нескольких дублей; если имитатор исчерпал свой отдельный лимит 64 запросов, `bash lab.sh restart mock` сбросит только его память, не базу.

Если Docker Hub недоступен, задайте `--mirror` перед подкомандой. Если npm доступен с хоста, но не из Docker, соберите тот же Web на хосте (Node.js 22 или новее) и упакуйте только его `dist`:

```bash
npm --prefix web ci --cache "$PWD/.local/npm" --no-audit --no-fund
npm --prefix web run build -- --outDir ../.local/host-web --emptyOutDir
bash lab.sh --mirror --host-web up --build -d --wait --wait-timeout 180
```

## Настоящие семантические связи · BGE-M3

Без модели Docker-стенд всё равно выполняет настоящий лексический поиск. На карте есть `contains` (заметка → фрагмент), но нет `semantic`: не показываем нарисованные или тестовые векторы как реальные связи. Для смыслового поиска и реальных рёбер локально скачайте открытый [Xenova/bge-m3](https://huggingface.co/Xenova/bge-m3/tree/4de13258303883538bd53b696b452bf8099f0858) (~541 МиБ для ONNX), без ключей:

```bash
mkdir -p .local/bge-m3
base=https://huggingface.co/Xenova/bge-m3/resolve/4de13258303883538bd53b696b452bf8099f0858
curl -q -fLsS "$base/tokenizer.json" -o .local/bge-m3/tokenizer.json
curl -q -fLsS "$base/onnx/model_quantized.onnx?download=true" -o .local/bge-m3/model.onnx
(cd .local/bge-m3 && printf '%s\n' \
  '6710678b12670bc442b99edc952c4d996ae309a7020c1fa0096dd245c2faf790  tokenizer.json' \
  '0826f8c1ab9edf1801db86c61919d4d108e8bfc0b809ec823ad366882ff0b77d  model.onnx' | shasum -c)
bash lab.sh --bge up --build -d --wait --wait-timeout 180
python3 tests/synapse_demo.py --expect-semantic
```

Флаги `--mirror --host-web --bge` совместимы. API подключает модель только для чтения и проверяет оба SHA-256 перед загрузкой; при ошибке остаётся лексический режим. Заполняйте новый демо-аккаунт **после** запуска `--bge`, чтобы не ждать пересчёта старого индекса. `--expect-semantic` завершится с ошибкой, если сервер не построил ни одного реального семантического ребра; артефакты модели лежат в игнорируемой `.local`.

Размерность `384` в ранней миграции V2 историческая: Flyway применяет V13, и фактические столбцы заметок, фрагментов и задач имеют размерность `1024`, как у BGE-M3. На проверочном аккаунте `vector_dims(embedding)` подтвердил 1024 для 7 фрагментов и 6 записей индекса заметок. Карта показала **13 узлов и 17 рёбер**: 7 связей заметка → фрагмент и 10 реальных `semantic` по эмбеддингам. Контрольный вопрос дал 5 найденных фрагментов, 5 переданных в контекст и 5 источников с точной привязкой к чанку.

Для разработки UI: `cd web && npm ci && npm run dev` (`http://localhost:5135`, запросы проксируются на локальный стенд). `npm run build && npm run preview` даёт origin `http://localhost:4135`; Playwright использует `http://localhost:41735`. У PWA свои ID, кэш, IndexedDB, localStorage и refresh-cookie, чтобы не переиспользовать состояния дня 34 даже на том же hostname. Не заменяйте адрес и порт старого стенда. Loopback не предназначен для физического iPhone: проверки WebKit/эмуляции и устройства следует отражать отдельно.

Чтобы исполнить тесты Web не меняя общий кэш браузеров, из каталога `web` задайте `export PLAYWRIGHT_BROWSERS_PATH="$PWD/../.local/playwright"`, затем выполните `npx playwright install chromium --only-shell`, `npm run build` и `npm test`.

Для сквозной проверки именно запущенного Compose (без перехвата API) из корня дня 35:

```bash
python3 tests/synapse_demo.py --expect-semantic > .local/demo-seed.json
cd web
export PLAYWRIGHT_BROWSERS_PATH="$PWD/../.local/playwright"
npx playwright install chromium --only-shell
npx playwright install webkit
node tests/live_synapse.mjs ../.local/demo-seed.json chromium
node tests/live_synapse.mjs ../.local/demo-seed.json webkit
```

Если модель не подключена, уберите `--expect-semantic`. WebKit использует профиль iPhone 13 в Playwright; это проверка движка и размеров, не установка или FPS на физическом iPhone.

Сквозная проверка в Chromium и WebKit на живом стенде подтвердила WebGL2 и переход по цитате на фрагмент №2 (`ordinal: 1`). Сборка Web и полный браузерный набор прошли (44 теста); тесты Java после исправления порядка SSE — 123 прошли, 15 опциональных пропущены.

Остановить без потери локальных заметок: `bash lab.sh down`. Для намеренного сброса **только** данных дня 35: `bash lab.sh down --volumes`.

## Сверка базы

Из корня репозитория: `shasum -c --status day35_synapse/BASELINE_DAY34.sha256`. Это контрольные суммы снимка исходников backend/AI/чата на момент копирования, а не проверка будущего кода дня 35. При расхождении изучите diff и согласуйте выборочный перенос законченных правок; не заменяйте целиком файлы текущего дня.
