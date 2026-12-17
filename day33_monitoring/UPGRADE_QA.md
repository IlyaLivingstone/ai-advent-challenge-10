# Day 33 · QA обновления V5 → V6 → откат и CD (t11)

**Дата:** 17 декабря 2026 года, MSK.
**Область:** независимая проверка итогового in-place CD и стенда обновления
единственного Second Brain. Использован только изолированный Docker-контекст
NAS и синтетические данные. Реальный VPS, GitHub, Telegram и исходники
Day 32 не изменялись; commit/push не выполнялись.

## Итог

Все выполненные проверки прошли. На изолированном стенде подтверждены:

- Flyway V5 → V6 без потери строк и рабочий откат Day 32 на V6-БД
  (WARN Flyway о версии 6, без потери данных и без restore БД);
- сохранение пользователя, авторизации, заметок, задач и истории;
- успешная ротация Web cookie `brain_refresh` в обоих направлениях;
- реальный `pg_dump` → `pg_restore` в одноразовую БД с проверкой строк
  фикстуры;
- 24 unit-теста deploy-механизма, gate smoke, реальный `docker compose config`,
  18 тестов observer и полный изолированный стенд мониторинга;
- структурная защита от повторного старого deploy (новый формат `current`).

**Активация на production этим отчётом не подтверждается.** Не выполнены
реальные VPS/GitHub/Telegram-проверки и root-установка; они перечислены в
разделе «Ограничения и что не проверено». Блокеры активации из
[RELEASE.md](infra/RELEASE.md) остаются в силе: отдельное согласие владельца
на конкретный SHA, зелёный CI/публикация GHCR этого SHA, установка bootstrap
и `day33-ci`, `runtime.env`, `transition.approved`, живой backup и ручная
проверка после переключения.

## Что проверялось (итоговый diff CD)

- `.github/workflows/day33-monitoring.yml`:
  - PR и `workflow_dispatch` не получают секретов и не публикуют/не деплоят;
  - `publish` только для push в `main` исходного репозитория после всех jobs;
    публикует 6 linux/amd64 образов с digest outputs, labels source/revision,
    `provenance: false`, `sbom: false`, без образа БД;
  - `deploy` только для push в `main` исходного репозитория, gate по
    repository variable `DAY33_CD_ENABLED == 'true'`, environment `day33-vps`,
    permissions только `packages: read`, concurrency `day33-vps`
    (`cancel-in-progress: false`);
  - перед SSH fail-closed сверка `github.sha` с tip `refs/heads/main`;
    SSH — отдельный пользователь `day33-ci`, forced-command, pinned
    known_hosts, без agent/forwarding/password; payload из ровно 11 строк
    передаётся через stdin, токен не попадает в argv;
  - сервер дополнительно проверяет SHA с main, `RUN > current`, digest,
    платформу, labels и provenance.
- `infra/inplace/compose.yaml`: project/network/тома/БД/порты/models
  сохранены; `db` не входит в `up`; добавлены prometheus/grafana/observer;
  Caddy из образа, `/internal`, `/actuator`, `/metrics` закрыты.
- `infra/inplace/deploy.sh`: протокол `SECOND_BRAIN_DEPLOY_V1`, общий
  `/opt/second-brain/deploy.lock`, проверки trust anchors/манифеста,
  runtime.env (`0600`, без запрещённых override), неизменности legacy
  bootstrap и работающего стека, `db` container ID/образа, backup с
  репетицией restore, `compose config --quiet`, `up` без `db` и `--pull never`,
  публичные health/version/release, закрытые пути, Grafana `401`,
  Prometheus target, атомарные `current`/`previous`, автооткат, формат
  `day33-inplace-v1` (старый 3-полевой deploy его не разбирает).
- `infra/inplace/backup.sh`: `pg_dump -Fc --no-owner --no-acl`,
  `pg_restore --list`, репетиция restore в новую временную БД, сверка числа
  объектов `public` и версии Flyway, атомарная публикация архива без
  перезаписи; production-БД и том не изменяются.
- `bootstrap.sh`, `gate.sh`, `day33-ci.sudoers`, `telegram_env.sh`,
  `runtime.env.example`, `.gitignore` (runtime.env, transition.approved,
  previous не попадают в git).
- `infra/tests/*`, `tests/upgrade_compat.py`, `tests/upgrade_v5_v6.py`.
- `README.md`, `infra/RELEASE.md`, `web/README.md` — согласованы с кодом;
  Day 32 workflow в рабочем дереве совпадает с `origin/main`.

Перед проверкой зафиксирован `git status`: в дереве уже были посторонние
изменения и untracked-каталоги (Day 31/32 и др.). Они не являются частью
Day 33 diff, не изменялись и не оценивались. t11 добавила только этот отчёт
`UPGRADE_QA.md`; изменения Day 32, VPS, GitHub и Telegram отсутствуют.

## Выполненные проверки и доказательства

### 1. Статическая совместимость с eaad6c88

Команда: `PYTHONDONTWRITEBYTECODE=1 python3 tests/upgrade_compat.py` — **exit 0**.

- V1–V5 миграции Day 32 и Day 33 побайтно совпадают; V6 только добавляет
  `llm_attempt`, `llm_tool_execution` и индексы.
- `contract/openapi.json`, сгенерированные Java/Kotlin/TS клиенты и
  `shared/domain` идентичны; установленный Android Day 32
  (`brain.mobile.agent32`, versionCode 2) продолжает работать с V6 по
  неизменному API.
- `web/src`, `sw.js`, `manifest.webmanifest` идентичны: ключи localStorage
  `second-brain:*`, Dexie-схема 1–3 и кэш PWA не менялись.
- Web cookie в Day 32 и Day 33 — `brain_refresh`.
- APK `SecondBrain-eaad6c88.apk`: package `brain.mobile.agent32`,
  versionCode 2, SHA-256 совпадает с Day 32 README (973e99c3922b…), сертификат
  CI — 96e1e17c… (эфемерный, как и у предыдущих CI-сборок). Day 33 APK будет
  иметь отдельный пакет (`.monitoring33`); это отдельная установка/вход, а не
  обновление поверх Day 32; серверные данные и аккаунт сохраняются.

### 2. Реальный стенд V5 → V6 → откат → V6 (NAS)

Команда: `PYTHONDONTWRITEBYTECODE=1 python3 tests/upgrade_v5_v6.py --context nas`
— **exit 0**, строгий финальный режим.

Стенд создал временный контейнер `pgvector/pgvector:0.8.1-pg16` на NAS с
уникальным именем, случайным портом и синтетическим паролем; контейнер
удалён в `finally`. API запускались локально из:
[Day32 jar](../day32_product_agent/backend/build/libs/second-brain.jar)
(V1–V5) и [Day33 jar](backend/build/libs/second-brain.jar) (V1–V6,
SHA-256 `b6e087cd91ea8acd3c39cbab071c18c943dfa172321d5e653715f58824699540`,
mtime 22:03 MSK — сборка после t12).

Пройдено:

- V5 baseline: аккаунты Web/Android, заметка, связанная задача, строка
  `conversation_turns`; Flyway на версии 5; health/version.
- Day 33 на V5-БД: применяется V6 (`now at version v6`), число строк V5 не
  меняется; health/version Up; Android refresh token, выданный Day 32,
  продолжает работать; заметка, задача, история читаются через API.
  `/internal/monitoring/v1/summary` — 401 без/с неверным токеном, 200 с
  `BRAIN_MONITOR_TOKEN`.
- Web: старый `brain_refresh` после V6 получает 200 и ротацию Set-Cookie;
  новый cookie V6 работает; после отката на Day 32 cookie V6 также
  получает 200 и ротацию; после повторного V6 cookie отката снова работает.
- Откат Day 32 на V6-БД: `Started BrainApplication`, Flyway WARN
  `Schema "public" has a version (6) that is newer than the latest available
  migration (5) !`, далее `up to date. No migration necessary`; история
  Flyway остаётся 6, V6-таблицы сохранены, число строк V5 не меняется.
  Android refresh token, заметка, задача и история доступны; новая запись
  заметки версии 2 после отката сохраняется.
- Повторный V6: видит данные и запись, сделанную на откате; сессии и история
  сохранены.

### 3. Реальный backup/restore в одноразовую БД

На изолированном NAS создан временный Compose-проект `second-brain` с одним
контейнером БД (образ `pgvector/pgvector:0.8.1-pg16`, том
`second-brain_db_data`, БД `second_brain`, пользователь `brain`, синтетический
пароль). Day 32 jar применил V1–V5; через API и SQL засеяна синтетическая
фикстура: пользователь и сессии Web/Android (`2/2`), заметка (`1`), задача
(`1`), история (`1`). Других контейнеров/томов с именем `second-brain` до
теста на NAS не было.

- `bash day33_monitoring/infra/inplace/backup.sh <dump>` — **exit 0**:
  `Backup ready and restore rehearsal passed`, архив 34 782 байта с правами
  `0600`; временных БД `second_brain_restorecheck_*` после теста не осталось.
  Для запуска на локальном хосте использована PATH-обёртка, добавляющая
  `--context nas` к вызову `docker`: сам `backup.sh` намеренно очищает
  `DOCKER_HOST`/`DOCKER_CONTEXT`, а на VPS используется штатный docker.
- Ручное восстановление того же архива в отдельную БД `t11_manual_restore`
  (`pg_restore --exit-on-error --single-transaction --no-owner --no-acl`) —
  **exit 0**: восстановлены `2|2|1|1|1` строк и Flyway `5`; проверены тексты
  заметки, вопрос истории и название задачи. Одноразовая БД удалена,
  временный проект и том удалены полностью.

### 4. Тесты infra и observer

- `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s infra/tests -p 'test_*.py' -v`
  — **Ran 24 tests, OK** (около 144 с). Включая: первый переход и блокировку
  старого deploy, stale RUN, неверный протокол, отсутствие SHA-approval,
  неверный digest/provenance, `runtime.env` override/режим 0600, сохранение
  legacy-файлов и runtime.env при bootstrap, серверную сверку main SHA,
  обязательный backup и отказ при провале репетиции, автооткат Day 32 при
  сбое запуска/проверки, откат предыдущего in-place snapshot, запрет запуска
  `db`, отсутствие секретов в выводе, исход старого 3-полевого указателя.
  Telegram helper: 11 тестов (status/preflight, mock curl, без значений/ID/URL/
  description, официальный origin или synthetic-token для custom origin).
- `sh infra/tests/test-gate.sh` — **OK**: gate принимает только literal
  `day33-deploy-v1`, очищает env, отклоняет команды с кодом 126.
- `sh infra/tests/test-compose-config.sh` — **OK**: реальный `docker compose`
  CLI валидирует pinned compose с синтетическими legacy/runtime/release env;
  сервисы `api caddy db grafana observer prometheus web`; контейнеры не
  запускались.
- `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s observer/tests -v`
  — **18 tests, OK**.

### 5. Полный изолированный стенд мониторинга

Команда: `bash tests/monitoring_run.sh nas` — **exit 0**; свой проект
`day33-monitoring-qa`, синтетические env, после теста контейнеры/сети/тома
удалены. Пройдены:

- `Caddy 404 закрытых путей, API 401/400/405, Grafana 401 без входа; Web HTTP 200`;
- `Grafana поставила 10 панелей и проксирует живой Prometheus (up=1)`;
- Telegram reporter: только владелец в приватном чате; чужой/группа
  игнорируются; ежедневная сводка без выдуманных чисел;
- инцидент/восстановление: `4/8` ошибок, `0/2` после окна, p95, стоимость
  `0.000122 USD` за 6/10 попыток, алерты warn/crit/восстановление, отсутствие
  ложного восстановления по пустой выборке;
- после восстановления API и Observer с тем же `/state` суточная сводка и
  алерты не продублировались; SQL сохранил данные (`10` попыток, `4` ошибки);
- `/chat` и `/conversations` SSE, RAG-цитата, предложения/подтверждения,
  read-only, история — прошли;
- observer в этом стенде был **один** (проверено по
  `docker ps` с labels проекта/сервиса: 1 контейнер).

### 6. Защита от повторного старого deploy

- Новый `deploy.sh` пишет `current` как
  `day33-inplace-v1 <40hex SHA> <RUN> <release_name>`; старый Day 31/32
  `deploy.sh` разбирает `current` строгим regex
  `^([sha]) ([run]) ([sha].[name])$` и на новом формате завершается ошибкой
  до переключения; общий `deploy.lock` сериализует оба запуска.
- `test_inplace.py` подтверждает: `test_old_deploy_pointer_regex_rejects_new_current`,
  `test_server_side_main_tip_check_rejects_unknown_sha`,
  `test_stale_run_is_skipped`; сервер дополнительно сверяет SHA с tip main
  и отклоняет `RUN <= previous`.
- Онлайн-проверка запуска старого `deploy.sh` на смоделированном VPS не
  выполнялась; вывод основан на коде старого скрипта и stub-тестах.

### 7. Двойной Telegram poller

- В in-place compose ровно один сервис `observer`; в Day 32 observer
  отсутствует; в полном QA-стенде фактически запущен 1 observer. Старый
  Day 32 `.env` не содержит `TELEGRAM_*` (сверено ops read-only ранее);
  deploy не запускает второй observer и не трогает `db`.
- Telegram по умолчанию выключен (пустые `TELEGRAM_BOT_TOKEN`/
  `TELEGRAM_OWNER_ID`), поэтому до отдельного разрешения владельца poller
  не обращается к Telegram; helper `telegram_env.sh` только читает
  `getMe`/`getWebhookInfo` и не вызывает `getUpdates`/`sendMessage`.
- Замечание (не блокер): `verify_new_stack` проверяет, что observer
  запущен, но не проверяет точное число контейнеров observer; обычный
  Compose с одним сервисом и отсутствие observer в Day 32 делают дубль
  маловероятным, но ручное создание второго контейнера с теми же labels
  этой проверкой не отлавливается. Рекомендуется при активации убедиться
  в одном observer вручную (или считать `compose ps -q observer` равным 1).

## Ограничения и что не проверено

- **Реальный VPS не трогался** (запрещено задачей): не проверены live
  `/opt/second-brain/bootstrap` файлы по SHA, существующий `current`,
  `/opt/second-brain/.env` и права, реальный nginx/TLS 443 → Caddy 18031,
  живой backup/restore, systemd/sshd/sudoers. Всё это остаётся условиями
  активации в `RELEASE.md`; bootstrap/скрипты fail-closed при расхождении.
- **GitHub Actions/CD не запускались**: workflow не исполнялся в GitHub;
  нет подтверждения зелёного CI, публикации шести GHCR-образов, их
  labels/digest, environment `day33-vps`, `DAY33_CD_ENABLED`, реального
  forced-command SSH и `known_hosts`. `actionlint` в окружении отсутствует;
  YAML проверен разбором/ручным обзором, не исполнением.
- **Реальный Telegram не проверялся**: использованы только mock-ответы
  (11 unit-тестов helper и Telegram-mock в полном стенде); живые `getMe`/
  `getWebhookInfo`/доставка владельцу не выполнялись. Для реального бота
  нужны отдельное разрешение, выделенный бот, ручной preflight и проверка
  владельцем по `RELEASE.md`.
- **Root/system bootstrap** (`useradd day33-ci`, install в
  `/usr/local/libexec`, `visudo`, sudoers, authorized_keys) не запускался;
  проверены `--no-system` bootstrap и smoke-тест gate. Установку должен
  выполнить администратор на VPS и проверить `sudo -l -U day33-ci`, права
  `/opt/second-brain` и `sshd`.
- **Реальный deploy/rollback на живых контейнерах** не выполнялся: сценарии
  отказа/автоотката проверены stub-тестами (`mock_tools.py`: docker/curl/git/
  flock) и реальным DB-стендом (Flyway/откат приложений). Реальная ошибка
  кандидата в живом compose/nginx не инжектировалась; для этого нужен
  согласованный VPS-стенд/окно.
- **Backup на VPS** не выполнялся; реальный `backup.sh` проверен на
  одноразовом NAS-проекте с синтетической фикстурой. Его внутренняя
  репетиция сверяет число объектов `public` и версию Flyway, а не строки
  (осознанно); ручная проверка строк выполнена отдельно в этом QA. На VPS
  временные БД `second_brain_restorecheck_*` при аварийном завершении
  требуют ручной проверки/удаления только их.
- **Web-браузерный PWA-прогон** (Playwright) не выполнялся в этом окружении
  (нет установленного Chromium); совместимость localStorage/IndexedDB/PWA
  подтверждена побайтным сравнением исходников и HTTP-проверкой cookie.
  Существующий `web/upgrade.mjs` остаётся для браузерного прогона.
- **Day 33 APK**: отдельный пакет `brain.mobile.monitoring33` и тот же
  versionCode 2; установленный Day 32 клиент работает с V6 без переустановки,
  но распространение нового APK — отдельная продуктовая задача (подпись CI
  эфемерна, локальные черновики старого пакета не переезжают).
- **Мелкое расхождение**: workflow допускает `GITHUB_RUN_ID` до 20 цифр, а
  `deploy.sh` — до 18; текущие run_id GitHub (11 цифр) проходят. Рекомендуется
  синхронизировать regex до активации/при росте номеров.
- **Посторонние правки дерева**: исходный `git status` содержал изменения
  Day 31/14/README и untracked-каталоги, не относящиеся к Day 33; они не
  оценивались и не изменялись. Day 32 workflow локально совпадает с
  `origin/main`.

## Вывод

Для in-place перехода V5 → V6 → откат код и локально-стендовые проверки
готовы; **проверки, которые должны были пройти в изолированном стенде,
прошли**. Production-активация остаётся заблокированной до выполнения
организационных и VPS-условий из `RELEASE.md` (согласование SHA,
`transition.approved`, bootstrap, CI/publish, runtime.env, реальный backup
и ручная проверка после переключения). Настоящий QA не заменяет живую
проверку на VPS и не должен использоваться как подтверждение production
готовности.
