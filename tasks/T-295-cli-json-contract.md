# T-295 — Проверка обязательного JSON в Control Center

Статус: in_progress

CC-CLI-01. Успешный процесс в JSON-режиме считается успешным вызовом только при наличии пригодного JSON. Отдельно сохраняются код выхода, статус процесса и валидность ответа.

## Зона файлов

- `control-center/src/core/df-runner.mjs`
- `control-center/test/control-center.test.mjs`
- `docs/handoff.md`
- `tasks/T-295-cli-json-contract.md`

## Приёмка

- Синтетический PowerShell CLI проверяется через runDfCli с пустым, повреждённым и корректным выводом, включая предупреждение перед JSON.
- Ошибка процесса видна независимо от валидности JSON. Текстовый режим сохраняет штатное поведение.

## Доказательства

- База aa98e778d0791a7ed18018e55b105b73fff3c29a. PowerShell 7.6.10, Node.js 24.22.1.
- До правки синтетический CLI вернул пустой stdout и exit 0. Тест выявил ok=true, payloadValid=false и gateStatus=pass.
- После правки проверка CC-CLI-01 прошла во всех девяти сценариях. npm ci, npm run build и npm test прошли. 36 тестов, 0 ошибок, 0 пропусков.
- Временные node_modules и dist удалены после проверок. Полный репозиторный gate остаётся проверкой перед публикацией.
