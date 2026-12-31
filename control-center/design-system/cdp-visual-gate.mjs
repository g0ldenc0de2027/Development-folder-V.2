/**
 * DF Design Studio v3.0 (Wave 2, T-571) — Zero-Dependency Local Chrome/Edge CDP Visual Gate v2
 * + Blind Cross-AI Finish Reviewer.
 * Uses Node >= 22 built-in `WebSocket` (no Playwright required) and strict loopback SSRF fencing.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  VIEWPORT_MATRIX_8,
  VIEWPORT_MATRIX_QUICK,
  aggregateVisualGateV2Report,
  buildBlindFinishReviewerPrompt,
  parseBlindReviewerVerdict,
  scoreDomGeometrySnapshot,
  validateLoopbackTargetUrl,
} from './visual-gate-v2-logic.mjs';
import { lintSource } from './validate.mjs';
import { runFleetPrompt } from '../src/core/fleet-prompt-runner.mjs';

const MAX_HTML_SNIPPET_BYTES = 2 * 1024 * 1024;
const CSP_META_RE = /<meta\s+http-equiv=["']Content-Security-Policy["'][^>]*>\s*/gi;
const SCRIPT_NO_NONCE_RE = /<script\b(?![^>]*\bnonce=)([^>]*)>/gi;

const BROWSER_CACHE_TTL_MS = 60_000;
let cachedBrowserInfo = null;
let cachedBrowserAt = 0;

function isSafeExecutable(filePath, existsFn = fs.existsSync) {
  try {
    if (!filePath || !existsFn(filePath)) return false;
    if (existsFn === fs.existsSync) {
      const st = fs.lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function discoverLocalCdpBrowser({ env = process.env, existsFn = fs.existsSync, useCache = true } = {}) {
  const isDefault = env === process.env && existsFn === fs.existsSync;
  if (useCache && isDefault && cachedBrowserInfo && (Date.now() - cachedBrowserAt) < BROWSER_CACHE_TTL_MS) {
    return cachedBrowserInfo;
  }
  const explicit = String(env?.CHROME_PATH || '').trim();
  const candidates = [];
  if (explicit) candidates.push({ name: 'custom-chrome', executablePath: explicit });
  if (process.platform === 'win32') {
    candidates.push(
      { name: 'google-chrome', executablePath: path.join(env?.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { name: 'google-chrome-x86', executablePath: path.join(env?.['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { name: 'microsoft-edge', executablePath: path.join(env?.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
      { name: 'microsoft-edge-x86', executablePath: path.join(env?.['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
    );
  } else {
    candidates.push(
      { name: 'google-chrome', executablePath: '/usr/bin/google-chrome' },
      { name: 'chromium', executablePath: '/usr/bin/chromium' },
      { name: 'chromium-browser', executablePath: '/usr/bin/chromium-browser' },
      { name: 'google-chrome-mac', executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { name: 'microsoft-edge-mac', executablePath: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
    );
  }
  let info = { found: false, name: 'none', executablePath: '' };
  for (const c of candidates) {
    if (isSafeExecutable(c.executablePath, existsFn)) {
      info = { found: true, name: c.name, executablePath: c.executablePath };
      break;
    }
  }
  if (isDefault) {
    cachedBrowserInfo = info;
    cachedBrowserAt = Date.now();
  }
  return info;
}

function startLoopbackHtmlServer(html, { allowScripts = false } = {}) {
  return new Promise((resolve, reject) => {
    const nonce = crypto.randomBytes(16).toString('base64');
    let served = String(html ?? '').replace(CSP_META_RE, '');
    if (allowScripts) {
      served = served.replace(SCRIPT_NO_NONCE_RE, `<script nonce="${nonce}"$1>`);
    }
    const body = Buffer.from(served, 'utf8');
    // Note: never combine a nonce with 'unsafe-inline' in style-src (CSP3 disables 'unsafe-inline').
    const csp = allowScripts
      ? `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none';`
      : `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none';`;
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      if (reqPath !== '/') {
        res.writeHead(404, { Connection: 'close' });
        res.end('not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': body.length,
        'Content-Security-Policy': csp,
        'Cache-Control': 'no-store',
        Connection: 'close',
      });
      res.end(body);
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}/`,
        close: () => new Promise((resClose) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(guard);
            resClose();
          };
          const guard = setTimeout(finish, 2000);
          guard.unref?.();
          server.close(finish);
          server.closeIdleConnections?.();
          server.closeAllConnections?.();
          server.unref?.();
        }),
      });
    });
  });
}

function createCdpClient(wsUrl, defaultTimeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    if (typeof globalThis.WebSocket !== 'function') {
      reject(new Error('NODE_WEBSOCKET_UNAVAILABLE'));
      return;
    }
    const ws = new globalThis.WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const openTimer = setTimeout(() => {
      try { ws.close(); } catch { /* ignore */ }
      reject(new Error('CDP_WS_OPEN_TIMEOUT'));
    }, defaultTimeoutMs);
    openTimer.unref?.();

    ws.addEventListener('open', () => {
      clearTimeout(openTimer);
      resolve({
        send(method, params = {}, sessionId = '', timeoutMs = defaultTimeoutMs) {
          const id = nextId++;
          const msg = sessionId ? { id, method, params, sessionId } : { id, method, params };
          return new Promise((res, rej) => {
            const t = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP_TIMEOUT:${method}`));
            }, timeoutMs);
            t.unref?.();
            pending.set(id, { res, rej, t });
            ws.send(JSON.stringify(msg));
          });
        },
        close() {
          for (const entry of pending.values()) {
            clearTimeout(entry.t);
            entry.rej(new Error('CDP_CLOSED'));
          }
          pending.clear();
          try { ws.close(); } catch { /* ignore */ }
        },
      });
    });

    ws.addEventListener('message', (ev) => {
      let data;
      try { data = JSON.parse(String(ev.data)); } catch { return; }
      if (!data?.id || !pending.has(data.id)) return;
      const entry = pending.get(data.id);
      pending.delete(data.id);
      clearTimeout(entry.t);
      if (data.error) entry.rej(new Error(`CDP_ERROR:${data.error.message || data.error.code}`));
      else entry.res(data.result);
    });

    ws.addEventListener('error', () => {
      clearTimeout(openTimer);
      reject(new Error('CDP_WS_ERROR'));
    });
  });
}

function launchHeadlessCdp(executablePath, userDataDir, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-extensions',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE ::1',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ];
    const child = spawn(executablePath, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error('CDP_BROWSER_START_TIMEOUT'));
    }, timeoutMs);

    child.stderr.on('data', (chunk) => {
      if (settled) return;
      stderr += String(chunk);
      const m = stderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/);
      if (m) {
        settled = true;
        clearTimeout(timer);
        resolve({ child, wsUrl: m[1] });
      }
    });
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`CDP_BROWSER_EXITED:${code}`));
    });
  });
}

const DOM_AUDIT_EXPR = `(() => {
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  const docEl = document.documentElement;
  const scrollWidth = Math.max(docEl.scrollWidth || 0, document.body?.scrollWidth || 0);
  const clientWidth = docEl.clientWidth || vw;
  const isMobile = vw <= 480;
  const minTap = isMobile ? 44 : 24;
  let smallTapTargetCount = 0;
  for (const el of document.querySelectorAll('button, a[href], input, select, [role="button"]')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.width < minTap || r.height < minTap) smallTapTargetCount += 1;
  }
  const h1 = document.querySelector('h1');
  const h1Rect = h1 ? h1.getBoundingClientRect() : null;
  const h1FontSizePx = h1 ? parseFloat(getComputedStyle(h1).fontSize || '0') : 0;
  const h1WordCount = h1 ? (h1.innerText || '').trim().split(/\\s+/).filter(Boolean).length : 0;
  const bodyFontSizePx = parseFloat(getComputedStyle(document.body || docEl).fontSize || '16') || 16;
  let heroMediaAreaPx = 0;
  let brokenImages = 0;
  for (const img of document.querySelectorAll('img')) {
    if (!img.complete || img.naturalWidth === 0) brokenImages += 1;
    const r = img.getBoundingClientRect();
    if (r.top < vh && r.bottom > 0) heroMediaAreaPx += Math.max(0, r.width) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
  }
  const primaryCtaCount = [...document.querySelectorAll('[data-primary-cta], .btn-primary, button[type="submit"]')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.top < vh;
  }).length;
  const firstFoldCardCount = [...document.querySelectorAll('.card, article, .kpi-card')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.top < vh;
  }).length;
  const fonts = new Set();
  for (const el of document.querySelectorAll('body, h1, h2, p, button')) {
    const ff = (getComputedStyle(el).fontFamily || '').split(',')[0].replace(/['"]/g, '').trim();
    if (ff) fonts.add(ff);
  }
  let blurBlobCount = 0;
  for (const el of document.querySelectorAll('div, span')) {
    const cs = getComputedStyle(el);
    if (cs.filter && /blur\\((?:[2-9]\\d|\\d{3,})px\\)/i.test(cs.filter)) blurBlobCount += 1;
  }
  const textSample = (document.body?.innerText || '').toLowerCase();
  const hasLoremOrPlaceholder = /lorem\\s+ipsum|dolor\\s+sit\\s+amet|todo:\\s*replace|\\bplaceholder\\b/.test(textSample);
  const docLang = (docEl.getAttribute('lang') || '').trim().toLowerCase();
  const docDir = (docEl.getAttribute('dir') || getComputedStyle(docEl).direction || 'ltr').trim().toLowerCase();
  const bodyCs = getComputedStyle(document.body || docEl);
  const rawLh = String(bodyCs.lineHeight || '').trim().toLowerCase();
  const rawFs = parseFloat(bodyCs.fontSize || '16') || 16;
  const bodyLineHeightRatio = (rawLh && rawLh !== 'normal' && Number.isFinite(parseFloat(rawLh)))
    ? Math.round((parseFloat(rawLh) / rawFs) * 100) / 100
    : 0;
  let unisolatedRtlBidiCount = 0;
  if (docDir === 'rtl') {
    const rtlNodes = document.querySelectorAll('p, span, td, li, h1, h2, h3');
    const maxScan = Math.min(rtlNodes.length, 200);
    for (let i = 0; i < maxScan; i += 1) {
      const node = rtlNodes[i];
      if (node.tagName === 'BDI' || node.closest('bdi')) continue;
      const ncs = getComputedStyle(node);
      if (ncs.unicodeBidi === 'isolate' || ncs.unicodeBidi === 'isolate-override') continue;
      let directText = '';
      for (const child of node.childNodes) {
        if (child.nodeType === 3) directText += child.nodeValue || '';
      }
      if (/[\\u0590-\\u08FF]/.test(directText) && /(?:https?:\\/\\/|[A-Za-z0-9._-]+@[A-Za-z0-9.-]+|[A-Za-z]{2,}|\\d{2,})/.test(directText)) {
        unisolatedRtlBidiCount += 1;
      }
    }
  }
  let hasForcedColorsRule = false;
  for (const sheet of document.styleSheets || []) {
    try {
      const rules = sheet.cssRules || [];
      for (let i = 0; i < rules.length; i += 1) {
        const r = rules[i];
        if (r && r.type === 4 && /forced-colors\\s*:/i.test(String(r.conditionText || r.media?.mediaText || ''))) {
          hasForcedColorsRule = true;
          break;
        }
      }
    } catch {
      // Cross-origin stylesheet cannot be inspected; skip safely.
    }
    if (hasForcedColorsRule) break;
  }
  return {
    scrollWidth,
    clientWidth,
    smallTapTargetCount,
    h1FontSizePx,
    h1WordCount,
    heroTopPx: h1Rect ? h1Rect.top : 0,
    bodyFontSizePx,
    heroMediaAreaPx,
    brokenImages,
    primaryCtaCount,
    firstFoldCardCount,
    fontFamilyCount: fonts.size,
    blurBlobCount,
    hasLoremOrPlaceholder,
    docLang,
    docDir,
    bodyLineHeightRatio,
    unisolatedRtlBidiCount,
    hasForcedColorsRule,
  };
})()`;

async function waitForDocumentReady(client, sessionId, maxWaitMs = 4000, waitForSelector = '') {
  const deadline = Date.now() + maxWaitMs;
  const selectorExpr = waitForSelector ? JSON.stringify(String(waitForSelector)) : '';
  while (Date.now() < deadline) {
    const expr = selectorExpr
      ? `({ readyState: document.readyState, contentType: document.contentType || '', bodyText: (document.body?.innerText || '').slice(0, 300), selectorReady: Boolean(document.querySelector(${selectorExpr})) })`
      : `({ readyState: document.readyState, contentType: document.contentType || '', bodyText: (document.body?.innerText || '').slice(0, 300), selectorReady: true })`;
    const rs = await client.send('Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: false,
    }, sessionId);
    const state = rs?.result?.value;
    if (state && /application\/json/i.test(String(state.contentType || '')) && /UNAUTHORIZED|SOURCE_LOCKED_OUT/i.test(String(state.bodyText || ''))) {
      throw new Error('CDP_TARGET_UNAUTHORIZED');
    }
    if (state?.readyState === 'complete' && state?.selectorReady) {
      return;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('CDP_DOCUMENT_READY_TIMEOUT');
}

async function probeRealKeyboardNavigation(client, sessionId) {
  let tabFocusCount = 0;
  let focusReached = false;
  let focusVisible = false;
  for (let i = 0; i < 3; i += 1) {
    await client.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Tab',
      code: 'Tab',
      windowsVirtualKeyCode: 9,
      nativeVirtualKeyCode: 9,
    }, sessionId);
    await client.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Tab',
      code: 'Tab',
      windowsVirtualKeyCode: 9,
      nativeVirtualKeyCode: 9,
    }, sessionId);
    const focusEval = await client.send('Runtime.evaluate', {
      expression: `(() => {
        const ae = document.activeElement;
        if (!ae || ae === document.body || ae === document.documentElement) {
          return { reached: false, visible: false };
        }
        const cs = getComputedStyle(ae);
        const hasOutline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth || '0') > 0;
        const hasShadow = Boolean(cs.boxShadow && cs.boxShadow !== 'none');
        return { reached: true, visible: Boolean(hasOutline || hasShadow) };
      })()`,
      returnByValue: true,
      awaitPromise: false,
    }, sessionId);
    const val = focusEval?.result?.value;
    if (val?.reached) {
      tabFocusCount += 1;
      focusReached = true;
      if (val.visible) focusVisible = true;
    }
  }
  await client.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  }, sessionId);
  await client.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  }, sessionId);
  return { tabFocusCount, focusReached, focusVisible, escapeKeyDispatched: true };
}

function killProcessTreeAndWait(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      try { child?.stderr?.destroy(); } catch { /* ignore */ }
      resolve();
      return;
    }
    let done = false;
    let fallbackTimer = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      try { child.stderr?.destroy(); } catch { /* ignore */ }
      resolve();
    };
    child.once('exit', finish);
    try {
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        killer.once('exit', () => {
          const t = setTimeout(finish, 120);
          t.unref?.();
        });
        killer.once('error', () => {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
          const t = setTimeout(finish, 150);
          t.unref?.();
        });
        killer.unref?.();
      } else {
        child.kill('SIGKILL');
      }
    } catch {
      finish();
    }
    fallbackTimer = setTimeout(finish, 2000);
    fallbackTimer.unref?.();
  });
}

async function defaultCdpExecutor({ targetUrl, viewports, browserPath, captureScreenshots, outDir, timeoutMs, authHeaders = null, waitForSelector = '' }) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-cdp-vg2-'));
  let child = null;
  let client = null;
  try {
    const launched = await launchHeadlessCdp(browserPath, userDataDir, Math.min(20000, timeoutMs));
    child = launched.child;
    client = await createCdpClient(launched.wsUrl, Math.min(15000, timeoutMs));
    const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
    await client.send('Page.enable', {}, sessionId);
    await client.send('Runtime.enable', {}, sessionId);
    if (authHeaders && typeof authHeaders === 'object' && Object.keys(authHeaders).length > 0) {
      await client.send('Network.enable', {}, sessionId);
      await client.send('Network.setExtraHTTPHeaders', { headers: authHeaders }, sessionId);
    }

    const snapshots = [];
    const screenshots = [];
    for (const vp of viewports) {
      await client.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.width <= 480,
      }, sessionId);
      const navRes = await client.send('Page.navigate', { url: targetUrl }, sessionId);
      if (navRes?.errorText) {
        throw new Error(`CDP_NAVIGATE_FAILED:${navRes.errorText}`);
      }
      await waitForDocumentReady(client, sessionId, Math.min(8000, timeoutMs), waitForSelector);
      const kbd = await probeRealKeyboardNavigation(client, sessionId);
      const evalRes = await client.send('Runtime.evaluate', {
        expression: DOM_AUDIT_EXPR,
        returnByValue: true,
        awaitPromise: false,
      }, sessionId);
      if (evalRes?.exceptionDetails) {
        throw new Error(`CDP_EVAL_FAILED:${evalRes.exceptionDetails.text || 'exception'}`);
      }
      snapshots.push({ viewport: vp, snapshot: { ...(evalRes?.result?.value || {}), ...kbd } });

      if (captureScreenshots && outDir && (vp.width === 390 || vp.width === 1440)) {
        fs.mkdirSync(outDir, { recursive: true });
        const fullShot = await client.send('Page.captureScreenshot', { format: 'png' }, sessionId);
        const fullBytes = Buffer.from(fullShot.data, 'base64');
        const fullFile = path.join(outDir, `vg2-${vp.width}.png`);
        fs.writeFileSync(fullFile, fullBytes);
        screenshots.push({ width: vp.width, scale: 1, path: fullFile, sha256: crypto.createHash('sha256').update(fullBytes).digest('hex') });
        if (vp.width === 1440) {
          const qtrShot = await client.send('Page.captureScreenshot', {
            format: 'png',
            clip: { x: 0, y: 0, width: vp.width, height: vp.height, scale: 0.25 },
          }, sessionId);
          const qtrBytes = Buffer.from(qtrShot.data, 'base64');
          const qtrFile = path.join(outDir, 'vg2-1440-quarter.png');
          fs.writeFileSync(qtrFile, qtrBytes);
          screenshots.push({ width: vp.width, scale: 0.25, path: qtrFile, sha256: crypto.createHash('sha256').update(qtrBytes).digest('hex') });
        }
      }
    }
    return { snapshots, screenshots };
  } finally {
    if (client) {
      try { client.close(); } catch { /* ignore */ }
    }
    await killProcessTreeAndWait(child);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
    } catch { /* best-effort cleanup after process exit */ }
  }
}

export async function runCdpVisualGate({
  html = '',
  url = '',
  matrixMode = 'quick',
  surfaceMode = 'persuade',
  modality = 'website',
  captureScreenshots = false,
  outDir = '',
  browserPath = '',
  cdpExecutor = null,
  timeoutMs = 30000,
  allowScripts = false,
  authHeaders = null,
  waitForSelector = '',
  tokenAudit = null,
} = {}) {
  const safeMatrix = matrixMode === 'full8' ? 'full8' : 'quick';
  const viewports = safeMatrix === 'full8' ? VIEWPORT_MATRIX_8 : VIEWPORT_MATRIX_QUICK;
  const hasHtml = typeof html === 'string' && html.trim().length > 0;
  const hasUrl = typeof url === 'string' && url.trim().length > 0;
  if (!hasHtml && !hasUrl) {
    return { ok: false, status: 'FAIL', error: 'TARGET_REQUIRED' };
  }
  if (hasHtml && Buffer.byteLength(html, 'utf8') > MAX_HTML_SNIPPET_BYTES) {
    return { ok: false, status: 'FAIL', error: 'HTML_SNIPPET_TOO_LARGE' };
  }
  let targetUrl = '';
  let targetKind = 'html';
  let targetLabel = 'inline-snippet';
  if (hasUrl) {
    const check = validateLoopbackTargetUrl(url);
    if (!check.ok) {
      return { ok: false, status: 'FAIL', error: check.error };
    }
    targetUrl = check.normalizedUrl;
    targetKind = 'url';
    targetLabel = targetUrl;
  }

  const browserInfo = browserPath
    ? { found: isSafeExecutable(browserPath), name: 'custom-chrome', executablePath: browserPath }
    : discoverLocalCdpBrowser();
  if (!cdpExecutor && !browserInfo.found) {
    return {
      ok: false,
      status: 'NOT_COVERED',
      reason: 'CDP_BROWSER_NOT_FOUND',
      browserInfo,
      matrixMode: safeMatrix,
    };
  }

  let server = null;
  try {
    if (hasHtml && !hasUrl) {
      server = await startLoopbackHtmlServer(html, { allowScripts });
      targetUrl = server.url;
    }
    const execFn = typeof cdpExecutor === 'function' ? cdpExecutor : defaultCdpExecutor;
    const raw = await execFn({
      targetUrl,
      viewports,
      browserPath: browserInfo.executablePath,
      captureScreenshots: Boolean(captureScreenshots),
      outDir,
      timeoutMs,
      authHeaders,
      waitForSelector,
    });
    let resolvedTokenAudit = tokenAudit && typeof tokenAudit === 'object' ? tokenAudit : { executed: false };
    if (!tokenAudit && hasHtml) {
      try {
        const lint = lintSource(html, targetLabel);
        const findings = Array.isArray(lint?.findings) ? lint.findings : [];
        const blockerCount = typeof lint?.blockerCount === 'number'
          ? lint.blockerCount
          : findings.filter((f) => f?.blocker === true || f?.severity === 'blocker' || f?.severity === 'error').length;
        resolvedTokenAudit = {
          executed: true,
          score: typeof lint?.score === 'number' ? lint.score : null,
          blockerCount,
          findingCount: findings.length,
        };
      } catch {
        resolvedTokenAudit = { executed: false };
      }
    }
    const widthReports = (raw?.snapshots || []).map(({ viewport, snapshot }) =>
      scoreDomGeometrySnapshot(snapshot, { viewport, surfaceMode }));
    return aggregateVisualGateV2Report({
      targetKind,
      targetLabel,
      matrixMode: safeMatrix,
      surfaceMode,
      modality,
      browserInfo: { found: browserInfo.found, name: browserInfo.name },
      widthReports,
      screenshots: raw?.screenshots || [],
      tokenAudit: resolvedTokenAudit,
    });
  } catch (err) {
    return {
      ok: false,
      status: 'FAIL',
      error: String(err?.message || err).slice(0, 200),
      browserInfo: { found: browserInfo.found, name: browserInfo.name },
    };
  } finally {
    if (server) {
      try { await server.close(); } catch { /* ignore */ }
    }
  }
}

export async function runBlindFinishReview({
  visualReport,
  providerId = 'workbuddy',
  role = 'finish-reviewer',
  surfaceMode = 'persuade',
  modality = 'website',
  cwd = '',
  pluginRoot = '',
  cliExecutor = null,
  timeoutMs = 45000,
} = {}) {
  if (!visualReport || typeof visualReport !== 'object') {
    return { ok: false, status: 'INVALID_INPUT', error: 'VISUAL_REPORT_REQUIRED' };
  }
  const hasMeasuredEvidence = Array.isArray(visualReport.widthReports) && visualReport.widthReports.length > 0;
  if (!hasMeasuredEvidence || visualReport.status === 'NOT_COVERED') {
    return { ok: false, status: 'INSUFFICIENT_EVIDENCE', error: 'MEASURED_CDP_EVIDENCE_REQUIRED' };
  }
  const safeRole = role === 'motion-reviewer' ? 'motion-reviewer' : 'finish-reviewer';
  const prompt = buildBlindFinishReviewerPrompt({
    report: visualReport,
    surfaceMode,
    modality,
    role: safeRole,
  });
  const reply = await runFleetPrompt({
    providerId,
    prompt,
    cwd: cwd || os.tmpdir(),
    pluginRoot,
    timeoutMs,
    cliExecutor,
  });
  if (!reply.ok) {
    return {
      ok: false,
      status: 'UNAVAILABLE',
      providerId: reply.providerId,
      modelId: reply.modelId,
      role: safeRole,
      latencyMs: reply.latencyMs,
      error: reply.error || reply.errorCode || 'REVIEWER_UNAVAILABLE',
    };
  }
  const parsed = parseBlindReviewerVerdict(reply.text);
  if (!parsed.ok) {
    return {
      ok: false,
      status: 'INVALID_VERDICT',
      providerId: reply.providerId,
      modelId: reply.modelId,
      role: safeRole,
      latencyMs: reply.latencyMs,
      error: parsed.error,
    };
  }
  return {
    ok: true,
    status: 'REVIEWED',
    providerId: reply.providerId,
    modelId: reply.modelId,
    role: safeRole,
    latencyMs: reply.latencyMs,
    verdict: parsed,
  };
}
