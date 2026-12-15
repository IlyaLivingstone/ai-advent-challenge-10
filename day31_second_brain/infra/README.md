# Эксплуатация Second Brain

## Локальный запуск

Нужны Docker с Compose v2 (`up --wait`) и свободные порты 8080/8443. Из `day31_second_brain/` один раз:

```bash
umask 077
cp .env.example .env
mkdir -m 0755 -p infra/models
mkdir -p infra/backups
```

Заполните `POSTGRES_PASSWORD` и `BRAIN_INVITE` разными случайными значениями, например созданными менеджером паролей. Не передавайте их в аргументах команд и не печатайте `.env` или полный результат `docker compose config`. Не задавайте переменные релиза в `.env`.

После настройки весь стек запускается одной командой:

```bash
docker compose up -d --build --wait --wait-timeout 240
```

Откройте `http://localhost:8080`. Этот режим доступен только на компьютере с Docker. Для PWA на iPhone и для Android нужен доступный им HTTPS origin; адрес `localhost` на телефоне указывает на телефон. Проверка через тот же origin:

```bash
curl --fail http://localhost:8080/api/v1/health
curl --fail http://localhost:8080/api/v1/version
curl --fail http://localhost:8080/release.txt
```

Только Caddy публикует порты. Он сохраняет URI `/api/*` и передаёт SSE без буферизации и сжатия. Flyway запускается в API после готовности PostgreSQL; PG-данные и сертификаты Caddy в именованных volumes. `restart: unless-stopped` поднимает контейнеры после старта Docker, если их не остановили вручную. Не запускайте `docker compose down -v` на рабочем проекте.

### Модель и секреты

Каталог модели подключён к API в `/models` только на чтение; он не входит в образы и backup БД. Для embeddings положите туда `model.onnx` и `tokenizer.json` одной проверенной версии [Xenova/multilingual-e5-small](https://huggingface.co/Xenova/multilingual-e5-small). ONNX-файл из `onnx/model.onnx` положите под именем `model.onnx`; зафиксируйте ревизию и контрольные суммы вне репозитория и обеспечьте доступ на чтение UID 10001. Автоматического скачивания нет. Отсутствие модели и/или необязательного `DEEPSEEK_API_KEY` не блокирует старт, но соответствующие AI-функции недоступны. Ключ храните только в локальном `.env`/VPS secret storage. Внешняя отправка незакрытых заметок возможна при включённом облачном ИИ; режим private не отправляет их.

### Backup и восстановление

```bash
bash infra/backup.sh "infra/backups/second-brain-$(date -u +%Y%m%dT%H%M%SZ).dump"
```

Это согласованный `pg_dump` логической БД, включая заметки, AI-индекс и Flyway. Результат закрыт правами файловой системы и ещё не зашифрован. Храните зашифрованную копию вне VPS с ограниченным сроком хранения; архив содержит пользовательские тексты и данные авторизации, в том числе записи, удалённые после создания архива. `.env`, модель и Caddy certificates резервируются отдельной политикой и в SQL-архив не попадают.

Проверяйте восстановление сначала на отдельной чистой машине. Следующая команда **заменяет содержимое схемы `public`** в проекте `second-brain`; с рабочей БД сделайте отдельный свежий backup, переведите приложение в окно обслуживания и запретите одновременный deploy. Используйте только доверенный архив совместимого релиза и той же версии PostgreSQL/pgvector.

```bash
bash infra/restore.sh --replace-existing infra/backups/second-brain-YYYYMMDDTHHMMSSZ.dump
docker compose up -d --no-build --wait --wait-timeout 240
```

После restore Caddy/API/web остаются остановленными до явного запуска. Если restore прерывается по ошибке SQL, схема откатывается в той же транзакции. Временный SQL-файл создаётся рядом с архивом с правами `0600`; держите этот каталог закрытым, особенно при аварийном завершении процесса.

## Bootstrap VPS — только после разрешения владельца

1. Подготовьте выделенный Linux `amd64`, Docker Compose v2 и системные `bash`, `tar`, `flock`, `curl`, `jq`. Настройте запуск Docker при старте ОС (`sudo systemctl enable --now docker`), DNS A/AAAA и firewall для 80/tcp, 443/tcp и опционально 443/udp. Поднимайте AAAA только с реально работающим IPv6. Не открывайте PostgreSQL и API наружу. Требуется доступ к GHCR, ACME и DNS. Деплой проверяет сертификат публичного домена через локальный порт 443; CDN не должен быть единственным источником TLS.
2. Создайте выделенного пользователя деплоя с доступом к Docker и приватным каталогом `/opt/second-brain`, принадлежащим ему (`0700`). Доступ к Docker фактически даёт root-права; не выдавайте его непроверенным пользователям. Установите как `/opt/second-brain/deploy.sh` проверенную копию этого `infra/deploy.sh`. Обновление самого `deploy.sh` — отдельное ручное действие. Для ключа CI используйте отдельную пару, запретите forwarding/PTY, ограничьте сервер SSH согласно политике. Для приватных образов выполните `docker login ghcr.io` **на VPS как deploy user** через `--password-stdin` с токеном только на чтение пакетов; пароль/токен не передаётся Actions в SSH.
3. В `/opt/second-brain/site-host` запишите только DNS-имя в нижнем регистре (без URL/порта); в `/opt/second-brain/repository` — `owner/repository` в нижнем регистре. Создайте `/opt/second-brain/models`; установите модель как описано выше или оставьте этот каталог пустым. Создайте `/opt/second-brain/.env` из `.env.example` с правами `0600`, заполните секреты и задайте `BRAIN_SITE` тем же DNS-именем без схемы, `BRAIN_BIND=0.0.0.0`, `BRAIN_HTTP_PORT=80`, `BRAIN_HTTPS_PORT=443`, `BRAIN_MODEL_HOST_DIR=/opt/second-brain/models`. Для ротации пароля уже созданной БД меняйте роль PostgreSQL и конфиг согласованно: `POSTGRES_PASSWORD` не обновляет существующий volume.
4. GitHub Environment `day31-vps`: vars `VPS_HOST` (SSH host, порт 22), `VPS_USER`; secrets `VPS_SSH_KEY` (выделенный приватный ключ) и `VPS_KNOWN_HOSTS` (полная проверенная строка known_hosts, не результат непроверенного сканирования). Настройте ограничение deployment branch `main`, защиту `main` и review окружения, если каждое изменение VPS требует ручного подтверждения. CI для PR/dispatch ничего не публикует и не деплоит. Первый push в `main` с относящимися к Day 31 изменениями запускайте только после разрешения.

### Контроль версии и откат

Успешные CI jobs публикуют два образа в `ghcr.io/<owner>/<repo>/{api,web}:<git-sha>`. На VPS проверяется label `org.opencontainers.image.revision`, затем Compose использует полученные digests. Файлы Compose/Caddy берутся из того же commit. Готовность подтверждается через HTTPS: status `UP` и ожидаемый SHA в `health`/`version`, тот же SHA в `release.txt`. `flock` исключает параллельный deploy; `current` атомарно фиксирует SHA, номер workflow и каталог удачного релиза. Повтор успешного run или более старый run игнорируется.

Перед заменой активного релиза сохраняется backup БД. Если кандидат не проходит проверки, скрипт восстанавливает прежние конфиг и образы по digest и повторяет проверку, но **не откатывает БД автоматически**, чтобы не уничтожить записи. Flyway-миграции для автоматического отката приложения обязаны оставаться совместимыми с предыдущим API (expand/contract); несовместимая миграция требует ручного плана восстановления и отдельного разрешения. Если первый кандидат не стартует, контейнеры останавливаются без удаления volumes.

Первый запуск workflow поверх уже работающего ручного стека — отдельное согласованное окно. Если `/opt/second-brain/current` ещё нет, автоматического отката к прежним образам тоже нет; `deploy.sh` сделает backup, только если найдёт запущенную `db` в проекте Compose `second-brain`. Поэтому перед таким окном сделайте отдельный ручной backup, убедитесь, что прежний стек использует тот же project name (иначе возможны два стека и конфликт портов), и не удаляйте `current`/volumes при незнакомом формате `current`. После изменения `infra/deploy.sh` его установленную копию на VPS обновляют вручную: workflow доставляет только `compose.yaml`, `infra/Caddyfile`, `infra/compose.sh`, `infra/backup.sh` и `infra/restore.sh`.

Для ручной диагностики/восстановления используйте каталог из третьего поля `/opt/second-brain/current`; на время работ заблокируйте новые запуски deploy (тот же `/opt/second-brain/deploy.lock` либо пауза окружения и ожидание активного deploy). Например, из `$release_dir`:

```bash
export BRAIN_ENV_FILE=/opt/second-brain/.env
export BRAIN_RELEASE_ENV="$PWD/release.env"
bash infra/backup.sh /opt/second-brain/backups/manual-before-restore.dump
# Только после проверки архива и отдельного подтверждения замены данных:
bash infra/restore.sh --replace-existing /opt/second-brain/backups/CHOSEN.dump
source infra/compose.sh
brain_compose up -d --no-build --wait --wait-timeout 240
```

Настройте ротацию архивов и не удаляйте каталог/образы текущего и предыдущих релизов, пока они нужны для восстановления. Не переносите в эту установку старые рабочие volume/индексы как тестовые данные.
