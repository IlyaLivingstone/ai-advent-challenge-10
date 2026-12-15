# Локальная приёмка сервера и AI

Запускайте команды из `day31_second_brain` с JDK 21, уже доступными PostgreSQL 16/pgvector 0.8.1 и локальными файлами модели. Не используйте рабочую или ранее созданную БД; все примеры работают с новым кластером. Если требуемый порт занят, выберите свободный и замените его в командах, не останавливая чужой сервис.

## Контракт и автоматические тесты

```sh
python3 contract/generate.py --check
```

Проверка сравнивает содержимое 29 сгенерированных Java/Kotlin/TypeScript файлов без записи. Для проверки чистой генерации скопируйте только `contract/generate.py` и `contract/openapi.json` во временный каталог, запустите там `python3 generate.py` и сравните полученный `generated` с репозиторием.

В отдельном терминале настройте `PATH` так, чтобы `initdb`, `pg_ctl`, `createdb` и `psql` относились к вашей установленной PostgreSQL 16 с pgvector. Установите `E5_DIR` в абсолютный путь к подготовленным файлам из [AI README](../ai/README.md#локальный-e5). Не запускайте такой кластер на сетевом интерфейсе: у него тестовая `trust`-аутентификация.

```sh
set -e
scratch=$(mktemp -d "${TMPDIR:-/tmp}/day31-qa.XXXXXX")
trap 'pg_ctl -D "$scratch/data" -m fast -w stop >/dev/null 2>&1 || true; printf "Временный каталог: %s\n" "$scratch"' EXIT
initdb -D "$scratch/data" -U day31_qa --auth=trust --encoding=UTF8 --locale=C
pg_ctl -D "$scratch/data" -l "$scratch/pg.log" -o "-h 127.0.0.1 -p 55831 -k ''" -w start
for db in brain_backend_test brain_ai_test brain_ollama_test; do
  createdb -h 127.0.0.1 -p 55831 -U day31_qa "$db"
done
psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 55831 -U day31_qa -d brain_ai_test \
  -c 'CREATE EXTENSION vector WITH SCHEMA public;'
env -u DEEPSEEK_API_KEY DAY31_REQUIRE_POSTGRES_TESTS=true \
  DAY31_TEST_DB_URL=jdbc:postgresql://127.0.0.1:55831/brain_backend_test \
  DAY31_TEST_DB_USERNAME=day31_qa DAY31_TEST_DB_PASSWORD='' \
  BRAIN_TEST_PG_URL=jdbc:postgresql://127.0.0.1:55831/brain_ai_test \
  BRAIN_TEST_PG_USER=day31_qa BRAIN_TEST_PG_PASSWORD='' \
  BRAIN_TEST_MODEL_DIR="${E5_DIR:?укажите абсолютный путь к E5}" \
  ./gradlew :contract:check :shared:domain:check :shared:client:check :backend:build :ai:test
```

В XML-отчётах `backend/build/test-results/test` и `ai/build/test-results/test` проверьте, что нет failures, errors или skipped. PostgreSQL, миграции и ONNX-инференс здесь настоящие; PostgreSQL-тесты приложения подменяют генерацию, а тесты Spring AI используют локальный HTTP recorder, не модель. Артефакт сервера — `backend/build/libs/second-brain.jar`.

## Настоящий локальный RAG без API-ключа

Пока временный PostgreSQL запущен, выполните сценарий [реальной генерации Ollama](../ai/README.md#реальная-генерация-через-локальную-ollama). Вместо приведённого там URL базы используйте `jdbc:postgresql://127.0.0.1:55831/brain_ollama_test`, пользователя `day31_qa`, пустой пароль и свой каталог `E5_DIR`. Заранее убедитесь, что `qwen:1.8b` уже есть в локальном хранилище; на время проверки отключите облачные функции Ollama (`OLLAMA_NO_CLOUD=1`). Backend и Ollama должны слушать только `127.0.0.1`; у backend должен быть только фиктивный `DEEPSEEK_API_KEY` и `BRAIN_DEEPSEEK_BASE_URL=http://127.0.0.1:11435/v1`.

Критерий: ответ `source → delta → done`, точная цитата привязана к ID и версии заметки, та же цитата сохранена в истории. `FAILED` у обогащения при прошедшем чате не считается успешным обогащением. После проверки завершите только свои backend и Ollama, выйдите из терминала PostgreSQL, чтобы сработал `trap`, и удалите проверенный временный каталог вручную.
