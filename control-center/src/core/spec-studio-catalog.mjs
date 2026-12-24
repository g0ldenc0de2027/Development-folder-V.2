/**
 * Browser-safe shared catalog and pure session-estimation helpers for Spec Studio.
 * Must stay free of Node built-in imports so esbuild bundles it cleanly into dist/app.html.
 */

export const SPEC_PRESETS = Object.freeze([
  {
    id: 'lite',
    label: 'Быстрый (Lite)',
    desc: '0 обязательных вопросов, 1 файл SPEC.md, ≤3 мин',
    profile: 'Lite',
    boosters: {
      kb_recall: true,
      osint_competitors: false,
      deep_research: false,
      github_donors: false,
      brainstorm_specialists: false,
      adversarial_critic: false,
    },
  },
  {
    id: 'standard',
    label: 'Рабочий (Standard)',
    desc: 'БЗ + GitHub-аналоги + Независимый критик, ≤15 мин',
    profile: 'Standard',
    boosters: {
      kb_recall: true,
      osint_competitors: false,
      deep_research: false,
      github_donors: true,
      brainstorm_specialists: false,
      adversarial_critic: true,
    },
  },
  {
    id: 'max',
    label: 'Полная программа',
    desc: 'Все 6 усилений: БЗ, OSINT, Deep Research, GitHub, Совет, Критик',
    profile: 'Full',
    boosters: {
      kb_recall: true,
      osint_competitors: true,
      deep_research: true,
      github_donors: true,
      brainstorm_specialists: true,
      adversarial_critic: true,
    },
  },
]);

export const SPEC_BOOSTERS = Object.freeze([
  { id: 'kb_recall', label: 'Опыт из БЗ (KB Recall)', desc: 'Прошлые грабли, NFR, ADR из Shared KB и локальной KB2', minutes: 0.5, tokens: 8000, icon: 'database' },
  { id: 'osint_competitors', label: 'OSINT конкурентов', desc: 'Жалобы 1–2★, Issues и анти-требования (analogs.md)', minutes: 2.5, tokens: 35000, icon: 'search' },
  { id: 'deep_research', label: 'Deep Research', desc: 'Стандарты, ограничения API, бенчмарки и риски', minutes: 2.5, tokens: 40000, icon: 'globe' },
  { id: 'github_donors', label: 'Аналоги на GitHub', desc: 'Живость репо, лицензии SPDX, запрет NOASSERTION/EOL', minutes: 1.5, tokens: 20000, icon: 'git-pull-request' },
  { id: 'brainstorm_specialists', label: 'Мозговой штурм + Специалисты', desc: 'Параллельный разбор профильными ролями флота ИИ', minutes: 3.0, tokens: 65000, icon: 'bot' },
  { id: 'adversarial_critic', label: 'Независимый Критик', desc: 'Structured Disagreement (другое семейство, read-only)', minutes: 2.0, tokens: 35000, icon: 'shield-check' },
]);

export const SPEC_SPECIALISTS = Object.freeze([
  { id: 'codex', name: 'Codex', model: 'gpt-6.3-astra', family: 'openai', role: 'Системный архитектор', costTier: 'high' },
  { id: 'workbuddy-ai', name: 'WorkBuddy AI', model: 'hy4.1-flash', family: 'hunyuan', role: 'UI/UX и быстрый Lite-автор', costTier: 'free' },
  { id: 'kimi', name: 'Kimi', model: 'kimi-code/k3.2-flash', family: 'moonshot', role: 'OSINT и GitHub-доноры', costTier: 'low' },
  { id: 'deepseek', name: 'DeepSeek', model: 'deepseek-flash', family: 'deepseek', role: 'QA, Gherkin и оракулы', costTier: 'low' },
  { id: 'xiaomi-mimo', name: 'Xiaomi MiMo', model: 'xiaomi/mimo-v2.6-flash', family: 'xiaomi', role: 'Бриф, транскрипт и БЗ', costTier: 'low' },
  { id: 'zcode', name: 'ZCode / GLM', model: 'GLM-5.3-Flash', family: 'zhipu', role: 'Риски, комплаенс и критик', costTier: 'medium' },
  { id: 'qoder', name: 'Qoder', model: 'MiniMax-M4', family: 'minimax', role: 'Red-Team критик (Full)', costTier: 'high' },
]);

export const PRODUCT_TYPES = Object.freeze([
  { id: 'webapp', label: 'Веб-приложение / SaaS' },
  { id: 'site', label: 'Сайт / Лендинг' },
  { id: 'service', label: 'API / Бэкенд-сервис' },
  { id: 'desktop', label: 'Desktop (Windows)' },
  { id: 'mobile', label: 'Мобильное (iOS / Android)' },
  { id: 'bot', label: 'Бот / CLI / Автоматизация' },
]);

export const TRAP_GALLERY = Object.freeze([
  { id: 'B01', label: 'Противоречия' },
  { id: 'B02', label: 'Границы систем' },
  { id: 'B03', label: 'Границы контента / OOS' },
  { id: 'B04', label: 'ПДн и 152-ФЗ' },
  { id: 'B05', label: 'Данные и миграции' },
  { id: 'B06', label: 'Окружение и платформы' },
  { id: 'B07', label: 'Интеграции и retry' },
  { id: 'B08', label: 'Негатив и ошибки' },
  { id: 'B09', label: 'Сроки и зависимости' },
  { id: 'B10', label: 'Совместимость' },
  { id: 'B11', label: 'Форматы и UI-состояния' },
  { id: 'B12', label: 'Наблюдаемость и логи' },
]);

export function resolvePresetBoosters(presetId = 'standard') {
  const preset = SPEC_PRESETS.find((p) => p.id === presetId) || SPEC_PRESETS[1];
  return { ...preset.boosters };
}

export function normalizeSpecConfig(raw = {}) {
  const presetId = SPEC_PRESETS.some((p) => p.id === raw.preset) ? raw.preset : 'standard';
  const baseBoosters = resolvePresetBoosters(presetId);
  const boosters = {};
  for (const b of SPEC_BOOSTERS) {
    boosters[b.id] = typeof raw.boosters?.[b.id] === 'boolean' ? raw.boosters[b.id] : Boolean(baseBoosters[b.id]);
  }
  const allowedSpecIds = new Set(SPEC_SPECIALISTS.map((s) => s.id));
  const specialists = Array.isArray(raw.specialists)
    ? [...new Set(raw.specialists.filter((id) => allowedSpecIds.has(id)))]
    : (presetId === 'max' ? SPEC_SPECIALISTS.map((s) => s.id) : presetId === 'standard' ? ['codex', 'kimi'] : ['workbuddy-ai']);
  const productType = PRODUCT_TYPES.some((p) => p.id === raw.productType) ? raw.productType : 'webapp';
  const manualProfile = ['Lite', 'Standard', 'Full'].includes(raw.manualProfile) ? raw.manualProfile : (SPEC_PRESETS.find((p) => p.id === presetId)?.profile || 'Standard');
  return { preset: presetId, boosters, specialists, productType, manualProfile };
}

export function estimateSpecSession({ config, riskEval, fleetSummary } = {}) {
  const cfg = normalizeSpecConfig(config);
  const active = SPEC_BOOSTERS.filter((b) => cfg.boosters[b.id]);
  const baseMin = cfg.manualProfile === 'Lite' ? 1.5 : (cfg.manualProfile === 'Standard' ? 3 : 5);
  const baseTok = cfg.manualProfile === 'Lite' ? 12000 : (cfg.manualProfile === 'Standard' ? 40000 : 75000);
  const estimatedMinutes = Math.round((baseMin + active.reduce((s, b) => s + b.minutes, 0)) * 10) / 10;
  const estimatedTokens = baseTok + active.reduce((s, b) => s + b.tokens, 0);
  const profileCap = (riskEval?.effectiveProfile || cfg.manualProfile) === 'Lite'
    ? 30000
    : ((riskEval?.effectiveProfile || cfg.manualProfile) === 'Standard' ? 250000 : 600000);
  const quotaByProvider = fleetSummary?.multiAccountPool?.byProvider || {};
  const quotaWarnings = [];
  for (const sid of cfg.specialists) {
    const q = quotaByProvider[sid];
    const rem = q?.lowestRemainingPercent ?? q?.avgRemainingPercent;
    if (rem !== null && rem !== undefined && Number(rem) <= 15) {
      quotaWarnings.push(`${sid}: низкий остаток (${rem}%)`);
    }
  }
  const recommendedBoosters = [];
  if (riskEval?.effectiveProfile === 'Full' || (riskEval?.triggers || []).some((t) => t.value === true && (t.id === 'R-01' || t.id === 'R-02' || t.id === 'R-08'))) {
    if (!cfg.boosters.deep_research) recommendedBoosters.push('deep_research');
    if (!cfg.boosters.adversarial_critic) recommendedBoosters.push('adversarial_critic');
  }
  return {
    preset: cfg.preset,
    activeBoosters: active.map((b) => b.id),
    activeCount: active.length,
    estimatedMinutes,
    estimatedTokens,
    budgetCapTokens: profileCap,
    overBudget: estimatedTokens > profileCap,
    hardStopPolicy: 'hard_stop_and_ship_partial',
    assignedWorkers: cfg.specialists,
    quotaWarnings,
    recommendedBoosters,
  };
}
