import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';

let _sqliteDatabaseSyncPromise = null;
export async function getSqliteDatabaseSync() {
  if (!_sqliteDatabaseSyncPromise) {
    _sqliteDatabaseSyncPromise = import('node:sqlite')
      .then((mod) => (typeof mod?.DatabaseSync === 'function' ? mod.DatabaseSync : null))
      .catch(() => null);
  }
  return await _sqliteDatabaseSyncPromise;
}

export const MAX_SESSION_FILES = 250;
const MAX_TELEMETRY_CACHE_ENTRIES = 1200;
export const parsedFileCache = new Map();

export function clearTelemetryFileCache() {
  parsedFileCache.clear();
}

export function setCachedFileEntry(cacheKey, entry) {
  if (parsedFileCache.has(cacheKey)) {
    parsedFileCache.delete(cacheKey);
  } else if (parsedFileCache.size >= MAX_TELEMETRY_CACHE_ENTRIES) {
    const oldestKey = parsedFileCache.keys().next().value;
    if (oldestKey !== undefined) parsedFileCache.delete(oldestKey);
  }
  parsedFileCache.set(cacheKey, entry);
}

export async function readJsonlLinesStreaming(filePath, onLine) {
  const stream = fsSync.createReadStream(filePath, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let lineIndex = 0;
  try {
    for await (const line of rl) {
      onLine(line, lineIndex++);
    }
  } finally {
    rl.close();
    stream.destroy();
  }
}

export async function listJsonlFilesSorted(rootDir, limit = MAX_SESSION_FILES) {
  const found = [];
  async function walk(dir, depth) {
    if (depth > 5) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        try {
          const st = await fs.stat(full);
          found.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
        } catch {}
      }
    }
  }
  await walk(rootDir, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return {
    files: found.slice(0, limit),
    totalFilesFound: found.length,
    partial: found.length > limit,
  };
}
