# T-403 — Operator Desk (DF-only Studio Desk) specification and contracts

Статус: in_progress

## Зона файлов

- `tasks/T-403-operator-desk-spec.md`
- `tasks/INDEX.md`
- `spec/operator-desk.md`
- `spec/СОСТОЯНИЕ.md`
- `contracts/dialog.v1.schema.json`
- `contracts/ai-roster.v1.schema.json`

## Приёмка

- Зафиксированы все 6 утверждённых решений владельца (2026-12-15: `DF-only` + Пульт ИИ `ВКЛ/ВЫКЛ` + 4 мульти-режима включая `👑 Главный ИИ + Воркеры`, соло-владелец 2А, ручной выбор `👑` 3В, `90д` TTL с ручной и автоочисткой 4А, автозапуск API по бюджету `reservations` + `Hard Stop` 5Б, экспорт в Git только итогов и решений `G4/G7/G9/G10` 6А).
- Создана спецификация [spec/operator-desk.md](../spec/operator-desk.md) (`DESK-001`..`DESK-013`, включая интеграцию `Dual-KB 2.0` — «Вторая память и Второй мозг» для `DF` и всех новых проектов `df new`, DDL `ARBITER` v3, фазы `0..5`, матрица приёмки `AT-01..AT-24`, соблюдение `Layer A READY` vs `Layer BC_v2 DRAFT / ADR-01`).
- Созданы и валидны JSON Schema контракты [contracts/dialog.v1.schema.json](../contracts/dialog.v1.schema.json) (`kb_context`, `project_id`, `head_sha`) и [contracts/ai-roster.v1.schema.json](../contracts/ai-roster.v1.schema.json) (`vendor_family`, `allowed_data_classes`, `Draft 2020-12`, `additionalProperties: false`).
- Статус допуска отражён в [spec/СОСТОЯНИЕ.md](../spec/СОСТОЯНИЕ.md), индекс [tasks/INDEX.md](INDEX.md) пересобран, `df gate -Quick` и `df task audit` проходят без ошибок.
