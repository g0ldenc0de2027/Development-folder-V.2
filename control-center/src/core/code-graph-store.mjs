import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  SUPPORTED_CODE_EXTS,
  detectLanguage,
  extractFileGraph,
  renderNumberedSnippet,
} from './code-graph-parser.mjs';

/**
 * Exclusive publication-fence claim separating DB publication from supervisor kill (DF-OBS-31).
 * Exactly one claimant wins via O_CREAT|O_EXCL ('wx').
 */
export function claimPublicationFence(fencePath, ownerTag = 'worker') {
  const target = path.resolve(String(fencePath || ''));
  try {
    const fd = fsSync.openSync(target, 'wx', 0o600);
    fsSync.writeFileSync(fd, JSON.stringify({ owner: String(ownerTag), pid: process.pid, at: new Date().toISOString() }), 'utf8');
    fsSync.closeSync(fd);
    hardenNtfsDaclSync(target);
    return { claimed: true, fencePath: target, reason: null };
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      return { claimed: false, fencePath: target, reason: 'ALREADY_CLAIMED' };
    }
    return { claimed: false, fencePath: target, reason: err?.code || 'FENCE_ERROR' };
  }
}

import { createWalValve } from './sqlite-wal-valve.mjs';
import { hardenNtfsDaclSync } from './win-safe-io.mjs';
import { inspectGitWorktreeState } from './worktree-guard.mjs';

const SKIP_DIRS = new Set(['.git', '.worktrees', '.index', 'node_modules', 'dist', 'build', '.venv', '__pycache__', '.mimosa', '.mimocode']);

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  lang TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  mtime_ms REAL NOT NULL,
  byte_size INTEGER NOT NULL,
  indexed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  exported INTEGER NOT NULL DEFAULT 0,
  signature TEXT NOT NULL DEFAULT '',
  body_hash TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  src_id TEXT NOT NULL,
  dst_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  provenance TEXT NOT NULL,
  line INTEGER NOT NULL DEFAULT 0,
  UNIQUE(src_id, dst_id, kind, line)
);
CREATE TABLE IF NOT EXISTS unresolved_refs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  src_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  name_tail TEXT NOT NULL,
  kind TEXT NOT NULL,
  line INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'failed',
  reason TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS graph_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nodes_name ON nodes(name);
CREATE INDEX IF NOT EXISTS idx_nodes_file ON nodes(file_path);
CREATE INDEX IF NOT EXISTS idx_edges_src ON edges(src_id);
CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst_id);
CREATE INDEX IF NOT EXISTS idx_unresolved_tail ON unresolved_refs(name_tail, status);
`;

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function assertSafeProjectDir(projectDir) {
  const raw = String(projectDir || '').trim();
  if (!raw || raw.startsWith('\\\\') || raw.startsWith('//') || raw.includes('\0')) {
    throw new Error('CODE_GRAPH_INVALID_PATH');
  }
  const resolved = path.resolve(raw);
  const lst = fsSync.lstatSync(resolved);
  if (lst.isSymbolicLink()) throw new Error('CODE_GRAPH_REPARSE_POINT');
  if (!lst.isDirectory()) throw new Error('CODE_GRAPH_PROJECT_NOT_DIR');
  return resolved;
}

function walkSourceFiles(rootDir, { maxFiles = 1200, maxFileBytes = 512 * 1024 } = {}) {
  const out = [];
  let unreadableDirs = 0;
  const stack = [rootDir];
  while (stack.length > 0 && out.length < maxFiles) {
    const dir = stack.pop();
    let entries;
    try { entries = fsSync.readdirSync(dir, { withFileTypes: true }); } catch { unreadableDirs++; continue; }
    for (const entry of entries) {
      if (out.length >= maxFiles) break;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!SUPPORTED_CODE_EXTS.includes(ext)) continue;
      let st;
      try { st = fsSync.statSync(full); } catch { continue; }
      if (st.size > maxFileBytes) continue;
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (rel.includes('..')) continue;
      out.push({ abs: full, rel, mtimeMs: st.mtimeMs, byteSize: st.size });
    }
  }
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files: out, walkComplete: out.length < maxFiles && unreadableDirs === 0 };
}

function edgePrefix(file) {
  return file.replace(/[\\%_]/g, char => '\\' + char) + '::%';
}

function makeNodeId(relPath, localKey) {
  return `${relPath}::${localKey}`;
}

export function openCodeGraphStore(projectDir, {
  dbPath = '',
  softCapBytes = 16 * 1024 * 1024,
  hardCapBytes = 32 * 1024 * 1024,
} = {}) {
  const rootDir = assertSafeProjectDir(projectDir);
  const resolvedDbPath = dbPath ? path.resolve(dbPath) : path.join(rootDir, '.index', 'code-graph.sqlite');
  fsSync.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });

  const db = new DatabaseSync(resolvedDbPath);
  let walValve;
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    walValve = createWalValve({ db, dbPath: resolvedDbPath, softCapBytes, hardCapBytes });
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec(SCHEMA_SQL);
  } catch (err) {
    db.close();
    throw err;
  }

  const getStats = () => {
    const filesCount = db.prepare('SELECT COUNT(*) AS c FROM files').get()?.c || 0;
    const nodesCount = db.prepare('SELECT COUNT(*) AS c FROM nodes').get()?.c || 0;
    const edgesCount = db.prepare('SELECT COUNT(*) AS c FROM edges').get()?.c || 0;
    const unresolvedCount = db.prepare("SELECT COUNT(*) AS c FROM unresolved_refs WHERE status = 'failed'").get()?.c || 0;
    const resolvedLaterCount = db.prepare("SELECT COUNT(*) AS c FROM unresolved_refs WHERE status = 'resolved'").get()?.c || 0;
    const lastIndexedAt = db.prepare("SELECT value FROM graph_meta WHERE key = 'last_indexed_at'").get()?.value || '';
    return {
      dbPath: resolvedDbPath,
      files: Number(filesCount),
      nodes: Number(nodesCount),
      edges: Number(edgesCount),
      unresolved: Number(unresolvedCount),
      resolvedLater: Number(resolvedLaterCount),
      lastIndexedAt,
      walBytes: walValve.inspectWalBytes(),
      wal: walValve.getStats(),
    };
  };

  const resolveSymbolEdges = () => {
    const allNodes = db.prepare('SELECT id, file_path, name, exported FROM nodes').all();
    const byName = new Map();
    const byFileAndName = new Map();
    for (const n of allNodes) {
      if (!byName.has(n.name)) byName.set(n.name, []);
      byName.get(n.name).push(n);
      byFileAndName.set(`${n.file_path}::${n.name}`, n);
    }

    const failedRefs = db.prepare("SELECT id, src_id, file_path, name_tail, kind, line FROM unresolved_refs WHERE status = 'failed'").all();
    const insEdge = db.prepare('INSERT OR IGNORE INTO edges (src_id, dst_id, kind, provenance, line) VALUES (?, ?, ?, ?, ?)');
    const markResolved = db.prepare("UPDATE unresolved_refs SET status = 'resolved', reason = ? WHERE id = ?");

    let reResolved = 0;
    for (const ref of failedRefs) {
      const localMatch = byFileAndName.get(`${ref.file_path}::${ref.name_tail}`);
      if (localMatch && localMatch.id !== ref.src_id) {
        insEdge.run(ref.src_id, localMatch.id, ref.kind, 're-resolved-local', ref.line);
        markResolved.run('matched_same_file', ref.id);
        reResolved += 1;
        continue;
      }
      const candidates = (byName.get(ref.name_tail) || []).filter((c) => c.id !== ref.src_id && c.exported === 1);
      if (candidates.length === 1) {
        insEdge.run(ref.src_id, candidates[0].id, ref.kind, 're-resolved-unique-export', ref.line);
        markResolved.run('matched_unique_export', ref.id);
        reResolved += 1;
      }
    }
    return reResolved;
  };

  const indexProject = ({ maxFiles = 1200, maxFileBytes = 512 * 1024 } = {}) => {
    const { files, walkComplete } = walkSourceFiles(rootDir, { maxFiles, maxFileBytes });
    const livePaths = new Set(files.map((f) => f.rel));
    const existingRows = db.prepare('SELECT path, content_hash FROM files').all();
    const existingHash = new Map(existingRows.map((r) => [r.path, r.content_hash]));

    let indexedFiles = 0;
    let skippedUnchanged = 0;
    let removedFiles = 0;
    const nowIso = new Date().toISOString();

    const delNodes = db.prepare('DELETE FROM nodes WHERE file_path = ?');
    const delEdgesBySrcPrefix = db.prepare("DELETE FROM edges WHERE src_id LIKE ? ESCAPE '\\'");
    const delIncoming = db.prepare("DELETE FROM edges WHERE dst_id LIKE ? ESCAPE '\\'");
    const delUnres = db.prepare('DELETE FROM unresolved_refs WHERE file_path = ?');
    const delFile = db.prepare('DELETE FROM files WHERE path = ?');
    const upsertFile = db.prepare('INSERT INTO files (path, lang, content_hash, mtime_ms, byte_size, indexed_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET lang = excluded.lang, content_hash = excluded.content_hash, mtime_ms = excluded.mtime_ms, byte_size = excluded.byte_size, indexed_at = excluded.indexed_at');
    const insNode = db.prepare('INSERT INTO nodes (id, file_path, name, kind, start_line, end_line, exported, signature, body_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET file_path = excluded.file_path, name = excluded.name, kind = excluded.kind, start_line = excluded.start_line, end_line = excluded.end_line, exported = excluded.exported, signature = excluded.signature, body_hash = excluded.body_hash');
    const insEdge = db.prepare('INSERT OR IGNORE INTO edges (src_id, dst_id, kind, provenance, line) VALUES (?, ?, ?, ?, ?)');
    const insUnres = db.prepare("INSERT INTO unresolved_refs (src_id, file_path, name_tail, kind, line, status, reason) VALUES (?, ?, ?, ?, ?, 'failed', ?)");

    db.exec('BEGIN IMMEDIATE;');
    try {
      for (const old of existingRows) {
        if (walkComplete && !livePaths.has(old.path)) {
          delNodes.run(old.path);
          delEdgesBySrcPrefix.run(edgePrefix(old.path));
          delIncoming.run(edgePrefix(old.path));
          delUnres.run(old.path);
          delFile.run(old.path);
          removedFiles += 1;
        }
      }

      const pendingCalls = [];
      for (const f of files) {
        let buf;
        try { buf = fsSync.readFileSync(f.abs); } catch { continue; }
        const hash = sha256Hex(buf);
        if (existingHash.get(f.rel) === hash) {
          skippedUnchanged += 1;
          continue;
        }
        const text = buf.toString('utf8').replace(/^\uFEFF/, '');
        const parsed = extractFileGraph(f.rel, text);
        delNodes.run(f.rel);
        delEdgesBySrcPrefix.run(edgePrefix(f.rel));
        delUnres.run(f.rel);
        upsertFile.run(f.rel, parsed.lang || detectLanguage(f.rel), hash, f.mtimeMs, f.byteSize, nowIso);

        const localIdMap = new Map();
        const localByName = new Map();
        for (const sym of parsed.symbols) {
          const nid = makeNodeId(f.rel, sym.localKey);
          localIdMap.set(sym.localKey, nid);
          localByName.set(sym.name, nid);
          insNode.run(nid, f.rel, sym.name, sym.kind, sym.startLine, sym.endLine, sym.exported ? 1 : 0, sym.signature, hash.slice(0, 16));
        }

        for (const call of parsed.calls) {
          const srcId = localIdMap.get(call.srcLocalKey);
          if (!srcId) continue;
          const localDst = localByName.get(call.calleeName);
          if (localDst && localDst !== srcId) {
            insEdge.run(srcId, localDst, 'calls', 'local-symbol', call.line);
          } else {
            pendingCalls.push({ srcId, filePath: f.rel, calleeName: call.calleeName, line: call.line });
          }
        }
        indexedFiles += 1;
      }

      // Resolve cross-file calls against currently indexed unique exports; store remaining in unresolved_refs.
      const exportedByName = new Map();
      for (const n of db.prepare('SELECT id, name FROM nodes WHERE exported = 1').all()) {
        if (!exportedByName.has(n.name)) exportedByName.set(n.name, []);
        exportedByName.get(n.name).push(n.id);
      }
      for (const pc of pendingCalls) {
        const matches = (exportedByName.get(pc.calleeName) || []).filter((id) => id !== pc.srcId);
        if (matches.length === 1) {
          insEdge.run(pc.srcId, matches[0], 'calls', 'unique-export', pc.line);
        } else {
          insUnres.run(pc.srcId, pc.filePath, pc.calleeName, 'calls', pc.line, matches.length > 1 ? 'ambiguous_symbol' : 'symbol_not_found');
        }
      }

      const reResolved = resolveSymbolEdges();
      db.prepare("INSERT INTO graph_meta (key, value) VALUES ('last_indexed_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(nowIso);
      db.exec('COMMIT;');

      const walResult = walValve.maybeCheckpoint({ afterBulkBackfill: true });
      const worktree = inspectGitWorktreeState(rootDir, { checkRelPaths: ['.index/code-graph.sqlite'] });
      return {
        ok: true,
        walkComplete,
        indexedFiles,
        skippedUnchanged,
        removedFiles,
        reResolved,
        wal: walResult,
        stats: getStats(),
        worktree,
      };
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      throw err;
    }
  };

  const explore = ({
    query = '',
    filePath = '',
    symbolName = '',
    maxDepth = 2,
    maxResults = 8,
    includeSource = true,
  } = {}) => {
    const worktree = inspectGitWorktreeState(rootDir, { checkRelPaths: ['.index/code-graph.sqlite'] });
    const stats = getStats();
    if (stats.files === 0) {
      return {
        ok: false,
        recoverable: true,
        code: 'CODE_GRAPH_NOT_INDEXED',
        guidance: 'Локальный граф кода ещё не построен. Вызовите df_code_explore с action: "index" (или нажмите «Индексировать проект»).',
        worktree,
        stats,
      };
    }

    const q = String(query || '').trim().toLowerCase();
    const symFilter = String(symbolName || '').trim().toLowerCase();
    const fileFilter = String(filePath || '').trim().replace(/\\/g, '/').toLowerCase();
    const depthCap = Math.max(1, Math.min(4, Math.trunc(Number(maxDepth) || 2)));
    const resCap = Math.max(1, Math.min(20, Math.trunc(Number(maxResults) || 8)));

    const allNodes = db.prepare('SELECT id, file_path, name, kind, start_line, end_line, exported, signature FROM nodes').all();
    const scored = [];
    for (const n of allNodes) {
      const nl = n.name.toLowerCase();
      const fl = n.file_path.toLowerCase();
      const sl = n.signature.toLowerCase();
      if (fileFilter && !fl.includes(fileFilter)) continue;
      if (symFilter && nl !== symFilter && !nl.includes(symFilter)) continue;
      let score = 0;
      if (!q && !symFilter && !fileFilter) score = n.exported ? 2 : 1;
      else {
        if (q && nl === q) score += 20;
        else if (q && nl.includes(q)) score += 10;
        if (symFilter && nl === symFilter) score += 20;
        if (q && fl.includes(q)) score += 6;
        if (q && sl.includes(q)) score += 3;
        if (fileFilter && fl.includes(fileFilter)) score += 5;
      }
      if (score > 0) scored.push({ node: n, score });
    }
    scored.sort((a, b) => b.score - a.score || a.node.file_path.localeCompare(b.node.file_path) || a.node.start_line - b.node.start_line);
    const matches = scored.slice(0, resCap).map((s) => s.node);

    const fileTextCache = new Map();
    const readCachedFile = (rel) => {
      if (fileTextCache.has(rel)) return fileTextCache.get(rel);
      const abs = path.resolve(rootDir, rel);
      try {
        const txt = fsSync.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
        fileTextCache.set(rel, txt);
        return txt;
      } catch {
        fileTextCache.set(rel, '');
        return '';
      }
    };

    const qCallees = db.prepare('SELECT dst_id, kind, provenance, line FROM edges WHERE src_id = ?');
    const qCallers = db.prepare('SELECT src_id, kind, provenance, line FROM edges WHERE dst_id = ?');
    const qNodeById = db.prepare('SELECT id, file_path, name, kind, start_line, end_line FROM nodes WHERE id = ?');
    const qUnresBySrc = db.prepare("SELECT name_tail, line, reason FROM unresolved_refs WHERE src_id = ? AND status = 'failed' LIMIT 12");

    const results = [];
    const blastVisited = new Set();
    const blastFiles = new Set();
    const queue = [];

    for (const m of matches) {
      blastVisited.add(m.id);
      queue.push({ id: m.id, depth: 0 });
      const callees = qCallees.all(m.id).map((e) => {
        const target = qNodeById.get(e.dst_id);
        return { id: e.dst_id, name: target?.name || e.dst_id, filePath: target?.file_path || '', provenance: e.provenance, line: e.line };
      });
      const callers = qCallers.all(m.id).map((e) => {
        const src = qNodeById.get(e.src_id);
        return { id: e.src_id, name: src?.name || e.src_id, filePath: src?.file_path || '', provenance: e.provenance, line: e.line };
      });
      const rawText = readCachedFile(m.file_path);
      const parsedBoundaries = rawText
        ? extractFileGraph(m.file_path, rawText).dynamicBoundaries.filter((b) => b.line >= m.start_line && b.line <= m.end_line)
        : [];
      results.push({
        id: m.id,
        name: m.name,
        kind: m.kind,
        filePath: m.file_path,
        startLine: m.start_line,
        endLine: m.end_line,
        exported: Boolean(m.exported),
        signature: m.signature,
        callers,
        callees,
        unresolvedRefs: qUnresBySrc.all(m.id),
        dynamicBoundaries: parsedBoundaries,
        ...(includeSource && rawText ? { snippet: renderNumberedSnippet(rawText, m.start_line, m.end_line, { maxLines: 60 }) } : {}),
      });
    }

    // BFS upstream callers = blast radius
    const blastNodes = [];
    while (queue.length > 0 && blastNodes.length < 40) {
      const cur = queue.shift();
      if (cur.depth >= depthCap) continue;
      for (const e of qCallers.all(cur.id)) {
        if (blastVisited.has(e.src_id)) continue;
        blastVisited.add(e.src_id);
        const node = qNodeById.get(e.src_id);
        if (!node) continue;
        blastFiles.add(node.file_path);
        blastNodes.push({ id: node.id, name: node.name, filePath: node.file_path, depth: cur.depth + 1 });
        queue.push({ id: node.id, depth: cur.depth + 1 });
      }
    }

    return {
      ok: true,
      query,
      matchCount: results.length,
      results,
      blastRadius: {
        maxDepth: depthCap,
        impactedNodeCount: blastNodes.length,
        impactedFiles: [...blastFiles].sort(),
        nodes: blastNodes,
      },
      walStats: walValve.getStats(),
      stats,
      worktree,
    };
  };

  const checkpointWal = ({ force = true } = {}) => walValve.maybeCheckpoint({ force });
  const close = () => {
    try { walValve.maybeCheckpoint({ force: false }); } catch {}
    try { db.close(); } catch {}
  };

  return { indexProject, explore, checkpointWal, getStats, close };
}
