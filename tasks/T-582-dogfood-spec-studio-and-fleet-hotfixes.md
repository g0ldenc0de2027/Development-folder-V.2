# T-582 — Dogfooding Remediation: Spec Studio RadarScout Bridge, B01–B12 Honesty, UI Import & Ported Fleet Hotfixes

- **Статус**: done
- **Ветка**: `task/T-582-dogfood-spec-studio-and-fleet-hotfixes`
- **Цель**: Закрыть все подтверждённые P0/P1/P2 дефекты сквозного dogfooding-пилота (`RadarScout Pro → import_radarscout_blueprint → SPEC.md + Gherkin + B01–B12 → G4`) и перенести в репозиторий 2 сохранённых плагинных хотфикса мульти-ИИ флота (`scripts/fleet-run.mjs`, `src/core/improvement-inspector-runner.mjs`).

## Зона файлов

- `control-center/capabilities.json`
- `control-center/scripts/fleet-run.mjs`
- `control-center/src/core/improvement-inspector-runner.mjs`
- `control-center/src/core/spec-studio-engine.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/spec-studio.mjs`
- `control-center/src/ui/views/spec-studio-view.mjs`
- `control-center/test/improvement-journal.test.mjs`
- `control-center/test/spec-studio.test.mjs`
- `scripts/verify-no-shelfware.mjs`
- `tasks/INDEX.md`
- `tasks/T-582-dogfood-spec-studio-and-fleet-hotfixes.md`

## Что исправлено

- **Spec Studio Bridge & Contract (`IMP-0194`)**: fail-closed `cleanBlueprintField` против `[object Object]` на `assembleBlueprintPack`; мультиформатный адаптер `normalizeRadarScoutBlueprint` (`df.radarscout-blueprint.v1`, `opportunity-card`, `provenance.blueprint`).
- **Self-Consistent Linter & Risk Profile**: теги `@positive`/`@negative` в `gherkinStubs` (устранён провал `SL-NEG-001`), исключение `Out-of-Scope` из `evaluateRiskProfile`, пересчёт профиля по полному `SPEC.md`.
- **Honest B01–B12 & Traceability**: удаление шаблонного каркаса `renderSpecMarkdownDraft` перед `evaluateTrapCoverageB01B12` (`Minimal Empty Idea`: `7/12` → `0/12`); Unicode-границы слов и пропуск H1 в `detectDynamicBoundaries`; реальная проверка тегов в `buildTraceabilityRows`; `trapCoverage` в `get_state`.
- **MCP & UI**: режим `persist: true` (`authenticated-write`), read-only model-callable инструмент `df_import_radarscout_blueprint` (`modelOnlyTools`), UI-панель импорта RadarScout JSON и цветовые статусы B01–B12 в `spec-studio-view.mjs` (`PREMIUM 10/10`, 0 inline `style=`).
- **Ported Live-Plugin Fleet Hotfixes**: перенесены `control-center/scripts/fleet-run.mjs` и усиления `control-center/src/core/improvement-inspector-runner.mjs` (`safeWorkBuddyModel` → строго `hy4.1-flash`, `mimo --pure`, `dsh -` с `stdin`, `qodercli --strict-mcp-config`, `cleanupMimoResidue`).

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit`
- `npm --prefix control-center run build`
- `npm --prefix control-center test`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-guard-reachability.mjs`
- `node scripts/verify-no-shelfware.mjs`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
- `pwsh -NoLogo -NoProfile -File scripts/verify-task-scope.ps1 -TaskId T-582`
