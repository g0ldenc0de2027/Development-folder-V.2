import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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

export function invokeBridgeChannel({ channel, payload, role = 'renderer' } = {}) {
  if (role !== 'renderer' || !BRIDGE_CHANNELS.includes(channel)) {
    throw new Error('FORBIDDEN_BRIDGE_CHANNEL');
  }

  if (channel === 'kb:search') {
    if (!isRecord(payload) || Reflect.ownKeys(payload).length !== 1 ||
        !Object.hasOwn(payload, 'query') || typeof payload.query !== 'string' ||
        !payload.query.trim() || payload.query.length > 4096) {
      throw new Error('INVALID_BRIDGE_PAYLOAD');
    }
    return { ok: true, channel, payload: { query: payload.query, results: [] } };
  }

  if (payload !== undefined && (!isRecord(payload) || Reflect.ownKeys(payload).length)) {
    throw new Error('INVALID_BRIDGE_PAYLOAD');
  }

  const results = {
    'cockpit:status': { status: 'ready' },
    'arbiter:summary': { status: 'unavailable' },
    'telemetry:read': { events: [] },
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
} = {}) {
  dataRoot = assertSafeNtfsDataRoot(dataRoot);
  allowLan = allowLan === true;
  host = allowLan ? host : '127.0.0.1';
  if (typeof host !== 'string' || !host.trim()) throw new Error('INVALID_HOST');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('INVALID_PORT');
  if (typeof launchToken !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(launchToken)) {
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
    const source = request.socket.remoteAddress;
    let entry = failures.get(source);
    if (entry?.expiresAt <= now) {
      failures.delete(source);
      entry = undefined;
    }

    const bearer = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? '');
    const matches = timingSafeEqual(expectedHash, hash(bearer?.[1] ?? ''));
    if (bearer && matches) {
      failures.delete(source);
      return 200;
    }
    if (entry?.count >= maxAuthFailures) return 429;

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

    if (request.method === 'GET' && pathname === '/api/health') {
      sendJson(response, 200, { ok: true, bridgeChannels: BRIDGE_CHANNELS, dataRootConfigured: true, dataRootName: path.basename(dataRoot), allowLan });
      return;
    }

    if (request.method === 'POST' && pathname === '/api/bridge') {
      try {
        const body = await readBridgeRequest(request);
        if (!isRecord(body)) throw new Error('INVALID_BRIDGE_PAYLOAD');
        const { channel, payload } = body;
        sendJson(response, 200, invokeBridgeChannel({ channel, payload }));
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
