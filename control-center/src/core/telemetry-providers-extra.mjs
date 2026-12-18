import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

// Extracted from telemetry-collector.mjs (Wave 8 / T-431): GrokBot, DeepSeekHarness, and Cursor collectors.
export function createExtraTelemetryCollectors({ getSqliteDatabaseSync, getCachedFileEntry, setCachedFileEntry, parsedFileCache, MAX_SESSION_FILES }) {
  async function listUsageJsonFilesSorted(rootDir, maxFiles = MAX_SESSION_FILES) {
    const found = [];
    async function walk(dir, depth = 0) {
      if (depth > 4) return;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(fullPath, depth + 1);
        } else if (entry.isFile() && entry.name.toLowerCase() === 'usage.json') {
          try {
            const st = await fs.stat(fullPath);
            found.push({ path: fullPath, mtimeMs: st.mtimeMs, size: st.size });
          } catch {}
        }
      }
    }
    await walk(rootDir);
    found.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return {
      files: found.slice(0, maxFiles),
      totalFilesFound: found.length,
      partial: found.length > maxFiles,
    };
  }

  async function collectGrokBotTelemetry({ grokHome = '', nowMs = Date.now(), todayStartMs } = {}) {
    const baseHome = grokHome || path.join(os.homedir(), '.grok');
    const sessionsRoot = path.join(baseHome, 'sessions');
    const { files, totalFilesFound, partial } = await listUsageJsonFilesSorted(sessionsRoot, MAX_SESSION_FILES);
    const records = [];

    for (const uf of files) {
      const cacheKey = `grok:${uf.path}`;
      const cached = parsedFileCache.get(cacheKey);
      if (cached && cached.mtimeMs === uf.mtimeMs && cached.size === uf.size) {
        records.push(...cached.fileRecords);
        continue;
      }
      const fileRecords = [];
      try {
        const j = JSON.parse(await fs.readFile(uf.path, 'utf8'));
        const sess = j?.session;
        if (sess) {
          const tsParsed = Date.parse(j?.updatedAt || '');
          const tsMs = Number.isFinite(tsParsed) ? tsParsed : uf.mtimeMs;
          const muEntries = sess.modelUsage && typeof sess.modelUsage === 'object'
            ? Object.entries(sess.modelUsage)
            : [[String(sess.primaryModelId || 'grok-4.7').trim() || 'grok-4.7', sess]];

          for (const [midRaw, mu] of muEntries) {
            const mid = String(midRaw || sess.primaryModelId || 'grok-4.7').trim() || 'grok-4.7';
            // Verified against ~/.grok/sessions/*/*/usage.json:
            // inputTokens ALREADY includes cachedReadTokens; costUsdTicks is in 1e-10 USD units.
            const inputTokens = Math.max(0, Number(mu?.inputTokens || 0));
            const cachedInputTokens = Math.max(0, Number(mu?.cachedReadTokens || 0));
            const cacheWriteTokens = Math.max(0, Number(mu?.cacheCreationTokens || 0));
            const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens - cacheWriteTokens);
            const outputTokens = Math.max(0, Number(mu?.outputTokens || 0));
            const reasoningOutputTokens = Math.max(0, Number(mu?.reasoningTokens || 0));
            const totalTokens = inputTokens + outputTokens;
            if (totalTokens <= 0) continue;
            const recordedCostUsd = Math.round((Number(mu?.costUsdTicks || 0) / 1e10) * 10000) / 10000;
            fileRecords.push({
              providerId: 'grok-bot',
              modelId: mid,
              tsMs,
              contextWindow: 256000,
              usage: {
                inputTokens,
                uncachedInputTokens,
                cachedInputTokens,
                cacheWriteTokens,
                outputTokens,
                reasoningOutputTokens,
                totalTokens,
                recordedCostUsd,
              },
            });
          }
        }
      } catch {
        continue;
      }
      setCachedFileEntry(cacheKey, { mtimeMs: uf.mtimeMs, size: uf.size, fileRecords });
      records.push(...fileRecords);
    }

    return {
      providerId: 'grok-bot',
      source: records.length > 0 ? 'grok_sessions_usage_json' : 'no_local_sessions',
      scannedFiles: files.length,
      totalFilesFound,
      partial,
      records,
      nowMs,
      todayStartMs,
    };
  }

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
  async function collectDeepSeekHarnessTelemetry({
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
    let partial = totalFilesFound > maxFiles;
    const files = candidates.slice(0, maxFiles);
    const records = [];
    let totalTurns = 0;

    for (const sf of files) {
      const cacheKey = `dsh-zstd::${sf.path}`;
      const cached = getCachedFileEntry(cacheKey);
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
          break;
        }
        const compressed = await fs.readFile(sf.path);
        const text = zlib.zstdDecompressSync(compressed, { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8');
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
        // Skip unreadable or truncated session file without poisoning cache
        continue;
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
  async function collectCursorTelemetry({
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
      const aiStat = await fs.stat(aiDbPath);
      const aiCacheKey = `cursor-ai-db::${aiDbPath}`;
      const aiCached = getCachedFileEntry(aiCacheKey);
      if (aiCached && aiCached.mtimeMs === aiStat.mtimeMs && aiCached.size === aiStat.size) {
        aiCodeHashes = aiCached.aiCodeHashes;
      } else {
        let aiDb;
        try {
          const SqliteDb = await getSqliteDatabaseSync();
          if (SqliteDb) {
            aiDb = new SqliteDb(aiDbPath, { open: true, readOnly: true });
            aiCodeHashes = Number(aiDb.prepare('SELECT count(*) as c FROM ai_code_hashes').get()?.c || 0);
            setCachedFileEntry(aiCacheKey, { mtimeMs: aiStat.mtimeMs, size: aiStat.size, aiCodeHashes });
          }
        } finally {
          try { aiDb?.close(); } catch {}
        }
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

    const cacheKey = `cursor-vscdb::${stateDbPath}`;
    const cached = getCachedFileEntry(cacheKey);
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
  return {
    collectGrokBotTelemetry,
    collectDeepSeekHarnessTelemetry,
    collectCursorTelemetry,
  };
}
