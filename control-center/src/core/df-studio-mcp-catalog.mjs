/**
 * Pure ESM catalog of all 41 `df-studio` MCP tools from `config/studio-registry.json`.
 * Shared between backend bridge (`spec-gate-security.mjs`), Default-Deny auth policy,
 * and browser UI (`df-studio-mcp-panel.mjs`). ZERO `node:*` imports.
 */

export const DF_STUDIO_MCP_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'audit', titleRu: 'Аудит и Гейты', icon: 'shield-check' }),
  Object.freeze({ id: 'design', titleRu: 'Design Studio', icon: 'sparkles' }),
  Object.freeze({ id: 'arbiter', titleRu: 'ARBITER Оркестратор', icon: 'bot' }),
  Object.freeze({ id: 'spec_tasks', titleRu: 'ТЗ и Задачи', icon: 'file-code' }),
  Object.freeze({ id: 'kb', titleRu: 'База Знаний KB2', icon: 'database' }),
  Object.freeze({ id: 'factory_dr', titleRu: 'Фабрика и Бэкапы', icon: 'folder' }),
]);

const fText = (key, labelRu, { required = false, placeholder = '', maxLength = 512, defaultValue = '' } = {}) => ({
  key, labelRu, type: 'text', required, placeholder, maxLength, defaultValue,
});
const fArea = (key, labelRu, { required = false, placeholder = '', maxLength = 65536, defaultValue = '' } = {}) => ({
  key, labelRu, type: 'textarea', required, placeholder, maxLength, defaultValue,
});
const fSel = (key, labelRu, options, { required = false, defaultValue = '' } = {}) => ({
  key, labelRu, type: 'select', required, options, defaultValue,
});
const fBool = (key, labelRu, defaultValue = false) => ({
  key, labelRu, type: 'boolean', required: false, defaultValue,
});
const fNum = (key, labelRu, { min = 1, max = 100, defaultValue = '' } = {}) => ({
  key, labelRu, type: 'number', required: false, min, max, defaultValue,
});
const fList = (key, labelRu, { required = false, placeholder = 'через запятую', maxLength = 1024 } = {}) => ({
  key, labelRu, type: 'csv', required, placeholder, maxLength, defaultValue: '',
});

const RAW_TOOLS = [
  // audit (9)
  { name: 'gate_run', category: 'audit', titleRu: 'Быстрый Quality Gate', descriptionRu: 'Офлайн-проверка AST PowerShell, JSON-манифестов и целостности БЗ.', safety: 'read-only', fields: [fSel('level', 'Уровень', ['fast', 'quick'], { defaultValue: 'quick' })] },
  { name: 'doctor_report', category: 'audit', titleRu: 'Диагностика среды (Doctor)', descriptionRu: 'Сводка готовности студии: standard (4), deep (7) или release (12 проверок).', safety: 'read-only', fields: [fSel('mode', 'Режим', ['standard', 'deep', 'release'], { defaultValue: 'standard' })] },
  { name: 'deps_audit', category: 'audit', titleRu: 'Аудит зависимостей', descriptionRu: 'Проверка lock-файлов, пиннинга версий и карантина supply-chain.', safety: 'read-only', fields: [fSel('tier', 'Tier', ['C1', 'C2', 'C3'], { defaultValue: 'C2' })] },
  { name: 'deps_sbom', category: 'audit', titleRu: 'CycloneDX 1.5 SBOM', descriptionRu: 'Детерминированный офлайн-снимок зависимостей с SHA-256 и PURL.', safety: 'preview', fields: [] },
  { name: 'test_oracle_audit', category: 'audit', titleRu: 'Аудит качества тестов', descriptionRu: 'Поиск неоправданных skip, тавтологий и тестов без assertions.', safety: 'read-only', fields: [fList('targetPaths', 'Пути тестов', { placeholder: 'tests/, control-center/test/' }), fBool('strict', 'Strict-режим', false)] },
  { name: 'agentic_sbom', category: 'audit', titleRu: 'Agentic SBOM', descriptionRu: 'Инвентаризация AGENTS.md, адаптеров, каталога P1–P12 и MCP-инструментов.', safety: 'read-only', fields: [] },
  { name: 'intake_audit', category: 'audit', titleRu: 'Аудит Discovery/Intake', descriptionRu: 'Проверка разделения факт/допущение, ловушек B01–B12 и словаря домена.', safety: 'read-only', fields: [fSel('riskProfile', 'Risk Profile', ['Lite', 'Standard', 'Full'], { defaultValue: 'Standard' }), fBool('strict', 'Strict-режим', false)] },
  { name: 'contract_audit', category: 'audit', titleRu: 'Аудит OpenAPI-контракта', descriptionRu: 'Проверка синтаксиса OpenAPI 3.x, RFC 9457 ProblemDetails и внутренних $ref.', safety: 'read-only', fields: [fText('contractPath', 'Путь к контракту', { placeholder: 'spec/openapi.yaml' }), fBool('strict', 'Strict-режим', false)] },
  { name: 'artifact_verify_signature', category: 'audit', titleRu: 'Проверка ECDSA-подписи', descriptionRu: 'Верификация отсоединённой подписи ECDSA P-256 (.sig.json) артефакта.', safety: 'read-only', fields: [fText('artifactPath', 'Файл артефакта', { required: true, placeholder: 'dist/bundle.zip' }), fText('signaturePath', 'Файл подписи (.sig.json)', { placeholder: 'опционально' }), fText('publicKeyPath', 'Публичный ключ', { placeholder: 'опционально' })] },

  // design (7)
  { name: 'design_synthesize', category: 'design', titleRu: 'Синтез Design DNA', descriptionRu: 'Подбор до 3 контрастных G4-концептов против отпечатков портфеля студии.', safety: 'read-only', fields: [fText('projectId', 'ID проекта', { placeholder: 'my-app', maxLength: 80 }), fText('domain', 'Домен / продукт', { placeholder: 'SaaS analytics dashboard', maxLength: 160 }), fSel('identityMode', 'Режим айдентики', ['bespoke', 'family', 'utility-lite'], { defaultValue: 'bespoke' })] },
  { name: 'design_compile_tokens_preview', category: 'design', titleRu: 'Предпросмотр компиляции токенов', descriptionRu: 'Zero-write сборка W3C DTCG / Tailwind v4 / TS / Flutter / XAML с проверкой WCAG+APCA.', safety: 'preview', fields: [fText('archetype', 'Архетип', { placeholder: 'precision-tool', maxLength: 64 }), fText('targets', 'Таргеты', { placeholder: 'all или tailwind-v4,ts', maxLength: 120 }), fText('projectId', 'ID проекта', { maxLength: 80 }), fArea('dnaJson', 'Design DNA JSON', { placeholder: 'опционально', maxLength: 16384 })] },
  { name: 'design_catalog_search', category: 'design', titleRu: 'Поиск по каталогу Design OS', descriptionRu: 'Офлайн BM25-поиск по архетипам и плейбукам DF Design Engine.', safety: 'read-only', fields: [fText('query', 'Запрос', { required: true, placeholder: 'dashboard dense telemetry', maxLength: 160 })] },
  { name: 'design_registry_list', category: 'design', titleRu: 'Реестр компонентов', descriptionRu: 'Список компонентов DF Design Engine по категории и зрелости.', safety: 'read-only', fields: [fSel('category', 'Категория', ['', 'foundation', 'input', 'feedback', 'navigation', 'data', 'ai-native']), fSel('maturity', 'Зрелость', ['', 'draft', 'experimental', 'candidate', 'stable', 'deprecated'])] },
  { name: 'design_registry_get', category: 'design', titleRu: 'Шаблон компонента', descriptionRu: 'Получение кода компонента, FSM-хелпера и иконок df-stroke-24 по ID.', safety: 'read-only', fields: [fText('componentId', 'ID компонента', { required: true, placeholder: 'button', maxLength: 64 }), fSel('platform', 'Платформа', ['web', 'webview2', 'flutter'], { defaultValue: 'web' })] },
  { name: 'design_validate_uispec', category: 'design', titleRu: 'Валидация design.uispec.v1', descriptionRu: '7-проходная детерминированная проверка JSON-спецификации интерфейса.', safety: 'read-only', fields: [fArea('uiSpecJson', 'UI Spec JSON', { required: true, placeholder: '{"version":"design.uispec.v1",...}', maxLength: 65536 }), fArea('dnaJson', 'Design DNA JSON', { placeholder: 'опционально', maxLength: 16384 })] },
  { name: 'design_audit', category: 'design', titleRu: 'Anti-Slop дизайн-аудит', descriptionRu: 'Проверка проекта на нарушения токенов T0 и анти-слоп правила.', safety: 'read-only', fields: [fBool('strict', 'Strict-режим', false)] },

  // arbiter (4)
  { name: 'orch_status', category: 'arbiter', titleRu: 'Статус ARBITER', descriptionRu: 'Снимок WAL-оркестратора, активных прогонов, lease и outbox.', safety: 'read-only', fields: [] },
  { name: 'orch_tasks', category: 'arbiter', titleRu: 'Задачи ARBITER', descriptionRu: 'Список задач и последних статусов назначений из runtime.sqlite.', safety: 'read-only', fields: [fNum('limit', 'Лимит', { min: 1, max: 100, defaultValue: '25' })] },
  { name: 'orch_budget', category: 'arbiter', titleRu: 'Бюджет и CPAO', descriptionRu: 'Лимиты проектов, резервы, settled spend и стоимость принятого результата.', safety: 'read-only', fields: [] },
  { name: 'orch_telemetry', category: 'arbiter', titleRu: 'Рейтинг агентов', descriptionRu: 'Таблица телеметрии моделей, effort, свежести CLI и composite_score.', safety: 'read-only', fields: [fNum('limit', 'Лимит', { min: 1, max: 100, defaultValue: '25' })] },

  // spec_tasks (9)
  { name: 'project_brief', category: 'spec_tasks', titleRu: 'Паспорт проекта', descriptionRu: 'Компактный паспорт: NDA, ветка/HEAD, счётчик задач и ментальная модель.', safety: 'read-only', fields: [] },
  { name: 'spec_lint', category: 'spec_tasks', titleRu: 'Spec Lint (SDD)', descriptionRu: 'Проверка EARS, MoSCoW+RFC2119, запахов требований, Gherkin и traceability.', safety: 'read-only', fields: [fSel('riskProfile', 'Risk Profile', ['Lite', 'Standard', 'Full'], { defaultValue: 'Standard' }), fBool('strict', 'Strict-режим', false), fText('specPath', 'Путь к SPEC.md', { placeholder: 'spec/SPEC.md' })] },
  { name: 'spec_converge', category: 'spec_tasks', titleRu: 'Spec Converge', descriptionRu: 'Сверка требований SPEC.md с тестами, traceability.csv и детекцией STALE.', safety: 'read-only', fields: [fText('specPath', 'Путь к SPEC.md', { placeholder: 'spec/SPEC.md' }), fText('baseRef', 'Base Git Ref', { placeholder: 'origin/main' })] },
  { name: 'lifecycle_status', category: 'spec_tasks', titleRu: 'Статус жизненного цикла', descriptionRu: 'Текущее состояние машины проекта и обязательных гейтов G4/Merge/G6.', safety: 'read-only', fields: [fText('targetState', 'Проверить переход в', { placeholder: 'опционально' })] },
  { name: 'spec_scaffold_tests_preview', category: 'spec_tasks', titleRu: 'Предпросмотр тестов из Gherkin', descriptionRu: 'Zero-write генерация Oracle-safe каркасов тестов из .feature сценариев.', safety: 'preview', fields: [fSel('stack', 'Стек', ['ts-web', 'go-service', 'py-api'], { required: true, defaultValue: 'ts-web' }), fText('acceptanceDir', 'Папка .feature', { placeholder: 'spec/acceptance' })] },
  { name: 'task_list', category: 'spec_tasks', titleRu: 'Список worktree и задач', descriptionRu: 'Linked Git worktrees, активные ветки, HEAD SHA и чистота рабочего дерева.', safety: 'read-only', fields: [] },
  { name: 'task_get_context', category: 'spec_tasks', titleRu: 'Контекст карточки T-NNN', descriptionRu: 'Чтение статуса, Зоны файлов и критериев приёмки конкретной задачи.', safety: 'read-only', fields: [fText('taskId', 'ID задачи (T-NNN)', { required: true, placeholder: 'T-546', maxLength: 24 })] },
  { name: 'task_packet_preview', category: 'spec_tasks', titleRu: 'Предпросмотр TaskPacket', descriptionRu: 'Разбор карточки задачи с OWASP ASI-проверками границ, NDA и retry.', safety: 'preview', fields: [fText('taskId', 'ID задачи (T-NNN)', { required: true, placeholder: 'T-546', maxLength: 24 }), fSel('riskProfile', 'Risk Profile', ['Lite', 'Standard', 'Full'], { defaultValue: 'Standard' }), fSel('providerClass', 'Класс провайдера', ['local', 'private-cloud', 'public-cloud'], { defaultValue: 'local' })] },
  { name: 'task_gc_preview', category: 'spec_tasks', titleRu: 'Предпросмотр очистки веток', descriptionRu: 'Dry-run список слитых веток и worktree, пригодных для удаления.', safety: 'preview', fields: [fBool('includeMergedWorktrees', 'Включать слитые worktrees', true)] },

  // kb (5)
  { name: 'kb_recall', category: 'kb', titleRu: 'Поиск по БЗ (KB2 FTS5)', descriptionRu: 'Гибридный поиск BM25 + Temporal + Graph RRF с ACL, лимитом байт и токенов.', safety: 'read-only', fields: [fText('query', 'Поисковый запрос', { required: true, placeholder: 'quality gate worktree', maxLength: 300 }), fNum('limit', 'Лимит', { min: 1, max: 50, defaultValue: '10' }), fNum('tokenBudget', 'Бюджет токенов', { min: 128, max: 32768 }), fBool('includeShared', 'Включать Общую БЗ', false), fBool('includeDrafts', 'Включать черновики', false)] },
  { name: 'kb_graph', category: 'kb', titleRu: 'Граф связей БЗ', descriptionRu: 'Обход 1–4 хопов связей сущности с фильтрацией по ACL и времени.', safety: 'read-only', fields: [fText('entityId', 'ID сущности', { required: true, placeholder: 'kb-entity-id', maxLength: 120 }), fNum('maxDepth', 'Глубина (1–4)', { min: 1, max: 4, defaultValue: '2' }), fNum('maxPaths', 'Макс. путей', { min: 1, max: 200, defaultValue: '25' })] },
  { name: 'kb_capture_draft', category: 'kb', titleRu: 'Создать черновик в inbox БЗ', descriptionRu: 'Запись нового черновика в data/knowledge/inbox (требует подтверждения).', safety: 'write-gated', fields: [fText('title', 'Заголовок', { required: true, maxLength: 160 }), fArea('text', 'Текст наблюдения', { required: true, maxLength: 8192 }), fText('source', 'Источник', { required: true, defaultValue: 'control-center' }), fText('scope', 'Scope', { required: true, defaultValue: 'project' }), fText('author', 'Автор', { required: true, defaultValue: 'operator' }), fText('runtime', 'Runtime', { required: true, defaultValue: 'df-control-center' })] },
  { name: 'kb_promote_preview', category: 'kb', titleRu: 'Предпросмотр промоута в Общую БЗ', descriptionRu: 'Zero-write проверка Schema-2 переноса принятой записи в inbox Общей БЗ.', safety: 'preview', fields: [fText('recordId', 'ID записи', { required: true, maxLength: 120 }), fSel('targetAudience', 'Аудитория', ['portfolio', 'internal'], { defaultValue: 'portfolio' }), fText('sharedRoot', 'Путь Общей БЗ', { placeholder: 'опционально' })] },
  { name: 'kb_ingest_capabilities', category: 'kb', titleRu: 'Возможности KB Ingest', descriptionRu: 'Поддерживаемые форматы Tier A/B, лимиты размеров и политики безопасности.', safety: 'read-only', fields: [] },

  // factory_dr (7)
  { name: 'profiles_catalog', category: 'factory_dr', titleRu: 'Каталог профилей стеков', descriptionRu: '9 декларативных стеков студии, уровни качества C1–C3 и NDA-режимы.', safety: 'read-only', fields: [] },
  { name: 'project_scaffold_preview', category: 'factory_dr', titleRu: 'Предпросмотр создания проекта', descriptionRu: 'Dry-run состав файлов, UUID, tier и NDA для команды df new.', safety: 'preview', fields: [fText('name', 'Имя проекта', { required: true, placeholder: 'demo-service', maxLength: 80 }), fList('profiles', 'Стек-профили', { required: true, placeholder: 'ts-web,py-api' }), fSel('tier', 'Tier', ['C1', 'C2', 'C3'], { defaultValue: 'C2' }), fSel('riskProfile', 'Risk Profile', ['Lite', 'Standard', 'Full'], { defaultValue: 'Lite' }), fSel('ndaLevel', 'NDA', ['public', 'private-cloud-ai-ok', 'strict-local-only'], { defaultValue: 'private-cloud-ai-ok' })] },
  { name: 'agents_sync_preview', category: 'factory_dr', titleRu: 'Предпросмотр AGENTS.md адаптеров', descriptionRu: 'Dry-run генерации CLAUDE.md, GEMINI.md, Copilot и Cursor + hash lock.', safety: 'preview', fields: [] },
  { name: 'profile_list', category: 'factory_dr', titleRu: 'Список клиентских профилей', descriptionRu: 'Чтение профилей Git-атрибуции и NDA из локального vault.', safety: 'read-only', fields: [fText('vaultPath', 'Путь к vault', { required: true, placeholder: 'путь к каталогу vault' })] },
  { name: 'handover_preview', category: 'factory_dr', titleRu: 'Предпросмотр Handover', descriptionRu: 'Zero-write проверка состава, секретов и фильтров клиентской передачи.', safety: 'preview', fields: [fSel('deliveryMode', 'Режим передачи', ['CodeTransfer', 'SaaS'], { defaultValue: 'CodeTransfer' }), fBool('includeUat', 'Включать UAT', true), fBool('includeReleaseNotes', 'Release notes', true), fBool('includeRetiredChecklist', 'RETIRED чеклист', false)] },
  { name: 'handover_cleanroom_verify', category: 'factory_dr', titleRu: 'Clean-Room проверка Handover ZIP', descriptionRu: 'Изолированная проверка ZipSlip, MANIFEST.sha256, секретов, SBOM и подписи.', safety: 'read-only', fields: [fText('archivePath', 'Путь к ZIP', { required: true, placeholder: 'путь к архиву.zip' }), fSel('deliveryMode', 'Режим передачи', ['CodeTransfer', 'SaaS'], { defaultValue: 'CodeTransfer' }), fBool('requireSbom', 'Требовать SBOM', true), fBool('requireUat', 'Требовать UAT', false), fBool('requireRunbooks', 'Требовать Runbooks', false)] },
  { name: 'backup_verify', category: 'factory_dr', titleRu: 'Проверка архива бэкапа', descriptionRu: 'Верификация SHA-256 манифеста и защиты от ZipSlip для ZIP-бэкапа.', safety: 'read-only', fields: [fText('archivePath', 'Путь к ZIP бэкапу', { required: true, placeholder: 'путь к backup.zip' })] },
];

export const DF_STUDIO_MCP_TOOLS = Object.freeze(
  RAW_TOOLS.map((t) => Object.freeze({ ...t, fields: Object.freeze(t.fields.map((f) => Object.freeze(f))) })),
);

export const DF_STUDIO_MCP_TOOL_MAP = Object.freeze(
  Object.fromEntries(DF_STUDIO_MCP_TOOLS.map((t) => [t.name, t])),
);

export const DF_STUDIO_READ_TOOLS = Object.freeze(
  new Set(DF_STUDIO_MCP_TOOLS.filter((t) => t.safety !== 'write-gated').map((t) => t.name)),
);

export const DF_STUDIO_WRITE_TOOLS = Object.freeze(
  new Set(DF_STUDIO_MCP_TOOLS.filter((t) => t.safety === 'write-gated').map((t) => t.name)),
);

export function getDfStudioMcpTool(name) {
  const key = String(name || '').trim();
  return Object.hasOwn(DF_STUDIO_MCP_TOOL_MAP, key) ? DF_STUDIO_MCP_TOOL_MAP[key] : null;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * Strictly validates and sanitizes arguments against a tool's declarative field schema.
 * Drops unknown/prototype keys, rejects control chars, oversized strings, and invalid enums.
 */
export function sanitizeDfStudioToolArgs(toolName, rawArgs = {}) {
  const tool = getDfStudioMcpTool(toolName);
  if (!tool) throw new Error(`UNKNOWN_DF_STUDIO_MCP_TOOL:${String(toolName || '')}`);
  if (rawArgs !== null && rawArgs !== undefined && (typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
    throw new Error('INVALID_DF_STUDIO_TOOL_ARGS');
  }
  const src = rawArgs || {};
  const clean = {};

  for (const field of tool.fields) {
    if (FORBIDDEN_KEYS.has(field.key)) continue;
    const present = Object.hasOwn(src, field.key);
    const val = present ? src[field.key] : undefined;

    if (field.type === 'boolean') {
      if (val === undefined || val === null || val === '') continue;
      if (typeof val === 'boolean') clean[field.key] = val;
      else if (val === 'true' || val === 'false') clean[field.key] = val === 'true';
      else throw new Error(`INVALID_BOOL_ARG:${field.key}`);
      continue;
    }

    if (field.type === 'number') {
      if (val === undefined || val === null || String(val).trim() === '') continue;
      const n = Number(val);
      if (!Number.isInteger(n) || (field.min !== undefined && n < field.min) || (field.max !== undefined && n > field.max)) {
        throw new Error(`INVALID_INT_ARG:${field.key}`);
      }
      clean[field.key] = n;
      continue;
    }

    if (field.type === 'csv') {
      const items = Array.isArray(val)
        ? val.map((x) => String(x ?? '').trim()).filter(Boolean)
        : String(val ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      if (items.length === 0) {
        if (field.required) throw new Error(`REQUIRED_ARG_MISSING:${field.key}`);
        continue;
      }
      const joined = items.join(',');
      if (joined.length > (field.maxLength || 1024) || CTRL_RE.test(joined)) {
        throw new Error(`INVALID_LIST_ARG:${field.key}`);
      }
      clean[field.key] = items;
      continue;
    }

    const str = val === undefined || val === null ? '' : String(val);
    if (field.type !== 'textarea' && CTRL_RE.test(str)) {
      throw new Error(`INVALID_CONTROL_CHAR:${field.key}`);
    }
    if (field.type === 'textarea' && /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(str)) {
      throw new Error(`INVALID_CONTROL_CHAR:${field.key}`);
    }
    const maxLen = field.maxLength || 512;
    if (str.length > maxLen) throw new Error(`ARG_TOO_LONG:${field.key}`);
    const trimmed = str.trim();
    if (!trimmed) {
      if (field.required) throw new Error(`REQUIRED_ARG_MISSING:${field.key}`);
      continue;
    }
    if (field.type === 'select' && Array.isArray(field.options) && !field.options.includes(trimmed)) {
      throw new Error(`INVALID_ENUM_ARG:${field.key}`);
    }
    clean[field.key] = trimmed;
  }

  return clean;
}
