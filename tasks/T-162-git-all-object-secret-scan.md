# T-162 — All-object secret scan перед Git maintenance

Статус: in_progress
Источник: SEC-03.

## Зона файлов

- `scripts/scan-git-objects.ps1`
- `scripts/invoke-git-maintenance.ps1`
- `scripts/quality-gate.ps1`
- `scripts/github/configure-local.ps1`
- `.githooks/pre-auto-gc`
- `tests/git-object-secret-scan-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `docs/github-workflow.md`
- `docs/handoff.md`
- `rules/modules/05-security.md`
- `rules/policy-lock.json`
- `tasks/T-162-git-all-object-secret-scan.md`

## Приёмка

- Scanner перечисляет все объекты через `git --no-replace-objects cat-file --batch-all-objects` и проверяет OID, тип и размер.
- Raw payload каждого объекта экспортируется binary-exact в уникальный временный каталог вне worktree и связывается с inventoried OID хешем `<type> <size>\0<payload>`; все объекты объединяются в один NUL-to-LF scan-stream с OID/type/size-заголовками, длина stream проверяется, а Gitleaks не может пропустить отдельный объект как распознанный archive/application file.
- Бинарник Gitleaks проверяется по pinned archive и SHA-256; внешний config и `.gitleaksignore` не наследуются, `gitleaks:allow` не подавляет находки, timeout 600 секунд и валидный JSON report обязательны. Общий deadline покрывает все Git subprocesses и batch reads; при timeout Git process завершается принудительно, а cleanup удаляет raw payloads. `--max-target-megabytes` рассчитывается в десятичных мегабайтах не ниже фактической длины stream. Отсутствующий, пустой, `null` или несовместимый с exit code report блокирует maintenance.
- Ошибки инвентаризации, чтения, размера, экспорта или Gitleaks закрывают maintenance fail-closed; ошибки cleanup не скрывают основную ошибку.
- Dangling/unreachable/reflog-only/index-only/stale-ref объекты не считаются повреждением, но входят в scan.
- Scanner выдаёт JSON attestation с counts и результатом без секретов и абсолютных рабочих путей.
- `pre-auto-gc` имеет index mode `100755`, сначала проверяет Git hook context и отклоняет object-store overrides, допускает автоматический GC только при отсутствующем или каноническом `gc.pruneExpire=2.weeks.ago`, реально dispatch-исполняется через `git gc --auto` и блокирует автоматический GC при находках или ошибках scan; регрессия проверяет сообщение hook и отсутствие нового pack, поскольку Git может вернуть exit 0 после abort hook.
- Явный `gc/prune/repack/maintenance/reflog-expire` выполняется только через scan-before-maintenance wrapper; произвольные Git-команды wrapper не принимает. Wrapper отклоняет explicit object-store overrides, принудительно задаёт `gc.pruneExpire=2.weeks.ago`, а `prune` дополнительно использует явный `--expire=2.weeks.ago`; `reflog-expire` использует `--all`; ошибки восстановления environment агрегируются с основной ошибкой, параллельный explicit maintenance запрещён.
- `configure-local.ps1` отключает implicit auto-maintenance, закрепляет `gc.pruneExpire=2.weeks.ago` и проверяет наличие `pre-auto-gc`.
- Quality gate запускает all-object scan и его регрессии на точной текущей ревизии.
- Регрессии покрывают dangling blob/tree/commit/annotated tag, binary ZIP filename, reflog-only/index-only/stale-ref, secret-free pass, malformed object fail-closed, suppression/config/tool verification, OID-hash binding, report validation и exit/report inconsistency, ordering before prune, hostile prune config, object-store override, реальный hook dispatch, проекцию выше границы binary/decimal megabyte, общий Git I/O timeout с cleanup и фактическое истечение старых reflog entries через `--all`.
- Документация, security rules, policy-lock и handoff отражают новый контракт; формат знаний и пользовательские данные не меняются.
