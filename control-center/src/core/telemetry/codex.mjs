import os from 'node:os';
import path from 'node:path';
import { MAX_SESSION_FILES, listJsonlFilesSorted, parsedFileCache, readJsonlLinesStreaming, setCachedFileEntry } from './sources.mjs';

export async function collectCodexTelemetry({ codexHome, nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES }) {
  const baseHome = codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const sessionsDir = path.join(baseHome, 'sessions');
  const { files, totalFilesFound, partial } = await listJsonlFilesSorted(sessionsDir, maxFiles);

  const records = [];
  let latestRateLimits = null;
  let latestRateLimitTs = 0;

  for (const fileInfo of files) {
    const cacheKey = `codex:${fileInfo.path}`;
    const cached = parsedFileCache.get(cacheKey);
    let parsed;
    if (cached && cached.mtimeMs === fileInfo.mtimeMs && cached.size === fileInfo.size) {
      parsed = cached.parsed;
    } else {
      let sessionModel = 'codex-default';
      let lastTokenPayload = null;
      let lastEventTs = fileInfo.mtimeMs;
      let sessionContextWindow = 0;
      let fileLatestRateLimits = null;
      let fileLatestRateLimitTs = 0;

      try {
        await readJsonlLinesStreaming(fileInfo.path, (line) => {
          if (!line || line[0] !== '{') return;
          let obj;
          try {
            obj = JSON.parse(line);
          } catch {
            return;
          }
          if (obj.timestamp) {
            const parsedTs = Date.parse(obj.timestamp);
            if (Number.isFinite(parsedTs)) lastEventTs = parsedTs;
          }
          if (obj.type === 'turn_context' && obj.payload?.model) {
            sessionModel = String(obj.payload.model).trim() || sessionModel;
          }
          if (obj.type === 'event_msg' && obj.payload?.type === 'token_count') {
            lastTokenPayload = obj.payload;
            if (obj.payload?.info?.model_context_window) {
              sessionContextWindow = Number(obj.payload.info.model_context_window) || sessionContextWindow;
            }
            if (obj.payload?.rate_limits && lastEventTs >= fileLatestRateLimitTs) {
              fileLatestRateLimitTs = lastEventTs;
              fileLatestRateLimits = obj.payload.rate_limits;
            }
          }
        });
      } catch {
        continue;
      }

      const total = lastTokenPayload?.info?.total_token_usage;
      let record = null;
      if (total && typeof total === 'object') {
        const inputTokens = Number(total.input_tokens || 0);
        const cachedInputTokens = Number(total.cached_input_tokens || 0);
        const cacheWriteTokens = Number(total.cache_write_input_tokens || 0);
        const outputTokens = Number(total.output_tokens || 0);
        const reasoningOutputTokens = Number(total.reasoning_output_tokens || 0);
        const totalTokens = Number(total.total_tokens || inputTokens + outputTokens);
        if (totalTokens > 0 || inputTokens > 0) {
          record = {
            providerId: 'codex',
            modelId: sessionModel,
            tsMs: lastEventTs,
            contextWindow: sessionContextWindow,
            usage: {
              inputTokens,
              uncachedInputTokens: Math.max(0, inputTokens - cachedInputTokens),
              cachedInputTokens,
              cacheWriteTokens,
              outputTokens,
              reasoningOutputTokens,
              totalTokens,
              recordedCostUsd: 0,
            },
          };
        }
      }
      parsed = { record, fileLatestRateLimits, fileLatestRateLimitTs };
      setCachedFileEntry(cacheKey, { mtimeMs: fileInfo.mtimeMs, size: fileInfo.size, parsed });
    }

    if (parsed.fileLatestRateLimits && parsed.fileLatestRateLimitTs >= latestRateLimitTs) {
      latestRateLimitTs = parsed.fileLatestRateLimitTs;
      latestRateLimits = parsed.fileLatestRateLimits;
    }
    if (parsed.record) {
      records.push(parsed.record);
    }
  }

  let rateLimits = null;
  if (latestRateLimits && typeof latestRateLimits === 'object') {
    const primary = latestRateLimits.primary
      ? {
          usedPercent: Number(latestRateLimits.primary.used_percent || 0),
          remainingPercent: Math.max(0, Math.round((100 - Number(latestRateLimits.primary.used_percent || 0)) * 10) / 10),
          windowMinutes: Number(latestRateLimits.primary.window_minutes || 0),
          resetsAtIso: latestRateLimits.primary.resets_at
            ? new Date(Number(latestRateLimits.primary.resets_at) * 1000).toISOString()
            : '',
        }
      : null;
    const secondary = latestRateLimits.secondary
      ? {
          usedPercent: Number(latestRateLimits.secondary.used_percent || 0),
          remainingPercent: Math.max(0, Math.round((100 - Number(latestRateLimits.secondary.used_percent || 0)) * 10) / 10),
          windowMinutes: Number(latestRateLimits.secondary.window_minutes || 0),
          resetsAtIso: latestRateLimits.secondary.resets_at
            ? new Date(Number(latestRateLimits.secondary.resets_at) * 1000).toISOString()
            : '',
        }
      : null;
    rateLimits = {
      planType: String(latestRateLimits.plan_type || ''),
      limitId: String(latestRateLimits.limit_id || 'codex'),
      primary,
      secondary,
      credits: latestRateLimits.credits || null,
      spendControlReached: latestRateLimits.spend_control_reached ?? null,
      capturedAtIso: latestRateLimitTs ? new Date(latestRateLimitTs).toISOString() : '',
    };
  }

  return {
    providerId: 'codex',
    source: files.length > 0 ? 'codex_sessions_jsonl' : 'no_local_sessions',
    scannedFiles: files.length,
    totalFilesFound,
    partial,
    records,
    rateLimits,
    nowMs,
    todayStartMs,
  };
}
