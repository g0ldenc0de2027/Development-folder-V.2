import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Extracted from telemetry-collector.mjs (Wave 11 / T-437): Qoder, GitHub Copilot, ZCode, and Kiro collectors.
export function createIdeTelemetryCollectors({
  getSqliteDatabaseSync,
  setCachedFileEntry,
  readJsonlLinesStreaming,
  listJsonlFilesSorted,
  parsedFileCache,
  MAX_SESSION_FILES,
}) {
  async function collectQoderTelemetry({ qoderHome = '', nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES } = {}) {
    const baseHome = qoderHome || path.join(os.homedir(), '.qoder');
    const projectsDir = path.join(baseHome, 'projects');
    const { files, totalFilesFound, partial } = await listJsonlFilesSorted(projectsDir, maxFiles);

    const records = [];
    for (const fileInfo of files) {
      const cacheKey = `qoder:${fileInfo.path}`;
      const cached = parsedFileCache.get(cacheKey);
      let fileRecords;
      if (cached && cached.mtimeMs === fileInfo.mtimeMs && cached.size === fileInfo.size) {
        fileRecords = cached.fileRecords;
      } else {
        const messagesById = new Map();
        try {
          await readJsonlLinesStreaming(fileInfo.path, (line, lineIdx) => {
            if (!line || line[0] !== '{') return;
            let obj;
            try {
              obj = JSON.parse(line);
            } catch {
              return;
            }
            if (obj.type !== 'assistant' || !obj.message || typeof obj.message !== 'object') return;
            const u = obj.message.usage;
            if (!u || typeof u !== 'object') return;
            const modelId = String(obj.message.model || 'hmodel').trim() || 'hmodel';
            const msgId = String(obj.message.id || obj.uuid || `line-${lineIdx}`);
            const tsMs = obj.timestamp ? Date.parse(obj.timestamp) : fileInfo.mtimeMs;

            const uncachedInputTokens = Math.max(0, Number(u.input_tokens || 0));
            const cachedInputTokens = Math.max(0, Number(u.cache_read_input_tokens || 0));
            const cacheWriteTokens = Math.max(0, Number(u.cache_creation_input_tokens || 0));
            const inputTokens = uncachedInputTokens + cachedInputTokens + cacheWriteTokens;
            const outputTokens = Math.max(0, Number(u.output_tokens || 0));
            const totalTokens = inputTokens + outputTokens;
            const costUsd = Number(obj.costUSD || u.cost_usd || 0) || 0;
            const credits = Number(u.credits || 0) || 0;

            messagesById.set(msgId, {
              modelId,
              tsMs: Number.isFinite(tsMs) ? tsMs : fileInfo.mtimeMs,
              inputTokens,
              uncachedInputTokens,
              cachedInputTokens,
              cacheWriteTokens,
              outputTokens,
              totalTokens,
              costUsd,
              credits,
            });
          });
        } catch {
          continue;
        }

        fileRecords = [];
        if (messagesById.size > 0) {
          const byModel = new Map();
          for (const msg of messagesById.values()) {
            const cur = byModel.get(msg.modelId) || {
              modelId: msg.modelId,
              tsMs: msg.tsMs,
              inputTokens: 0,
              uncachedInputTokens: 0,
              cachedInputTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 0,
              totalTokens: 0,
              costUsd: 0,
              credits: 0,
              messagesCount: 0,
            };
            cur.tsMs = Math.max(cur.tsMs, msg.tsMs);
            cur.inputTokens += msg.inputTokens;
            cur.uncachedInputTokens += msg.uncachedInputTokens;
            cur.cachedInputTokens += msg.cachedInputTokens;
            cur.cacheWriteTokens += msg.cacheWriteTokens;
            cur.outputTokens += msg.outputTokens;
            cur.totalTokens += msg.totalTokens;
            cur.costUsd += msg.costUsd;
            cur.credits += msg.credits;
            cur.messagesCount += 1;
            byModel.set(msg.modelId, cur);
          }
          for (const agg of byModel.values()) {
            if (agg.totalTokens <= 0 && agg.messagesCount <= 0) continue;
            fileRecords.push({
              providerId: 'qoder',
              modelId: agg.modelId,
              tsMs: agg.tsMs,
              contextWindow: agg.modelId === 'qmodel_latest' ? 200000 : 1000000,
              usage: {
                inputTokens: agg.inputTokens,
                uncachedInputTokens: agg.uncachedInputTokens,
                cachedInputTokens: agg.cachedInputTokens,
                cacheWriteTokens: agg.cacheWriteTokens,
                outputTokens: agg.outputTokens,
                reasoningOutputTokens: 0,
                totalTokens: agg.totalTokens,
                recordedCostUsd: agg.costUsd,
                credits: agg.credits,
              },
            });
          }
        }
        setCachedFileEntry(cacheKey, { mtimeMs: fileInfo.mtimeMs, size: fileInfo.size, fileRecords });
      }
      if (fileRecords.length > 0) records.push(...fileRecords);
    }

    return {
      providerId: 'qoder',
      source: files.length > 0 ? 'qoder_projects_jsonl' : 'no_local_sessions',
      scannedFiles: files.length,
      totalFilesFound,
      partial,
      records,
      nowMs,
      todayStartMs,
    };
  }

  async function collectGitHubCopilotTelemetry({ copilotHome = '', nowMs = Date.now(), todayStartMs } = {}) {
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

  async function collectZCodeTelemetry({ zcodeHome = '', nowMs = Date.now(), todayStartMs } = {}) {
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

  async function collectKiroTelemetry({ kiroHome = '', nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES } = {}) {
    const baseHome = kiroHome || path.join(os.homedir(), '.kiro');
    const sessionsRoot = path.join(baseHome, 'sessions');
    const { files: allJsonl, totalFilesFound, partial } = await listJsonlFilesSorted(sessionsRoot, maxFiles * 2);
    const files = allJsonl.filter((f) => path.basename(f.path).toLowerCase() === 'messages.jsonl').slice(0, maxFiles);

    const records = [];
    let totalCredits = 0;

    for (const fileInfo of files) {
      const cacheKey = `kiro:${fileInfo.path}`;
      const cached = parsedFileCache.get(cacheKey);
      let fileRecords;
      let fileCredits = 0;

      if (cached && cached.mtimeMs === fileInfo.mtimeMs && cached.size === fileInfo.size) {
        fileRecords = cached.fileRecords;
        fileCredits = cached.fileCredits || 0;
      } else {
        const sessionMetaPath = path.join(path.dirname(fileInfo.path), 'session.json');
        let sessionModel = 'auto';
        let sessionTsMs = fileInfo.mtimeMs;
        try {
          const metaRaw = await fs.readFile(sessionMetaPath, 'utf8');
          const meta = JSON.parse(metaRaw);
          if (meta?.modelId) sessionModel = String(meta.modelId).trim() || 'auto';
          const parsedMetaTs = Date.parse(meta?.lastModifiedAt || meta?.createdAt || '');
          if (Number.isFinite(parsedMetaTs)) sessionTsMs = parsedMetaTs;
        } catch {}

        const seenTurns = new Map();
        try {
          await readJsonlLinesStreaming(fileInfo.path, (line, lineIdx) => {
            if (!line || line[0] !== '{' || !line.includes('usage_summary')) return;
            let obj;
            try {
              obj = JSON.parse(line);
            } catch {
              return;
            }
            const payload = obj?.payload;
            if (!payload || payload.type !== 'usage_summary') return;
            const turnKey = String(payload.executionId || payload.turnId || obj.id || `line-${lineIdx}`);
            const tsMs = obj.timestamp ? Date.parse(obj.timestamp) : sessionTsMs;
            let credits = 0;
            for (const turn of Array.isArray(payload.promptTurnSummaries) ? payload.promptTurnSummaries : []) {
              if (!turn || typeof turn !== 'object') continue;
              const c = Number(turn.usage || 0);
              if (Number.isFinite(c) && c > 0) credits += c;
            }
            const reqCount = Array.isArray(payload.requestIds) ? payload.requestIds.length : 1;
            seenTurns.set(turnKey, {
              tsMs: Number.isFinite(tsMs) ? tsMs : sessionTsMs,
              credits,
              requestsCount: Math.max(1, reqCount),
            });
          });
        } catch {
          continue;
        }

        fileRecords = [];
        let sumCredits = 0;
        let sumReqs = 0;
        let maxTs = sessionTsMs;
        for (const item of seenTurns.values()) {
          sumCredits += item.credits;
          sumReqs += item.requestsCount;
          maxTs = Math.max(maxTs, item.tsMs);
        }
        fileCredits = Math.round(sumCredits * 10000) / 10000;
        if (fileCredits > 0 || sumReqs > 0) {
          fileRecords.push({
            providerId: 'kiro',
            modelId: sessionModel,
            tsMs: maxTs,
            contextWindow: 200000,
            usage: {
              inputTokens: 0,
              uncachedInputTokens: 0,
              cachedInputTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 0,
              reasoningOutputTokens: 0,
              totalTokens: 0,
              recordedCostUsd: Math.round(fileCredits * 0.04 * 10000) / 10000,
              credits: fileCredits,
              requestsCount: sumReqs,
            },
          });
        }
        setCachedFileEntry(cacheKey, { mtimeMs: fileInfo.mtimeMs, size: fileInfo.size, fileRecords, fileCredits });
      }
      if (fileRecords.length > 0) records.push(...fileRecords);
      totalCredits += fileCredits;
    }

    return {
      providerId: 'kiro',
      source: files.length > 0 ? 'kiro_sessions_jsonl' : 'no_local_sessions',
      scannedFiles: files.length,
      totalFilesFound: Math.min(totalFilesFound, files.length) || files.length,
      partial,
      totalCredits: Math.round(totalCredits * 100) / 100,
      records,
      nowMs,
      todayStartMs,
    };
  }
  return {
    collectQoderTelemetry,
    collectGitHubCopilotTelemetry,
    collectZCodeTelemetry,
    collectKiroTelemetry,
  };
}
