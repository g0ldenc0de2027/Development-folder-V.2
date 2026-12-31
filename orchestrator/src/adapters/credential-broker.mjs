import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { ArbiterError } from '../ledger/db.mjs';

// AP-004 / DF-SEC-01: always redact full multiline AND JSON-escaped PEM private keys, never header-only.
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\r\n]|\\r\\n|\\n|\\r)[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{0,8192}$/gm,
];

function shannonEntropy(str) {
  if (!str || str.length < 24) return 0;
  const freq = new Map();
  for (const ch of str) freq.set(ch, (freq.get(ch) || 0) + 1);
  let ent = 0;
  for (const c of freq.values()) {
    const p = c / str.length;
    ent -= p * Math.log2(p);
  }
  return ent;
}

const VALID_DATA_CLASSES = Object.freeze(['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'NDA', 'SECRET_LOCAL_ONLY']);
const SENSITIVE_ENV_KEY_RE = /(?:KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL|AUTH|PAT|DSN|URI|SALT|COOKIE|SESSION|PRIVATE|CERT)$/i;

/**
 * Checks if an IPv4 or IPv6 address falls inside private/loopback/link-local SSRF ranges.
 */
export function isRestrictedIpAddress(ipRaw) {
  let ip = String(ipRaw || '').trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  if (ip.includes(':')) {
    const clean = ip.split('%')[0];
    let working = clean;
    const lastColon = working.lastIndexOf(':');
    const tail = working.slice(lastColon + 1);
    if (tail.includes('.') && net.isIPv4(tail)) {
      const [a, b, c, d] = tail.split('.').map(Number);
      working = `${working.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    }
    const halves = working.split('::');
    if (halves.length > 2) return true;
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (halves.length === 1 && left.length !== 8) return true;
    if (halves.length === 2 && missing < 0) return true;
    const groups = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
    if (groups.length !== 8) return true;
    let addr = 0n;
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return true;
      addr = (addr << 16n) | BigInt(Number.parseInt(g, 16));
    }
    if (addr === 0n || addr === 1n) return true;
    if ((addr >> 32n) === 0xffffn) {
      const v4 = Number(addr & 0xffffffffn);
      ip = `${(v4 >>> 24) & 255}.${(v4 >>> 16) & 255}.${(v4 >>> 8) & 255}.${v4 & 255}`;
    } else {
      if ((addr >> 96n) === 0x0064ff9bn) return true; // NAT64 64:ff9b::/96
      if ((addr >> 80n) === 0x0064ff9b0001n) return true; // NAT64 local-use
      if ((addr >> 112n) === 0x2002n) return true; // 6to4
      if ((addr >> 121n) === 0x7en) return true; // fc00::/7 ULA
      if ((addr >> 118n) === 0x3fan) return true; // fe80::/10 link-local
      if ((addr >> 120n) === 0xffn) return true; // ff00::/8 multicast
      if ((addr >> 64n) === 0x0100000000000000n) return true; // 100::/64 discard
      if ((addr >> 96n) === 0x20010db8n) return true; // 2001:db8::/32 documentation
      return false;
    }
  }
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  return true;
}

/**
 * Host-side Credential Broker, Secret Redactor (`<secret-hidden>`), DLP scanner, ToS/ZDR Firewall,
 * and DNS-pinned anti-SSRF Egress Proxy. Zero real keys ever enter child environments.
 */
export class CredentialBroker {
  constructor({ allowedDomains = [], lookupFn = null } = {}) {
    this.allowedDomains = new Set((allowedDomains || []).map((d) => String(d).toLowerCase()));
    this.lookupFn = lookupFn || ((hostname) => dns.lookup(hostname, { all: true }));
    this.secrets = new Map(); // envName -> { value, targetDomain, zdrCompliant, zeroTrainingOnly }
    this.leases = new Map(); // placeholder -> { envName, runId, expiresAtMs }
    this.server = null;
    this.listenPort = null;
    this.proxyAuthToken = crypto.randomBytes(32).toString('hex');
    this.domainZdrMap = new Map(); // hostname -> boolean
    this._startPromise = null;
    this._stopPromise = null;
    if (arguments[0]?.domainZdrMap && typeof arguments[0].domainZdrMap === 'object') {
      for (const [h, ok] of Object.entries(arguments[0].domainZdrMap)) {
        this.domainZdrMap.set(String(h).toLowerCase(), Boolean(ok));
      }
    }
  }

  getProxyAuthToken() {
    return this.proxyAuthToken;
  }

  setDomainZdr(hostname, zdrCompliant) {
    if (!hostname) return;
    this.domainZdrMap.set(String(hostname).toLowerCase(), Boolean(zdrCompliant));
  }

  revokeLease(placeholder) {
    return this.leases.delete(String(placeholder || ''));
  }

  revokeRunLeases(runId) {
    const target = String(runId || '');
    let removed = 0;
    for (const [k, v] of this.leases.entries()) {
      if (v.runId === target) {
        this.leases.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  sweepExpiredLeases(nowMs = Date.now()) {
    let removed = 0;
    for (const [k, v] of this.leases.entries()) {
      if (!Number.isFinite(v.expiresAtMs) || v.expiresAtMs <= nowMs) {
        this.leases.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  registerSecret({ envName, secretValue, targetDomain, zdrCompliant = false, zeroTrainingOnly = false } = {}) {
    if (!envName || !secretValue || !targetDomain) {
      throw new ArbiterError('ERR_INVALID_SECRET_REGISTRATION', 400, 'envName, secretValue, and targetDomain are required.');
    }
    this.secrets.set(envName, {
      value: String(secretValue),
      targetDomain: String(targetDomain).toLowerCase(),
      zdrCompliant: Boolean(zdrCompliant),
      zeroTrainingOnly: Boolean(zeroTrainingOnly),
    });
  }

  /**
   * Builds a scrubbed child environment containing ONLY ephemeral `__DF_LEASE_<id>__` placeholders.
   * Zero raw secrets exist anywhere in returned env.
   */
  issueChildLeaseEnv(baseEnv = {}, { runId = 'default', ttlMs = 300000 } = {}) {
    this.sweepExpiredLeases();
    const scrubbed = {};
    for (const [k, v] of Object.entries(baseEnv || {})) {
      if (SENSITIVE_ENV_KEY_RE.test(k)) continue;
      scrubbed[k] = v;
    }
    const expiresAtMs = Date.now() + Math.max(1, Number(ttlMs) || 300000);
    for (const [envName] of this.secrets.entries()) {
      const leaseId = crypto.randomBytes(8).toString('hex');
      const placeholder = `__DF_LEASE_${leaseId}__`;
      this.leases.set(placeholder, { envName, runId: String(runId || 'default'), expiresAtMs });
      scrubbed[envName] = placeholder;
    }
    return scrubbed;
  }

  /**
   * Replaces any registered secret or known token pattern with `<secret-hidden>` before logging/delegating.
   */
  redactSecrets(text = '') {
    let out = String(text ?? '');
    for (const { value } of this.secrets.values()) {
      if (value) {
        out = out.split(value).join('<secret-hidden>');
      }
    }
    for (const re of SECRET_PATTERNS) {
      out = out.replace(re, '<secret-hidden>');
    }
    return out;
  }

  /**
   * Fail-closed outbound DLP check catching canary secrets (raw, URL-decoded, base64) and high-entropy blobs.
   */
  scanOutboundDlp(payloadText = '', { allowLeasePlaceholder = true } = {}) {
    const text = String(payloadText || '');
    let decodedText = text;
    try {
      decodedText = decodeURIComponent(text);
    } catch {
      decodedText = text;
    }
    const surfaces = decodedText === text ? [text] : [text, decodedText];
    for (const [envName, meta] of this.secrets.entries()) {
      if (!meta.value) continue;
      const b64 = meta.value.length >= 6 ? Buffer.from(meta.value, 'utf8').toString('base64') : '';
      for (const s of surfaces) {
        if (s.includes(meta.value) || (b64 && s.includes(b64))) {
          throw new ArbiterError('ERR_DLP_RAW_SECRET_LEAK', 403, `Blocked outbound secret leak for "${envName}".`);
        }
      }
    }
    for (const s of surfaces) {
      for (const re of SECRET_PATTERNS) {
        re.lastIndex = 0;
        if (re.test(s)) {
          throw new ArbiterError('ERR_DLP_PATTERN_BLOCKED', 403, 'Blocked outbound secret pattern detected by DLP.');
        }
      }
    }
    // Check long opaque high-entropy tokens across all decoded surfaces
    for (const s of surfaces) {
      const cleaned = allowLeasePlaceholder ? s.replace(/__DF_LEASE_[a-f0-9]+__/g, '') : s;
      const tokens = cleaned.match(/[A-Za-z0-9_=-]{36,}/g) || [];
      for (const tok of tokens) {
        if (shannonEntropy(tok) >= 4.2) {
          throw new ArbiterError('ERR_DLP_HIGH_ENTROPY_BLOCKED', 403, 'Blocked suspicious high-entropy outbound payload.');
        }
      }
    }
    return { clean: true };
  }

  /**
   * Enforces strict `no-training != ZDR` policy and rejects consumer OAuth proxy headers/modes.
   */
  assertEgressCompliance({ dataClass = 'INTERNAL', channel = 'API', zdrCompliant = false, consumerOauthProxy = false } = {}) {
    if (consumerOauthProxy) {
      throw new ArbiterError('ERR_CONSUMER_OAUTH_PROXY_FORBIDDEN', 403, 'Consumer OAuth proxying is forbidden by ToS policy.');
    }
    const normClass = VALID_DATA_CLASSES.includes(dataClass) ? dataClass : 'SECRET_LOCAL_ONLY';
    if (normClass === 'SECRET_LOCAL_ONLY' && channel !== 'LOCAL') {
      throw new ArbiterError('ERR_SECRET_LOCAL_ONLY_VIOLATION', 403, 'SECRET_LOCAL_ONLY data may never leave local model runtimes.');
    }
    if ((normClass === 'NDA' || normClass === 'CONFIDENTIAL') && channel !== 'LOCAL') {
      if (channel !== 'API' || !zdrCompliant) {
        throw new ArbiterError(
          'ERR_ZDR_REQUIRED_FAIL_CLOSED',
          403,
          `${normClass} requires a ZDR-compliant API or LOCAL model (no-training != ZDR); refusing fallback.`
        );
      }
    }
  }

  /**
   * Validates destination URL via HTTPS + allowlist + DNS pinning (blocking RFC1918 / loopback / ULA / link-local SSRF).
   */
  async assertSafeEgressTarget(targetUrl, { channel = 'API' } = {}) {
    let urlObj;
    try {
      urlObj = new URL(targetUrl);
    } catch {
      throw new ArbiterError('ERR_INVALID_EGRESS_URL', 400, `Invalid egress URL "${targetUrl}".`);
    }
    if (urlObj.username || urlObj.password) {
      throw new ArbiterError('ERR_SSRF_CREDENTIALS_IN_URL', 403, 'Credentials in egress URL are forbidden.');
    }
    if (channel === 'LOCAL') {
      const host = urlObj.hostname.toLowerCase();
      if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '[::1]') {
        throw new ArbiterError('ERR_LOCAL_CHANNEL_NON_LOOPBACK', 403, 'LOCAL channel may target loopback runtimes only.');
      }
      return { hostname: host, pinnedIps: [host === '::1' || host === '[::1]' ? '::1' : '127.0.0.1'] };
    }
    if (urlObj.protocol !== 'https:') {
      throw new ArbiterError('ERR_SSRF_HTTPS_REQUIRED', 403, 'Egress requests must use HTTPS.');
    }
    const hostname = urlObj.hostname.toLowerCase();
    if (!this.allowedDomains.has(hostname)) {
      throw new ArbiterError('ERR_SSRF_DOMAIN_BLOCKED', 403, `Domain "${hostname}" is not in allowedDomains.`, { hostname });
    }
    if (net.isIP(hostname) && isRestrictedIpAddress(hostname)) {
      throw new ArbiterError('ERR_SSRF_PRIVATE_IP_BLOCKED', 403, `Restricted IP literal "${hostname}" blocked.`, { hostname });
    }
    const records = await this.lookupFn(hostname);
    const list = Array.isArray(records) ? records : [records];
    if (list.length === 0) {
      throw new ArbiterError('ERR_DNS_RESOLUTION_EMPTY', 403, `DNS returned no records for "${hostname}".`);
    }
    for (const rec of list) {
      const addr = typeof rec === 'string' ? rec : rec?.address;
      if (!addr || isRestrictedIpAddress(addr)) {
        throw new ArbiterError('ERR_SSRF_DNS_PINNED_PRIVATE_IP', 403, `DNS resolved "${hostname}" to restricted IP "${addr}".`, { hostname, addr });
      }
    }
    return { hostname, pinnedIps: list.map((r) => (typeof r === 'string' ? r : r.address)) };
  }

  /**
   * Handles a brokered egress request: checks SSRF/DNS, DLP, ZDR compliance, and swaps `__DF_LEASE_*__` -> real secret.
   */
  async evaluateAndPrepareEgress({
    targetUrl,
    headers = {},
    body = '',
    leaseHeader = '',
    runId = null,
    dataClass = 'INTERNAL',
    channel = 'API',
    consumerOauthProxy = false,
  } = {}) {
    this.scanOutboundDlp(`${String(targetUrl || '')}\n${JSON.stringify(headers || {})}\n${String(body || '')}`);
    const egressTarget = await this.assertSafeEgressTarget(targetUrl, { channel });
    const leaseMeta = leaseHeader ? this.leases.get(leaseHeader) : null;
    if (leaseHeader) {
      if (!leaseMeta || leaseMeta.expiresAtMs <= Date.now()) {
        throw new ArbiterError('ERR_LEASE_EXPIRED_OR_INVALID', 403, 'Lease token is expired or unrecognized.');
      }
      if (!runId || (leaseMeta.runId && leaseMeta.runId !== String(runId))) {
        throw new ArbiterError('ERR_LEASE_RUN_MISMATCH', 403, 'Lease token requires a matching runId.');
      }
    }
    const secretMeta = leaseMeta ? this.secrets.get(leaseMeta.envName) : null;
    if (leaseHeader && (!secretMeta || secretMeta.targetDomain !== egressTarget.hostname)) {
      throw new ArbiterError('ERR_LEASE_DOMAIN_MISMATCH', 403, 'Lease token rejected for non-matching target domain.');
    }
    const domainZdr = this.domainZdrMap.has(egressTarget.hostname)
      ? this.domainZdrMap.get(egressTarget.hostname)
      : Boolean(secretMeta?.zdrCompliant);
    this.assertEgressCompliance({
      dataClass,
      channel,
      zdrCompliant: domainZdr,
      consumerOauthProxy: Boolean(consumerOauthProxy || headers?.['x-df-oauth-proxy']),
    });
    return {
      allowed: true,
      pinnedIps: egressTarget.pinnedIps,
      injectedAuthHeader: secretMeta ? `Bearer ${secretMeta.value}` : '',
    };
  }

  /**
   * Optional localhost HTTP proxy wrapper for end-to-end tests returning HTTP 403 on blocked DLP/SSRF/ZDR.
   */
  async startEgressProxy({ forwardUpstream = false, upstreamFetch = null, timeoutMs = 15000, requireProxyAuth = true, listenFn = null } = {}) {
    if (this._stopPromise) await this._stopPromise.catch(() => {});
    if (this.server && this.listenPort) return this.listenPort;
    if (this._startPromise) return this._startPromise;

    const effectiveTimeoutMs = Math.max(1, Number(timeoutMs) || 15000);
    const hopByHop = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'authorization']);
    const maxBytes = 5 * 1024 * 1024;
    const expectedAuthBuf = Buffer.from(this.proxyAuthToken, 'utf8');

    const startRun = (async () => {
      const server = http.createServer(async (req, res) => {
        if (requireProxyAuth) {
          const supplied = String(req.headers['x-df-proxy-auth'] || '');
          const suppliedBuf = Buffer.from(supplied, 'utf8');
          if (suppliedBuf.length !== expectedAuthBuf.length || !crypto.timingSafeEqual(suppliedBuf, expectedAuthBuf)) {
            res.writeHead(401, { 'content-type': 'application/json', connection: 'close' });
            res.end(JSON.stringify({ ok: false, code: 'ERR_PROXY_AUTH_REQUIRED', message: 'Missing or invalid x-df-proxy-auth token.' }));
            return;
          }
        }
        const chunks = [];
        let bytes = 0;
        try {
          for await (const ch of req.iterator({ destroyOnReturn: false })) {
            bytes += ch.length;
            if (bytes > maxBytes) {
              res.writeHead(413, { 'content-type': 'application/json', connection: 'close' });
              res.end(JSON.stringify({ ok: false, code: 'ERR_PAYLOAD_TOO_LARGE' }), () => req.destroy());
              return;
            }
            chunks.push(ch);
          }
        } catch {
          res.destroy();
          return;
        }
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const targetUrl = String(req.headers['x-df-target-url'] || '');
        const deadlineAt = Date.now() + effectiveTimeoutMs;
        try {
          const prepared = await this.evaluateAndPrepareEgress({
            targetUrl,
            headers: req.headers,
            body: rawBody,
            leaseHeader: String(req.headers['x-df-lease'] || ''),
            runId: req.headers['x-df-run-id'] ? String(req.headers['x-df-run-id']) : null,
            dataClass: String(req.headers['x-df-data-class'] || 'INTERNAL'),
            channel: String(req.headers['x-df-channel'] || 'API'),
            consumerOauthProxy: req.headers['x-df-oauth-proxy'] === '1',
          });
          if (!forwardUpstream) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, pinnedIps: prepared.pinnedIps }));
            return;
          }
          const outboundHeaders = {};
          for (const [k, v] of Object.entries(req.headers || {})) {
            const lk = k.toLowerCase();
            if (hopByHop.has(lk) || lk.startsWith('x-df-') || v === undefined) continue;
            outboundHeaders[lk] = Array.isArray(v) ? v.join(', ') : String(v);
          }
          if (prepared.injectedAuthHeader) {
            outboundHeaders.authorization = prepared.injectedAuthHeader;
          }
          const method = String(req.method || 'POST').toUpperCase();
          const pinnedIp = prepared.pinnedIps?.[0];
          if (!pinnedIp) {
            throw new ArbiterError('ERR_DNS_RESOLUTION_EMPTY', 403, 'Pinned IP required for upstream egress.');
          }
          try {
            let upStatus = 0;
            let upContentType = 'application/json';
            let respText = '';
            const remainingMs = () => Math.max(1, deadlineAt - Date.now());
            if (Date.now() >= deadlineAt) throw new Error('UPSTREAM_TIMEOUT');
            if (typeof upstreamFetch === 'function') {
              const upRes = await upstreamFetch(targetUrl, {
                method,
                headers: outboundHeaders,
                body: (method === 'GET' || method === 'HEAD') ? undefined : rawBody,
                redirect: 'manual',
                pinnedIps: prepared.pinnedIps,
                signal: AbortSignal.timeout(remainingMs()),
              });
              upStatus = upRes.status;
              upContentType = upRes.headers?.get?.('content-type') || 'application/json';
              const declaredLen = Number(upRes.headers?.get?.('content-length') || 0);
              if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
                if (typeof upRes.body?.cancel === 'function') await upRes.body.cancel().catch(() => {});
                throw new Error('ERR_UPSTREAM_PAYLOAD_TOO_LARGE');
              }
              if (upRes.body?.[Symbol.asyncIterator]) {
                let total = 0;
                const parts = [];
                for await (const chunk of upRes.body) {
                  total += Buffer.byteLength(chunk);
                  if (total > maxBytes) throw new Error('ERR_UPSTREAM_PAYLOAD_TOO_LARGE');
                  parts.push(Buffer.from(chunk));
                }
                respText = Buffer.concat(parts).toString('utf8');
              } else if (typeof upRes.body?.getReader === 'function') {
                const reader = upRes.body.getReader();
                let total = 0;
                const parts = [];
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  const buf = Buffer.from(value);
                  total += buf.length;
                  if (total > maxBytes) {
                    await reader.cancel().catch(() => {});
                    throw new Error('ERR_UPSTREAM_PAYLOAD_TOO_LARGE');
                  }
                  parts.push(buf);
                }
                respText = Buffer.concat(parts).toString('utf8');
              } else {
                respText = await upRes.text();
                if (Buffer.byteLength(respText) > maxBytes) throw new Error('ERR_UPSTREAM_PAYLOAD_TOO_LARGE');
              }
            } else {
              const parsed = new URL(targetUrl);
              const isHttps = parsed.protocol === 'https:';
              const family = net.isIPv6(pinnedIp) ? 6 : 4;
              const mod = isHttps ? https : http;
              const pinnedResult = await new Promise((resolve, reject) => {
                let settled = false;
                const finishResolve = (val) => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(deadlineTimer);
                  resolve(val);
                };
                const finishReject = (err) => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(deadlineTimer);
                  reject(err);
                };
                const upReq = mod.request({
                  protocol: parsed.protocol,
                  hostname: parsed.hostname,
                  port: parsed.port || (isHttps ? 443 : 80),
                  path: `${parsed.pathname}${parsed.search}`,
                  method,
                  headers: { ...outboundHeaders, host: parsed.host },
                  servername: isHttps ? parsed.hostname : undefined,
                  timeout: remainingMs(),
                  lookup: (_h, opts, cb) => {
                    if (opts && opts.all) cb(null, [{ address: pinnedIp, family }]);
                    else cb(null, pinnedIp, family);
                  },
                }, (upRes) => {
                  const parts = [];
                  let total = 0;
                  upRes.on('error', finishReject);
                  upRes.on('data', (c) => {
                    total += c.length;
                    if (total > maxBytes) {
                      const err = new Error('ERR_UPSTREAM_PAYLOAD_TOO_LARGE');
                      finishReject(err);
                      upRes.destroy(err);
                      return;
                    }
                    parts.push(c);
                  });
                  upRes.on('end', () => finishResolve({
                    status: upRes.statusCode || 502,
                    contentType: String(upRes.headers?.['content-type'] || 'application/json'),
                    text: Buffer.concat(parts).toString('utf8'),
                  }));
                });
                const deadlineTimer = setTimeout(() => {
                  const err = new Error('UPSTREAM_TIMEOUT');
                  finishReject(err);
                  upReq.destroy(err);
                }, remainingMs());
                deadlineTimer.unref?.();
                upReq.on('timeout', () => {
                  const err = new Error('UPSTREAM_TIMEOUT');
                  finishReject(err);
                  upReq.destroy(err);
                });
                upReq.on('error', finishReject);
                if (method !== 'GET' && method !== 'HEAD' && rawBody) upReq.write(rawBody);
                upReq.end();
              });
              upStatus = pinnedResult.status;
              upContentType = pinnedResult.contentType;
              respText = pinnedResult.text;
            }
            res.writeHead(upStatus, { 'content-type': upContentType });
            res.end(this.redactSecrets(respText));
          } catch (upErr) {
            res.writeHead(502, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false, code: 'ERR_UPSTREAM_EGRESS_FAILED', message: this.redactSecrets(upErr?.message || 'Upstream failed') }));
          }
        } catch (err) {
          const status = err instanceof ArbiterError ? (err.statusCode || 403) : 500;
          const code = err instanceof ArbiterError ? (err.code || 'ERR_EGRESS_BLOCKED') : 'ERR_INTERNAL_PROXY_ERROR';
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, code, message: this.redactSecrets(err?.message || 'Blocked') }));
        }
      });

      this.server = server;
      await new Promise((resolve, reject) => {
        const onErr = (err) => {
          server.removeListener('listening', onListen);
          reject(err);
        };
        const onListen = () => {
          server.removeListener('error', onErr);
          resolve();
        };
        server.once('error', onErr);
        server.once('listening', onListen);
        if (typeof listenFn === 'function') listenFn(server);
        else server.listen(0, '127.0.0.1');
      });
      this.listenPort = server.address().port;
      return this.listenPort;
    })();

    this._startPromise = startRun;
    try {
      const port = await startRun;
      this._startPromise = null;
      return port;
    } catch (err) {
      this.server = null;
      this.listenPort = null;
      this._startPromise = null;
      throw err;
    }
  }

  async stopEgressProxy() {
    if (this._stopPromise) return this._stopPromise;
    const stopRun = (async () => {
      if (this._startPromise) {
        await this._startPromise.catch(() => {});
      }
      if (!this.server) return;
      const srv = this.server;
      try {
        await new Promise((resolve, reject) => {
          srv.close((err) => {
            if (err && err.code !== 'ERR_SERVER_NOT_RUNNING') reject(err);
            else resolve();
          });
        });
      } finally {
        this.server = null;
        this.listenPort = null;
      }
    })();
    this._stopPromise = stopRun;
    try {
      await stopRun;
    } finally {
      this._stopPromise = null;
    }
  }
}
