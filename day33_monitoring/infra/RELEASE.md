# Day 33 · in-place выпуск Second Brain на VPS

**Не инструкция к немедленному запуску.** Обновляется единственный существующий
Second Brain на `brain.upikapps.ru` (Compose project `second-brain`) с Day 32 V5
на Day 33 V6 и обратно. Второго домена, отдельного vhost/TLS, отдельной рабочей
БД и параллельного экземпляра нет. До выкладки нужны отдельное согласие
владельца на конкретный SHA, зелёный CI этого SHA, установленный bootstrap и
проверенный резервный план.

## Что сохраняется

Фактическое состояние VPS проверено read-only: Ubuntu 24.04, `linux/amd64`,
Docker Engine 29.1.3, Compose 2.40.3; live-релиз
`eaad6c88538b679be65b6be71e5505d1b79fa799` (run 21), четыре контейнера
`db/api/web/caddy` healthy. Не меняются:

- Compose project `second-brain`, PostgreSQL container `second-brain-db-1`, том
  `second-brain_db_data`, БД `second_brain`, пользователь `brain`, его образ и
  healthcheck. `db` **исключён из всех** `compose up`/`down`/`rm` этого
  механизма; меняется только содержимое БД через Flyway нового API;
- существующий Docker network `second-brain_default`, имена сервисов, единый
  продуктовый API/Web;
- nginx `brain.upikapps.ru` и его TLS-сертификаты, loopback-порты Caddy
  `18031/tcp` и `18431/tcp+udp`, bind-mount моделей
  `/opt/second-brain/models:/models:ro`;
- legacy-файлы `/opt/second-brain/bootstrap/compose.yaml`,
  `/opt/second-brain/bootstrap/infra/Caddyfile`, `/opt/second-brain/.env`,
  старый `deploy.sh`, старые образы Day 32 по digest и `day31-ci` доступ.

Новый закрытый Compose лежит в [inplace/compose.yaml](inplace/compose.yaml):
те же project/network/тома/порты, но Caddy берётся из нового образа (старый
bind-mount Caddyfile не переносится), добавлены `prometheus`, `grafana` и
`observer`. Caddy закрывает `/internal`, `/actuator`, `/metrics`; Grafana
слушает только `127.0.0.1:${GRAFANA_PORT:-3033}` и доступна только через
SSH-туннель. Prometheus, Grafana и observer не публикуются в nginx.

## Файлы и права на VPS

Администратор устанавливает [bootstrap](inplace/bootstrap.sh) root-сессией:

```sh
sudo bash day33_monitoring/infra/inplace/bootstrap.sh \
  --ci-pubkey /path/to/day33-ci.pub
```

Скрипт не редактирует старые файлы, `.env`, nginx, тома и контейнеры. Он
проверяет SHA-256 существующих bootstrap compose/Caddy, создаёт
`/opt/second-brain/inplace`, устанавливает `deploy.sh`, `backup.sh`,
`telegram_env.sh`, `compose.yaml`, `runtime.env.example`, манифест
`bootstrap.sha256`, root-версию gate `/usr/local/libexec/day33-deploy-gate` и
`/etc/sudoers.d/day33-ci`. С `--ci-pubkey` создаётся только отдельная
учётная запись `day33-ci` с одной per-key записью:

```text
restrict,command="/usr/local/libexec/day33-deploy-gate" <публичный ключ day33-ci>
```

Пароль `day33-ci` не задаётся; Shell/PTY/forwarding запрещены `restrict`.
`day33-ci` не входит в группу Docker и не имеет других sudo-правил. Ключ
Day 31 не переиспользуется. Перед активацией проверьте `visudo -cf
/etc/sudoers.d/day33-ci`, эффективную политику `sudo -l -U day33-ci`, права
`/opt/second-brain` (`root:root 0700`) и `sshd`/audit (stdin deploy не должен
попадать в журналы; не ослабляйте аудит). Для локальных тестов bootstrap
поддерживает `--no-system --target DIR`; на VPS этот режим не используется.

`runtime.env` создаёт и поддерживает только оператор, `root:root 0600`:

```sh
sudo install -m 0600 /opt/second-brain/inplace/runtime.env.example \
  /opt/second-brain/inplace/runtime.env
# затем заполните файл редактором; не печатайте и не копируйте его содержимое
```

Обязательные новые ключи: `BRAIN_MONITOR_TOKEN`, `GRAFANA_ADMIN_PASSWORD`.
Остальные (`BRAIN_LLM_*`, `GRAFANA_PORT`, `PROMETHEUS_RETENTION_*`,
`OBSERVER_*`, `TELEGRAM_*`, `BRAIN_MONITOR_RETENTION_DAYS`) — по образцу
[runtime.env.example](inplace/runtime.env.example). Файл не должен содержать
`*_IMAGE`, `BRAIN_VERSION`, `POSTGRES_PASSWORD`, `BRAIN_INVITE`, `BRAIN_SITE`,
`BRAIN_BIND`, `BRAIN_HTTP_PORT`, `BRAIN_HTTPS_PORT`, `BRAIN_MODEL_HOST_DIR`,
`DEEPSEEK_API_KEY`, `BRAIN_DB_NAME` и Compose/Docker override-переменные:
существующий `.env` и `release.env` остаются единственными источниками
legacy-конфигурации и release identity. Deploy отклоняет такие ключи до
обращения к Docker. Значения не выводятся в лог.

Legacy `.env` читается как файл compose-переменных, не изменяется и не
копируется. Путь берётся из существующего `/opt/second-brain/runtime-env-path`
(на VPS — `/opt/second-brain/.env`). Новый `compose.yaml` передаётся вместе с
`.env`, `runtime.env` и `release.env`; порядок файлов: legacy → runtime →
release. `docker compose config` запускается только с `--quiet` и подавленным
выводом; `docker inspect` никогда не печатает env.

## Штатное обновление bootstrap при новом SHA

Первый `bootstrap.sh` устанавливает доступ; для последующей замены только
кода из нового одобренного SHA используйте [update-bootstrap.sh](inplace/update-bootstrap.sh),
запуская его root-сессией из распакованного архива этого SHA **без**
`--ci-pubkey`:

```sh
sudo bash day33_monitoring/infra/inplace/update-bootstrap.sh
```

Он берёт общий `/opt/second-brain/deploy.lock`, проверяет старый
`inplace/bootstrap.sha256` и неизменность установленных compose/backup,
вызывает `bootstrap.sh` без замены ключа (authorized_keys и пользователь
`day33-ci` не трогаются), затем сверяет новые установленные файлы с
исходниками принятого SHA и проверяет gate/sudoers/visudo. До и после
сравниваются SHA-256 `runtime.env`, `transition.approved` (если есть),
`previous` (если есть), `current`, legacy `.env`, `bootstrap/compose.yaml`,
`bootstrap/infra/Caddyfile` и `authorized_keys`; любое расхождение — отказ
обновления. `runtime.env` должен оставаться `root:root 0600`, а
`transition.approved` не перезаписывается: если новому SHA нужно отдельное
одобрение до первого перехода, его оформляют отдельно после согласования,
а не в ходе обновления кода. Это обновление не запускает deploy:
`current`/release/БД/образы не меняются. Для локального теста допустимы
`--target DIR --no-system`; на VPS они не используются.

Исправленный `deploy.sh` проверяет mounts через `docker inspect --format
'{{json .Mounts}}'`: Type, Source и Destination bind-монтирования, а также
Type, имя, Destination и канонический путь тома для volume; шаблон с `.Name`
для bind-монтирования больше не используется (Docker 29 возвращает для bind
map без ключа Name). Шаблон состояния использует `index .State "Health"`,
поэтому отсутствие healthcheck у observer не ломает проверку остальных полей.
Регрессия проверяется на реальном Docker 29 изолированным
контейнером с bind и named volume: [test-docker29-mounts.sh](tests/test-docker29-mounts.sh).

## SSH и GitHub

Отдельный GitHub Environment `day33-vps`: vars `DAY33_VPS_HOST=194.87.1.189`,
`DAY33_VPS_USER=day33-ci`; secrets `DAY33_VPS_SSH_KEY` (приватная часть
отдельного ключа, не на VPS) и `DAY33_VPS_KNOWN_HOSTS` (закреплённый host key).
Это не `day31-*` и не доступ Day 32. Deploy job разрешён только для push в
`main` исходного репозитория `IlyaLivingstone/ai-advent-challenge-10` по
путям Day 33; PR не получает секретов. `workflow_dispatch` с
`release_bundle=true` остаётся ручной сборкой без publish/deploy.

Deploy job дополнительно включён только при repository variable
`DAY33_CD_ENABLED == 'true'`. До согласования первого SHA переменная пуста:
merge публикует образы, но не деплоит. Включение переменной — отдельное
действие владельца; для автоматических последующих обновлений владелец может
дополнительно включить required reviewers у environment `day33-vps`.

Workflow проверяет, что `SHA` совпадает с tip `origin/main` через `git
ls-remote`. Серверная часть повторяет эту проверку по публичному репозиторию
без токена (fail closed) и отклоняет `RUN`, если он не больше сохранённого.
`RUN` — `github.run_id` (уникален и не меняется при ре-ране). После успешного
deploy он сохраняется в `current`; ре-ран успешного run отклоняется, ре-ран
неуспешного/автооткатанного run допустим.

## Протокол deploy

SSH forced-command принимает только литерал `day33-deploy-v1`; исходная
команда не интерпретируется. Gate передаёт stdin в root-only `deploy.sh`:

```text
SECOND_BRAIN_DEPLOY_V1
SHA=<40 hex>
RUN=<положительный int, github.run_id>
DIGEST_API=sha256:<64 hex>
DIGEST_WEB=sha256:<64 hex>
DIGEST_CADDY=sha256:<64 hex>
DIGEST_PROMETHEUS=sha256:<64 hex>
DIGEST_GRAFANA=sha256:<64 hex>
DIGEST_OBSERVER=sha256:<64 hex>
ACTOR=<github actor>
TOKEN=<краткоживущий github token с packages:read>
```

Ровно 11 LF-строк, один финальный LF, без CR/NUL и лишних строк, не более
4096 байт. Никаких тегов, compose-файлов, скриптов или путей из CI. Сервер
разрешает только шесть фиксированных GHCR-пакетов
`ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-{api,web,caddy,prometheus,grafana,observer}`
по digest; для всех шести обязательны `linux/amd64`, совпадение `RepoDigests`,
`org.opencontainers.image.revision == SHA` и
`org.opencontainers.image.source == https://github.com/IlyaLivingstone/ai-advent-challenge-10`.
PostgreSQL-образ в протокол не входит.

Сервер локализует существующий `db` по Compose-меткам, проверяет его health и
том `second-brain_db_data`; старый и новый Compose не могут запускать `db`.
Перед любым переключением выполняется:

1. общий `flock` на `/opt/second-brain/deploy.lock` (этот же lock использует
   старый `deploy.sh` Day 31/32) и проверка формата `current`/release;
2. проверка неизменности legacy bootstrap и `runtime.env`, манифеста
   in-place-файлов, живого стека и его версии;
3. pull шести образов по digest во временный `DOCKER_CONFIG` (токен только в
   stdin/памяти/временном файле с `0600`, не в argv и не в логах);
4. `pg_dump -Fc --no-owner --no-acl` существующей БД `second_brain`,
   `pg_restore --list` и **репетиция восстановления** в новую одноразовую БД
   на том же PostgreSQL с проверкой схемы (число объектов public) и версии
   Flyway (без сравнения изменяемых во время deploy пользовательских строк);
   production-БД и том при этом не изменяются, временная БД удаляется;
   при аварийном завершении процесса убедитесь, что одноразовая БД
   `second_brain_restorecheck_*` не осталась, и удалите только её;
5. `docker compose … config --quiet`, затем `up -d --no-deps --no-build
   --pull never --wait --wait-timeout 240` только для
   `api web caddy prometheus grafana observer`;
6. проверка всех сервисов (`healthy`/running, project/service/config/file/
   mounts), неизменности `db` container ID и образа, публичных
   `/api/v1/health`, `/api/v1/version`, `/release.txt` через существующий
   nginx/TLS (ровно SHA), 404 для `/internal/monitoring/v1/summary`,
   `/actuator/prometheus`, `/metrics` и кодированного пути, Prometheus target
   `second-brain=up`, Grafana `401` без входа и только на loopback.

Только после всех проверок атомарно публикуются `current` в формате
`day33-inplace-v1 <SHA> <RUN> <release_name>` и `inplace/previous` (прежняя
запись). Каждый release-каталог содержит снимок `compose.yaml`, его
`compose.sha256` и `release.env` (7 строк: `BRAIN_VERSION` и шесть image
refs). `current` и `previous` не меняются при неуспехе.

После записи нового `current` старый Day 31/32 `deploy.sh` после взятия того
же lock падает на разборе неизвестного формата `current` и не меняет ни
контейнеры, ни БД. Не запускайте старый deploy как обходной путь. На время
первого окна не должно быть активного старого deploy-запуска; общий lock
сериализует их, но старый запуск, завершившийся до нового, изменит прежний
`current` и потребует повторной проверки baseline.

## Первое переключение (V5 → V6)

Это единственное необратимое по номеру `current` действие; оно требует
отдельного согласования конкретного SHA и выполняется один раз.

1. Убедиться, что live Day 32 здоров и соответствует `current`; сохранить
   вывод и каталог прежнего release. Не останавливать `db` и не удалять старые
   образы/тома.
2. Установить bootstrap-файлы и отдельный доступ `day33-ci` по разделу выше;
   старые `/opt/second-brain/bootstrap`, `deploy.sh`, `.env`, nginx и ключи
   Day 31/32 не менять. Проверить gate тестом без VPS
   ([test-gate.sh](tests/test-gate.sh)).
3. Создать `runtime.env` (`0600`) с новыми обязательными ключами; Telegram
   оставить пустым. Записать в `inplace/transition.approved` ровно одобренный
   SHA (одна строка, `0600`); без этого сервер не разрешит переход старого
   формата. Это отдельный серверный предохранитель для первого SHA.
4. Получить зелёный CI нужного SHA и опубликованные шесть `day33-*` образов;
   проверить, что изменённые образы имеют labels source/revision, а API/Web —
   `BRAIN_VERSION=SHA`. `day31-vps` и его секреты не переиспользовать.
5. После разрешения владельца включить `DAY33_CD_ENABLED=true` и запустить
   deploy job для этого SHA (ре-ран run после включения переменной или новый
   push в main). Первый deploy сам сделает backup, репетицию restore,
   переключение без `db`, проверки и запись нового `current`; при сбое он
   вернёт старый Day 32.
6. Проверить результат руками: `current`, последний backup, healthy всех
   контейнеров проекта кроме `db` (db должен иметь тот же container ID и
   образ), публичный `https://brain.upikapps.ru/release.txt`,
   `/api/v1/health`, `/api/v1/version`, закрытые пути, Grafana через туннель,
   Prometheus target, данные и историю через UI/API. Зафиксировать время,
   release name, SHA-256 backup вне секретов.

## Откат и миграции

**V13 → V14:** добавляются пустой по умолчанию массив `notes.context_terms` и триггер очистки. Версия модели не меняется. Перед выпуском проверьте восстановление резервной копии. Для отката на V13 оставьте схему V14, верните предыдущие образы. Обогащение старых заметок — отдельная операция только по согласованию.

**V12 → V13: обычного автоматического отката недостаточно.** В V13 столбцы
`brain_chunks.embedding` и `brain_task_search.embeddings` переходят с 384 на
1024 измерения со сбросом E5-векторов. Добавляются `notes.search_terms text[]`
и `brain_note_search` для метаданных. CI не доставляет веса. Не запускайте
обычный автоматический переход через эту границу без согласованного окна:

1. Приостановите автоматический CD и запись. Подготовьте отдельно проверенную
   [пару файлов BGE-M3](../README.md#локальный-поиск--bge-m3-v13), сохраните
   старые веса, образы и конфигурацию. Сделайте резервную копию БД до V13 и
   проверьте восстановление в изолированном PostgreSQL с pgvector.
2. Остановите API с E5. Подключите BGE-M3 только для чтения и запустите
   согласованный API с V13. Обработчик при старте переиндексирует данные
   локально, не запрашивая облачное обогащение. Проверьте Flyway, отсутствие
   предупреждения `Local BGE-M3 unavailable`, текстовый поиск и заполнение
   векторов на доступных заметках и задачах. Один `health` не отличает
   успешную загрузку модели от перехода на текстовый поиск.
3. Для возврата к E5 после применения V13 остановите запись и API, сохраните
   свежую копию, согласуйте судьбу записей после backup. **Восстановите БД
   из копии до V13** по процедуре ниже, затем верните прежние веса и API.
   Не запускайте старый API с E5 поверх схемы V13. Автоматический откат
   контейнеров не восстанавливает ни БД, ни модель.

**Автоматический откат** выполняется при ошибке запуска/проверки кандидата:

- для первого перехода возвращаются старые compose/Caddy/images (включая
  `caddy:2.10.2-alpine`), новые контейнеры `prometheus/grafana/observer`
  удаляются (`rm`, без томов), затем проверяются healthy, версия и публичные
  endpoint'ы Day 32;
- для последующего обновления возвращается предыдущий release-каталог
  (`compose.yaml`, `release.env`, image refs) и проверяется его версия;
- `current` в обоих случаях остаётся прежним; `db` не пересоздаётся; тома,
  образы, backup и каталоги release не удаляются; автоматического restore БД
  нет. При неудаче самого отката остановитесь, не удаляйте тома и не
  перезапускайте старый API поверх несовместимой схемы без ручного плана.

**Миграция V6** (`llm_attempt`, `llm_tool_execution`) только добавляет две
таблицы и индексы; V1–V5 и OpenAPI совпадают с фактическим Day 32. Flyway
11.7.2 по умолчанию игнорирует future-миграции: на синтетическом стенде
подтверждено, что старый Day 32 стартует на БД с V6 (WARN о версии 6),
читает/пишет V5-данные; V6-таблицы при откате сохраняются. Поэтому
автоматический restore для отката приложения не нужен и запрещён.
Это относится только к additive V6; для любой не-additive
миграции нужен отдельный анализ совместимости, репетиция восстановления и
согласованный план, иначе deploy должен быть остановлен.

Если прежняя сборка всё же не работает с применённой схемой: остановить
запись, снять отдельную свежую копию, восстановить доверенный pre-migration
архив в чистую PostgreSQL 16/pgvector (`pg_restore --exit-on-error
--single-transaction --no-owner --no-acl`) и только после ручной проверки
подключать приложение. Согласовать потерю данных между backup и остановкой.
Никогда не выполнять `docker compose down --volumes`, `prune`, `rm` тома
`second-brain_db_data` или ручное удаление V6-таблиц.

**Ручной откат после успешного deploy** — только root-оператор, с тем же
lock, свежим backup и проверкой совместимости. Для предыдущего in-place
релиза используйте строку из `inplace/previous`: её 4-й формат содержит имя
release-каталога; запускайте его snapshot с тем же `second-brain`, legacy
`.env`, `runtime.env` и `release.env`, только сервисы без `db`. Для старого
Day 32 используйте прежние `bootstrap/compose.yaml`, старый release.env и
старые образы, предварительно удалив только новые контейнеры
`prometheus/grafana/observer` (без томов); верните `current` в 3-полевой
формат только после отключения старого CI, иначе старый deploy снова станет
возможен. Автоматический restore БД при этом не выполняется.

## Последующие обновления

После первого успешного перехода каждый push в `main` по путям Day 33
(включая документацию, чтобы любой сдвиг main давал новый run) проходит
CI/publish, а deploy job при `DAY33_CD_ENABLED=true` передаёт шесть digest
через ограниченный gate. Сервер сверяет SHA с main, RUN с `current`, делает
backup + репетицию restore, переключает только
`api/web/caddy/prometheus/grafana/observer`, проверяет версию/health/
изоляцию и при ошибке автоматически возвращает предыдущий release-каталог.
Старые release-каталоги, образы и backup не удаляются. Ручные изменения на
VPS в обход gate (compose, теги, `.env`, `runtime.env`, контейнеры) запрещены
на время автоматического CD; изменение конфигурации делается отдельным
bootstrap/согласованным окном и новым release snapshot.

## Секреты и Telegram

- Секреты: legacy `.env` (существующие `POSTGRES_PASSWORD`, `BRAIN_INVITE`,
  `DEEPSEEK_API_KEY`), новый `inplace/runtime.env` (`BRAIN_MONITOR_TOKEN`,
  `GRAFANA_ADMIN_PASSWORD`, опционально Telegram/LLM tarif), GHCR-токен только
  в stdin deploy, SSH-ключ только в GitHub secret. Ни `.env`, ни
  `runtime.env`, ни `release.env`/backup не попадают в git, CI-артефакты,
  логи или переданные сообщения. Не печатать `docker compose config` без
  `--quiet` и `docker inspect` env; не передавать Telegram-секреты в CI.
- Telegram выключен, пока `TELEGRAM_BOT_TOKEN`/`TELEGRAM_OWNER_ID` пусты.
  Включение — только после отдельного согласия владельца на выделенного бота
  (не DSH-мост и не Day 32). Заполните значения в `runtime.env` и пересоздайте
  **только** observer с тем же `/state`:

  ```sh
  release=$(awk '{print $4}' /opt/second-brain/current)
  dir=/opt/second-brain/releases/$release
  docker compose -p second-brain --project-directory "$dir" -f "$dir/compose.yaml" \
    --env-file /opt/second-brain/.env --env-file /opt/second-brain/inplace/runtime.env \
    --env-file "$dir/release.env" up -d --no-build --pull never --force-recreate observer
  ```

  Не используйте `restart` (он не перечитывает env), не поднимайте второй
  poller, не удаляйте `/state`. Отключение доставки — очистить Telegram-ключи
  в `runtime.env`, пересоздать observer тем же способом.
- До обращения к Telegram: `bash /opt/second-brain/inplace/telegram_env.sh
  status` (только `env_file=missing|mode_not_0600|ok` и
  `set|unset|official|other`, без значений). Перед разрешённой проверкой:
  `preflight` валидирует token/owner/official origin (неофициальный origin
  допускается только с `SYNTHETIC-` токеном), вызывает только GET `getMe` и
  GET `getWebhookInfo`; при ошибке печатает только `ok: false`/`response:
  invalid`, без description/URL/ID. `EXPECTED_BOT_USERNAME` — только для
  сравнения без печати username. `getUpdates`, сброс webhook, `sendMessage`
  здесь запрещены.
- После preflight (`getMe ok`, `webhook_set=false`) владелец пишет боту первым
  в личный чат; проверяются `/status`, «Что происходит?», `/summary вчера` с
  read-only сверкой `GET /internal/monitoring/v1/summary` за тот же интервал
  (через loopback, без печати токена), негативные проверки чужого аккаунта,
  группы и пересылки, ежедневная сводка после 09:00 МСК и отсутствие дублей
  после штатного рестарта observer с тем же `/state`. Реальные сбои провайдера
  не провоцировать. Логи и `/state` проверить на отсутствие секретов.

## TLS, nginx и Grafana

Новый vhost, DNS-запись и сертификат **не создаются**. Существующий nginx
`brain.upikapps.ru`->`127.0.0.1:18031` и TLS остаются как есть; Caddy получает
`BRAIN_SITE=:80` и тот же loopback-порт. Не добавляйте Grafana/Prometheus или
служебные API в nginx. Grafana смотрится только через отдельный SSH-туннель:

```sh
ssh -N -o ExitOnForwardFailure=yes -L 3033:127.0.0.1:3033 root@194.87.1.189
```

Порт `3033` — loopback; без входа Grafana отвечает `401`.

## Проверки перед активацией и локальные тесты

```sh
cd day33_monitoring
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest infra.tests.test_inplace -v
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest infra.tests.test_telegram_env -v
sh infra/tests/test-gate.sh
sh infra/tests/test-compose-config.sh
```

Docker 29 regression (запускать на Docker 29 host/NAS, только изолированные
контейнер, volume и временный bind-каталог; без production):

```sh
DOCKER_TEST_IMAGE=nginx:alpine bash infra/tests/test-docker29-mounts.sh infra/inplace/deploy.sh
```

Тесты используют только локальные stub'ы docker/curl/git/flock (без VPS,
Docker daemon, сети, реальных секретов и Telegram): успешный первый переход,
повторный/stale run, неверный протокол, отсутствие SHA-approval, неверный
digest/provenance, обязательный backup и провал репетиции restore, откат
Day 32 при сбое запуска/проверки, откат предыдущего in-place snapshot, запрет
запуска `db`, сохранение томов и неизменность старых файлов, отсутствие
секретов в выводе. `test-compose-config.sh` дополнительно валидирует
фактическим Docker Compose CLI синтаксис pinned compose с синтетическими
env-файлами, не запуская контейнеры. Отдельный
[`upgrade_v5_v6.py`](../tests/upgrade_v5_v6.py)
 на одноразовом PostgreSQL проверяет Flyway V5 → V14. Перед этим отдельная
транзакция воспроизводит SQL до V12, создаёт синтетические векторы E5 и
проверяет переход на V13, затем отменяется. Старый клиентский API проверяется
**без модели**: это проверка сессий и данных, не откат E5. Запуск после
сборки обоих JAR из каталога Day 33 на разрешённом локальном Docker:
`PYTHONDONTWRITEBYTECODE=1 python3 tests/upgrade_v5_v6.py --context default`.
Проверка cookie требует, чтобы Day 33 использовал то же
имя Web cookie `brain_refresh`, что и Day 32, иначе после перехода/отката
Web-сессии требуют повторного входа. Android-пакет Day 33 отличается от
Day 32 (`monitoring33`), поэтому установка APK и локальные черновики — отдельная
продуктовая совместимость; серверные данные и аккаунт сохраняются.

## Блокеры до активации

- нет отдельного согласия владельца на конкретный SHA и серверного
  `transition.approved`;
- workflow Day 33 и публикация шести GHCR-образов ещё не подтверждены зелёным
  run с нужными labels/digest; CI/GitHub/VPS в рамках этой подготовки не
  менялись;
- bootstrap, `day33-ci`, SSH-ключ/known_hosts, environment `day33-vps`,
  `DAY33_CD_ENABLED` и `runtime.env` на VPS не установлены;
- реальный backup/restore rehearsal на VPS не выполнялся (тесты — на stub'ах);
- до активации проверить cookie `brain_refresh` в Day 33 и отсутствие
  несовместимых изменений клиентов; для будущих не-additive миграций нужен
  отдельный план.
