# Безопасность

Редакция 0.5.1 · 2026-12-06 · Утверждённый канон владельца.
Область и приоритет — [RULES](../RULES.md). Это нормативный текст, не отчёт о реализации.

## Правило 14. Безопасность и данные

Минимальные права, безопасные defaults, threat model для существенных data/tool effects.
Secrets и личные данные не попадают в Git, знания, prompts и logs. В примерах — синтетика.
Доступ к файлу не разрешает отправку любому провайдеру. Локальная обработка по умолчанию;
egress разрешается явно по данным, цели и получателю.

Зависимости: проверенный источник, поддержка, lock, известные vulnerabilities и license.
Карантин новых dependencies — семь дней, кроме обоснованного security fix;
install scripts разрешаются поштучно. Не импортировать код, prompts, assets и готовые реализации доноров
(включая GitHub и иные источники): по решению владельца используем идеи и пишем реализацию сами.

Критическую/эксплуатируемую уязвимость разбирать немедленно, до новой функции;
фиксировать affected scope и необходимое исправление. Сроки иных рисков — по тяжести.
Hash, readonly flag, worktree и localhost не создают OS sandbox.

Перед Git gc/prune/repack/maintenance/reflog-expire сканируются все Git objects, включая
unreachable, dangling, reflog-only, index-only и stale-ref. Raw payload экспортируется
binary-exact и связывается с inventoried OID хешем `<type> <size>\0<payload>`; все объекты
объединяются в один NUL-to-LF scan-stream с OID/type/size-заголовками, что не позволяет
Gitleaks пропустить отдельный объект как archive/application file. Бинарник Gitleaks
проверяется по pinned archive и SHA-256; внешний config и `.gitleaksignore` не наследуются,
allowlist-подавление отключено, общий deadline покрывает все Git subprocesses и batch reads,
а валидный JSON report обязателен. Размерный лимит Gitleaks рассчитывается в десятичных
мегабайтах не ниже фактической длины stream. Ошибки сканирования и cleanup закрывают
maintenance fail-closed, сохраняя основную ошибку.
Unreachable objects не считаются повреждением и удаляются только отдельным решением владельца.
Implicit auto-maintenance отключается; автоматический GC дополнительно блокируется pre-auto-gc
после проверки Git hook context, включая запрет object-store overrides и небезопасного
`gc.pruneExpire`. Wrapper отклоняет explicit object-store overrides, принудительно задаёт
prune grace `2.weeks.ago`, а `reflog-expire` использует `--all`; параллельный explicit
maintenance запрещён. Scanner не гарантирует отсутствие секретов вне покрытия своих правил.

Backup отделён от sync. Restore сначала staging и проверка актуальных прав/отзывов.
Уже отправленный внешней модели текст нельзя технически вернуть из её контекста.

### Подключение проверки безопасности

Для каждого проекта отдельно определить источники, стек, доверенные команды и допустимые
эффекты сканирования. Security-watch onboarding фиксирует согласованный project ID,
корень, config/command revision и разрешение на запуск. Изменившийся исполняемый
профиль требует повторной проверки; до этого проект NOT COVERED.
В V2 security-watch ещё не установлен. Старый scheduler и approval из V1 не переносятся молча.

Публичный web/API требует применимых проверок injection/XSS/CSRF/SSRF/auth/rate limits;
для SaaS/платежей/PII — threat model, isolation, audit и проверка recovery.
SAST, dependency scan, SBOM и DAST покрывают разные угрозы. Автоматический scanner
не заменяет целевое security review и не даёт гарантии отсутствия взлома.
Pentest/red-team запускается только в разрешённом scope.
