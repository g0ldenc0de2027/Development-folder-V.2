import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Safely inspects the ARBITER SQLite WAL runtime ledger (.work/arbiter/runtime.sqlite) in read-only mode.
 * Returns structured empty state when the ledger has not yet been initialized.
 * @param {string} v2Root
 * @param {string} [dbPathOverride]
 */
export async function readArbiterLedgerSnapshot(v2Root, dbPathOverride = '') {
  const dbPath = dbPathOverride
    ? path.resolve(dbPathOverride)
    : (v2Root ? path.join(v2Root, '.work', 'arbiter', 'runtime.sqlite') : '');

  const empty = {
    available: false,
    dbPath,
    tasksByState: {},
    tasksTotal: 0,
    activeRunsCount: 0,
    eventsCount: 0,
    telemetryRows: [],
    telemetrySummary: {
      modelsTracked: 0,
      enabledCount: 0,
      greenCount: 0,
      redCount: 0,
      totalRuns: 0,
      totalSucceeded: 0,
      firstPassRate: 0,
      totalTokensIn: 0,
      totalTokensCached: 0,
      totalTokensOut: 0,
      totalCostUsd: 0,
      totalCacheSavingsUsd: 0,
    },
  };

  if (!dbPath) return empty;
  try {
    await fs.access(dbPath);
  } catch {
    return empty;
  }

  let db = null;
  try {
    const sqliteMod = await import('node:sqlite');
    if (typeof sqliteMod?.DatabaseSync !== 'function') {
      return { ...empty, error: 'NODE_SQLITE_UNAVAILABLE' };
    }
    db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });

    const stateRows = db
      .prepare('SELECT lifecycle_state AS state, COUNT(*) AS cnt FROM tasks GROUP BY lifecycle_state')
      .all();
    const tasksByState = {};
    let tasksTotal = 0;
    for (const r of stateRows) {
      tasksByState[r.state] = Number(r.cnt) || 0;
      tasksTotal += tasksByState[r.state];
    }

    const activeRunsRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM runs WHERE state IN ('STARTING', 'RUNNING')")
      .get();
    const eventsRow = db.prepare('SELECT COUNT(*) AS cnt FROM events').get();
    const statsRows = db
      .prepare('SELECT * FROM model_telemetry_stats ORDER BY composite_score DESC, runs_total DESC')
      .all();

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

    const telemetryRows = statsRows.map((row) => {
      let domainScores = {};
      try {
        domainScores = JSON.parse(row.domain_scores_json || '{}') || {};
      } catch {
        domainScores = {};
      }
      const isEnabled = row.enabled === 1;
      const isGreen = isEnabled && row.health_light === 'GREEN';
      if (isEnabled) enabledCount += 1;
      if (isGreen) greenCount += 1;
      else redCount += 1;

      const runs = Number(row.runs_total) || 0;
      const succ = Number(row.runs_succeeded) || 0;
      const fp = Number(row.first_pass_count) || 0;
      const tIn = Number(row.tokens_in_total) || 0;
      const tCached = Number(row.tokens_cached_total) || 0;
      const tOut = Number(row.tokens_out_total) || 0;
      const cost = Number(row.cost_usd_total) || 0;
      const savings = Number(row.cache_savings_total) || 0;

      totalRuns += runs;
      totalSucceeded += succ;
      totalFirstPass += fp;
      totalTokensIn += tIn;
      totalTokensCached += tCached;
      totalTokensOut += tOut;
      totalCostUsd += cost;
      totalCacheSavingsUsd += savings;

      return {
        providerId: row.provider_id,
        modelId: row.model_id,
        channel: row.channel,
        enabled: isEnabled,
        healthLight: isGreen ? 'GREEN' : 'RED',
        healthReason: row.health_reason || 'NOT_PROBED',
        runsTotal: runs,
        runsSucceeded: succ,
        firstPassCount: fp,
        reworksCount: Number(row.reworks_count) || 0,
        scopeViolations: Number(row.scope_violations) || 0,
        oracleFailures: Number(row.oracle_failures) || 0,
        timeoutsOrCrashes: Number(row.timeouts_or_crashes) || 0,
        tokensInTotal: tIn,
        tokensCachedTotal: tCached,
        tokensOutTotal: tOut,
        totalTokens: tIn + tOut,
        costUsdTotal: Math.round(cost * 10000) / 10000,
        cacheSavingsTotal: Math.round(savings * 10000) / 10000,
        avgDurationSec: Number(row.avg_duration_sec) || 0,
        avgTokensPerSec: Number(row.avg_tokens_per_sec) || 0,
        compositeScore: Number(row.composite_score) || 0,
        wasteRatioAvg: Number(row.waste_ratio_avg) || 0,
        domainScores,
        lastRunUtc: row.last_run_utc || null,
      };
    });

    return {
      available: true,
      dbPath,
      tasksByState,
      tasksTotal,
      activeRunsCount: Number(activeRunsRow?.cnt || 0),
      eventsCount: Number(eventsRow?.cnt || 0),
      telemetryRows,
      telemetrySummary: {
        modelsTracked: telemetryRows.length,
        enabledCount,
        greenCount,
        redCount,
        totalRuns,
        totalSucceeded,
        firstPassRate: totalRuns > 0 ? Math.round((totalFirstPass / totalRuns) * 1000) / 1000 : 0,
        totalTokensIn,
        totalTokensCached,
        totalTokensOut,
        totalCostUsd: Math.round(totalCostUsd * 10000) / 10000,
        totalCacheSavingsUsd: Math.round(totalCacheSavingsUsd * 10000) / 10000,
      },
    };
  } catch (err) {
    return { ...empty, error: err?.message || 'ARBITER_READ_ERROR' };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
}
