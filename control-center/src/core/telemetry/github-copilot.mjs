import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getSqliteDatabaseSync, parsedFileCache, setCachedFileEntry } from './sources.mjs';

export async function collectGitHubCopilotTelemetry({ copilotHome = '', nowMs = Date.now(), todayStartMs } = {}) {
  const baseHome = copilotHome || path.join(os.homedir(), '.copilot');
  const dbPath = path.join(baseHome, 'session-store.db');
  let dbStat = null;
  try {
    dbStat = await fs.stat(dbPath);
    if (!dbStat.isFile()) dbStat = null;
  } catch {
    dbStat = null;
  }

  if (!dbStat) {
    return {
      providerId: 'github-copilot',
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

  const cacheKey = `github-copilot:${dbPath}`;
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
        SELECT session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, request_multiplier, created_at
        FROM assistant_usage_events
      `).all();
      for (const row of rows) {
        const modelId = String(row?.model || 'auto').trim() || 'auto';
        const sid = String(row?.session_id || 'default');
        const tsMs = row?.created_at ? Date.parse(row.created_at) : dbStat.mtimeMs;

        // Verified against ~/.copilot/session-store.db token_details_json:
        // input_tokens ALREADY includes cache_read_tokens + cache_write_tokens.
        const inputTokens = Math.max(0, Number(row?.input_tokens || 0));
        const cachedInputTokens = Math.max(0, Number(row?.cache_read_tokens || 0));
        const cacheWriteTokens = Math.max(0, Number(row?.cache_write_tokens || 0));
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
          providerId: 'github-copilot',
          modelId: agg.modelId,
          tsMs: agg.tsMs,
          contextWindow: 200000,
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
    providerId: 'github-copilot',
    source: records.length > 0 ? 'copilot_session_store_sqlite' : 'no_local_sessions',
    scannedFiles: sessionCount,
    totalFilesFound: sessionCount,
    partial: false,
    records,
    nowMs,
    todayStartMs,
  };
}
