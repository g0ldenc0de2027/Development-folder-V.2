import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_SESSION_FILES, listJsonlFilesSorted, parsedFileCache, readJsonlLinesStreaming, setCachedFileEntry } from './sources.mjs';

export async function collectKiroTelemetry({ kiroHome = '', nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES } = {}) {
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
