# T-182 — Parallelize secret-scan regressions, add df task gc merged-worktree cleanup, and sync V3 release docs

Статус: done

## Зона файлов

- `scripts/quality-gate.ps1`
- `scripts/df.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `spec/СОСТОЯНИЕ.md`
- `docs/roadmap.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `tasks/T-182-premium-v3-speed-gc-and-release-docs.md`

## Приёмка

- В `scripts/quality-gate.ps1` получение `actionlint`/`gitleaks` выполняется до пула воркеров, а `tests/git-object-secret-scan-regressions.ps1` перенесён первым в параллельный пул из 28 наборов (`Invoke-RegressionSuitePool`) с обновлённым SHA-256 эталоном в `tests/quality-gate-regressions.ps1`.
- В `scripts/df.ps1` команда `df task gc` поддерживает `-IncludeMergedWorktrees` и определение squash-merge через `git cherry` с fail-closed защитой текущего worktree, нечистых worktrees (`skippedDirtyWorktree`), неслитых веток и `T-013`/карантина; регрессии добавлены в `tests/df-docs-and-gc-regressions.ps1`.
- Документация релиза V3 (`spec/СОСТОЯНИЕ.md`, `docs/roadmap.md`, `docs/studio-v3-guide.ru.md`, `docs/studio-v3-guide.en.md`) синхронизирована с актуальным составом `15` команд CLI, принятым каноном БЗ (`23` записи) и полным параллельным `quality-gate` без нарушения исторических инвариантов.
- `tests/quality-gate-regressions.ps1`, `tests/df-docs-and-gc-regressions.ps1`, `tests/df-cli-regressions.ps1` и полный `scripts/quality-gate.ps1` проходят с кодом `0`.
