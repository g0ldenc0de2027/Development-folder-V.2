# T-455 — Design System Linter: кнопка «Авто-исправить (--fix)» и 8-осевая рубрика 0..4

Статус: in_progress

## Зона файлов

- `tasks/T-455-ds-linter-autofix-rubric.md`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/views/design-system-view.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/styles.css`
- `control-center/test/design-system.test.mjs`

## Приёмка

- MCP-инструмент `app_design_system_action` поддерживает read-only действие `fix_snippet` (in-memory `applySafeCodemods` + повторный `lintSource` + `computeIndependentRubric`) и возвращает 8-осевую рубрику `0..4` как в `lint_snippet`, так и в `fix_snippet`.
- `fix_snippet` добавлен в `READ_ONLY_SUBACTIONS` в `control-center/src/server/mcp-server.mjs`.
- Во вкладке «Анти-слоп Линтер» добавлена кнопка «Авто-исправить (--fix)» (`data-action="ds-fix-lint"`), блок сводки применённых правил и сетка 8-осевой рубрики `0..4` (с `<progress max="4">`, RU-подписями и нулём inline `style=`).
- `AT-DS-08` (`selfLint` и `dsCssLint` = `PREMIUM 10/10`, 0 находок) и `AT-DS-11` проходят с запасом.
