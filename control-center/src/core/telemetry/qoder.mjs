import os from 'node:os';
import path from 'node:path';
import { MAX_SESSION_FILES, listJsonlFilesSorted, parsedFileCache, readJsonlLinesStreaming, setCachedFileEntry } from './sources.mjs';

export async function collectQoderTelemetry({ qoderHome = '', nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES } = {}) {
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
