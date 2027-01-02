import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
const HOST_IPV6_RE = /^(\[[0-9a-fA-F:]+\])(?::([1-9][0-9]{0,4}))?$/;
const HOST_NAME_RE = /^([A-Za-z0-9.-]+)(?::([1-9][0-9]{0,4}))?$/;

function isPrivateOrLinkLocalIpv4(host) {
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 10
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254);
}

function isLocalIpv6Literal(host) {
  if (!host.startsWith('[') || !host.endsWith(']')) return false;
  const inner = host.slice(1, -1).toLowerCase();
  if (isIP(inner) !== 6) return false;
  return inner === '::1' || /^(?:fe[89ab][0-9a-f]:|f[cd][0-9a-f]{2}:)/.test(inner);
}

function normalizeAllowedHostEntry(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === '0.0.0.0' || s === '::' || s === '[::]' || s === '*') return '';
  if (s.includes(':') && !s.startsWith('[')) return isIP(s) === 6 ? `[${s}]` : '';
  return s;
}

export function isAllowedDesktopHostHeader(value, { allowLan = false, boundHost = '127.0.0.1', allowedHosts = [] } = {}) {
  if (typeof value !== 'string' || !value || /[\s@/\\\x00-\x1f\x7f]/.test(value)) return false;
  const match = value.startsWith('[') ? HOST_IPV6_RE.exec(value) : HOST_NAME_RE.exec(value);
  if (!match) return false;
  if (match[2] !== undefined && Number(match[2]) > 65535) return false;
  const host = match[1].toLowerCase();
  if (host.startsWith('[') && isIP(host.slice(1, -1)) !== 6) return false;
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (!allowLan) return isLoopback;
  if (isLoopback) return true;
  const normBound = normalizeAllowedHostEntry(boundHost);
  if (normBound && host === normBound) return true;
  if (Array.isArray(allowedHosts) && allowedHosts.some((entry) => normalizeAllowedHostEntry(entry) === host)) return true;
  if (isPrivateOrLinkLocalIpv4(host)) return true;
  return isLocalIpv6Literal(host);
}

export function isSecureDesktopRequest(request) {
  return Boolean(request?.socket?.encrypted);
}

export function buildDesktopSessionCookie(name, value, { allowLan = false, isSecureRequest = false } = {}) {
  const secureFlag = (allowLan || isSecureRequest) ? '; Secure' : '';
  return `${name}=${value}; HttpOnly; SameSite=Strict${secureFlag}; Path=/`;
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

export function handleDesktopLiteFactoryAction(args = {}, { allowLan = false, v2Root = '', validateSafeLocalFile, readBoundedJsonSync } = {}) {
  const action = String(args?.action || '').trim();
  if (allowLan) {
    return { status: 403, body: { ok: false, isError: true, error: 'LAN_FACTORY_ACTION_FORBIDDEN' } };
  }
  if (action === 'list_profiles') {
    const candidates = [];
    if (v2Root) candidates.push(path.join(v2Root, 'config', 'project-profiles.json'));
    candidates.push(path.resolve(SELF_DIR, '../../config/project-profiles.json'));
    for (const cand of candidates) {
      try {
        const canonical = validateSafeLocalFile ? validateSafeLocalFile(cand) : (existsSync(cand) ? cand : '');
        if (!canonical) continue;
        const catalog = readBoundedJsonSync ? readBoundedJsonSync(canonical) : JSON.parse(readFileSync(canonical, 'utf8'));
        const profiles = Array.isArray(catalog?.profiles) ? catalog.profiles : [];
        return {
          status: 200,
          body: {
            ok: true,
            structuredContent: {
              ok: true,
              action: 'list_profiles',
              profiles,
              tiers: catalog?.tiers || {},
              ndaLevels: Array.isArray(catalog?.ndaLevels) ? catalog.ndaLevels : ['public', 'private-cloud-ai-ok', 'strict-local-only'],
            },
          },
        };
      } catch {
        // Try next candidate.
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        structuredContent: {
          ok: true,
          action: 'list_profiles',
          profiles: [],
          tiers: {},
          ndaLevels: ['public', 'private-cloud-ai-ok', 'strict-local-only'],
        },
      },
    };
  }
  if (allowLan) {
    return { status: 403, body: { ok: false, isError: true, error: 'LAN_FACTORY_ACTION_FORBIDDEN' } };
  }
  return { status: 501, body: { ok: false, isError: true, error: 'FULL_ENGINE_REQUIRED_FOR_FACTORY_ACTION' } };
}

export function handleDesktopLiteSaveProjectPlan(args = {}, { allowLan = false, dataRoot = '' } = {}) {
  if (allowLan) {
    return { status: 403, body: { ok: false, isError: true, error: 'LAN_PLAN_WRITE_FORBIDDEN' } };
  }
  const projectId = String(args?.projectId || '').trim();
  if (!projectId || projectId.length > 64) {
    return { status: 400, body: { ok: false, isError: true, error: 'INVALID_PROJECT_PLAN' } };
  }
  const plan = {
    startDate: typeof args?.startDate === 'string' ? args.startDate.slice(0, 10) : '',
    targetEndDate: typeof args?.targetEndDate === 'string' ? args.targetEndDate.slice(0, 10) : '',
    plannedTasks: Number.isFinite(Number(args?.plannedTasks)) ? Math.max(1, Math.min(10000, Math.round(Number(args.plannedTasks)))) : 12,
    plannedHours: Number.isFinite(Number(args?.plannedHours)) ? Math.max(1, Math.min(50000, Number(args.plannedHours))) : 48,
    hoursPerDay: Number.isFinite(Number(args?.hoursPerDay)) ? Math.max(1, Math.min(16, Number(args.hoursPerDay))) : 6,
    workDaysPerWeek: [5, 6, 7].includes(Number(args?.workDaysPerWeek)) ? Number(args.workDaysPerWeek) : 5,
    rateRub: Number.isFinite(Number(args?.rateRub)) ? Math.max(0, Math.min(1000000, Number(args.rateRub))) : 1500,
    plannedAiUsd: Number.isFinite(Number(args?.plannedAiUsd)) ? Math.max(0, Math.min(1000000, Number(args.plannedAiUsd))) : 200,
    riskBufferPct: Number.isFinite(Number(args?.riskBufferPct)) ? Math.max(0, Math.min(100, Number(args.riskBufferPct))) : 20,
    updatedAtUtc: new Date().toISOString(),
  };
  const cfgDir = path.join(dataRoot, 'config');
  const cfgPath = path.join(cfgDir, 'projects.json');
  mkdirSync(cfgDir, { recursive: true });
  let data = { projects: [] };
  try {
    const raw = readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.projects)) {
      return { status: 409, body: { ok: false, isError: true, error: 'PROJECTS_REGISTRY_SCHEMA_INVALID' } };
    }
    data = parsed;
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      return { status: 409, body: { ok: false, isError: true, error: 'PROJECTS_REGISTRY_UNREADABLE' } };
    }
  }
  const idx = data.projects.findIndex((p) => p && p.id === projectId);
  if (idx >= 0) {
    data.projects[idx] = { ...data.projects[idx], plan };
  } else {
    data.projects.push({ id: projectId, name: projectId, weightedProgress: { percent: 0, completed: 0, total: 0 }, tasks: [], plan });
  }
  const tmpPath = `${cfgPath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    renameSync(tmpPath, cfgPath);
  } catch (err) {
    try { unlinkSync(tmpPath); } catch { /* ignore cleanup error */ }
    return { status: 500, body: { ok: false, isError: true, error: 'PROJECTS_REGISTRY_WRITE_FAILED' } };
  }
  return { status: 200, body: { ok: true, structuredContent: { ok: true, projectId, syncedDiskPath: '', plan } } };
}

function isSameOrInsideDir(candidatePath, rootDir) {
  const normCand = process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath;
  const normRoot = process.platform === 'win32' ? rootDir.toLowerCase() : rootDir;
  if (normCand === normRoot) return false;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normCand.startsWith(prefix);
}

const DESKTOP_HEAD_TAG_RE = /<head\b[^>]*>/i;
const DESKTOP_CSP_META_RE = /<meta\s+http-equiv=["']Content-Security-Policy["'][^>]*>\s*/gi;
const DESKTOP_SCRIPT_TAG_RE = /<script\b(?![^>]*\bnonce=)([^>]*)>/gi;
const DESKTOP_STYLE_TAG_RE = /<style\b(?![^>]*\bnonce=)([^>]*)>/gi;

/**
 * Apply a per-response nonce-based Content-Security-Policy with zero `'unsafe-inline'`
 * to served Desktop HTML responses without mutating on-disk dist bundles.
 */
export function applyDesktopNonceCsp(html, { csrfToken = '', isBundled = true } = {}) {
  const nonce = randomBytes(16).toString('base64');
  let outHtml = String(html ?? '').replace(DESKTOP_CSP_META_RE, '');
  outHtml = outHtml.replace(DESKTOP_SCRIPT_TAG_RE, `<script nonce="${nonce}"$1>`);
  outHtml = outHtml.replace(DESKTOP_STYLE_TAG_RE, `<style nonce="${nonce}"$1>`);
  if (csrfToken) {
    const tags = `<meta name="df-desktop-runtime" content="1"><meta name="df-desktop-csrf" content="${csrfToken}">`;
    outHtml = DESKTOP_HEAD_TAG_RE.test(outHtml)
      ? outHtml.replace(DESKTOP_HEAD_TAG_RE, (m) => `${m}${tags}`)
      : `${tags}${outHtml}`;
  }
  const csp = isBundled
    ? `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
    : `default-src 'none'; style-src 'nonce-${nonce}'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  return { html: outHtml, csp, nonce };
}

/**
 * Resolves the standalone Token Watch HTML bundle for Desktop HTTP serving.
 */
export function resolveDesktopTokenWatchBundle(tokenWatchBundlePath = '', { v2Root = '', validateSafeLocalFile } = {}) {
  const candidates = [];
  if (tokenWatchBundlePath) candidates.push(tokenWatchBundlePath);
  if (process.env.DF_DESKTOP_TOKEN_WATCH_BUNDLE) candidates.push(process.env.DF_DESKTOP_TOKEN_WATCH_BUNDLE);
  candidates.push(path.resolve(SELF_DIR, '../ui/token-watch.html'));
  candidates.push(path.resolve(SELF_DIR, '../../control-center/dist/token-watch.html'));
  if (v2Root) candidates.push(path.join(v2Root, 'control-center', 'dist', 'token-watch.html'));

  for (const cand of candidates) {
    if (!cand) continue;
    try {
      const canonical = validateSafeLocalFile ? validateSafeLocalFile(cand) : '';
      if (!canonical || statSync(canonical).size === 0) continue;
      return {
        html: readFileSync(canonical, 'utf8'),
        bundled: true,
        bundleSource: path.basename(cand),
      };
    } catch {
      // Try next candidate.
    }
  }
  return { html: '', bundled: false, bundleSource: 'missing' };
}

function revealFileInOs(canonicalPath) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), 2000);
    if (typeof timer.unref === 'function') timer.unref();
    let child = null;
    try {
      if (process.platform === 'win32') {
        child = spawn('explorer.exe', ['/select,', canonicalPath], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
      } else {
        const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
        const args = process.platform === 'darwin' ? ['-R', canonicalPath] : [path.dirname(canonicalPath)];
        child = spawn(opener, args, {
          detached: true,
          stdio: 'ignore',
        });
      }
      child.once('error', () => finish(false));
      child.once('spawn', () => {
        try { child.unref(); } catch {}
        finish(true);
      });
    } catch {
      finish(false);
    }
  });
}

/**
 * Safely reveals a local workspace file in the OS file manager without executing it.
 * Enforces strict non-symlink containment inside allowed workspace roots.
 */
export async function openDesktopWorkspaceFile({
  rawPath = '',
  allowedRoots = [],
  validateSafeLocalFile,
  validateSafeLocalDir,
  openFileImpl = null,
} = {}) {
  const value = String(rawPath || '').trim();
  if (!value || value.includes('\0') || /^[\\/]{2}/.test(value)) {
    return { ok: false, status: 400, error: 'INVALID_FILE_PATH' };
  }

  let canonicalFile = '';
  try {
    canonicalFile = validateSafeLocalFile(path.resolve(value));
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, status: 404, error: 'FILE_NOT_FOUND' };
    return { ok: false, status: 403, error: 'UNSAFE_FILE_PATH' };
  }
  if (!canonicalFile) {
    return { ok: false, status: 404, error: 'FILE_NOT_FOUND' };
  }

  const canonicalRoots = [];
  for (const rootCandidate of allowedRoots) {
    if (!rootCandidate || typeof rootCandidate !== 'string') continue;
    try {
      const safeDir = validateSafeLocalDir
        ? validateSafeLocalDir(path.resolve(rootCandidate))
        : path.resolve(rootCandidate);
      if (safeDir) canonicalRoots.push(safeDir);
    } catch {
      // Skip invalid or missing roots.
    }
  }

  const insideAllowed = canonicalRoots.some((rootDir) => isSameOrInsideDir(canonicalFile, rootDir));
  if (!insideAllowed) {
    return { ok: false, status: 403, error: 'PATH_OUTSIDE_WORKSPACE_ROOTS' };
  }

  try {
    const opened = openFileImpl
      ? await openFileImpl(canonicalFile)
      : revealFileInOs(canonicalFile);
    if (opened === false) {
      return { ok: false, status: 500, error: 'OPEN_FILE_FAILED' };
    }
    return { ok: true, status: 200, opened: true };
  } catch {
    return { ok: false, status: 500, error: 'OPEN_FILE_FAILED' };
  }
}

export const WHATWG_FETCH_BAD_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723,
  2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080,
]);

export function isFetchBadPort(port) {
  return WHATWG_FETCH_BAD_PORTS.has(Number(port));
}

function bindOnce(server, host, port) {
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
}

function closeOnce(server) {
  return new Promise((resolve) => {
    server.closeIdleConnections?.();
    server.close(() => resolve());
  });
}

/**
 * Binds `server` and retries when `port === 0` returns a WHATWG Fetch blocked port
 * (common on Windows when dynamic TCP ports start at 1024).
 */
export async function listenAvoidingBadPorts(server, host, port, { maxRetries = 12 } = {}) {
  const attempts = port === 0 ? Math.max(1, Math.trunc(Number(maxRetries) || 12)) : 1;
  for (let i = 0; i < attempts; i += 1) {
    const addr = await bindOnce(server, host, port);
    if (port !== 0 || !isFetchBadPort(addr?.port)) {
      return addr;
    }
    await closeOnce(server);
  }
  throw new Error('DESKTOP_EPHEMERAL_BAD_PORT_EXHAUSTED');
}

const EXTRAS_CLOUD_FOLDER_RE = /^(OneDrive|Dropbox|Google Drive|iCloudDrive|YandexDisk|Box|Nextcloud)$/i;
const EXTRAS_MAX_JSON_CONFIG_BYTES = 2 * 1024 * 1024;

export function checkDataPath(value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') ||
      /^[\\/]{2}/.test(value) || value.split(/[\\/]/).some((segment) => {
        const trimmed = segment.trimEnd();
        return trimmed === '..' || EXTRAS_CLOUD_FOLDER_RE.test(trimmed.replace(/\.+$/, ''));
      })) {
    throw new Error('UNSAFE_CLOUD_SYNC_OR_UNC_DATA_ROOT');
  }
}

export function validateSafeLocalFile(filePath) {
  checkDataPath(filePath);
  const lst = lstatSync(filePath);
  if (lst.isSymbolicLink() || !lst.isFile()) return '';
  const canonical = realpathSync.native(filePath);
  checkDataPath(canonical);
  return canonical;
}

export function validateSafeLocalDir(dirPath) {
  checkDataPath(dirPath);
  const lst = lstatSync(dirPath);
  if (lst.isSymbolicLink() || !lst.isDirectory()) return '';
  const canonical = realpathSync.native(dirPath);
  checkDataPath(canonical);
  return canonical;
}

export function readBoundedJsonSync(filePath, maxBytes = EXTRAS_MAX_JSON_CONFIG_BYTES) {
  const canonical = validateSafeLocalFile(filePath);
  if (!canonical) return null;
  const st = statSync(canonical);
  if (st.size > maxBytes) return null;
  return JSON.parse(readFileSync(canonical, 'utf8').replace(/^\uFEFF/, ''));
}

export function readBoundedTelemetryEvents(dataRoot, maxEvents = 100) {
  if (!dataRoot) return { source: 'none', events: [] };
  const logsDir = path.join(dataRoot, 'logs');
  let safeLogsDir = '';
  try {
    if (!existsSync(logsDir)) return { source: 'none', events: [] };
    safeLogsDir = validateSafeLocalDir(logsDir);
  } catch (err) {
    return { source: 'unsafe_path_blocked', events: [], readError: String(err?.message || err), degraded: true };
  }
  if (!safeLogsDir) return { source: 'unsafe_path_blocked', events: [], degraded: true };
  const baseWithSep = safeLogsDir.endsWith(path.sep) ? safeLogsDir : `${safeLogsDir}${path.sep}`;
  for (const name of ['telemetry.jsonl', 'operator-audit.jsonl']) {
    const filePath = path.join(safeLogsDir, name);
    if (!existsSync(filePath)) continue;
    let safeFile = '';
    try {
      safeFile = validateSafeLocalFile(filePath);
    } catch (err) {
      return { source: 'unsafe_path_blocked', events: [], readError: String(err?.message || err), degraded: true };
    }
    if (!safeFile || !safeFile.toLowerCase().startsWith(baseWithSep.toLowerCase())) {
      return { source: 'unsafe_path_blocked', events: [], degraded: true };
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
      const events = [];
      let corruptLines = 0;
      for (const line of raw.replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim().length > 0).slice(-maxEvents)) {
        try { events.push(JSON.parse(line)); } catch { corruptLines += 1; }
      }
      return { source: path.basename(safeFile), events, ...(corruptLines > 0 ? { corruptLines, degraded: true } : {}) };
    } catch (err) {
      return { source: path.basename(safeFile), events: [], readError: String(err?.message || err), degraded: true };
    } finally {
      if (fd !== null) {
        try { closeSync(fd); } catch {}
      }
    }
  }
  return { source: 'none', events: [] };
}
