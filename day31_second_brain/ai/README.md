# AI модуль

Сервер использует Spring AI DeepSeek для обогащения и извлечения цитат. `DEEPSEEK_API_KEY` задаёт доступ; ключ не нужен для запуска и поиска. Обогащение без ключа завершается `FAILED`, но заметка остаётся сохранённой, а FTS-индекс создаётся. После настройки провайдера обработку можно повторить. Для локального HTTP-стенда `BRAIN_DEEPSEEK_BASE_URL` переопределяет origin (`https://api.deepseek.com` по умолчанию); не указывайте непроверенный endpoint с настоящим ключом.

## Локальный E5

`BRAIN_MODEL_DIR` указывает на каталог с `tokenizer.json` и `model.onnx`. Подходит [Xenova/multilingual-e5-small](https://huggingface.co/Xenova/multilingual-e5-small): скачайте `tokenizer.json` и `onnx/model_quantized.onnx`, второй сохраните как `model.onnx`. Публичные файлы не входят в репозиторий. Для проверки конкретных файлов:

| Файл | SHA-256 |
| --- | --- |
| `tokenizer.json` | `0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39` |
| `model.onnx` (quantized) | `f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193` |

ONNX Runtime выполняет CPU-инференс, с `query:`/`passage:`, ограничением 512 токенов, masked mean pooling и L2-нормализацией. Если модель недоступна, сервер использует FTS и не отправляет эмбеддинги в облако. Для заметок, обработанных без модели, нужен повтор индексации (сохранение новой редакции или retry для FAILED). PostgreSQL объединяет best-per-note лексическое ранжирование и точный cosine search через RRF; FTS использует `simple`, `russian` и `english`.

## Чат и приватность

Поиск и RAG читают только актуальные публичные редакции данного владельца. Вопрос и публичные passages передаются DeepSeek только при наличии кандидатов; старая история не пересылается провайдеру. Не вставляйте секреты из приватных заметок в вопрос вручную: поле вопроса не классифицируется автоматически. Ответ состоит из дословных подтверждённых цитат. JSON-стрим провайдера буферизуется до проверки, затем SSE выдаёт источники и ответ; неподтверждённое сообщение не сохраняется. Отмена завершает подписку на провайдера; HTTP heartbeat выполняет серверный контроллер.

Транзакционные блокировки на момент облачного вызова не дают конкурентной публикации изменения приватности обогнать этот вызов. Изменение, вступившее в силу до проверки, исключает egress; изменение после уже начавшегося вызова не отзывает данные, ранее отправленные поставщику. При любой новой редакции или удалении очистка индекса и связанных тредов происходит в той же транзакции. Тред привязывается ко всем предоставленным модели источникам, а не только процитированным.

## Реальная генерация через локальную Ollama

`BRAIN_DEEPSEEK_MODEL` переопределяет идентификатор модели (`deepseek-chat` по умолчанию). Для Ollama используйте OpenAI-совместимый base URL **с** `/v1` и фиктивный ключ. Spring AI, промпты, поиск, правила приватности и проверка цитат остаются штатными. Не направляйте настоящий ключ DeepSeek в Ollama.

Воспроизведение из корня Day 31 (локальный PostgreSQL с pgvector, отдельная пустая база `brain_ollama_test`, уже установлена `qwen:1.8b`). В первом терминале:

```sh
OLLAMA_HOST=127.0.0.1:11435 OLLAMA_NO_CLOUD=1 OLLAMA_NOPRUNE=1 ollama serve
```

Во втором терминале замените порт, имя пользователя БД и пароль при необходимости; E5 опциональна, использовалась в проверке:

```sh
./gradlew :backend:bootJar
SPRING_PROFILES_ACTIVE=local-ollama \
SPRING_DATASOURCE_URL=jdbc:postgresql://127.0.0.1:54831/brain_ollama_test \
SPRING_DATASOURCE_USERNAME=day31_backend SPRING_DATASOURCE_PASSWORD='' \
BRAIN_DEEPSEEK_BASE_URL=http://127.0.0.1:11435/v1 BRAIN_DEEPSEEK_MODEL=qwen:1.8b \
DEEPSEEK_API_KEY=local-placeholder BRAIN_INVITE=local-ollama-synthetic \
BRAIN_MODEL_DIR="$PWD/.gradle-local/day31-ai-model" DJL_CACHE_DIR="$PWD/.gradle-local/djl-ai" \
java -jar backend/build/libs/second-brain.jar --server.address=127.0.0.1 --server.port=18083
```

После успешного `/api/v1/health`, в третьем терминале:

```sh
PYTHONPATH=tests python3 - <<'PY'
from acceptance import Api
from uuid import uuid4
import time

api = Api('http://127.0.0.1:18083')
note, thread = str(uuid4()), str(uuid4())
text = 'The lighthouse is 17 centimeters tall.'
access = api.call('POST', '/auth/register', android=True, body={
    'email': f'local-{uuid4()}@example.invalid', 'password': str(uuid4()),
    'invite': 'local-ollama-synthetic',
})['accessToken']
api.call('PUT', f'/notes/{note}', token=access, key=str(uuid4()), body=dict(
    text=text, title='Miniature lighthouse', tags=['t11'], category='fixtures',
    baseVersion=0, favorite=False, archived=False, privateNote=False, tasks=[],
))
for _ in range(90):
    status = api.call('GET', f'/notes/{note}', token=access)['status']
    if status in ('READY', 'FAILED'):
        break
    time.sleep(0.5)
assert status in ('READY', 'FAILED'), status
hits = api.call('POST', '/search', token=access, body={'query': 'lighthouse'})
assert note in [hit['id'] for hit in hits], hits
question = ('What is the height of the lighthouse? Only JSON, no markdown. '
            'Use {"segments":[{"source":1,"quote":"..."}]} with the exact source passage in place of ... .')
events = api.call('POST', '/chat', token=access, sse=True, body={'question': question, 'threadId': thread})
print(status, events)
assert [event['type'] for event in events] == ['source', 'delta', 'done']
citation = events[0]['citation']
assert (citation['id'], citation['version'], citation['quote']) == (note, 1, text)
assert events[1]['text'] == text
history = api.call('GET', f'/chat/{thread}', token=access)
assert history[-1]['citations'] == [citation]
PY
```

**Результат:** Ollama 0.40.21, `qwen:1.8b` (`b6e8ec2e7126`), локальный E5 и PostgreSQL 16.11. Spring Boot вернул `source → delta → done` за 4,26 с: цитата и ответ «The lighthouse is 17 centimeters tall.», источник `e1bf7ef8-122c-4e07-b66f-75e6a1e39711`, версия `1`. `GET /chat/{threadId}` подтвердил ту же цитату. Формулировка вопроса подсказывает только схему JSON, не ответ. Генерацию не подменяли. Простой вопрос без подсказки формата приводил к отказу; обогащение этой заметки было `FAILED`, но исходник и индекс сохранились. Это подтверждает один реальный RAG-прогон, а не надёжность модели на всём корпусе или работу внешнего DeepSeek.

## Тесты

Из корня Day 31: `./gradlew :ai:test`. Для реального ONNX задайте `BRAIN_TEST_MODEL_DIR` абсолютным путём. Для PostgreSQL-тестов нужен URL вида `jdbc:postgresql://127.0.0.1:55831/brain_ai_test` без query-параметров и расширение `vector` в схеме `public` этой временной БД. Настройте `BRAIN_TEST_PG_USER` и `BRAIN_TEST_PG_PASSWORD`, если требуются. Тесты используют случайную схему и только синтетические записи. Сетевые тесты Spring AI используют локальный recorder, не платный DeepSeek API. Пошаговая настройка чистого стенда — в [backend/QA.md](../backend/QA.md).
