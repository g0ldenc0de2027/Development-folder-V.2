# T-239 — Add df doctor FAQ to local-knowledge.md and sync Dual-KB 2.0 CLI details

Статус: done
RiskProfile: Lite

## Зона файлов

- `tasks/T-239-doctor-faq-and-kb-doc-sync.md`
- `tasks/INDEX.md`
- `docs/local-knowledge.md`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- В `docs/local-knowledge.md` исправлены фактические расхождения Dual-KB 2.0 (`.index/kb.sqlite` вместо `.index/kb2.sqlite`, `-Audience` вместо `-TargetAudience`) и добавлен раздел FAQ по типовым кодам диагностики `df doctor` (`DF_ADMIN_ROOT_NOT_WORKTREE`, `DF_DOCTOR_FAILED`, `DF_ADMIN_ROOT_REQUIRED`, `KB_SHARED_UNAVAILABLE`, `kbReleaseReady`).
- В `tests/df-docs-and-gc-regressions.ps1` добавлена регрессионная проверка `docs/local-knowledge.md` (LF UTF-8 no-BOM, отсутствие путей хоста/личных email, наличие FAQ-кодов и `.index/kb.sqlite`, валидная ссылка на `studio-v3-guide.ru.md`).
- Обновлён `tasks/INDEX.md`, пройдены `df gate -Quick`, `df gate -Oracle`, `df gate -AgenticSbom`, `df pr safeguards` и `pass^3` на `tests/df-docs-and-gc-regressions.ps1`.
