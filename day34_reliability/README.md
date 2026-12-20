# Second Brain · День 34

Изолированный стенд для сравнения стоимости и деградации под нагрузкой. Источники и поведение контрольного API Дня 33 заморожены в [архиве](baseline/day33-api-source.tar.gz); данные, сборки, реальные ключи и CI/CD не переносились. Токены и пароли в локальной конфигурации — публичные тестовые строки. Не указывайте production origin или реальные ключи.

**[Видеодемонстрация Дня 34](Demo34.mp4)** · [Сценарий и воспроизведение](VIDEO_SCRIPT.md) · [Сравнение на NAS](tests/COMPARISON.md) · [Методика замеров](tests/BENCHMARK.md). На 10 одинаковых успешных запросах расчётная стоимость снизилась на **58,9%**, с 0.037173 до 0.015291 синтетических USD. При всплеске из пяти пользователей пик сетевых попыток снизился с пяти до двух: четыре запроса получили ответ, пятый — управляемый отказ. И видеозапись, и замеры используют HTTP-имитатор, не платного провайдера.

```bash
bash lab.sh before config --quiet
bash lab.sh after config --quiet
bash lab.sh before up -d --build --wait
bash lab.sh after --profile demo --profile dashboard up -d --build --wait
```

Команды запускают проекты `day34-before` и `day34-reliability` в локальном Docker Desktop (`DAY34_DOCKER_CONTEXT=default` допустим, только если он указывает на локальный Unix socket). Первая сборка может скачать публичные образы и зависимости; работающие API, база и mock находятся в отдельной сети без внешней маршрутизации. PostgreSQL, fake LLM и Prometheus не публикуются на хост. HTTP публикуется только на `127.0.0.1:18035` (контрольный API) и `127.0.0.1:18034` (День 34). Dashboard Дня 34 — `http://127.0.0.1:13034` (`admin` / `synthetic-day34-grafana`); invite — `synthetic-day34-invite`. Для UI использовать только вариант `after`. Android-эмулятор по умолчанию использует `http://10.0.2.2:18034/` и пакет `brain.mobile.local34`; PWA, сессия web и браузерные хранилища имеют отдельные идентификаторы.

Согласованные интеграционные и нагрузочные проверки на NAS используют только одноразовые проекты Дня 34, явный `--context nas` и SSH-forward к loopback. Не переключайте глобальный Docker context. Backend integration принимает `DAY34_TEST_DB_URL` только с loopback-адресом и именем БД `brain_day34_backend_test`; URL должен указывать на специально выделенную пустую тестовую БД. Локальные unit-тесты не требуют NAS.

## Маршрутизация и наблюдаемость

Дешёвый маршрут RAG по умолчанию выключен. Для стенда его можно включить синтетическим overlay:

```bash
bash lab.sh after -f infra/simple-route.compose.yaml --profile demo --profile dashboard up -d --build --wait
```

В NAS-профиле перед вариантом добавьте `--context nas` и согласованный с QA overlay; команды должны работать только с проектами `day34-nas-*`. Основную модель и опциональную задают `BRAIN_DEEPSEEK_MODEL` и `BRAIN_DEEPSEEK_SIMPLE_MODEL`. У второй обязателен собственный полный тариф `BRAIN_LLM_SIMPLE_TARIFF_VERSION`, `BRAIN_LLM_SIMPLE_INPUT_HIT_USD_PER_MTOK`, `BRAIN_LLM_SIMPLE_INPUT_MISS_USD_PER_MTOK`, `BRAIN_LLM_SIMPLE_OUTPUT_USD_PER_MTOK`. В приложенном overlay это `deepseek-flash`, `synthetic-simple-v1`, `0.25/1/2` USD за миллион соответствующих токенов. Эти настройки применяются и к SQL-резерву, и к измеренному расходу. Незаданный основной тариф блокирует сетевые вызовы; явно выбранная простая модель без корректного отдельного тарифа — ошибка конфигурации при запуске. Имитатор не заменяет проверку качества и счета реального провайдера.

Grafana обновляет отдельные графики для логических запросов, локального кэша RAG, сетевых попыток и повторов, отказов и терминальных HTTP/SSE ошибок, очереди, расхода по моделям и остатка бюджета. Скрейп Prometheus — 5 секунд. `/actuator/prometheus` и `/internal/monitoring/v1/summary` остаются доступны только внутри стенда, не через Caddy. Точные итоги за окно можно сверять с внутренним read-only summary, но неизвестный usage не записывается как бесплатный вызов.

```bash
python3 contract/generate.py --check
./gradlew :backend:bootJar :ai:test :backend:test --tests brain.server.LlmGuardTest
```

Для полного `:backend:test` согласуйте одноразовую БД NAS, откройте локальный SSH-forward и задайте `DAY34_TEST_DB_URL`, `DAY34_TEST_DB_USERNAME`, `DAY34_TEST_DB_PASSWORD`, `DAY34_REQUIRE_POSTGRES_TESTS=true`. Тесты используют loopback HTTP-имитатор; не задавайте ключ платного провайдера.

Сравнения выполняются на свежих БД с одинаковым набором синтетических запросов. Перед повтором, если данные стенда больше не нужны, остановите **только** эти проекты и удалите их тома:

```bash
bash lab.sh before --profile dashboard down --volumes
bash lab.sh after --profile demo --profile dashboard down --volumes
```

Интерфейсы и границы реализации описаны в [контракте Дня 34](RELIABILITY_CONTRACT.md).
