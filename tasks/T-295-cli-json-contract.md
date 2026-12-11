# T-295 — Проверка обязательного JSON в Control Center

Статус: merged

CC-CLI-01. Успешный процесс в JSON-режиме считается успешным вызовом только при наличии пригодного JSON. Отдельно сохраняются код выхода, статус процесса и валидность ответа.

## Зона файлов

- `control-center/src/core/df-runner.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/modules/extensions-system.mjs`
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

## Независимое ревью PR #282

На head c5ecccba0ed365c153ea4022a38e67ed6935dd8b выявлены два текстовых потребителя общего CLI-моста: аудит worktree и пользовательские расширения без -Json. Аудит теперь явно работает в текстовом режиме, встроенные расширения требуют JSON, а пользовательские сохраняют поддержку текста и разбор корректного JSON. Это также покрывает длинное написание флага и значение параметра, совпадающее с именем переключателя. Синтетическая регрессия через обработчики воспроизвела ошибку до правки и прошла после неё. Сборка и 36 тестов Control Center прошли. Доказательства CI на предыдущем head сохраняются в истории PR.

## Публикация и hosted CI

- GitHub подтвердил слияние, а локальная история `origin/main` содержит этот squash. [PR #282](https://github.com/g0ldenc0de2027/Development-folder-V.2/pull/282)
- SHA ветки PR: `138d25cbf6ee773871e1c895d3cfc2679ead8f96`
- SHA базы PR: `aa98e778d0791a7ed18018e55b105b73fff3c29a`
- SHA протестированного merge-result: `ca9ef2a14fee071ab08a7a76e9c43861bf354e34`
- SHA опубликованного squash: `c82ef5292bb30985e19ee976b0009e536275324f`
- Задание `quality-gate` завершилось успешно. SHA из журнала совпали с PR, а дерево squash совпало с проверенным деревом. [Задание CI](https://github.com/g0ldenc0de2027/Development-folder-V.2/actions/runs/48135832132/job/147723927513)
