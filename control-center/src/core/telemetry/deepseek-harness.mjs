import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { parsedFileCache, setCachedFileEntry } from './sources.mjs';

function parseDshTimestampMs(raw, fallbackMs) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}

/**
 * Collects session telemetry from ~/.dsh/sessions/<bucket>/<sessionId>/session.v4.jsonl.zstd via Node 24 built-in zstd decompression.
 * @param {object} options Optional dshHome directory, clock, and file cap.
 * @returns {Promise<object>} Normalized DeepSeek Harness telemetry summary and records.
 */
export async function collectDeepSeekHarnessTelemetry({
  dshHome = '',
  nowMs = Date.now(),
  todayStartMs,
  maxFiles = 350,
} = {}) {
  const baseHome = dshHome || path.join(os.homedir(), '.dsh');
  const dNow = new Date(nowMs);
  const resolvedTodayStartMs = Number.isFinite(todayStartMs)
    ? todayStartMs
    : new Date(dNow.getFullYear(), dNow.getMonth(), dNow.getDate()).getTime();
  const empty = {
    providerId: 'deepseek-harness',
    source: 'no_local_sessions',
    scannedFiles: 0,
    totalFilesFound: 0,
    partial: false,
    totalTurns: 0,
    records: [],
    nowMs,
    todayStartMs: resolvedTodayStartMs,
  };
  const sessionsRoot = path.join(baseHome, 'sessions');
  const candidates = [];
  try {
    const projectDirs = await fs.readdir(sessionsRoot, { withFileTypes: true });
    for (const pdir of projectDirs) {
      if (!pdir.isDirectory()) continue;
      const pPath = path.join(sessionsRoot, pdir.name);
      let sessDirs = [];
      try {
        sessDirs = await fs.readdir(pPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const sdir of sessDirs) {
        if (!sdir.isDirectory()) continue;
        const zPath = path.join(pPath, sdir.name, 'session.v4.jsonl.zstd');
        try {
          const st = await fs.stat(zPath);
          if (st.isFile() && st.size > 0 && st.size < 40 * 1024 * 1024) {
            candidates.push({ path: zPath, sessionId: sdir.name, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          // Optional session file
        }
      }
    }
  } catch {
    return empty;
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const totalFilesFound = candidates.length;
  const partial = totalFilesFound > maxFiles;
  const files = candidates.slice(0, maxFiles);
  const records = [];
  let totalTurns = 0;

  for (const sf of files) {
    const cacheKey = `dsh-zstd::${sf.path}`;
    const cached = parsedFileCache.get(cacheKey);
    if (cached && cached.mtimeMs === sf.mtimeMs && cached.size === sf.size) {
      records.push(...cached.fileRecords);
      totalTurns += cached.fileTurns || 0;
      continue;
    }

    const fileRecords = [];
    let fileTurns = 0;
    try {
      if (typeof zlib.zstdDecompressSync !== 'function') {
        partial = true;
        continue;
      }
      const compressed = await fs.readFile(sf.path);
      const text = zlib.zstdDecompressSync(compressed).toString('utf8');
      let activeModel = 'deepseek-flash';
      let contextWindow = 1048576;
      const byModel = new Map();

      for (const line of text.split(/\r?\n/)) {
        if (!line || line.charCodeAt(0) !== 123) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (obj?.type === 'request/header') {
          const cfg = obj?.data?.header?.config;
          if (cfg?.model) activeModel = String(cfg.model).trim() || activeModel;
          continue;
        }
        if (obj?.type === 'assistant/message' && obj?.data?.usage && typeof obj.data.usage === 'object') {
          const u = obj.data.usage;
          const uncached = Math.max(0, Number(u.inputTokens || 0));
          const cacheRead = Math.max(0, Number(u.cacheReadTokens || 0));
          const cacheWrite = Math.max(0, Number(u.cacheWriteTokens || 0));
          const output = Math.max(0, Number(u.outputTokens || 0));
          const inputTokens = uncached + cacheRead + cacheWrite;
          const totalTokens = Math.max(Number(u.totalTokens || 0), inputTokens + output);
          if (totalTokens <= 0) continue;

          fileTurns += 1;
          const tsMs = parseDshTimestampMs(obj.time ?? obj.ts ?? obj.timestamp, sf.mtimeMs);
          let agg = byModel.get(activeModel);
          if (!agg) {
            agg = {
              providerId: 'deepseek-harness',
              modelId: activeModel,
              sessionId: sf.sessionId,
              tsMs,
              contextWindow,
              usage: {
                inputTokens: 0,
                uncachedInputTokens: 0,
                cachedInputTokens: 0,
                cacheWriteTokens: 0,
                outputTokens: 0,
                reasoningOutputTokens: 0,
                totalTokens: 0,
              },
            };
            byModel.set(activeModel, agg);
          }
          agg.tsMs = Math.max(agg.tsMs, tsMs);
          agg.usage.inputTokens += inputTokens;
          agg.usage.uncachedInputTokens += uncached;
          agg.usage.cachedInputTokens += cacheRead;
          agg.usage.cacheWriteTokens += cacheWrite;
          agg.usage.outputTokens += output;
          agg.usage.totalTokens += totalTokens;
        }
      }

      for (const rec of byModel.values()) {
        if (rec.usage.totalTokens > 0) fileRecords.push(rec);
      }
    } catch {
      // Skip unreadable or truncated session file
    }

    setCachedFileEntry(cacheKey, { mtimeMs: sf.mtimeMs, size: sf.size, fileRecords, fileTurns });
    records.push(...fileRecords);
    totalTurns += fileTurns;
  }

  return {
    providerId: 'deepseek-harness',
    source: records.length > 0 ? 'dsh_sessions_zstd' : 'no_local_sessions',
    scannedFiles: files.length,
    totalFilesFound,
    partial,
    totalTurns,
    records,
    nowMs,
    todayStartMs: resolvedTodayStartMs,
  };
}

/**
 * Collects session token usage and tracked AI code hashes from Cursor state.vscdb and ai-code-tracking.db.
 * @param {object} options Optional Cursor home/AppData overrides and clock.
 * @returns {Promise<object>} Normalized Cursor telemetry summary and records.
 */
