# T-312 — Sync canonical RULES 0.6.0 (UI/UX/i18n) from Shared KB

Статус: done

## Зона файлов

- `README.md`
- `docs/handoff.md`
- `docs/rules-coverage.md`
- `rules/RULES.md`
- `rules/modules/06-ui-i18n-help.md`
- `rules/policy-lock.json`
- `spec/СОСТОЯНИЕ.md`
- `tasks/INDEX.md`
- `tasks/T-312-sync-rules-060-ui-ux-canon.md`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- Синхронно перенесён канон `RULES 0.6.0` (Правило 7: IA/`Design Brief`, Anti-AI-Slop, `identityMode` + `paletteMode`, OKLCH/DTCG 3-уровневые токены, WCAG 2.2 AA + APCA, CLI `NO_COLOR`; Правило 15: логические свойства, fallback-стеки по письменностям, защита диакритики `ar`/`hi`/`bn`) и перевыпущен `rules/policy-lock.json` для всех 8 закреплённых файлов.
- Обновлены `docs/rules-coverage.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md`, `README.md` (счётчик общих записей БЗ `11` после принятия `ui-ux-modern-craft-canon`) и `tests/df-docs-and-gc-regressions.ps1`.
- Проверены `scripts/kb.ps1 check` (`integrity: pass`, `rulesFiles: 8`), `scripts/kb.ps1 doctor` (`sharedStatus: current`, `policyDrift: false`), `tests/kb-regressions.ps1`, `tests/df-docs-and-gc-regressions.ps1` и полный `scripts/quality-gate.ps1`.
