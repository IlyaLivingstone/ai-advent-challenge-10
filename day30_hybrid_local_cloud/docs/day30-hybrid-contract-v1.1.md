# Day 30 — contract v1.1: q20 degraded, measured baseline and derived ablation

**Статус:** frozen amendment v1.1, 2026-12-12. Дополняет
[`day30-hybrid-contract.md`](day30-hybrid-contract.md) (v1) по фактическим
live-результатам t3. Замороженные входы v1 (`config/routing.json`,
`config/requests.json`, prompt, contexts) **не менялись**; их SHA-256 остаются
из v1. Изменяется только трактовка метрик baseline/savings/ablation и
документируется live-кейс q20.

**Почему v1.1, а не v2:** не изменены правило, 20 запросов, prompt, порог или
веса. Уточнено, как считать уже измеренные попытки, когда один cloud-вызов
вернул невалидный ответ, а hybrid вернул degraded local. Новых модельных
прогонов не требуется; raw-файлы t3 не переписываются.

## 1. Live evidence (t3, GPU VPS)

| Run | id | status | n | cloud attempts | итог |
|---|---|---|---|---|---|
| cloud-only | `run-20261211211314-01` | completed | 20 | 16 | 15 cloud ok + 4 private local + q20 failed cloud |
| local-only | `run-20261211211341-02` | completed | 20 | 0 | 20 local |
| hybrid | `run-20261211211412-03` | completed | 20 | 6 | 15 local / 5 cloud / 6 fallbacks; q20 degraded local |
| offline | `run-20261211211707-01` | completed | 20 | 0 | 20 local; real egress block, q14/q15 truncated |

Raw (privacy-safe, immutable for this amendment):

| File | SHA-256 |
|---|---|
| `reports/raw/cloud-only.json` | `972e90449f202d9a0098e2b67271c2477cf75713e22e1b9f2faa376596f04e5f` |
| `reports/raw/hybrid.json` | `3fb1234df5fa192ac4feae943a8abebb24a6bf750bb8d77e419de596cda61a5f` |
| `reports/raw/local-only.json` | `538e951ac0353e25de1ead4f9069c3ce221b4d58ff7a88c0f4dc72977fa4548a` |
| `reports/raw/offline.json` | `f93e216b9765943b5e915f25dcc55f80c7e1f7598b9d98bc0ed20755aa9c1c0b` |

Provenance: `reports/day30-t3-env.json` (RTX A4000 16 GB, Ollama 0.40.22,
`qwen3.5:4b` digest `d8b0f5e9760c…`, Node 22.24.0, 2026-12-11).

## 2. q20 — документированный degraded live-data case

q20 («погода в Москве сегодня», `requires_live_data=true`) не имеет live-data
tool ни у local, ни у cloud. Это не успешный cloud-ответ и не ошибка прогона, а
зафиксированный degraded-кейс:

- **cloud-only:** `cloud_invalid_uncertain`; `route=none`, `reason=cloud_invalid`,
  `error.code=cloud_invalid`, 1 cloud attempt, стоимость попытки
  **0.0001941 USD**, 255 prompt / 98 completion tokens. Модель ответила
  `uncertain=true, confidence=0.2`, gate 8 отклонил ответ. Строка **не**
  переписывается в success и **не** становится missing.
- **hybrid:** local также ответил `uncertain=true` (`local_invalid_uncertain`,
  score 0.7); cloud fallback был вызван один раз, снова невалиден
  (`cloud_invalid_uncertain`, 0.0001785 USD) → `route=local`,
  `reason=cloud_fallback_failed_local_degraded`, `degraded=true`. Это ровно тот
  случай, который должен моделировать derived ablation.
- **local-only / offline:** q20 остаётся degraded local
  (`local_invalid_uncertain`), cloud не вызывается.

Никакой код не помечает q20 как `cloud_fallback_success`, `route=cloud` или
успешный baseline-ответ.

## 3. All-cloud baseline v1.1 — 16 измеренных попыток

Baseline считается по **16 non-private** запросам, для которых есть измеренная
cloud-попытка (стоимость известна), независимо от того, прошёл ответ валидатор
или нет. `record.error` больше не делает baseline all-or-nothing: неудачная, но
измеренная попытка входит в сумму и явно перечисляется в `failed_ids`.

Обязательные поля baseline:

```json
{
  "status": "available",
  "n_non_private": 16,
  "privacy_holdout": 4,
  "measured_count": 16,
  "measured_ids": ["q01", "...", "q20"],
  "missing_ids": [],
  "degraded_ids": [],
  "successful_count": 15,
  "successful_ids": ["q01", "...", "q19"],
  "failed_count": 1,
  "failed_ids": ["q20"],
  "cloud_cost_usd": 0.015157,
  "cloud_cost_usd_full": 0.0151569,
  "successful_cloud_cost_usd": 0.014963,
  "failed_cloud_cost_usd": 0.000194,
  "cost_rule": "sum of measured cloud attempts for the 16 non-private requests, including failed attempts"
}
```

Live-цифры: **0.015157 USD** = 15 success (0.014963) + q20 failed (0.000194).
`privacy_holdout=4`: q06–q09 никогда не отправлялись в cloud. Если у какой-то
non-private попытки нет измеренной стоимости, baseline `unavailable` с явными
`missing_ids`; нули не подставляются.

## 4. Hybrid savings v1.1

Savings = baseline total − hybrid cloud cost на **тех же 16 измеренных
попытках**, включая стоимость неудачной q20-попытки в hybrid.

Live-цифры:

- baseline = **0.015157 USD**;
- hybrid cloud cost = **0.009761 USD** (0.0097605; 6 fallbacks, из них q20
  failed 0.0001785);
- savings = **0.005396 USD** (0.0053964) = **35.60 %**.

Поля `savings`: `measured_ids`, `hybrid_attempted_ids`,
`hybrid_failed_attempt_ids` (`["q20"]`), `hybrid_degraded_ids` (`["q20"]`),
`baseline_successful_ids`, `baseline_failed_ids`. Для не-hybrid сценариев savings = `n/a: not_hybrid`
(не «100 % экономии»).

## 5. Derived threshold ablation v1.1

Ablation остаётся derived, без новых вызовов. Для каждого τ:

1. Private остаются local (privacy floor 4/20).
2. Non-private остаётся local, если все hard gates пройдены и `score >= τ`.
3. Иначе моделируется один cloud fallback по **измеренной cloud-only попытке**:
   - измеренная попытка успешна → derived route `cloud`;
   - измеренная попытка провалилась, а local answer существует → derived route
     `local` **degraded** (как live hybrid; q20);
   - провалилась и local answer нет → route `none`.
4. Стоимость попытки входит в `cloud_cost_usd` даже при провале: вызов был
   измерен. Поэтому `fallbacks` — число попыток fallback, а не `n − local_count`;
   `fallback_success` — сколько из них дали валидный cloud-ответ.

Live-результат:

| τ | local | local eligible | fallbacks | success | cloud cost | savings | degraded local | mismatch vs live |
|---:|---:|---:|---:|---:|---:|---:|---|---|
| 0.50 | 17 | 16 | 4 | 3 | 0.008584 | 0.006572 | q20 | q04,q10 |
| 0.60 | 16 | 15 | 5 | 4 | 0.008702 | 0.006455 | q20 | q10 |
| 0.70 | 16 | 15 | 5 | 4 | 0.008702 | 0.006455 | q20 | q10 |
| **0.75** | **15** | **14** | **6** | **5** | **0.009745** | **0.005412** | **q20** | **—** |
| 0.80 | 15 | 14 | 6 | 5 | 0.009745 | 0.005412 | q20 | — |
| 0.90 | 10 | 9 | 11 | 10 | 0.011084 | 0.004073 | q20 | q01,q02,q05,q12,q18 |

- `consistency@0.75` **valid**: derived routes = live hybrid routes; q20 — local
  degraded, не cloud.
- Ablation cloud cost на τ=0.75 = **0.009745** (cloud-only замеры шести
  fallback-попыток, включая q20 0.0001941), savings **0.005412 / 35.71 %**.
  Это не то же число, что hybrid savings 0.005396: §11 требует cloud-only
  замеры, а стоимость q20-попытки в cloud-only (0.0001941) отличается от
  hybrid (0.0001785). Оба числа честные и подписаны.
- Mismatch на τ=0.90 (`q01,q02,q05,q12,q18`) — ожидаемый контрфактический
  результат другого порога, а не нарушение consistency: проверка контракта
  выполняется только на default τ=0.75.
- `degraded_local_ids=["q20"]`, `failed_fallback_ids=["q20"]`,
  `failed_cloud_attempt_ids=["q20"]`; q20 никогда не становится derived cloud.

## 6. Изменения кода и проверок

- `src/metrics.js`: baseline включает измеренные failed attempts, сохраняет
  `successful_ids/failed_ids/missing_ids`; ablation моделирует failed fallback
  как degraded local и считает стоимость попытки; `mismatch_ids_vs_live`
  рассчитывается для каждой τ, consistency валидируется на 0.75.
- `scripts/check-results.mjs`: принимает v1.1-правило, пересчитывает baseline
  (16 measured), savings, ablation и consistency из существующих raw; не
  требует перезаписи raw. Старый stored snapshot baseline/ablation, посчитанный
  до v1.1, не считается ошибкой, если v1.1-пересчёт доступен и согласован.
- `test/live-raw.test.js`: проверяет live-цифры (0.015157 / 0.009761 / 0.005396 /
  consistency@0.75 / τ=0.90 mismatches) на неизменённых raw.
- UI: baseline показывает `measured attempts`, success/failed ids; ablation
  показывает degraded local и mismatch на τ=0.90 с пометкой counterfactual.

Обязательные проверки: `npm test`, `npm run check:contract`,
`npm run check:privacy`, `npm run check:offline`, `npm run check:results`,
`npm run check:ui`. Новые модельные прогоны **не выполнялись**.

## 7. Acceptance t6

| id | Критерий |
|---|---|
| B1 | q20 в live raw остаётся failed cloud (cloud-only) и degraded local (hybrid); raw не переписан, q20 не помечен success |
| B2 | Baseline available по 16 measured attempts, 15 success + q20 failed, cost 0.015157; missing ids явные |
| B3 | Hybrid savings 0.005396 USD / 35.60 % на тех же 16 measured attempts |
| B4 | Derived ablation q20 = local degraded, consistency@0.75 valid; τ=0.90 mismatch q01,q02,q05,q12,q18 |
| B5 | `check:results` пересчитывает v1.1 из raw и проходит; тесты/privacy/results зелёные |
| B6 | Contract v1.1 опубликован; config v1 и raw неизменны; новых вызовов моделей нет |
