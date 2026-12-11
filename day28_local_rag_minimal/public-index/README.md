# Публичный индекс учебного проекта

Отдельный Day 21-style корпус для Day 28 minimal. Источник — только README
учебного проекта `AI Advent Challenge`; рабочий корпус, `day21_document_indexing/data`
и приватные индексы сюда не входят.

## Состав

- 12 публичных README (корень курса + Day 01, 02, 08, 09, 21, 22, 24, 25, 27, 28, 28 minimal);
- 101 945 символов, 56.64 стр. экв.;
- S1 structure-aware: **139** чанков;
- S2 fixed-size: **135** чанков;
- bge-m3 quantized ONNX, dim 1024, L2, maxTokens 512, batch 8;
- 10 control + 5 trap в `datasets/`, gold-чанки проверяются скриптом.

`data/` и `corpus-public/` — generated, git-ignored. В Git попадают только
конфиги, датасеты, этот README и `build.sh`.

## Сборка

Нужны JDK 21, Maven, Day 21 checkout и bge-m3:

```bash
cd day28_local_rag_minimal/public-index
EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3" ./build.sh
```

`build.sh` вызывает Day 21 CLI: ingest → S1/S2 → validate → два Lucene-индекса
→ export → verify. Ничего приватного не читает.

## Запуск приложения

`scripts/dev.sh` по умолчанию использует именно этот индекс и эти датасеты:

```bash
./scripts/dev.sh
```

Проверка:

```bash
npm run check:datasets
npm run check:indexes
```
