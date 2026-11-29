# T-140 — Диагностика подключения общей БЗ из worktree

Статус: in_progress. Исполнитель: HungerG.
Основание: BUG-09 сверки аудита Gemini 4 Neon от 2026-11-28 и технического аудита 2026-11-29.

## Зона файлов

- `scripts/kb.ps1`
- `scripts/lib/GitIdentity.psm1`
- `tests/kb-regressions.ps1`
- `docs/local-knowledge.md`
- `tasks/T-140-kb-worktree-discovery-docs.md`

## Приёмка

- Руководство объясняет приоритет environment, локального маркера и маркера Git common directory в linked worktree.
- Doctor получает Git common directory только через экспортированный `Get-GitRepositoryCommonRoot`, использующий проверенный worktree context; слепой upward search не выполняется.
- Перед чтением common marker проверяются объём, отсутствие reparse-точек и hard links, а также структура HEAD/config/objects/refs.
- Повреждённый или reparse Git context отклоняется с `KB_GIT_CONTEXT_INVALID` без fallback; reparse/hard-link marker сохраняет KB-код файлового инварианта.
- Регрессии покрывают абсолютный и относительный pointer, приоритет environment/local marker, фиктивный Git root, malformed/reparse pointer и reparse `.git`, oversized/hard-link common marker, dangling local/common marker и local `null` без fallback; общий набор содержит не менее 85 PASS.
- Описаны состояния not_configured, KB_SHARED_UNAVAILABLE и available_not_validated; доступность не выдается за проверку совместимости.
