# T-250 — Оптимизация union-ранжирования БЗ 2.0, запрет retain_cron и верифицированный Restore Drill Control Plane (DF-28, KB2-RETAIN-CRON, DF-31)

Статус: in_progress

## Зона файлов

- `scripts/lib/KbIndex.psm1`
- `scripts/lib/KbIngest.psm1`
- `scripts/kb.ps1`
- `scripts/lib/StudioBackup.psm1`
- `tests/kb2-regressions.ps1`
- `tests/df-ingest-checks.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/kb-regressions.ps1`
- `tasks/T-250-kb2-perf-retain-cron-and-backup-drill.md`

## Приёмка

- DF-28: В KbIndex.psm1 оптимизировано чтение/SQL-поиск (single-snapshot батчинг вместо лишних повторных чтений), а темпоральный/сущностный буст объединяет кандидатов через union top-K (FTS5 BM25 + temporal recent + graph/entity hits) вместо пересортировки узкого BM25 среза; результат детерминирован и соблюдает все существующие ACL/budget-ограничения.
- KB2-RETAIN-CRON: В KbIngest.psm1 и KbIndex.psm1 добавлен детерминированный отказ при попытке фонового авто-удержания cron-задачей (retain_cron=true / CallerRole='role:cron' отклоняется fail-closed с кодом KB_INGEST_CRON_FORBIDDEN / KB_RETAIN_CRON_FORBIDDEN).
- DF-31: В StudioBackup.psm1 реализована функция Test-DfBackupRestoreDrill (экспортируется модулем): создаёт/проверяет архив во временном staging вне репо, проверяет SHA-256 + чистую распаковку и целостность восстановленной локальной БЗ (`scripts/kb.ps1 check`), измеряет и возвращает rpoTargetOk, rtoMs, restoredFileCount, integrity='pass', не модифицируя живой ProjectRoot.
- TDD: Расширены tests/kb2-regressions.ps1 (union recall свежих заметок вне топ-BM25 + latency check), tests/df-ingest-checks.ps1 (блокировка retain_cron/cron), tests/df-backup-regressions.ps1 (end-to-end restore drill + tamper fail), tests/kb-regressions.ps1 без слома старых проверок. Карточка tasks/T-250-kb2-perf-retain-cron-and-backup-drill.md без путей хоста.

## Эксплуатация

- Recall использует до 100 кандидатов от каждого канала. Текстовые кандидаты проходят существующие ACL и фильтры времени и статуса. Источники связей проходят ACL и проверку активности записей, сущностей и связей. Равные оценки разрешаются по ID. Проверка задержки использует уже построенный индекс на 200 синтетических записях и потолок 5 секунд.
- Модульные команды ingest, capture, accept и promote проверяют признаки фонового удержания до чтения входных данных и записи. Accept также отклоняет признак удержания из сохранённого черновика.
- `Test-DfBackupRestoreDrill -ProjectRoot $project -TempRoot $temp` создаёт резервную копию в одноразовом staging вне репозитория. `-ArchivePath` позволяет проверить готовый ZIP с его SHA-256 sidecar. Учение запускает `scripts/kb.ps1 check -AllowSchema2` для извлечённого корпуса. Проверка поддерживает схемы 1 и 2.
- `rpoTargetOk` сравнивает SHA-256 восстановленного каталога с SHA-256 исходного каталога на старте учения. `rtoMs` измеряет время с момента доступности архива до завершения проверки восстановленной БЗ. `restoredFileCount` считает проверенные файлы из манифеста.

## TaskPacket

- req_id: DF-28, KB2-RETAIN-CRON, DF-31
- risk_profile: Full
- max_steps: 40
- max_retries: 2
- max_rework: 2
- wall_clock_min: 45
- autonomy_level: A2
- egress_mode: DENY
