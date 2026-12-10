import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_SESSION_FILES, listJsonlFilesSorted, parsedFileCache, readJsonlLinesStreaming, setCachedFileEntry } from './sources.mjs';

export async function collectKimiTelemetry({ kimiHome = '', kimiDesktopAppData = '', nowMs = Date.now(), todayStartMs } = {}) {
  const baseHome = kimiHome || path.join(os.homedir(), '.kimi-code');
  const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const desktopRoot = kimiDesktopAppData || path.join(appDataRoot, 'kimi-desktop');

  const records = [];
  let cliSessions = 0;
  let desktopConversations = 0;
  let partial = false;

  // Source A: ~/.kimi-code/sessions/**/wire.jsonl
  const sessionsRoot = path.join(baseHome, 'sessions');
  const { files: allJsonl, partial: wirePartial } = await listJsonlFilesSorted(sessionsRoot, MAX_SESSION_FILES * 2);
  partial = wirePartial;
  const wireFiles = allJsonl.filter((f) => path.basename(f.path).toLowerCase() === 'wire.jsonl').slice(0, MAX_SESSION_FILES);
  cliSessions = wireFiles.length;

  for (const wf of wireFiles) {
    const cacheKey = `kimi_wire:${wf.path}`;
    const cached = parsedFileCache.get(cacheKey);
    if (cached && cached.mtimeMs === wf.mtimeMs && cached.size === wf.size) {
      records.push(...cached.fileRecords);
      continue;
    }
    const perModel = new Map();
    let lastModel = 'kimi-code/kimi-for-coding';
    try {
      await readJsonlLinesStreaming(wf.path, (line) => {
        if (!line || !line.startsWith('{')) return;
        let obj;
        try { obj = JSON.parse(line); } catch { return; }
        if (obj?.type === 'turn.ended' && Array.isArray(obj.modelSteps) && obj.modelSteps[0]?.model) {
          lastModel = String(obj.modelSteps[0].model).trim() || lastModel;
        }
        const tsMs = Number(obj?.time || wf.mtimeMs);
        if (obj?.type === 'token_counting.turn_recorded') {
          const u = obj?.usage || null;
          const inTok = Number(u?.input_tokens ?? obj?.tokens ?? 0);
          const cachedTok = Number(u?.cached_tokens ?? u?.cache_read_input_tokens ?? 0);
          const outTok = Number(u?.output_tokens ?? 0);
          const totTok = inTok + outTok;
          if (totTok <= 0) return;
          const mid = lastModel.includes('/') || /^k/i.test(lastModel) ? lastModel : `kimi-code/${lastModel}`;
          const cur = perModel.get(mid) || {
            providerId: 'kimi',
            modelId: mid,
            tsMs: Number.isFinite(tsMs) ? tsMs : wf.mtimeMs,
            contextWindow: /256|highspeed/i.test(mid) && !/k3\.1/i.test(mid) ? 262144 : 1048576,
            usage: {
              inputTokens: 0,
              uncachedInputTokens: 0,
              cachedInputTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 0,
              reasoningOutputTokens: 0,
              totalTokens: 0,
              recordedCostUsd: 0,
            },
          };
          if (Number.isFinite(tsMs)) cur.tsMs = Math.max(cur.tsMs, tsMs);
          cur.usage.inputTokens += inTok;
          cur.usage.cachedInputTokens += cachedTok;
          cur.usage.uncachedInputTokens += Math.max(0, inTok - cachedTok);
          cur.usage.outputTokens += outTok;
          cur.usage.totalTokens += totTok;
          perModel.set(mid, cur);
        }
      });
    } catch {}
    const fileRecords = [...perModel.values()];
    setCachedFileEntry(cacheKey, { mtimeMs: wf.mtimeMs, size: wf.size, fileRecords });
    records.push(...fileRecords);
  }

  // Source B: %APPDATA%/kimi-desktop/kimi-agent/conversation-context-usage.json
  const ccuPath = path.join(desktopRoot, 'kimi-agent', 'conversation-context-usage.json');
  try {
    const st = await fs.stat(ccuPath);
    const cacheKey = `kimi_desktop:${ccuPath}`;
    const cached = parsedFileCache.get(cacheKey);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      desktopConversations = cached.desktopConversations;
      records.push(...cached.fileRecords);
    } else {
      const raw = JSON.parse(await fs.readFile(ccuPath, 'utf8'));
      const entries = Object.values(raw || {});
      const fileRecords = [];
      for (const e of entries) {
        const ctxTok = Math.max(0, Number(e?.contextTokens || 0));
        if (ctxTok <= 0) continue;
        desktopConversations += 1;
        const tsParsed = Date.parse(e?.updatedAt || '');
        fileRecords.push({
          providerId: 'kimi',
          modelId: String(e?.model || 'k3-agent').trim() || 'k3-agent',
          tsMs: Number.isFinite(tsParsed) ? tsParsed : st.mtimeMs,
          contextWindow: Number(e?.maxContextTokens || 262144) || 262144,
          usage: {
            inputTokens: ctxTok,
            uncachedInputTokens: ctxTok,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            reasoningOutputTokens: 0,
            totalTokens: ctxTok,
            recordedCostUsd: 0,
          },
        });
      }
      setCachedFileEntry(cacheKey, { mtimeMs: st.mtimeMs, size: st.size, desktopConversations, fileRecords });
      records.push(...fileRecords);
    }
  } catch {}

  const scannedFiles = cliSessions + (desktopConversations > 0 ? 1 : 0);
  return {
    providerId: 'kimi',
    source: records.length > 0 ? 'kimi_cli_and_desktop' : 'no_local_sessions',
    scannedFiles,
    totalFilesFound: scannedFiles,
    partial,
    cliSessions,
    desktopConversations,
    records,
    nowMs,
    todayStartMs,
  };
}
