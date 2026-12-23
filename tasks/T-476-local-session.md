# T-476 — Separate Local CI operator credentials from public responses

Статус: in_progress

## Зона файлов

- `scripts/local-ci/center.html`
- `scripts/local-ci/center.mjs`
- `scripts/local-ci/install.mjs`
- `scripts/local-ci/operator-session.mjs`
- `scripts/local-ci/operator-session.test.mjs`
- `scripts/local-ci/studio.html`
- `scripts/local-ci/studio.mjs`
- `scripts/local-ci/studio.test.mjs`
- `docs/local-ci.md`
- `docs/local-ci-studio.md`
- `tasks/T-476-local-session.md`

## Приёмка

- LCI-04.4. Ключ оператора отсутствует в URL, журнальных сообщениях, HTML и CSP обеих панелей. У каждой загрузки отдельный nonce.
- Подтвердить отказ без ключа, вход вручную, повторную попытку, очистку и смену ключа. Сохранить Host, Origin и проверку одобренных SHA.
- Проверить `node --test scripts/local-ci/*.test.mjs`. Установщик включает модуль сессии.
