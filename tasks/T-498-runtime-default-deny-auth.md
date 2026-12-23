# T-498 — Zero-Audit-Debt v2.1 (PR-A): Runtime Default-Deny Auth on (tool, action)

Статус: done

## Зона файлов

- `control-center/package.json`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/test/runtime-default-deny-auth.test.mjs`
- `tasks/T-498-runtime-default-deny-auth.md`

## Приёмка

- Добавлен pure zero-IO модуль `control-center/src/core/tool-auth-policy.mjs` с политикой Default-Deny на паре `(tool, action)` для всех 34 инструментов Control Center (включая `CC-01`: `app_design_system_action` `set_preferences` / `set_advisor_decision` и любые неизвестные действия).
- `ModuleRegistry.register()` отклоняет case-folded дубликаты имён и поддерживает декларативный `tool.authPolicy` на уровне модуля; добавлен `getAuthCoverageReport()`.
- `ModuleRegistry.invokeTool()` выполняет fail-closed авторизацию вместо `return false` и ведёт счётчик неклассифицированных вызовов `auditUnclassifiedCalls`.
- Добавлен поведенческий набор `control-center/test/runtime-default-deny-auth.test.mjs` с проверкой 100% покрытия манифеста, отказов без/с чужим токеном и отсутствия побочных эффектов.
