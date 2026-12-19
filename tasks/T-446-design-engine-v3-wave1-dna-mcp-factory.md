# T-446 — DF Design Engine v3.0 Wave 1: DNA->Tokens Compiler, Portfolio Registry, df-studio MCP Tools, KB Canon, Skill & Factory Upgrade

Статус: merged

## Зона файлов

- `tasks/T-446-design-engine-v3-wave1-dna-mcp-factory.md`
- `tasks/INDEX.md`
- `spec/design-system.md`
- `control-center/design-system/generate.mjs`
- `control-center/design-system/dna-compiler.mjs`
- `control-center/design-system/portfolio-registry.mjs`
- `control-center/design-system/synthesizer.mjs`
- `control-center/design-system/uispec-validator.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/test/design-system.test.mjs`
- `scripts/lib/DesignEngine.psm1`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/DfMcpToolCall.ps1`
- `scripts/lib/ProjectFactoryTemplates.ps1`
- `scripts/lib/ProjectFactory.psm1`
- `config/studio-registry.json`
- `config/capability-map.json`
- `knowledge/records/ui-ux-modern-craft-canon.md`
- `knowledge/catalog.json`
- `docs/skills/df-design-craft/SKILL.md`
- `tests/df-design-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-registry-checks.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/project-viewer-regressions.ps1`

## Приёмка

- Сохранено детальное ТЗ и архитектура DF Design Engine v3.0 в `7. ДИЗАЙН - СИСТЕМА` (`2026-12-19_Antigravity_Gemini-4-Neon-High_ТЗ-и-Архитектура-v3.0_DF-Design-Engine-Premium-UI-UX.md`).
- Реализован `dna-compiler.mjs` (`compileDnaToTokenDoc`, `compileDnaBundle`, `--stdin`, `--archetype`, `--json-files`, атомарная запись без symlink) поверх чистого in-memory `buildTokensFromDoc` в `generate.mjs`; все 8 архетипов проходят T0 WCAG 2.2 AA (без округления) + APCA `Lc`.
- Реализован персистентный `portfolio-registry.mjs` (`data/design-portfolio-fingerprints.json`), подключённый в `synthesizer.mjs` и `modules/design-system.mjs`.
- Опубликованы 6 `local-only` MCP-инструментов в `df-studio` (`34 -> 40`): `design_synthesize`, `design_compile_tokens_preview`, `design_catalog_search`, `design_registry_list`, `design_validate_uispec`, `design_audit`; обновлены `studio-registry.json` и `catalogSha256` в `capability-map.json`.
- Добавлена каноническая запись БЗ `ui-ux-modern-craft-canon` (`knowledge/catalog.json`: 32 записи, `kb.ps1 check -AllowSchema2` PASS) и агентский skill `docs/skills/df-design-craft/SKILL.md`.
- Усилен `df new` (`ProjectFactoryTemplates.ps1` / `ProjectFactory.psm1`): in-memory компиляция токенов (безопасно для `-DryRun`), `components.json`, `src/design-shell.ts`, `lib/theme/df_tokens.g.dart` и шаг `Design System Artifacts Check` в CI.
- Подтверждено локально и в CI: `control-center` `ds:check`/`build`/`npm test`, `kb.ps1 check -AllowSchema2`, `df-design`, `df-mcp`, `df-factory`, `df-cli`, `df-registry`, `df-workflow`, `df-architecture`, `df-readiness` и `quality-gate` PASS.
