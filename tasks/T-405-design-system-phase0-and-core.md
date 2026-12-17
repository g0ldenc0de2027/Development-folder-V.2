# T-405 — DF Design Engine v2.0 (Phase 0 Spec/Contracts + Phase 0.5 Zero-Dep Core & Control Center Integration)

Статус: in_progress

## Зона файлов

- `tasks/T-405-design-system-phase0-and-core.md`
- `spec/design-system.md`
- `spec/СОСТОЯНИЕ.md`
- `config/capability-map.json`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `scripts/df.ps1`
- `scripts/quality-gate.ps1`
- `scripts/lib/DesignEngine.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-design-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `contracts/design.brief.v1.schema.json`
- `contracts/design.dna.v1.schema.json`
- `contracts/design.uispec.v1.schema.json`
- `contracts/design.tokens.dtcg.v2025.schema.json`
- `contracts/design.audit.v1.schema.json`
- `contracts/design.evidence.v1.schema.json`
- `contracts/design.registry.v1.schema.json`
- `control-center/package.json`
- `control-center/capabilities.json`
- `control-center/scripts/build-ui.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/design-system-view.mjs`
- `control-center/design-system/color-math.mjs`
- `control-center/design-system/contrast-solver.mjs`
- `control-center/design-system/targets.mjs`
- `control-center/design-system/archetypes.json`
- `control-center/design-system/synthesizer.mjs`
- `control-center/design-system/uispec-validator.mjs`
- `control-center/design-system/registry.json`
- `control-center/design-system/fsm.mjs`
- `control-center/design-system/tokens/df.tokens.json`
- `control-center/design-system/generate.mjs`
- `control-center/design-system/validate.mjs`
- `control-center/design-system/dist/df-tokens.css`
- `control-center/design-system/dist/tokens.catalog.json`
- `control-center/design-system/dist/tokens.listing.json`
- `control-center/design-system/dist/contrast-report.json`
- `control-center/design-system/dist/themes-18.json`
- `control-center/design-system/dist/tokens.manifest.json`
- `control-center/test/control-center.test.mjs`
- `control-center/test/cross-ide-handoff.test.mjs`
- `control-center/test/design-system.test.mjs`

## TaskPacket

- **req_id:** DS-001..DS-020
- **mode:** pair
- **denied_paths:** `.etalon.json`, `rules/policy-lock.json`
- **max_steps:** 80
- **max_retries:** 2
- **budget_usd:** 0.0
- **stop_conditions:** stop_on_retry_cap, stop_on_budget_exceeded

## Приёмка

- Зафиксированы все 3 решения владельца от `2026-12-17`:
  1. Параллельный старт Фазы 0 (спецификация и 7 JSON-схем) и Фазы 0.5 (лечение 7 багов прототипа `design-system/` + интеграция в `DF Control Center` в бюджете `<= 120 KiB raw / <= 50 KiB gzip`);
  2. Стек Трека B (`ts-web`): собственный `registry.json` + FSM-логика + CSS/Tailwind v4 `@theme` + нативные `<dialog>`/Popover API;
  3. Штатный визуальный редактор для `strict-local-only` NDA — локальный Penpot + MCP (Figma MCP — только для `public`/`private-cloud-ai-ok`).
- Созданы [spec/design-system.md](../spec/design-system.md) и 7 JSON Schema Draft 2020-12 контрактов в `contracts/design.*.json` (`additionalProperties: false`).
- Исправлены все 7 багов прототипа в `control-center/design-system/` (`df-tokens.css <= 22 KiB raw`, T0 без округления `2.999 != 3.0`, alpha-compositing, sRGB gamma в `oklchToSrgb`, APCA `Lc`, `tokens.listing.json`, атомарная запись `temp -> replace`, корректные exit codes `--json`/`--score` и запрет `--df-primitive-*` / `--df-p-*`).
- Подключены 5-плоскостная изоляция (`design-system-view.mjs` без доступа к `node:*`/хосту), MCP-инструмент `app_design_system_action` с границей «Не делает», Rollback Drill (`AC-13`, `designSystem.enabled: false`), бюджет дельты `control-center/dist/app.html` строго `<= 120 KiB raw` и `<= 50 KiB gzip` (baseline `origin/main` `8c8fe00`: `1 182 043 B raw` / `266 804 B gzip`).
- Статус допуска отражён в [spec/СОСТОЯНИЕ.md](../spec/СОСТОЯНИЕ.md); `node control-center/design-system/generate.mjs --check`, `npm run build`, `npm test` и `git diff --check` проходят без ошибок.
- **Примечание о публикации:** коммит и PR в `main` отложены до очистки пользователем/владельцем незакоммиченных изменений в `.worktrees/main`; `.worktrees/main` не затрагивался.
