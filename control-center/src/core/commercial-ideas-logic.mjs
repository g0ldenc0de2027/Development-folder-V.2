/**
 * Pure L1a logic for Commercial Ideas Funnel (To-Do <-> Radar Scout Pro).
 * Zero node:* imports, zero nondeterministic tokens (G-01 closed-world pure).
 */

export const IDEA_STAGES = Object.freeze([
  'draft', 'queued_radar', 'scanning', 'verdict_ready',
  'in_development', 'watchlist', 'archived',
]);
export const IDEA_VERDICTS = Object.freeze(['PENDING', 'GO', 'WATCH', 'NO_GO']);
export const IDEA_MARKETS = Object.freeze(['ru_intl', 'ru', 'intl']);
export const WTP_STAGES = Object.freeze(['W0', 'W1', 'W2', 'W3', 'W4']);
export const DEFAULT_RADAR_THRESHOLDS = Object.freeze({
  market: 'ru_intl',
  goMinScore: 70,
  watchMinScore: 45,
  minWtpStage: 'W2',
  maxRiskScore: 60,
  maxMvpWeeks: 8,
});

const TRANSLIT_MAP = Object.freeze({
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
});

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function wtpRank(stage) {
  const s = String(stage || 'W0').trim().toUpperCase();
  const idx = WTP_STAGES.indexOf(s);
  return idx >= 0 ? idx : 0;
}

export function normalizeRadarThresholds(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const market = IDEA_MARKETS.includes(src.market) ? src.market : DEFAULT_RADAR_THRESHOLDS.market;
  const goMinScore = clampNum(src.goMinScore, 40, 95, DEFAULT_RADAR_THRESHOLDS.goMinScore);
  const watchMinScore = clampNum(src.watchMinScore, 20, Math.max(20, goMinScore - 5), DEFAULT_RADAR_THRESHOLDS.watchMinScore);
  const minWtpStage = WTP_STAGES.includes(String(src.minWtpStage || '').toUpperCase())
    ? String(src.minWtpStage).toUpperCase()
    : DEFAULT_RADAR_THRESHOLDS.minWtpStage;
  const maxRiskScore = clampNum(src.maxRiskScore, 10, 100, DEFAULT_RADAR_THRESHOLDS.maxRiskScore);
  const maxMvpWeeks = clampNum(src.maxMvpWeeks, 1, 52, DEFAULT_RADAR_THRESHOLDS.maxMvpWeeks);
  return { market, goMinScore, watchMinScore, minWtpStage, maxRiskScore, maxMvpWeeks };
}

export function sanitizeIdeaSlug(title = '') {
  const lower = String(title || '').trim().toLowerCase();
  let out = '';
  for (let i = 0; i < lower.length; i += 1) {
    const ch = lower[i];
    if (Object.hasOwn(TRANSLIT_MAP, ch)) out += TRANSLIT_MAP[ch];
    else if (/[a-z0-9]/.test(ch)) out += ch;
    else if (ch === ' ' || ch === '-' || ch === '_' || ch === '/') out += '-';
  }
  const clean = out.replace(/-+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '');
  if (clean.length < 2) return 'new-product';
  return clean;
}

export function evaluateCommercialVerdict({ radarResult = {}, thresholds = {}, idea = {} } = {}) {
  const th = normalizeRadarThresholds(thresholds);
  const rawScore = Number.isFinite(Number(radarResult.score))
    ? Math.max(0, Math.min(100, Math.round(Number(radarResult.score))))
    : 0;
  const wtpStage = WTP_STAGES.includes(String(radarResult.wtpStage || '').toUpperCase())
    ? String(radarResult.wtpStage).toUpperCase()
    : 'W0';
  const competitorCount = Math.max(0, Math.round(Number(radarResult.competitorCount) || 0));
  const riskScore = radarResult.riskScore !== null && radarResult.riskScore !== undefined && Number.isFinite(Number(radarResult.riskScore))
    ? Math.max(0, Math.min(100, Math.round(Number(radarResult.riskScore))))
    : 50;
  const evidenceCount = Math.max(0, Math.round(Number(radarResult.evidenceCount) || 0));
  const derivedScoreOnly = radarResult.scoreSource === 'derived';
  const mvpWeeks = clampNum(idea.estimatedMvpWeeks ?? radarResult.mvpWeeks, 1, 52, 4);

  const wtpBonus = (wtpRank(wtpStage) - 1) * 6;
  const riskPenalty = riskScore > th.maxRiskScore ? Math.round((riskScore - th.maxRiskScore) * 0.45) : 0;
  const mvpPenalty = mvpWeeks > th.maxMvpWeeks ? Math.min(18, (mvpWeeks - th.maxMvpWeeks) * 2) : 0;
  const compositeScore = Math.max(0, Math.min(100, Math.round(rawScore + wtpBonus - riskPenalty - mvpPenalty)));

  const reasons = [];
  const wtpOk = wtpRank(wtpStage) >= wtpRank(th.minWtpStage);
  const riskOk = riskScore <= th.maxRiskScore;
  const mvpOk = mvpWeeks <= th.maxMvpWeeks;

  if (evidenceCount === 0) reasons.push('Нет подтверждённых сигналов Radar — вердикт ограничен до WATCH');
  if (derivedScoreOnly) reasons.push('Оценка Radar вычислена эвристически (без явного score) — вердикт ограничен до WATCH');
  if (!wtpOk) reasons.push(`WTP ${wtpStage} ниже порога ${th.minWtpStage}`);
  if (!riskOk) reasons.push(`Риск ${riskScore} превышает предел ${th.maxRiskScore}`);
  if (!mvpOk) reasons.push(`Срок MVP ${mvpWeeks} нед. больше лимита ${th.maxMvpWeeks} нед.`);
  if (competitorCount > 0) reasons.push(`Найдено конкурентов / сигналов: ${competitorCount}`);

  let verdict = 'NO_GO';
  let recommendedAction = 'archive';
  if (evidenceCount === 0 || derivedScoreOnly) {
    verdict = compositeScore >= th.watchMinScore ? 'WATCH' : 'NO_GO';
    recommendedAction = verdict === 'WATCH' ? 'watchlist' : 'archive';
  } else if (compositeScore >= th.goMinScore && wtpOk && riskOk && mvpOk) {
    verdict = 'GO';
    recommendedAction = 'create_project';
    reasons.unshift(`Пройдены все пороги GO (${compositeScore}/${th.goMinScore}, ${wtpStage}, риск ${riskScore})`);
  } else if (compositeScore >= th.watchMinScore) {
    verdict = 'WATCH';
    recommendedAction = 'watchlist';
    reasons.unshift(`Перспективно для наблюдения (${compositeScore} баллов, нужен доразбор)`);
  } else {
    reasons.unshift(`Ниже порога наблюдения (${compositeScore} < ${th.watchMinScore})`);
  }

  return {
    verdict,
    score: compositeScore,
    wtpStage,
    competitorCount,
    riskScore,
    evidenceCount,
    mvpWeeks,
    reasons,
    recommendedAction,
  };
}

export function buildProjectHandoffFromIdea(idea = {}) {
  const title = String(idea.title || 'Новый продукт').trim();
  const suggestedName = sanitizeIdeaSlug(title);
  const verdict = IDEA_VERDICTS.includes(idea.verdict) ? idea.verdict : 'PENDING';
  const score = Number.isFinite(Number(idea.score)) ? Number(idea.score) : 0;
  const briefParts = [
    `# ${title}`,
    '',
    `Коммерческая идея из воронки DF Control Center (${idea.id || 'IDEA'}).`,
    idea.hypothesis ? `Гипотеза: ${String(idea.hypothesis).trim()}` : '',
    idea.targetAudience ? `Целевая аудитория: ${String(idea.targetAudience).trim()}` : '',
    idea.monetizationModel ? `Монетизация: ${String(idea.monetizationModel).trim()}` : '',
    `Рынок: ${idea.market || 'ru_intl'} | Оценка MVP: ${idea.estimatedMvpWeeks || 4} нед.`,
    `Вердикт Radar Scout Pro: ${verdict} (${score}/100, WTP ${idea.wtpStage || 'W0'}, риск ${idea.riskScore ?? '—'}, конкурентов ${idea.competitorCount ?? 0}).`,
    idea.miniTzMarkdown ? `\n## Черновик Mini-TZ (Radar Scout Pro)\n${String(idea.miniTzMarkdown).trim().slice(0, 4000)}` : '',
  ].filter(Boolean);

  return {
    suggestedName,
    preset: 'webapp',
    tier: (Number(idea.riskScore) || 0) >= 65 ? 'C3' : 'C2',
    brief: briefParts.join('\n'),
  };
}
