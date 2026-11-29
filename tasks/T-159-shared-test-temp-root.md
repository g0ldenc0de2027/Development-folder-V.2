# T-159 — Общий проверяемый TempRoot для тестовых fixtures

Статус: in_progress. Исполнитель: HungerG.
Основание: GATE-02 технического аудита от 2026-11-29.

## Зона файлов

- `scripts/quality-gate.ps1`
- `tests/project-cbr-fx-regressions.ps1`
- `tests/project-merge-history-regressions.ps1`
- `tests/project-decision-journal-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/ide-cache-regressions.ps1`
- `tasks/T-159-shared-test-temp-root.md`

## Приёмка

- Три test harness принимают `-TempRoot`, проверяют его через `Assert-GitFixtureTempRoot` до записи и создают уникальный дочерний каталог через `New-GitFixtureTempDirectory`.
- Каждый harness удаляет только свой помеченный дочерний каталог через `Remove-GitFixtureTempDirectory` в `finally`; ошибка process cleanup не пропускает удаление fixture.
- `quality-gate.ps1` передаёт проверенный `$temporaryRoot` всем трём harness.
- IDE-cache fixture копирует три изменённых harness, свой source, production gate и его regression source, а также передаёт свой проверенный TempRoot всем трём вложенным gate-запускам.
- Регрессии отклоняют отсутствующий TempRoot, reparse/junction и TempRoot внутри Git repository до создания артефактов.
- Регрессии подтверждают, что удаление дочернего fixture сохраняет контрольный файл родителя, а staged-файлы журнала остаются только в `journal/`.
- Полный quality gate завершается `QUALITY-GATE=PASS`, `git diff --check` не находит ошибок.
