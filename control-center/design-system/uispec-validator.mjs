/**
 * 7-Pass Deterministic UI Spec AST Validator (observation -> impact -> evidence -> action).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let cachedDefaultRegistry = null;
function getDefaultRegistry() {
  if (!cachedDefaultRegistry) {
    const regPath = path.join(HERE, 'registry.json');
    cachedDefaultRegistry = fs.existsSync(regPath)
      ? JSON.parse(fs.readFileSync(regPath, 'utf8'))
      : { components: [] };
  }
  return cachedDefaultRegistry;
}

const REQUIRED_DATA_STATES = ['default', 'loading', 'empty', 'error'];
const ALLOWED_DECLARED_STATES = new Set([
  'default', 'hover', 'active', 'focus-visible', 'disabled',
  'loading', 'empty', 'error', 'partial', 'success',
  'no-permission', 'offline', 'stale', 'optimistic', 'rate-limited',
]);
const ALLOWED_RIGHTS_STATUS = new Set(['cleared', 'verified', 'local-svg', 'unknown', 'restricted']);
const ROOT_KEYS = new Set(['$schema', 'schema_id', 'project_id', 'direction_lock_id', 'archetype', 'rights_status', 'locales', 'declared_states', 'routes']);
const ROUTE_KEYS = new Set(['id', 'path', 'nav_depth', 'card_nesting_depth', 'zones']);
const ZONE_KEYS = new Set(['zone_id', 'primary_cta_count', 'primary_cta_label', 'components']);
const STOP_WORDS_RE = /(?:бесшовн|революционн|синерг|next-gen ai-powered|lorem ipsum)/i;

function finding(pass, pathStr, severity, observation, impact, action) {
  return { pass, evidence: pathStr, severity, observation, impact, action };
}

export function validateUiSpec(uiSpec, { dna = null, registry = null } = {}) {
  const issues = [];
  const effectiveRegistry = registry || getDefaultRegistry();
  const regMap = new Map((effectiveRegistry?.components || []).map((c) => [c.id, c]));

  // Pass 1: Schema & structural shape (exact parity with contracts/design.uispec.v1.schema.json)
  if (!uiSpec || typeof uiSpec !== 'object' || Array.isArray(uiSpec) || uiSpec.schema_id !== 'design.uispec.v1') {
    issues.push(finding(1, '$.schema_id', 'blocker', 'Неверный или отсутствующий schema_id (ожидается design.uispec.v1)', 'Невозможно гарантировать контракт экрана', 'Укажите schema_id: "design.uispec.v1"'));
  }
  if (!uiSpec || typeof uiSpec.project_id !== 'string' || uiSpec.project_id.length < 1) {
    issues.push(finding(1, '$.project_id', 'blocker', 'Отсутствует обязательный project_id', 'Нарушает схему design.uispec.v1', 'Укажите непустую строку project_id'));
  }
  if (!uiSpec || typeof uiSpec.direction_lock_id !== 'string' || uiSpec.direction_lock_id.length < 1) {
    issues.push(finding(1, '$.direction_lock_id', 'blocker', 'Отсутствует обязательный direction_lock_id', 'Нет трассировки к решению G4 (схема design.uispec.v1)', 'Укажите direction_lock_id из design-dna.json'));
  }
  if (uiSpec && typeof uiSpec === 'object' && !Array.isArray(uiSpec)) {
    for (const k of Object.keys(uiSpec)) {
      if (!ROOT_KEYS.has(k)) {
        issues.push(finding(1, `$.${k}`, 'blocker', `Неизвестное поле "${k}" в корне UI Spec`, 'Схема design.uispec.v1 запрещает additionalProperties', `Удалите лишнее поле "${k}"`));
      }
    }
  }
  if (!Array.isArray(uiSpec?.routes) || uiSpec.routes.length === 0) {
    issues.push(finding(1, '$.routes', 'blocker', 'Отсутствует список маршрутов (routes)', 'Нет экранной структуры для сборки', 'Добавьте минимум один маршрут в routes[]'));
  }

  // Pass 2: Registry & component maturity
  const routes = Array.isArray(uiSpec?.routes) ? uiSpec.routes : [];
  routes.forEach((route, rIdx) => {
    const rPath = `$.routes[${rIdx}]`;
    if (route && typeof route === 'object' && !Array.isArray(route)) {
      for (const k of Object.keys(route)) {
        if (!ROUTE_KEYS.has(k)) {
          issues.push(finding(1, `${rPath}.${k}`, 'blocker', `Неизвестное поле "${k}" в маршруте`, 'Схема design.uispec.v1 запрещает additionalProperties', `Удалите лишнее поле "${k}"`));
        }
      }
    }
    if (typeof route?.id !== 'string' || route.id.length < 1) {
      issues.push(finding(1, `${rPath}.id`, 'blocker', 'Отсутствует обязательный route.id', 'Нарушает схему design.uispec.v1', 'Укажите непустую строку id'));
    }
    if (typeof route?.path !== 'string' || route.path.length < 1) {
      issues.push(finding(1, `${rPath}.path`, 'blocker', 'Отсутствует обязательный route.path', 'Нарушает схему design.uispec.v1', 'Укажите непустую строку path'));
    }
    // Pass 3: Composition & IA depth (<= 3 levels, integer)
    if (typeof route?.nav_depth !== 'number' || !Number.isInteger(route.nav_depth) || route.nav_depth < 1 || route.nav_depth > 3) {
      issues.push(finding(3, `${rPath}.nav_depth`, 'blocker', `Глубина навигации ${route?.nav_depth} выходит за лимит integer 1..3`, 'Нарушает Правило 7 IA (<= 3 уровней)', 'Укажите целое число от 1 до 3'));
    }
    if (route?.card_nesting_depth !== undefined && (typeof route.card_nesting_depth !== 'number' || !Number.isInteger(route.card_nesting_depth) || route.card_nesting_depth < 0 || route.card_nesting_depth > 2)) {
      issues.push(finding(3, `${rPath}.card_nesting_depth`, 'blocker', `Вложенность карточек ${route.card_nesting_depth} выходит за лимит integer 0..2`, 'Создаёт матрёшку контейнеров (DS-SLOP-04)', 'Укажите целое число от 0 до 2'));
    }

    const zones = Array.isArray(route?.zones) ? route.zones : [];
    if (zones.length === 0) {
      issues.push(finding(3, `${rPath}.zones`, 'blocker', 'У маршрута отсутствуют зоны (zones)', 'Пустая композиция экрана', 'Объявите хотя бы одну зону в zones[]'));
    }
    zones.forEach((zone, zIdx) => {
      const zPath = `${rPath}.zones[${zIdx}]`;
      if (zone && typeof zone === 'object' && !Array.isArray(zone)) {
        for (const k of Object.keys(zone)) {
          if (!ZONE_KEYS.has(k)) {
            issues.push(finding(1, `${zPath}.${k}`, 'blocker', `Неизвестное поле "${k}" в зоне`, 'Схема design.uispec.v1 запрещает additionalProperties', `Удалите лишнее поле "${k}"`));
          }
        }
      }
      if (typeof zone?.zone_id !== 'string' || zone.zone_id.length < 1) {
        issues.push(finding(1, `${zPath}.zone_id`, 'blocker', 'Отсутствует обязательный zone.zone_id', 'Нарушает схему design.uispec.v1', 'Укажите непустую строку zone_id'));
      }
      // Pass 4: UX hierarchy (<= 1 primary CTA per zone, integer) + CTA label length
      if (typeof zone?.primary_cta_count !== 'number' || !Number.isInteger(zone.primary_cta_count) || zone.primary_cta_count < 0 || zone.primary_cta_count > 1) {
        issues.push(finding(4, `${zPath}.primary_cta_count`, 'blocker', `В зоне объявлено ${zone?.primary_cta_count} primary CTA (допустимо integer 0..1)`, 'Пользователь теряет главное действие (Правило 7)', 'Оставьте целое 0 или 1 primary CTA на зону'));
      }
      if (zone?.primary_cta_label !== undefined) {
        if (typeof zone.primary_cta_label !== 'string' || zone.primary_cta_label.length < 1 || zone.primary_cta_label.length > 64) {
          issues.push(finding(4, `${zPath}.primary_cta_label`, 'blocker', 'Текст кнопки primary_cta_label должен быть строкой длиной 1..64', 'Нарушает схему design.uispec.v1', 'Задайте непустой label длиной не более 64 символов'));
        } else if (zone.primary_cta_label.length > 28) {
          issues.push(finding(4, `${zPath}.primary_cta_label`, 'warn', `Текст кнопки "${zone.primary_cta_label}" длиннее 28 символов`, 'Ломает компактность и расширение текста +35%', 'Сократите до формулы «глагол + объект» (<= 28 симв.)'));
        }
      }
      const comps = Array.isArray(zone?.components) ? zone.components : [];
      comps.forEach((compId, cIdx) => {
        const comp = regMap.get(compId);
        if (!comp) {
          issues.push(finding(2, `${zPath}.components[${cIdx}]`, 'blocker', `Незарегистрированный компонент "${compId}"`, 'ИИ пытается выдумать несуществующий компонент', 'Выберите стабильный компонент из registry.json'));
        } else if (comp.maturity === 'draft' || comp.maturity === 'deprecated') {
          issues.push(finding(2, `${zPath}.components[${cIdx}]`, 'blocker', `Компонент "${compId}" имеет статус maturity="${comp.maturity}"`, 'Нестабильные и устаревшие компоненты запрещены в генерации', 'Замените на компонент со статусом stable или candidate'));
        }
      });
    });
  });

  // Pass 4b & Pass 5: Mandatory states + enum/uniqueness + 10 locales / RTL readiness
  const declaredArr = Array.isArray(uiSpec?.declared_states) ? uiSpec.declared_states : [];
  const declaredStates = new Set();
  for (const st of declaredArr) {
    if (typeof st !== 'string' || !ALLOWED_DECLARED_STATES.has(st)) {
      issues.push(finding(4, '$.declared_states', 'blocker', `Недопустимое состояние "${st}" в declared_states`, 'Нарушает enum схемы design.uispec.v1', 'Используйте только допустимые значения declared_states'));
    } else if (declaredStates.has(st)) {
      issues.push(finding(4, '$.declared_states', 'blocker', `Дублирующееся состояние "${st}" в declared_states`, 'Схема требует uniqueItems', `Удалите дубликат "${st}"`));
    }
    declaredStates.add(st);
  }
  for (const reqState of REQUIRED_DATA_STATES) {
    if (!declaredStates.has(reqState)) {
      issues.push(finding(4, '$.declared_states', 'blocker', `Не объявлено обязательное состояние "${reqState}"`, 'Нарушает контракт полноты состояний (Правило 7)', `Добавьте "${reqState}" в declared_states`));
    }
  }
  if (uiSpec?.archetype !== undefined && (typeof uiSpec.archetype !== 'string' || uiSpec.archetype.length < 1)) {
    issues.push(finding(1, '$.archetype', 'blocker', 'Поле archetype должно быть непустой строкой', 'Нарушает схему design.uispec.v1', 'Укажите непустую строку archetype'));
  }
  if (uiSpec?.locales !== undefined) {
    if (!Array.isArray(uiSpec.locales) || !uiSpec.locales.every((l) => typeof l === 'string' && l.length >= 2)) {
      issues.push(finding(5, '$.locales', 'blocker', 'Поле locales должно быть массивом строк длиной >= 2', 'Нарушает схему design.uispec.v1', 'Укажите коды локалей, например ["ru", "en", "ar"]'));
    } else if (!uiSpec.locales.includes('ar')) {
      issues.push(finding(5, '$.locales', 'warn', 'В списке локалей отсутствует "ar" (RTL)', 'Требуется архитектура под 10 локалей Правила 15', 'Добавьте поддержку "ar" RTL и <bdi> изоляции'));
    }
  }

  // Pass 6: Direction Lock against Design DNA
  if (dna && dna.direction_lock) {
    if (uiSpec?.archetype && uiSpec.archetype !== dna.archetype) {
      issues.push(finding(6, '$.archetype', 'blocker', `Нарушен Direction Lock: UI Spec "${uiSpec.archetype}" != DNA "${dna.archetype}"`, 'Экран дрейфует от утверждённого на G4 направления', `Приведите archetype в соответствие с "${dna.archetype}"`));
    }
  }

  // Pass 7: Anti-Slop & IP Rights policy
  if (uiSpec?.rights_status !== undefined) {
    if (typeof uiSpec.rights_status !== 'string' || !ALLOWED_RIGHTS_STATUS.has(uiSpec.rights_status)) {
      issues.push(finding(7, '$.rights_status', 'blocker', `Недопустимый rights_status "${uiSpec.rights_status}"`, 'Нарушает enum схемы design.uispec.v1', 'Укажите cleared, verified или local-svg'));
    } else if (uiSpec.rights_status === 'unknown' || uiSpec.rights_status === 'restricted') {
      issues.push(finding(7, '$.rights_status', 'blocker', `Неподтверждённые или ограниченные права на ассет (rights_status: ${uiSpec.rights_status})`, 'Блокирует релиз по политике IP', 'Замените на cleared ассет или локальный SVG'));
    }
  }
  if (STOP_WORDS_RE.test(JSON.stringify(uiSpec || {}))) {
    issues.push(finding(7, '$', 'warn', 'В UI Spec обнаружены стоп-слова или Lorem Ipsum', 'Снижает доверие и портит UX-копирайт (DS-SLOP-20)', 'Замените клише на конкретные предметные формулировки'));
  }

  const blockers = issues.filter((i) => i.severity === 'blocker');
  return {
    schema: 'df-design-os/uispec-validation/v1.0',
    pass: blockers.length === 0,
    passesChecked: 7,
    blockerCount: blockers.length,
    warnCount: issues.filter((i) => i.severity === 'warn').length,
    issues,
  };
}

function main() {
  const args = process.argv.slice(2);
  if (!args.includes('--stdin')) {
    process.stderr.write('USAGE: uispec-validator.mjs --stdin (JSON: { uiSpec, dna? } or raw uiSpec)\n');
    process.exit(2);
  }
  const raw = fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '');
  if (!raw.trim()) {
    process.stderr.write('UISPEC_EMPTY_STDIN\n');
    process.exit(2);
  }
  const parsed = JSON.parse(raw);
  const uiSpec = parsed && typeof parsed === 'object' && parsed.uiSpec ? parsed.uiSpec : parsed;
  const dna = parsed && typeof parsed === 'object' && parsed.dna ? parsed.dna : null;
  const report = validateUiSpec(uiSpec, { dna });
  process.stdout.write(JSON.stringify(report) + '\n');
  process.exit(report.pass ? 0 : 1);
}

const isEntrypoint = Boolean(process.argv[1])
  && path.basename(process.argv[1]).toLowerCase() === 'uispec-validator.mjs'
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`UISPEC_VALIDATOR_FAILED: ${err.message}\n`);
    process.exit(1);
  }
}
