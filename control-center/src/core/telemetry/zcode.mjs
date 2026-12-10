import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getSqliteDatabaseSync, parsedFileCache, setCachedFileEntry } from './sources.mjs';

export async function collectZCodeTelemetry({ zcodeHome = '', nowMs = Date.now(), todayStartMs } = {}) {
  const baseHome = zcodeHome || path.join(os.homedir(), '.zcode');
  const dbPath = path.join(baseHome, 'cli', 'db', 'db.sqlite');
  let dbStat = null;
  try {
    dbStat = await fs.stat(dbPath);
    if (!dbStat.isFile()) dbStat = null;
  } catch {
    dbStat = null;
  }

  if (!dbStat) {
    return {
      providerId: 'zcode',
      source: 'no_local_sessions',
      scannedFiles: 0,
      totalFilesFound: 0,
      partial: false,
      records: [],
      nowMs,
      todayStartMs,
    };
  }

  let walStat = null;
  try {
    walStat = await fs.stat(`${dbPath}-wal`);
  } catch {}

  const cacheKey = `zcode:${dbPath}`;
  const cached = parsedFileCache.get(cacheKey);
  const sigMtime = `${dbStat.mtimeMs}:${walStat?.mtimeMs || 0}`;
  const sigSize = `${dbStat.size}:${walStat?.size || 0}`;
  let records;
  let sessionCount = 0;

  if (cached && cached.mtimeMs === sigMtime && cached.size === sigSize) {
    records = cached.records;
    sessionCount = cached.sessionCount;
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
        SELECT session_id, model_id, input_tokens, output_tokens, reasoning_tokens,
               cache_creation_input_tokens, cache_read_input_tokens, started_at, completed_at
        FROM model_usage
        WHERE status = 'completed' AND computed_total_tokens > 0
      `).all();
      for (const row of rows) {
        const modelId = String(row?.model_id || 'GLM-5.3-Flash').trim() || 'GLM-5.3-Flash';
        const sid = String(row?.session_id || 'default');
        const tsMs = Number(row?.completed_at || row?.started_at || dbStat.mtimeMs);

        // Verified against ~/.zcode/cli/db/db.sqlite raw_usage_json:
        // input_tokens ALREADY includes cache_read_input_tokens + cache_creation_input_tokens.
        const inputTokens = Math.max(0, Number(row?.input_tokens || 0));
        const cachedInputTokens = Math.max(0, Number(row?.cache_read_input_tokens || 0));
        const cacheWriteTokens = Math.max(0, Number(row?.cache_creation_input_tokens || 0));
        const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens - cacheWriteTokens);
        const outputTokens = Math.max(0, Number(row?.output_tokens || 0));
        const reasoningOutputTokens = Math.max(0, Number(row?.reasoning_tokens || 0));
        const totalTokens = inputTokens + outputTokens;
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
        };
        if (Number.isFinite(tsMs)) cur.tsMs = Math.max(cur.tsMs, tsMs);
        cur.inputTokens += inputTokens;
        cur.uncachedInputTokens += uncachedInputTokens;
        cur.cachedInputTokens += cachedInputTokens;
        cur.cacheWriteTokens += cacheWriteTokens;
        cur.outputTokens += outputTokens;
        cur.reasoningOutputTokens += reasoningOutputTokens;
        cur.totalTokens += totalTokens;
        sessionModelAgg.set(aggKey, cur);
      }
      sessionCount = seenSessions.size;
      for (const agg of sessionModelAgg.values()) {
        records.push({
          providerId: 'zcode',
          modelId: agg.modelId,
          tsMs: agg.tsMs,
          contextWindow: 1000000,
          usage: {
            inputTokens: agg.inputTokens,
            uncachedInputTokens: agg.uncachedInputTokens,
            cachedInputTokens: agg.cachedInputTokens,
            cacheWriteTokens: agg.cacheWriteTokens,
            outputTokens: agg.outputTokens,
            reasoningOutputTokens: agg.reasoningOutputTokens,
            totalTokens: agg.totalTokens,
            recordedCostUsd: 0,
          },
        });
      }
      setCachedFileEntry(cacheKey, { mtimeMs: sigMtime, size: sigSize, records, sessionCount });
    } catch {
      records = [];
      sessionCount = 0;
    } finally {
      try { db?.close(); } catch {}
    }
  }

  return {
    providerId: 'zcode',
    source: records.length > 0 ? 'zcode_cli_sqlite' : 'no_local_sessions',
    scannedFiles: sessionCount,
    totalFilesFound: sessionCount,
    partial: false,
    records,
    nowMs,
    todayStartMs,
  };
}
