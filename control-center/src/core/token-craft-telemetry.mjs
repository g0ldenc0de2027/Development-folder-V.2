import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function emptyPeriod() {
  return {
    runs: 0,
    rawTokens: 0,
    compactTokens: 0,
    savedTokens: 0,
    savedPercent: 0,
    rawBytes: 0,
    compactBytes: 0,
    estimatedUsdSaved: 0,
  };
}

export function emptyTokenCraftSummary() {
  return {
    available: false,
    source: 'token-craft-ccr',
    ...emptyPeriod(),
    lastRunAtUtc: null,
    periods: {
      today: emptyPeriod(),
      week: emptyPeriod(),
      month: emptyPeriod(),
      allTime: emptyPeriod(),
    },
    recentRuns: [],
  };
}

export function resolveTokenCraftDbPath(explicitPath = '') {
  const cleanExplicit = String(explicitPath || '').trim();
  if (cleanExplicit) return path.resolve(cleanExplicit);
  const envPath = String(process.env.TOKEN_CRAFT_DB || '').trim();
  if (envPath) return path.resolve(envPath);
  const base = process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'token-craft', 'ccr.sqlite');
}

function finalizePeriod({ runs = 0, rawTokens = 0, compactTokens = 0, rawBytes = 0, compactBytes = 0, usdPer1MTokens = 2.0 }) {
  const cleanRuns = Math.max(0, Number(runs) || 0);
  const cleanRaw = Math.max(0, Number(rawTokens) || 0);
  const cleanCompact = Math.max(0, Number(compactTokens) || 0);
  const savedTokens = Math.max(0, cleanRaw - cleanCompact);
  const savedPercent = cleanRaw > 0 ? Math.round((savedTokens / cleanRaw) * 1000) / 10 : 0;
  const estimatedUsdSaved = Math.round(((savedTokens * usdPer1MTokens) / 1_000_000) * 10000) / 10000;
  return {
    runs: cleanRuns,
    rawTokens: cleanRaw,
    compactTokens: cleanCompact,
    savedTokens,
    savedPercent,
    rawBytes: Math.max(0, Number(rawBytes) || 0),
    compactBytes: Math.max(0, Number(compactBytes) || 0),
    estimatedUsdSaved,
  };
}

/**
 * Read-only, fail-open telemetry summary from Token Craft's SQLite CCR store.
 * Never returns raw local filesystem paths or uncompressed command outputs.
 */
export function readTokenCraftSummary({
  dbPath = '',
  usdPer1MTokens = 2.0,
  recentLimit = 5,
} = {}) {
  const targetPath = resolveTokenCraftDbPath(dbPath);
  if (!targetPath || !fs.existsSync(targetPath)) {
    return emptyTokenCraftSummary();
  }

  let db;
  try {
    db = new DatabaseSync(targetPath, { readOnly: true });
    return summarizeTokenCraftDb(db, { usdPer1MTokens, recentLimit });
  } catch {
    return emptyTokenCraftSummary();
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close failure on read-only fallback
      }
    }
  }
}

// Read an already opened connection; the caller owns its lifetime.
export function summarizeTokenCraftDb(db, { usdPer1MTokens = 2.0, recentLimit = 5 } = {}) {
  const nowMs = Date.now();
  const asOfUtc = new Date(nowMs).toISOString();
  const todayIso = `${asOfUtc.slice(0, 10)}T00:00:00.000Z`;
  const weekIso = new Date(nowMs - 7 * 86400 * 1000).toISOString();
  const monthIso = new Date(nowMs - 30 * 86400 * 1000).toISOString();

  // The producer emits UTC seconds or milliseconds. Verify a complete
  // round trip: SQLite otherwise interprets bare dates as midnight and
  // silently rolls impossible dates forward. Other forms remain undated.
  const instantSql = `CASE
    WHEN substr(created_at, 1, 4) <> '0000'
      AND created_at = strftime(CASE length(created_at)
        WHEN 20 THEN '%Y-%m-%dT%H:%M:%SZ'
        WHEN 24 THEN '%Y-%m-%dT%H:%M:%fZ'
        WHEN 25 THEN '%Y-%m-%dT%H:%M:%S+00:00'
        WHEN 29 THEN '%Y-%m-%dT%H:%M:%f+00:00'
      END, julianday(created_at))
    THEN julianday(created_at)
  END`;

  // A single conversion per aggregate input keeps the validated time
  // consistent across the three rolling counters and their components.
  const agg = db.prepare(`
    WITH timed AS MATERIALIZED (
      SELECT ${instantSql} AS at_utc, raw_tokens, compact_tokens, raw_bytes, compact_bytes
      FROM ccr_entries
    )
    SELECT
      COUNT(*) AS all_runs,
      COUNT(*) - COUNT(at_utc) AS undated_runs,
      SUM(raw_tokens) AS all_raw_tok,
      SUM(compact_tokens) AS all_cmp_tok,
      SUM(raw_bytes) AS all_raw_bytes,
      SUM(compact_bytes) AS all_cmp_bytes,
      strftime('%Y-%m-%dT%H:%M:%fZ', MAX(at_utc)) AS last_run_at,
      SUM(CASE WHEN at_utc >= julianday($today) THEN 1 ELSE 0 END) AS today_runs,
      SUM(CASE WHEN at_utc >= julianday($today) THEN raw_tokens ELSE 0 END) AS today_raw_tok,
      SUM(CASE WHEN at_utc >= julianday($today) THEN compact_tokens ELSE 0 END) AS today_cmp_tok,
      SUM(CASE WHEN at_utc >= julianday($today) THEN raw_bytes ELSE 0 END) AS today_raw_bytes,
      SUM(CASE WHEN at_utc >= julianday($today) THEN compact_bytes ELSE 0 END) AS today_cmp_bytes,
      SUM(CASE WHEN at_utc >= julianday($week) THEN 1 ELSE 0 END) AS week_runs,
      SUM(CASE WHEN at_utc >= julianday($week) THEN raw_tokens ELSE 0 END) AS week_raw_tok,
      SUM(CASE WHEN at_utc >= julianday($week) THEN compact_tokens ELSE 0 END) AS week_cmp_tok,
      SUM(CASE WHEN at_utc >= julianday($week) THEN raw_bytes ELSE 0 END) AS week_raw_bytes,
      SUM(CASE WHEN at_utc >= julianday($week) THEN compact_bytes ELSE 0 END) AS week_cmp_bytes,
      SUM(CASE WHEN at_utc >= julianday($month) THEN 1 ELSE 0 END) AS month_runs,
      SUM(CASE WHEN at_utc >= julianday($month) THEN raw_tokens ELSE 0 END) AS month_raw_tok,
      SUM(CASE WHEN at_utc >= julianday($month) THEN compact_tokens ELSE 0 END) AS month_cmp_tok,
      SUM(CASE WHEN at_utc >= julianday($month) THEN raw_bytes ELSE 0 END) AS month_raw_bytes,
      SUM(CASE WHEN at_utc >= julianday($month) THEN compact_bytes ELSE 0 END) AS month_cmp_bytes
    FROM timed
    WHERE at_utc IS NULL OR at_utc <= julianday($cutoff)
  `).get({ $today: todayIso, $week: weekIso, $month: monthIso, $cutoff: asOfUtc }) || {};

  const periods = {
    today: finalizePeriod({
      runs: agg.today_runs,
      rawTokens: agg.today_raw_tok,
      compactTokens: agg.today_cmp_tok,
      rawBytes: agg.today_raw_bytes,
      compactBytes: agg.today_cmp_bytes,
      usdPer1MTokens,
    }),
    week: finalizePeriod({
      runs: agg.week_runs,
      rawTokens: agg.week_raw_tok,
      compactTokens: agg.week_cmp_tok,
      rawBytes: agg.week_raw_bytes,
      compactBytes: agg.week_cmp_bytes,
      usdPer1MTokens,
    }),
    month: finalizePeriod({
      runs: agg.month_runs,
      rawTokens: agg.month_raw_tok,
      compactTokens: agg.month_cmp_tok,
      rawBytes: agg.month_raw_bytes,
      compactBytes: agg.month_cmp_bytes,
      usdPer1MTokens,
    }),
    allTime: finalizePeriod({
      runs: agg.all_runs,
      rawTokens: agg.all_raw_tok,
      compactTokens: agg.all_cmp_tok,
      rawBytes: agg.all_raw_bytes,
      compactBytes: agg.all_cmp_bytes,
      usdPer1MTokens,
    }),
  };

  // Undated entries still contribute to history, but a dated total would
  // be incomplete. Keep the typed counters for legacy readers.
  if (agg.undated_runs > 0) {
    for (const key of ['today', 'week', 'month']) periods[key].available = false;
  }

  const limit = Math.max(0, Math.min(25, Number(recentLimit) || 5));
  const recentRows = limit > 0
    ? db.prepare(`
        SELECT id, command, content_type, exit_code, raw_bytes, raw_tokens, compact_bytes, compact_tokens,
          strftime('%Y-%m-%dT%H:%M:%fZ', created_at) AS created_at
        FROM ccr_entries
        WHERE ${instantSql} <= julianday(?)
        ORDER BY julianday(created_at) DESC, id DESC
        LIMIT ?
      `).all(asOfUtc, limit)
    : [];

  const recentRuns = recentRows.map((row) => {
    const rawTokens = Math.max(0, Number(row.raw_tokens) || 0);
    const compactTokens = Math.max(0, Number(row.compact_tokens) || 0);
    const savedTokens = Math.max(0, rawTokens - compactTokens);
    const savedPercent = rawTokens > 0 ? Math.round((savedTokens / rawTokens) * 1000) / 10 : 0;
    return {
      id: String(row.id || ''),
      command: String(row.command || '').slice(0, 80),
      contentType: String(row.content_type || 'text'),
      exitCode: Number(row.exit_code || 0),
      rawTokens,
      compactTokens,
      savedTokens,
      savedPercent,
      createdAtUtc: row.created_at ? String(row.created_at) : null,
    };
  });

  return {
    available: true,
    source: 'token-craft-ccr',
    ...periods.allTime,
    asOfUtc,
    periodStartsUtc: { today: todayIso, week: weekIso, month: monthIso },
    lastRunAtUtc: !agg.undated_runs && agg.last_run_at ? String(agg.last_run_at) : null,
    periods,
    recentRuns,
  };
}
