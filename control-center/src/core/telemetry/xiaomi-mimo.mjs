import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getSqliteDatabaseSync, parsedFileCache, setCachedFileEntry } from './sources.mjs';

const ALLOWED_MIMO_PROVIDERS = new Set(['mimo-desktop', 'xiaomi', 'mimo', 'mimorouter']);

export async function collectXiaomiMimoTelemetry({ mimocodeDataDir = '', nowMs = Date.now(), todayStartMs } = {}) {
  const baseDir = mimocodeDataDir || path.join(os.homedir(), '.local', 'share', 'mimocode');
  const dbPath = path.join(baseDir, 'mimocode.db');

  let dbStat = null;
  try {
    dbStat = await fs.stat(dbPath);
  } catch {
    return {
      providerId: 'xiaomi-mimo',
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

  const cacheKey = `xiaomi-mimo:${dbPath}`;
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
      const rows = db.prepare('SELECT session_id, time_created, data FROM message').all();
      for (const row of rows) {
        if (!row?.data) continue;
        let obj;
        try {
          obj = JSON.parse(row.data);
        } catch {
          continue;
        }
        if (obj?.role !== 'assistant' || !obj.tokens || typeof obj.tokens !== 'object') continue;
        const rawProvider = String(obj.providerID || '').trim().toLowerCase();
        if (!ALLOWED_MIMO_PROVIDERS.has(rawProvider)) continue;

        const modelId = String(obj.modelID || 'mimo-v2.6-flash').trim() || 'mimo-v2.6-flash';
        const sid = String(row.session_id || 'default');
        const tsMs = Number(obj.time?.completed || obj.time?.created || row.time_created || dbStat.mtimeMs);
        const t = obj.tokens;
        const uncachedInputTokens = Math.max(0, Number(t.input || 0));
        const cachedInputTokens = Math.max(0, Number(t.cache?.read || 0));
        const cacheWriteTokens = Math.max(0, Number(t.cache?.write || 0));
        const inputTokens = uncachedInputTokens + cachedInputTokens + cacheWriteTokens;
        const outputTokens = Math.max(0, Number(t.output || 0));
        const reasoningOutputTokens = Math.max(0, Number(t.reasoning || 0));
        const computedTotal = inputTokens + outputTokens + reasoningOutputTokens;
        const totalTokens = Math.max(0, Number(t.total || 0), computedTotal);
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
        cur.recordedCostUsd += Number(obj.cost || 0) || 0;
        sessionModelAgg.set(aggKey, cur);
      }
      sessionCount = seenSessions.size;
      for (const agg of sessionModelAgg.values()) {
        records.push({
          providerId: 'xiaomi-mimo',
          modelId: agg.modelId,
          tsMs: agg.tsMs,
          contextWindow: 1048576,
          usage: {
            inputTokens: agg.inputTokens,
            uncachedInputTokens: agg.uncachedInputTokens,
            cachedInputTokens: agg.cachedInputTokens,
            cacheWriteTokens: agg.cacheWriteTokens,
            outputTokens: agg.outputTokens,
            reasoningOutputTokens: agg.reasoningOutputTokens,
            totalTokens: agg.totalTokens,
            recordedCostUsd: agg.recordedCostUsd,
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
    providerId: 'xiaomi-mimo',
    source: records.length > 0 ? 'mimocode_sqlite' : 'no_local_sessions',
    scannedFiles: sessionCount,
    totalFilesFound: sessionCount,
    partial: false,
    records,
    nowMs,
    todayStartMs,
  };
}
