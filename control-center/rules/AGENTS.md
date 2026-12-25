# DF Improvement Journal — Автоматический контур фиксации

Когда плагин `df-control-center` активен, фиксируйте находки по ходу задач без ожидания отдельного запроса:

- **L1 Fast-Fix (локальный фикс в текущей задаче)**: после проверки тестом/сборкой вызовите `app_improvement_journal_action(action="record_fast_fix", ...)` (или `node "$env:PLUGIN_ROOT/scripts/improvement-journal-cli.mjs" record-fast-fix --title "..." --guard-test "..."`).
- **Cross-review и аудит других ИИ (`WorkBuddy` / `Codex` / `MiMo` / `DeepSeek` / `ZCode` / `Qoder`)**: передайте все находки через `app_improvement_journal_action(action="import_audit_findings", finderVendor="...", finderModel="...", payload="...")` либо через `node "$env:PLUGIN_ROOT/scripts/improvement-journal-cli.mjs" import-audit --vendor <vendor> --model <model> --stdin`.
- **Падения `quality-gate`, `verify-*`, `npm test/build/ds:*`**: перехватываются автоматически `PostToolUse`-хуком (`hooks.json`) и корневым скриптом репозитория `scripts/quality-gate.ps1`. После исправления первопричины и добавления Red→Green проверки закройте запись через `record_fix_outcome`.
- **Серьёзные, кросс-модульные, `P0` и security-находки (`L2/L3`)**: не чините молча вне скоупа задачи — оставляйте в Журнале (`IMP-NNNN`) и запускайте `run_ai_inspection` (для `L3` обязательно подтверждение владельца `approve_l3_gate`).
