/**
 * 7-Pass Deterministic UI Spec AST Validator (observation -> impact -> evidence -> action).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REGISTRY = JSON.parse(fs.readFileSync(path.join(HERE, 'registry.json'), 'utf8'));

const REQUIRED_DATA_STATES = ['default', 'loading', 'empty', 'error'];
const STOP_WORDS_RE = /(?:бесшовн|революционн|синерг|next-gen ai-powered|lorem ipsum)/i;

function finding(pass, pathStr, severity, observation, impact, action) {
  return { pass, evidence: pathStr, severity, observation, impact, action };
}

export function validateUiSpec(uiSpec, { dna = null, registry = DEFAULT_REGISTRY } = {}) {
  const issues = [];
  const regMap = new Map((registry?.components || []).map((c) => [c.id, c]));

  // Pass 1: Schema & structural shape
  if (!uiSpec || typeof uiSpec !== 'object' || uiSpec.schema_id !== 'design.uispec.v1') {
    issues.push(finding(1, '$.schema_id', 'blocker', 'Неверный или отсутствующий schema_id (ожидается design.uispec.v1)', 'Невозможно гарантировать контракт экрана', 'Укажите schema_id: "design.uispec.v1"'));
  }
  if (!Array.isArray(uiSpec?.routes) || uiSpec.routes.length === 0) {
    issues.push(finding(1, '$.routes', 'blocker', 'Отсутствует список маршрутов (routes)', 'Нет экранной структуры для сборки', 'Добавьте минимум один маршрут в routes[]'));
  }

  // Pass 2: Registry & component maturity
  const routes = Array.isArray(uiSpec?.routes) ? uiSpec.routes : [];
  routes.forEach((route, rIdx) => {
    const rPath = `$.routes[${rIdx}]`;
    // Pass 3: Composition & IA depth (<= 3 levels)
    if (typeof route.nav_depth !== 'number' || !Number.isFinite(route.nav_depth) || route.nav_depth < 1 || route.nav_depth > 3) {
      issues.push(finding(3, `${rPath}.nav_depth`, 'blocker', `Глубина навигации ${route.nav_depth} выходит за лимит 1..3`, 'Нарушает Правило 7 IA (<= 3 уровней)', 'Сократите вложенность навигации до <= 3'));
    }
    if (typeof route.card_nesting_depth === 'number' && (!Number.isFinite(route.card_nesting_depth) || route.card_nesting_depth < 0 || route.card_nesting_depth > 2)) {
      issues.push(finding(3, `${rPath}.card_nesting_depth`, 'blocker', `Вложенность карточек ${route.card_nesting_depth} выходит за лимит 0..2`, 'Создаёт матрёшку контейнеров (DS-SLOP-04)', 'Замените вложенные рамки тональным сдвигом или 1px разделителем'));
    }

    const zones = Array.isArray(route.zones) ? route.zones : [];
    if (zones.length === 0) {
      issues.push(finding(3, `${rPath}.zones`, 'blocker', 'У маршрута отсутствуют зоны (zones)', 'Пустая композиция экрана', 'Объявите хотя бы одну зону в zones[]'));
    }
    zones.forEach((zone, zIdx) => {
      const zPath = `${rPath}.zones[${zIdx}]`;
      // Pass 4: UX hierarchy (<= 1 primary CTA per zone) + CTA label length
      if (typeof zone.primary_cta_count !== 'number' || !Number.isFinite(zone.primary_cta_count) || zone.primary_cta_count < 0 || zone.primary_cta_count > 1) {
        issues.push(finding(4, `${zPath}.primary_cta_count`, 'blocker', `В зоне объявлено ${zone.primary_cta_count} primary CTA (допустимо 0..1)`, 'Пользователь теряет главное действие (Правило 7)', 'Оставьте ровно один primary CTA на зону'));
      }
      if (typeof zone.primary_cta_label === 'string' && zone.primary_cta_label.length > 28) {
        issues.push(finding(4, `${zPath}.primary_cta_label`, 'warn', `Текст кнопки "${zone.primary_cta_label}" длиннее 28 символов`, 'Ломает компактность и расширение текста +35%', 'Сократите до формулы «глагол + объект» (<= 28 симв.)'));
      }
      const comps = Array.isArray(zone.components) ? zone.components : [];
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

  // Pass 4b & Pass 5: Mandatory states + 10 locales / RTL readiness
  const declaredStates = new Set(Array.isArray(uiSpec?.declared_states) ? uiSpec.declared_states : []);
  for (const reqState of REQUIRED_DATA_STATES) {
    if (!declaredStates.has(reqState)) {
      issues.push(finding(4, '$.declared_states', 'blocker', `Не объявлено обязательное состояние "${reqState}"`, 'Нарушает контракт полноты состояний (Правило 7)', `Добавьте "${reqState}" в declared_states`));
    }
  }
  if (Array.isArray(uiSpec?.locales)) {
    if (!uiSpec.locales.includes('ar')) {
      issues.push(finding(5, '$.locales', 'warn', 'В списке локалей отсутствует "ar" (RTL)', 'Требуется архитектура под 10 локалей Правила 15', 'Добавьте поддержку "ar" RTL и <bdi> изоляции'));
    }
  }

  // Pass 6: Direction Lock against Design DNA
  if (dna && dna.direction_lock) {
    if (uiSpec?.archetype && uiSpec.archetype !== dna.archetype) {
      issues.push(finding(6, '$.archetype', 'blocker', `Нарушен Direction Lock: UI Spec "${uiSpec.archetype}" != DNA "${dna.archetype}"`, 'Экран дрейфует от утверждённого на G4 направления', `Приведите archetype в соответствие с "${dna.archetype}"`));
    }
    if (!uiSpec?.direction_lock_id) {
      issues.push(finding(6, '$.direction_lock_id', 'blocker', 'Не привязан direction_lock_id к утверждённому DNA', 'Нет трассировки к решению G4', 'Укажите direction_lock_id из design-dna.json'));
    }
  }

  // Pass 7: Anti-Slop & IP Rights policy
  if (uiSpec?.rights_status === 'unknown' || uiSpec?.rights_status === 'restricted') {
    issues.push(finding(7, '$.rights_status', 'blocker', `Неподтверждённые или ограниченные права на ассет (rights_status: ${uiSpec.rights_status})`, 'Блокирует релиз по политике IP', 'Замените на cleared ассет или локальный SVG'));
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

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`UISPEC_VALIDATOR_FAILED: ${err.message}\n`);
    process.exit(1);
  }
}
