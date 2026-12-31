import fs from 'node:fs';
import { CHANNELS, CLI_FRESHNESS_STATES, HEALTH_LIGHTS } from './schema.mjs';
import { ArbiterError, withImmediateTx } from './db.mjs';

function assertFreshnessStatus(status) {
  if (!CLI_FRESHNESS_STATES.includes(status)) {
    throw new ArbiterError('ERR_INVALID_FRESHNESS_STATUS', 400, `Unsupported CLI freshness status "${status}".`, {
      status
    });
  }
}

function normalizeEffort(effortLevel, fallback = 'default') {
  if (typeof effortLevel !== 'string' || effortLevel.trim().length === 0) {
    return fallback;
  }
  return effortLevel.trim().toLowerCase();
}

function assertChannel(channel) {
  if (!CHANNELS.includes(channel)) {
    throw new ArbiterError('ERR_INVALID_CHANNEL', 400, `Unsupported channel "${channel}".`, { channel });
  }
}

function assertHealthLight(light) {
  if (!HEALTH_LIGHTS.includes(light)) {
    throw new ArbiterError('ERR_INVALID_HEALTH_LIGHT', 400, `Unsupported health light "${light}".`, { light });
  }
}

function safeParseJsonObject(raw, fallback = {}) {
  if (typeof raw !== 'string' || raw.trim().length === 0) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Computes deterministic 0..100 composite quality score from per-model telemetry metrics.
 * @param {{ runs_total: number, runs_succeeded: number, first_pass_count: number, waste_ratio_avg: number, scope_violations: number, oracle_failures: number, timeouts_or_crashes: number }} row
 * @returns {number}
 */
export function computeCompositeScore(row) {
  const runs = Math.max(0, Number(row.runs_total) || 0);
  if (runs === 0) return 0;

  const successRate = (Number(row.runs_succeeded) || 0) / runs;
  const firstPassRate = (Number(row.first_pass_count) || 0) / runs;
  const wastePenalty = Math.min(1, Math.max(0, Number(row.waste_ratio_avg) || 0));
  const faultRate = Math.min(
    1,
    ((Number(row.scope_violations) || 0) +
      (Number(row.oracle_failures) || 0) +
      (Number(row.timeouts_or_crashes) || 0)) / runs
  );

  const raw =
    successRate * 45 +
    firstPassRate * 35 +
    (1 - wastePenalty) * 10 +
    (1 - faultRate) * 10;

  return Number(Math.max(0, Math.min(100, raw)).toFixed(2));
}

/**
 * Upserts a provider/model/channel toggle & health status while preserving run telemetry counters.
 * Enforces owner rule: disabled providers ALWAYS show RED.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ providerId: string, modelId: string, channel: string, enabled?: boolean, healthLight?: string, healthReason?: string, nowUtc?: string }} params
 */
export function upsertProviderHealth(db, {
  providerId,
  modelId,
  channel,
  effortLevel = null,
  enabled = true,
  healthLight = 'RED',
  healthReason = 'NOT_PROBED',
  cliVersion = null,
  cliLatestVersion = null,
  cliFreshnessStatus = null,
  cliLastCheckedUtc = null,
  nowUtc = new Date().toISOString()
}) {
  if (!providerId || !modelId) {
    throw new ArbiterError('ERR_INVALID_PROVIDER_MODEL', 400, 'providerId and modelId are required.');
  }
  assertChannel(channel);
  assertHealthLight(healthLight);
  if (cliFreshnessStatus !== null) {
    assertFreshnessStatus(cliFreshnessStatus);
  }

  const isEnabled = Boolean(enabled);
  const effectiveLight = isEnabled ? healthLight : 'RED';
  const effectiveReason = isEnabled
    ? (healthReason || (effectiveLight === 'GREEN' ? 'READY' : 'NOT_PROBED'))
    : (healthReason && healthReason !== 'READY' && healthReason !== 'NOT_PROBED'
      ? healthReason
      : 'DISABLED_BY_USER');

  return withImmediateTx(db, () => {
    const eff = normalizeEffort(effortLevel, 'default');
    const existing = db
      .prepare('SELECT * FROM model_telemetry_stats WHERE provider_id = ? AND model_id = ? AND channel = ? AND effort_level = ?')
      .get(providerId, modelId, channel, eff);

    const effCliVer = cliVersion ?? existing?.cli_version ?? null;
    const effCliLatest = cliLatestVersion ?? existing?.cli_latest_version ?? null;
    const effFreshness = cliFreshnessStatus ?? existing?.cli_freshness_status ?? 'NOT_CHECKED';
    const effCheckedUtc = cliLastCheckedUtc ?? existing?.cli_last_checked_utc ?? null;

    db.prepare(`
      INSERT INTO model_telemetry_stats (
        provider_id, model_id, channel, effort_level, enabled, health_light, health_reason,
        cli_version, cli_latest_version, cli_freshness_status, cli_last_checked_utc, updated_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_id, model_id, channel, effort_level) DO UPDATE SET
        enabled = excluded.enabled,
        health_light = excluded.health_light,
        health_reason = excluded.health_reason,
        cli_version = excluded.cli_version,
        cli_latest_version = excluded.cli_latest_version,
        cli_freshness_status = excluded.cli_freshness_status,
        cli_last_checked_utc = excluded.cli_last_checked_utc,
        updated_at_utc = excluded.updated_at_utc
    `).run(
      providerId, modelId, channel, eff, isEnabled ? 1 : 0, effectiveLight, effectiveReason,
      effCliVer, effCliLatest, effFreshness, effCheckedUtc, nowUtc
    );

    return db
      .prepare('SELECT * FROM model_telemetry_stats WHERE provider_id = ? AND model_id = ? AND channel = ? AND effort_level = ?')
      .get(providerId, modelId, channel, eff);
  });
}

/**
 * Updates CLI binary version, latest upstream version, freshness status, and last-checked timestamp.
 */
export function updateCliFreshness(db, {
  providerId,
  modelId = 'default',
  channel = 'CLI',
  effortLevel = null,
  cliVersion = null,
  cliLatestVersion = null,
  freshnessStatus = null,
  checkedAtUtc = new Date().toISOString()
}) {
  if (!providerId || !modelId) {
    throw new ArbiterError('ERR_INVALID_PROVIDER_MODEL', 400, 'providerId and modelId are required.');
  }
  assertChannel(channel);

  let derivedStatus = freshnessStatus;
  if (!derivedStatus) {
    if (!cliVersion) {
      derivedStatus = 'NOT_INSTALLED';
    } else if (!cliLatestVersion) {
      derivedStatus = 'CHECK_FAILED';
    } else {
      derivedStatus = String(cliVersion).trim() === String(cliLatestVersion).trim()
        ? 'UP_TO_DATE'
        : 'UPDATE_AVAILABLE';
    }
  }
  assertFreshnessStatus(derivedStatus);

  return withImmediateTx(db, () => {
    const eff = normalizeEffort(effortLevel, 'default');
    const existing = db
      .prepare('SELECT * FROM model_telemetry_stats WHERE provider_id = ? AND model_id = ? AND channel = ? AND effort_level = ?')
      .get(providerId, modelId, channel, eff);

    if (!existing) {
      db.prepare(`
        INSERT INTO model_telemetry_stats (
          provider_id, model_id, channel, effort_level, enabled, health_light, health_reason,
          cli_version, cli_latest_version, cli_freshness_status, cli_last_checked_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, 1, 'RED', 'NOT_PROBED', ?, ?, ?, ?, ?)
      `).run(providerId, modelId, channel, eff, cliVersion, cliLatestVersion, derivedStatus, checkedAtUtc, checkedAtUtc);
    } else {
      db.prepare(`
        UPDATE model_telemetry_stats
        SET cli_version = ?,
            cli_latest_version = ?,
            cli_freshness_status = ?,
            cli_last_checked_utc = ?,
            updated_at_utc = ?
        WHERE provider_id = ? AND model_id = ? AND channel = ? AND effort_level = ?
      `).run(cliVersion, cliLatestVersion, derivedStatus, checkedAtUtc, checkedAtUtc, providerId, modelId, channel, eff);
    }

    return db
      .prepare('SELECT * FROM model_telemetry_stats WHERE provider_id = ? AND model_id = ? AND channel = ? AND effort_level = ?')
      .get(providerId, modelId, channel, eff);
  });
}

/**
 * Atomically updates per-model telemetry statistics inside the caller's transaction (or creates one).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   providerId: string,
 *   modelId: string,
 *   channel: string,
 *   succeeded: boolean,
 *   firstPass?: boolean,
 *   rework?: boolean,
 *   scopeViolation?: boolean,
 *   oracleFailure?: boolean,
 *   timeoutOrCrash?: boolean,
 *   tokensIn?: number,
 *   tokensCached?: number,
 *   tokensOut?: number,
 *   costUsd?: number,
 *   cacheSavingsUsd?: number,
 *   durationSec?: number,
 *   wasteRatio?: number,
 *   domain?: string | null,
 *   domainScore?: number | null,
 *   healthLight?: string | null,
 *   healthReason?: string | null,
 *   nowUtc?: string
 * }} delta
 */
export const DEFAULT_TIMEOUT_RED_THRESHOLD = 1;

export function recordRunTelemetry(db, delta) {
  const {
    providerId,
    modelId,
    channel,
    effortLevel = null,
    succeeded,
    firstPass = false,
    rework = false,
    scopeViolation = false,
    oracleFailure = false,
    timeoutOrCrash = false,
    tokensIn = 0,
    tokensCached = 0,
    tokensOut = 0,
    costUsd = 0,
    cacheSavingsUsd = 0,
    durationSec = 0,
    wasteRatio = 0,
    domain = null,
    domainScore = null,
    healthLight = null,
    healthReason = null,
    timeoutRedThreshold = DEFAULT_TIMEOUT_RED_THRESHOLD,
    cliVersion = null,
    cliLatestVersion = null,
    cliFreshnessStatus = null,
    cliLastCheckedUtc = null,
    nowUtc = new Date().toISOString()
  } = delta;

  if (!providerId || !modelId) {
    throw new ArbiterError('ERR_INVALID_PROVIDER_MODEL', 400, 'providerId and modelId are required.');
  }
  assertChannel(channel);
  if (healthLight !== null) {
    assertHealthLight(healthLight);
  }
  if (cliFreshnessStatus !== null) {
    assertFreshnessStatus(cliFreshnessStatus);
  }

  return withImmediateTx(db, () => {
    const nextEffort = normalizeEffort(effortLevel, 'default');
    const existing = db
      .prepare('SELECT * FROM model_telemetry_stats WHERE provider_id = ? AND model_id = ? AND channel = ? AND effort_level = ?')
      .get(providerId, modelId, channel, nextEffort);

    const prevRuns = existing ? Number(existing.runs_total) : 0;
    const nextRuns = prevRuns + 1;
    const nextSucceeded = (existing ? Number(existing.runs_succeeded) : 0) + (succeeded ? 1 : 0);
    const nextFirstPass = (existing ? Number(existing.first_pass_count) : 0) + (firstPass ? 1 : 0);
    const nextReworks = (existing ? Number(existing.reworks_count) : 0) + (rework ? 1 : 0);
    const nextScopeViol = (existing ? Number(existing.scope_violations) : 0) + (scopeViolation ? 1 : 0);
    const nextOracleFail = (existing ? Number(existing.oracle_failures) : 0) + (oracleFailure ? 1 : 0);
    const nextTimeouts = (existing ? Number(existing.timeouts_or_crashes) : 0) + (timeoutOrCrash ? 1 : 0);

    const nextTokensIn = (existing ? Number(existing.tokens_in_total) : 0) + Math.max(0, Number(tokensIn) || 0);
    const nextTokensCached = (existing ? Number(existing.tokens_cached_total) : 0) + Math.max(0, Number(tokensCached) || 0);
    const nextTokensOut = (existing ? Number(existing.tokens_out_total) : 0) + Math.max(0, Number(tokensOut) || 0);
    const nextCostUsd = Number(((existing ? Number(existing.cost_usd_total) : 0) + Math.max(0, Number(costUsd) || 0)).toFixed(6));
    const nextCacheSavings = Number(((existing ? Number(existing.cache_savings_total) : 0) + Math.max(0, Number(cacheSavingsUsd) || 0)).toFixed(6));

    const curDuration = Math.max(0, Number(durationSec) || 0);
    const prevAvgDuration = existing ? Number(existing.avg_duration_sec) : 0;
    const nextAvgDuration = Number((((prevAvgDuration * prevRuns) + curDuration) / nextRuns).toFixed(3));

    const runTps = curDuration > 0 ? Math.max(0, Number(tokensOut) || 0) / curDuration : 0;
    const prevAvgTps = existing ? Number(existing.avg_tokens_per_sec) : 0;
    const nextAvgTps = Number((((prevAvgTps * prevRuns) + runTps) / nextRuns).toFixed(2));

    const curWaste = Math.min(1, Math.max(0, Number(wasteRatio) || 0));
    const prevWaste = existing ? Number(existing.waste_ratio_avg) : 0;
    const nextWaste = Number((((prevWaste * prevRuns) + curWaste) / nextRuns).toFixed(4));

    const domainScores = safeParseJsonObject(existing?.domain_scores_json, {});
    if (domain && typeof domain === 'string') {
      const sampleScore = domainScore !== null && Number.isFinite(Number(domainScore))
        ? Number(domainScore)
        : (succeeded ? 1.0 : 0.0);
      const prevDomain = Number.isFinite(Number(domainScores[domain])) ? Number(domainScores[domain]) : sampleScore;
      domainScores[domain] = Number((prevDomain * 0.7 + sampleScore * 0.3).toFixed(3));
    }

    const enabled = existing ? Number(existing.enabled) : 1;
    const effectiveRedThreshold = Math.max(1, Number(timeoutRedThreshold) || DEFAULT_TIMEOUT_RED_THRESHOLD);
    let nextLight;
    let nextReason;
    if (enabled === 0) {
      nextLight = 'RED';
      nextReason = existing?.health_reason || 'DISABLED_BY_USER';
    } else if (healthLight !== null) {
      nextLight = healthLight;
      nextReason = healthReason ?? (existing ? existing.health_reason : 'READY');
    } else if (timeoutOrCrash && nextTimeouts >= effectiveRedThreshold) {
      nextLight = 'RED';
      nextReason = healthReason ?? 'RUN_TIMEOUT_OR_CRASH';
    } else if (succeeded && !timeoutOrCrash && existing?.health_reason === 'RUN_TIMEOUT_OR_CRASH') {
      nextLight = 'GREEN';
      nextReason = healthReason ?? 'READY';
    } else if (!existing) {
      nextLight = 'RED';
      nextReason = healthReason ?? (timeoutOrCrash ? 'RUN_TIMEOUT_OR_CRASH' : (succeeded ? 'NOT_PROBED' : 'UNPROBED_OR_FAILED'));
    } else {
      nextLight = existing.health_light;
      nextReason = healthReason ?? existing.health_reason;
    }
    const nextCliVer = cliVersion ?? existing?.cli_version ?? null;
    const nextCliLatest = cliLatestVersion ?? existing?.cli_latest_version ?? null;
    const nextFreshness = cliFreshnessStatus ?? existing?.cli_freshness_status ?? 'NOT_CHECKED';
    const nextCheckedUtc = cliLastCheckedUtc ?? existing?.cli_last_checked_utc ?? null;

    const composite = computeCompositeScore({
      runs_total: nextRuns,
      runs_succeeded: nextSucceeded,
      first_pass_count: nextFirstPass,
      waste_ratio_avg: nextWaste,
      scope_violations: nextScopeViol,
      oracle_failures: nextOracleFail,
      timeouts_or_crashes: nextTimeouts
    });

    db.prepare(`
      INSERT INTO model_telemetry_stats (
        provider_id, model_id, channel, effort_level, enabled, health_light, health_reason,
        cli_version, cli_latest_version, cli_freshness_status, cli_last_checked_utc,
        runs_total, runs_succeeded, first_pass_count, reworks_count,
        scope_violations, oracle_failures, timeouts_or_crashes,
        tokens_in_total, tokens_cached_total, tokens_out_total,
        cost_usd_total, cache_savings_total, avg_duration_sec, avg_tokens_per_sec,
        composite_score, waste_ratio_avg, domain_scores_json, last_run_utc, updated_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_id, model_id, channel, effort_level) DO UPDATE SET
        enabled = excluded.enabled,
        health_light = excluded.health_light,
        health_reason = excluded.health_reason,
        cli_version = excluded.cli_version,
        cli_latest_version = excluded.cli_latest_version,
        cli_freshness_status = excluded.cli_freshness_status,
        cli_last_checked_utc = excluded.cli_last_checked_utc,
        runs_total = excluded.runs_total,
        runs_succeeded = excluded.runs_succeeded,
        first_pass_count = excluded.first_pass_count,
        reworks_count = excluded.reworks_count,
        scope_violations = excluded.scope_violations,
        oracle_failures = excluded.oracle_failures,
        timeouts_or_crashes = excluded.timeouts_or_crashes,
        tokens_in_total = excluded.tokens_in_total,
        tokens_cached_total = excluded.tokens_cached_total,
        tokens_out_total = excluded.tokens_out_total,
        cost_usd_total = excluded.cost_usd_total,
        cache_savings_total = excluded.cache_savings_total,
        avg_duration_sec = excluded.avg_duration_sec,
        avg_tokens_per_sec = excluded.avg_tokens_per_sec,
        composite_score = excluded.composite_score,
        waste_ratio_avg = excluded.waste_ratio_avg,
        domain_scores_json = excluded.domain_scores_json,
        last_run_utc = excluded.last_run_utc,
        updated_at_utc = excluded.updated_at_utc
    `).run(
      providerId, modelId, channel, nextEffort, enabled, nextLight, nextReason,
      nextCliVer, nextCliLatest, nextFreshness, nextCheckedUtc,
      nextRuns, nextSucceeded, nextFirstPass, nextReworks,
      nextScopeViol, nextOracleFail, nextTimeouts,
      nextTokensIn, nextTokensCached, nextTokensOut,
      nextCostUsd, nextCacheSavings, nextAvgDuration, nextAvgTps,
      composite, nextWaste, JSON.stringify(domainScores), nowUtc, nowUtc
    );

    return db
      .prepare('SELECT * FROM model_telemetry_stats WHERE provider_id = ? AND model_id = ? AND channel = ? AND effort_level = ?')
      .get(providerId, modelId, channel, nextEffort);
  });
}

/**
 * Queries per-model telemetry statistics with optional filters and aggregate summary.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ providerId?: string | null, modelId?: string | null, channel?: string | null, effortLevel?: string | null, onlyEnabledGreen?: boolean }} [filters]
 */
export function getModelTelemetryStats(db, {
  providerId = null,
  modelId = null,
  channel = null,
  effortLevel = null,
  onlyEnabledGreen = false
} = {}) {
  const where = [];
  const args = [];
  if (providerId) {
    where.push('provider_id = ?');
    args.push(providerId);
  }
  if (modelId) {
    where.push('model_id = ?');
    args.push(modelId);
  }
  if (channel) {
    assertChannel(channel);
    where.push('channel = ?');
    args.push(channel);
  }
  if (effortLevel) {
    where.push('effort_level = ?');
    args.push(normalizeEffort(effortLevel, 'default'));
  }
  if (onlyEnabledGreen) {
    where.push("enabled = 1 AND health_light = 'GREEN'");
  }

  const sql = `
    SELECT * FROM model_telemetry_stats
    ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY composite_score DESC, runs_total DESC, provider_id ASC, model_id ASC
  `;
  const rawRows = db.prepare(sql).all(...args);
  const rows = rawRows.map((row) => ({
    ...row,
    enabled: row.enabled === 1,
    effortLevel: row.effort_level || 'default',
    cliVersion: row.cli_version ?? null,
    cliLatestVersion: row.cli_latest_version ?? null,
    cliFreshnessStatus: row.cli_freshness_status || 'NOT_CHECKED',
    cliLastCheckedUtc: row.cli_last_checked_utc ?? null,
    domainScores: safeParseJsonObject(row.domain_scores_json, {}),
    lastFailureReason: (Number(row.timeouts_or_crashes) > 0 || row.health_light === 'RED')
      ? (row.health_reason || 'RUN_TIMEOUT_OR_CRASH')
      : null
  }));

  let totalRuns = 0;
  let totalSucceeded = 0;
  let totalFirstPass = 0;
  let totalTokensIn = 0;
  let totalTokensCached = 0;
  let totalTokensOut = 0;
  let totalCostUsd = 0;
  let totalCacheSavingsUsd = 0;
  let enabledCount = 0;
  let greenCount = 0;
  let redCount = 0;

  for (const r of rows) {
    if (r.enabled) enabledCount += 1;
    if (r.enabled && r.health_light === 'GREEN') greenCount += 1;
    else redCount += 1;
    totalRuns += Number(r.runs_total) || 0;
    totalSucceeded += Number(r.runs_succeeded) || 0;
    totalFirstPass += Number(r.first_pass_count) || 0;
    totalTokensIn += Number(r.tokens_in_total) || 0;
    totalTokensCached += Number(r.tokens_cached_total) || 0;
    totalTokensOut += Number(r.tokens_out_total) || 0;
    totalCostUsd += Number(r.cost_usd_total) || 0;
    totalCacheSavingsUsd += Number(r.cache_savings_total) || 0;
  }

  return {
    rows,
    summary: {
      modelsTracked: rows.length,
      enabledCount,
      greenCount,
      redCount,
      totalRuns,
      totalSucceeded,
      firstPassRate: totalRuns > 0 ? Number((totalFirstPass / totalRuns).toFixed(4)) : 0,
      totalTokensIn,
      totalTokensCached,
      totalTokensOut,
      totalCostUsd: Number(totalCostUsd.toFixed(6)),
      totalCacheSavingsUsd: Number(totalCacheSavingsUsd.toFixed(6)),
      healthPolicy: { timeoutRedThreshold: DEFAULT_TIMEOUT_RED_THRESHOLD }
    }
  };
}

/**
 * Safely imports baseline model scoreboard JSON from a legacy hub into model_telemetry_stats.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} scoreboardPath
 * @param {string} [nowUtc]
 */
export function importLegacyScoreboard(db, scoreboardPath, nowUtc = new Date().toISOString()) {
  if (!scoreboardPath || !fs.existsSync(scoreboardPath)) {
    return { importedCount: 0, skipped: true };
  }
  const raw = fs.readFileSync(scoreboardPath, 'utf8');
  const data = JSON.parse(raw);
  const items = Array.isArray(data)
    ? data
    : (Array.isArray(data?.entries) ? data.entries : Object.entries(data || {}).map(([k, v]) => ({ provider_id: k, ...v })));

  let importedCount = 0;
  withImmediateTx(db, () => {
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const providerId = String(item.providerId || item.provider_id || item.agent || '').trim();
      const modelId = String(item.modelId || item.model_id || item.model || 'default').trim();
      const rawChannel = String(item.channel || 'CLI').toUpperCase();
      const channel = CHANNELS.includes(rawChannel) ? rawChannel : 'CLI';
      const effortLevel = normalizeEffort(item.effortLevel ?? item.effort_level, 'default');
      if (!providerId) continue;

      const existing = db
        .prepare('SELECT runs_total FROM model_telemetry_stats WHERE provider_id = ? AND model_id = ? AND channel = ? AND effort_level = ?')
        .get(providerId, modelId, channel, effortLevel);
      if (existing && existing.runs_total > 0) {
        continue;
      }

      const runsTotal = Math.max(0, Number(item.runsTotal ?? item.runs_total ?? item.runs ?? 0) || 0);
      const runsSucceeded = Math.max(0, Number(item.runsSucceeded ?? item.runs_succeeded ?? item.succeeded ?? runsTotal) || 0);
      const firstPass = Math.max(0, Number(item.firstPassCount ?? item.first_pass_count ?? runsSucceeded) || 0);
      const costUsd = Math.max(0, Number(item.costUsdTotal ?? item.cost_usd_total ?? 0) || 0);
      const tokensIn = Math.max(0, Number(item.tokensInTotal ?? item.tokens_in_total ?? 0) || 0);
      const tokensOut = Math.max(0, Number(item.tokensOutTotal ?? item.tokens_out_total ?? 0) || 0);
      const enabled = item.enabled === false ? 0 : 1;
      const light = enabled === 1 && String(item.healthLight || item.health_light || 'GREEN').toUpperCase() === 'GREEN'
        ? 'GREEN'
        : 'RED';

      const composite = computeCompositeScore({
        runs_total: runsTotal,
        runs_succeeded: runsSucceeded,
        first_pass_count: firstPass,
        waste_ratio_avg: 0,
        scope_violations: 0,
        oracle_failures: 0,
        timeouts_or_crashes: 0
      });

      db.prepare(`
        INSERT OR IGNORE INTO model_telemetry_stats (
          provider_id, model_id, channel, effort_level, enabled, health_light, health_reason,
          runs_total, runs_succeeded, first_pass_count, tokens_in_total, tokens_out_total,
          cost_usd_total, composite_score, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        providerId, modelId, channel, effortLevel, enabled, light, light === 'GREEN' ? 'IMPORTED_LEGACY' : 'DISABLED_BY_USER',
        runsTotal, runsSucceeded, firstPass, tokensIn, tokensOut, costUsd, composite, nowUtc
      );
      importedCount += 1;
    }
  });

  return { importedCount, skipped: false };
}
