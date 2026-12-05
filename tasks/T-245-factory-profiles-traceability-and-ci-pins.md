# T-245 — Честные стартовые профили, трассировка NOT_RUN, lock-bootstrap и пиннинг CI в ProjectFactory (DF-03..05, DF-19, DF-21, DF-23)

Статус: in_progress

## Зона файлов

- `scripts/lib/ProjectFactory.psm1`
- `config/project-profiles.json`
- `tests/df-factory-regressions.ps1`
- `tasks/T-245-factory-profiles-traceability-and-ci-pins.md`

## Приёмка

- DF-05: Стартовая матрица трассировки в ProjectFactory.psm1:223-280 генерируется со статусом NOT_RUN, ev_id='PENDING', ev_sha='PENDING' (без фейкового PASS) и разными test ID для FR и нагрузочного SLO.
- DF-03: Согласованы config/project-profiles.json и ProjectFactory.psm1 по lock-файлам (либо детерминированный стартовый lock/bootstrap режим, чтобы первый чистый CI-прогон не падал на отсутствующем lock и не переписывал lock молча).
- DF-04: Разведены стартовые контракты и минимальные сценарии по типам профилей (API получает реальный маршрут под контракт, а CLI/data/app/infra — релевантный своему классу контракт без ложного обещания HTTP-сервера).
- DF-19: В генерируемый GitHub Actions workflow (ProjectFactory.psm1:624-646) добавлены минимальные permissions: contents: read, timeout-minutes и закреплённый по полному 40-hex SHA actions/checkout (без плавающего @v4).
- DF-21 и DF-23: Шаблоны intake, change-order и акта помечены как DRAFT / OPEN без предзаполненного '0 открытых дефектов' и утверждённого baseline; зашитая дата '2026-12-31' заменена на относительное окно к гейту G4 / поле intake.
- TDD: Обновлён и расширен tests/df-factory-regressions.ps1 структурными проверками YAML CI (permissions, timeout, 40-hex SHA), трассировки NOT_RUN, шаблонов DRAFT/OPEN и профильных контрактов.

## TaskPacket

- req_id: DF-03, DF-04, DF-05, DF-19, DF-21, DF-23
- risk_profile: Standard
- max_steps: 40
- max_retries: 2
- max_rework: 2
- wall_clock_min: 45
- autonomy_level: A2
- egress_mode: DENY

## Результат проверки на стенде

- DF-03: команды из каталога создают отсутствующие lock-файлы pnpm, uv и .NET в рабочем каталоге CI. При существующем lock запуск использует замороженную или строгую установку. Общие Python-шаги для составных проектов выполняются один раз. Для воспроизводимости последующих прогонов README предписывает сгенерировать, проверить и закоммитить lock-файлы.
- DF-04: каждый выбранный профиль получает собственный контракт. OpenAPI создаётся при наличии API-профиля, в том числе Lite. Python, Go и .NET получают маршрут GET /health и проверку HTTP 200 с JSON-полем status. Схема Problem Details доступна для будущих операций.
- DF-05: обе строки трассировки начинают с NOT_RUN и PENDING с отдельным ID для нагрузки. Текущий SpecConverge интерпретирует обязательное значение ev_sha=PENDING как неизвестный SHA и выдаёт EV_SHA_UNKNOWN. Это фиксируется регрессией как отсутствие допуска, обработка маркера в SpecEngine требует отдельной правки.
- DF-19: сгенерированный CI задаёт contents: read, ограничивает verify 20 минутами и использует тот же SHA checkout, что и штатный quality gate.
- DF-21 и DF-23: вопросы intake открыты, подтверждение допущения привязано к G4, клиентские формы остаются черновыми, число дефектов ожидает проверки.
- Команда из TASK-BRIEF.md завершилась с exit 0 и 149 проверками PASS. До изменений генератора шесть проверок аудита дали FAIL. Реальный запуск сгенерированного CI и выполнение проверок стеков остаются для Координатора.
