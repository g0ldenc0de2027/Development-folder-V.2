# ADR: архитектура Local CI, Studio и offline-комплектов

- Статус: принятое решение (Studio OS V3.27).
- Область: `scripts/local-ci/`, `.github/workflows/quality-gate.yml`, `scripts/verify-ci-node.mjs`.

## Контекст
Локальный контур проверок (`Local CI`, `Studio`, `Center` и `offline`-комплекты для изолированных запусков) должен гарантировать честное доказательство прохождения тестов на целевой ревизии, устойчивость к сбоям и паритет с облачным CI без утечки операторских ключей и без ложнозелёных прогонов.

## Решение
1. **Операторские сессии и CSP (`operator-session.mjs`, `studio.mjs`, `center.mjs`):** секретный ключ оператора отделён от per-request CSP `nonce`, хранится только в памяти ввода после подтверждения формы и отзывается при закрытии/перезапуске (`T-476`). Ответы защищены `no-store`, `X-Content-Type-Options: nosniff`, `Host`/`Origin` проверками, лимитом размера отчёта (`readBundle`) и HTTP `413` на неожиданных телах запроса (`T-475`).
2. **Честная верификация и fail-fast CLI (`dispatcher.mjs`, `admission.mjs`, `control.mjs`, `evidence.mjs`):**
   - `verify` привязывается к сохранённым планам и квитанциям (`T-474`); различается отсутствие поля `actual` и повреждённые доказательства слияния (`T-466`).
   - `afterMerge` использует защищённую копию полей (`mergeFields` против getter/proxy) и канонический дайджест `admissionDigest` (`T-494`).
   - `control.mjs` проверяет формат аргумента `option` для `verify` **до** вызова `profile(sha)` (`git rev-parse`), исключая ложные сбои вне корня репозитория на hosted runner (`T-510`).
3. **Offline-комплекты и Ubuntu-воркер (`offline*.mjs`, `ubuntu-inputs.mjs`, `install.mjs`):** проверка всех SHA-256 архивов до распаковки, защита от симлинков (`realpathSync.native` + `lstatSync`), учёт вложенных проектов и Flutter-сьютов, освобождение слотов только после подтверждённой остановки воркера (`T-479`..`T-484`, `T-494`).
4. **Двойная матрица Node в hosted CI (`T-478`):** `quality-gate.yml` сохраняет `merge_group`, `npm ci --ignore-scripts` и `verify-anti-fake-green`, проверяет `Local CI` одновременно на минимальном `Node 22.13.0` и целевом `Node 24.24.0` через закреплённый загрузчик `select-ci-node.ps1` и SQLite-пробу `verify-ci-node.mjs`.

## Последствия
- `scripts/local-ci/*.test.mjs` (`65/65`) обязаны оставаться совместимыми с минимальной версией `Node 22.13.0`.
- Интерфейс `studio.html` сохраняет последний валидный снимок при сетевых ошибках и `409 Conflict`, блокируя кнопки на время запроса и очищая данные только при активном окне входа.
