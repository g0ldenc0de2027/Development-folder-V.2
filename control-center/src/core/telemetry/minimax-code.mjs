import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getSqliteDatabaseSync, parsedFileCache, setCachedFileEntry } from './sources.mjs';

export async function collectMiniMaxCodeTelemetry({ minimaxHome = '', nowMs = Date.now(), todayStartMs } = {}) {
  const baseHome = minimaxHome || path.join(os.homedir(), '.minimax');
  const dbPath = path.join(baseHome, 'v2', 'sqlite', 'runtime-state.sqlite');
  let dbStat = null;
  try {
    dbStat = await fs.stat(dbPath);
  } catch {
    return {
      providerId: 'minimax-code',
      source: 'no_local_sessions',
      scannedFiles: 0,
      totalFilesFound: 0,
      partial: false,
      totalTurns: 0,
      records: [],
      nowMs,
      todayStartMs,
    };
  }

  let walStat = null;
  try {
    walStat = await fs.stat(`${dbPath}-wal`);
  } catch {}

  const cacheKey = `minimax-code:${dbPath}`;
  const cached = parsedFileCache.get(cacheKey);
  const sigMtime = `${dbStat.mtimeMs}:${walStat?.mtimeMs || 0}`;
  const sigSize = `${dbStat.size}:${walStat?.size || 0}`;
  let records;
  let sessionCount = 0;
  let totalTurns = 0;

  if (cached && cached.mtimeMs === sigMtime && cached.size === sigSize) {
    records = cached.records;
    sessionCount = cached.sessionCount;
    totalTurns = cached.totalTurns || 0;
  } else {
    records = [];
    const sessionModelAgg = new Map();
    const seenSessions = new Set();
    let db = null;
    try {
      const SqliteDb = await getSqliteDatabaseSync();
      if (!SqliteDb) throw new Error('NODE_SQLITE_UNAVAILABLE');
      db = new SqliteDb(dbPath, { readOnly: true });
      const rows = db.prepare(`
        SELECT session_id, model, ts,
               COALESCE(input_tokens, 0) AS input_tokens,
               COALESCE(output_tokens, 0) AS output_tokens,
               COALESCE(reasoning_tokens, 0) AS reasoning_tokens,
               COALESCE(cache_read_tokens, 0) AS cache_read_tokens,
               COALESCE(cache_write_tokens, 0) AS cache_write_tokens,
               COALESCE(cost_usd, 0) AS cost_usd
        FROM local_runtime_token_usage
        ORDER BY ts DESC
        LIMIT 20000
      `).all();
      totalTurns = rows.length;
      for (const row of rows) {
        const rawModel = String(row?.model || '').trim();
        const modelId = rawModel ? (rawModel.includes('/') ? rawModel : `minimax/${rawModel}`) : 'minimax/MiniMax-M3';
        const sid = String(row?.session_id || 'default');
        const tsMs = Number(row?.ts || dbStat.mtimeMs);

        // Verified against runtime-state.sqlite local_runtime_token_usage raw JSON:
        // input_tokens is uncached input; totalTokens = input + output + cacheRead + cacheWrite.
        const uncachedInputTokens = Math.max(0, Number(row?.input_tokens || 0));
        const cachedInputTokens = Math.max(0, Number(row?.cache_read_tokens || 0));
        const cacheWriteTokens = Math.max(0, Number(row?.cache_write_tokens || 0));
        const inputTokens = uncachedInputTokens + cachedInputTokens + cacheWriteTokens;
        const outputTokens = Math.max(0, Number(row?.output_tokens || 0));
        const reasoningOutputTokens = Math.max(0, Number(row?.reasoning_tokens || 0));
        const totalTokens = inputTokens + outputTokens;
        const recordedCostUsd = Math.max(0, Number(row?.cost_usd || 0));
        if (totalTokens <= 0) continue;

        seenSessions.add(sid);
        const aggKey = `${sid}::${modelId}`;
        const cur = sessionModelAgg.get(aggKey) || {
          modelId,
          tsMs: Number.isFinite(tsMs) ? tsMs : dbStat.mtimeMs,
          inputTokens: 0,
          uncachedInputTokens: 0,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningOutputTokens: 0,
          totalTokens: 0,
          recordedCostUsd: 0,
        };
        if (Number.isFinite(tsMs)) cur.tsMs = Math.max(cur.tsMs, tsMs);
        cur.inputTokens += inputTokens;
        cur.uncachedInputTokens += uncachedInputTokens;
        cur.cachedInputTokens += cachedInputTokens;
        cur.cacheWriteTokens += cacheWriteTokens;
        cur.outputTokens += outputTokens;
        cur.reasoningOutputTokens += reasoningOutputTokens;
        cur.totalTokens += totalTokens;
        cur.recordedCostUsd += recordedCostUsd;
        sessionModelAgg.set(aggKey, cur);
      }
      sessionCount = seenSessions.size;
      for (const agg of sessionModelAgg.values()) {
        records.push({
          providerId: 'minimax-code',
          modelId: agg.modelId,
          tsMs: agg.tsMs,
          contextWindow: /MiniMax-M4/i.test(agg.modelId) ? 400000 : 512000,
          usage: {
            inputTokens: agg.inputTokens,
            uncachedInputTokens: agg.uncachedInputTokens,
            cachedInputTokens: agg.cachedInputTokens,
            cacheWriteTokens: agg.cacheWriteTokens,
            outputTokens: agg.outputTokens,
            reasoningOutputTokens: agg.reasoningOutputTokens,
            totalTokens: agg.totalTokens,
            recordedCostUsd: Math.round(agg.recordedCostUsd * 10000) / 10000,
          },
        });
      }
      setCachedFileEntry(cacheKey, { mtimeMs: sigMtime, size: sigSize, records, sessionCount, totalTurns });
    } catch {
      records = [];
      sessionCount = 0;
      totalTurns = 0;
    } finally {
      try { db?.close(); } catch {}
    }
  }

  return {
    providerId: 'minimax-code',
    source: records.length > 0 ? 'minimax_v2_sqlite' : 'no_local_sessions',
    scannedFiles: sessionCount,
    totalFilesFound: sessionCount,
    partial: false,
    totalTurns,
    records,
    nowMs,
    todayStartMs,
  };
}
