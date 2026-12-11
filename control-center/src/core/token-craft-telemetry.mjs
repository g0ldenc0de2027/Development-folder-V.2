import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const visibleCommandNames = new Set([
  'cargo', 'dotnet', 'git', 'go', 'node', 'npm', 'npx', 'pnpm',
  'powershell', 'pwsh', 'py', 'python', 'python3', 'rg', 'uv', 'yarn',
]);

function summarizeCommand(command) {
  const executable = String(command || '').trimStart().match(/^([a-z][a-z0-9-]*)(?:\.(?:exe|cmd))?(?=\s|$)/i)?.[1]?.toLowerCase();
  return visibleCommandNames.has(executable) ? executable : 'other';
}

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
 * Returns fixed executable labels instead of raw command lines or output.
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
    const nowMs = Date.now();
    const todayIso = `${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00.000Z`;
    const weekIso = new Date(nowMs - 7 * 86400 * 1000).toISOString();
    const monthIso = new Date(nowMs - 30 * 86400 * 1000).toISOString();

    const agg = db.prepare(`
      SELECT
        COUNT(*) AS all_runs,
        SUM(raw_tokens) AS all_raw_tok,
        SUM(compact_tokens) AS all_cmp_tok,
        SUM(raw_bytes) AS all_raw_bytes,
        SUM(compact_bytes) AS all_cmp_bytes,
        MAX(created_at) AS last_run_at,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today_runs,
        SUM(CASE WHEN created_at >= ? THEN raw_tokens ELSE 0 END) AS today_raw_tok,
        SUM(CASE WHEN created_at >= ? THEN compact_tokens ELSE 0 END) AS today_cmp_tok,
        SUM(CASE WHEN created_at >= ? THEN raw_bytes ELSE 0 END) AS today_raw_bytes,
        SUM(CASE WHEN created_at >= ? THEN compact_bytes ELSE 0 END) AS today_cmp_bytes,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS week_runs,
        SUM(CASE WHEN created_at >= ? THEN raw_tokens ELSE 0 END) AS week_raw_tok,
        SUM(CASE WHEN created_at >= ? THEN compact_tokens ELSE 0 END) AS week_cmp_tok,
        SUM(CASE WHEN created_at >= ? THEN raw_bytes ELSE 0 END) AS week_raw_bytes,
        SUM(CASE WHEN created_at >= ? THEN compact_bytes ELSE 0 END) AS week_cmp_bytes,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS month_runs,
        SUM(CASE WHEN created_at >= ? THEN raw_tokens ELSE 0 END) AS month_raw_tok,
        SUM(CASE WHEN created_at >= ? THEN compact_tokens ELSE 0 END) AS month_cmp_tok,
        SUM(CASE WHEN created_at >= ? THEN raw_bytes ELSE 0 END) AS month_raw_bytes,
        SUM(CASE WHEN created_at >= ? THEN compact_bytes ELSE 0 END) AS month_cmp_bytes
      FROM ccr_entries
    `).get(
      todayIso, todayIso, todayIso, todayIso, todayIso,
      weekIso, weekIso, weekIso, weekIso, weekIso,
      monthIso, monthIso, monthIso, monthIso, monthIso,
    ) || {};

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

    const limit = Math.max(0, Math.min(25, Number(recentLimit) || 5));
    const recentRows = limit > 0
      ? db.prepare(`
          SELECT id, command, content_type, exit_code, raw_bytes, raw_tokens, compact_bytes, compact_tokens, created_at
          FROM ccr_entries
          ORDER BY created_at DESC
          LIMIT ?
        `).all(limit)
      : [];

    const recentRuns = recentRows.map((row) => {
      const rawTokens = Math.max(0, Number(row.raw_tokens) || 0);
      const compactTokens = Math.max(0, Number(row.compact_tokens) || 0);
      const savedTokens = Math.max(0, rawTokens - compactTokens);
      const savedPercent = rawTokens > 0 ? Math.round((savedTokens / rawTokens) * 1000) / 10 : 0;
      return {
        id: String(row.id || ''),
        command: summarizeCommand(row.command),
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
      lastRunAtUtc: agg.last_run_at ? String(agg.last_run_at) : null,
      periods,
      recentRuns,
    };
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
