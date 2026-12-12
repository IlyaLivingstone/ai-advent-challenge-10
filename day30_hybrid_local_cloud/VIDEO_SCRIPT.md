# Day 30 — VIDEO_SCRIPT.md

**Что это:** сценарий и протокол записи `Demo30.mov` (3:07, 1440×900, H.264, 5.9 MB) — честного live-walkthrough
приложения Day 30. Это **не slideshow**: каждое сообщение и каждый прогон 20
запросов в кадре — реальный HTTP-запрос к запущенному gateway, который вызывает
настоящие Ollama `qwen3.5:4b` и (при наличии ключа) DeepSeek. Мок-провайдеров,
заранее записанных ответов и подмены цифр нет.

**Что подписано в кадре:**

- статус показывает реальную local-модель, digest, cloud availability, порог и
  7 privacy-правил;
- бейджи чата — реальные route/reason/score/latency/tokens/cost из ответа gateway;
- правая панель — реальные прогоны в этом же процессе;
- карточка «Итоги t3/t4» — **отдельные неизменённые замеры t3 на GPU VPS**
  (`reports/raw/*.json`). Числа демо-прогона могут отличаться; оба источника
  подписаны на экране.

## Как записано

Запись ведётся headless Chromium (Playwright) против настоящего gateway; видео
пишется самим браузером, затем конвертируется в `.mov` без монтажа (только
webm → h264). Подписи-кандидаты — DOM-overlay поверх страницы, они не являются
частью приложения и не подменяют UI.

Gateway для записи (VPS, GPU A4000):

```bash
# на VPS; ключ читается только в env процесса и удаляется после записи
cd /root/day30-demo && node scripts/dev.mjs    # 127.0.0.1:3097
# на Mac: туннель к тому же gateway
ssh -N -L 3097:127.0.0.1:3097 root@151.248.116.209
```

Запись:

```bash
cd day30_hybrid_local_cloud
mkdir -p /tmp/day30-pw && cd /tmp/day30-pw && npm i playwright
PLAYWRIGHT_BROWSERS_PATH=/tmp/day30-pw-browsers npx playwright install chromium
cd -
NODE_PATH=/tmp/day30-pw/node_modules \
PLAYWRIGHT_BROWSERS_PATH=/tmp/day30-pw-browsers \
node scripts/record-demo.mjs --url http://127.0.0.1:3097
```

Конвертация:

```bash
ffmpeg -y -i /tmp/day30-video/<recording>.webm \
  -c:v libx264 -preset medium -crf 22 -pix_fmt yuv420p -movflags +faststart \
  Demo30.mov
```

## Сцены

| # | ~время | действие в кадре | что доказывает | подпись |
|---:|---:|---|---|---|
| 0 | 0:00 | Стартовый экран, статус | local Ollama доступен, digest `d8b0f5e9760c…`; cloud доступен через серверный proxy; порог 0.75; privacy 7 правил | «Day 30 · hybrid local/cloud без RAG. Live gateway: реальные local/cloud вызовы, не слайдшоу.» |
| 1 | 0:12 | Карточка «Правило в коде» | privacy > mode; hybrid: local → 10 гейтов и score ≥ 0.75 → максимум один cloud fallback; offline — жёсткий gate | «Правило в коде: privacy > mode; hybrid = local → 10 гейтов и score ≥ 0.75 → максимум один cloud fallback.» |
| 2 | 0:17 | Чат `hybrid`: live-data вопрос (погода сегодня), свежая сессия | local `uncertain=true` → gate fail → один cloud fallback; cloud тоже `uncertain=true` → degraded local, без retry; бейджи route/reason/cost | «Hybrid: local не прошёл gate (uncertain) → один cloud fallback; здесь и cloud не уверен → degraded local, без retry.» |
| 3 | 0:28 | Reload (новая сессия), чат `local-only`: local-first vs cloud-first | история очищена; реальный local-ответ; route=local, reason=mode_local_only, cost $0 | «Local-only: ответ полностью на qwen3.5:4b; cloud не вызывался, cost $0.» |
| 4 | 0:40 | Чат `hybrid` + тумблер «Приватно (только локально)» | privacy > mode: route=local, cloud attempts=0; в текст не вводится реальных PII | «Private toggle: privacy > mode, маршрут только local, cloud attempts = 0 даже в hybrid.» |
| 5 | 0:46 | Кнопка `cloud-only (20)` | baseline: 15 cloud + 4 private local + q20 failed; $0.015157 | «Cloud-only (20): 15 cloud + 4 private local + q20 failed; это baseline $0.015157.» |
| 6 | 1:21 | Кнопка `hybrid (20)` | 15/20 local, 6 fallbacks (5 success), cloud cost $0.009761, savings vs baseline, ablation 6 точек | «Hybrid (20): local 15/20, 6 fallbacks, savings vs baseline; ниже — derived ablation.» |
| 7 | 2:07 | Кнопка `offline (20)` | 20/20 local, 0 cloud attempts, 0 B egress, $0; q14/q15 truncated + degraded | «Offline (20): 20/20 local, 0 cloud attempts, 0 B egress, $0; q14/q15 truncated и degraded.» |
| 8 | 2:40 | Карточка «Итоги t3/t4» | замороженные live-замеры VPS: 15/20 local, $0.005396 = 35.60 %, baseline $0.015157, private egress 0 B | «Итоги t3/t4: неизменённые live-замеры на GPU VPS (15/20 local, $0.005396 = 35.60 % savings).» |
| 9 | 2:55 | Таблица результатов, ограничения | n=20; q20 и q14/q15 — документированные degraded-кейсы; отчёт и проверки | «Ограничения: n=20, валидатор — прокси качества; q20 и q14/q15 — документированные degraded-кейсы.» |

**Оговорка к числам в подписях.** В подписях сцен 5–7 стоят reference-числа
t3 ($0.015157 / $0.009761), чтобы зритель мог сверить их с отчётом. В этой
записи демо-прогоны дали чуть другие значения: cloud-only **$0.015145**,
hybrid **15/20 local, 6/5 fallbacks, $0.009763**, offline **20/20, $0**. Это
нормально для нового live-запуска; карточка «Итоги t3/t4» в кадре показывает
именно t3 raw, а не числа демо.

Точные времена и фактический текст бейджей сохраняются в
[`reports/day30-demo-timeline.json`](../reports/day30-demo-timeline.json)
(пишется recorder-ом).

## Опциональная наррация (если пишется голос)

> «Это Day 30 — гибридное приложение без RAG. Правило живёт в коде: сначала
> локальная модель, потом детерминированная проверка из десяти гейтов и порог
> 0.75, и только потом максимум один cloud fallback. Приватные запросы не уходят
> в cloud ни в каком режиме. Сейчас мы видим реальный чат и реальные прогоны по
> двадцать запросов: cloud-only даёт baseline, hybrid — 15 из 20 локально и
> экономию 35.6 %, offline — двадцать из двадцати локально с нулевым egress.
> Цифры отчёта — это отдельные неизменённые замеры на GPU VPS; числа демо-прогона
> могут отличаться, и это подписано на экране.»

## Честность и ограничения

- После каждого завершённого прогона страница перезагружается, чтобы панель показала результаты; сами прогоны уже выполнены на сервере, reload не меняет данные.
- В видео нет реальных PII: private-сценарий использует явный тумблер и
  безобидный текст; q06–q09 в прогонах — синтетические фикстуры из контракта.
- `offline (20)` в UI — это scenario с жёстким gate (0 cloud attempts/egress).
  Настоящий iptables-block non-loopback egress и `DAY30_OFFLINE=1` проверялись
  отдельно в t3; доказательства — `reports/day30-t3-offline-block.log` и
  `reports/day30-t3-offline-cloud-only-probe.json`.
- Числа демо-прогона могут отличаться от t3: это другой запуск (другое время,
  другая загрузка GPU/сети). Отчёт использует только `reports/raw/*.json`, а не
  числа из видео.
- Видео не ускорялось и не склеивалось: единственная пост-обработка —
  конвертация webm → mov (VP9 → H.264, CRF 18). Фактическая длительность
  3:07 и все метки сцен — в `reports/day30-demo-timeline.json`.
- При записи найден реальный UI-баг: `route=none` (q20) вызывал
  `classList.add('')`, таблица обрывалась на 19/20. Баг исправлен в
  `src/static/app.js`; видео записано после фикса.
- Проверка артефактов: `npm run check:report` (отчёт/summary/raw и наличие
  видео/сценария), `npm run check:final-privacy` (нет ключей/PII/текстов).
