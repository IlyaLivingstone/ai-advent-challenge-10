# День 33 · Second Brain: мониторинг и наблюдатель

Отдельный проект на основе [Дня 32](../day32_product_agent/README.md). Web/PWA и Android сохраняют общий чат по заметкам и задачам, поиск с цитатами и подтверждение изменений задач. [Продуктовый контракт](CONTRACT.md) и [контракт мониторинга](MONITORING_CONTRACT.md) независимы. Не используйте боевые учётные данные, приглашение или существующую базу.

## Группы и мобильный чат

Спросите «Покажи две задачи по проекту», затем «Сделай им срок 19 декабря». В карточке сверьте названия и даты, снимите галочки с исключений и подтвердите один раз. Можно также создать несколько задач или отметить их выполненными (2–10 за раз). Если источник устарел, запросите новое предложение. В старом клиенте для выбора группы потребуется обновление.

На телефоне фильтры, история и новый диалог находятся в верхней строке. Замок рядом с растущим полем ввода включает режим «Только чтение». При появлении клавиатуры нижняя навигация скрывается.

## Изолированный запуск

Требуются Docker Engine 28+ и Docker Compose v2+. Не используйте устаревшие реализации Docker, в которых привязка опубликованного порта к loopback не гарантирует, что соседние хосты в L2-сети не смогут обратиться к нему.

1. Из этого каталога создайте локальный `.env` по [.env.example](.env.example). Задайте новые `POSTGRES_PASSWORD`, `BRAIN_INVITE`, `BRAIN_MONITOR_TOKEN` и `GRAFANA_ADMIN_PASSWORD`. Для мониторинга используйте отдельный случайный токен, например вывод `openssl rand -hex 32`. DeepSeek опционален для базовых заметок и задач; для локальной имитации используйте `BRAIN_DEEPSEEK_BASE_URL` и **фиктивный** `DEEPSEEK_API_KEY`.
2. `docker compose up -d --build --wait`. Web: [localhost:8033](http://localhost:8033/), health: [localhost:8033/api/v1/health](http://localhost:8033/api/v1/health), Grafana: [localhost:3033](http://localhost:3033/) (`admin`, новый пароль из `.env`; после первой инициализации тома переменная пароль не меняет). Источник Prometheus и дашборд `Second Brain · Day 33` создаются автоматически. БД, Prometheus и служебные API не публикуются. `docker compose down` останавливает проект, не удаляя тома. Проект `day33-monitoring`, БД `day33_monitoring` и их тома отдельны от Дня 32.
3. Если используется разрешённый Docker NAS, добавляйте `--context nas` перед `compose` в каждой команде. Docker публикует порты на **loopback NAS**, не на вашем Mac. Для доступа с Mac используйте SSH-туннель: `ssh -N -o ExitOnForwardFailure=yes -L 8033:127.0.0.1:8033 -L 3033:127.0.0.1:3033 nas-docker`. Текущий Docker context остаётся прежним.
4. Для смыслового поиска и извлечения фрагментов в RAG подготовьте локальную модель по инструкции ниже и перезапустите API. Веса не входят в проект. Без модели остаётся текстовый поиск.

## Локальный поиск · BGE-M3 (V14)

Используйте [Xenova/bge-m3, ревизия 4de1325](https://huggingface.co/Xenova/bge-m3/tree/4de13258303883538bd53b696b452bf8099f0858). Сохраните оба файла в одном каталоге (`BRAIN_MODEL_DIR` вне Compose). Том `model_data` заполняйте отдельным контейнером, API монтирует его только для чтения. При старте API проверяет SHA-256 **до** загрузки модели; подмена одним из старых файлов E5 или другой экспорт отключит смысловой поиск.

| Файл в репозитории модели | Локальное имя | SHA-256 |
|---|---|---|
| `tokenizer.json` | `tokenizer.json` | `6710678b12670bc442b99edc952c4d996ae309a7020c1fa0096dd245c2faf790` |
| `onnx/model_quantized.onnx` | `model.onnx` | `0826f8c1ab9edf1801db86c61919d4d108e8bfc0b809ec823ad366882ff0b77d` |

Запросы и документы передаются без префиксов. Для каждого текста берётся L2-нормализованный CLS-вектор из 1024 чисел. Фрагменты заметки и её метаданные индексируются раздельно. Поисковые ассоциации (`notes.search_terms`) помогают искать, но не служат цитатами для чата. Задачи сохраняют собственные векторы; контекст доступной связанной заметки учитывается при ранжировании.

В библиотеке задачи также находятся по тегам, тексту и индексированным метаданным доступной неархивной заметки, а заметки — по словам связанных задач. Совпадение не распространяется с одной задачи на соседнюю. Веб-клиент проверяет теги локально даже без сети.

V14 добавляет `notes.context_terms`: до четырёх предположений о сервисах и способах выполнения действия. Только поиск заметок учитывает полное совпадение нормализованного запроса с такой подсказкой. Она не попадает в векторы, задачи, чат и публичные поля. Старые записи по умолчанию получают пустой список; миграция не отправляет данные в облако.

[Миграция V13](backend/src/main/resources/db/migration/V13__bge_search.sql) сбрасывает старые векторы E5, сохраняя исходные тексты, задачи, историю чатов и полнотекстовый поиск. `brain_note_search` хранит индекс метаданных неприватных неудалённых заметок. После старта фоновый обработчик локально пересчитывает векторы без запросов к облачной модели. До завершения смысловая выдача неполная. Двойной индексации нет. **Для возврата на E5 нужна резервная копия БД до V13**, одного отката приложения недостаточно. См. [порядок выпуска](infra/RELEASE.md#откат-и-миграции).

## Разработка и проверки

- JDK 21, Python 3.9+, Node.js 22, Android SDK 34. `python3 contract/generate.py --check`; `DAY33_REQUIRE_POSTGRES_TESTS=true ./gradlew test :contract:checkApi :backend:bootJar :shared:client:compileKotlin`; `./gradlew -p mobile assembleDebug testDebugUnitTest`.
- Вне Compose backend `./gradlew :backend:bootRun` слушает `127.0.0.1:8033` и требует отдельную PostgreSQL 16 с расширением `vector`, `SPRING_DATASOURCE_*` и `BRAIN_INVITE`. Web в [каталоге web](web/README.md): `npm ci && npm run build`, `npm run dev` (5133) или `npm run preview` (4133), `npx playwright install chromium && npm test`. В production in-place используется совместимое имя cookie `brain_refresh`; локальные и NAS-стенды Day 32 и Day 33 запускайте на разных hostname, чтобы cookie и локальные хранилища не пересекались (подробнее — в разделе о совместимости ниже).
- Интеграционные тесты используют Testcontainers или одноразовую БД `DAY33_TEST_DB_URL`, `DAY33_TEST_DB_USERNAME`, `DAY33_TEST_DB_PASSWORD`; при запуске тестов ИИ с моделью передайте только локальную одноразовую `BRAIN_TEST_PG_URL`, `BRAIN_TEST_PG_USER`, `BRAIN_TEST_PG_PASSWORD` и `BRAIN_TEST_MODEL_DIR`. Не направляйте эти переменные на ранее существовавшую БД.
- Android: `./gradlew -p mobile -Pisolated=true assembleDebug` (`brain.mobile.local33`), `adb reverse tcp:8033 tcp:8033`, сервер `http://127.0.0.1:8033/`. Обычная сборка — `brain.mobile.monitoring33`; это отдельное приложение, разворачивать поверх Day 32 не нужно. Действующий APK Day 32 сохраняется и продолжает работать без переустановки; APK Day 33 — отдельная опциональная установка (см. раздел о совместимости).

Без `TELEGRAM_BOT_TOKEN` и `TELEGRAM_OWNER_ID` наблюдатель работает локально без Telegram. Для синтетического теста используйте отдельные настройки и тестовые данные; параметры доставки, цены, порогов и хранения — в [контракте мониторинга](MONITORING_CONTRACT.md). Grafana читает метрики за последние 15 суток или до 512 МБ TSDB-блоков, смотря какой лимит сработает первым. WAL может временно занимать дополнительное место. По умолчанию PostgreSQL хранит события 30 суток.

На [синтетическом стенде](QA_REPORT.md) наблюдатель увидел 4 ошибки из 8 попыток в окне сбоя (два ответа 429 и два 503) и подтвердил восстановление. [Видео, 56 секунд](Demo33.mp4) показывает проверенные результаты, не рабочие данные. Продакшн-развёртывание не входит в локальный запуск. [Порядок ручного выпуска и отката](infra/RELEASE.md), первый переход и автоматический CD применяются только после отдельного согласования; условия автоматического обновления — ниже.

## Автоматическое обновление действующего сервиса

Цель автоматизации — единственный действующий проект `second-brain` на [brain.upikapps.ru](https://brain.upikapps.ru). Автоматический выпуск обновляет существующий сервис на месте: не создаёт второй домен, второй Compose-проект и отдельную БД, не заменяет PostgreSQL (контейнер, том и имя БД), nginx/TLS/порты, модели и существующий `.env`. Bootstrap, in-place compose, `runtime.env`, ограниченный SSH-gate, общий lock, backup и откат описаны в [инструкции по выпуску](infra/RELEASE.md). Первый переход на Day 33 и откат выполняет оператор после отдельного согласования конкретного SHA.

[workflow Day 33](../.github/workflows/day33-monitoring.yml) не изменяет [workflow Day 32](../.github/workflows/day31-second-brain.yml) и использует только собственные имена Day 33: GHCR-пакеты `day33-*`, пользователь `day33-ci`, environment `day33-vps`, SSH forced-command `day33-deploy-v1`.

### Совместимость с действующим сервисом и клиентами

- В production in-place используется совместимое имя refresh cookie `brain_refresh` — как у действующего сервиса; код, тесты и Web-инструкции Day 33 приведены к нему в t12. Локальные и NAS-стенды Day 32 и Day 33 запускайте на разных hostname (не общий localhost/туннель): cookie host-only, порты их не разделяют.
- Действующий APK Day 32 (`brain.mobile.agent32`, например [SecondBrain-eaad6c88.apk](../day32_product_agent/SecondBrain-eaad6c88.apk)) сохраняется и продолжает использоваться без переустановки: при in-place обновлении меняется сервер, а прежнее приложение остаётся совместимым клиентом.
- APK Day 33 (`brain.mobile.monitoring33`) — отдельное приложение и отдельная опциональная установка. Оно ставится рядом и не требует удаления Day 32; локальные данные Day 32 не переносятся, нужен отдельный вход.

### Когда запускается

- `pull_request`: только проверки `java`, `web`, `android`, `containers`; секреты, environment, публикация и деплой недоступны.
- `push` в `main` исходного репозитория `IlyaLivingstone/ai-advent-challenge-10` при изменении `day33_monitoring/**` или `.github/workflows/day33-monitoring.yml`: после успешных всех четырёх jobs запускаются `publish`, затем `deploy`. Push-триггер намеренно не исключает docs/demo: любой сдвиг `main` по путям Day 33 должен создавать новый run, иначе сервер отклонит ожидающий старый SHA.
- `workflow_dispatch` (в том числе с `release_bundle=true` на `main`): CI и ручной артефакт `day33-linux-amd64-<SHA>`; `publish` и `deploy` не запускаются. Артефакт не является источником истины для автоматического CD.
- Изменения Day 32 запускают только workflow Day 32. Изменения вне путей Day 33 этот workflow не запускают.

### Публикация (`publish`)

`publish` запускается только для push в `main` исходного репозитория после `java`, `web`, `android` и `containers`. Он собирает `linux/amd64` и отправляет в GHCR с неизменяемым тегом `:${{ github.sha }}`:

- `ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-api`
- `ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-web`
- `ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-caddy`
- `ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-prometheus`
- `ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-grafana`
- `ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-observer`

`day33-db` не публикуется: существующий PostgreSQL не заменяется. Для `api` и `web` задаётся `BRAIN_VERSION=SHA`; у всех шести образов есть `org.opencontainers.image.source` и `org.opencontainers.image.revision=SHA`. Digest каждого образа возвращает `docker/build-push-action` и передаётся в `deploy`. Права job: `contents: read`, `packages: write`; VPS-секреты здесь не используются.

Чтобы не скачивать Maven Central заново внутри Docker, job `java` один раз собирает и тестирует `:backend:bootJar`, загружает его как artifact `day33-backend-<SHA>` вместе с `SHA256SUMS`, а `containers` и `publish` скачивают artifact и проверяют контрольную сумму. CI-образ `api` и compose-smoke собираются из этого jar через `infra/api-runtime.Dockerfile` (`API_DOCKERFILE`); штатный локальный `docker compose up --build` по-прежнему использует `infra/api.Dockerfile` и собирает bootJar внутри Docker. Каталог `infra/prebuilt/` с загруженным artifact в git не входит.

### Деплой (`deploy`)

`deploy` выполняется только для push в `main` исходного репозитория, после `publish`, в environment `day33-vps`, с `permissions: packages: read` и `concurrency: day33-vps` (`cancel-in-progress: false`). Дополнительно требуется repository variable `DAY33_CD_ENABLED == 'true'`; без неё job пропускается.

Перед SSH job сверяет `github.sha` с текущим `refs/heads/main` через `git ls-remote` (fail closed): если `main` ушёл вперёд, deploy завершается ошибкой без подключения к VPS. Затем он подключается пользователем `day33-ci` на порт 22 с ключом и known_hosts из секретов, `StrictHostKeyChecking=yes`, `BatchMode=yes`, `IdentitiesOnly=yes` и forced-command `day33-deploy-v1`. В stdin отправляется ровно один финальный LF и только эти строки, без compose-файлов, скриптов, тегов и путей:

```text
SECOND_BRAIN_DEPLOY_V1
SHA=<40 hex>
RUN=<github.run_id>
DIGEST_API=sha256:<64 hex>
DIGEST_WEB=sha256:<64 hex>
DIGEST_CADDY=sha256:<64 hex>
DIGEST_PROMETHEUS=sha256:<64 hex>
DIGEST_GRAFANA=sha256:<64 hex>
DIGEST_OBSERVER=sha256:<64 hex>
ACTOR=<login>
TOKEN=<github.token с packages:read>
```

Токен — короткоживущий `github.token`; он передаётся только в stdin и не печатается. Сервер дополнительно проверяет `SHA == tip main`, `RUN` строго больше текущего, разрешённые репозитории/digest, platform и labels, тянет образы по digest, сохраняет существующие `.env`/`runtime.env`, делает backup и проверяет health/version/release.txt. `RUN` — это `github.run_id` (положительный int, уникальный для workflow run; у реруна не меняется). Общий `flock` на `/opt/second-brain/deploy.lock` сериализует Day 31 и Day 33; после успешного перехода старый Day 32 deploy отклоняется. `RUN` сохраняется только после успешного deploy: повтор первого запуска с тем же `run_id` допустим, пока текущий RUN старый; после успешного deploy повтор с тем же `run_id` отклоняется (значение старого Day 32 `current`, 21, перезаписывается на успешный `run_id` первого Day 33 deploy). Деплой не меняет PostgreSQL как образ и не удаляет тома.

### Включение и первый запуск

1. Администратор заранее устанавливает на VPS серверный bootstrap, in-place compose, `runtime.env` и ограниченный SSH-gate по [инструкции](infra/RELEASE.md). Без этого gate работает fail closed; GitHub Actions его не устанавливает.
2. В GitHub создаётся environment `day33-vps` с vars `DAY33_VPS_HOST`, `DAY33_VPS_USER` и secrets `DAY33_VPS_SSH_KEY`, `DAY33_VPS_KNOWN_HOSTS`. Для первого запуска рекомендуется ограничить environment веткой `main` и включить required reviewers.
3. Repository variable `DAY33_CD_ENABLED` до первого перехода не задаётся или имеет значение, отличное от `true`. Первый merge workflow и кода в `main` запускает CI и `publish`, но `deploy` пропускается — случайного деплоя на первом merge нет.
4. Первый переход на Day 33 выполняется отдельно, только после согласования конкретного SHA (см. [RELEASE.md](infra/RELEASE.md)). После успешного первого перехода и согласия владельца администратор выставляет `DAY33_CD_ENABLED=true`; автоматический deploy уже смерженного SHA запускается повторным run того же workflow (deploy ранее был skipped) или новым push в Day 33.
5. Чтобы остановить автоматический deploy, уберите variable или установите ей значение, отличное от `true`; `publish` при этом продолжит работать.

### Ограничения

- Автоматический deploy работает только для push в `main` исходного репозитория. PR, форки и `workflow_dispatch` не деплоят.
- Проверка актуальности намеренно строгая: если `main` ушёл вперёд, ожидающий deploy завершается ошибкой до SSH. Актуален только SHA, совпадающий с tip `main`; для нового SHA нужен новый run или повтор.
- Workflow не управляет схемой БД, весами и восстановлением. Переход на V13 требует отдельной подготовки модели и согласованной процедуры восстановления, см. [RELEASE.md](infra/RELEASE.md#откат-и-миграции).
- `runtime.env` и Telegram-настройки принадлежат оператору; CI не получает Telegram-секретов. Включение доставки — отдельное согласование.
- Ручной `workflow_dispatch` с `release_bundle=true` по-прежнему собирает локальный артефакт с образом БД (как раньше), но автоматический CD его не использует и деплоит только шесть GHCR-образов без БД.
