const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function clampNum(val, min, max, fallback) {
  if (val === null || val === undefined || val === '') return fallback;
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function parseUtcDate(iso) {
  if (!ISO_DATE_RE.test(String(iso || '').trim())) return null;
  const [y, m, d] = String(iso).split('-').map(Number);
  if (y === 0) return null;
  const dt = new Date(String(iso).trim() + 'T00:00:00Z');
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

function formatUtcDate(dt) {
  return dt.toISOString().slice(0, 10);
}

export function calendarDaysBetween(fromIso, toIso) {
  const a = parseUtcDate(fromIso);
  const b = parseUtcDate(toIso);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

export function addWorkDays(startIso, workDaysNeeded, workDaysPerWeek = 5) {
  const start = parseUtcDate(startIso);
  if (!start) return '';
  const total = Math.max(0, Math.ceil(Number(workDaysNeeded) || 0));
  if (total === 0) return formatUtcDate(start);

  const perWeek = [5, 6, 7].includes(Number(workDaysPerWeek)) ? Number(workDaysPerWeek) : 5;
  // Workdays are numbered from Monday (0). Count the start if it is a
  // workday; otherwise its first workday is next Monday (index perWeek).
  const weekday = (start.getUTCDay() + 6) % 7;
  const lastIndex = Math.min(weekday, perWeek) + total - 1;
  const offset = Math.floor(lastIndex / perWeek) * 7 + lastIndex % perWeek - weekday;
  start.setUTCDate(start.getUTCDate() + offset);
  return start.getUTCFullYear() <= 9999 ? formatUtcDate(start) : '';
}

export function normalizeProjectPlan(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const startRaw = typeof raw.startDate === 'string' && ISO_DATE_RE.test(raw.startDate.trim()) ? raw.startDate.trim() : '';
  const endRaw = typeof raw.targetEndDate === 'string' && ISO_DATE_RE.test(raw.targetEndDate.trim()) ? raw.targetEndDate.trim() : '';
  const wpw = [5, 6, 7].includes(Number(raw.workDaysPerWeek)) ? Number(raw.workDaysPerWeek) : 5;
  return {
    startDate: startRaw,
    targetEndDate: endRaw,
    plannedTasks: Math.round(clampNum(raw.plannedTasks, 1, 10000, 12)),
    plannedHours: Math.round(clampNum(raw.plannedHours, 1, 50000, 48) * 10) / 10,
    hoursPerDay: Math.round(clampNum(raw.hoursPerDay, 1, 16, 6) * 10) / 10,
    workDaysPerWeek: wpw,
    rateRub: Math.round(clampNum(raw.rateRub, 0, 1000000, 1500)),
    plannedAiUsd: Math.round(clampNum(raw.plannedAiUsd, 0, 1000000, 200) * 100) / 100,
    riskBufferPct: Math.round(clampNum(raw.riskBufferPct, 0, 100, 20)),
  };
}

// An explicit edit is still limited to 50,000 hours. A saved v1 C3 plan can
// record six hours per task for up to 10,000 tasks. Carry only the checked
// fields needed for this read path, not an inferred auto/explicit flag.
export function normalizeStoredProjectPlan(raw) {
  const plan = normalizeProjectPlan(raw);
  if (!plan || raw.schemaVersion !== 1 || raw.tier !== 'C3') return plan;
  // Only the automatic estimate has a six-hours-per-task constraint. An
  // explicit save may revise both quantities independently.
  const generated = raw.source === 'df-new-baseline' && raw.plannedHours > 50000
    && raw.plannedHours === plan.plannedTasks * 6;
  const origin = raw.factoryEstimate;
  const edited = raw.source === 'control-center' && raw.plannedHours === plan.plannedHours
    && Number.isSafeInteger(origin?.plannedTasks) && origin.plannedTasks <= 10000
    && origin.plannedHours > 50000 && origin.plannedHours === origin.plannedTasks * 6;
  if ((!generated && !edited) || raw.plannedTasks !== plan.plannedTasks || raw.rubPerUsdBaseline !== 85
      || raw.rateRub !== plan.rateRub || raw.plannedAiUsd !== plan.plannedAiUsd
      || raw.riskBufferPct !== plan.riskBufferPct) return plan;

  const { initialLaborRub, initialAiRub, riskReserveRub, initialTotalRub, initialTotalUsd } = raw;
  if (![initialLaborRub, initialAiRub, riskReserveRub, initialTotalRub].every(n => Number.isSafeInteger(n) && n >= 0)
      || !Number.isFinite(initialTotalUsd) || initialTotalUsd < 0) return plan;
  const subtotal = initialLaborRub + initialAiRub;
  const cents = Math.round(initialTotalUsd * 100);
  // Check whole-ruble consistency in minor units. Do not reprice a stored
  // midpoint using the other runtime's rounding policy.
  if (!Number.isSafeInteger(cents) || !Number.isSafeInteger(subtotal)
      || initialLaborRub !== Math.round(raw.plannedHours * plan.rateRub)
      || Math.abs(initialAiRub * 100 - Math.round(plan.plannedAiUsd * 100) * 85) > 50
      || Math.abs(riskReserveRub * 100 - subtotal * plan.riskBufferPct) > 50
      || initialTotalRub !== subtotal + riskReserveRub || cents / 100 !== initialTotalUsd
      || Math.abs(cents * 85 - initialTotalRub * 100) > 42) return plan;

  return {
    ...plan, schemaVersion: 1, source: raw.source, tier: 'C3',
    plannedHours: raw.plannedHours, rubPerUsdBaseline: 85,
    ...(edited ? { factoryEstimate: { plannedTasks: origin.plannedTasks, plannedHours: origin.plannedHours } } : {}),
    initialLaborRub, initialAiRub, riskReserveRub, initialTotalRub, initialTotalUsd,
  };
}

function getIsoWeekKey(isoDate) {
  const thursday = parseUtcDate(isoDate);
  if (!thursday) return isoDate;
  // The week's Thursday determines the ISO year. Keep that year intact:
  // Date.UTC(year, ...) would silently shift years 0001–0099 into the 1900s.
  const dayNum = (thursday.getUTCDay() + 6) % 7;
  thursday.setUTCDate(thursday.getUTCDate() - dayNum + 3);
  const jan4 = new Date(thursday);
  jan4.setUTCMonth(0, 4); // The Thursday nearest 4 January belongs to week 1.
  const weekNo = 1 + Math.round((thursday.getTime() - jan4.getTime()) / 86_400_000 / 7);
  return `${String(thursday.getUTCFullYear()).padStart(4, '0')}-W${String(weekNo).padStart(2, '0')}`;
}

// A decimal FX rate such as 83.20 must not move an exact half-cent below the tie.
// Build the two rational unit prices once per series, not once per row.
function decimalRatio(value) {
  const [digits, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = digits.split('.');
  const shift = Number(exponent) - fraction.length;
  const numerator = BigInt(whole + fraction) * 10n ** BigInt(Math.max(0, shift));
  const denominator = 10n ** BigInt(Math.max(0, -shift));
  return { numerator, denominator };
}

function roundedPricePerSecond(numerator, denominator) {
  return (seconds) => {
    if (!Number.isSafeInteger(seconds) || seconds < 0) return null;
    return Number((BigInt(seconds) * numerator + denominator / 2n) / denominator);
  };
}

function nonnegativeInput(raw) {
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function aggregateDailySeries(dailyList = [], granularity = 'day', { rateRub = 1500, rubPerUsd = 85 } = {}) {
  const items = Array.isArray(dailyList)
    ? [...dailyList].filter((d) => d && typeof d.date === 'string').sort((a, b) => a.date.localeCompare(b.date))
    : [];
  if (items.length === 0) return [];

  const g = ['day', 'week', 'month', 'all'].includes(granularity) ? granularity : 'day';
  const bucketsMap = new Map();

  for (const d of items) {
    let key = d.date;
    let label = d.date.slice(5).split('-').reverse().join('.');
    if (g === 'week') {
      key = getIsoWeekKey(d.date);
    } else if (g === 'month') {
      key = d.date.slice(0, 7);
      const [y, m] = key.split('-');
      label = `${m}.${y}`;
    } else if (g === 'all') {
      key = 'all';
      label = 'Весь проект';
    }

    if (!bucketsMap.has(key)) {
      bucketsMap.set(key, {
        key,
        label,
        fromDate: d.date,
        toDate: d.date,
        daysCount: 0,
        prs: 0,
        commits: 0,
        added: 0,
        deleted: 0,
        activeSeconds: 0,
        complete: true,
      });
    }
    const b = bucketsMap.get(key);
    if (d.date < b.fromDate) b.fromDate = d.date;
    if (d.date > b.toDate) b.toDate = d.date;
    b.daysCount += 1;
    b.prs += Number(d.prs || 0);
    b.commits += Number(d.commits || 0);
    b.added += Number(d.added || 0);
    b.deleted += Number(d.deleted || 0);
    // Both Viewer tenths of a minute and legacy hundredths of an hour are whole seconds.
    const legacy = d.activeMinutes === undefined;
    const time = nonnegativeInput(legacy ? d.activeHours : d.activeMinutes);
    const seconds = time === null ? null : Math.round(time * (legacy ? 3600 : 60));
    if (Number.isSafeInteger(seconds)) b.activeSeconds += seconds;
    else b.complete = false;
  }

  const rate = nonnegativeInput(rateRub);
  const exchange = nonnegativeInput(rubPerUsd);
  const rub = rate === null ? null : decimalRatio(rate);
  const fx = exchange > 0 ? decimalRatio(exchange) : null;
  const priceRub = rub && roundedPricePerSecond(rub.numerator, 3600n * rub.denominator);
  const priceCents = rub && fx && roundedPricePerSecond(
    100n * rub.numerator * fx.denominator, 3600n * rub.denominator * fx.numerator,
  );
  const buckets = [...bucketsMap.values()];
  let cumPrs = 0;
  let cumCommits = 0;
  let complete = true;
  let cumSeconds = 0;
  let cumRub = 0;
  let cumCents = 0;

  return buckets.map((b) => {
    cumPrs += b.prs;
    cumCommits += b.commits;
    cumSeconds += b.activeSeconds;
    if (!b.complete) complete = false;
    const activeHours = b.complete ? Math.round(b.activeSeconds / 36) / 100 : null;
    const cumHours = complete ? Math.round(cumSeconds / 36) / 100 : null;
    const prsPerHour = !b.complete ? null : b.activeSeconds > 0 ? Math.round((b.prs * 3600 / b.activeSeconds) * 100) / 100 : 0;

    // Differences of rounded running totals preserve the same whole RUB and USD cents
    // across day/week/month/all. Never price displayed hours or convert rounded RUB.
    const nextRub = priceRub?.(cumSeconds) ?? null;
    const nextCents = priceCents?.(cumSeconds) ?? null;
    const estLaborRub = b.complete && nextRub !== null ? nextRub - cumRub : null;
    const estTotalUsd = b.complete && nextCents !== null ? (nextCents - cumCents) / 100 : null;
    cumRub = nextRub;
    cumCents = nextCents;

    let label = b.label;
    if (g === 'week') {
      label = `${b.fromDate.slice(5).split('-').reverse().join('.')}–${b.toDate.slice(5).split('-').reverse().join('.')}`;
    } else if (g === 'all') {
      label = `${b.fromDate.slice(5).split('-').reverse().join('.')} → ${b.toDate.slice(5).split('-').reverse().join('.')}`;
    }

    let paceStatus = 'idle';
    if (b.prs >= 3 || b.commits >= 5) paceStatus = 'high';
    else if (b.prs > 0 || b.commits > 0) paceStatus = 'normal';

    return {
      key: b.key,
      label,
      fromDate: b.fromDate,
      toDate: b.toDate,
      daysCount: b.daysCount,
      prs: b.prs,
      commits: b.commits,
      added: b.added,
      deleted: b.deleted,
      activeHours,
      prsPerHour,
      estLaborRub,
      estTotalUsd,
      cumLaborRub: complete ? cumRub : null,
      cumPrs,
      cumCommits,
      cumHours,
      paceStatus,
    };
  });
}

function forecastDate(value) {
  const date = typeof value === 'string' ? value.trim() : '';
  if (!ISO_DATE_RE.test(date) || date.startsWith('0000-')) return null;
  // The ISO constructor preserves years 0001–0099, unlike Date.UTC(year, ...).
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && formatUtcDate(parsed) === date ? date : null;
}

// Viewer provides native confirmed components and already-inclusive estimates.
// Do not coerce absent amounts to zero, or borrow a plan FX for actuals.
function amount(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function moneyRange(values) {
  return Array.isArray(values) && values.length === 3 && values.every((v) => amount(v) !== null)
    && values[0] <= values[1] && values[1] <= values[2] ? values : null;
}

// The legacy flat payload also accepted decimal strings. Nested amounts
// follow Get-ProjectCost's stricter JSON number-or-null contract.
function flatAmount(value) {
  return amount(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : value);
}

function readEstimate(raw, missingConfirmed = false) {
  const missing = new Set(Array.isArray(raw?.missingInputs) ? raw.missingInputs : []);
  if (missingConfirmed) missing.add('confirmedCost');
  const known = [...missing].every((code) => code === 'exchangeRate');
  return {
    laborRub: moneyRange(raw?.laborRub),
    aiRub: moneyRange(raw?.aiRub),
    aiUsd: moneyRange(raw?.aiUsd),
    totalRub: known ? moneyRange(raw?.totalRub) : null,
    totalUsd: known ? moneyRange(raw?.totalUsd) : null,
    missingInputs: [...missing],
  };
}

function exchangeRate(fx, parse = amount) {
  const rate = parse(fx?.rubPerUsd);
  return fx?.state !== 'unavailable' && rate > 0 ? rate : null;
}

function usdAtRate(rub, rate) {
  return rub !== null && rate !== null ? amount(Math.round((rub / rate) * 100) / 100) : null;
}

export function readViewerCost(cost) {
  const valid = !['invalid', 'unconfigured', 'unavailable'].includes(cost?.state);
  const values = (valid && cost?.values) || {};
  const nested = ['plan', 'confirmed', 'forecast'].some((key) => Object.hasOwn(values, key));
  const fx = (valid && cost?.exchange?.forecast) || {};
  const rubPerUsd = exchangeRate(fx, nested ? amount : flatAmount);
  const confirmedLaborRub = nested ? amount(values.confirmed?.laborRub) : flatAmount(values.confirmedLaborRub);
  const confirmedAiRub = nested ? amount(values.confirmed?.aiRub) : flatAmount(values.confirmedAiRub);
  const confirmedAiUsd = nested ? amount(values.confirmed?.aiUsd) : flatAmount(values.confirmedAiUsd);
  const known = confirmedLaborRub !== null && confirmedAiRub !== null && confirmedAiUsd !== null;
  const nativeRub = known ? confirmedLaborRub + confirmedAiRub : null;
  const plan = nested ? readEstimate(values.plan) : null;
  const forecast = nested ? readEstimate(values.forecast, !known) : null;

  // Only convert when there is an actual exchange rate. With one native
  // currency, that total remains available even without its equivalent.
  let confirmedTotalRub = null;
  if (known && confirmedAiUsd === 0) confirmedTotalRub = amount(nativeRub);
  else if (known && rubPerUsd !== null) confirmedTotalRub = amount(nativeRub + confirmedAiUsd * rubPerUsd);
  if (!nested && Object.hasOwn(values, 'confirmedTotalRub')) confirmedTotalRub = flatAmount(values.confirmedTotalRub);
  const confirmedTotalUsd = !nested && Object.hasOwn(values, 'confirmedTotalUsd')
    ? flatAmount(values.confirmedTotalUsd) : nativeRub === 0 ? confirmedAiUsd : usdAtRate(confirmedTotalRub, rubPerUsd);

  const remainingLaborRub = nested ? forecast.laborRub?.[1] ?? null : flatAmount(values.remainingLaborRub);
  let forecastTotalRub = nested ? forecast.totalRub?.[1] ?? null : flatAmount(values.forecastTotalRub);
  if (!nested && !Object.hasOwn(values, 'forecastTotalRub') && confirmedTotalRub !== null && remainingLaborRub !== null) {
    forecastTotalRub = amount(confirmedTotalRub + remainingLaborRub);
  }
  const forecastTotalUsd = nested ? forecast.totalUsd?.[1] ?? null
    : Object.hasOwn(values, 'forecastTotalUsd') ? flatAmount(values.forecastTotalUsd) : usdAtRate(forecastTotalRub, rubPerUsd);
  const remainingTotalRub = confirmedTotalRub !== null && forecastTotalRub !== null && forecastTotalRub >= confirmedTotalRub
    ? forecastTotalRub - confirmedTotalRub : null;

  return {
    plan, forecast,
    confirmedLaborRub, confirmedAiRub, confirmedAiUsd, confirmedTotalRub, confirmedTotalUsd,
    remainingLaborRub, remainingTotalRub, forecastTotalRub, forecastTotalUsd,
    rubPerUsd,
    fxSource: fx.source || '',
    fxDate: fx.effectiveDate || '',
    fxState: fx.state || (rubPerUsd !== null ? 'manual' : 'unavailable'),
  };
}

function projectDate(value) {
  return typeof value === 'string' && ISO_DATE_RE.test(value) && parseUtcDate(value) ? value : null;
}

// The Viewer supplies the project's local day (its Windows zone name is not
// necessarily an Intl zone). A UTC instant may straddle an adjacent local day.
function matchesCutoff(instant, localDay) {
  if (typeof instant !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)$/.test(instant)
    || !projectDate(instant.slice(0, 10))) return false;
  const hours = (Date.parse(instant) - Date.parse(localDay)) / 3_600_000;
  return hours >= -14 && hours < 36;
}

// ProjectProgress folds the decisions (including revocations) against a
// versioned scope. Neither a closed task nor a Git timestamp is such a decision.
export function readViewerProgress(project, today = new Date().toISOString().slice(0, 10)) {
  const wp = project?.weightedProgress || {};
  const df = project?.dateForecast || {};
  const { acceptedWeight, remainingWeight, totalWeight, percent } = wp;
  const cutoff = projectDate(wp.localDate);
  const current = !project?.stale && (!project?.journal || project.journal.state === 'readable');
  const assessed = current && project?.origin !== 'workspace_auto' && wp.state === 'available'
    && typeof wp.projectId === 'string' && wp.projectId === project?.id
    && typeof wp.scopeVersion === 'string' && wp.scopeVersion.trim() !== ''
    && cutoff && cutoff <= (projectDate(project?.timeline?.today) || today)
    && matchesCutoff(wp.asOf, cutoff)
    && [acceptedWeight, remainingWeight, totalWeight, percent].every((n) => amount(n) !== null)
    && totalWeight > 0 && percent <= 100 && (remainingWeight === 0) === (percent === 100)
    && (acceptedWeight === 0) === (percent === 0) && (remainingWeight !== 0 || acceptedWeight === totalWeight)
    && Math.abs(acceptedWeight + remainingWeight - totalWeight) <= 4 * Number.EPSILON * totalWeight
    // The producer rounds to tenths and reserves 0 and 100 for exact endpoints.
    && Math.abs(100 * (acceptedWeight / totalWeight) - percent) <= 0.1;
  const weightedProgress = {
    state: assessed ? 'available' : wp.state === 'available' ? 'incomplete' : String(wp.state || 'unknown'),
    projectId: assessed ? wp.projectId : null,
    percent: assessed ? percent : null,
    acceptedWeight: assessed ? acceptedWeight : null,
    totalWeight: assessed ? totalWeight : null,
    remainingWeight: assessed ? remainingWeight : null,
    acceptedCount: assessed ? amount(wp.acceptedCount) : null,
    totalItems: assessed ? amount(wp.totalItems) : null,
    scopeVersion: assessed ? wp.scopeVersion : null,
    asOf: assessed ? wp.asOf : null,
    localDate: assessed ? cutoff : null,
  };

  // The forecast has its own confirmation date. Keep the scenario bounds:
  // "latest" is neither a median nor an actual date.
  const hasWp = Boolean(project?.weightedProgress && (
    (project.weightedProgress.state && project.weightedProgress.state !== 'unknown')
    || Object.entries(project.weightedProgress).some(([k, v]) => k !== 'state' && v != null)
  ));
  const invalidAsOf = df.asOf != null && df.asOf !== '' && !projectDate(df.asOf);
  const sameCutoff = assessed && df.asOf === cutoff;
  const completedAt = sameCutoff && remainingWeight === 0 && df.state === 'completed'
    && projectDate(df.completedAt) && df.completedAt <= cutoff ? df.completedAt : null;
  const standaloneScenario = !hasWp && current && project?.origin !== 'workspace_auto'
    && df.state === 'available' && df.method === 'scenario' && !invalidAsOf
    && projectDate(df.earliest) && projectDate(df.latest) && df.earliest <= df.latest
    && (!projectDate(df.asOf) || projectDate(df.asOf) < df.earliest);
  const scenario = standaloneScenario || (sameCutoff && remainingWeight > 0 && df.state === 'available'
    && projectDate(df.earliest) && projectDate(df.latest) && cutoff < df.earliest && df.earliest <= df.latest);
  const unavailable = invalidAsOf || (df.state === 'completed' && !completedAt) || df.state === 'not_assessed'
    || (df.method === 'scenario' && df.state === 'available' && !scenario);
  const dateForecast = {
    state: unavailable ? 'not_assessed' : String(df.state || 'unknown'),
    asOf: projectDate(df.asOf),
    method: df.method || null,
    earliest: scenario ? df.earliest : null,
    latest: scenario ? df.latest : null,
    expectedDate: unavailable ? null : projectDate(df.expectedDate || df.medianDate),
    medianDate: unavailable ? null : projectDate(df.medianDate || df.expectedDate),
    optimisticDate: unavailable ? null : projectDate(df.optimisticDate),
    pessimisticDate: unavailable ? null : projectDate(df.pessimisticDate),
    completedAt,
    remainingWorkDays: unavailable ? null : amount(df.remainingWorkDays),
  };
  return { weightedProgress, dateForecast };
}

// Keep the unrounded ratio when one decimal would hide unfinished cards.
export function closedCardPercent(completed, total) {
  if (!(total > 0)) return 0;
  const pct = 100 * completed / total;
  const rounded = Math.round(pct * 10) / 10;
  return rounded === 100 && completed < total ? pct : rounded;
}

export function computeProjectLifecycleModel(
  project,
  { savedPlan = null, projectBaseline = null, velocityAll = null, periodData = null, todayIso = new Date().toISOString().slice(0, 10) } = {},
) {
  if (!project || typeof project !== 'object') return null;

  const tc = project.taskCounts || {};
  const { weightedProgress: wp, dateForecast: df } = readViewerProgress(project, todayIso);
  const tl = project.timeline || {};
  const cost = project.cost || {};
  const costVals = ['invalid', 'unavailable', 'unconfigured'].includes(cost.state) ? {} : cost.values || {};
  const viewer = readViewerCost(cost);
  const dailyList = Array.isArray(velocityAll?.series?.daily) ? velocityAll.series.daily : [];

  const nonEmptyDaily = dailyList.filter((d) => (d.commits || 0) > 0 || (d.prs || 0) > 0);
  const firstGitDate = nonEmptyDaily[0]?.date || dailyList[0]?.date || '';
  const lastGitDate = nonEmptyDaily[nonEmptyDaily.length - 1]?.date || '';

  let startDate = '';
  let startSource = 'unset';
  if (savedPlan?.startDate) {
    startDate = savedPlan.startDate;
    startSource = 'plan';
  } else if (tl.startDate) {
    startDate = tl.startDate;
    startSource = 'registry';
  } else if (firstGitDate) {
    startDate = firstGitDate;
    startSource = 'git';
  } else if (cost.asOf) {
    startDate = String(cost.asOf).slice(0, 10);
    startSource = 'asOf';
  } else {
    startDate = todayIso;
    startSource = 'default';
  }

  const totalTasks = Number(tc.total || 0);
  const completedTasks = Number(tc.completed || 0);
  const allCardsClosed = totalTasks > 0 && completedTasks === totalTasks;
  const workProgressPct = wp.percent ?? closedCardPercent(completedTasks, totalTasks);
  const progressLabel = wp.percent === null ? 'Закрыто карточек' : 'Принято по весу';

  const defaultPlannedHours = Number(costVals.planHours) > 0
    ? Number(costVals.planHours)
    : Math.max(8, (totalTasks > 0 ? totalTasks : 12) * 2);
  const rateRub = savedPlan?.rateRub ?? (Number(costVals.rateRub) > 0 ? Number(costVals.rateRub) : 1500);

  const plan = normalizeStoredProjectPlan(
    savedPlan || {
      startDate,
      targetEndDate: tl.stages?.[tl.stages.length - 1]?.plannedDate || '',
      plannedTasks: totalTasks > 0 ? totalTasks : 12,
      plannedHours: defaultPlannedHours,
      hoursPerDay: 6,
      workDaysPerWeek: 5,
      rateRub,
      plannedAiUsd: Number(costVals.confirmedAiUsd) > 0 ? Number(costVals.confirmedAiUsd) : 200,
      riskBufferPct: 20,
    },
  );

  // Normalized hours have one decimal place; keep integer units until division.
  const baseWorkDays = Math.max(1, Math.ceil(Math.round(plan.plannedHours * 10) / Math.round(plan.hoursPerDay * 10)));
  const bufferedWorkDays = Math.ceil(baseWorkDays * (100 + plan.riskBufferPct) / 100);
  const computedPlannedEnd = addWorkDays(startDate, baseWorkDays, plan.workDaysPerWeek);
  const plannedEndDate = plan.targetEndDate || (projectBaseline ? computedPlannedEnd
    : df.expectedDate || df.medianDate || computedPlannedEnd);
  const computedPessimisticEnd = addWorkDays(startDate, bufferedWorkDays, plan.workDaysPerWeek);

  const completedAt = df.completedAt || '';
  // The plan's historical pessimisticEndDate is a deterministic risk buffer.
  // Viewer scenario bounds are a separate estimate, not a statistical date.
  const bufferDate = forecastDate(savedPlan?.pessimisticEndDate);
  // A fallback date is useful for the schedule, but cannot invalidate recorded dates.
  const knownStart = startSource === 'plan' || startSource === 'registry'
    || (startSource === 'git' && Boolean(nonEmptyDaily[0]?.date));
  const effectiveStart = knownStart ? forecastDate(startDate) : null;
  const recordedBuffer = bufferDate && (!effectiveStart || bufferDate >= effectiveStart) ? bufferDate : null;
  const planWithBufferEndDate = recordedBuffer || forecastDate(computedPessimisticEnd);
  const bufferDateSource = !planWithBufferEndDate ? null : recordedBuffer ? 'project_plan'
    : savedPlan ? 'calculated_plan' : 'calculated_default';
  const earliest = forecastDate(df.earliest);
  const latest = forecastDate(df.latest);
  const asOf = forecastDate(df.asOf);
  const rawDf = project.dateForecast || {};
  const currentForecast = !completedAt && !project.stale && (rawDf.asOf == null || Boolean(asOf));
  const scenarioLatestDate = currentForecast && df.state === 'available' && df.method === 'scenario'
    && earliest && latest && (!effectiveStart || effectiveStart <= earliest) && earliest <= latest
    && (!asOf || asOf < earliest) ? latest : null;
  const scenarioEarliestDate = scenarioLatestDate ? earliest : null;
  const forecastEndDate = df.state === 'not_assessed' ? ''
    : completedAt || scenarioLatestDate || df.medianDate || df.expectedDate || plannedEndDate;
  const forecastEndSource = completedAt ? 'completed'
    : !(scenarioLatestDate || df.medianDate || df.expectedDate) ? 'calculated_plan'
      : project.origin === 'workspace_auto' ? 'project_plan' : 'viewer';
  const legacy = forecastDate(df.pessimisticDate);
  const viewerEstimateDate = currentForecast && !df.method && legacy && (!effectiveStart || legacy >= effectiveStart)
    && (!asOf || asOf <= legacy) && ['unknown', 'available', 'forecast'].includes(df.state || 'unknown')
    ? legacy : null;
  const pessimisticEndDate = viewerEstimateDate || (completedAt ? '' : planWithBufferEndDate || '');

  const totalPlannedDays = Math.max(1, calendarDaysBetween(startDate, plannedEndDate) ?? 1);
  const elapsedRef = completedAt || todayIso;
  const elapsedDays = Math.max(0, calendarDaysBetween(startDate, elapsedRef) ?? 0);
  const remainingDays = !forecastEndDate ? null : completedAt ? 0 : Math.max(0, calendarDaysBetween(todayIso, forecastEndDate) ?? 0);
  const timeProgressPct = completedAt
    ? 100
    : Math.min(100, Math.max(0, Math.round((elapsedDays / totalPlannedDays) * 1000) / 10));

  const spi = timeProgressPct > 0 && wp.percent !== null ? Math.round((wp.percent / timeProgressPct) * 100) / 100 : null;
  const scheduleDeltaDays = calendarDaysBetween(plannedEndDate, forecastEndDate);

  let scheduleStatus = 'ON_TRACK';
  let scheduleLabel = 'В графике';
  if (completedAt) {
    scheduleStatus = 'COMPLETED';
    scheduleLabel = 'Работы завершены';
  } else if (!forecastEndDate || (wp.percent === null && allCardsClosed) || wp.percent === 100) {
    scheduleStatus = 'NOT_ASSESSED';
    scheduleLabel = 'Завершение не подтверждено';
  } else if (scheduleDeltaDays !== null && scheduleDeltaDays < -1) {
    scheduleStatus = 'AHEAD';
    scheduleLabel = `Опережение на ${Math.abs(scheduleDeltaDays)} дн.`;
  } else if (scheduleDeltaDays !== null && scheduleDeltaDays > 5) {
    scheduleStatus = 'DELAYED';
    scheduleLabel = `Отставание +${scheduleDeltaDays} дн.`;
  } else if ((spi !== null && spi < 0.85) || (tc.blockers || 0) > 0) {
    scheduleStatus = 'AT_RISK';
    scheduleLabel = 'Риск сдвига';
  }

  // Day-1 initial budget vs confirmed & forecast cost
  // An edit replaces the old C3 estimate as a unit, whether local or linked.
  // A linked file owns the complete starting budget. An independent nested
  // estimate is already priced; do not add the scheduling model's defaults.
  const overridesLongPlan = savedPlan && Number(costVals.planHours) > 50000
    && plan.plannedHours !== Number(costVals.planHours);
  const sourcePlan = projectBaseline ? null : viewer.plan;
  const hasFlatPlanTotal = !projectBaseline && !sourcePlan && Object.hasOwn(costVals, 'planTotalRub');
  const flatPlan = hasFlatPlanTotal && !savedPlan;
  const noPlan = !projectBaseline && !savedPlan && !sourcePlan && !flatPlan
    && ['invalid', 'unconfigured', 'unavailable', 'available'].includes(cost.state);
  const useModel = !sourcePlan && !flatPlan && !noPlan;
  const planRubPerUsd = projectBaseline?.rubPerUsd ?? (sourcePlan
    ? exchangeRate(cost.exchange?.plan)
    : plan.rubPerUsdBaseline ?? (overridesLongPlan ? 85
      : exchangeRate(cost.exchange?.plan, flatAmount) ?? viewer.rubPerUsd
        ?? (useModel ? exchangeRate(velocityAll?.plannerBaseline) ?? 85 : null)));
  const initialLaborRub = useModel ? (plan.initialLaborRub ?? Math.round(plan.plannedHours * plan.rateRub)) : sourcePlan?.laborRub?.[1] ?? null;
  const initialAiRub = useModel ? (plan.initialAiRub ?? Math.round(plan.plannedAiUsd * planRubPerUsd)) : sourcePlan?.aiRub?.[1] ?? null;
  const riskReserveRub = useModel ? (plan.riskReserveRub ?? Math.round((initialLaborRub + initialAiRub) * (plan.riskBufferPct / 100))) : null;
  const flatOverrideTotal = useModel && !projectBaseline && !overridesLongPlan && hasFlatPlanTotal && plan.initialTotalRub == null
    ? flatAmount(costVals.planTotalRub)
    : null;
  const initialTotalRub = useModel
    ? (plan.initialTotalRub ?? flatOverrideTotal ?? (initialLaborRub + initialAiRub + riskReserveRub))
    : flatPlan ? flatAmount(costVals.planTotalRub) : sourcePlan?.totalRub?.[1] ?? null;
  const initialTotalUsd = useModel && plan.initialTotalUsd != null
    ? plan.initialTotalUsd
    : sourcePlan ? sourcePlan.totalUsd?.[1] ?? null : usdAtRate(initialTotalRub, planRubPerUsd);
  const { confirmedTotalRub, forecastTotalRub } = viewer;
  const budgetDeltaRub = forecastTotalRub !== null && initialTotalRub !== null ? forecastTotalRub - initialTotalRub : null;

  const regStages = Array.isArray(tl.stages) ? tl.stages : [];
  let stages;
  if (regStages.length > 0) {
    stages = regStages.map((s) => {
      const actual = projectDate(s.actualDate);
      const done = actual && actual <= (projectDate(tl.today) || todayIso);
      return {
        id: s.id,
        name: s.name,
        plannedDate: s.plannedDate || '—',
        actualDate: done ? actual : '—',
        state: done ? 'done' : 'pending',
        taskCount: Array.isArray(s.taskIds) ? s.taskIds.length : 0,
      };
    });
  } else {
    const milestoneNames = [
      '1. Приёмка и ТЗ (G4)',
      '2. Архитектура и Контракты',
      '3. Реализация ядра',
      '4. Тесты и Quality Gate',
      '5. Приёмка и Сдача',
    ];
    stages = milestoneNames.map((name, idx) => {
      const frac = (idx + 1) / milestoneNames.length;
      const stageWorkDay = Math.max(1, Math.round(baseWorkDays * frac));
      const stDate = idx === 0 ? startDate : addWorkDays(startDate, stageWorkDay, plan.workDaysPerWeek);
      return {
        id: `stage-${idx + 1}`,
        name,
        plannedDate: stDate,
        actualDate: '—',
        state: 'planned',
        taskCount: Math.round(plan.plannedTasks / milestoneNames.length),
      };
    });
  }

  // Burndown series
  let burndown = [];
  const rwPoints = Array.isArray(periodData?.remainingWork?.points) ? periodData.remainingWork.points : [];
  if (rwPoints.length >= 2) {
    const measured = (pt) => pt.state === 'available' ? amount(pt.remainingWeight) : null;
    const firstRem = measured(rwPoints[0]);
    burndown = rwPoints.map((pt, i) => ({
      label: String(pt.date || pt.label || i).slice(5),
      plannedRemaining: firstRem === null ? null : Math.round(firstRem * (1 - i / (rwPoints.length - 1)) * 10) / 10,
      actualRemaining: measured(pt),
    }));
  } else if (dailyList.length > 0) {
    // Keep the reference line, but Git activity is not measured remaining work.
    const targetTotal = Math.max(totalTasks, plan.plannedTasks, 1);
    const totalWindowDays = Math.max(1, dailyList.length - 1);
    burndown = dailyList.map((d, i) => ({
      label: d.date.slice(5).split('-').reverse().join('.'),
      plannedRemaining: Math.round(targetTotal * (1 - i / totalWindowDays)),
      actualRemaining: null,
    }));
  }

  const velKpi = velocityAll?.kpi || {};
  const avgPrPerHr = Number(velKpi.prsPerActiveHour || 0);
  const money = (value, unit) => value === null ? '—' : `${value.toLocaleString('ru-RU')} ${unit}`;
  const verdictBullets = [
    `Закрыто карточек: ${completedTasks} из ${totalTasks}. Прошло ${timeProgressPct}% планового срока (${elapsedDays} дн. от старта ${startDate}).`,
    avgPrPerHr > 0
      ? `Средний темп за всё время: ${avgPrPerHr} PR/ч · PR: ${velKpi.mergedPrs ?? 0} · Активных часов: ~${velKpi.activeHours ?? 0} ч · CI Pass: ${velKpi.ciPassRatePct ?? '—'}%.`
      : 'Загрузите серию Worklog & Velocity (окно «all») для детального расчёта темпа PR/ч и активных часов.',
    `Начальная оценка проекта: ${money(initialTotalRub, '₽')} (${money(initialTotalUsd, '$')}) · Подтверждено: ${money(confirmedTotalRub, '₽')} · Прогноз итого: ${money(forecastTotalRub, '₽')}.`,
    (tc.blockers || 0) > 0 || (tc.actionsRequired || 0) > 0
      ? `Требует внимания: блокеров ${tc.blockers || 0}, задач к решению владельца ${tc.actionsRequired || 0}.`
      : 'В карточках не отмечены блокировки и запросы решения.',
  ];

  return {
    projectId: project.id,
    startDate,
    startSource,
    todayIso,
    firstGitDate,
    lastGitDate,
    plan,
    schedule: {
      plannedEndDate,
      forecastEndDate,
      forecastEndSource,
      forecastStartDate: scenarioEarliestDate || '',
      startIsPlaceholder: !effectiveStart,
      pessimisticEndDate,
      planWithBufferEndDate,
      bufferDateSource,
      scenarioLatestDate,
      viewerEstimateDate,
      // The statistical source exposes p85Hours only. No date distribution is supplied.
      p85EndDate: null,
      progressLabel,
      acceptedPct: wp.percent,
      completedAt,
      elapsedDays,
      totalPlannedDays,
      remainingDays,
      baseWorkDays,
      bufferedWorkDays,
      timeProgressPct,
      workProgressPct,
      spi,
      scheduleDeltaDays,
      status: scheduleStatus,
      statusLabel: scheduleLabel,
    },
    cost: {
      initialLaborRub,
      initialAiRub,
      riskReserveRub,
      initialTotalRub,
      initialTotalUsd,
      ...viewer,
      plan: sourcePlan,
      planSource: useModel ? 'model' : noPlan ? 'unavailable' : 'viewer',
      budgetDeltaRub,
      planRubPerUsd,
    },
    stages,
    burndown,
    verdict: {
      statusLabel: scheduleLabel,
      tone: scheduleStatus === 'COMPLETED' || scheduleStatus === 'AHEAD' || scheduleStatus === 'ON_TRACK' ? 'ok' : 'warn',
      headline: completedAt
        ? `Работы завершены ${completedAt} (принято по весу: ${wp.percent}%)`
        : `${scheduleLabel}: старт ${startDate} · ${forecastEndDate ? 'ориентир ' + forecastEndDate : 'прогноз не рассчитан'}`,
      bullets: verdictBullets,
    },
  };
}
