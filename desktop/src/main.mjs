import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, closeSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALLOWED_KB_CLASSIFICATIONS,
  ALLOWED_KB_STATUSES,
  createDesktopKbRuntime,
  validateCatalogProjectIdStrict,
} from './kb-runtime.mjs';
import { createDesktopWorkspaceRuntime } from './workspace-runtime.mjs';
import { createDesktopFullEngineRuntime } from './full-engine-runtime.mjs';
import {
  openReadOnlySqliteSafe,
  readDesktopCommercialIdeasFromDisk as readIdeasLite,
  readDesktopJournalFromDisk as readJournalLite,
  sqliteTableExists,
} from './lite-readers.mjs';
import { applyDesktopNonceCsp, listenAvoidingBadPorts, openDesktopWorkspaceFile, resolveDesktopTokenWatchBundle } from './desktop-extras.mjs';
import {
  MAX_SIDECAR_STREAM_BYTES,
  STRICT_SIDECAR_CSP,
  validateSidecarBootstrapSecret,
  validateSidecarFetchPolicy,
  verifySignedUpdaterManifest,
} from '../../control-center/src/core/local-session-security.mjs';

export const BRIDGE_CHANNELS = Object.freeze([
  'cockpit:status', 'arbiter:summary', 'telemetry:read', 'kb:search', 'control:ping',
]);

export const DESKTOP_ALLOWED_UI_TOOLS = Object.freeze([
  'app_get_dashboard',
  'app_project_analytics_query',
  'app_kb_action',
  'app_workspace_action',
  'app_read_log',
  'app_read_artifact',
  'app_improvement_journal_action',
  'app_commercial_idea_action',
  'app_check_cli_freshness',
  'app_scan_free_models',
]);

export const DESKTOP_SUPPORTED_MINIMAL_TABS = Object.freeze([
  'today',
  'projects',
]);

export const LAN_FORBIDDEN_ROUTES = Object.freeze([
  '/api/shutdown', '/api/restart', '/api/lifecycle', '/api/lifecycle/stop',
  '/api/lifecycle/reload',
]);

const cloudFolder = /^(OneDrive|Dropbox|Google Drive|iCloudDrive|YandexDisk|Box|Nextcloud)$/i;
const lifecyclePrefixes = LAN_FORBIDDEN_ROUTES.slice(0, 3);
const maxBridgeBodyBytes = 16 * 1024;
const maxUiToolBodyBytes = 512 * 1024;
const minLaunchTokenLength = 32;
const maxAuthFailureSources = 4096;
const MAX_CACHED_CATALOGS = 16;
const desktopCatalogCache = new Map();
const loopbackHostHeaderPattern = /^(localhost|127\.0\.0\.1|\[::1\])(?::([1-9][0-9]{0,4}))?$/i;

function isAllowedLoopbackHostHeader(value) {
  if (typeof value !== 'string') return false;
  const match = loopbackHostHeaderPattern.exec(value);
  if (!match) return false;
  return match[2] === undefined || Number(match[2]) <= 65535;
}

function isLoopbackAddress(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

export function generateLaunchToken() {
  return randomBytes(32).toString('hex');
}

function checkDataPath(value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') ||
      /^[\\/]{2}/.test(value) || value.split(/[\\/]/).some((segment) => {
        const trimmed = segment.trimEnd();
        return trimmed === '..' || cloudFolder.test(trimmed.replace(/\.+$/, ''));
      })) {
    throw new Error('UNSAFE_CLOUD_SYNC_OR_UNC_DATA_ROOT');
  }
}

function ensureDataDirectory(directory) {
  let canonical;
  try {
    canonical = realpathSync.native(directory);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = path.dirname(directory);
    if (parent === directory) throw error;
    const target = path.join(ensureDataDirectory(parent), path.basename(directory));
    checkDataPath(target);
    mkdirSync(target, { recursive: true });
    canonical = realpathSync.native(target);
  }
  checkDataPath(canonical);
  if (!statSync(canonical).isDirectory()) {
    throw new Error('DATA_ROOT_NOT_DIRECTORY');
  }
  return canonical;
}

export function assertSafeNtfsDataRoot(dirPath) {
  checkDataPath(dirPath);
  const dataRoot = ensureDataDirectory(path.resolve(dirPath));
  for (const directory of ['config', 'logs']) {
    ensureDataDirectory(path.join(dataRoot, directory));
  }
  // SQLite owns runtime.sqlite and its sidecars. Creating directories leaves them intact.
  return dataRoot;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype;
}

const MAX_JSON_CONFIG_BYTES = 2 * 1024 * 1024;
const MAX_CATALOG_BYTES = 25 * 1024 * 1024;

function validateSafeLocalFile(filePath) {
  checkDataPath(filePath);
  const lst = lstatSync(filePath);
  if (lst.isSymbolicLink() || !lst.isFile()) return '';
  const canonical = realpathSync.native(filePath);
  checkDataPath(canonical);
  return canonical;
}

function validateSafeLocalDir(dirPath) {
  checkDataPath(dirPath);
  const lst = lstatSync(dirPath);
  if (lst.isSymbolicLink() || !lst.isDirectory()) return '';
  const canonical = realpathSync.native(dirPath);
  checkDataPath(canonical);
  return canonical;
}

function readBoundedJsonSync(filePath, maxBytes = MAX_JSON_CONFIG_BYTES) {
  const canonical = validateSafeLocalFile(filePath);
  if (!canonical) return null;
  const st = statSync(canonical);
  if (st.size > maxBytes) return null;
  return JSON.parse(readFileSync(canonical, 'utf8').replace(/^\uFEFF/, ''));
}

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) deepFreeze(value[i], seen);
  } else {
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i += 1) deepFreeze(value[keys[i]], seen);
  }
  return Object.freeze(value);
}

function readCachedCatalogJsonSync(catalogPath) {
  const canonical = validateSafeLocalFile(catalogPath);
  if (!canonical) return null;
  const st = statSync(canonical);
  if (st.size > MAX_CATALOG_BYTES) return null;
  const cached = desktopCatalogCache.get(canonical);
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs && cached.ctimeMs === st.ctimeMs) {
    desktopCatalogCache.delete(canonical);
    desktopCatalogCache.set(canonical, cached);
    return cached.data;
  }
  const data = deepFreeze(JSON.parse(readFileSync(canonical, 'utf8').replace(/^\uFEFF/, '')));
  if (desktopCatalogCache.has(canonical)) desktopCatalogCache.delete(canonical);
  else if (desktopCatalogCache.size >= MAX_CACHED_CATALOGS) {
    const oldest = desktopCatalogCache.keys().next().value;
    if (oldest !== undefined) desktopCatalogCache.delete(oldest);
  }
  desktopCatalogCache.set(canonical, { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, data });
  return data;
}

const SESSION_COOKIE_NAME = 'df_desktop_sid';
const LAUNCH_CODE_TTL_MS = 120_000;

function readArbiterDetailsFromDisk(dataRoot, arbiterDbPath = '', v2Root = '') {
  const candidates = [];
  if (arbiterDbPath) candidates.push(arbiterDbPath);
  if (dataRoot) candidates.push(path.join(dataRoot, 'runtime.sqlite'));
  if (v2Root) candidates.push(path.join(v2Root, '.work', 'arbiter', 'runtime.sqlite'));
  let lastFailure = null;
  for (const dbFile of candidates) {
    if (!dbFile) continue;
    const opened = openReadOnlySqliteSafe(dbFile, validateSafeLocalFile);
    if (!opened.ok) {
      if (opened.reason === 'unsafe_path_blocked') {
        lastFailure = { status: 'unsafe_path_blocked', dbPresent: false, activeRuns: 0, tasks: 0, waves: 0, eventsCount: 0, telemetryModels: 0, taskRows: [], runRows: [], activeRunRows: [], projects: [] };
      } else if (opened.reason === 'read_error') {
        lastFailure = { status: 'unreadable_or_stub', dbPresent: true, activeRuns: 0, tasks: 0, waves: 0, eventsCount: 0, telemetryModels: 0, taskRows: [], runRows: [], activeRunRows: [], projects: [] };
      }
      continue;
    }
    const db = opened.db;
    try {
      const hasTasks = sqliteTableExists(db, 'tasks');
      const hasRuns = sqliteTableExists(db, 'runs');
      const hasWaves = sqliteTableExists(db, 'waves');
      const hasEvents = sqliteTableExists(db, 'events');
      const hasTelemetry = sqliteTableExists(db, 'model_telemetry_stats');
      if (!hasTasks && !hasRuns && !hasWaves) {
        lastFailure = { status: 'uninitialized_schema', dbPresent: true, activeRuns: 0, tasks: 0, waves: 0, eventsCount: 0, telemetryModels: 0, taskRows: [], runRows: [], activeRunRows: [], projects: [] };
        continue;
      }
      const cols = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((r) => String(r.name)));
      const tasks = hasTasks ? Number(db.prepare('SELECT COUNT(*) AS c FROM tasks').get()?.c || 0) : 0;
      const activeRuns = hasRuns ? Number(db.prepare("SELECT COUNT(*) AS c FROM runs WHERE state IN ('STARTING', 'RUNNING')").get()?.c || 0) : 0;
      const waves = hasWaves ? Number(db.prepare('SELECT COUNT(*) AS c FROM waves').get()?.c || 0) : 0;
      const eventsCount = hasEvents ? Number(db.prepare('SELECT COUNT(*) AS c FROM events').get()?.c || 0) : 0;
      const telemetryModels = hasTelemetry ? Number(db.prepare('SELECT COUNT(*) AS c FROM model_telemetry_stats').get()?.c || 0) : 0;
      let taskRows = [];
      if (hasTasks) {
        const tc = cols('tasks');
        const sel = ['task_id'];
        for (const c of ['project_id', 'title', 'lifecycle_state', 'state', 'status', 'wave_id', 'updated_at_utc', 'updated_at', 'priority']) {
          if (tc.has(c)) sel.push(c);
        }
        taskRows = db.prepare(`SELECT ${sel.join(', ')} FROM tasks LIMIT 200`).all().map((r) => ({
          id: String(r.task_id || ''),
          projectId: String(r.project_id || 'default'),
          title: String(r.title || r.task_id || ''),
          state: String(r.lifecycle_state || r.state || r.status || 'OPEN'),
          waveId: String(r.wave_id || ''),
          priority: String(r.priority || 'P2'),
          updatedAt: String(r.updated_at_utc || r.updated_at || ''),
        }));
      }
      let runRows = [];
      let activeRunRows = [];
      if (hasRuns) {
        const rc = cols('runs');
        const sel = ['run_id', 'state'];
        for (const c of ['task_id', 'started_at', 'created_at_utc', 'provider_id', 'model_id']) if (rc.has(c)) sel.push(c);
        const mapRun = (r) => ({ id: String(r.run_id || ''), taskId: String(r.task_id || ''), state: String(r.state || ''), agent: String(r.provider_id || ''), model: String(r.model_id || ''), startedAt: String(r.started_at || r.created_at_utc || '') });
        runRows = db.prepare(`SELECT ${sel.join(', ')} FROM runs LIMIT 100`).all().map(mapRun);
        activeRunRows = db.prepare(`SELECT ${sel.join(', ')} FROM runs WHERE UPPER(state) IN ('STARTING', 'RUNNING') LIMIT 100`).all().map(mapRun);
      }
      const projMap = new Map();
      for (const t of taskRows) {
        if (!projMap.has(t.projectId)) projMap.set(t.projectId, { id: t.projectId, name: t.projectId, tasks: [] });
        projMap.get(t.projectId).tasks.push(t);
      }
      const projects = Array.from(projMap.values()).map((p) => {
        const done = p.tasks.filter((t) => /^(DONE|SUCCEEDED|COMPLETED|CLOSED)$/i.test(t.state)).length;
        const pct = p.tasks.length > 0 ? Math.round((done / p.tasks.length) * 100) : 0;
        return {
          id: p.id,
          name: p.name,
          weightedProgress: { percent: pct, completed: done, total: p.tasks.length },
          tasks: p.tasks.map((t) => ({ id: t.id, title: t.title, status: t.state, priority: t.priority, waveId: t.waveId })),
        };
      });
      return { status: 'ready', dbPresent: true, activeRuns, tasks, waves, eventsCount, telemetryModels, taskRows, runRows, activeRunRows, projects };
    } catch {
      lastFailure = { status: 'unreadable_or_stub', dbPresent: true, activeRuns: 0, tasks: 0, waves: 0, eventsCount: 0, telemetryModels: 0, taskRows: [], runRows: [], activeRunRows: [], projects: [] };
    } finally {
      try { db?.close(); } catch {}
    }
  }
  return lastFailure || { status: 'not_initialized', dbPresent: false, activeRuns: 0, tasks: 0, waves: 0, eventsCount: 0, telemetryModels: 0, taskRows: [], runRows: [], activeRunRows: [], projects: [] };
}

function readArbiterSummaryFromDisk(dataRoot, arbiterDbPath = '', v2Root = '') {
  const { status, dbPresent, activeRuns, tasks, waves, eventsCount, telemetryModels } = readArbiterDetailsFromDisk(dataRoot, arbiterDbPath, v2Root);
  return { status, dbPresent, activeRuns, tasks, waves, eventsCount, telemetryModels };
}

function readBoundedTelemetryEvents(dataRoot, maxEvents = 100) {
  if (!dataRoot) return { source: 'none', events: [] };
  const logsDir = path.join(dataRoot, 'logs');
  let safeLogsDir = '';
  try {
    if (!existsSync(logsDir)) return { source: 'none', events: [] };
    safeLogsDir = validateSafeLocalDir(logsDir);
  } catch {
    return { source: 'unsafe_path_blocked', events: [] };
  }
  if (!safeLogsDir) return { source: 'unsafe_path_blocked', events: [] };
  const baseWithSep = safeLogsDir.endsWith(path.sep) ? safeLogsDir : `${safeLogsDir}${path.sep}`;
  const candidates = [
    path.join(safeLogsDir, 'telemetry.jsonl'),
    path.join(safeLogsDir, 'operator-audit.jsonl'),
  ];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    let safeFile = '';
    try {
      safeFile = validateSafeLocalFile(filePath);
    } catch {
      return { source: 'unsafe_path_blocked', events: [] };
    }
    if (!safeFile || !safeFile.toLowerCase().startsWith(baseWithSep.toLowerCase())) {
      return { source: 'unsafe_path_blocked', events: [] };
    }
    let fd = null;
    try {
      const st = statSync(safeFile);
      if (st.size <= 0) return { source: path.basename(safeFile), events: [] };
      const readSize = Math.min(st.size, 64 * 1024);
      const start = Math.max(0, st.size - readSize);
      const buf = Buffer.allocUnsafe(readSize);
      fd = openSync(safeFile, 'r');
      const bytesRead = readSync(fd, buf, 0, readSize, start);
      let raw = buf.subarray(0, bytesRead).toString('utf8');
      if (start > 0) {
        const nl = raw.indexOf('\n');
        raw = nl >= 0 ? raw.slice(nl + 1) : '';
      }
      const lines = raw.replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim().length > 0);
      const events = [];
      for (const line of lines.slice(-maxEvents)) {
        try {
          events.push(JSON.parse(line));
        } catch {}
      }
      return { source: path.basename(safeFile), events };
    } catch {
      return { source: path.basename(safeFile), events: [] };
    } finally {
      if (fd !== null) {
        try { closeSync(fd); } catch {}
      }
    }
  }
  return { source: 'none', events: [] };
}

export function renderFallbackShellHtml({ arbiter = null, dataRootName = '', sharedKbStatus = 'disconnected' } = {}) {
  const statusLabel = arbiter?.status || 'not_initialized';
  const badgeText = statusLabel === 'ready' ? 'ARBITER Ready' : `ARBITER: ${statusLabel}`;
  const safeName = String(dataRootName || 'DF-Studio-Desktop').replace(/[<>&"']/g, '');
  const tasksCount = Number(arbiter?.tasks || 0);
  const activeRuns = Number(arbiter?.activeRuns || 0);
  const kbLine = sharedKbStatus === 'connected'
    ? '<li><code>kb:search</code> — активен поверх проверенного переносного vault (<code>.kb-vault.json</code>)</li>'
    : '<li><code>kb:search</code> — <code>501 KB_SEARCH_NOT_IMPLEMENTED</code>, пока общая БЗ не подключена в <code>workspace-roots.json</code></li>';

  return [
    '<!doctype html>',
    '<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>DF Control Center Desktop · Shell-Only</title>',
    '<style>',
    ':root{--bg:#0b1120;--surface:#111827;--border:#1f2937;--ink:#f3f4f6;--muted:#9ca3af;--accent:#38bdf8;--ok:#34d399;--warn:#fbbf24;}',
    '@media(prefers-color-scheme:light){:root{--bg:#f8fafc;--surface:#ffffff;--border:#e2e8f0;--ink:#0f172a;--muted:#475569;--accent:#0284c7;--ok:#059669;--warn:#d97706;}}',
    '@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;transition:none!important;animation:none!important;}}',
    'body{margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--ink);line-height:1.5;padding:24px;}',
    'main{max-width:860px;margin:0 auto;display:grid;gap:16px;}',
    '.card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:18px;}',
    '.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid var(--border);color:var(--warn);}',
    '.badge.ok{color:var(--ok);}',
    'code{font-family:ui-monospace,Consolas,monospace;font-size:13px;background:rgba(148,163,184,0.14);padding:2px 6px;border-radius:6px;}',
    'ul{margin:8px 0 0;padding-left:20px;} li{margin:4px 0;}',
    '</style></head><body><main>',
    '<section class="card">',
    `<span class="badge ${statusLabel === 'ready' ? 'ok' : ''}">Shell-Only Mode · ${badgeText}</span>`,
    '<h1>DF Control Center Desktop Shell</h1>',
    `<p id="status">Локальный мост активен на <code>127.0.0.1</code> (профиль данных: <strong>${safeName}</strong>; задач в ARBITER: <strong>${tasksCount}</strong>, активных запусков: <strong>${activeRuns}</strong>).</p>`,
    '</section>',
    '<section class="card"><h2>Доступные каналы моста</h2><ul>',
    '<li><code>cockpit:status</code>, <code>arbiter:summary</code>, <code>telemetry:read</code>, <code>control:ping</code> — активны (Bearer auth)</li>',
    kbLine,
    '<li><code>GET /api/health</code>, <code>GET /api/diagnostics</code> — диагностика состояния и целостности</li>',
    '</ul></section>',
    '<section class="card"><h2>Подключение полного Control Center UI</h2>',
    '<p>Соберите <code>control-center/dist/app.html</code> командой <code>npm run build</code> в <code>control-center/</code> или передайте путь в <code>DF_DESKTOP_UI_BUNDLE</code>.</p>',
    '</section></main></body></html>',
  ].join('');
}

function resolveDesktopUiBundle(uiBundlePath = '', { dataRoot = '', arbiterDbPath = '', sharedKbStatus = 'disconnected' } = {}) {
  const candidates = [];
  if (uiBundlePath) candidates.push(uiBundlePath);
  if (process.env.DF_DESKTOP_UI_BUNDLE) candidates.push(process.env.DF_DESKTOP_UI_BUNDLE);
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  candidates.push(path.resolve(selfDir, '../ui/app.html'));
  candidates.push(path.resolve(selfDir, '../../control-center/dist/app.html'));
  for (const cand of candidates) {
    try {
      const canonical = validateSafeLocalFile(cand);
      if (!canonical || statSync(canonical).size === 0) continue;
      return {
        html: readFileSync(canonical, 'utf8'),
        uiBundled: true,
        edition: 'full-with-ui',
        bundleSource: path.basename(cand),
      };
    } catch {
      // Try the next bundle or use the built-in shell.
    }
  }
  const arbiter = readArbiterSummaryFromDisk(dataRoot, arbiterDbPath);
  return {
    html: renderFallbackShellHtml({ arbiter, dataRootName: dataRoot ? path.basename(dataRoot) : '', sharedKbStatus }),
    uiBundled: false,
    edition: 'shell-only',
    bundleSource: 'built-in-fallback',
  };
}

const SEARCH_UNAVAILABLE = Object.freeze({
  ok: false, channel: 'kb:search', error: 'KB_SEARCH_NOT_IMPLEMENTED',
});

function validateCatalogProjectId(catalog, vaultProjectId) {
  return validateCatalogProjectIdStrict(catalog, vaultProjectId);
}

function resolveDesktopSharedKbInfo({ dataRoot = '', sharedKbRoot = '', includeCatalog = false } = {}) {
  let candidate = String(sharedKbRoot || '').trim();
  let expectedProjectId = '';
  if (dataRoot) {
    try {
      const wrPath = path.join(dataRoot, 'workspace-roots.json');
      if (existsSync(wrPath)) {
        const wr = readBoundedJsonSync(wrPath, MAX_JSON_CONFIG_BYTES);
        if (!isRecord(wr)) {
          return { configured: true, status: 'invalid', path: candidate, vaultProjectId: '', recordsCount: 0, catalog: null };
        }
        if (!candidate && typeof wr?.kbRoot === 'string' && wr.kbRoot.trim()) {
          candidate = wr.kbRoot.trim();
        }
        if (typeof wr?.sharedKbAnchor?.expectedProjectId === 'string' && wr.sharedKbAnchor.expectedProjectId.trim()) {
          expectedProjectId = wr.sharedKbAnchor.expectedProjectId.trim();
        }
      }
    } catch {
      return { configured: true, status: 'invalid', path: candidate, vaultProjectId: '', recordsCount: 0, catalog: null };
    }
  }
  if (!candidate) return { configured: false, status: 'disconnected', path: '', vaultProjectId: '', recordsCount: 0, catalog: null };
  try {
    const full = validateSafeLocalDir(path.resolve(candidate));
    if (!full) {
      return { configured: true, status: 'invalid', path: candidate, vaultProjectId: '', recordsCount: 0, catalog: null };
    }
    const manifestPath = path.join(full, '.kb-vault.json');
    const catalogPath = path.join(full, 'knowledge', 'catalog.json');
    if (!existsSync(manifestPath) || !existsSync(catalogPath)) {
      return { configured: true, status: 'invalid', path: full, vaultProjectId: '', recordsCount: 0, catalog: null };
    }
    const manifest = readBoundedJsonSync(manifestPath, MAX_JSON_CONFIG_BYTES);
    if (manifest?.schemaVersion !== 1 || manifest?.vaultRole !== 'unified-kb-obsidian' ||
        typeof manifest?.projectId !== 'string' || !manifest.projectId.trim()) {
      return { configured: true, status: 'invalid', path: full, vaultProjectId: '', recordsCount: 0, catalog: null };
    }
    const vaultProjectId = manifest.projectId.trim();
    if (expectedProjectId && vaultProjectId !== expectedProjectId) {
      return { configured: true, status: 'vault_id_mismatch', path: full, vaultProjectId, recordsCount: 0, catalog: null };
    }
    const catalog = readCachedCatalogJsonSync(catalogPath);
    if (!isRecord(catalog) || !Number.isInteger(catalog.schemaVersion) ||
        (catalog.schemaVersion !== 1 && catalog.schemaVersion !== 2) || !Array.isArray(catalog.records)) {
      return { configured: true, status: 'invalid', path: full, vaultProjectId, recordsCount: 0, catalog: null };
    }
    if (!validateCatalogProjectId(catalog, vaultProjectId)) {
      return { configured: true, status: 'vault_id_mismatch', path: full, vaultProjectId, recordsCount: 0, catalog: null };
    }
    return {
      configured: true,
      status: 'connected',
      path: full,
      vaultProjectId,
      schemaVersion: catalog.schemaVersion,
      recordsCount: catalog.records.length,
      catalog: includeCatalog ? catalog : null,
    };
  } catch {
    return { configured: true, status: 'invalid', path: candidate, vaultProjectId: '', recordsCount: 0, catalog: null };
  }
}

function normalizeSearchText(value) {
  return String(value || '').toLowerCase().replace(/ё/g, 'е');
}

function searchDesktopSharedKb(kbInfo, query) {
  const catalog = kbInfo.catalog || readCachedCatalogJsonSync(path.join(kbInfo.path, 'knowledge', 'catalog.json'));
  if (!isRecord(catalog) || !Number.isInteger(catalog.schemaVersion) ||
      (catalog.schemaVersion !== 1 && catalog.schemaVersion !== 2) || !Array.isArray(catalog.records)) {
    return SEARCH_UNAVAILABLE;
  }
  if (!validateCatalogProjectId(catalog, kbInfo.vaultProjectId)) {
    return SEARCH_UNAVAILABLE;
  }
  const tokens = normalizeSearchText(query).split(/[^\p{L}\p{N}_-]+/u).filter(Boolean).slice(0, 12);
  const hits = [];
  let totalMatches = 0;
  for (const rec of catalog.records) {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
    const recId = typeof rec.id === 'string' ? rec.id.trim() : '';
    const recTitle = typeof rec.title === 'string' ? rec.title.trim() : '';
    if (!recId || !recTitle) continue;
    const status = String(rec.status ?? '').trim().toLowerCase();
    if (!ALLOWED_KB_STATUSES.has(status)) continue;
    const cls = String(rec.classification ?? '').trim().toLowerCase();
    if (cls && !ALLOWED_KB_CLASSIFICATIONS.has(cls)) continue;
    const scope = String(rec.scope ?? '').trim().toLowerCase();
    if (scope === 'local' || scope === 'project') {
      const origin = typeof rec.originProjectId === 'string' ? rec.originProjectId.trim() : '';
      if (!origin || origin !== kbInfo.vaultProjectId) continue;
    }
    const hay = normalizeSearchText([
      recId,
      recTitle,
      typeof rec.summary === 'string' ? rec.summary : '',
      typeof rec.kind === 'string' ? rec.kind : '',
      ...(Array.isArray(rec.tags) ? rec.tags.filter((t) => typeof t === 'string') : []),
    ].join(' '));
    if (tokens.length === 0 || !tokens.every((tok) => hay.includes(tok))) continue;
    totalMatches += 1;
    if (hits.length < 20) {
      hits.push({
        id: recId,
        title: recTitle,
        kind: typeof rec.kind === 'string' ? rec.kind : '',
        status,
        summary: (typeof rec.summary === 'string' ? rec.summary : '').slice(0, 280),
        source: 'shared_kb',
        recordTrust: 'untrusted',
      });
    }
  }
  return {
    ok: true,
    channel: 'kb:search',
    payload: {
      vaultProjectId: kbInfo.vaultProjectId,
      recordTrust: 'untrusted',
      totalMatches,
      truncated: totalMatches > hits.length,
      hits,
    },
  };
}

export function invokeBridgeChannel({ channel, payload, role = 'renderer', dataRoot = '', arbiterDbPath = '', uiBundlePath = '', sharedKbRoot = '', v2Root = '' } = {}) {
  if (role !== 'renderer' || !BRIDGE_CHANNELS.includes(channel)) {
    throw new Error('FORBIDDEN_BRIDGE_CHANNEL');
  }

  if (channel === 'kb:search') {
    if (!isRecord(payload) || Reflect.ownKeys(payload).length !== 1 ||
        !Object.hasOwn(payload, 'query') || typeof payload.query !== 'string' ||
        !payload.query.trim() || payload.query.length > 4096) {
      throw new Error('INVALID_BRIDGE_PAYLOAD');
    }
    const kbInfo = resolveDesktopSharedKbInfo({ dataRoot, sharedKbRoot, includeCatalog: true });
    if (kbInfo.status !== 'connected') {
      return SEARCH_UNAVAILABLE;
    }
    try {
      return searchDesktopSharedKb(kbInfo, payload.query.trim());
    } catch {
      return SEARCH_UNAVAILABLE;
    }
  }

  if (payload !== undefined && (!isRecord(payload) || Reflect.ownKeys(payload).length)) {
    throw new Error('INVALID_BRIDGE_PAYLOAD');
  }

  if (channel === 'arbiter:summary') {
    return { ok: true, channel, payload: readArbiterSummaryFromDisk(dataRoot, arbiterDbPath, v2Root) };
  }
  if (channel === 'telemetry:read') {
    return { ok: true, channel, payload: readBoundedTelemetryEvents(dataRoot) };
  }
  if (channel === 'cockpit:status') {
    const arbiter = readArbiterSummaryFromDisk(dataRoot, arbiterDbPath, v2Root);
    const telemetry = readBoundedTelemetryEvents(dataRoot);
    const bundleInfo = resolveDesktopUiBundle(uiBundlePath, { dataRoot, arbiterDbPath });
    return {
      ok: true,
      channel,
      payload: {
        status: arbiter.status === 'ready' ? 'ready' : 'degraded',
        edition: bundleInfo.edition,
        uiBundled: bundleInfo.uiBundled,
        arbiterStatus: arbiter.status,
        arbiter,
        telemetryEventsCount: telemetry.events.length,
      },
    };
  }

  return { ok: true, channel, payload: { pong: true } };
}

function sendJson(response, status, data) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'",
  });
  response.end(JSON.stringify(data));
}

function routePath(target) {
  const pathname = new URL(target, 'http://localhost').pathname;
  return path.posix.normalize(decodeURIComponent(pathname).replace(/\\/g, '/'));
}

async function readBridgeRequest(request, maxBytes = maxBridgeBodyBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      request.resume();
      throw new Error('BRIDGE_BODY_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function hash(value) {
  return createHash('sha256').update(value).digest();
}

function parseCookieValue(cookieHeader, name) {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return part.slice(idx + 1).trim();
  }
  return '';
}

function readDesktopConfigProjects(dataRoot, arbiterProjects) {
  if (Array.isArray(arbiterProjects) && arbiterProjects.length > 0) return arbiterProjects;
  if (!dataRoot) return [];
  try {
    const cfgPath = path.join(dataRoot, 'config', 'projects.json');
    if (existsSync(cfgPath)) {
      const parsed = readBoundedJsonSync(cfgPath, MAX_JSON_CONFIG_BYTES);
      if (Array.isArray(parsed?.projects)) {
        return parsed.projects.filter((p) => isRecord(p) && typeof p.id === 'string' && p.id.trim()).map((p) => ({
          id: p.id.trim(),
          name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : p.id.trim(),
          weightedProgress: isRecord(p.weightedProgress) ? p.weightedProgress : { percent: 0, completed: 0, total: 0 },
          tasks: Array.isArray(p.tasks) ? p.tasks : [],
        }));
      }
    }
  } catch {}
  return [];
}

function listSafeDesktopLogFiles(dataRoot, maxFiles = 50) {
  if (!dataRoot) return [];
  const logsDir = path.join(dataRoot, 'logs');
  let safeLogsDir = '';
  try {
    if (!existsSync(logsDir)) return [];
    safeLogsDir = validateSafeLocalDir(logsDir);
  } catch {
    return [];
  }
  if (!safeLogsDir) return [];
  const out = [];
  try {
    for (const entry of readdirSync(safeLogsDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (!/^[A-Za-z0-9._-]{1,120}\.(log|jsonl|txt)$/i.test(entry.name)) continue;
      try {
        const safeFile = validateSafeLocalFile(path.join(safeLogsDir, entry.name));
        if (!safeFile) continue;
        const st = statSync(safeFile);
        out.push({ name: entry.name, sizeBytes: st.size, mtimeMs: st.mtimeMs });
      } catch {}
    }
  } catch {
    return [];
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.slice(0, maxFiles).map(({ name, sizeBytes }) => ({ name, sizeBytes }));
}

function readSafeDesktopLogFile(dataRoot, sourceName) {
  const clean = String(sourceName || '').trim();
  if (!dataRoot || !/^[A-Za-z0-9._-]{1,120}\.(log|jsonl|txt)$/i.test(clean)) return null;
  const logsDir = path.join(dataRoot, 'logs');
  const candidate = path.join(logsDir, clean);
  if (!existsSync(candidate)) return null;
  const safePath = validateSafeLocalFile(candidate);
  if (!safePath || path.dirname(safePath).toLowerCase() !== path.resolve(logsDir).toLowerCase()) return null;
  const st = statSync(safePath);
  const readSize = Math.min(st.size, 32 * 1024);
  const buf = Buffer.allocUnsafe(readSize);
  const fd = openSync(safePath, 'r');
  try {
    const bytesRead = readSync(fd, buf, 0, readSize, Math.max(0, st.size - readSize));
    return { name: clean, sizeBytes: st.size, content: buf.subarray(0, bytesRead).toString('utf8') };
  } finally {
    closeSync(fd);
  }
}

function readDesktopJournalFromDisk(dataRoot, opts = {}) {
  return readJournalLite(dataRoot, { ...opts, validateSafeLocalFile });
}

function readDesktopCommercialIdeasFromDisk(dataRoot, opts = {}) {
  return readIdeasLite(dataRoot, { ...opts, validateSafeLocalFile });
}

async function buildDesktopDashboard({ dataRoot, arbiterDbPath, desktopState, kbRuntime, wsRuntime }) {
  const kbSnap = await kbRuntime.getSummary();
  const arbiter = readArbiterDetailsFromDisk(dataRoot, arbiterDbPath, kbSnap.roots?.v2Root || '');
  const telemetry = readBoundedTelemetryEvents(dataRoot);
  const wsSnap = await wsRuntime.getSummary(kbSnap.roots);
  const sharedKbData = kbSnap.summaryData?.sharedKb || {};
  const sharedConnected = sharedKbData.vaultStatus === 'connected';
  const journal = readDesktopJournalFromDisk(dataRoot);
  const ideas = readDesktopCommercialIdeasFromDisk(dataRoot);
  const projects = wsRuntime.mergeProjects(readDesktopConfigProjects(dataRoot, arbiter.projects), wsSnap.summaryData);
  if (!desktopState.selectedProjectId && projects.length > 0) {
    desktopState.selectedProjectId = projects[0].id;
  }
  const activeProj = projects.find((p) => p.id === desktopState.selectedProjectId) || projects[0] || null;
  const tickets = arbiter.taskRows.map((t) => ({
    id: t.id,
    ticketId: t.id,
    projectId: t.projectId,
    title: t.title,
    status: t.state,
    priority: t.priority,
    waveId: t.waveId,
  }));
  const modules = [
    { id: 'mission-control', group: 'projects', title: 'Обзор студии', shortTitle: 'Обзор', icon: '◉', order: 10, status: 'active' },
    { id: 'project-progress', group: 'projects', title: 'Ход разработки', shortTitle: 'Прогресс', icon: '▣', order: 20, status: 'active' },
    { id: 'queue-workbenches', group: 'delivery', title: 'Очередь и задачи', shortTitle: 'Задачи', icon: '▤', order: 30, status: 'active', badge: tickets.length ? String(tickets.length) : '' },
    { id: 'logs-scoreboard', group: 'engineering', title: 'Логи и телеметрия', shortTitle: 'Логи', icon: '≡', order: 40, status: 'active' },
    { id: 'knowledge-base', group: 'engineering', title: 'База Знаний (KB + KB2)', shortTitle: 'БЗ', icon: '◈', order: 50, status: 'active', badge: kbSnap.badge },
    { id: 'improvement-journal', group: 'engineering', title: 'Журнал улучшений', shortTitle: 'Улучшения', icon: '✦', order: 55, status: 'active', badge: journal.stats.awaitingDecision ? String(journal.stats.awaitingDecision) : '' },
    { id: 'extensions-system', group: 'system', title: 'Состояние Desktop', shortTitle: 'Desktop', icon: '⚙', order: 60, status: 'active' },
  ];
  const groups = [
    { id: 'projects', title: 'Проекты', shortTitle: 'Проекты', icon: '◉' },
    { id: 'delivery', title: 'Задачи', shortTitle: 'Задачи', icon: '▤' },
    { id: 'engineering', title: 'Инженерия', shortTitle: 'Инженерия', icon: '◈' },
    { id: 'system', title: 'Система', shortTitle: 'Система', icon: '⚙' },
  ];
  return {
    version: 'desktop-shell-1.0',
    hostMode: 'desktop',
    hostCapabilities: {
      kbActions: kbSnap.kbActions,
      hasWorkspacePicker: wsSnap.hasWorkspacePicker,
      workspaceActions: wsSnap.workspaceActions,
      allowedTools: DESKTOP_ALLOWED_UI_TOOLS,
      supportedMinimalTabs: DESKTOP_SUPPORTED_MINIMAL_TABS,
      hasUsageEconomics: false,
      hasDesignSystem: false,
      hasLocalKb: kbSnap.hasLocalKb,
      hasImprovementJournal: true,
      hasCommercialIdeas: true,
    },
    groups,
    modules,
    summaries: {
      'mission-control': {
        queuePaused: false,
        activeJobs: (arbiter.activeRunRows || arbiter.runRows.filter((r) => /^(STARTING|RUNNING)$/i.test(r.state)))
          .map((r) => ({
            jobId: r.id,
            kind: 'arbiter-run',
            ticketId: r.taskId || r.id,
            agent: r.agent || 'arbiter',
            model: r.model || 'default',
            startedAtUtc: r.startedAt || '',
            status: r.state,
          })),
        alerts: arbiter.status === 'ready' ? [] : [{
          severity: arbiter.status === 'unsafe_path_blocked' || arbiter.status === 'unreadable_or_stub' ? 'danger' : 'warn',
          code: arbiter.status,
          title: `ARBITER: ${arbiter.status}`,
          message: ({
            unsafe_path_blocked: 'Путь к базе runtime.sqlite заблокирован политикой безопасности.',
            uninitialized_schema: 'Файл runtime.sqlite найден, но схема ARBITER ещё не инициализирована.',
            unreadable_or_stub: 'Не удалось прочитать runtime.sqlite (файл повреждён или является заглушкой).',
            not_initialized: 'Локальная база runtime.sqlite ещё не инициализирована.',
          })[arbiter.status] || 'Локальная база runtime.sqlite недоступна.',
        }],
        arbiter: { status: arbiter.status, tasks: arbiter.tasks, activeRuns: arbiter.activeRuns, waves: arbiter.waves },
      },
      'project-analytics': {
        configured: projects.length > 0,
        selectedProjectId: activeProj?.id || '',
        projects,
      },
      'workspace-picker': wsSnap.summaryData,
      'queue-workbenches': { tickets, collisions: [], manifests: [], arbiterEvents: telemetry.events },
      'logs-scoreboard': {
        jobs: arbiter.runRows.map((r) => ({ jobId: r.id, kind: 'arbiter-run', ticketId: r.taskId || r.id, agent: r.agent || 'arbiter', model: r.model || 'default', startedAtUtc: r.startedAt || '', status: r.state })),
        logFiles: listSafeDesktopLogFiles(dataRoot),
        sources: telemetry.source !== 'none' ? [{ id: telemetry.source, name: telemetry.source, path: telemetry.source }] : [],
        recentEvents: telemetry.events,
        operatorAudit: telemetry.events.slice(-25),
        scoreboard: { agents: [] },
      },
      'knowledge-base': kbSnap.summaryData,
      'extensions-system': {
        mode: 'desktop',
        dataRootName: path.basename(dataRoot),
        bridgeChannels: BRIDGE_CHANNELS,
        unavailableBridgeChannels: sharedConnected ? [] : [SEARCH_UNAVAILABLE.channel],
      },
      'improvement-journal': {
        available: journal.available,
        reason: journal.reason || null,
        truncated: Boolean(journal.truncated),
        readOnly: true,
        stats: journal.stats,
        items: journal.items,
        selectedDefaultId: journal.items[0]?.id || '',
      },
      'commercial-ideas': {
        available: ideas.available,
        reason: ideas.reason || null,
        truncated: Boolean(ideas.truncated),
        readOnly: true,
        stats: ideas.stats,
        items: ideas.items,
        thresholds: {},
      },
      'todo-planner': {
        tasks: [],
        commercialIdeas: {
          available: ideas.available,
          reason: ideas.reason || null,
          truncated: Boolean(ideas.truncated),
          readOnly: true,
          stats: ideas.stats,
          items: ideas.items,
          thresholds: {},
        },
      },
    },
  };
}

export function createDesktopServer({
  dataRoot, host = '127.0.0.1', port = 0, allowLan = false,
  launchToken = generateLaunchToken(), maxAuthFailures = 3, lockoutMs = 60000,
  arbiterDbPath = '', uiBundlePath = '', tokenWatchBundlePath = '', sharedKbRoot = '',
  v2Root = '', devFolderRoot = '', openFileImpl = null,
} = {}) {
  dataRoot = assertSafeNtfsDataRoot(dataRoot);
  allowLan = allowLan === true;
  host = allowLan ? host : '127.0.0.1';
  if (typeof host !== 'string' || !host.trim()) throw new Error('INVALID_HOST');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('INVALID_PORT');
  if (typeof launchToken !== 'string' || launchToken.length < minLaunchTokenLength ||
      !/^[A-Za-z0-9._~+/-]+=*$/.test(launchToken)) {
    throw new Error('INVALID_LAUNCH_TOKEN');
  }
  if (!Number.isSafeInteger(maxAuthFailures) || maxAuthFailures < 1 ||
      !Number.isSafeInteger(lockoutMs) || lockoutMs < 1) {
    throw new Error('INVALID_AUTH_LOCKOUT_OPTIONS');
  }

  const expectedHash = hash(launchToken);
  const sessionCookieValue = randomBytes(32).toString('hex');
  const expectedSessionHash = hash(sessionCookieValue);
  const csrfToken = randomBytes(32).toString('hex');
  const expectedCsrfHash = hash(csrfToken);
  const launchCode = randomBytes(32).toString('hex');
  const expectedLaunchHash = hash(launchCode);
  const launchCodeExpiresAt = Date.now() + LAUNCH_CODE_TTL_MS;
  let launchCodeUsed = false;
  const desktopState = { lastKbResult: null, selectedProjectId: '' };
  const wsRuntime = createDesktopWorkspaceRuntime({ dataRoot, allowLan });
  const kbRuntime = createDesktopKbRuntime({
    dataRoot,
    allowLan,
    sharedKbRoot,
    v2Root,
    devFolderRoot,
    sessionToken: csrfToken,
    validateSafeLocalDir,
    readBoundedJsonSync,
    invokeBridgeSearch: (query) => {
      const activeRoots = kbRuntime.getRoots();
      return invokeBridgeChannel({
        channel: 'kb:search',
        payload: { query },
        dataRoot,
        sharedKbRoot: activeRoots.kbVaultStatus === 'connected' ? activeRoots.kbRoot : '',
      });
    },
    desktopState,
  });
  const fullEngine = createDesktopFullEngineRuntime({
    dataRoot,
    allowLan,
    csrfToken,
    arbiterDbPath,
    kbRuntime,
    validateSafeLocalDir,
    validateSafeLocalFile,
    readBoundedJsonSync,
    readArbiterSummaryFromDisk,
  });
  const failures = new Map();
  let nextSweep = 0;

  function sweepAndGetFailureEntry(source) {
    const now = Date.now();
    if (now >= nextSweep) {
      for (const [key, item] of failures) {
        if (item.expiresAt <= now) failures.delete(key);
      }
      nextSweep = now + lockoutMs;
    }
    let entry = failures.get(source);
    if (entry?.expiresAt <= now) {
      failures.delete(source);
      entry = undefined;
    }
    return { now, entry };
  }

  function recordAuthFailure(source, now, entry) {
    if (!failures.has(source) && failures.size >= maxAuthFailureSources) {
      for (const [key, item] of failures) {
        if (item.expiresAt <= now) failures.delete(key);
      }
      if (failures.size >= maxAuthFailureSources) {
        const oldestKey = failures.keys().next().value;
        if (oldestKey !== undefined) failures.delete(oldestKey);
      }
    }
    entry ??= { count: 0, expiresAt: now + lockoutMs };
    entry.count += 1;
    if (entry.count >= maxAuthFailures) entry.expiresAt = now + lockoutMs;
    failures.set(source, entry);
    return entry.count >= maxAuthFailures ? 429 : 401;
  }

  function authenticate(request) {
    const source = request.socket?.remoteAddress || 'unknown';
    const { now, entry } = sweepAndGetFailureEntry(source);
    const loopback = isLoopbackAddress(source);
    if (!loopback && entry?.count >= maxAuthFailures) {
      return { status: 429, via: 'none' };
    }

    const bearer = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? '');
    if (bearer && timingSafeEqual(expectedHash, hash(bearer[1]))) {
      failures.delete(source);
      return { status: 200, via: 'bearer' };
    }
    const sid = parseCookieValue(request.headers.cookie, SESSION_COOKIE_NAME);
    if (sid && timingSafeEqual(expectedSessionHash, hash(sid))) {
      failures.delete(source);
      return { status: 200, via: 'cookie' };
    }
    if (entry?.count >= maxAuthFailures) return { status: 429, via: 'none' };
    return { status: recordAuthFailure(source, now, entry), via: 'none' };
  }

  function checkCsrf(request, authVia) {
    if (authVia !== 'cookie' || request.method === 'GET' || request.method === 'HEAD') return true;
    const supplied = String(request.headers['x-df-csrf'] || '');
    return Boolean(supplied) && timingSafeEqual(expectedCsrfHash, hash(supplied));
  }

  const server = createServer(async (request, response) => {
    try {
      let pathname;
      let parsedUrl = null;
      try {
        parsedUrl = new URL(request.url, 'http://localhost');
        pathname = routePath(request.url);
      } catch {
        // Authentication still applies to malformed request targets.
      }

      if (!allowLan && !isAllowedLoopbackHostHeader(request.headers.host)) {
        sendJson(response, 403, { ok: false, error: 'INVALID_HOST_HEADER' });
        return;
      }

      if (allowLan && pathname &&
          lifecyclePrefixes.some((prefix) => pathname.toLowerCase().startsWith(prefix))) {
        sendJson(response, 403, { error: 'LAN_LIFECYCLE_FORBIDDEN' });
        return;
      }

      if (request.method === 'GET' && pathname === '/auth/launch') {
        const source = request.socket?.remoteAddress || 'unknown';
        const { now, entry } = sweepAndGetFailureEntry(source);
        if (!isLoopbackAddress(source) && entry?.count >= maxAuthFailures) {
          sendJson(response, 429, { error: 'SOURCE_LOCKED_OUT' });
          return;
        }
        const suppliedCode = String(parsedUrl?.searchParams.get('code') || '');
        const validCode = suppliedCode && !launchCodeUsed && now <= launchCodeExpiresAt &&
          timingSafeEqual(expectedLaunchHash, hash(suppliedCode));
        if (!validCode) {
          const code = entry?.count >= maxAuthFailures ? 429 : recordAuthFailure(source, now, entry);
          sendJson(response, code, { error: code === 429 ? 'SOURCE_LOCKED_OUT' : 'UNAUTHORIZED' });
          return;
        }
        launchCodeUsed = true;
        failures.delete(source);
        response.writeHead(303, {
          Location: '/',
          'Set-Cookie': `${SESSION_COOKIE_NAME}=${sessionCookieValue}; HttpOnly; SameSite=Strict; Path=/`,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
        });
        response.end();
        return;
      }

      const auth = authenticate(request);
      if (auth.status !== 200) {
        sendJson(response, auth.status, {
          error: auth.status === 429 ? 'SOURCE_LOCKED_OUT' : 'UNAUTHORIZED',
        });
        return;
      }

      if (!checkCsrf(request, auth.via)) {
        sendJson(response, 403, { error: 'CSRF_TOKEN_INVALID' });
        return;
      }

      if (request.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const kbRoots = kbRuntime.getRoots();
        const bundle = resolveDesktopUiBundle(uiBundlePath, { dataRoot, arbiterDbPath, sharedKbStatus: kbRoots.kbVaultStatus });
        const secured = applyDesktopNonceCsp(bundle.html, {
          csrfToken: bundle.uiBundled ? csrfToken : '',
          isBundled: bundle.uiBundled,
        });
        const headers = {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': secured.csp,
        };
        if (bundle.uiBundled) {
          headers['Set-Cookie'] = `${SESSION_COOKIE_NAME}=${sessionCookieValue}; HttpOnly; SameSite=Strict; Path=/`;
        }
        response.writeHead(200, headers);
        response.end(secured.html);
        return;
      }

      if (request.method === 'GET' && (pathname === '/token-watch' || pathname === '/token-watch.html')) {
        const kbRoots = kbRuntime.getRoots();
        const tw = resolveDesktopTokenWatchBundle(tokenWatchBundlePath, { v2Root: kbRoots.v2Root, validateSafeLocalFile });
        if (!tw.bundled) {
          sendJson(response, 404, { ok: false, error: 'TOKEN_WATCH_BUNDLE_MISSING' });
          return;
        }
        const secured = applyDesktopNonceCsp(tw.html, { csrfToken, isBundled: true });
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': secured.csp,
          'Set-Cookie': `${SESSION_COOKIE_NAME}=${sessionCookieValue}; HttpOnly; SameSite=Strict; Path=/`,
        });
        response.end(secured.html);
        return;
      }

      if (request.method === 'POST' && pathname === '/api/desktop/open-file') {
        if (allowLan) {
          sendJson(response, 403, { ok: false, error: 'LAN_OPEN_FILE_FORBIDDEN' });
          return;
        }
        const body = await readBridgeRequest(request, maxBridgeBodyBytes);
        if (!isRecord(body) || typeof body.path !== 'string') {
          sendJson(response, 400, { ok: false, error: 'INVALID_FILE_PATH' });
          return;
        }
        const kbRoots = kbRuntime.getRoots();
        const wsSnap = await wsRuntime.getSummary(kbRoots);
        const wsData = wsSnap.summaryData || {};
        const allowedRoots = [
          kbRoots.v2Root,
          kbRoots.devFolderRoot,
          kbRoots.kbRoot,
          fullEngine.getHubRoot(),
          dataRoot,
          fullEngine.getEffectiveDataDir(),
          wsData.activeWorkspacePath,
          ...(Array.isArray(wsData.recentWorkspaces) ? wsData.recentWorkspaces.map((w) => w?.path) : []),
        ];
        const res = await openDesktopWorkspaceFile({
          rawPath: body.path,
          allowedRoots,
          validateSafeLocalFile,
          validateSafeLocalDir,
          openFileImpl,
        });
        sendJson(response, res.status, res.ok ? { ok: true, opened: true } : { ok: false, error: res.error });
        return;
      }

      if (request.method === 'GET' && pathname === '/api/health') {
        const kbRoots = kbRuntime.getRoots();
        await fullEngine.ensureReady();
        const engMeta = fullEngine.getMeta();
        const bundle = resolveDesktopUiBundle(uiBundlePath, { dataRoot, arbiterDbPath, sharedKbStatus: kbRoots.kbVaultStatus });
        const tw = resolveDesktopTokenWatchBundle(tokenWatchBundlePath, { v2Root: kbRoots.v2Root, validateSafeLocalFile });
        const arbiter = readArbiterSummaryFromDisk(dataRoot, arbiterDbPath, kbRoots.v2Root);
        sendJson(response, 200, {
          ok: true,
          bridgeChannels: BRIDGE_CHANNELS,
          unavailableBridgeChannels: kbRoots.kbVaultStatus === 'connected' ? [] : [SEARCH_UNAVAILABLE.channel],
          dataRootConfigured: true,
          dataRootName: path.basename(dataRoot),
          allowLan,
          edition: bundle.edition,
          uiBundled: bundle.uiBundled,
          tokenWatchBundled: Boolean(tw.bundled),
          arbiterStatus: arbiter.status,
          sharedKbStatus: kbRoots.kbVaultStatus,
          localKbConfigured: kbRoots.localKbConfigured,
          ...engMeta,
        });
        return;
      }

      if (request.method === 'GET' && pathname === '/api/diagnostics') {
        const kbSnap = await kbRuntime.getSummary();
        const kbRoots = kbSnap.roots;
        await fullEngine.ensureReady();
        const engMeta = fullEngine.getMeta();
        const wsSnap = await wsRuntime.getSummary(kbRoots);
        const localKb = kbSnap.summaryData?.localKb || {};
        const bundle = resolveDesktopUiBundle(uiBundlePath, { dataRoot, arbiterDbPath, sharedKbStatus: kbRoots.kbVaultStatus });
        const tw = resolveDesktopTokenWatchBundle(tokenWatchBundlePath, { v2Root: kbRoots.v2Root, validateSafeLocalFile });
        const arbiter = readArbiterSummaryFromDisk(dataRoot, arbiterDbPath, kbRoots.v2Root);
        const telemetry = readBoundedTelemetryEvents(dataRoot);
        const journal = readDesktopJournalFromDisk(fullEngine.getEffectiveDataDir());
        const ideas = readDesktopCommercialIdeasFromDisk(fullEngine.getEffectiveDataDir());
        sendJson(response, 200, {
          ok: true,
          schemaVersion: 1,
          nodeVersion: process.version,
          platform: process.platform,
          uptimeSeconds: Math.floor(process.uptime()),
          memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
          edition: bundle.edition,
          uiBundled: bundle.uiBundled,
          tokenWatchBundled: Boolean(tw.bundled),
          bundleSource: bundle.bundleSource,
          dataRootName: path.basename(dataRoot),
          allowLan,
          ...engMeta,
          arbiter,
          workspace: {
            activeConfigured: Boolean(wsSnap.summaryData?.activeWorkspacePath),
            recentCount: Array.isArray(wsSnap.summaryData?.recentWorkspaces) ? wsSnap.summaryData.recentWorkspaces.length : 0,
            discoveredCount: Array.isArray(wsSnap.summaryData?.discoveredProjects) ? wsSnap.summaryData.discoveredProjects.length : 0,
          },
          localKb: {
            configured: Boolean(localKb.configured),
            acceptedCount: Number(localKb.acceptedCount || 0),
            totalRecords: Number(localKb.totalRecords || 0),
            schemaVersion: Number(localKb.schemaVersion || 1),
          },
          sharedKb: {
            configured: Boolean(kbRoots.rawKbCandidate),
            status: kbRoots.kbVaultStatus,
            vaultProjectId: kbRoots.kbVault?.projectId || '',
            recordsCount: kbRoots.kbVaultStatus === 'connected' ? Number(kbRoots.kbVault?.recordsCount || 0) : 0,
          },
          telemetry: { source: telemetry.source, eventsCount: telemetry.events.length },
          journal: { available: journal.available, total: journal.stats.total, awaitingDecision: journal.stats.awaitingDecision },
          commercialIdeas: { available: ideas.available, total: ideas.stats.total, go: ideas.stats.go },
          bridgeChannels: BRIDGE_CHANNELS,
          unavailableBridgeChannels: kbRoots.kbVaultStatus === 'connected' ? [] : [SEARCH_UNAVAILABLE.channel],
        });
        return;
      }

      if (request.method === 'POST' && pathname === '/api/ui/tool') {
        try {
          const body = await readBridgeRequest(request, maxUiToolBodyBytes);
          if (!isRecord(body) || typeof body.name !== 'string' || !body.name.trim()) {
            sendJson(response, 400, { ok: false, error: 'INVALID_TOOL_REQUEST' });
            return;
          }
          const toolName = body.name.trim();
          const args = isRecord(body.arguments) ? body.arguments : {};
          const fullReady = await fullEngine.ensureReady();
          if (toolName === 'app_get_dashboard') {
            if (fullReady) {
              const tw = resolveDesktopTokenWatchBundle(tokenWatchBundlePath, { v2Root: kbRuntime.getRoots().v2Root, validateSafeLocalFile });
              const dashboard = await fullEngine.getDashboard({
                skipPrFetch: args.skipPrFetch !== false,
                useCache: args.useCache === true,
                hasTokenWatch: Boolean(tw.bundled),
              });
              sendJson(response, 200, { ok: true, structuredContent: dashboard });
              return;
            }
            const dashboard = await buildDesktopDashboard({ dataRoot, arbiterDbPath, desktopState, kbRuntime, wsRuntime });
            sendJson(response, 200, { ok: true, structuredContent: { ...dashboard, sessionToken: csrfToken } });
            return;
          }
          if (toolName === 'app_read_log') {
            const log = readSafeDesktopLogFile(dataRoot, args.source || args.name)
              || (fullReady ? readSafeDesktopLogFile(fullEngine.getEffectiveDataDir(), args.source || args.name) : null);
            if (!log) {
              sendJson(response, 404, { ok: false, isError: true, error: 'LOG_NOT_FOUND' });
              return;
            }
            sendJson(response, 200, { ok: true, structuredContent: { ok: true, ...log } });
            return;
          }
          if (fullReady && fullEngine.hasTool(toolName)) {
            const result = await fullEngine.invokeTool(toolName, args);
            if (result.handled) {
              sendJson(response, result.status, result.body);
              return;
            }
          }
          if (toolName === 'app_project_analytics_query') {
            const reqId = typeof args.projectId === 'string' ? args.projectId.trim() : '';
            const activeKbRoots = kbRuntime.getRoots();
            const arbiter = readArbiterDetailsFromDisk(dataRoot, arbiterDbPath, activeKbRoots.v2Root);
            const wsSnap = await wsRuntime.getSummary(activeKbRoots);
            const projects = wsRuntime.mergeProjects(readDesktopConfigProjects(dataRoot, arbiter.projects), wsSnap.summaryData);
            if (reqId) {
              const matched = projects.find((p) => p.id === reqId);
              if (!matched) {
                sendJson(response, 404, { ok: false, isError: true, error: 'PROJECT_NOT_FOUND' });
                return;
              }
              desktopState.selectedProjectId = reqId;
              sendJson(response, 200, { ok: true, structuredContent: { ok: true, readOnly: true, forecastsAvailable: false, action: String(args.action || 'summary'), project: matched, projects } });
              return;
            }
            const project = projects.find((p) => p.id === desktopState.selectedProjectId) || projects[0] || null;
            sendJson(response, 200, { ok: true, structuredContent: { ok: true, readOnly: true, forecastsAvailable: false, action: String(args.action || 'summary'), project, projects } });
            return;
          }
          if (toolName === 'app_workspace_action') {
            const result = await wsRuntime.handleWorkspaceAction(args, kbRuntime.getRoots());
            sendJson(response, result.status, result.body);
            return;
          }
          if (toolName === 'app_kb_action') {
            const result = await kbRuntime.handleKbAction(args);
            sendJson(response, result.status, result.body);
            return;
          }
          if (toolName === 'app_read_artifact') {
            const kind = String(args.kind || '').trim();
            if (kind !== 'job-log' && kind !== 'ticket-log') {
              sendJson(response, 403, { ok: false, isError: true, error: 'DESKTOP_ARTIFACT_KIND_NOT_ALLOWED' });
              return;
            }
            const rawName = kind === 'ticket-log'
              ? String(args.logFile || '').trim()
              : (() => {
                const jid = String(args.jobId || '').trim();
                return jid ? (/\.(log|jsonl|txt)$/i.test(jid) ? jid : `${jid}.log`) : '';
              })();
            const log = rawName ? readSafeDesktopLogFile(dataRoot, rawName) : null;
            if (!log) {
              sendJson(response, 404, { ok: false, isError: true, error: 'ARTIFACT_NOT_FOUND' });
              return;
            }
            sendJson(response, 200, {
              ok: true,
              structuredContent: {
                ok: true,
                kind,
                title: kind === 'job-log' ? `Лог запуска: ${args.jobId || log.name}` : `Лог тикета: ${log.name}`,
                ...log,
              },
            });
            return;
          }
          if (toolName === 'app_improvement_journal_action') {
            const action = String(args.action || '').trim();
            if (action === 'list' || action === 'stats') {
              const j = readDesktopJournalFromDisk(dataRoot);
              if (!j.available && j.reason === 'read_error') {
                sendJson(response, 503, { ok: false, isError: true, error: 'JOURNAL_DB_UNAVAILABLE' });
                return;
              }
              sendJson(response, 200, { ok: true, structuredContent: { ok: true, readOnly: true, stats: j.stats, items: j.items } });
              return;
            }
            if (action === 'get') {
              const id = typeof args.id === 'string' ? args.id.trim() : '';
              if (!id) {
                sendJson(response, 400, { ok: false, isError: true, error: 'IMPROVEMENT_ID_REQUIRED' });
                return;
              }
              const j = readDesktopJournalFromDisk(dataRoot, { detailId: id });
              if (!j.available && j.reason === 'read_error') {
                sendJson(response, 503, { ok: false, isError: true, error: 'JOURNAL_DB_UNAVAILABLE' });
                return;
              }
              if (!j.detail) {
                sendJson(response, 404, { ok: false, isError: true, error: 'IMPROVEMENT_NOT_FOUND' });
                return;
              }
              sendJson(response, 200, { ok: true, structuredContent: { ok: true, readOnly: true, item: j.detail } });
              return;
            }
            sendJson(response, 403, { ok: false, isError: true, error: `DESKTOP_JOURNAL_ACTION_NOT_ALLOWED:${action}` });
            return;
          }
          if (toolName === 'app_commercial_idea_action') {
            const action = String(args.action || '').trim();
            if (action === 'list' || action === 'stats') {
              const ci = readDesktopCommercialIdeasFromDisk(dataRoot);
              if (!ci.available && ci.reason === 'read_error') {
                sendJson(response, 503, { ok: false, isError: true, error: 'COMMERCIAL_IDEAS_DB_UNAVAILABLE' });
                return;
              }
              sendJson(response, 200, { ok: true, structuredContent: { ok: true, readOnly: true, stats: ci.stats, items: ci.items } });
              return;
            }
            if (action === 'get') {
              const id = typeof args.id === 'string' ? args.id.trim() : '';
              if (!id) {
                sendJson(response, 400, { ok: false, isError: true, error: 'IDEA_ID_REQUIRED' });
                return;
              }
              const ci = readDesktopCommercialIdeasFromDisk(dataRoot, { detailId: id });
              if (!ci.available && ci.reason === 'read_error') {
                sendJson(response, 503, { ok: false, isError: true, error: 'COMMERCIAL_IDEAS_DB_UNAVAILABLE' });
                return;
              }
              if (!ci.detail) {
                sendJson(response, 404, { ok: false, isError: true, error: 'IDEA_NOT_FOUND' });
                return;
              }
              sendJson(response, 200, { ok: true, structuredContent: { ok: true, readOnly: true, item: ci.detail, handoff: null } });
              return;
            }
            sendJson(response, 403, { ok: false, isError: true, error: `DESKTOP_IDEAS_ACTION_NOT_ALLOWED:${action}` });
            return;
          }
          if (toolName === 'app_check_cli_freshness' || toolName === 'app_scan_free_models') {
            sendJson(response, 200, { ok: false, structuredContent: { ok: false, skipped: true, reason: 'DESKTOP_MODE_UNAVAILABLE' } });
            return;
          }
          sendJson(response, 403, { ok: false, isError: true, error: `DESKTOP_TOOL_NOT_ALLOWED:${toolName}` });
        } catch (error) {
          if (response.destroyed) return;
          sendJson(response, error.message === 'BRIDGE_BODY_TOO_LARGE' ? 413 : 400, { ok: false, error: 'INVALID_TOOL_REQUEST' });
        }
        return;
      }

      if (request.method === 'POST' && pathname === '/api/bridge') {
        try {
          const body = await readBridgeRequest(request);
          if (!isRecord(body)) throw new Error('INVALID_BRIDGE_PAYLOAD');
          const { channel, payload } = body;
          const activeRoots = kbRuntime.getRoots();
          const effectiveSharedKb = activeRoots.kbVaultStatus === 'connected' ? activeRoots.kbRoot : '';
          const result = invokeBridgeChannel({ channel, payload, dataRoot, arbiterDbPath, uiBundlePath, sharedKbRoot: effectiveSharedKb, v2Root: activeRoots.v2Root });
          sendJson(response, result.error === SEARCH_UNAVAILABLE.error ? 501 : 200, result);
        } catch (error) {
          if (response.destroyed) return;
          const statuses = new Map([
            ['FORBIDDEN_BRIDGE_CHANNEL', 403],
            ['INVALID_BRIDGE_PAYLOAD', 400],
            ['BRIDGE_BODY_TOO_LARGE', 413],
          ]);
          const status = statuses.get(error.message);
          sendJson(response, status ?? 400, { error: status ? error.message : 'INVALID_BRIDGE_REQUEST' });
        }
        return;
      }

      sendJson(response, 404, { error: 'NOT_FOUND' });
    } catch {
      if (!response.headersSent && !response.destroyed) {
        sendJson(response, 500, { error: 'INTERNAL_ERROR' });
      }
    }
  });

  return {
    server,
    host,
    get port() {
      return server.address()?.port ?? port;
    },
    token: launchToken,
    csrfToken,
    launchCode,
    get launchUrl() {
      return `http://${host}:${server.address()?.port ?? port}/auth/launch?code=${launchCode}`;
    },
    dataRoot,
    listen() {
      return listenAvoidingBadPorts(server, host, port);
    },
    close() {
      return new Promise((resolve, reject) => {
        server.closeIdleConnections?.();
        server.close((error) => {
          if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
          else resolve();
        });
      }).then(() => fullEngine.close().catch(() => {}));
    },
  };
}

export function getDesktopSidecarSecurityPolicy({
  stdinSecret = '', argv = [], requireBootstrap = true, contentLengthBytes = 0, receivedBytes = 0, updaterManifest = null, expectedSha256 = '', signatureVerified = false,
} = {}) {
  return {
    csp: STRICT_SIDECAR_CSP,
    maxStreamBytes: MAX_SIDECAR_STREAM_BYTES,
    bootstrap: (requireBootstrap || stdinSecret) ? validateSidecarBootstrapSecret({ stdinSecret, argv }) : null,
    fetchPolicy: validateSidecarFetchPolicy({ proxyEnabled: false, redirect: 'error', contentLengthBytes, receivedBytes }),
    updater: updaterManifest ? verifySignedUpdaterManifest({ manifest: updaterManifest, expectedSha256, signatureVerified }) : null,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const sidecarSecret = process.env.DF_SIDECAR_BOOTSTRAP_SECRET || '';
    if (sidecarSecret) {
      const bootPolicy = getDesktopSidecarSecurityPolicy({ stdinSecret: sidecarSecret, argv: process.argv.slice(2) });
      if (!bootPolicy.bootstrap?.ok) throw Object.assign(new Error(bootPolicy.bootstrap?.code || 'BOOTSTRAP_SECRET_INVALID'), { code: bootPolicy.bootstrap?.code || 'BOOTSTRAP_SECRET_INVALID' });
    }
    const launchSecret = process.env.DF_DESKTOP_LAUNCH_TOKEN || '';
    if (launchSecret && process.argv.slice(2).some((a) => String(a).includes(launchSecret))) throw Object.assign(new Error('CLI_ARG_SECRET_LEAK_BLOCKED'), { code: 'CLI_ARG_SECRET_LEAK_BLOCKED' });
    const runtime = createDesktopServer({
      dataRoot: process.argv[2],
      launchToken: process.env.DF_DESKTOP_LAUNCH_TOKEN,
    });
    await runtime.listen();
    let shuttingDown = false;
    const shutdown = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      runtime.close().finally(() => process.exit(0));
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    process.send?.({
      host: runtime.host,
      port: runtime.port,
      token: runtime.token,
      launchCode: runtime.launchCode,
      launchUrl: runtime.launchUrl,
    });
    if (!process.send) console.log('Desktop launch URL: ' + runtime.launchUrl);
    console.log('Desktop server listening on http://' + runtime.host + ':' + runtime.port);
  } catch (error) {
    console.error(error.code ?? error.message);
    process.exitCode = 1;
  }
}
