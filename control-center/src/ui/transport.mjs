import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { computeJitteredBackoffMs, createWidgetStateMachine } from '../core/widget-state-machine.mjs';

const ToggleAuxPaneSchema = z.object({ isError: z.boolean().optional() }).passthrough();

const INIT_TIMEOUT_MS = 10000;

function withInitTimeout(promise, ms = INIT_TIMEOUT_MS, label = 'init') {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`DF Control Center: ${label} timeout after ${Math.round(ms / 1000)}s`));
    }, ms);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Detects whether the UI bundle runs inside the standalone Desktop HTTP shell
 * or inside an IDE MCP App host (@modelcontextprotocol/ext-apps).
 */
export function detectRuntimeMode(doc = typeof document !== 'undefined' ? document : null) {
  if (globalThis.__DF_DESKTOP_RUNTIME__ === true) return 'desktop';
  const meta = doc?.querySelector?.('meta[name="df-desktop-runtime"]');
  if (meta?.getAttribute?.('content') === '1' || meta?.content === '1') return 'desktop';
  return 'ide';
}

function readDesktopCsrfMeta(doc = typeof document !== 'undefined' ? document : null) {
  const meta = doc?.querySelector?.('meta[name="df-desktop-csrf"]');
  return String(meta?.getAttribute?.('content') || meta?.content || '').trim();
}

function readAppTokenMeta(doc = typeof document !== 'undefined' ? document : null) {
  const meta = doc?.querySelector?.('meta[name="df-app-token"]');
  return String(meta?.getAttribute?.('content') || meta?.content || '').trim();
}

/**
 * Returns true only for http:// or https:// external URLs.
 */
export function isSafeExternalHttpUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Desktop HTTP transport using same-origin HttpOnly session cookie + X-DF-CSRF header.
 * Keeps strict server-side authorization intact without weakening Desktop auth.
 */
export function createDesktopHttpTransport({ baseUrl = '', fetchImpl = globalThis.fetch } = {}) {
  const normalizedBase = String(baseUrl || '').replace(/\/+$/, '');
  let connected = false;
  let csrfToken = readDesktopCsrfMeta();
  let hostContext = {};
  const connMachine = createWidgetStateMachine();
  const listeners = { input: [], result: [], theme: [], coordinatorMessage: [] };

  const requestJson = async (urlPath, options = {}) => {
    const signal = options.signal || (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(20_000)
      : undefined);
    const res = await fetchImpl(`${normalizedBase}${urlPath}`, {
      credentials: 'same-origin',
      ...options,
      ...(signal ? { signal } : {}),
      headers: {
        ...(csrfToken ? { 'X-DF-CSRF': csrfToken } : {}),
        ...(options.headers || {}),
      },
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { error: `INVALID_JSON_RESPONSE:${res.status}` };
      }
    }
    if (!res.ok || data?.isError) {
      const msg = data?.error || data?.structuredContent?.error || data?.content?.[0]?.text || `HTTP_${res.status}`;
      throw new Error(msg);
    }
    return data;
  };

  return {
    mode: 'desktop',
    async init() {
      if (connected) return this.getHostInfo();
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let timedOut = false;
      const timer = controller ? setTimeout(() => { timedOut = true; controller.abort(); }, INIT_TIMEOUT_MS) : null;
      const req = connMachine.beginRefresh();
      try {
        const health = await withInitTimeout(
          requestJson('/api/health', { method: 'GET', ...(controller ? { signal: controller.signal } : {}) }),
          INIT_TIMEOUT_MS,
          'desktop init',
        );
        hostContext = { health };
        connected = true;
        connMachine.resolveSuccess(req.requestId, { data: health, nowIso: new Date().toISOString() });
        return this.getHostInfo();
      } catch (err) {
        connMachine.resolveFailure(req.requestId, {
          code: timedOut ? 'INIT_TIMEOUT' : 'INIT_FAILED',
          retryable: true,
          offline: true,
          nowIso: new Date().toISOString(),
        });
        if (timedOut) throw new Error('desktop init timed out');
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },

    getConnectionState() {
      return connMachine.getSnapshot();
    },

    nextReconnectDelayMs(seedUnit = 0.5) {
      return computeJitteredBackoffMs(connMachine.getSnapshot().reconnectAttempt, { seedUnit });
    },

    getHostInfo() {
      return {
        hostMode: 'desktop',
        capabilities: { openLinks: true, message: true, openWorkspaceFile: true, desktopBridge: true },
        context: hostContext,
      };
    },

    onCoordinatorMessage(cb) {
      if (typeof cb === 'function') listeners.coordinatorMessage.push(cb);
    },

    onToolInput(cb) {
      listeners.input.push(cb);
    },

    onToolResult(cb) {
      listeners.result.push(cb);
    },

    onThemeChange(cb) {
      listeners.theme.push(cb);
    },

    async callTool(name, args = {}) {
      const data = await requestJson('/api/ui/tool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, arguments: args && typeof args === 'object' ? args : {} }),
      });
      const sc = data?.structuredContent ?? data ?? null;
      if (name === 'app_get_dashboard' && typeof sc?.sessionToken === 'string' && sc.sessionToken) {
        csrfToken = sc.sessionToken;
      }
      for (const cb of listeners.result) cb(data);
      return sc;
    },

    async callBridge(channel, payload) {
      return requestJson('/api/bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload === undefined ? { channel } : { channel, payload }),
      });
    },

    async openExternalLink(url) {
      if (!isSafeExternalHttpUrl(url)) return false;
      try {
        const parsed = new URL(String(url));
        if (typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(parsed.href, '_blank', 'noopener,noreferrer');
          return true;
        }
      } catch {}
      return false;
    },

    async openWorkspaceFile(filePath) {
      if (!filePath) return false;
      try {
        const res = await requestJson('/api/desktop/open-file', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: String(filePath) }),
        });
        return Boolean(res?.ok);
      } catch {
        return false;
      }
    },

    async sendCoordinatorMessage(text) {
      const message = String(text || '').trim();
      if (!message || listeners.coordinatorMessage.length === 0) return false;
      for (const cb of listeners.coordinatorMessage) cb(message);
      return true;
    },
  };
}

/**
 * IDE MCP App transport backed by @modelcontextprotocol/ext-apps.
 */
export function createIdeExtAppsTransport(injectedApp = null, options = {}) {
  const app = injectedApp || new App({ name: 'DF Control Center', version: '1.0.0' }, {});
  let connected = false;
  // Option A (Z2-001): never harvest sessionToken from app_get_dashboard over MCP.
  // Accept out-of-band token only from explicit options, hostContext, or df-app-token meta tag.
  let sessionToken = String(options?.appSessionToken || readAppTokenMeta() || '').trim();
  const listeners = {
    input: [],
    result: [],
    theme: [],
  };

  app.ontoolinput = ({ arguments: args }) => {
    for (const cb of listeners.input) cb(args);
  };

  app.ontoolresult = (result) => {
    for (const cb of listeners.result) cb(result);
  };

  app.onhostcontextchanged = (ctx) => {
    if (typeof ctx?.appSessionToken === 'string' && ctx.appSessionToken.trim()) {
      sessionToken = ctx.appSessionToken.trim();
    }
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    for (const cb of listeners.theme) cb(ctx);
  };

  return {
    mode: 'ide',
    async init() {
      if (connected) return this.getHostInfo();
      await withInitTimeout(app.connect(), INIT_TIMEOUT_MS, 'IDE host connect');
      connected = true;
      const ctx = app.getHostContext();
      if (typeof ctx?.appSessionToken === 'string' && ctx.appSessionToken.trim()) {
        sessionToken = ctx.appSessionToken.trim();
      }
      if (ctx?.theme) applyDocumentTheme(ctx.theme);
      if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      return this.getHostInfo();
    },

    getHostInfo() {
      return {
        hostMode: 'ide',
        capabilities: app.getHostCapabilities() || {},
        context: app.getHostContext() || {},
      };
    },

    onToolInput(cb) {
      listeners.input.push(cb);
    },

    onToolResult(cb) {
      listeners.result.push(cb);
    },

    onThemeChange(cb) {
      listeners.theme.push(cb);
    },

    async callTool(name, args = {}) {
      const payloadArgs = { ...(args && typeof args === 'object' ? args : {}) };
      if (sessionToken && !Object.prototype.hasOwnProperty.call(payloadArgs, '_appToken')) {
        payloadArgs._appToken = sessionToken;
      }
      const res = await app.callServerTool({ name, arguments: payloadArgs });
      if (res?.isError) {
        const msg = res?.structuredContent?.error || res?.content?.[0]?.text || `Tool ${name} failed`;
        throw new Error(msg);
      }
      return res?.structuredContent ?? null;
    },

    async openExternalLink(url) {
      if (!isSafeExternalHttpUrl(url)) return false;
      const caps = app.getHostCapabilities() || {};
      if (!caps.openLinks) return false;
      await app.openLink({ url: new URL(String(url)).href });
      return true;
    },

    async openWorkspaceFile(filePath) {
      if (!filePath) return false;
      const normalized = filePath.replace(/\\/g, '/');
      const uri = normalized.startsWith('file://')
        ? normalized
        : `file:///${normalized.replace(/^\/+/, '')}`;
      try {
        const res = await app.request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri },
          },
          ToggleAuxPaneSchema,
        );
        return !res?.isError;
      } catch {
        return false;
      }
    },

    async sendCoordinatorMessage(text) {
      const caps = app.getHostCapabilities() || {};
      if (!caps.message) return false;
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text }],
      });
      return true;
    },
  };
}

/**
 * Transport factory selecting the explicit Desktop HTTP adapter when running
 * inside the standalone Desktop shell, or the IDE ext-apps adapter otherwise.
 */
export function createAntigravityTransport(options = {}) {
  return detectRuntimeMode() === 'desktop'
    ? createDesktopHttpTransport(options)
    : createIdeExtAppsTransport(null, options);
}

/**
 * Browser-safe epoch + BigInt revision transport cursor (zero node:* imports).
 * Tracks dual outage timestamps (`since` / `graceFrom`), validates complete frames before
 * mutating state, clears outage on explicit recovery, and invalidates probes on lifecycle
 * transitions so stale or out-of-order replies are rejected after reconnect/resync (DF-UI-25, AP-102).
 */
export function createEpochTransportCursor(initialNowMs = 0) {
  const initTs = Number.isFinite(Number(initialNowMs)) ? Number(initialNowMs) : 0;
  let epoch = '';
  let revision = -1n;
  let mode = 'disconnected';
  let outage = { since: initTs, graceFrom: initTs };
  let lastProbeSeq = 0;
  let pendingProbeSeq = null;

  const parseRevision = (raw) => {
    if (typeof raw === 'string') {
      if (!/^\d{1,39}$/.test(raw)) return null;
      return BigInt(raw);
    }
    if (typeof raw === 'number') {
      if (!Number.isSafeInteger(raw) || raw < 0) return null;
      return BigInt(raw);
    }
    if (typeof raw === 'bigint') return raw >= 0n ? raw : null;
    return null;
  };
  const copyOutage = () => (outage ? { since: outage.since, graceFrom: outage.graceFrom } : null);
  const currentRev = () => (revision < 0n ? null : revision.toString());
  const invalidateProbes = () => { pendingProbeSeq = null; };

  return {
    applyServerFrame({ type = 'ready', epoch: nextEpoch = '', revision: nextRevision = undefined, nowMs = initTs } = {}) {
      const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : initTs;
      const frameEpoch = typeof nextEpoch === 'string'
        ? nextEpoch
        : (typeof nextEpoch === 'number' && Number.isSafeInteger(nextEpoch) && nextEpoch >= 0 ? String(nextEpoch) : '');
      if (!frameEpoch) {
        return { accepted: false, action: 'ignored_invalid_epoch', mode, epoch, revision: currentRev(), outage: copyOutage() };
      }

      if (type === 'resync') {
        epoch = frameEpoch;
        revision = -1n;
        mode = 'resync';
        invalidateProbes();
        if (outage) {
          outage = { since: outage.since, graceFrom: ts };
        }
        return { accepted: true, action: 'resync_required', mode, epoch, revision: currentRev(), outage: copyOutage() };
      }

      if (type === 'ready') {
        let parsedRev = null;
        if (nextRevision !== undefined) {
          parsedRev = parseRevision(nextRevision);
          if (parsedRev === null) {
            return { accepted: false, action: 'ignored_invalid_revision', mode, epoch, revision: currentRev(), outage: copyOutage() };
          }
        }
        const epochChanged = frameEpoch !== epoch;
        if (!epochChanged && parsedRev !== null && parsedRev <= revision) {
          return { accepted: false, action: 'ignored_stale', mode, epoch, revision: currentRev(), outage: copyOutage() };
        }
        if (epochChanged) {
          epoch = frameEpoch;
          revision = -1n;
          invalidateProbes();
        }
        if (parsedRev !== null) {
          revision = parsedRev;
        }
        mode = 'ready';
        if (outage) {
          outage = { since: outage.since, graceFrom: ts };
        }
        return {
          accepted: true,
          action: epochChanged ? 'epoch_reset' : 'ready',
          mode,
          epoch,
          revision: currentRev(),
          outage: copyOutage(),
        };
      }
      return { accepted: false, action: 'ignored', mode, epoch, revision: currentRev(), outage: copyOutage() };
    },
    markDisconnected(nowMs = initTs) {
      const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : initTs;
      mode = 'disconnected';
      outage = outage ?? { since: ts, graceFrom: ts };
      invalidateProbes();
      return { mode, outage: copyOutage() };
    },
    markReconnected(nowMs = initTs, { clearOutage = false } = {}) {
      const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : initTs;
      mode = 'ready';
      invalidateProbes();
      outage = clearOutage ? null : (outage ? { since: outage.since, graceFrom: ts } : null);
      return { mode, outage: copyOutage() };
    },
    nextProbeSeq() {
      lastProbeSeq += 1;
      pendingProbeSeq = lastProbeSeq;
      return lastProbeSeq;
    },
    shouldAcceptProbeReply(seq) {
      return Number.isInteger(seq) && seq > 0 && pendingProbeSeq !== null && seq === pendingProbeSeq;
    },
    getState() {
      return {
        epoch,
        revision: currentRev(),
        mode,
        outage: copyOutage(),
        lastProbeSeq,
        pendingProbeSeq,
      };
    },
  };
}
