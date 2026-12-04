# T-209: Федеративный поиск по общей БЗ и `df kb promote`

Задача: T-209
Статус: done
Ветка: task/T-209-federated-kb-and-promote
Владелец: owner
Исполнитель: Antigravity

## Цель
Реализовать безопасный федеративный поиск по локальной проектной и общей портфельной БЗ (`Resolve-KbSharedRoot`, `Search-KbFederated`, `df kb recall -IncludeShared`, опция `includeShared` в MCP `kb_recall`), а также контролируемое предложение переноса принятых записей в inbox общей БЗ (`Invoke-KbPromoteProposal`, `df kb promote`).

## Зона файлов
- `tasks/T-209-federated-kb-and-promote.md`
- `scripts/lib/KbIndex.psm1`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/kb2-regressions.ps1`
- `tests/df-mcp-regressions.ps1`

## Приёмка
- `Resolve-KbSharedRoot` реализует приоритет `ETALON_KNOWLEDGE_BASE` > `.etalon.json` (включая admin root), с fail-closed отказом `KB_SHARED_UNAVAILABLE` при недоступном/некорректном пути.
- `Search-KbFederated` и `df kb recall -IncludeShared` объединяют локальные и портфельные совпадения (маркировка `origin: local|shared`, `collectionId`), сохраняют ACL-изоляцию на Schema 2 и целостность Schema 1, не засоряя каталог общей БЗ индексными файлами, и соблюдают жёсткий потолок `MaxOutputBytes`.
- `Invoke-KbPromoteProposal` и `df kb promote` проверяют статус `accepted`, целостность SHA-256 и отсутствие секретов, атомарно создавая Schema-2 предложение в `data/knowledge/inbox/` общей БЗ без прямого изменения общего `catalog.json`.
- Проверена живая федерация локальной БЗ V2 с общей БЗ `Knowledge_Base` (Schema 1, `5` записей).
- Регрессии `tests/kb2-regressions.ps1`, `tests/df-mcp-regressions.ps1`, `tests/df-cli-regressions.ps1` и `df gate -Quick` проходят.
