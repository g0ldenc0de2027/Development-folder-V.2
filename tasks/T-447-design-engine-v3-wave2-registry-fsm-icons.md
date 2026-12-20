# T-447 — DF Design Engine v3.0 Wave 2: Code-Ownership Registry (28 Templates + `df design add`), 14 FSMs & `df-stroke-24` Icons

Статус: merged

## Зона файлов

- `tasks/T-447-design-engine-v3-wave2-registry-fsm-icons.md`
- `tasks/INDEX.md`
- `spec/design-system.md`
- `contracts/design.registry.v1.schema.json`
- `control-center/design-system/fsm.mjs`
- `control-center/design-system/icons.mjs`
- `control-center/design-system/registry.json`
- `control-center/design-system/registry-templates.mjs`
- `control-center/test/design-system.test.mjs`
- `scripts/lib/DesignEngine.psm1`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/DfMcpToolCall.ps1`
- `scripts/lib/ProjectFactoryTemplates.ps1`
- `config/studio-registry.json`
- `config/capability-map.json`
- `docs/skills/df-design-craft/SKILL.md`
- `tests/df-design-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-registry-checks.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/project-viewer-regressions.ps1`

## Приёмка

- В `control-center/design-system/fsm.mjs` реализованы все 14 доступных RTL-aware конечных автоматов (`FSM_REGISTRY`: `dialog`, `tabs`, `combobox`, `toast`, `splitter`, `button`, `input`, `table`, `stream`, `approval`, `menu`, `accordion`, `tooltip`, `drawer`).
- Создана zero-dep векторная библиотека `df-stroke-24` (`icons.mjs`): 67 SVG-иконок (`viewBox="0 0 24 24"`, `stroke="currentColor"`, без `<script>`/`on*`/raw hex, метаданные `mirrorRtl` для Правила 15, спрайт-экспорт и авто-подключение `assets/icons/df-core-icons.svg` в `df new`).
- Схема `design.registry.v1.schema.json` и `registry.json` (`v3.0.0`) расширены до 28 компонентов (24 примитива + 4 композиционных particles: `filter-bar`, `drawer-sheet`, `settings-panel`, `auth-gate`); создан `registry-templates.mjs` с копируемыми шаблонами (0 блокеров Anti-Slop для каждого из 28 компонентов) и атомарным безопасным установщиком (`--dry-run`, защита существующих файлов, `--force`, запрет path traversal и symlink).
- Добавлены CLI-команды `df design component` и `df design add` (утверждено владельцем) и read-only MCP-инструмент `design_registry_get` (`40 -> 41`); обновлены `studio-registry.json` и `catalogSha256` в `capability-map.json`.
- Подтверждено локально и в CI: `control-center` `ds:check`/`build`/`npm test`, `df-design`, `df-mcp` (41 инструмент + живые вызовы 7 `design_*`), `df-factory`, `df-cli`, `df-registry`, `df-workflow`, `df-architecture`, `project-viewer` и `quality-gate` PASS.
