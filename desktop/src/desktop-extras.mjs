import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));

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
  } catch {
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
