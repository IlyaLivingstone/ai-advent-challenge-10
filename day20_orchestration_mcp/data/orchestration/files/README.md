# Рабочий каталог filesystem MCP (Day 20)

Этот каталог — **единственный разрешённый корень** стороннего
`@modelcontextprotocol/server-filesystem`, который модуль `day20_orchestration_mcp`
запускает как дочерний процесс по stdio. Сервер получает путь к каталогу одним
аргументом командной строки и отказывает в доступе ко всему, что находится за его
пределами (`Access denied - path outside allowed directories`).

Что здесь лежит:

| Путь | Назначение |
|---|---|
| `workspace-report.json` | отчёт длинного сценария `POST /api/orchestration/scenario` (создаётся/перезаписывается приложением) |
| `projects/*.md` | справочные markdown-карточки проектов для демонстрации `list_directory`, `read_text_file` и `search_files` |
| `README.md` | этот файл (заодно keep-файл, чтобы каталог существовал в git) |

Важно: markdown-карточки **не являются source of truth** для MCP-сервера
`projects`. Данные `projects` и `crm` детерминированно заданы в Java-сервисах
`ProjectService` и `CrmService` и читаются через собственные Streamable HTTP
MCP-серверы. Файлы в этом каталоге нужны только для того, чтобы у стороннего
filesystem-сервера был осмысленный контент для чтения и поиска: сценарий пишет
и читает отчёт именно здесь.

Проверить каталог глазами MCP-клиента:

```bash
day20_orchestration_mcp/scripts/check-filesystem.sh
```

Скрипт запускает настоящий `npx @modelcontextprotocol/server-filesystem`,
выполняет `initialize` → `tools/list` → `list_allowed_directories` →
`write_file` → `read_file` и проверяет, что путь вне корня отклоняется.
