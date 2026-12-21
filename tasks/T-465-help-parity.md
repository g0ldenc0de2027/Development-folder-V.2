# T-465 — Compare live CLI help against command handlers and gate modes

Статус: in_progress

## Зона файлов

- `tasks/T-465-help-parity.md`

- `scripts/df.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-help-parity.ps1`

## Приёмка

- Сверить справку с командами, подкомандами первого уровня и режимами gate. Проверить пропуски, устаревшие имена и совпадения по префиксу. Добавить -Design в справку gate.
