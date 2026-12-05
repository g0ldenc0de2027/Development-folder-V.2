# T-243 — Разделить семантику DepsAudit/SBOM и внедрить SPDX License Guard (DF-13, DF-14, V3-02)

Статус: in_progress

## Зона файлов

- `scripts/lib/DepsAudit.psm1`
- `tests/df-deps-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tasks/T-243-deps-audit-sbom-and-spdx-guard.md`

## Приёмка

- DF-13: Отчёт аудита зависимостей в DepsAudit.psm1 явно разделяет 3 измерения: policy, resolution и vulnerabilities (с полями source, dbVersion, snapshotAt, status).
- DF-13: При нуле обнаруженных применимых профилей стека или отсутствии базы CVE статус равен NOT_COVERED (запрещено возвращать pass/PASS).
- DF-14: Генерация SBOM разделена на режимы declarative-inventory и resolved-lock (из lock-файлов с транзитивными версиями и признаком полноты); ошибки разбора TS/JSON больше не замалчиваются.
- DF-14: Добавлен детерминированный TimestampUtc (и поддержка SOURCE_DATE_EPOCH) для побайтово воспроизводимого хеша SBOM.
- V3-02: Добавлен SPDX License Guard, блокирующий copyleft-лицензии (GPL-*, AGPL-*) для проприетарных профилей C2/C3 без явного allowlist-исключения.
- TDD: Расширен tests/df-deps-regressions.ps1 кейсами на 0 профилей -> NOT_COVERED, битый TS-манифест -> ошибка, детерминированный SHA-256 SBOM и блокировку AGPL-3.0-only на C2.

## TaskPacket

- req_id: DF-13, DF-14, V3-02
- risk_profile: Standard
- max_steps: 40
- max_retries: 2
- max_rework: 2
- wall_clock_min: 45
- autonomy_level: A2
- egress_mode: DENY

## Контракт реализации

- Аудит разделяет policy, resolution и vulnerabilities. Без источника CVE общий результат равен NOT_COVERED при отсутствии ошибок. Обнаруженные ошибки сохраняют общий fail для существующей команды df deps audit и SARIF. Поля версии и времени снимка CVE остаются null.
- New-DfSbom принимает Mode со значениями declarative-inventory и resolved-lock. При полном охвате обнаруженных профилей поддерживаемыми lock-файлами выбирается resolved-lock. В остальных случаях по умолчанию сохраняется инвентаризация манифестов. В явном resolved-lock выводятся только записи из поддерживаемых lock-файлов и complete сообщает об охвате. Поддерживаются npm package-lock v2/v3 и записи пакетов Cargo.lock v3/v4. Полнота относится к локальному инвентарю. Проверка установки, актуальности реестра и уязвимостей требует отдельного источника данных.
- TimestampUtc нормализуется к UTC. Приоритет времени: TimestampUtc, существующий Timestamp, SOURCE_DATE_EPOCH в секундах Unix и текущее время. Режим и признак полноты записываются в JSON CycloneDX.
- В C2/C3 SPDX License Guard проверяет метаданные license в package.json и записях npm lock, включая транзитивные зависимости. Точное исключение задаётся массивом spdxLicenseAllowlist в .etalon.json, например ["AGPL-3.0-only"]. Обнаруженная запрещённая лицензия даёт FAIL в аудите и прерывает генерацию SBOM с DEPS_SPDX_COPYLEFT до записи артефакта. Без доступных сведений о лицензиях охват проверки равен NOT_COVERED.
- Существующий CLI может использовать SOURCE_DATE_EPOCH. Явные Mode и TimestampUtc доступны через модуль. Добавление флагов CLI и изменение логики doctor относятся к интеграции за пределами выделенной зоны.
