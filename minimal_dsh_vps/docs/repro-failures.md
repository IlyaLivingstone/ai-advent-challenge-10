# Как воспроизводить отказы Day 27

Все команды — из каталога `minimal_dsh_vps`. Панель метрик: правая колонка на
`http://127.0.0.1:3095`, история последних ходов — внизу панели.

## 1. Пользователь ушёл во время генерации

Ожидаемо: статус `cancelled`, частичный текст сохранён, upstream остановлен.

Через браузер:

1. Открыть `:3095`, отправить длинный промпт («Напиши 200 слов о истории Рима»).
2. Дождаться первых чанков и **закрыть вкладку**.
3. Снова открыть `:3095` — в истории последний ход `cancelled`, в ответе
   остаётся уже полученный текст.

Через curl (детерминированно, без вкладки):

```bash
# SSE-клиент изображает открытое приложение
curl -sN --max-time 60 http://127.0.0.1:3095/events >/dev/null & SSE=$!
sleep 1
curl -s -X POST http://127.0.0.1:3095/chat -H 'content-type: application/json' \
  -d '{"text":"Напиши 200 слов о истории Рима."}'
sleep 3
kill $SSE            # «приложение закрылось»
sleep 7
curl -s http://127.0.0.1:3095/metrics | python3 -m json.tool | head -n 30
```

Ожидаемо: `state: idle`, `last.state: cancelled`, `last.chunks > 0`.
Отмена срабатывает через 5 с после исчезновения **последнего** SSE-клиента
(`client-gone`). Если открыта ещё одна вкладка — она держит соединение, и
отмены не будет: это ожидаемо.

## 2. Модель не запустилась

### 2.1 Файла модели нет (модель есть в каталоге профиля)

```bash
./scripts/stop.sh
MINIMAL_MODEL=qwen3.5:2b ./scripts/dev.sh
# в другом терминале:
curl -s -X POST http://127.0.0.1:3095/chat -H 'content-type: application/json' \
  -d '{"text":"Привет"}'
sleep 2
curl -s http://127.0.0.1:3095/health | python3 -m json.tool
```

Ожидаемо: `state: error`, `error: 404 … model 'qwen3.5:2b' not found`,
`stats.durationMs ≈ 200 мс`, чанков 0. Приложение не висит.

### 2.2 Модели нет в каталоге профиля

```bash
./scripts/stop.sh
MINIMAL_MODEL=llama3:8b ./scripts/dev.sh
```

Ожидаемо: `error: pi-ai provider "ollama" has no configured model "llama3:8b"`
за десятки миллисекунд.

### 2.3 Ollama недоступен

```bash
./scripts/stop.sh
pkill -f 'ollama serve'
./scripts/dev.sh
# запрос:
curl -s -X POST http://127.0.0.1:3095/chat ...
```

Ожидаемо: `provider_unreachable` / `TRANSPORT`, без зависания. Вернуть Ollama:

```bash
open -a Ollama          # macOS
# или: ollama serve &
```

### 2.4 Нехватка памяти

**Не воспроизведено.** На этой машине лимит памяти не enforced, поэтому OOM
приходится имитировать. Честный способ на VPS — cgroup/Docker memory limit:

```bash
docker run --memory=2g ...   # модель 4b + контекст не влезет
```

На macOS можно попробовать `qwen2.5:14b` (9 GB) с большим контекстом, но это
даст swap/safety-guard, а не гарантированный OOM. В отчёте это отмечено как
непроверенное.

## 3. Генерация упала посреди ответа

Нужен хотя бы один уже полученный чанк, иначе это отказ до первого токена.

```bash
curl -s -X POST http://127.0.0.1:3095/chat -H 'content-type: application/json' \
  -d '{"text":"Напиши 200 слов о истории Рима."}'

# ждать, пока в /metrics current.chunks станет >= 5:
for i in $(seq 1 25); do
  sleep 1
  c=$(curl -s http://127.0.0.1:3095/metrics \
    | python3 -c 'import json,sys;d=json.load(sys.stdin);print((d.get("current") or {}).get("chunks",0))')
  [ "$c" -ge 5 ] && break
done

pkill -f 'llama-server'     # убить runner модели, не сам Ollama
sleep 2
curl -s http://127.0.0.1:3095/metrics | python3 -m json.tool | head -n 40
```

Ожидаемо: `state: error`, `errorCode: TRANSPORT`,
`error: Stream ended without finish_reason`, `last.chunks ≥ 5`,
`last.chars > 0` — частичный текст сохранён, ошибка видна в панели.
Ollama перезапустит runner при следующем запросе.

## 4. Watchdog (зависание без ответа)

В gateway: 120 с до первого токена и 300 с на весь ход → `timeout`, затем
`agent.cancel`. Проверять долго; для демо можно временно уменьшить таймауты в
`packages/dsh-minimal-gateway/src/index.js` и перезапустить.

## Возврат в рабочее состояние

```bash
./scripts/stop.sh
./scripts/dev.sh
curl -s http://127.0.0.1:3095/health | python3 -m json.tool | head -n 8
```

Ожидаемо: `state: idle`, `model: qwen3.5:4b`.
