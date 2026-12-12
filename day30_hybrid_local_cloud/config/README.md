# Day 30 config — машиночитаемый контракт

Эти файлы — источник истины для t2–t5. Код загружает их, а не дублирует
значения. Изменение любого файла — новая версия контракта (см.
[`docs/day30-hybrid-contract.md`](../docs/day30-hybrid-contract.md), §14).

| Файл | Назначение |
|---|---|
| `routing.json` | режимы, провайдеры, параметры моделей, схема ответа, гейты, веса, threshold, ablation, privacy, метрики, offline, UI/API, acceptance |
| `requests.json` | 20 frozen-запросов, категории, private-флаг, `required_terms`, `min/target_answer_chars`, ожидаемые маршруты, контексты и хеши |
| `prompts/answer-v1.txt` | единственный system prompt; описывает только формат ответа |
| `contexts/*.txt` | синтетические длинные контексты для q14–q17; хеши зафиксированы в `requests.json` |

## Проверка

```bash
node -e "JSON.parse(require('fs').readFileSync('config/routing.json','utf8')); JSON.parse(require('fs').readFileSync('config/requests.json','utf8')); console.log('json ok')"
node -e "const d=require('./config/requests.json'); console.log(d.counts, d.requests.length)"
shasum -a 256 config/routing.json config/requests.json config/prompts/answer-v1.txt config/contexts/*.txt
grep -niE 'cloud|fallback|route|routing|threshold|local|provider|switch|offload' config/prompts/answer-v1.txt && exit 1 || true
```

Ожидаемо: 20 запросов, категории `5/4/4/4/3`, 4 private (`q06–q09`), 16
non-private; prompt не содержит routing-терминов; хеши совпадают с
`docs/day30-hybrid-contract.md` §«Машиночитаемые источники истины».

## Правило в коде, не в prompt

`required_terms`, `expected_hybrid_route`, `expected_reason`, порог и privacy-
правила — серверные метаданные. Их нельзя подставлять в prompt, отдавать в
`/api/requests` или клиентский bundle. `/api/requests` возвращает только
`id/category/label`.

## Post-run amendment v1.1

Live-результаты t3 и трактовка q20/baseline/ablation зафиксированы в
[`docs/day30-hybrid-contract-v1.1.md`](../docs/day30-hybrid-contract-v1.1.md). Файлы в этом
каталоге остаются замороженными v1 и не менялись; v1.1 уточняет только
интерпретацию уже сохранённых измерений.
