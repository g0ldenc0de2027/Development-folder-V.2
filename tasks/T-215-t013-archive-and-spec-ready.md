# T-215 — Синтез/архивация `T-013` и перевод базовой спецификации в `READY`

Статус: done

## Зона файлов

- `knowledge/records/agent-orchestration-archive.md`
- `knowledge/catalog.json`
- `spec/ТЗ.md`
- `spec/portfolio-kb-agent-workflow.md`
- `spec/СОСТОЯНИЕ.md`
- `docs/roadmap.md`
- `tasks/T-215-t013-archive-and-spec-ready.md`

## Приёмка

- Исследование и спецификация из экспериментальной ветки `T-013` синтезированы в каноническую запись `knowledge/records/agent-orchestration-archive.md` (`accepted`, Schema 1 в `knowledge/catalog.json`, `24` записи) без абсолютных путей хоста и email.
- `spec/ТЗ.md`, `spec/portfolio-kb-agent-workflow.md`, `spec/СОСТОЯНИЕ.md` и `docs/roadmap.md` обновлены до `READY` для ядра Personal Software Studio V3 и Dual-KB 2.0 с честным сохранением отложенного контура `v2.0` как `DRAFT / NOT READY` и без изменения защищённых исторических заметок в `docs/roadmap.md`.
- Проверки `scripts/kb.ps1 check`, `tests/quality-gate-regressions.ps1`, `tests/kb-regressions.ps1`, `tests/kb2-regressions.ps1`, `tests/df-docs-and-gc-regressions.ps1` и `df gate -Quick` проходят после изменений.
- После слияния PR `T-215` экспериментальный worktree `.worktrees/T-013` и ветка `task/T-013-agent-orchestration-research` безопасно удаляются, что подтверждается `df task audit` (`WORKTREE-AUDIT=PASS`).
