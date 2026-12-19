import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, closeSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BRIDGE_CHANNELS = Object.freeze([
  'cockpit:status', 'arbiter:summary', 'telemetry:read', 'kb:search', 'control:ping',
]);

export const LAN_FORBIDDEN_ROUTES = Object.freeze([
  '/api/shutdown', '/api/restart', '/api/lifecycle', '/api/lifecycle/stop',
  '/api/lifecycle/reload',
]);

const cloudFolder = /^(OneDrive|Dropbox|Google Drive|iCloudDrive|YandexDisk|Box|Nextcloud)$/i;
const lifecyclePrefixes = LAN_FORBIDDEN_ROUTES.slice(0, 3);
const maxBridgeBodyBytes = 16 * 1024;
const minLaunchTokenLength = 32;
const maxAuthFailureSources = 4096;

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

function readArbiterSummaryFromDisk(dataRoot, arbiterDbPath = '') {
  const candidates = [];
  if (arbiterDbPath) candidates.push(arbiterDbPath);
  if (dataRoot) candidates.push(path.join(dataRoot, 'runtime.sqlite'));
  for (const dbFile of candidates) {
    if (!dbFile) continue;
    let safeDb = '';
    try {
      if (!existsSync(dbFile)) continue;
      safeDb = validateSafeLocalFile(dbFile);
    } catch {
      return { status: 'unsafe_path_blocked', dbPresent: false, activeRuns: 0, tasks: 0, waves: 0 };
    }
    if (!safeDb) continue;
    let db = null;
    try {
      db = new DatabaseSync(safeDb, { readOnly: true });
      const hasTasks = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tasks'").get());
      const hasRuns = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runs'").get());
      const hasWaves = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='waves'").get());
      if (!hasTasks && !hasRuns && !hasWaves) {
        return { status: 'uninitialized_schema', dbPresent: true, activeRuns: 0, tasks: 0, waves: 0 };
      }
      const tasks = hasTasks ? Number(db.prepare('SELECT COUNT(*) AS c FROM tasks').get()?.c || 0) : 0;
      const activeRuns = hasRuns ? Number(db.prepare("SELECT COUNT(*) AS c FROM runs WHERE state IN ('STARTING', 'RUNNING')").get()?.c || 0) : 0;
      const waves = hasWaves ? Number(db.prepare('SELECT COUNT(*) AS c FROM waves').get()?.c || 0) : 0;
      return { status: 'ready', dbPresent: true, activeRuns, tasks, waves };
    } catch {
      return { status: 'unreadable_or_stub', dbPresent: true, activeRuns: 0, tasks: 0, waves: 0 };
    } finally {
      try { db?.close(); } catch {}
    }
  }
  return { status: 'not_initialized', dbPresent: false, activeRuns: 0, tasks: 0, waves: 0 };
}

function readBoundedTelemetryEvents(dataRoot, maxEvents = 100) {
  if (!dataRoot) return { source: 'none', events: [] };
  const logsDir = path.join(dataRoot, 'logs');
  const candidates = [
    path.join(logsDir, 'telemetry.jsonl'),
    path.join(logsDir, 'operator-audit.jsonl'),
  ];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    let fd = null;
    try {
      const st = statSync(filePath);
      if (st.size <= 0) return { source: path.basename(filePath), events: [] };
      const readSize = Math.min(st.size, 64 * 1024);
      const start = Math.max(0, st.size - readSize);
      const buf = Buffer.allocUnsafe(readSize);
      fd = openSync(filePath, 'r');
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
      return { source: path.basename(filePath), events };
    } catch {
      return { source: path.basename(filePath), events: [] };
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
    if (cand && existsSync(cand)) {
      try {
        return {
          html: readFileSync(cand, 'utf8'),
          uiBundled: true,
          edition: 'full-with-ui',
          bundleSource: path.basename(cand),
        };
      } catch {}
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

function resolveDesktopSharedKbInfo({ dataRoot = '', sharedKbRoot = '', includeCatalog = false } = {}) {
  let candidate = String(sharedKbRoot || '').trim();
  let expectedProjectId = '';
  if (dataRoot) {
    try {
      const wrPath = path.join(dataRoot, 'workspace-roots.json');
      if (existsSync(wrPath)) {
        const wr = readBoundedJsonSync(wrPath, MAX_JSON_CONFIG_BYTES);
        if (!candidate && typeof wr?.kbRoot === 'string' && wr.kbRoot.trim()) {
          candidate = wr.kbRoot.trim();
        }
        if (typeof wr?.sharedKbAnchor?.expectedProjectId === 'string' && wr.sharedKbAnchor.expectedProjectId.trim()) {
          expectedProjectId = wr.sharedKbAnchor.expectedProjectId.trim();
        }
      }
    } catch {}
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
    if (manifest?.vaultRole !== 'unified-kb-obsidian' || typeof manifest?.projectId !== 'string' || !manifest.projectId.trim()) {
      return { configured: true, status: 'invalid', path: full, vaultProjectId: '', recordsCount: 0, catalog: null };
    }
    const vaultProjectId = manifest.projectId.trim();
    if (!sharedKbRoot && expectedProjectId && vaultProjectId !== expectedProjectId) {
      return { configured: true, status: 'vault_id_mismatch', path: full, vaultProjectId, recordsCount: 0, catalog: null };
    }
    const catalog = readBoundedJsonSync(catalogPath, MAX_CATALOG_BYTES);
    if (!Array.isArray(catalog?.records)) {
      return { configured: true, status: 'invalid', path: full, vaultProjectId, recordsCount: 0, catalog: null };
    }
    return {
      configured: true,
      status: 'connected',
      path: full,
      vaultProjectId,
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
  const catalog = kbInfo.catalog || readBoundedJsonSync(path.join(kbInfo.path, 'knowledge', 'catalog.json'), MAX_CATALOG_BYTES);
  if (!Array.isArray(catalog?.records)) return SEARCH_UNAVAILABLE;
  const tokens = normalizeSearchText(query).split(/[^\p{L}\p{N}_-]+/u).filter(Boolean).slice(0, 12);
  const hits = [];
  let totalMatches = 0;
  for (const rec of catalog.records) {
    if (!rec || typeof rec !== 'object') continue;
    const status = String(rec.status || '').trim().toLowerCase();
    if (status && status !== 'accepted' && status !== 'reviewed') continue;
    const cls = String(rec.classification || '').trim().toLowerCase();
    if (cls === 'restricted') continue;
    const hay = normalizeSearchText([
      typeof rec.id === 'string' ? rec.id : '',
      typeof rec.title === 'string' ? rec.title : '',
      typeof rec.summary === 'string' ? rec.summary : '',
      typeof rec.kind === 'string' ? rec.kind : '',
      ...(Array.isArray(rec.tags) ? rec.tags.filter((t) => typeof t === 'string') : []),
    ].join(' '));
    if (tokens.length === 0 || !tokens.every((tok) => hay.includes(tok))) continue;
    totalMatches += 1;
    if (hits.length < 20) {
      hits.push({
        id: typeof rec.id === 'string' ? rec.id : '',
        title: typeof rec.title === 'string' ? rec.title : '',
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

export function invokeBridgeChannel({ channel, payload, role = 'renderer', dataRoot = '', arbiterDbPath = '', uiBundlePath = '', sharedKbRoot = '' } = {}) {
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
    return { ok: true, channel, payload: readArbiterSummaryFromDisk(dataRoot, arbiterDbPath) };
  }
  if (channel === 'telemetry:read') {
    return { ok: true, channel, payload: readBoundedTelemetryEvents(dataRoot) };
  }
  if (channel === 'cockpit:status') {
    const arbiter = readArbiterSummaryFromDisk(dataRoot, arbiterDbPath);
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

async function readBridgeRequest(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBridgeBodyBytes) {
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

export function createDesktopServer({
  dataRoot, host = '127.0.0.1', port = 0, allowLan = false,
  launchToken = generateLaunchToken(), maxAuthFailures = 3, lockoutMs = 60000,
  arbiterDbPath = '', uiBundlePath = '', sharedKbRoot = '',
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
  const failures = new Map();
  let nextSweep = 0;

  function authenticate(request) {
    const now = Date.now();
    if (now >= nextSweep) {
      for (const [source, entry] of failures) {
        if (entry.expiresAt <= now) failures.delete(source);
      }
      nextSweep = now + lockoutMs;
    }
    const source = request.socket?.remoteAddress || 'unknown';
    let entry = failures.get(source);
    if (entry?.expiresAt <= now) {
      failures.delete(source);
      entry = undefined;
    }

    const loopback = isLoopbackAddress(source);
    if (!loopback && entry?.count >= maxAuthFailures) {
      return 429;
    }

    const bearer = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? '');
    const matches = timingSafeEqual(expectedHash, hash(bearer?.[1] ?? ''));
    if (bearer && matches) {
      failures.delete(source);
      return 200;
    }
    if (entry?.count >= maxAuthFailures) return 429;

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

  const server = createServer(async (request, response) => {
    try {
      let pathname;
      try {
        pathname = routePath(request.url);
      } catch {
        // Authentication still applies to malformed request targets.
      }

      if (allowLan && pathname &&
          lifecyclePrefixes.some((prefix) => pathname.toLowerCase().startsWith(prefix))) {
        sendJson(response, 403, { error: 'LAN_LIFECYCLE_FORBIDDEN' });
        return;
      }

      const authStatus = authenticate(request);
      if (authStatus !== 200) {
        sendJson(response, authStatus, {
          error: authStatus === 429 ? 'SOURCE_LOCKED_OUT' : 'UNAUTHORIZED',
        });
        return;
      }

      if (request.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const sharedKb = resolveDesktopSharedKbInfo({ dataRoot, sharedKbRoot });
        const bundle = resolveDesktopUiBundle(uiBundlePath, { dataRoot, arbiterDbPath, sharedKbStatus: sharedKb.status });
        const csp = bundle.uiBundled
          ? "default-src 'self' 'unsafe-inline'"
          : "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': csp,
        });
        response.end(bundle.html);
        return;
      }

      if (request.method === 'GET' && pathname === '/api/health') {
        const sharedKb = resolveDesktopSharedKbInfo({ dataRoot, sharedKbRoot });
        const bundle = resolveDesktopUiBundle(uiBundlePath, { dataRoot, arbiterDbPath, sharedKbStatus: sharedKb.status });
        const arbiter = readArbiterSummaryFromDisk(dataRoot, arbiterDbPath);
        sendJson(response, 200, {
          ok: true,
          bridgeChannels: BRIDGE_CHANNELS,
          unavailableBridgeChannels: sharedKb.status === 'connected' ? [] : [SEARCH_UNAVAILABLE.channel],
          dataRootConfigured: true,
          dataRootName: path.basename(dataRoot),
          allowLan,
          edition: bundle.edition,
          uiBundled: bundle.uiBundled,
          arbiterStatus: arbiter.status,
          sharedKbStatus: sharedKb.status,
        });
        return;
      }

      if (request.method === 'GET' && pathname === '/api/diagnostics') {
        const sharedKb = resolveDesktopSharedKbInfo({ dataRoot, sharedKbRoot });
        const bundle = resolveDesktopUiBundle(uiBundlePath, { dataRoot, arbiterDbPath, sharedKbStatus: sharedKb.status });
        const arbiter = readArbiterSummaryFromDisk(dataRoot, arbiterDbPath);
        const telemetry = readBoundedTelemetryEvents(dataRoot);
        sendJson(response, 200, {
          ok: true,
          schemaVersion: 1,
          nodeVersion: process.version,
          platform: process.platform,
          uptimeSeconds: Math.floor(process.uptime()),
          memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
          edition: bundle.edition,
          uiBundled: bundle.uiBundled,
          bundleSource: bundle.bundleSource,
          dataRootName: path.basename(dataRoot),
          allowLan,
          arbiter,
          sharedKb: {
            configured: sharedKb.configured,
            status: sharedKb.status,
            vaultProjectId: sharedKb.vaultProjectId,
            recordsCount: sharedKb.recordsCount,
          },
          telemetry: { source: telemetry.source, eventsCount: telemetry.events.length },
          bridgeChannels: BRIDGE_CHANNELS,
          unavailableBridgeChannels: sharedKb.status === 'connected' ? [] : [SEARCH_UNAVAILABLE.channel],
        });
        return;
      }

      if (request.method === 'POST' && pathname === '/api/bridge') {
        try {
          const body = await readBridgeRequest(request);
          if (!isRecord(body)) throw new Error('INVALID_BRIDGE_PAYLOAD');
          const { channel, payload } = body;
          const result = invokeBridgeChannel({ channel, payload, dataRoot, arbiterDbPath, uiBundlePath, sharedKbRoot });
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
    dataRoot,
    listen() {
      return new Promise((resolve, reject) => {
        function onError(error) {
          server.off('listening', onListening);
          reject(error);
        }

        function onListening() {
          server.off('error', onError);
          resolve(server.address());
        }

        server.once('error', onError);
        server.once('listening', onListening);
        try {
          server.listen(port, host);
        } catch (error) {
          server.off('error', onError);
          server.off('listening', onListening);
          reject(error);
        }
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        server.closeIdleConnections?.();
        server.close((error) => {
          if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
          else resolve();
        });
      });
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const runtime = createDesktopServer({
      dataRoot: process.argv[2],
      launchToken: process.env.DF_DESKTOP_LAUNCH_TOKEN,
    });
    await runtime.listen();
    process.send?.({ host: runtime.host, port: runtime.port, token: runtime.token });
    console.log('Desktop server listening on http://' + runtime.host + ':' + runtime.port);
  } catch (error) {
    console.error(error.code ?? error.message);
    process.exitCode = 1;
  }
}
