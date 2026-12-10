import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getSqliteDatabaseSync, parsedFileCache, setCachedFileEntry } from './sources.mjs';

export async function collectCursorTelemetry({
  cursorHome = '',
  cursorAppData = '',
  nowMs = Date.now(),
  todayStartMs,
} = {}) {
  const baseHome = cursorHome || path.join(os.homedir(), '.cursor');
  const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const baseAppData = cursorAppData || path.join(appDataRoot, 'Cursor');
  const dNow = new Date(nowMs);
  const resolvedTodayStartMs = Number.isFinite(todayStartMs)
    ? todayStartMs
    : new Date(dNow.getFullYear(), dNow.getMonth(), dNow.getDate()).getTime();

  let aiCodeHashes = 0;
  const aiDbPath = path.join(baseHome, 'ai-tracking', 'ai-code-tracking.db');
  try {
    await fs.access(aiDbPath);
    let aiDb;
    try {
      const SqliteDb = await getSqliteDatabaseSync();
      if (SqliteDb) {
        aiDb = new SqliteDb(aiDbPath, { open: true, readOnly: true });
        aiCodeHashes = Number(aiDb.prepare('SELECT count(*) as c FROM ai_code_hashes').get()?.c || 0);
      }
    } finally {
      try { aiDb?.close(); } catch {}
    }
  } catch {
    // Optional tracking db
  }

  const stateDbPath = path.join(baseAppData, 'User', 'globalStorage', 'state.vscdb');
  let st = null;
  try {
    st = await fs.stat(stateDbPath);
  } catch {
    return {
      providerId: 'cursor',
      source: 'no_local_sessions',
      scannedFiles: 0,
      totalFilesFound: 0,
      partial: false,
      aiCodeHashes,
      totalLinesAdded: 0,
      records: [],
      nowMs,
      todayStartMs: resolvedTodayStartMs,
    };
  }

  const walStat = await fs.stat(`${stateDbPath}-wal`).catch(() => null);
  const shmStat = await fs.stat(`${stateDbPath}-shm`).catch(() => null);
  const sigMtime = Math.max(st.mtimeMs, walStat?.mtimeMs || 0, shmStat?.mtimeMs || 0);
  const sigSize = st.size + (walStat?.size || 0) + (shmStat?.size || 0);

  const cacheKey = `cursor-vscdb::${stateDbPath}::${aiCodeHashes}`;
  const cached = parsedFileCache.get(cacheKey);
  if (cached && cached.mtimeMs === sigMtime && cached.size === sigSize) {
    return {
      providerId: 'cursor',
      source: cached.records.length > 0 ? 'cursor_state_vscdb' : 'no_local_sessions',
      scannedFiles: cached.records.length,
      totalFilesFound: cached.totalFilesFound,
      partial: false,
      aiCodeHashes,
      totalLinesAdded: cached.totalLinesAdded,
      records: cached.records,
      nowMs,
      todayStartMs: resolvedTodayStartMs,
    };
  }

  const records = [];
  let totalFilesFound = 0;
  let totalLinesAdded = 0;
  let readError = '';
  let db;
  try {
    const SqliteDb = await getSqliteDatabaseSync();
    if (!SqliteDb) {
      readError = 'NODE_SQLITE_UNAVAILABLE';
    } else {
      db = new SqliteDb(stateDbPath, { open: true, readOnly: true });
      const composerMap = new Map();
      const composerRows = db.prepare("SELECT key, value FROM cursorDiskKV WHERE key LIKE 'composerData:%'").all();
      totalFilesFound = composerRows.length;
      for (const row of composerRows) {
        const cid = String(row.key || '').slice('composerData:'.length);
        if (!cid) continue;
        try {
          const v = JSON.parse(String(row.value || '{}'));
          const tsMs = Number(v.lastUpdatedAt || v.createdAt || st.mtimeMs) || st.mtimeMs;
          totalLinesAdded += Math.max(0, Number(v.totalLinesAdded || 0));
          composerMap.set(cid, {
            modelId: String(v.modelConfig?.modelName || 'default').trim() || 'default',
            contextTokensUsed: Math.max(0, Number(v.contextTokensUsed || 0)),
            contextWindow: Math.max(0, Number(v.contextTokenLimit || 200000)) || 200000,
            tsMs,
          });
        } catch {
          // Ignore malformed composerData
        }
      }

      const bubbleAgg = new Map();
      const bubbleRows = db.prepare("SELECT key, value FROM cursorDiskKV WHERE key LIKE 'bubbleId:%' AND value LIKE '%tokenCount%'").all();
      for (const row of bubbleRows) {
        const parts = String(row.key || '').split(':');
        const cid = parts[1] || '';
        if (!cid) continue;
        try {
          const v = JSON.parse(String(row.value || '{}'));
          const inTok = Math.max(0, Number(v.tokenCount?.inputTokens || 0));
          const outTok = Math.max(0, Number(v.tokenCount?.outputTokens || 0));
          if (inTok <= 0 && outTok <= 0) continue;
          const tsMs = Number(v.timingInfo?.clientEndTime || v.createdAt || composerMap.get(cid)?.tsMs || st.mtimeMs) || st.mtimeMs;
          const bModel = String(v.modelInfo?.modelName || '').trim();
          let entry = bubbleAgg.get(cid);
          if (!entry) {
            entry = { inputTokens: 0, outputTokens: 0, tsMs, modelId: bModel };
            bubbleAgg.set(cid, entry);
          }
          entry.inputTokens += inTok;
          entry.outputTokens += outTok;
          entry.tsMs = Math.max(entry.tsMs, tsMs);
          if (bModel && !entry.modelId) entry.modelId = bModel;
        } catch {
          // Ignore malformed bubbleId
        }
      }

      for (const [cid, b] of bubbleAgg.entries()) {
        const meta = composerMap.get(cid);
        const totalTokens = b.inputTokens + b.outputTokens;
        if (totalTokens <= 0) continue;
        records.push({
          providerId: 'cursor',
          modelId: b.modelId || meta?.modelId || 'default',
          sessionId: cid,
          tsMs: b.tsMs,
          contextWindow: meta?.contextWindow || 200000,
          usage: {
            inputTokens: b.inputTokens,
            uncachedInputTokens: b.inputTokens,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: b.outputTokens,
            reasoningOutputTokens: 0,
            totalTokens,
          },
        });
      }

      for (const [cid, meta] of composerMap.entries()) {
        if (bubbleAgg.has(cid) || meta.contextTokensUsed <= 0) continue;
        records.push({
          providerId: 'cursor',
          modelId: meta.modelId,
          sessionId: cid,
          tsMs: meta.tsMs,
          contextWindow: meta.contextWindow,
          usage: {
            inputTokens: meta.contextTokensUsed,
            uncachedInputTokens: meta.contextTokensUsed,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            reasoningOutputTokens: 0,
            totalTokens: meta.contextTokensUsed,
          },
        });
      }
    }
  } catch (err) {
    readError = err?.message || 'SQLITE_READ_ERROR';
  } finally {
    try { db?.close(); } catch {}
  }

  if (!readError) {
    setCachedFileEntry(cacheKey, {
      mtimeMs: sigMtime,
      size: sigSize,
      records,
      totalFilesFound,
      totalLinesAdded,
    });
  }

  return {
    providerId: 'cursor',
    source: records.length > 0 ? 'cursor_state_vscdb' : (readError ? 'sqlite_read_error' : 'no_local_sessions'),
    scannedFiles: records.length,
    totalFilesFound,
    partial: Boolean(readError),
    ...(readError ? { error: readError } : {}),
    aiCodeHashes,
    totalLinesAdded,
    records,
    nowMs,
    todayStartMs: resolvedTodayStartMs,
  };
}

/**
 * Collects full multi-provider telemetry: tokens across 4 time windows (today, week 7d, month 30d, allTime),
 * live quotas / rate limits / reset windows, context limits, and reference/custom cost calculations.
 */
