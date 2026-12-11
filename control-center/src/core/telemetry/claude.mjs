import os from 'node:os';
import path from 'node:path';
import { MAX_SESSION_FILES, listJsonlFilesSorted, parsedFileCache, readJsonlLinesStreaming, setCachedFileEntry } from './sources.mjs';

export async function collectClaudeTelemetry({ claudeHome, nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES }) {
  const baseHome = claudeHome || path.join(os.homedir(), '.claude');
  const projectsDir = path.join(baseHome, 'projects');
  const { files, totalFilesFound, partial } = await listJsonlFilesSorted(projectsDir, maxFiles);

  const records = [];
  for (const fileInfo of files) {
    const cacheKey = `claude:${fileInfo.path}`;
    const cached = parsedFileCache.get(cacheKey);
    let fileRecords;
    if (cached && cached.mtimeMs === fileInfo.mtimeMs && cached.size === fileInfo.size) {
      fileRecords = cached.fileRecords;
    } else {
      // Deduplicate streaming assistant message chunks by message.id
      const messagesById = new Map();
      let sessionModel = 'claude-default';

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
          const model = String(obj.message.model || '').trim();
          if (!model || model === '<synthetic>') return;
          sessionModel = model;
          const u = obj.message.usage;
          if (!u || typeof u !== 'object') return;

          const msgId = String(obj.message.id || obj.uuid || `line-${lineIdx}`);
          const tsMs = obj.timestamp ? Date.parse(obj.timestamp) : fileInfo.mtimeMs;
          const inputTokens = Number(u.input_tokens || 0);
          const cachedInputTokens = Number(u.cache_read_input_tokens || 0);
          const cacheWriteTokens = Number(u.cache_creation_input_tokens || 0);
          const outputTokens = Number(u.output_tokens || 0);
          const totalTokens = inputTokens + cachedInputTokens + cacheWriteTokens + outputTokens;
          const costUsd = Number(obj.costUSD || u.cost_usd || 0) || 0;

          messagesById.set(msgId, {
            modelId: model,
            tsMs: Number.isFinite(tsMs) ? tsMs : fileInfo.mtimeMs,
            inputTokens,
            cachedInputTokens,
            cacheWriteTokens,
            outputTokens,
            totalTokens,
            costUsd,
          });
        });
      } catch {
        continue;
      }

      fileRecords = [];
      if (messagesById.size > 0) {
        // Group per model within session
        const byModel = new Map();
        for (const msg of messagesById.values()) {
          const cur = byModel.get(msg.modelId) || {
            modelId: msg.modelId,
            tsMs: msg.tsMs,
            inputTokens: 0,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            recordedCostUsd: 0,
          };
          cur.tsMs = Math.max(cur.tsMs, msg.tsMs);
          cur.inputTokens += msg.inputTokens;
          cur.cachedInputTokens += msg.cachedInputTokens;
          cur.cacheWriteTokens += msg.cacheWriteTokens;
          cur.outputTokens += msg.outputTokens;
          cur.totalTokens += msg.totalTokens;
          cur.recordedCostUsd += msg.costUsd;
          byModel.set(msg.modelId, cur);
        }

        for (const agg of byModel.values()) {
          if (agg.totalTokens <= 0) continue;
          fileRecords.push({
            providerId: 'claude',
            modelId: agg.modelId || sessionModel,
            tsMs: agg.tsMs,
            contextWindow: 0,
            usage: {
              inputTokens: agg.inputTokens,
              uncachedInputTokens: agg.inputTokens,
              cachedInputTokens: agg.cachedInputTokens,
              cacheWriteTokens: agg.cacheWriteTokens,
              outputTokens: agg.outputTokens,
              reasoningOutputTokens: 0,
              totalTokens: agg.totalTokens,
              recordedCostUsd: agg.recordedCostUsd,
            },
          });
        }
      }
      setCachedFileEntry(cacheKey, { mtimeMs: fileInfo.mtimeMs, size: fileInfo.size, fileRecords });
    }
    if (fileRecords.length > 0) {
      records.push(...fileRecords);
    }
  }

  return {
    providerId: 'claude',
    source: files.length > 0 ? 'claude_projects_jsonl' : 'no_local_sessions',
    scannedFiles: files.length,
    totalFilesFound,
    partial,
    records,
    nowMs,
    todayStartMs,
  };
}
