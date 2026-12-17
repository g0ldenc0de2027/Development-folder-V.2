import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, realpathSync, statSync } from 'node:fs';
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

function readArbiterSummaryFromDisk(dataRoot, arbiterDbPath = '') {
  const candidates = [];
  if (arbiterDbPath) candidates.push(arbiterDbPath);
  if (dataRoot) candidates.push(path.join(dataRoot, 'runtime.sqlite'));
  for (const dbFile of candidates) {
    if (!dbFile || !existsSync(dbFile)) continue;
    let db = null;
    try {
      db = new DatabaseSync(dbFile, { readOnly: true });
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

function resolveDesktopUiHtml(uiBundlePath = '') {
  const candidates = [];
  if (uiBundlePath) candidates.push(uiBundlePath);
  if (process.env.DF_DESKTOP_UI_BUNDLE) candidates.push(process.env.DF_DESKTOP_UI_BUNDLE);
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  candidates.push(path.resolve(selfDir, '../ui/app.html'));
  candidates.push(path.resolve(selfDir, '../../control-center/dist/app.html'));
  for (const cand of candidates) {
    if (cand && existsSync(cand)) {
      try {
        return readFileSync(cand, 'utf8');
      } catch {}
    }
  }
  return [
    '<!doctype html>',
    '<html lang="ru"><head><meta charset="utf-8"><title>DF Control Center Desktop</title></head>',
    '<body style="font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;padding:24px;">',
    '<h1>DF Control Center Desktop Shell</h1>',
    '<p id="status">Desktop bridge is online on 127.0.0.1. Connect Control Center UI bundle at control-center/dist/app.html.</p>',
    '</body></html>',
  ].join('');
}

const SEARCH_UNAVAILABLE = Object.freeze({
  ok: false, channel: 'kb:search', error: 'KB_SEARCH_NOT_IMPLEMENTED',
});

export function invokeBridgeChannel({ channel, payload, role = 'renderer', dataRoot = '', arbiterDbPath = '' } = {}) {
  if (role !== 'renderer' || !BRIDGE_CHANNELS.includes(channel)) {
    throw new Error('FORBIDDEN_BRIDGE_CHANNEL');
  }

  if (channel === 'kb:search') {
    if (!isRecord(payload) || Reflect.ownKeys(payload).length !== 1 ||
        !Object.hasOwn(payload, 'query') || typeof payload.query !== 'string' ||
        !payload.query.trim() || payload.query.length > 4096) {
      throw new Error('INVALID_BRIDGE_PAYLOAD');
    }
    return SEARCH_UNAVAILABLE;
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

  const results = {
    'cockpit:status': { status: 'ready' },
    'control:ping': { pong: true },
  };
  return { ok: true, channel, payload: results[channel] };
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
  arbiterDbPath = '', uiBundlePath = '',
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
      const html = resolveDesktopUiHtml(uiBundlePath);
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self' 'unsafe-inline'",
      });
      response.end(html);
      return;
    }

    if (request.method === 'GET' && pathname === '/api/health') {
      sendJson(response, 200, {
        ok: true, bridgeChannels: BRIDGE_CHANNELS, unavailableBridgeChannels: [SEARCH_UNAVAILABLE.channel],
        dataRootConfigured: true, dataRootName: path.basename(dataRoot), allowLan,
      });
      return;
    }

    if (request.method === 'POST' && pathname === '/api/bridge') {
      try {
        const body = await readBridgeRequest(request);
        if (!isRecord(body)) throw new Error('INVALID_BRIDGE_PAYLOAD');
        const { channel, payload } = body;
        const result = invokeBridgeChannel({ channel, payload, dataRoot, arbiterDbPath });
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
