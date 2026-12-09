# Спайк Day 27 (t1) — доказательства и воспроизведение

Вспомогательный каталог. **Не** является частью приложения; после сдачи задачи t2 его можно удалить
(или оставить, добавив в `.gitignore`). Ничего за пределами этого каталога спайк не менял.

## Что здесь

| Файл | Что это |
|---|---|
| `canonical-cordis.patch.yml` | проверенный эталон патча профиля `day27-local` (см. `docs/day27-contract.md` §2.2) |
| `dsh-home/profiles/canon-web` | эталонный профиль (bundles: base + web-app) для запуска стенда |
| `dsh-home/profiles/canon-headless` | тот же патч поверх headless-бандла (скриптовые проверки без GUI) |
| `dsh-home/profiles/local-llm`, `local-headless` | исходные варианты спайка (минимальный патч) |
| `pi-ai-direct.mjs` | прямой вызов `@earendil-works/pi-ai` (`openai-completions`) к Ollama: чанки + тайминги |
| `fake-openai.mjs` | инъекционный OpenAI-совместимый SSE-сервер: `midstream` / `hang` / `404` |
| `composed-config.yml` | `dsh --dump-config` для профиля `local-llm` (191 запись, аудит облачных маршрутов) |
| `composed-config-canon-web.yml` | `--dump-config` эталонного патча (web), rc=0 без предупреждений |
| `headless-1.jsonl` | ошибка `qwen:1.8b does not support tools` (модель без tools) |
| `headless-2.jsonl` | успешный прогон `qwen2.5-coder:3b` через DSH (usage 2047 in / 60 out) |
| `boot-web.log` | boot web-приложения на `:3088` (один warning: `account-controller` pending) |
| `fake.log`, `fake-hang.log`, `hang-test.log` | инъекции midstream/hang |

## Как воспроизвести (без изменения других проектов)

```bash
cd "/Users/krylov/project/AI Advent Challenge/day27_local_llm_app"
export DSH_HOME="$PWD/spike/dsh-home"
export OLLAMA_API_KEY=ollama-local            # dummy, Ollama не проверяет

# 1) состав профиля и отсутствие облачных маршрутов
dsh --profile canon-web --dump-config | grep -n -A2 "id: .*deepseek\|id: llm-pi-ai"

# 2) web-стенд на свободном порту (не 3080/3081)
dsh --profile canon-web --no-open --port 3089

# 3) скриптовая проверка маршрута (без браузера)
dsh --profile canon-headless --json "Скажи ровно одно слово: привет"

# 4) прямой стриминг pi-ai к Ollama
node spike/pi-ai-direct.mjs qwen2.5-coder:3b

# 5) инъекции отказам (в отдельном терминале)
PORT=11500 MODE=midstream node spike/fake-openai.mjs
```

Варианты инъекций получаются копией `canon-headless` с заменой `baseURL` (закрытый порт / fake-сервер)
или `models[]`/`agent-default-model` (несуществующая модель, облачный провайдер) — так делались
проверки S10–S15 контракта.

Все процессы, поднятые спайком, остановлены; модели выгружены (`/api/ps` пуст); `:3080` и `:3081` не
затрагивались.

## Что удалять перед сдачей

`spike/dsh-home/` — рабочая песочница DSH (сгенерированные `cordis.yml`, служебные файлы). Перед
финальной сдачей её можно удалить целиком: эталонный патч продублирован в
`spike/canonical-cordis.patch.yml`, а приложение строит свой `.dsh-home` скриптом `scripts/bootstrap.sh`.
Сгенерированные локальные секреты (`browser-session` grant, `.anonymous-user-id`) из спайка удалены.
