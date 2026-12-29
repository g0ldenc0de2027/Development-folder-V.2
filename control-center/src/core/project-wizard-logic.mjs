/**
 * Pure L1a Project Bootstrap Wizard domain logic (browser-safe, zero IO).
 * Must stay free of node built-ins, clocks, random values, and dynamic globals.
 */

export const WIZARD_STEPS = Object.freeze([
  Object.freeze({ id: 'folder', index: 1, icon: 'folder', title: 'Папка и Имя', desc: 'Путь, slug, GitHub' }),
  Object.freeze({ id: 'interview', index: 2, icon: 'message', title: 'Идея и Интервью', desc: 'Бриф, вопросы, риски' }),
  Object.freeze({ id: 'stack', index: 3, icon: 'terminal', title: 'Стек и Надёжность', desc: 'Профили, Tier, NDA, ИИ' }),
  Object.freeze({ id: 'design', index: 4, icon: 'sliders', title: 'Дизайн (DNA)', desc: '3 концепта, UI Spec' }),
  Object.freeze({ id: 'blueprint', index: 5, icon: 'file-code', title: 'ТЗ, ADR и План', desc: 'SPEC.md, задачи, сроки' }),
  Object.freeze({ id: 'launch', index: 6, icon: 'shield-check', title: 'Проверка и Запуск', desc: 'Светофор, Dry-Run, старт' }),
]);

export const WIZARD_MODES = Object.freeze([
  Object.freeze({ id: 'lite', label: 'Быстрый (Lite)', desc: '0 обязательных вопросов, допущения по умолчанию' }),
  Object.freeze({ id: 'standard', label: 'Рабочий (Standard)', desc: '4–5 главных вопросов + стек + ADR + SPEC.md' }),
  Object.freeze({ id: 'full', label: 'Полный (Full)', desc: 'Все 8 вопросов + углублённые проверки и риски' }),
]);

export const CANONICAL_SLUG_RE = /^[a-z][a-z0-9-]{1,48}$/;

export const DF_PROFILES = Object.freeze([
  'ts-web', 'py-api', 'go-service', 'flutter-app', 'docker-infra', 'rust-service', 'dotnet-api', 'py-data', 'db-stack',
]);

const CYR_MAP = new Map([
  ['а', 'a'], ['б', 'b'], ['в', 'v'], ['г', 'g'], ['д', 'd'], ['е', 'e'], ['ё', 'yo'],
  ['ж', 'zh'], ['з', 'z'], ['и', 'i'], ['й', 'y'], ['к', 'k'], ['л', 'l'], ['м', 'm'],
  ['н', 'n'], ['о', 'o'], ['п', 'p'], ['р', 'r'], ['с', 's'], ['т', 't'], ['у', 'u'],
  ['ф', 'f'], ['х', 'kh'], ['ц', 'ts'], ['ч', 'ch'], ['ш', 'sh'], ['щ', 'shch'], ['ъ', ''],
  ['ы', 'y'], ['ь', ''], ['э', 'e'], ['ю', 'yu'], ['я', 'ya'],
]);

export function slugifyProjectName(raw) {
  const input = String(raw ?? '').trim().toLowerCase();
  if (!input) return 'app';
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charAt(i);
    const mapped = CYR_MAP.get(ch);
    if (mapped !== undefined) {
      out += mapped;
    } else if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
      out += ch;
    } else {
      out += '-';
    }
  }
  out = out.replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  if (!out) return 'app';
  if (out.charAt(0) >= '0' && out.charAt(0) <= '9') {
    out = `p-${out}`;
  }
  out = out.slice(0, 49).replace(/-+$/g, '');
  if (out.length < 2) return `${out}1`;
  return out;
}

export function validateProjectSlug(raw) {
  const slug = String(raw ?? '').trim();
  const suggestedSlug = slugifyProjectName(slug);
  if (!slug) {
    return { ok: false, slug, suggestedSlug, reason: 'EMPTY_SLUG' };
  }
  if (!CANONICAL_SLUG_RE.test(slug)) {
    return { ok: false, slug, suggestedSlug, reason: 'INVALID_SLUG_FORMAT' };
  }
  return { ok: true, slug, suggestedSlug: slug, reason: '' };
}

export const WIZARD_QUESTION_BANK = Object.freeze([
  Object.freeze({
    id: 'q_audience',
    trap: 'B01',
    severity: 'Blocker',
    text: 'Кто основной пользователь продукта?',
    reason: 'Определяет UX-сценарии, роли доступа и плотность интерфейса.',
    detectRe: /для\s+себя|внутренн|команд|b2b|публичн|клиент|покупател|автор|блогер|saas/iu,
    options: Object.freeze(['A: Внутренний инструмент (1–5 человек)', 'B: Команда / B2B кабинет', 'C: Публичный продукт для клиентов']),
    recommended: 'A',
  }),
  Object.freeze({
    id: 'q_platforms',
    trap: 'B06',
    severity: 'Blocker',
    text: 'На какой платформе запускается MVP?',
    reason: 'Задаёт выбор стека, CI и локальных инструментов сборки.',
    detectRe: /веб|браузер|web|windows|desktop|ios|android|мобил|telegram|бот|cli/iu,
    options: Object.freeze(['A: Веб-интерфейс + API', 'B: Desktop (Windows) / CLI', 'C: Мобильное приложение (iOS / Android)']),
    recommended: 'A',
  }),
  Object.freeze({
    id: 'q_data_privacy',
    trap: 'B04',
    severity: 'Blocker',
    text: 'Будут ли обрабатываться персональные данные (ПДн / 152-ФЗ)?',
    reason: 'Влияет на riskFloor, NDA-режим и обязательные проверки безопасности.',
    detectRe: /152-?фз|пдн|персональн|паспорт|телефон|email|фио|gdpr|\bpii\b/iu,
    options: Object.freeze(['A: Нет ПДн (только локальные/публичные данные)', 'B: Только email/логин (требуется базовая защита)', 'C: Полные ПДн / 152-ФЗ (нужен Full профиль)']),
    recommended: 'A',
  }),
  Object.freeze({
    id: 'q_monetization',
    trap: 'B02',
    severity: 'Major',
    text: 'Есть ли в MVP платежи, подписки или коммерческая приёмка?',
    reason: 'Активирует финансовые инварианты, Tier C3 или клиентский контур SOW.',
    detectRe: /оплат|плат[её]ж|биллинг|подписк|stripe|юkassa|тариф|договор|sow|заказчик/iu,
    options: Object.freeze(['A: Без платежей в MVP', 'B: Подписка / эквайринг в продукте', 'C: Заказной проект (нужен контур SOW/Акт)']),
    recommended: 'A',
  }),
  Object.freeze({
    id: 'q_integrations',
    trap: 'B07',
    severity: 'Major',
    text: 'Какие внешние API или соцсети нужны с первого дня?',
    reason: 'Определяет контракты, лимиты запросов и политику retry/backoff.',
    detectRe: /\bapi\b|webhook|вебхук|\bvk\b|вк|одноклассник|дзен|dzen|telegram|github|crm|erp/iu,
    options: Object.freeze(['A: Автономная работа без внешних API', 'B: 1–2 официальных REST API', 'C: Несколько соцсетей / webhooks / очереди']),
    recommended: 'B',
  }),
  Object.freeze({
    id: 'q_ai_usage',
    trap: 'B03',
    severity: 'Major',
    text: 'Как используется ИИ внутри проекта?',
    reason: 'Определяет необходимость маршрутизации провайдеров, бюджетов и квот.',
    detectRe: /\bии\b|\bai\b|llm|gpt|gemini|claude|нейросет|аватар|генерац/iu,
    options: Object.freeze(['A: Без ИИ в рантайме (только для разработки)', 'B: Помощник с подтверждением человека', 'C: Мульти-ИИ конвейер с бюджетом и квотами']),
    recommended: 'B',
  }),
  Object.freeze({
    id: 'q_reliability',
    trap: 'B12',
    severity: 'Major',
    text: 'Какой уровень отказоустойчивости и логирования нужен?',
    reason: 'Определяет Tier (C1/C2/C3), покрытие тестами и требования к логам.',
    detectRe: /\bsla\b|uptime|99\.9|резерв|бэкап|мониторинг|логи|аудит/iu,
    options: Object.freeze(['A: C1 — прототип (покрытие >= 70%)', 'B: C2 — коммерческий (покрытие >= 80%, SBOM)', 'C: C3 — критичный (покрытие >= 90%, мутационные тесты)']),
    recommended: 'B',
  }),
  Object.freeze({
    id: 'q_delivery',
    trap: 'B09',
    severity: 'Minor',
    text: 'Как планируется развёртывание и обновление?',
    reason: 'Определяет необходимость docker-infra, Compose и авто-миграций.',
    detectRe: /docker|compose|контейнер|vps|сервер|облак|локальн/iu,
    options: Object.freeze(['A: Локально на рабочей машине', 'B: Docker Compose на VPS', 'C: Облачный деплой + CI/CD']),
    recommended: 'A',
  }),
]);

export function buildWizardInterview({ brief = '', productType = 'webapp', wizardMode = 'standard', answers = {} } = {}) {
  const mode = wizardMode === 'lite' || wizardMode === 'full' ? wizardMode : 'standard';
  if (mode === 'lite') {
    return {
      mode: 'lite',
      questions: [],
      assumptions: [
        { id: 'ASM-L1', text: 'Прототип для локальной или командной работы без хранения ПДн и платежей.' },
        { id: 'ASM-L2', text: `Тип продукта: ${productType}; базовые тесты и единый SPEC.md формируются автоматически.` },
      ],
      answeredCount: 0,
      totalCount: 0,
      completenessPct: 100,
    };
  }
  const text = String(brief || '');
  const limit = mode === 'full' ? WIZARD_QUESTION_BANK.length : 5;
  const ansMap = answers && typeof answers === 'object' ? new Map(Object.entries(answers)) : new Map();

  const pool = WIZARD_QUESTION_BANK.slice(0, limit).map((q) => {
    const autoDetectedFromBrief = Boolean(text.trim() && q.detectRe.test(text));
    const curAnswer = String(ansMap.get(q.id) || '').trim();
    const recOption = q.options.find((opt) => opt.startsWith(`${q.recommended}:`)) || q.options[0];
    return {
      id: q.id,
      trap: q.trap,
      severity: q.severity,
      text: q.text,
      reason: q.reason,
      options: q.options,
      recommended: q.recommended,
      recommendedOption: recOption,
      answer: curAnswer,
      autoDetectedFromBrief,
    };
  });

  const answeredCount = pool.filter((q) => Boolean(q.answer) || q.autoDetectedFromBrief).length;
  const totalCount = pool.length;
  const completenessPct = totalCount > 0 ? Math.round((answeredCount / totalCount) * 100) : 100;
  return { mode, questions: pool, assumptions: [], answeredCount, totalCount, completenessPct };
}

const RANK_PROFILE = new Map([['Lite', 1], ['Standard', 2], ['Full', 3]]);

function maxProfile(a, b) {
  const ra = RANK_PROFILE.get(a) || 1;
  const rb = RANK_PROFILE.get(b) || 1;
  return ra >= rb ? a : b;
}

export function recommendProjectStack({
  brief = '',
  productType = 'webapp',
  answers = {},
  existingMarkers = {},
  ndaLevel = 'private-cloud-ai-ok',
  toolchain = {},
} = {}) {
  const text = String(brief || '').toLowerCase();
  const ansMap = answers && typeof answers === 'object' ? new Map(Object.entries(answers)) : new Map();
  const profiles = new Set();
  const rationale = [];

  if (productType === 'site') {
    profiles.add('ts-web');
    rationale.push('Тип «Сайт»: выбран ts-web (Vite + TS + тесты).');
  } else if (productType === 'webapp') {
    profiles.add('ts-web');
    profiles.add('py-api');
    rationale.push('Тип «Веб-приложение»: связка ts-web + py-api (FastAPI).');
  } else if (productType === 'service' || productType === 'bot') {
    profiles.add('py-api');
    rationale.push(`Тип «${productType}»: базовый профиль py-api.`);
  } else if (productType === 'mobile') {
    profiles.add('flutter-app');
    rationale.push('Тип «Мобильное»: выбран flutter-app.');
  } else if (productType === 'desktop') {
    profiles.add('ts-web');
    rationale.push('Тип «Desktop»: базовый UI-профиль ts-web.');
  }

  if (/(?:fastapi|python|питон|парс|бот|автоматизац|контент|шопс|vk\b|вк\b|dzen|дзен)/.test(text)) {
    profiles.add('py-api');
  }
  if (/(?:react|vite|spa|интерфейс|дашборд|сайт|лендинг|портал|\bui\b|кабинет)/.test(text)) {
    profiles.add('ts-web');
  }
  if (/(?:polars|duckdb|etl|датасет|выгрузк|аналитик.*данн|csv|xlsx)/.test(text)) {
    profiles.add('py-data');
    rationale.push('Найдены сигналы аналитики/ETL → добавлен py-data.');
  }
  if (/(?:postgres|postgresql|redis|sql\b|миграц|очеред|queue|celery)/.test(text)) {
    profiles.add('db-stack');
    rationale.push('Найдены сигналы БД/очередей → добавлен db-stack.');
  }
  if (/(?:docker|compose|контейнер|\bvps\b|k8s|kubernetes|on-?prem)/iu.test(text) || String(ansMap.get('q_delivery') || '').startsWith('B:')) {
    profiles.add('docker-infra');
    rationale.push('Развёртывание в контейнерах → добавлен docker-infra.');
  }
  if (/(?:flutter|\bios\b|android|мобил)/.test(text)) {
    profiles.add('flutter-app');
  }
  if (/(?:\bgo\b|golang)/.test(text)) {
    profiles.add('go-service');
  }
  if (/(?:\brust\b|tauri|cargo)/.test(text)) {
    profiles.add('rust-service');
  }
  if (/(?:\.net\b|dotnet|csharp|c#|asp\.net)/.test(text)) {
    profiles.add('dotnet-api');
  }

  if (profiles.size === 0) {
    profiles.add('ts-web');
    profiles.add('py-api');
    rationale.push('По умолчанию выбрана универсальная связка ts-web + py-api.');
  }
  if (existingMarkers && existingMarkers.hasPackageJson) {
    profiles.add('ts-web');
  }

  let riskFloor = 'Lite';
  const escalations = [];
  if (/152-?фз|персональн|(?<![a-zа-яё])пдн(?![a-zа-яё])|gdpr|\bpii\b|паспорт|фио/iu.test(text) || String(ansMap.get('q_data_privacy') || '').startsWith('C:')) {
    riskFloor = maxProfile(riskFloor, 'Full');
    escalations.push('R-01: ПДн / 152-ФЗ → Full');
  }
  if (/оплат|плат[её]ж|биллинг|эквайринг|подписк|stripe|юkassa/iu.test(text) || String(ansMap.get('q_monetization') || '').startsWith('B:')) {
    riskFloor = maxProfile(riskFloor, 'Full');
    escalations.push('R-02: Платежи / биллинг → Full');
  }
  if (/автономн.*ии|agentic|агент.*без\s+челов/iu.test(text)) {
    riskFloor = maxProfile(riskFloor, 'Full');
    escalations.push('R-07: Автономный ИИ в проде → Full');
  }
  if (/\bapi\b|webhook|вебхук|oauth|crm|erp|\bvk\b|дзен|telegram/iu.test(text) || String(ansMap.get('q_integrations') || '').startsWith('B:') || String(ansMap.get('q_integrations') || '').startsWith('C:')) {
    riskFloor = maxProfile(riskFloor, 'Standard');
    escalations.push('R-03: Внешние API / интеграции → Standard');
  }
  if (/договор|контракт|sow|заказчик|акт\s+при[её]м/iu.test(text) || String(ansMap.get('q_monetization') || '').startsWith('C:')) {
    riskFloor = maxProfile(riskFloor, 'Standard');
    escalations.push('R-08: Договор / акт приёмки → Standard');
  }
  if (/\bsla\b|\brps\b|99\.9|высоконагруж/iu.test(text)) {
    riskFloor = maxProfile(riskFloor, 'Standard');
    escalations.push('R-04: Прод-нагрузка / SLA → Standard');
  }

  const riskProfile = riskFloor;
  const relAns = String(ansMap.get('q_reliability') || '');
  let tier = riskFloor === 'Full' ? 'C3' : (riskFloor === 'Standard' ? 'C2' : 'C1');
  if (relAns.startsWith('C:')) tier = 'C3';
  else if (relAns.startsWith('B:') && tier === 'C1') tier = 'C2';

  const clientContourSuggested = /договор|контракт|sow|заказчик|клиентск/iu.test(text) || String(ansMap.get('q_monetization') || '').startsWith('C:');

  let designArchetype = 'industrial-precision';
  if (/аналитик|фин|метрик|телеметр|bi\b|доход|бюджет|юнит-экон|комбайн|завод|фабрик/iu.test(text)) {
    designArchetype = 'telemetry-finops';
  } else if (/\bии\b|\bai\b|агент|бот|llm|автоматизац|контент/iu.test(text)) {
    designArchetype = 'ai-agent-workbench';
  } else if (/магазин|каталог|шопс|коммерц|маркетплейс|товар|e-?commerce/iu.test(text)) {
    designArchetype = 'commerce-luxury';
  } else if (/сайт|блог|журнал|медиа|стать|лендинг|контент-платформ/iu.test(text)) {
    designArchetype = 'editorial-magazine';
  } else if (productType === 'mobile') {
    designArchetype = 'clinical-calm';
  }

  const tc = toolchain && typeof toolchain === 'object' ? toolchain : {};
  const toolchainAlerts = [];
  const checkHas = (k) => {
    if (k === 'git') return tc.git === true;
    if (k === 'pwsh') return tc.pwsh === true;
    if (k === 'node') return tc.node === true;
    if (k === 'pnpm') return tc.pnpm === true;
    if (k === 'uv') return tc.uv === true;
    if (k === 'python') return tc.python === true;
    if (k === 'go') return tc.go === true;
    if (k === 'cargo') return tc.cargo === true;
    if (k === 'dotnet') return tc.dotnet === true;
    if (k === 'docker') return tc.docker === true;
    return false;
  };
  const tcChecked = Object.keys(tc).length > 0;
  if (tcChecked) {
    if (!checkHas('git')) {
      toolchainAlerts.push({ level: 'warn', tool: 'git', message: 'Git не найден в PATH — авто-инициализация репозитория будет пропущена.' });
    }
    if (!checkHas('pwsh')) {
      toolchainAlerts.push({ level: 'warn', tool: 'pwsh', message: 'PowerShell 7 (pwsh) не найден в PATH — проверьте установку.' });
    }
    if (profiles.has('ts-web') && !checkHas('node')) {
      toolchainAlerts.push({ level: 'warn', tool: 'node', message: 'Для ts-web нужен Node.js 22+.' });
    }
    if (profiles.has('ts-web') && !checkHas('pnpm')) {
      toolchainAlerts.push({ level: 'info', tool: 'pnpm', message: 'pnpm не найден — можно установить через corepack enable pnpm.' });
    }
    if (profiles.has('py-api') || profiles.has('py-data')) {
      if (!checkHas('python') && checkHas('uv')) {
        toolchainAlerts.push({ level: 'info', tool: 'uv', message: 'python не в PATH, но установлен uv — окружение Python 3.12 создаётся автоматически.' });
      } else if (!checkHas('python') && !checkHas('uv')) {
        toolchainAlerts.push({ level: 'warn', tool: 'uv', message: 'Для Python-профилей установите uv или Python 3.12.' });
      }
    }
    if (profiles.has('go-service') && !checkHas('go')) {
      toolchainAlerts.push({ level: 'warn', tool: 'go', message: 'Go 1.23+ не найден в PATH.' });
    }
    if (profiles.has('rust-service') && !checkHas('cargo')) {
      toolchainAlerts.push({ level: 'warn', tool: 'cargo', message: 'Rust / Cargo не найден в PATH.' });
    }
    if (profiles.has('dotnet-api') && !checkHas('dotnet')) {
    toolchainAlerts.push({ level: 'warn', tool: 'dotnet', message: '.NET SDK 9.0 не найден в PATH.' });
    }
    if ((profiles.has('docker-infra') || profiles.has('db-stack')) && !checkHas('docker')) {
      toolchainAlerts.push({ level: 'info', tool: 'docker', message: 'Docker не найден — Compose-конфиги создадутся, запуск возможен после установки Docker.' });
    }
  }

  if (ndaLevel === 'strict-local-only') {
    rationale.push('Режим NDA strict-local-only: облачные ИИ отключены для данных проекта.');
  }

  const orderedProfiles = DF_PROFILES.filter((p) => profiles.has(p));
  return {
    profiles: orderedProfiles,
    tier,
    riskProfile,
    riskFloor,
    escalations,
    designArchetype,
    rationale,
    toolchainAlerts,
    clientContourSuggested,
  };
}

function sanitizeSpecSentence(raw, fallback) {
  const cleaned = String(raw || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\u0000-\u001f]/g, '')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, 220);
}

export function generateWizardSpecMarkdown({
  displayTitle = '',
  slug = 'project',
  brief = '',
  productType = 'webapp',
  profiles = [],
  tier = 'C2',
  riskProfile = 'Standard',
  ndaLevel = 'private-cloud-ai-ok',
  answers = {},
  referenceDocs = [],
  donorPaths = [],
  createdDate = '2026-12-29',
} = {}) {
  const title = sanitizeSpecSentence(displayTitle || slug, slug);
  const covTarget = tier === 'C3' ? 90 : (tier === 'C2' ? 80 : 70);
  const profList = Array.isArray(profiles) && profiles.length ? profiles.join(', ') : 'пустой каркас';
  const briefSummary = sanitizeSpecSentence(brief, `Продукт «${title}» (тип: ${productType}).`);
  const ansCount = answers && typeof answers === 'object' ? Object.keys(answers).filter((k) => Boolean(answers[k])).length : 0;
  const refs = Array.isArray(referenceDocs) ? referenceDocs.map((r) => sanitizeSpecSentence(r, '')).filter(Boolean).slice(0, 8) : [];
  const donors = Array.isArray(donorPaths) ? donorPaths.map((d) => sanitizeSpecSentence(d, '')).filter(Boolean).slice(0, 6) : [];

  const lines = [
    `# SPEC — ${title} (\`${slug}\`)`,
    '',
    `- **Дата:** ${sanitizeSpecSentence(createdDate, '2026-12-29')}`,
    `- **Профиль риска:** ${riskProfile}`,
    `- **Tier надёжности:** ${tier}`,
    `- **NDA-режим:** ${ndaLevel}`,
    `- **Целевые профили DF:** ${profList}`,
    `- **Краткий контекст:** ${briefSummary}`,
    `- **Заполнено ответов интервью:** ${ansCount}`,
    '',
    '## Функциональные требования',
    '',
    '### REQ-001 — Базовый рабочий сценарий MVP',
    '- **Приоритет:** Must',
    `- **Описание:** Когда пользователь запускает продукт «${title}», система ДОЛЖНА выполнять ключевой сценарий со временем отклика не более 300 мс на 95-м перцентиле и фиксировать результат операции в локальном хранилище.`,
    '- **Критерий приёмки:** AC-001 (`@REQ-001` в `spec/acceptance/01-core-journey.feature`).',
    '',
    '### REQ-002 — Валидация входных данных и обработка отказов',
    '- **Приоритет:** Must',
    '- **Описание:** Если входные данные пусты, содержат недопустимые символы или превышают лимит 10000 символов, система ДОЛЖНА отклонить запрос с кодом ошибки 400 и вернуть структурированное сообщение без потери состояния пользователя.',
    '- **Критерий приёмки:** AC-002 (`@REQ-002` @negative).',
    '',
    '### REQ-003 — Управление конфигурацией и параметрами',
    '- **Приоритет:** Should',
    '- **Описание:** Система ДОЛЖНА сохранять пользовательские настройки в версионированном файле конфигурации и отклонять неизвестные ключи с сохранением предыдущей валидной версии.',
    '- **Критерий приёмки:** AC-003 (`@REQ-003`).',
    '',
    '### REQ-004 — Экспорт отчёта и трассировка операций',
    '- **Приоритет:** Should',
    '- **Описание:** Когда пользователь запрашивает выгрузку результата, система ДОЛЖНА сформировать структурированный отчёт за время не более 2000 мс с отметкой времени UTC и контрольной суммой SHA-256.',
    '- **Критерий приёмки:** AC-004.',
    '',
    '### REQ-005 — Расширяемость и режимы фильтрации',
    '- **Приоритет:** Could',
    '- **Описание:** Когда список записей превышает 20 элементов, система ДОЛЖНА поддерживать фильтрацию по статусу и поиск подстроки с временем реакции не более 150 мс.',
    '- **Критерий приёмки:** AC-005.',
    '',
    '## Нефункциональные требования',
    '',
    '### NFR-001 — Производительность и стабильность',
    '- **Приоритет:** Should',
    `- **Описание:** Система ДОЛЖНА обеспечивать доступность 99.5% в рабочие часы и покрытие автоматическими тестами не ниже ${covTarget}% для выбранного уровня ${tier}.`,
    '- **Критерий приёмки:** CI-гейт и отчёт покрытия.',
    '',
    '### NFR-002 — Базовая безопасность OWASP ASVS L1',
    '- **Приоритет:** Must',
    '- **Описание:** Система ДОЛЖНА исключать хранение секретов, токенов и паролей в исходном коде, логах и файлах спецификации, редактируя чувствительные значения до записи на диск.',
    '- **Критерий приёмки:** Автоматический скан секретов и тесты редактирования.',
    '',
    '### NFR-003 — Наблюдаемость и журналирование ошибок',
    '- **Приоритет:** Could',
    '- **Описание:** Когда возникает непредвиденный сбой, система ДОЛЖНА записывать структурированное событие с кодом ошибки, меткой времени UTC и идентификатором операции без утечки стека клиенту.',
    '- **Критерий приёмки:** Проверка формата логов при симуляции отказа.',
    '',
    '## Допущения (Assumptions)',
    '',
    '### ASM-001 — Локальное окружение разработки',
    '- **Владелец:** Владелец проекта',
    '- **Verify:** Preflight-проверка в Мастере создания проекта до первого запуска сборки',
    '- **Impact:** Недостающие CLI-инструменты блокируют локальные тесты до их установки',
    '',
    '### ASM-002 — Источники и внешние ограничения',
    '- **Владелец:** Техлид',
    '- **Verify:** Проверка контрактов и условий использования сторонних сервисов перед этапом M1',
    '- **Impact:** Изменение лимитов или правил внешнего API требует выпуска CR-NNN',
    '',
    '## Внешние ограничения',
    '',
    `- **NDA и приватность:** ${ndaLevel === 'strict-local-only' ? 'Запрещена передача кода, брифа и данных во внешние облачные ИИ-сервисы (strict-local-only).' : `Режим ${ndaLevel} — соблюдаются политики безопасности DF V.2.`}`,
  ];

  if (refs.length) {
    lines.push(`- **Справочные материалы (${refs.length}):** ${refs.join('; ')}`);
  }
  if (donors.length) {
    lines.push(`- **База / доноры для сверки (${donors.length}):** ${donors.join('; ')}`);
  }

  lines.push(
    '',
    '## Out-of-Scope / Не входит в поставку',
    '',
    '- Реализация обхода CAPTCHA, защитных ограничений или недокументированных API.',
    '- Хранение открытых API-ключей, токенов доступа и паролей в репозитории или базе спецификаций.',
    '- Автоматическая публикация во внешние прод-среды без явного подтверждения владельца.',
    '',
  );

  return lines.join('\n');
}

export function generateWizardAcceptanceFeature({
  displayTitle = '',
  slug = 'project',
} = {}) {
  const title = sanitizeSpecSentence(displayTitle || slug, slug);
  return [
    '# language: ru',
    `Функционал: Базовые сценарии «${title}» (${slug})`,
    '',
    '  @REQ-001 @smoke',
    '  Сценарий: Успешное выполнение ключевого сценария MVP',
    '    Дано система запущена с валидной конфигурацией',
    '    Когда пользователь выполняет базовое действие с корректными данными',
    '    Тогда операция завершается со статусом успеха за время не более 300 мс',
    '',
    '  @REQ-002 @negative @boundary',
    '  Сценарий: Отказ при пустых или некорректных входных данных',
    '    Дано система запущена и готова к приёму запросов',
    '    Когда пользователь отправляет пустой запрос или строку длиннее 10000 символов',
    '    Тогда система возвращает ошибку 400 с понятным сообщением и сохраняет предыдущее состояние',
    '',
    '  @REQ-003',
    '  Сценарий: Сохранение валидной конфигурации',
    '    Дано открыты настройки проекта',
    '    Когда пользователь обновляет допустимый параметр конфигурации',
    '    Тогда новое значение сохраняется и действует после повторного открытия',
    '',
    '  @REQ-002 @negative @error',
    '  Сценарий: Защита от неизвестного ключа конфигурации',
    '    Дано существует валидный файл конфигурации',
    '    Когда поступает обновление с неизвестным параметром',
    '    Тогда система отклоняет изменение и оставляет предыдущую конфигурацию без повреждений',
    '',
  ].join('\n');
}

export function generateWizardAdrMarkdown({
  displayTitle = '',
  slug = 'project',
  profiles = [],
  tier = 'C2',
  riskProfile = 'Standard',
  ndaLevel = 'private-cloud-ai-ok',
  rationale = [],
  toolchainAlerts = [],
  createdDate = '2026-12-29',
} = {}) {
  const title = sanitizeSpecSentence(displayTitle || slug, slug);
  const profText = Array.isArray(profiles) && profiles.length ? profiles.join(', ') : 'empty (без шаблонных профилей)';
  const reasons = Array.isArray(rationale) && rationale.length
    ? rationale.map((r) => `- ${r}`)
    : ['- Стек выбран владельцем проекта в Мастере создания проекта.'];
  const tcLines = Array.isArray(toolchainAlerts) && toolchainAlerts.length
    ? toolchainAlerts.map((a) => `- [${String(a.level || 'info').toUpperCase()}] \`${a.tool}\`: ${a.message}`)
    : ['- Все базовые инструменты для выбранного стека готовы или не требуются.'];

  return [
    `# ADR-0001: Выбор стека и уровня надёжности для «${title}»`,
    '',
    `- **Статус:** Accepted`,
    `- **Дата:** ${sanitizeSpecSentence(createdDate, '2026-12-29')}`,
    `- **Проект:** \`${slug}\``,
    `- **Профили DF:** \`${profText}\``,
    `- **Tier / Risk Profile / NDA:** \`${tier}\` / \`${riskProfile}\` / \`${ndaLevel}\``,
    '',
    '## Контекст',
    '',
    `Проект «${title}» инициализирован через Мастер создания проекта DF V.2. Требуется зафиксировать базовый стек, границы риска и правила приватности до начала разработки MVP.`,
    '',
    '## Решение',
    '',
    ...reasons,
    '',
    '## Последствия',
    '',
    `- Минимальная планка покрытия тестами закрепляется на уровне Tier \`${tier}\`.`,
    `- Политика работы с ИИ и данными подчиняется режиму \`${ndaLevel}\`.`,
    '- Любое изменение стека после утверждения Baseline (G4) оформляется отдельным ADR и CR-NNN.',
    '',
    '## Заметки по локальному окружению (Toolchain)',
    '',
    ...tcLines,
    '',
  ].join('\n');
}

export function generateWizardStarterTasks({
  displayTitle = '',
  slug = 'project',
  profiles = [],
  tier = 'C2',
  hasUi = true,
  hasSpec = true,
  createdDate = '2026-12-29',
} = {}) {
  const title = sanitizeSpecSentence(displayTitle || slug, slug);
  const profText = Array.isArray(profiles) && profiles.length ? profiles.join(', ') : 'empty';
  const uiTaskId = 'T-003';
  const uiTitle = hasUi ? 'Базовый UI-экран, состояния и приёмка' : 'CLI / API приёмочные сценарии и smoke-проверка';
  const uiFile = hasUi ? 'T-003-ui-and-acceptance.md' : 'T-003-cli-and-acceptance.md';

  const cards = [
    {
      id: 'T-001',
      filename: 'T-001-walking-skeleton.md',
      title: 'Walking Skeleton и CI-каркас',
      content: [
        `# T-001 — Walking Skeleton и CI-каркас (${title})`,
        '',
        '- **Статус:** todo',
        `- **Создано:** ${createdDate}`,
        `- **Профили:** ${profText} · Tier ${tier}`,
        `- **Спецификация:** ${hasSpec ? 'spec/SPEC.md (REQ-001)' : 'spec/BRIEF.md'}`,
        '',
        '## Критерий готовности',
        '- Репозиторий инициализирован, локальный запуск и smoke-тест проходят без ошибок.',
        '- Все обязательные проверки окружения зафиксированы в `docs/adr/0001-stack-selection.md`.',
        '',
      ].join('\n'),
    },
    {
      id: 'T-002',
      filename: 'T-002-core-domain-and-contracts.md',
      title: 'Доменная логика, контракты и валидация',
      content: [
        `# T-002 — Доменная логика, контракты и валидация (${title})`,
        '',
        '- **Статус:** todo',
        `- **Создано:** ${createdDate}`,
        `- **Связь с ТЗ:** REQ-001, REQ-002, REQ-003`,
        '',
        '## Критерий готовности',
        '- Реализованы схемы входных/выходных данных и валидация с негативными тестами.',
        '- Секреты и чувствительные поля исключены из логов и артефактов.',
        '',
      ].join('\n'),
    },
    {
      id: uiTaskId,
      filename: uiFile,
      title: uiTitle,
      content: [
        `# ${uiTaskId} — ${uiTitle} (${title})`,
        '',
        '- **Статус:** todo',
        `- **Создано:** ${createdDate}`,
        '- **Связь с ТЗ:** REQ-001..REQ-004, `spec/acceptance/01-core-journey.feature`',
        '',
        '## Критерий готовности',
        hasUi
          ? '- Поддержаны состояния `default`, `loading`, `empty`, `error`, `focus-visible`, `disabled`, `success` и пройдены проверки дизайн-системы.'
          : '- Все позитивные и негативные сценарии из `01-core-journey.feature` проходят в автоматическом прогоне.',
        '',
      ].join('\n'),
    },
  ];

  const indexMd = [
    `# Задачи проекта — ${title}`,
    '',
    `Сгенерировано Мастером создания проекта DF V.2 (\`${slug}\`, ${createdDate}).`,
    '',
    '| ID | Статус | Задача | Карточка |',
    '|---|---|---|---|',
    ...cards.map((c) => `| ${c.id} | todo | ${c.title} | [${c.filename}](${c.filename}) |`),
    '',
  ].join('\n');

  return { indexMd, cards };
}

export function generateWizardUiSpec({
  slug = 'project',
  archetype = 'industrial-precision',
  directionLockId = '',
} = {}) {
  const safeSlug = validateProjectSlug(slug).ok ? slug : slugifyProjectName(slug);
  return {
    schema_id: 'design.uispec.v1',
    project_id: safeSlug,
    direction_lock_id: String(directionLockId || `dna-lock-${safeSlug}`).slice(0, 80),
    archetype: String(archetype || 'industrial-precision'),
    rights_status: 'local-svg',
    locales: ['ru', 'en', 'ar'],
    declared_states: ['default', 'loading', 'empty', 'error', 'focus-visible', 'disabled', 'success'],
    routes: [
      {
        id: 'home',
        path: '/',
        nav_depth: 2,
        card_nesting_depth: 2,
        zones: [
          {
            zone_id: 'primary-workspace',
            primary_cta_count: 1,
            primary_cta_label: 'Начать работу',
            components: ['primary-button'],
          },
        ],
      },
    ],
  };
}

export function buildWizardFileTreePreview({
  slug = 'project',
  profiles = [],
  clientContour = false,
  hasBrief = true,
  hasSpec = true,
  hasUi = true,
  hasAdr = true,
  hasTasks = true,
} = {}) {
  const coreFiles = ['.df-project-meta.json', '.df-design-dna.json', '.gitignore', '.editorconfig', '.gitattributes'];
  if (profiles.length > 0) {
    coreFiles.push('AGENTS.md', 'mise.toml', '.github/workflows/ci.yml', 'plan/lifecycle-state.json');
  }
  const specFiles = [];
  if (hasBrief) specFiles.push('spec/BRIEF.md');
  if (hasSpec) {
    specFiles.push('spec/SPEC.md', 'spec/acceptance/01-core-journey.feature', '.df-spec-studio.json', 'intake/wizard-manifest.v1.json');
  }
  const designFiles = ['design/design-dna.json', 'design/design-brief.json', 'design/ux-states.json'];
  if (hasUi) designFiles.push('design/design-uispec.json');

  const docsTasksFiles = [];
  if (hasAdr) docsTasksFiles.push('docs/adr/0001-stack-selection.md');
  if (hasTasks) {
    docsTasksFiles.push(
      'tasks/INDEX.md',
      'tasks/T-001-walking-skeleton.md',
      'tasks/T-002-core-domain-and-contracts.md',
      hasUi ? 'tasks/T-003-ui-and-acceptance.md' : 'tasks/T-003-cli-and-acceptance.md',
    );
  }
  if (clientContour) {
    docsTasksFiles.push('client/SOW.md', 'client/offer.md', 'client/change-order.md', 'client/acceptance-act.md');
  }

  const stackFiles = [];
  for (const pr of profiles) {
    if (pr === 'ts-web') stackFiles.push('package.json', 'tsconfig.json', 'src/main.ts');
    else if (pr === 'py-api') stackFiles.push('pyproject.toml', 'src/app.py', 'tests/test_health.py');
    else if (pr === 'go-service') stackFiles.push('go.mod', 'cmd/server/main.go');
    else if (pr === 'flutter-app') stackFiles.push('pubspec.yaml', 'lib/main.dart');
    else if (pr === 'docker-infra') stackFiles.push('Dockerfile', 'compose.dev.yaml');
    else if (pr === 'rust-service') stackFiles.push('Cargo.toml', 'src/main.rs');
    else if (pr === 'dotnet-api') stackFiles.push(`${slug}.csproj`, 'Program.cs');
    else if (pr === 'py-data') stackFiles.push('pyproject.toml', 'src/pipeline.py');
    else if (pr === 'db-stack') stackFiles.push('compose.data.yaml', 'migrations/001_init.sql');
  }

  const groups = [
    { id: 'core', label: 'Корень и управление DF', files: coreFiles },
    { id: 'spec', label: 'Спецификация и приёмка', files: specFiles },
    { id: 'design', label: 'DF Design Studio (DNA & UI Spec)', files: designFiles },
    { id: 'docs', label: 'ADR, задачи и контур', files: docsTasksFiles },
    ...(stackFiles.length ? [{ id: 'stack', label: 'Каркас стека', files: [...new Set(stackFiles)] }] : []),
  ].filter((g) => g.files.length > 0);

  const totalFiles = groups.reduce((acc, g) => acc + g.files.length, 0);
  return { totalFiles, groups };
}

export function evaluateWizardReadiness({
  preflight = null,
  slug = '',
  displayTitle = '',
  profiles = [],
  preset = 'webapp',
  githubParsed = { ok: true, empty: true, slug: '' },
  brief = '',
  ndaLevel = 'private-cloud-ai-ok',
  riskProfile = 'Standard',
  riskFloor = 'Lite',
  designArchetype = 'industrial-precision',
  specLintScore = null,
} = {}) {
  const blockers = [];
  const warnings = [];
  const checks = [];

  const slugCheck = validateProjectSlug(slug);
  if (!slugCheck.ok) {
    blockers.push(`Некорректный slug «${slug}» (ожидается строчный ASCII: ${slugCheck.suggestedSlug}).`);
    checks.push({ id: 'slug', label: 'ASCII slug', status: 'fail', detail: slugCheck.suggestedSlug });
  } else {
    checks.push({ id: 'slug', label: 'ASCII slug', status: 'pass', detail: slug });
  }

  if (preflight && Array.isArray(preflight.blockers)) {
    for (const b of preflight.blockers) blockers.push(String(b));
  }
  if (preflight && Array.isArray(preflight.warnings)) {
    for (const w of preflight.warnings) warnings.push(String(w));
  }

  if (!githubParsed || !githubParsed.ok) {
    blockers.push('Некорректный формат GitHub-репозитория (нужен owner/repo или URL github.com).');
    checks.push({ id: 'github', label: 'GitHub origin', status: 'fail', detail: 'Некорректный формат' });
  } else if (githubParsed.empty) {
    checks.push({ id: 'github', label: 'GitHub origin', status: 'warn', detail: 'Не привязан (можно позже)' });
  } else {
    checks.push({ id: 'github', label: 'GitHub origin', status: 'pass', detail: githubParsed.slug });
  }

  const profCount = Array.isArray(profiles) ? profiles.length : 0;
  if (profCount === 0 && preset !== 'empty') {
    warnings.push('Не выбран ни один профиль стека — будет создан пустой каркас.');
    checks.push({ id: 'stack', label: 'Профили стека', status: 'warn', detail: '0 профилей' });
  } else {
    checks.push({ id: 'stack', label: 'Профили стека', status: 'pass', detail: profCount ? profiles.join(', ') : 'empty' });
  }

  const briefLen = String(brief || '').trim().length;
  if (briefLen < 12) {
    warnings.push('Бриф короче 12 символов — SPEC.md будет базовым шаблоном.');
    checks.push({ id: 'brief', label: 'Стартовый бриф', status: 'warn', detail: 'Краткий/пустой' });
  } else {
    checks.push({ id: 'brief', label: 'Стартовый бриф', status: 'pass', detail: `${briefLen} симв.` });
  }

  const rpRank = RANK_PROFILE.get(riskProfile) || 2;
  const rfRank = RANK_PROFILE.get(riskFloor) || 1;
  if (rpRank < rfRank) {
    warnings.push(`Выявлен riskFloor=${riskFloor}, рекомендуется повысить Risk Profile с ${riskProfile}.`);
    checks.push({ id: 'risk', label: 'Risk Profile', status: 'warn', detail: `${riskProfile} < ${riskFloor}` });
  } else {
    checks.push({ id: 'risk', label: 'Risk Profile', status: 'pass', detail: `${riskProfile} (floor: ${riskFloor})` });
  }

  if (specLintScore !== null && Number.isFinite(Number(specLintScore))) {
    const sc = Number(specLintScore);
    if (sc < 80) {
      warnings.push(`Spec Linter оценка ${sc}/100 ниже целевого порога.`);
      checks.push({ id: 'spec', label: 'Spec Linter', status: 'warn', detail: `${sc}/100` });
    } else {
      checks.push({ id: 'spec', label: 'Spec Linter', status: 'pass', detail: `${sc}/100` });
    }
  }

  if (ndaLevel === 'strict-local-only') {
    warnings.push('Активен режим strict-local-only: не отправляйте файлы проекта в облачные ИИ.');
  }

  checks.push({
    id: 'dna',
    label: 'Design Studio DNA',
    status: designArchetype ? 'pass' : 'warn',
    detail: designArchetype || 'не выбран',
  });
  checks.push({
    id: 'title',
    label: 'Название проекта',
    status: String(displayTitle || '').trim() ? 'pass' : 'warn',
    detail: String(displayTitle || '').trim() || slug,
  });

  const passCount = checks.filter((c) => c.status === 'pass').length;
  const score = checks.length > 0 ? Math.max(0, Math.round((passCount / checks.length) * 100) - blockers.length * 15) : 100;
  const status = blockers.length > 0 ? 'blocked' : (warnings.length > 0 ? 'warn' : 'ready');

  return { status, score: Math.max(0, Math.min(100, score)), blockers, warnings, checks };
}
