import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_SESSION_FILES, parsedFileCache, setCachedFileEntry } from './sources.mjs';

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

export async function collectGrokBotTelemetry({ grokHome = '', nowMs = Date.now(), todayStartMs } = {}) {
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
    } catch {}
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
