# T-168 — Харденинг `scripts/kb.ps1` и нативная проверка hard-links

Статус: in_progress
Источник: волна `W1-C` (`A30-P1-14` и `A30-P2-13`).

## Зона файлов

- `scripts/kb.ps1`
- `tests/kb-regressions.ps1`
- `tasks/T-168-kb-hardening-and-native-links.md`

## Приёмка

- `scripts/kb.ps1` обрабатывает отсутствующий диск и пустой `-ProjectRoot` как `KB_ROOT_UNAVAILABLE`, а `doctor` блокирует UNC и Win32 device пути до обращения к ФС (`KB_SHARED_PATH_INVALID`) и поддерживает поиск `.etalon.json` в админ-корне из linked worktree (`admin-root-marker`).
- Оставшиеся 6 regex-якорей используют строгий конец строки `\z` и чувствительную к регистру проверку ISO-дат (`-cnotmatch`).
- На NTFS/ReFS/UDF нативный P/Invoke `GetFileInformationByHandle` включается по умолчанию для всех проверяемых файлов (без спама `fsutil.exe`), сохраняя fallback и защиту `Assert-String` от управляющих/BiDi символов.
- `Test-RecordSelection` не конкатенирует `title` и `body` через `CRLF`, `Read-Rules` сканирует `rules/` на неаффилированные файлы и нестандартные схемы ссылок, а stdout JSON эмитится со строго нормализованными `LF` и `command` в нижнем регистре.
