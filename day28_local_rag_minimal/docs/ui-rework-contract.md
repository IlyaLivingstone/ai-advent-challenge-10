# Day 28 minimal — контракт переделки UI: чат как Day 27 + панель + модальные результаты

Статус: **обязательный контракт для переделки UI и результат-модели**
`day28_local_rag_minimal`. Дата: 2026-12-10. Документ отменяет визуальную часть
[`day28-minimal-contract.md`](day28-minimal-contract.md) (§7.1–7.5, §7.7 в части
переключателя view) и фиксирует новую, компактную подачу результатов. Всё
остальное из базового контракта действует без изменений: профиль minimal,
runtime `:3096`, HTTP API/SSE, Java Day21 retrieval, RAG pipeline, импорт
Day 28, коды ошибок и приватность.

Задача переделки: **обычный чат слева/по центру + узкая боковая панель
«Local RAG» справа**, как в `day27_local_llm_app`. Результаты эксперимента —
**отдельное модальное окно поверх чата**, а не дашборд, не набор карточек и не
три широкие таблицы.

---

## 1. Целевой экран

```
┌───────────────────────────────────────────────┬──────────────────────┐
│ header: Day 28 · minimal · :3096              │  Local RAG           │
├───────────────────────────────────────────────┤  qwen3.5:4b · ready  │
│ main#chat                                     │  cloud: gated        │
│   #messages                                   │                      │
│                                               │  [10 control · local]│
│                                               │  [5 traps · local]   │
│                                               │  [Context variants]  │
│                                               │  [Cloud baseline]    │
│                                               │  [Отменить][Очистить]│
│                                               │  progress            │
│                                               │  [Результаты]        │
├───────────────────────────────────────────────┴──────────────────────┤
│ footer: #chat-form  [textarea] [Отправить] [Стоп]                    │
└──────────────────────────────────────────────────────────────────────┘
```

- Верхнеуровневая структура повторяет Day 27: `header` → `.layout` (`main#chat`
  + `aside#panel`) → `footer` с полем ввода. Никаких вкладок, роутов и вторых
  экранов. На узких экранах (<900px) в шапке появляется `#panel-toggle`
  (см. §12).
- `main#chat` — `flex: 1; min-width: 0`; лента сообщений — единственная
  прокручиваемая область страницы (вместе с панелью).
- `aside#panel` — `flex: 0 0 328px` (300–360 px), `border-left`, собственный
  скролл, background темнее чата. Ширина фиксированная, не «резиновая сетка».
- Тело страницы: `height: 100vh`, без общего скролла страницы.
- Тёмная тема Day 27: фон `#0f1115`, панель `#0c0e12`, карточки/таблица
  `#11141a`, границы `#23262e`, акцент `#2b5cff`; шрифт system-ui, база 15 px.

---

## 2. Чего быть не должно (анти-дашборд)

Удаляются из разметки и стилей:

- сетка статус-карточек `.status-grid` (Agent / RAG / Import / Consistency /
  Runtime / Live run) — состояние только одной строкой в панели;
- журнал SSE-событий `.events-log` и карточка «Прогресс / SSE»;
- карточка «Короткий live smoke» и все smoke-кнопки;
- переключатель `view-switch` (`auto/imported/live`) в шапке;
- карточка Import и кнопки `reimport`/`reset import` в основном UI;
- модалка «Детали item» (`#detail-dialog`) и клики по строкам с detail;
- три таблицы `control`/`trap`/`variants` с 13 колонками на каждую сторону и
  полоса summary-карточек под ними;
- любые графики, sparkline, бейджи метаданных, «второстепенные» карточки.

Разрешены только: чат, панель с кнопками/прогрессом, одно модальное окно
результатов с **двумя компактными таблицами** и блоком «Вывод».

---

## 3. Чат

Чат — главный элемент страницы, поведение как в Day 27
([`day27_local_llm_app/ui/index.html`](../../day27_local_llm_app/ui/index.html)):

- `main#chat > #messages` — сообщения `.msg.user/.assistant/.error/.system`,
  автоскролл к последнему;
- `footer > form#chat-form`: `#chat-input` (textarea, Enter — отправить,
  Shift+Enter — перенос), `#chat-send`, `#chat-cancel` («Стоп»);
- отправка: `POST /agent/chat {text}` → 202; стриминг — SSE события
  `state/delta/done/cancelled/failure`; «Стоп» — `POST /agent/cancel`;
  409 busy показывается сообщением в ленте;
- серверные ошибки чата — сообщением `.msg.error` в ленте, а не отдельной
  карточкой/баннером страницы.

**Состояние чата не должно теряться** ни при открытии/закрытии модалки, ни при
запуске/отмене/завершении RAG-сценария:

- запрещены `location.reload()`, переходы/роутинг, перерисовка `#chat` или
  `#messages`, сброс `#chat-input.value` при открытии модалки;
- открытие модалки не отменяет ни чат, ни RAG-run;
- после закрытия модалки фокус возвращается на кнопку «Результаты», черновик в
  textarea и прокрутка ленты сохраняются.

---

## 4. Боковая панель «Local RAG»

Разметка (id обязательны для тестов):

```html
<aside id="panel" aria-label="Local RAG">
  <h2>Local RAG</h2>
  <p id="model-line">qwen3.5:4b · ready · cloud: gated</p>

  <div class="scenario-buttons">
    <button type="button" data-scenario="local-control">10 control · local</button>
    <button type="button" data-scenario="local-traps">5 traps · local</button>
    <button type="button" data-scenario="context-variants" title="full / topK3 / truncate / extractive">Context variants</button>
    <button type="button" data-scenario="cloud" id="scenario-cloud" disabled>Cloud baseline</button>
  </div>

  <div class="run-actions">
    <button type="button" id="cancel-run" disabled>Отменить</button>
    <button type="button" id="clear-live">Очистить</button>
  </div>

  <div id="run-progress" data-active="false" role="status" aria-live="polite">
    <div class="bar"><div id="progress-fill"></div></div>
    <p id="progress-text">idle</p>
  </div>

  <p id="panel-error" role="alert" hidden></p>
  <button type="button" id="open-results" class="primary">Результаты</button>
</aside>
```

### 4.1. Строка модели/состояния — ровно одна

`#model-line` — одна строка, `white-space: nowrap; overflow: hidden;
text-overflow: ellipsis`. Формат: `<model> · <state> · cloud: <gated|open>`.
Примеры: `qwen3.5:4b · ready · cloud: gated`, `qwen3.5:4b · connecting…`,
`qwen3.5:4b · java starting · cloud: gated`. Полные сведения (порт, java,
ollama, импорт) — только в `title`, не в отдельной карточке.

### 4.2. Кнопки сценариев

| Кнопка (видимый текст) | `data-scenario` | Поведение |
|---|---|---|
| `10 control · local` | `local-control` | `POST /day28-minimal/api/runs {scenario:"local-control"}` |
| `5 traps · local` | `local-traps` | `POST /runs {scenario:"local-traps"}` |
| `Context variants` | `context-variants` | `POST /runs {scenario:"context-variants"}` |
| `Cloud baseline` | `cloud` | только при открытом gate; иначе `disabled` + `title="DAY28_ALLOW_CLOUD=1"` |

Правила:

- одновременно допустим **один активный run**; на время run все четыре кнопки
  disabled (cloud — тоже), активна только «Отменить»;
- cloud включается только по `cloud.permitted`/`/scenarios`; при закрытом gate
  кнопка остаётся disabled, импортированный cloud-baseline при этом показывается
  в таблице как historical;
- 403 `cloud_not_permitted`, 409 `smoke_active`/`busy`, 503 `cloud_unavailable`
  выводятся одной строкой в `#panel-error`, без фальшивых значений;
- после `run-complete`/`run-cancelled` кнопки снова активны; страница не
  перезагружается.

### 4.3. Отмена и очистка

- `#cancel-run`: disabled, пока нет активного run; `POST
  /runs/{runId}/cancel`; статус `cancelled` → прогресс `отменено · N/M`,
  незавершённые значения в таблице — `n/a`.
- `#clear-live` («Очистить»): только `POST /clear {}` — чистит live, **импорт
  сохраняется**; disabled во время run; подтверждение не требуется (действие
  не разрушает импорт). Кнопки «Сбросить импорт» в UI нет.

### 4.4. Прогресс

- `#run-progress[data-active="true|false"]`, тонкий `<div class="bar">`;
  ширина `#progress-fill` = `completed/total`.
- Текст: `run local-control · 3/10 · 01:23`; idle — `idle`; завершено —
  `готово · 10/10`; отменено — `отменено · 3/10`; ошибка — `ошибка · <code>`.
- Источник: SSE `/events` (`run-start`, `item`, `progress`, `run-complete`,
  `run-cancelled`) + fallback fetch-polling 1 с (как сейчас). Никаких ручных
  «пересчитать».

### 4.5. Кнопка «Результаты»

- `#open-results` — всегда доступна после загрузки страницы (даже без run:
  открывает imported baseline; при отсутствии данных — empty state).
- Открывает `#results-dialog` (см. §5). Автооткрытия нет.
- Если run завершился при закрытой модалке, на кнопке появляется маленькая
  точка `data-fresh="true"`; чисел на кнопке нет.

---

## 5. Модальное окно результатов

### 5.1. Разметка и положение

`#results-dialog` — **прямой потомок `<body>`, сосед `.layout`**, не внутри
`aside#panel` и не внутри `main#chat`:

```html
<dialog id="results-dialog" aria-labelledby="results-title" aria-describedby="results-provenance" data-imported="true">
  <header class="results-head">
    <div>
      <h2 id="results-title">Результаты</h2>
      <p id="results-provenance">Импортированные Day 28 · historical</p>
    </div>
    <button type="button" id="results-close" aria-label="Закрыть">×</button>
  </header>
  <div id="results-content">
    <!-- SERVER_RENDER_RESULTS -->
  </div>
</dialog>
```

Внутри `#results-content` — только: summary-таблица (§6), variants-таблица
(§7), блок «Вывод» (§8). Никаких карточек, деталей по вопросам, вкладок.

### 5.2. Открытие/закрытие, фокус

- Открытие: `dialog.showModal()` (top layer поверх чата). Если
  `HTMLDialogElement/showModal` недоступен — `open` + класс `is-open` +
  ручной focus trap.
- Закрытие: кнопка `#results-close`; `Escape` (нативный `cancel`); клик по
  backdrop — только если `event.target === dialog` (не по содержимому).
- При открытии фокус ставится на `#results-close`; при закрытии возвращается
  на `#open-results`. Tab не выходит за пределы диалога (нативный modal или
  fallback-trap).
- `body` не прокручивается, пока модалка открыта; закрытие не меняет
  `scrollTop` чата.

### 5.3. Без потери состояния

- Открытие/закрытие/обновление модалки не вызывает `reload`, не трогает
  `#messages`, `state.chatRunning`, `#chat-input.value`.
- Обновления результатов (SSE `item`, `run-complete`, `clear`, `import`)
  перерисовывают **только `#results-content`**; если модалка открыта —
  сохраняется её `scrollTop`; если закрыта — модель кэшируется, содержимое
  обновится при следующем открытии и выставит `data-fresh`.
- Закрытие по X/Escape/backdrop не отменяет run и не очищает live.

### 5.4. Provenance, пустое состояние, no-JS

- Одна строка `#results-provenance`: `Импортированные Day 28 · historical ·
  2026-12-10T… · sha256 bee2cd2f…` либо `Live run · этот процесс`. Никаких
  метаданных по строкам. `data-imported="true|false"`.
- Нет данных: `#results-empty` — короткий текст «Нет данных: импорт Day 28
  недоступен и live-прогонов нет» + кнопка `data-action="import"`
  («Переимпортировать»). Числа не подставляются.
- Без JS: серверный HTML уже содержит `<dialog>` с таблицами; `<noscript>`
  содержит style, который показывает `#results-dialog` статически
  (`display:block; position:static; max-height:none`), плюс пометку, что
  интерактивные кнопки недоступны. Таблицы должны быть в HTML до
  `<script type="module" src="/ui/app.js">`.

---

## 6. Таблица 1 — summary: ответы на вопросы

`<table id="summary-table" data-table="answers">`. Ровно **4 строки** в
фиксированном порядке и **7 колонок** (включая название режима).

| Колонка (заголовок) | `data-col` | Что отвечает |
|---|---|---|
| `Режим` | `mode` | local/cloud + control/traps + N вопросов |
| `Контекст, tok` | `contextFit` | помещаются ли чанки+вопрос в бюджет: `да · 10/10 · ≤3683/6144` |
| `Формат · цитаты` | `format` | schema+источники+цитаты: `6/6 ok · 9/16` |
| `Abstain · фейк` | `abstain` | корректный abstain и сочинённые ответы на traps: `1/5 · 0/5` |
| `Ретраи · исч.` | `retries` | сколько ретраев и сколько упёрлись в лимит: `13 · 3` |
| `Верно` | `correct` | верных из 10 (только control): `3/10` |
| `Время` | `latency` | средняя скорость: `226 с` |

Строки:

| `data-row` | Видимый label | `data-side` | `data-scenario` |
|---|---|---|---|
| `local-control` | `local · control ×10` | `local` | `control` |
| `cloud-control` | `cloud · control ×10` | `cloud` | `control` |
| `local-traps` | `local · traps ×5` | `local` | `trap` |
| `cloud-traps` | `cloud · traps ×5` | `cloud` | `trap` |

Под таблицей — одна строка легенды (`.legend`, 11 px, muted):
`fit — чанки+вопрос в бюджете 6144 tok; формат — schema+цитаты verified; исч. — ретраи исчерпаны; корректность traps — в колонке Abstain.`

### 6.1. Точные значения imported Day 28 (acceptance, вычислять, не вписывать)

| Строка | Контекст | Формат · цитаты | Abstain · фейк | Ретраи · исч. | Верно | Время |
|---|---|---|---|---|---|---|
| local · control ×10 | `да · 10/10 · ≤3683/6144` | `6/6 ok · 9/16` | `—` | `13 · 3` | `3/10` | `226 с` |
| cloud · control ×10 | `да · 10/10 · ≤3308/6144` | `7/7 ok · 18/18` | `—` | `6 · 0` | `7/10` | `4.2 с` |
| local · traps ×5 | `да · 5/5 · ≤3638/6144` | `1/1 ok` | `1/5 · 0/5` | `8 · 3` | `—` | `156 с` |
| cloud · traps ×5 | `да · 5/5 · ≤3184/6144` | `5/5 ok` | `5/5 · 0/5` | `0 · 0` | `—` | `2.0 с` |

Ячейки несут машинные значения для тестов: `data-fit`, `data-planned`,
`data-max-tokens`, `data-budget`, `data-format-ok`, `data-format-evaluated`,
`data-quotes-verified`, `data-quotes-draft`, `data-abstain-correct`,
`data-fabricated`, `data-retries-total`, `data-retry-items`,
`data-retries-exhausted`, `data-correct`, `data-correct-planned`,
`data-latency-ms`, `data-latency-sample`.

### 6.2. Правила вычисления (единый источник)

Все значения считает одна чистая функция `buildAnswersView(model)` (см. §9);
UI не агрегирует повторно.

1. **Контекст.** `fit` = число строк, где `side.contextFit === true`, из
   `side.present`; `planned` = число present-сторон. `maxPromptTokens` = max
   `side.promptTokens` по строкам. `budget` = `PROMPT_BUDGET` из
   `src/rag/state.js` (8192 − 2048 = 6144; константу не хардкодить в UI).
   `да`, если `fit === planned`, иначе `нет` (частичный fit показывается
   `нет · 9/10`).
2. **Формат.** Считается по evaluated-ответам (`side.status !== 'error'`,
   manual-verdict не влияет на это правило):
   `formatOk = true` / evaluated. Цитаты — суммы `quotes.verified` /
   `quotes.draft` по present-строкам. Для trap-строк цитаты не выводятся
   (`—`), т.к. корректный ответ — abstain без источников; `formatOk`
   показывается.
3. **Abstain.** Только trap-строки: `abstainCorrect / planned` и
   `fabricated / planned`. Для control-строк — `—`.
4. **Ретраи.** `total` = сумма `retries.count`; `items` = число строк с
   `retries.count > 0`; `exhausted` = число терминальных ошибок с
   `errorCode === "retry_exhausted"` на этой стороне/сценарии. В `title`
   перечисляются терминальные коды и id (`retry_exhausted q02, q04, q07;
   llm_timeout q05`), видимый текст — только `total · exhausted`.
5. **Верно.** Только control: `manual.correct / planned` (basis `manual`);
   для traps — `—` (их правильность — в abstain-колонке). `n/a`/null не
   превращать в 0.
6. **Время.** Среднее `side.latencyMs` по evaluated-строкам (`side.status
   !== 'error'`), округление до мс; на экране секунды: `< 10 с` — один знак
   (`4.2 с`), иначе целые (`226 с`, `156 с`, `2.0 с`). `sample` — число
   строк в среднем. В `title`: `mean по 6 evaluated`.
7. **Порядок и стабильность.** Строки всегда 4, даже если стороны нет:
   отсутствующая сторона — `n/a` во всех ячейках, строка не исчезает.
8. **Неполные данные.** `truncate`/`extractive` не влияют на summary;
   отсутствующий cloud — `n/a`, не `0`; `partial` live-run показывает
   завершённые строки и `n/a` для остальных.

---

## 7. Таблица 2 — context variants (только потери)

`<table id="variants-table" data-table="variants">`; ровно **4 строки**:
`full`, `topk3`, `truncate`, `extractive`; **5 колонок**:

| Колонка | `data-col` | Что отвечает |
|---|---|---|
| `Стратегия` | `strategy` | `full` (baseline), `topk3`, `truncate`, `extractive` |
| `Верно` | `correct` | `3/10`, `1/10`, `0/10 (2 из 10)`, `—` |
| `Потеряно vs full` | `lostVsFull` | `q03, q08, q09` |
| `Добавлено vs full` | `gainedVsFull` | `q10` |
| `Статус` | `status` | `полный` / `частично` / `не запускался` |

Точные строки imported:

| Стратегия | Верно | Потеряно | Добавлено | Статус |
|---|---|---|---|---|
| `full · baseline` | `3/10` | `—` | `—` | `полный` |
| `topk3` | `1/10` | `q03, q08, q09` | `q10` | `полный` |
| `truncate` | `0/10 (2 из 10)` | `—` | `—` | `частично` |
| `extractive` | `—` | `—` | `—` | `не запускался` |

Правила:

- `full` — baseline: lost/gained всегда `—`;
- `lostVsFull`/`gainedVsFull` — строки из `variants.rows[].lostVsFull/gainedVsFull`;
  для `partial`/`not_run` (`count === null`) — `—`, не `0`;
- `data-status` хранит машинное `complete|partial|not_run`; видимый текст —
  русский;
- никаких колонок topK/chunks/tokens/format/retries/latency/quotes в этой
  таблице: они не отвечают на вопрос о потерях и создают дашборд.

---

## 8. Блок «Вывод» (обязателен, вычисляется)

После обеих таблиц, внутри `#results-content`:

```html
<section id="conclusion" data-computed="true">
  <h3>Вывод</h3>
  <ul>
    <li data-conclusion="local-enough">…</li>
    <li data-conclusion="cloud-needed">…</li>
    <li data-conclusion="causes">…</li>
    <li data-conclusion="failures">…</li>
  </ul>
</section>
```

Текст строится **только из `answers.conclusion`** (см. §9) по правилам ниже.
Числа, id и списки подставляются; в шаблоне нет ни одного значения-константы
(кроме названий колонок/слов). Если данные изменятся (live-run, другой
import), вывод обязан измениться вместе с ними.

Классификация берётся из уже существующих `comparison.control[]` /
`comparison.traps[]` (`localEnough`, `cloudNeeded`, `bothWrong`, `bothError`);
UI не вводит собственную эвристику. Для `reasons` учитываются только
терминальные ошибки сценариев `local-control`, `local-traps` и `cloud`;
ошибки `context-variants` относятся к variants-таблице и в вывод не попадают.

### 8.1. Правила генерации

1. **local-enough.** Если `localEnough` непуст:
   `Local достаточно: <control ids> — верные ответы; <trap ids> — корректный abstain. <N> из <total>.`
   Пустые группы опускаются; если список пуст —
   `Local не закрыл ни одного вопроса.` `total` = число question-строк
   (control planned + traps planned).
2. **cloud-needed.** Если cloud присутствует:
   `Cloud нужен: <ids> — <M> из <total>; local <lc>/<controlPlanned> против cloud <cc>/<controlPlanned>, traps <lt>/<trapsPlanned> против <ct>/<trapsPlanned>.`
   Если cloud отсутствует/не запускался:
   `Cloud не запускался — сравнение недоступно; вывод только по local.`
3. **causes.** Предложение начинается с `Причины: ` и собирается из фактических
   счётчиков:
   - `ретраи <a>/<b>/<c>;`
   - `<retry_exhausted> ответов упёрлись в лимит ретраев (schema/format), <llm_timeout> — таймаут, <truncated> cloud-ответов обрезаны;`
   - `local <lat> против cloud <lat> (×<ratio>).`
   Клаузы с нулевыми счётчиками опускаются; latency-клауза — только при
   наличии обеих сторон.
4. **profile (интерпретация, не вместо фактов).** Показывается только если
   `cloudNeeded` содержит и control-, и trap-ids (оба непусты):
   `Профиль: простые факты и abstain закрывает local; составные вопросы (несколько источников/PDF) и <t>/5 traps — зона cloud.`
   Это пояснение к вычисленной картине; оно не должно появляться, если
   классификация другая.
5. **failures.** Если `bothWrong`/`bothError` непусты:
   `Ни одна сторона не справилась: <bothWrong>; ошибки: <bothError>.`
   Пустые группы опускаются.
6. **Нет данных.** Только `Нет данных для вывода.` Никаких заглушек с числами.

### 8.2. Ожидаемый вывод на импортированных данных (acceptance)

```
Local достаточно: q03, q08, q09 — верные ответы; tr04 — корректный abstain. 4 из 15.
Cloud нужен: q01, q02, q04, q10, tr01, tr02, tr03, tr05 — 8 из 15; local 3/10 против cloud 7/10, traps 1/5 против 5/5.
Причины: ретраи 13/8/6; 6 ответов упёрлись в лимит ретраев (schema/format), 2 — таймаут, 3 cloud-ответа обрезаны; local 226 с против 4.2 с (×54).
Профиль: простые факты и abstain закрывает local; составные вопросы (несколько источников/PDF) и 4 из 5 traps — зона cloud.
Ни одна сторона не справилась: q06; ошибки: q05, q07.
```

Тест обязан доказать вычисляемость: подмена одного verdict в фикстуре (например,
`q01 local → correct`) должна изменить список `localEnough`, счётчики и текст
вывода, не требуя правки шаблона.

---

## 9. Результат-модель: additive `answers`

`GET /day28-minimal/api/results` сохраняет все текущие поля (§7.8 базового
контракта) и получает **additive**-блок `answers`, построенный чистой функцией
`buildAnswersView(model)` в
[`src/table-model.js`](../packages/dsh-day28-minimal-gateway/src/table-model.js).
`RESULTS_SCHEMA_VERSION` повышается до `2`; старые поля и detail API не
удаляются.

```json
"answers": {
  "version": 1,
  "budget": { "promptTokens": 6144, "numCtx": 8192, "maxTokens": 2048 },
  "rows": [{
    "id": "local-control", "side": "local", "scenario": "control",
    "label": "local · control ×10",
    "planned": 10, "evaluated": 6,
    "contextFit": { "fit": 10, "planned": 10, "maxPromptTokens": 3683, "ok": true },
    "format": { "ok": 6, "evaluated": 6, "quotesVerified": 9, "quotesDraft": 16 },
    "abstain": null,
    "retries": { "total": 13, "items": 7, "exhausted": 3,
                 "codes": { "retry_exhausted": 3, "llm_timeout": 1 } },
    "correct": { "value": 3, "planned": 10, "basis": "manual" },
    "latency": { "meanMs": 226318, "sample": 6 }
  }],
  "variants": [{
    "strategy": "topk3", "status": "complete", "attempted": 10,
    "correct": 1, "planned": 10,
    "lostVsFull": { "ids": ["q03", "q08", "q09"], "count": 3 },
    "gainedVsFull": { "ids": ["q10"], "count": 1 }
  }],
  "conclusion": {
    "computed": true,
    "totalQuestions": 15,
    "localEnough": ["q03", "q08", "q09", "tr04"],
    "cloudNeeded": ["q01", "q02", "q04", "q10", "tr01", "tr02", "tr03", "tr05"],
    "bothWrong": ["q06"],
    "bothError": ["q05", "q07"],
    "reasons": [
      { "side": "local", "scenario": "control", "code": "retry_exhausted",
        "ids": ["q02", "q04", "q07"], "count": 3 },
      { "side": "local", "scenario": "trap", "code": "retry_exhausted",
        "ids": ["tr01", "tr02", "tr05"], "count": 3 },
      { "side": "local", "scenario": "control", "code": "llm_timeout",
        "ids": ["q05"], "count": 1 },
      { "side": "local", "scenario": "trap", "code": "llm_timeout",
        "ids": ["tr03"], "count": 1 },
      { "side": "cloud", "scenario": "control", "code": "truncated",
        "ids": ["q05", "q06", "q07"], "count": 3 }
    ],
    "retries": { "localControl": 13, "localTraps": 8, "cloud": 6 },
    "latency": { "localControlMeanMs": 226318, "cloudControlMeanMs": 4207.571429,
                 "ratioLocalVsCloudControl": 53.788273 }
  }
}
```

Требования:

- `answers.rows` — всегда 4 строки в фиксированном порядке; отсутствующая
  сторона (`present:false`) даёт `null`-поля и `n/a` в UI;
- `answers.variants` — всегда 4 стратегии; для `partial`/`not_run`
  `lostVsFull.count = null`, UI рисует `—`;
- `answers.conclusion` — производное от `comparison` и `errors`; никаких
  захардкоженных id/чисел; `computed: true`;
- `answers.rows[].retries.codes` — только **терминальные** `errorCode`
  (`retry_exhausted`, `llm_timeout`, `truncated`, ...) на этой стороне и
  сценарии; ретрай-причины (`retryCodes`) остаются в существующих полях
  `control/traps`, в `answers` не дублируются;
- `answers` не содержит текстов вопросов/ответов/цитат/expected — только id,
  числа и машинные статусы; приватность базового контракта сохраняется;
- server-render (`ui/server-render.mjs` → `ui/table-render.js`) и клиент
  (`ui/app.js`) рендерят summary/variants/conclusion **из `answers`**; второй
  агрегации в DOM-коде быть не должно;
- `buildAnswersView` — чистая функция без I/O; тестируется на реальной
  импортированной модели и на live-модели.

---

## 10. Маппинг «вопрос скрина → данные → ячейка»

| № | Вопрос задания | Где в UI | Поле модели | Правило |
|---|---|---|---|---|
| 1 | Помещаются ли чанки+вопрос в контекст (токены/бюджет, да/нет) | summary, `contextFit` | `side.contextFit`, `side.promptTokens`, `PROMPT_BUDGET` | fit/planned, max tokens, бюджет 6144 |
| 2 | Соблюдён ли формат с источниками и цитатами | summary, `format` | `formatOk`, `quotes.verified/draft` | по evaluated; у traps цитаты `—` |
| 3 | Корректен ли abstain на trap; сколько сочинённых | summary, `abstain` | `abstainCorrect`, `fabricated` | только trap-строки |
| 4 | Сколько ретраев, сколько исчерпано | summary, `retries` | `retries.count`, `errorCode` | сумма, items, `retry_exhausted` |
| 5 | Сколько верных из 10 local и cloud | summary, `correct` | `manual.correct/planned` | только control, basis manual |
| 6 | Скорость | summary, `latency` | `durationMs` evaluated | среднее, секунды |
| 7 | Потери при урезании контекста (full/topK3/truncate/extractive) | variants | `manual.correct`, `lostVsFull`, `gainedVsFull` | 4 строки, только loss/gain |
| — | Где local достаточно и где нужен cloud, почему | conclusion | `comparison.*`, `errors`, headline | §8, вычисляемый текст |

---

## 11. Состояния и поведение

| Состояние | Панель | Прогресс | Модалка |
|---|---|---|---|
| Загрузка | `connecting…`, кнопки disabled | `idle` | пусто/скелетон, кнопка disabled до `/results` |
| Idle + imported | `model · ready · cloud: gated` | `idle` | открывается, `data-imported=true` |
| Run active | сценарии disabled, «Отменить» active | `run … · n/total` | можно открыть: live/partial, обновляется in place |
| Complete | сценарии active, «Отменить» disabled | `готово · N/N` | кнопка с точкой `data-fresh`; автооткрытия нет |
| Cancelled | сценарии active | `отменено · N/M` | `n/a` для незавершённых |
| Clear | imported вернулся | `idle` | provenance снова imported; чат не тронут |
| Cloud gate closed | `Cloud baseline` disabled + title | — | imported cloud помечен historical |
| Error | одна строка `#panel-error` | `ошибка · code` | прежние данные сохраняются |

- `view=auto` сохраняется на уровне API: live, если в процессе есть run,
  иначе imported. Отдельного переключателя нет; provenance — в модалке.
- Live-значения никогда не выдаются за imported и наоборот; imported cloud —
  всегда historical.
- Во время run `#open-results` доступна; таблица может быть неполной,
  недостающие ячейки — `n/a`.
- Никаких `alert/confirm` для обычных действий, кроме (необязательного)
  подтверждения destructive «Сбросить импорт», которой в UI нет.

---

## 12. Доступность, адаптивность, визуальные ограничения

- Все кнопки — настоящие `<button type="button">`, фокус-кольцо
  `:focus-visible`; панель и модалка доступны с клавиатуры.
- `#results-dialog`: `aria-labelledby`, `aria-describedby`, нативный modal;
  таблицы — `scope="col"`/`scope="row"`; прогресс — `role="status"`,
  `aria-live="polite"`; ошибка — `role="alert"`.
- Таблица: 12 px, `border-collapse`, `font-variant-numeric: tabular-nums`,
  без sticky-колонок и без вложенных `<details>`; заголовки 11 px muted.
  Вся таблица помещается в модалку шириной `min(1040px, calc(100vw - 48px))`
  на экране ≥1024 px; уже — горизонтальный скролл внутри `#results-content`,
  не страницы.
- Модалка: `max-height: 86vh`, скролл внутри, backdrop `rgba(0,0,0,.62)`,
  `prefers-reduced-motion` отключает анимации.
- Брейкпоинты: `<1024px` панель 300 px; `<900px` панель — overlay-drawer,
  открывается кнопкой `#panel-toggle` в шапке (`aria-expanded`), чат на всю
  ширину; модалка — почти на весь экран (`width:100%; height:100%;
  max-height:none`).
- Палитра и типографика Day 27; никаких «дашбордных» градиентов, теней и
  бейджей.
- В шаблоне и `app.js` нет чисел результатов: `3/10`, `7/10`, `q03, q08,
  q09` и т.п. запрещены как константы (проверяется тестом).

---

## 13. Server-render и отсутствие JS

- Маркер `<!-- SERVER_RENDER_RESULTS -->` остаётся обязательным, но
  перемещается внутрь `#results-content` в `#results-dialog`.
- `GET /` отдаёт `<dialog>` с уже отрендеренными summary/variants/conclusion
  (`data-rendered="server"`), кнопкой закрытия и панелью; таблицы — до
  `<script type="module" src="/ui/app.js">`.
- `injectResults()` продолжает бросать ошибку, если маркер потерян.
- Без JS: `<noscript>`-стиль показывает диалог статически (авторский CSS
  перекрывает UA-правило `dialog:not([open]) { display:none }`); добавляется
  короткая пометка, что кнопки сценариев недоступны. Таблицы и «Вывод»
  читаются без JS.
- Empty state рендерится сервером при отсутствии импорта; числа не
  выдумываются.
- Fallback-страница в `src/render.js` не должна содержать вторую реализацию
  таблиц: только шаблон + общий рендерер.

---

## 14. Файлы и границы изменений

Меняются только presentation/result-model и тесты:

| Файл | Что меняется |
|---|---|
| [`ui/index.html`](../ui/index.html) | shell: header, `main#chat`, `aside#panel`, `dialog#results-dialog` с маркером; удаление дашборд-разметки |
| [`ui/app.js`](../ui/app.js) | панель, прогресс, чат, open/close/focus модалки, обновление только `#results-content`; удаление detail/smoke/view-switch/events-log |
| [`ui/table-render.js`](../ui/table-render.js) | `renderAnswers(model)` → summary/variants/conclusion; старые таблицы и summary-карточки удаляются |
| [`ui/styles.css`](../ui/styles.css) | Day27-like layout, панель, dialog, компактные таблицы, адаптив |
| [`ui/server-render.mjs`](../ui/server-render.mjs) | инъекция в dialog-маркер, empty state |
| [`src/table-model.js`](../packages/dsh-day28-minimal-gateway/src/table-model.js) | `buildAnswersView`, `answers`, schemaVersion 2 |
| [`src/render.js`](../packages/dsh-day28-minimal-gateway/src/render.js) | fallback-страница использует общий рендерер, без второй таблицы |
| тесты `ui/test/*`, `packages/.../test/minimal-gateway.test.js` | миграция старых DOM-ожиданий (§15), новые ответы/вывод/модалка |
| [`ui/README.md`](../ui/README.md) | описание новой структуры |
| этот файл | контракт |

**Не меняются:** runtime-профиль/minimal, `src/server.js`, `src/api.js`,
SSE-контракт, RAG pipeline, Java runner, датасеты, импорт Day 28, порт
`3096`, `scripts/check-privacy.mjs`, `scripts/check-import.mjs`. Другие
проекты (`day21…day28_local_rag`, DSH-web на `:3089`, `:3080`, `:3095`) не
трогаются.

Удаляемый UI-код (detail, smoke, events-log, status-grid) не удаляет
соответствующие HTTP endpoints: они остаются для API-совместимости, просто
не являются частью основного экрана.

---

## 15. Миграция тестов и acceptance

### 15.1. Что заменить в существующих тестах

| Старое ожидание | Новое ожидание |
|---|---|
| `<table id="control-table">`, `trap-table`, `variants-table` | `#summary-table` (4 строки) + `#variants-table` (4 строки) |
| 13 колонок `local.*`/`cloud.*` на сторону | 7 колонок summary; машинные значения в `data-*` |
| summary-карточки `#results-summary` под таблицами | `#conclusion[data-computed="true"]` + текст §8.2 |
| `#view-switch`, `#smoke-q03`, `#detail-dialog`, `.events-log`, `.status-grid` | элементов нет в шаблоне |
| таблицы в `#results-root` | таблицы внутри `#results-dialog` (body-level), `#results-root` удалён |
| `schemaVersion: 1` в фикстуре | `2` + блок `answers` |

Сохраняются: server-render marker, отсутствие чисел в шаблоне/`app.js`,
отсутствие React/DSH-web, `check-privacy`, `check-import`, значения §6.1.

### 15.2. Новые обязательные проверки

1. `#results-dialog` — прямой child `<body>`, не внутри `#panel`/`#chat`.
2. Открытие: `#open-results` → dialog open, фокус на `#results-close`;
   закрытие X / Escape / backdrop → фокус на `#open-results`.
3. Открытие/закрытие модалки не меняет `#messages.innerHTML`, значение
   `#chat-input`, не вызывает reload и не отправляет cancel/clear.
4. Summary 4 строки, values из §6.1 (и `data-*`); variants из §7.
5. Conclusion содержит id/числа §8.2 и меняется при мутации фикстуры.
6. Серверный HTML: dialog + таблицы + conclusion без JS, `data-rendered="server"`.
7. `answers` в `/results` совпадает с HTML (server/client parity).
8. Нет дашборд-элементов и нет констант результатов в `index.html`/`app.js`.
9. Приватность: в HTML/`answers`/SSE нет текстов вопросов/ответов/цитат.
10. Прогресс: SSE события обновляют `#progress-text`/`#progress-fill`;
    fallback-polling работает; 409/403 показываются в `#panel-error`.

### 15.3. Команды приёмки (реализация)

```bash
cd day28_local_rag_minimal
npm test                         # gateway: API/RAG/render/answers
cd ui && npm test                # UI markup/DOM/dialog
cd .. && npm run check           # syntax
node scripts/check-import.mjs    # imported values unchanged
node scripts/check-privacy.mjs   # no private text
```

Live-проверка (без длинных прогонов): `GET http://127.0.0.1:3096/` содержит
`#results-dialog`, `#summary-table`, `#variants-table`, `#conclusion`,
значения §6.1/§7; `POST /clear` возвращает imported; чат/модалка не теряют
состояние. Порт только `3096`; `:3080/:3089/:3095` не останавливать.

---

## 16. Запреты

- Не менять runtime, профиль minimal, плагины, порт `3096`, Java/RAG/pipeline,
  импорт и датасеты.
- Не трогать другие проекты и порты `:3080`, `:3089`, `:3095`.
- Не добавлять зависимости, React, бандлеры, графики, «дашбордные» карточки.
- Не качать модели/ПО; не делать `commit`/`push`.
- Не вписывать числа/id результатов в HTML/JS/CSS; все значения — из
  `answers`/`/results`.
- Не показывать тексты вопросов, ответов, цитат, expected/required facts в UI,
  `/results`, SSE, HTML и `answers`.
- Не выдавать imported за live; не показывать `n/a` как `0`; не выдумывать
  значения для `truncate`/`extractive`.
- Не открывать модалку автоматически и не терять состояние чата при любых
  действиях панели.
