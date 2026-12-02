# T-178 — V3 Phase 6: Fail-closed push-size guard and df profile vault

Статус: in_progress

## Зона файлов

- `tasks/T-178-v3-push-size-and-client-profiles.md`
- `scripts/verify-push-size.ps1`
- `.githooks/pre-push`
- `scripts/lib/StudioProfile.psm1`
- `scripts/df.ps1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `tests/push-size-regressions.ps1`
- `tests/df-profile-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-cli-regressions.ps1`

## Приёмка

- Реализован `scripts/verify-push-size.ps1` и подключён в `.githooks/pre-push` и `df gate -PushSize`: fail-closed блокировка одиночных blob > 10 MiB (`PUSH_SIZE_BLOB_TOO_LARGE`), суммарного объёма outgoing blobs > 40 MiB (`PUSH_SIZE_TOTAL_TOO_LARGE`) и запрещённых артефактов (`.sqlite*`, `.dump`, `.pem`, `.key`, `.p12`, `.pfx`, `.zip`, `.7z`, `.tar`, `.gz` -> `PUSH_ARTIFACT_FORBIDDEN`).
- Реализован модуль `scripts/lib/StudioProfile.psm1` (`Get-DfStudioProfiles`, `Add-DfStudioProfile`, `Remove-DfStudioProfile`, `Invoke-DfProfileApply`) и команда `df profile list|add|show|apply|remove`: хранилище профилей клиентов/NDA, запрет сырых приватных ключей в `signingKeyRef`, атомарная запись и локальная настройка Git + `.etalon.json`.
- Обновлены двуязычные руководства `docs/studio-v3-guide.ru.md` и `docs/studio-v3-guide.en.md` для всех 15 команд `df`.
- Профильные и смежные регрессии (`push-size`, `df-profile`, `df-docs-and-gc`, `df-cli`, `git-identity`, `task-worktree`, `quality-gate`) проходят с кодом `0`.
