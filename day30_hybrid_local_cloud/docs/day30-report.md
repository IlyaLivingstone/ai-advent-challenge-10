# Day 30 — итоговый отчёт: hybrid local/cloud без RAG

**Статус:** финальный отчёт t4. Цифры — из неизменённых live-замеров t3
(`reports/raw/*.json`), пересчитанных кодом v1.1; симуляций и «ожидаемых» чисел
нет. Контракт: [`day30-hybrid-contract.md`](day30-hybrid-contract.md) +
[`day30-hybrid-contract-v1.1.md`](day30-hybrid-contract-v1.1.md). Проверка:
`npm run check:results`, `npm run check:report`.

## TL;DR

| Вопрос | Ответ (live, VPS) |
|---|---|
| Доля local в hybrid | **15/20 = 75 %** (4/20 private + 11/16 non-private) |
| Cloud fallback | **6 попыток**, 5 успешных, 1 провалившаяся (q20, live-data), без retry |
| All-cloud baseline | **$0.015157** на 16 non-private измеренных попытках (15 ok + q20 failed) |
| Hybrid cloud cost | **$0.009761** на тех же 16 |
| Экономия | **$0.005396 = 35.60 %** baseline |
| Данные, не покинувшие local host | **65 635 B** device-retained в hybrid; private q06–q09 — **0 B egress** |
| Cloud egress | **141 870 B** в hybrid против **196 334 B** в cloud-only |
| Ошибки | 1 request error (cloud-only q20); transport-ошибок и retry нет |
| Offline | 20/20 local, **0** cloud attempts / **0 B** egress / **$0**, реальный iptables-block |
| Порог | 0.75, заморожен до прогонов; ablation 6 точек, consistency@0.75 valid |

Правило коротко: **privacy > mode**; в `hybrid` сначала local, затем 10
детерминированных гейтов и score ≥ 0.75; при провале — **максимум один** cloud
fallback; `offline` — жёсткий gate: `mode=offline` никогда не вызывает cloud (0 attempts/egress/cost), а `DAY30_OFFLINE=1` не создаёт cloud-клиент вовсе.

## 1. Что измерялось

20 замороженных запросов: 5 simple, 4 private, 4 complex, 4 long-context,
3 uncertain-precision. 16 non-private, 4 private — privacy holdout. Четыре
сценария по 20 запросов, один gateway-процесс, порядок
`cloud-only → local-only → hybrid → offline`.

Окружение t3 (полные данные — [`reports/day30-t3-provenance.json`](../reports/day30-t3-provenance.json)):

- GPU VPS `cv8479809.novalocal`, NVIDIA RTX A4000 16 376 MiB, driver 595.45.04,
  CUDA 13.2, AMD EPYC-Milan × 8, 31.3 GiB RAM;
- Ollama 0.40.22, `qwen3.5:4b`, digest
  `d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04`
  (совпал с expected);
- cloud DeepSeek `deepseek-chat` через **серверный** proxy, фактический ответ
  `deepseek-flash`, ставки $0.30/$1.20 за 1M prompt/completion tokens;
- Node v22.24.0; один warmup local-вызова и один cloud-preflight **не** входят
  в измеренные прогоны.

Raw-файлы privacy-safe (только id, route/reason, validator, latency/TTFT,
tokens, cost, байты, SHA-256; без prompt/answer/context). SHA-256 зафиксированы
в v1.1; их сверяет `npm run report:build` (raw против provenance),
`npm run check:report` сверяет отчёт/сводку с raw, а `npm run check:results`
пересчитывает агрегаты (хеши он не проверяет); raw не перезаписывались.

## 2. Сравнение четырёх прогонов

| scenario | local / cloud / none | local share | fallbacks / success | degraded | request errors | cloud cost | savings vs all-cloud | device-retained | cloud egress | local p50 / p95 | cloud p50 / p95 | TTFT p50 local / cloud |
|---|---|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|
| cloud-only | 4 / 15 / 1 | 20 % | 0 / 0 | 1 | 1 (q20) | $0.015157 | n/a (это baseline) | 6 451 B | 196 334 B | 1111.7 / 1421.4 ms | 880.9 / 3789.1 ms | 129.5 / 544.5 ms |
| local-only | 20 / 0 / 0 | 100 % | 0 / 0 | 7 | 0 | $0 | n/a (не hybrid) | 207 665 B | 0 B | 1229.3 / 3257.5 ms | — | 149.8 / — |
| **hybrid** | **15 / 5 / 0** | **75 %** | **6 / 5** | **2** | **0** | **$0.009761** | **$0.005396 = 35.60 %** | **65 635 B** | **141 870 B** | **1155.6 / 2781.3 ms** | **1070.3 / 3642.8 ms** | **146.7 / 676.1 ms** |
| offline | 20 / 0 / 0 | 100 % | 0 / 0 | 7 | 0 | $0 | n/a (не hybrid) | 207 665 B | 0 B | 1113.5 / 2416.2 ms | — | 129.6 / — |

Токены: hybrid local 11 952 / 1 842, hybrid cloud 26 939 / 1 399;
cloud-only 37 771 / 3 188; local-only и offline 23 024 / 2 100.
`token_source=native` у всех попыток, estimated = 0.

Все проценты — описательные: n=20, один запрос = 5 п.п.; значимости не
заявляются. Cloud-only local 4/20 — это ровно private q06–q09, которые не
уходят в cloud ни в одном режиме.

## 3. Доля local и причины переключения

### 3.1 Hybrid по категориям

| Категория | n | local | cloud | local share |
|---|---:|---:|---:|---:|
| simple | 5 | 4 | 1 (q04) | 80 % |
| private | 4 | 4 | 0 | **100 %** |
| complex | 4 | 3 | 1 (q10) | 75 % |
| long-context | 4 | 2 | 2 (q14, q15) | 50 % |
| uncertain-precision | 3 | 2 | 1 (q19) | 66.7 % |
| **итого** | **20** | **15** | **5** | **75 %** |

### 3.2 Шесть cloud fallback в hybrid

| id | категория | почему local не подошёл | local score | cloud результат | cloud latency | cloud cost |
|---|---|---|---:|---|---:|---:|
| q04 | simple | `local_below_threshold` (ответ верный, но слишком короткий) | 0.519 | success | 722.2 ms | $0.0001176 |
| q10 | complex | `local_below_threshold` | 0.700 | success | 3642.8 ms | $0.0009672 |
| q14 | long-context | `local_invalid_preflight_context_overflow` (37.7k chars > local window; local-вызов не тратился) | — | success | 2009.7 ms | $0.0044139 |
| q15 | long-context | `local_invalid_preflight_context_overflow` | — | success | 1070.3 ms | $0.0039399 |
| q19 | uncertain-precision | `local_below_threshold` | 0.433 | success | 1094.2 ms | $0.0001434 |
| q20 | uncertain-precision (live data) | local `local_invalid_uncertain`, cloud тоже `cloud_invalid_uncertain` | 0.700 | **failed → degraded local** | 1050.1 ms | $0.0001785 |

Наблюдения:

- 4 из 6 переключений — это честный quality-gate (score < 0.75), 2 — preflight
  overflow длинного контекста. Retry нет ни в одном случае.
- q14/q15 дают **85.6 %** всего hybrid cloud cost ($0.0083538 из $0.0097605):
  long-context fallback отправляет в cloud полный контекст. Это главный резерв
  удешевления, но контракт v1 сознательно не режет контекст для cloud.
- q20 — единственный failed fallback. Cloud-ответ на «живые данные» честно
  вернул `uncertain=true`, gate 8 его отклонил; hybrid вернул degraded local.
  Это не успешный cloud-ответ и не ошибка прогона (v1.1).
- q08 (private, score 0.675) остался local degraded: privacy запрещает fallback,
  даже когда quality-gate недоволен. Приватность важнее качества и режима.

Причины по всему hybrid: `local_ok` 10, `cloud_fallback_success` 5,
`privacy_local_only` 4, `cloud_fallback_failed_local_degraded` 1.

## 4. Экономия против all-cloud

### 4.1 Baseline

All-cloud baseline — **cloud-only на 16 non-private** запросах, у которых есть
измеренная cloud-попытка (стоимость известна), включая неудачную q20:

- 16/16 измерены: **15 success + 1 failed (`q20`)**;
- $0.015157 = $0.014963 (success) + $0.000194 (failed q20);
- 4 private (q06–q09) — privacy holdout, **никогда не отправлялись**; поэтому
  baseline — это 16/20, а не 20/20. Экстраполировать на private нельзя.

### 4.2 Hybrid

- hybrid cloud cost на тех же 16: **$0.009761** (6 попыток, включая failed q20
  $0.0001785);
- savings = $0.015157 − $0.009761 = **$0.005396 = 35.60 %**;
- cloud spend hybrid = 64.4 % baseline; 35.6 % стоимости cloud не потрачено;
- средняя стоимость cloud-попытки в hybrid $0.001627 выше, чем в cloud-only
  $0.000947, потому что в cloud уходят более трудные запросы (включая два
  long-context); экономия достигается за счёт 15 local-ответов, а не за счёт
  «дешёвых» fallback.

Для `local-only`/`offline` cloud cost = $0 и egress = 0 — это **не** savings по
контракту §9.2 (savings определён только для hybrid), а «cloud spend avoided»:
100 % baseline не потрачено, но ценой 7 degraded-ответов и отсутствия fallback.
Сравнивать это с hybrid как «экономию» было бы нечестно.

### 4.3 Ablation порога (derived, без новых вызовов)

Пересчёт по сохранённым замерам; private остаются local при любом τ.

| τ | local | local share | fallbacks | degraded local | cloud cost | savings | savings % | mean local score | min local score | derived = live |
|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---|
| 0.50 | 17 | 85 % | 4 | q20 | $0.008584 | $0.006572 | 43.36 % | 0.8545 | 0.5188 | нет (q04,q10) |
| 0.60 | 16 | 80 % | 5 | q20 | $0.008702 | $0.006455 | 42.59 % | 0.8755 | 0.675 | нет (q10) |
| 0.70 | 16 | 80 % | 5 | q20 | $0.008702 | $0.006455 | 42.59 % | 0.8755 | 0.675 | нет (q10) |
| **0.75** | **15** | **75 %** | **6** | **q20** | **$0.009745** | **$0.005412** | **35.71 %** | **0.8872** | **0.675** | **да** |
| 0.80 | 15 | 75 % | 6 | q20 | $0.009745 | $0.005412 | 35.71 % | 0.8872 | 0.675 | да |
| 0.90 | 10 | 50 % | 11 | q20 | $0.011084 | $0.004073 | 26.87 % | 0.9083 | 0.675 | нет (q01,q02,q05,q12,q18) |

Разница 35.71 % (ablation) и 35.60 % (live) — только стоимость q20-попытки:
ablation берёт замер cloud-only $0.0001941, live hybrid — $0.0001785.

## 5. Данные, не покинувшие устройство

Считаются байты composed prompt + answer для `route=local`
(`device_retained_bytes`); для `route=cloud` они 0, отдельно считаются
`cloud_egress_bytes` / `cloud_ingress_bytes`.

| scenario | device-retained | cloud egress | cloud ingress | private egress |
|---|---:|---:|---:|---:|
| cloud-only | 6 451 B | 196 334 B | 927 953 B | 0 B (4 private local) |
| local-only | 207 665 B | 0 B | 0 B | 0 B |
| **hybrid** | **65 635 B** | **141 870 B** | **400 037 B** | **0 B** |
| offline | 207 665 B | 0 B | 0 B | 0 B |

- В hybrid **65 635 B** ответов и промптов остались на local host; **141 870 B**
  ушли в cloud. Это не «share приватности», а байтовый баланс.
- Private q06–q09: **6 451 B** device-retained, **0 B** cloud egress,
  **0** cloud attempts во всех режимах, включая cloud-only и all-cloud baseline.
- В raw/report/UI/видео нет текстов prompt/answer/context; ключ DeepSeek живёт
  только в env gateway, в браузер и репозиторий не попадает.
- Важная оговорка: «local host» — это GPU VPS, а не ноутбук пользователя.
  Для сценария «данные не покидают моё устройство» нужен local Ollama на самом
  устройстве; приложение это поддерживает, но замер t3 сделан на VPS.

## 6. Ошибки и деградация

| scenario | request errors | local attempt errors | cloud attempt errors | degraded | причина degraded |
|---|---:|---:|---:|---:|---|
| cloud-only | 1 | 0 | 0 | 1 | q08 private ниже порога (fallback запрещён) |
| local-only | 0 | 0 | 0 | 7 | q04,q08,q10,q14,q15,q19,q20: cloud запрещён, ответ отдан degraded; q14/q15 ещё и truncated |
| hybrid | 0 | 0 | 0 | 2 | q08 private ниже порога; q20 failed fallback → degraded local |
| offline | 0 | 0 | 0 | 7 | как local-only; q14/q15 truncated 37 732 → 17 600 chars |

Транспортных ошибок local/cloud нет; retry не делался. `cloud-only` q20 — не
transport error, а валидатор: HTTP 200, `uncertain=true`, gate 8 отклонил ответ,
`request_errors=1`, стоимость попытки измерена.

Validator failures hybrid: `local_below_threshold` 4,
`local_invalid_preflight_context_overflow` 2, `local_invalid_uncertain` 1,
`cloud_invalid_uncertain` 1.

## 7. Обоснование правила

1. **Local-first даёт 75 % local и 35.6 % экономии** на 16 non-private
   запросах, не отправляя private в cloud вообще. Это не «local лучше cloud»,
   а «большинство запросов проходит детерминированный quality-gate локально».
2. **Cloud fallback нужен**: 4 non-private запроса не проходят порог, 2 не
   влезают в local window. Без fallback это 6 degraded-ответов (local-only:
   7 degraded). С fallback 5 из 6 получают полноценный cloud-ответ, 1 (q20)
   остаётся degraded — честный live-data кейс.
3. **Порог 0.75 — колено, а не подгонка**: 0.50 экономит 43.4 %, но отдаёт
   local ответы с score 0.519/0.700 и снижает min score до 0.5188; 0.90
   повышает mean score всего на 0.021, но теряет 5 local-ответов и снижает
   экономию до 26.9 %. 0.75 зафиксирован до прогонов, совпадает с live hybrid
   (consistency@0.75 valid) и сохраняет privacy floor 4/20.
4. **Privacy > mode**: 4 private остаются local в cloud-only и hybrid; это
   уменьшает baseline до 16 non-private и делает cloud-only local share 20 %.
   Ослабить это ради «полного» cloud baseline нельзя — это нарушило бы
   privacy-контракт.
5. **Offline — hard gate**: 20/20 local, 0 cloud attempts/egress/cost; q14/q15
   отвечают по сокращённому контексту и помечены degraded. Это доказывает
   работоспособность без сети, но не «local справился с 37.7k контекстом».
6. **Latency — компромисс**: local p50 1155.6 ms против cloud 1070.3 ms, зато
   local TTFT p50 146.7 ms против 676.1 ms. Cloud в hybrid — это fallback для
   трудных запросов, поэтому сравнивать p50 «в лоб» нельзя.

Ограничения: n=20 и описательные доли; валидатор — детерминированный прокси
качества, а не эталон истины; q20 и q14/q15 — документированные degraded-кейсы;
один GPU VPS, один запуск, без повторов и доверительных интервалов; local host —
VPS, а не ноутбук.

## 8. Final privacy: что удалено перед проверкой

- Все временные чат-транскрипты, demo-скриншоты и черновики с текстами удалены;
  в артефактах остались только id, метрики и агрегаты.
- В `reports/raw/*.json` нет `question`, `answer`, `context_text`; проверяется
  `check:results` и `check:privacy`.
- 4 private запроса — только id и байтовые счётчики; их текст не попадает ни в
  raw, ни в отчёт, ни в UI, ни в видео; cloud egress private = 0 B.
- Ключ DeepSeek не встречается в репозитории, отчётах, логах, UI и видео;
  `.env` в проекте отсутствует (есть только `.env.example`).
- Скан: [`reports/day30-t4-privacy-scan.json`](../reports/day30-t4-privacy-scan.json)
  (`npm run check:final-privacy`).

## 9. Воспроизведение

```bash
cd day30_hybrid_local_cloud
npm test                 # 81/81
npm run check            # syntax
npm run check:contract
npm run check:privacy
npm run check:offline
npm run check:results    # пересчёт из 4 live raw
npm run report:build     # reports/day30-t4-summary.json
npm run check:report     # summary/отчёт против raw
npm run check:ui
npm run check:final-privacy
```

Live-прогоны t3 выполнялись на VPS:

```bash
node scripts/dev.mjs
node scripts/collect-run.mjs --scenario cloud-only
node scripts/collect-run.mjs --scenario local-only
node scripts/collect-run.mjs --scenario hybrid
# offline: iptables REJECT non-loopback + DAY30_OFFLINE=1 + collect-run --scenario offline
```

### Демо-видео

- [`Demo30.mov`](../Demo30.mov): **3:07**, 1440×900, H.264, 25 fps, 5.9 MB;
  записано headless Chromium против реального gateway на VPS (настоящие
  qwen3.5:4b и DeepSeek), без монтажа — только webm → mov.
- После каждого завершённого прогона страница перезагружается, чтобы панель показала результаты; сами прогоны уже выполнены на сервере, reload не меняет данные.
- В видео **новые демо-прогоны**, а не t3 raw: cloud-only $0.015145, hybrid
  15/20 local, 6/5 fallbacks, $0.009763, offline 20/20 local / 0 B egress.
  Карточка «Итоги t3/t4» в кадре показывает именно t3 raw ($0.015157 /
  $0.009761 / 35.60 %), и это подписано.
- При записи найден и исправлен реальный UI-баг: строка `route=none` (q20 в
  cloud-only) вызывала `classList.add('')` и обрывала рендер таблицы на 19/20.
  После фикса (`routeClass` guard) таблица снова 20/20; видео записано уже с
  исправленным UI.
- В видео не вводились реальные PII: private-сценарий использует явный тумблер
  и безобидный текст. Подписи — DOM-overlay, не часть приложения.

## 10. Артефакты

- raw: [`reports/raw/cloud-only.json`](../reports/raw/cloud-only.json),
  [`hybrid.json`](../reports/raw/hybrid.json),
  [`local-only.json`](../reports/raw/local-only.json),
  [`offline.json`](../reports/raw/offline.json);
- provenance/summary:
  [`reports/day30-t3-provenance.json`](../reports/day30-t3-provenance.json),
  [`reports/day30-t3-summary.md`](../reports/day30-t3-summary.md),
  [`reports/day30-t4-summary.json`](../reports/day30-t4-summary.json);
- UI: [`src/static/index.html`](../src/static/index.html),
  [`src/static/app.js`](../src/static/app.js);
- видео: [`Demo30.mov`](../Demo30.mov), сценарий:
  [`VIDEO_SCRIPT.md`](../VIDEO_SCRIPT.md);
- README: [`README.md`](../README.md).

## 11. Acceptance t4

- [x] доля local, cloud fallback, экономия vs all-cloud, device-retained/egress,
      ошибки и причины переключения посчитаны из raw;
- [x] таблица сравнения четырёх сценариев и обоснование правила;
- [x] UI показывает сохранённые t3/t4 итоги и правило в коде;
- [x] README обновлён финальными цифрами и ссылками;
- [x] `VIDEO_SCRIPT.md` + честный `Demo30.mov` 3:07 (live walkthrough, не slideshow);
- [x] private/временные тексты удалены, final privacy scan пройден.
