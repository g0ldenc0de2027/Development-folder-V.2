import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function isContainedNonSymlink(rootDir, targetFile) {
  try {
    const realRoot = fsSync.realpathSync(path.resolve(rootDir));
    if (fsSync.lstatSync(targetFile).isSymbolicLink()) return false;
    const realTarget = fsSync.realpathSync(targetFile);
    const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    return realTarget.toLowerCase().startsWith(prefix.toLowerCase());
  } catch {
    return false;
  }
}

async function loadOptionalGuardsSummary(v2Root, telemetrySummary) {
  if (!v2Root || typeof v2Root !== 'string') return { available: false };
  const stopRulesPath = path.join(v2Root, 'orchestrator', 'src', 'guards', 'stop-rules.mjs');
  const wastePath = path.join(v2Root, 'orchestrator', 'src', 'guards', 'waste-monitor.mjs');
  if (!isContainedNonSymlink(v2Root, stopRulesPath) || !isContainedNonSymlink(v2Root, wastePath)) {
    return { available: false };
  }
  try {
    const { evaluateTwelveSreStopRules } = await import(pathToFileURL(stopRulesPath).href);
    const { evaluateWasteSignals } = await import(pathToFileURL(wastePath).href);
    const rawTotal = Number(telemetrySummary?.totalRuns);
    const rawSucc = Number(telemetrySummary?.totalSucceeded);
    const totalRuns = Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : 0;
    const succRuns = Number.isFinite(rawSucc) && rawSucc >= 0 ? rawSucc : 0;
    const failedRuns = Math.max(0, totalRuns - succRuns);
    const toolFailureRate = totalRuns >= 5 ? failedRuns / totalRuns : 0;
    const stopRules = evaluateTwelveSreStopRules({ toolFailureRate });
    const waste = evaluateWasteSignals({ toolFailures: failedRuns, totalToolCalls: totalRuns });
    return { available: true, stopRules, waste };
  } catch (err) {
    return { available: false, error: err?.code || 'GUARDS_LOAD_FAILED' };
  }
}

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

    const telemetrySummary = {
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
      upToDateCount: 0,
      updateAvailableCount: 0,
      notInstalledCount: 0,
      lastCheckedUtc: null,
    };
    const empty = {
    available: false,
    dbPath,
    tasksByState: {},
    tasksTotal: 0,
    activeRunsCount: 0,
    eventsCount: 0,
    telemetryRows: [],
    guardsSummary: { available: false },
    telemetrySummary,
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
    db.exec('PRAGMA busy_timeout = 5000;');

    const tblExists = (name) => Boolean(
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name),
    );
    const stateRows = tblExists('tasks')
      ? db.prepare('SELECT lifecycle_state AS state, COUNT(*) AS cnt FROM tasks GROUP BY lifecycle_state').all()
      : [];
    const tasksByState = {};
    let tasksTotal = 0;
    for (const r of stateRows) {
      tasksByState[r.state] = Number(r.cnt) || 0;
      tasksTotal += tasksByState[r.state];
    }

    const activeRunsRow = tblExists('runs')
      ? db.prepare("SELECT COUNT(*) AS cnt FROM runs WHERE state IN ('STARTING', 'RUNNING')").get()
      : { cnt: 0 };
    const eventsRow = tblExists('events')
      ? db.prepare('SELECT COUNT(*) AS cnt FROM events').get()
      : { cnt: 0 };
    const statsRows = tblExists('model_telemetry_stats')
      ? db.prepare('SELECT * FROM model_telemetry_stats ORDER BY composite_score DESC, runs_total DESC').all()
      : [];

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
    let upToDateCount = 0;
    let updateAvailableCount = 0;
    let notInstalledCount = 0;
    let lastCheckedUtc = null;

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

      const freshness = row.cli_freshness_status || 'NOT_CHECKED';
      if (freshness === 'UP_TO_DATE') upToDateCount += 1;
      else if (freshness === 'UPDATE_AVAILABLE') updateAvailableCount += 1;
      else if (freshness === 'NOT_INSTALLED') notInstalledCount += 1;
      const checkedAt = row.cli_last_checked_utc || null;
      if (checkedAt && (!lastCheckedUtc || checkedAt > lastCheckedUtc)) {
        lastCheckedUtc = checkedAt;
      }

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
        effortLevel: row.effort_level || 'default',
        enabled: isEnabled,
        healthLight: isGreen ? 'GREEN' : 'RED',
        healthReason: row.health_reason || 'NOT_PROBED',
        cliVersion: row.cli_version || null,
        cliLatestVersion: row.cli_latest_version || null,
        cliFreshnessStatus: freshness,
        cliLastCheckedUtc: checkedAt,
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

    const summaryOut = {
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
      upToDateCount,
      updateAvailableCount,
      notInstalledCount,
      lastCheckedUtc,
    };
    const guardsSummary = await loadOptionalGuardsSummary(v2Root, summaryOut);
    return {
      available: true,
      dbPath,
      tasksByState,
      tasksTotal,
      activeRunsCount: Number(activeRunsRow?.cnt || 0),
      eventsCount: Number(eventsRow?.cnt || 0),
      telemetryRows,
      guardsSummary,
      telemetrySummary: summaryOut,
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

const VALID_FRESHNESS_STATUSES = new Set([
  'UP_TO_DATE',
  'UPDATE_AVAILABLE',
  'NOT_INSTALLED',
  'CHECK_FAILED',
  'NOT_CHECKED',
]);

/**
 * Safely writes CLI version & freshness check metadata back to existing ARBITER ledger rows.
 * Never creates or migrates the database if missing or v1.
 * @param {string} v2Root
 * @param {Record<string, { cliVersion?: string|null, cliLatestVersion?: string|null, freshnessStatus?: string, lastCheckedUtc?: string|null }>} freshnessByProvider
 * @param {string} [dbPathOverride]
 */
export async function writeCliFreshnessToArbiter(v2Root, freshnessByProvider = {}, dbPathOverride = '') {
  const dbPath = dbPathOverride
    ? path.resolve(dbPathOverride)
    : (v2Root ? path.join(v2Root, '.work', 'arbiter', 'runtime.sqlite') : '');
  if (!dbPath || !freshnessByProvider || typeof freshnessByProvider !== 'object') {
    return { updatedCount: 0, skipped: 'INVALID_INPUT' };
  }
  try {
    await fs.access(dbPath);
  } catch {
    return { updatedCount: 0, skipped: 'LEDGER_MISSING' };
  }

  let db = null;
  try {
    const sqliteMod = await import('node:sqlite');
    if (typeof sqliteMod?.DatabaseSync !== 'function') {
      return { updatedCount: 0, skipped: 'NODE_SQLITE_UNAVAILABLE' };
    }
    db = new sqliteMod.DatabaseSync(dbPath);
    db.exec('PRAGMA busy_timeout = 3000;');
    const cols = new Set(db.prepare('PRAGMA table_info(model_telemetry_stats)').all().map((c) => c.name));
    const requiredCols = ['effort_level', 'cli_version', 'cli_latest_version', 'cli_freshness_status', 'cli_last_checked_utc'];
    if (requiredCols.some((c) => !cols.has(c))) {
      return { updatedCount: 0, skipped: 'SCHEMA_V1_UNSUPPORTED' };
    }

    const nowIso = new Date().toISOString();
    let updatedCount = 0;
    db.exec('BEGIN IMMEDIATE;');
    try {
      const stmt = db.prepare(`
        UPDATE model_telemetry_stats
        SET cli_version = ?,
            cli_latest_version = ?,
            cli_freshness_status = ?,
            cli_last_checked_utc = ?,
            updated_at_utc = ?
        WHERE provider_id = ?
      `);
      for (const [providerId, entry] of Object.entries(freshnessByProvider)) {
        if (!entry || typeof entry !== 'object') continue;
        const status = VALID_FRESHNESS_STATUSES.has(entry.freshnessStatus) ? entry.freshnessStatus : 'NOT_CHECKED';
        const checkedAt = entry.lastCheckedUtc || nowIso;
        const res = stmt.run(
          entry.cliVersion ?? null,
          entry.cliLatestVersion ?? null,
          status,
          checkedAt,
          nowIso,
          providerId,
        );
        updatedCount += Number(res?.changes || 0);
      }
      db.exec('COMMIT;');
    } catch (txErr) {
      try {
        db.exec('ROLLBACK;');
      } catch {}
      throw txErr;
    }
    return { updatedCount };
  } catch (err) {
    return { updatedCount: 0, error: err?.message || 'ARBITER_WRITE_ERROR' };
  } finally {
    try {
      db?.close();
    } catch {}
  }
}
