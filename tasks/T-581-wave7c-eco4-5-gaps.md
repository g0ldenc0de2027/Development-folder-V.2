# T-581 — Wave 7C: Close ECO-4 & ECO-5 gaps (Design Studio i18n/RTL & L0..L3, Spec Studio B01–B12 + RadarScout Bridge, ALP-LUT & Release Passport IMP-0163)

- **Статус**: done
- **Ветка**: `task/T-581-wave7c-eco4-5-gaps`
- **Цель**: Закрыть подтверждённые живые пробелы Волны 7C поверх `main @ ca33598` без дублирования уже смердженных контуров (`T-570..T-573`, `Spec Studio`, `Studio Desk`, `Audit & Bug Ledger`, `df orch`).

## Зона файлов

- `config/pure-l1a-manifest.json`
- `contracts/alp-lut.client.v1.schema.json`
- `contracts/release-passport.v1.schema.json`
- `control-center/capabilities.json`
- `control-center/design-system/cdp-visual-gate.mjs`
- `control-center/design-system/visual-gate-v2-logic.mjs`
- `control-center/src/core/alp-lut-release-passport.mjs`
- `control-center/src/core/spec-studio-engine.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/modules/spec-studio.mjs`
- `control-center/test/alp-lut-release-passport.test.mjs`
- `control-center/test/design-studio-v3-wave2.test.mjs`
- `control-center/test/spec-studio.test.mjs`
- `tasks/T-581-wave7c-eco4-5-gaps.md`
- `tasks/INDEX.md`

## Внешние контуры (вне этого репозитория)

- `0. OBSIDIAN` (`ECO-5A`): промоут `notes/40-proposals/zero-escape-v4-and-unified-memory-architecture.md` → `knowledge/records/zero-escape-v4-and-unified-memory-architecture.md` (`catalog.json` `63 → 64`), пересборка `kb-lite.py build` и прогон регрессий `kb-lite-regressions.py` + `kb-mcp-regressions.py`.
- `6. ОБЩЕЕ ДЛЯ ВСЕХ ПРОЕКТОВ\3. ВТОРАЯ ПАМЯТЬ для AI` (`ECO-5B`): строго read-only аудит `legacy_mine_audit.py verify-coverage` без архивации, удаления или модификации файлов.

## Проверка

- `node --test control-center/test/design-studio-v3-wave2.test.mjs control-center/test/spec-studio.test.mjs control-center/test/contract-schema-parity.test.mjs control-center/test/alp-lut-release-passport.test.mjs`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-guard-reachability.mjs`
- `node scripts/verify-no-shelfware.mjs`
- `node scripts/verify-test-oracles.mjs --mode block`
- `pwsh -NoLogo -NoProfile -File scripts/verify-task-scope.ps1`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
- `pwsh -NoLogo -NoProfile -File tests/df-architecture-checks.ps1`
- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit`
