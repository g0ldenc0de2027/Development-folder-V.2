import os from 'node:os';
import path from 'node:path';
import { MAX_SESSION_FILES, listJsonlFilesSorted, parsedFileCache, readJsonlLinesStreaming, setCachedFileEntry } from './sources.mjs';

export async function collectWorkBuddyTelemetry({ codebuddyHome = '', nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES } = {}) {
  const baseHome = codebuddyHome || path.join(os.homedir(), '.codebuddy');
  const projectsDir = path.join(baseHome, 'projects');
  const { files, totalFilesFound, partial } = await listJsonlFilesSorted(projectsDir, maxFiles);

  const records = [];
  for (const fileInfo of files) {
    const cacheKey = `workbuddy:${fileInfo.path}`;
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
          if (obj.type !== 'message' || obj.role !== 'assistant') return;
          const pd = obj.providerData || {};
          const raw = pd.rawUsage || {};
          const u = pd.usage || {};
          const model = String(pd.model || pd.requestModelId || raw.model_calls?.[0]?.model || 'default-model').trim();
          const promptTokens = Number(raw.prompt_tokens ?? u.inputTokens ?? 0);
          const cachedInputTokens = Number(
            raw.prompt_cache_hit_tokens
            ?? raw.prompt_tokens_details?.cached_tokens
            ?? raw.cache_read_input_tokens
            ?? u.inputTokensDetails?.[0]?.cached_tokens
            ?? 0,
          );
          const cacheWriteTokens = Number(raw.prompt_cache_write_tokens ?? raw.cache_creation_input_tokens ?? 0);
          const outputTokens = Number(raw.completion_tokens ?? u.outputTokens ?? 0);
          const reasoningOutputTokens = Number(raw.completion_thinking_tokens ?? u.outputTokensDetails?.[0]?.reasoning_tokens ?? 0);
          const totalTokens = Number(raw.total_tokens ?? u.totalTokens ?? (promptTokens + outputTokens));
          if (totalTokens <= 0 && promptTokens <= 0) return;

          const msgId = String(obj.id || pd.messageId || `wb-line-${lineIdx}`);
          const tsNum = Number(obj.timestamp);
          const tsMs = Number.isFinite(tsNum) && tsNum > 0 ? tsNum : fileInfo.mtimeMs;
          const uncachedInputTokens = raw.prompt_cache_miss_tokens !== undefined
            ? Math.max(0, Number(raw.prompt_cache_miss_tokens))
            : Math.max(0, promptTokens >= cachedInputTokens ? promptTokens - cachedInputTokens : promptTokens);

          messagesById.set(msgId, {
            modelId: model,
            tsMs,
            inputTokens: promptTokens,
            uncachedInputTokens,
            cachedInputTokens,
            cacheWriteTokens,
            outputTokens,
            reasoningOutputTokens,
            totalTokens,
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
            reasoningOutputTokens: 0,
            totalTokens: 0,
          };
          cur.tsMs = Math.max(cur.tsMs, msg.tsMs);
          cur.inputTokens += msg.inputTokens;
          cur.uncachedInputTokens += msg.uncachedInputTokens;
          cur.cachedInputTokens += msg.cachedInputTokens;
          cur.cacheWriteTokens += msg.cacheWriteTokens;
          cur.outputTokens += msg.outputTokens;
          cur.reasoningOutputTokens += msg.reasoningOutputTokens;
          cur.totalTokens += msg.totalTokens;
          byModel.set(msg.modelId, cur);
        }
        for (const agg of byModel.values()) {
          if (agg.totalTokens <= 0) continue;
          fileRecords.push({
            providerId: 'workbuddy-ai',
            modelId: agg.modelId,
            tsMs: agg.tsMs,
            contextWindow: 0,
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
      }
      setCachedFileEntry(cacheKey, { mtimeMs: fileInfo.mtimeMs, size: fileInfo.size, fileRecords });
    }
    if (fileRecords.length > 0) records.push(...fileRecords);
  }

  return {
    providerId: 'workbuddy-ai',
    source: files.length > 0 ? 'codebuddy_projects_jsonl' : 'no_local_sessions',
    scannedFiles: files.length,
    totalFilesFound,
    partial,
    records,
    nowMs,
    todayStartMs,
  };
}
