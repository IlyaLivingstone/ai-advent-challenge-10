# Day 31 · Second Brain

Заметки, независимые задачи с необязательной связью с заметкой, поиск и чат с цитатами для компьютера, iPhone и Android. React PWA и нативный Kotlin-клиент используют один Spring Boot API. Сначала сохраняется текст, затем выполняется обогащение. Отказ провайдера не отменяет запись. Без сети после первого входа редактирование остаётся локальным до синхронизации.

## Комплект сдачи

- [Локальное демо](Demo31-Local.mp4) — офлайн-сохранение и синхронизация, вопрос к реальной локальной Ollama, переход к источнику и история после рестарта локального стека. В ролике нет записи APK, iPhone, GitHub Actions или VPS.
- [Отчёт приёмки](QA_REPORT.md) отделяет результаты реального стенда, тесты с фикстурами, статические проверки и незакрытые внешние шаги. [Сценарий ролика](VIDEO_SCRIPT.md) объясняет, что именно показано.
- Исходники и команды сборки — ниже; отдельно собранный debug APK — `mobile/build/outputs/apk/debug/second-brain-android-debug.apk`. Это не подписанный релиз для магазина и не свидетельство работы на устройстве.

## Запуск стека

Из `day31_second_brain/` с Docker Compose v2: один раз создайте локальный `.env` по [инструкции](infra/README.md), задайте разные случайные пароль PostgreSQL и приглашение, подготовьте `infra/models`. Не перезаписывайте существующие настройки. Для семантического поиска поместите в каталог `model.onnx` и `tokenizer.json` — [версия и SHA-256](ai/README.md). Для настоящих ответов нужен ключ DeepSeek. Без него заметки доступны и есть текстовый поиск, но обработка показывает ошибку. Не передавайте ключ тестовым провайдерам.

```sh
docker compose up -d --build --wait --wait-timeout 240
curl -fsS http://localhost:8080/api/v1/health
```

Откройте `http://localhost:8080`, нажмите «У меня есть приглашение», создайте учётную запись. Для общей установки нужен доверенный HTTPS origin. На iPhone откройте его в Safari → «Поделиться» → «На экран Домой» и один раз запустите онлайн. В Android введите тот же origin **без** `/api/v1`. [Сборка, установка и локальные адреса Android](mobile/README.md). При первом сохранении без сети не очищайте данные сайта или приложения до подтверждения сервера. Выход не заменяет очистку локальных данных с чужого устройства.

## Сборка без Docker

Для сервера и контрактов: JDK 21 и Python 3.9+. Для Web: Node.js 22+ с npm. Для Android отдельно проверена сборка на JDK 17, Gradle 8.5, с Android SDK 34. При недоступном домашнем каталоге используйте `export GRADLE_USER_HOME="$PWD/.gradle-local"`.

```sh
./gradlew clean :contract:checkApi :backend:bootJar :shared:client:compileKotlin test
npm --prefix web ci
npm --prefix web run build
JAVA_HOME="${JAVA17_HOME:?укажите каталог JDK 17}" \
  ./gradlew -p mobile -Pkotlin.compiler.execution.strategy=in-process testDebugUnitTest assembleDebug
```

Результаты: `backend/build/libs/second-brain.jar`, `web/dist/`, `mobile/build/outputs/apk/debug/second-brain-android-debug.apk` (debug, не магазинная подпись). Для CI и эксплуатации см. [инфраструктуру, резервирование и откат](infra/README.md).

Для ручного запуска подготовьте отдельную PostgreSQL 16 с установленным pgvector 0.8.1 и разрешением создать расширение. Передайте процессу `SPRING_DATASOURCE_URL` вида `jdbc:postgresql://127.0.0.1:5432/second_brain`, `SPRING_DATASOURCE_USERNAME`, `SPRING_DATASOURCE_PASSWORD`, `BRAIN_INVITE` и абсолютный `BRAIN_MODEL_DIR`. Flyway применяет миграции при старте. Запустите в разных терминалах:

```sh
SERVER_ADDRESS=127.0.0.1 java -jar backend/build/libs/second-brain.jar
npm --prefix web run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

Браузер: `http://127.0.0.1:4173/`, включая Service Worker и прокси на API `127.0.0.1:8080`. Не запускайте одновременно с Compose на том же порту. События SSE подсказывают перечитать изменения; источником истины остаётся курсор пользователя. Отправки повторяются с тем же UUID, конфликт версий требует решения пользователя. Подробности и генерация: [OpenAPI](contract/openapi.json), [контракт и границы модулей](CONTRACT.md).

Если Docker недоступен, [процедура локальной приёмки](backend/QA.md) использует отдельный пустой кластер PostgreSQL на loopback. Для генерации без внешних запросов настройте уже доступную локальную модель [по инструкции Ollama](ai/README.md#реальная-генерация-через-локальную-ollama); пустой или фиктивный ключ подходит только для соответствующего локального профиля. Запуск JAR и preview не проверяет сборку контейнеров, Caddy, HTTPS или деплой.

## Проверка на синтетических данных

Для проверки без внешнего AI в отдельной БД **до** запуска JAR переопределите `BRAIN_DEEPSEEK_BASE_URL=http://127.0.0.1:19031` и `DEEPSEEK_API_KEY=dummy`, запустите `python3 tests/provider_probe.py --quote-first` третьим процессом. Настройте `BRAIN_QA_INVITE` в окружении тестов тем же значением, что `BRAIN_INVITE` учебного API. Не записывайте секреты в историю команд. После готовности API и preview:

```sh
python3 tests/acceptance.py validate
python3 tests/acceptance.py smoke
python3 tests/acceptance.py egress
(cd web && npx playwright install chromium)
BRAIN_QA_EXPECT_QUOTE=1 node web/live-smoke.mjs
npm --prefix web test
```

`live-smoke` проверяет регистрацию через настоящий API, offline-сохранение и перезагрузку PWA в Chromium, отправку после восстановления сети, чтение из другой HTTP-сессии с Android-контрактом, READY, поиск и SSE. Это не запуск APK. `--quote-first` возвращает первый присланный отрывок, а не генерирует ответ: проверяется передача цитаты, не релевантность модели. `egress` контролирует обращения к заданному провайдеру, не весь сетевой трафик. Отдельно `npm --prefix web test` использует mock API. Для оценки качества, проверки отказов и физических устройств см. [протокол QA и корпус 50/20](tests/README.md).

Внешняя приёмка выполняется отдельно: GitHub Actions и GHCR — после согласованной публикации; запуск Compose, restore и рестарт — на выделенном стенде; установленная PWA в Safari и APK — на выделенном устройстве или эмуляторе. Порядок и ограничения — в [отчёте](QA_REPORT.md).

**Границы приватности:** приватные заметки синхронизируются с сервером, но не попадают в облачный контекст. Содержание вопроса и фрагменты обычных заметок могут передаваться провайдеру. Не вставляйте секреты в вопрос. Изменение приватности не отзывает ранее отправленные данные. [Обработка, цитаты и ограничения AI](ai/README.md).
