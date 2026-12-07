import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import { ArbiterError } from '../ledger/db.mjs';

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /-----BEGIN [A-Z0-9 ]+ PRIVATE KEY-----/g,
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
const SENSITIVE_ENV_KEY_RE = /(?:KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL|AUTH)$/i;

/**
 * Checks if an IPv4 or IPv6 address falls inside private/loopback/link-local SSRF ranges.
 */
export function isRestrictedIpAddress(ipRaw) {
  let ip = String(ipRaw || '').trim().toLowerCase();
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice(7);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      ip = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    } else {
      ip = tail;
    }
  }
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const clean = ip.split('%')[0];
    if (clean === '::1' || clean === '::' || /^0+(?::0+)*:[01]$/.test(clean)) return true;
    if (/^(?:fc|fd|ff)/i.test(clean)) return true; // fc00::/7 ULA or ff00::/8 multicast
    if (/^fe[89ab]/i.test(clean)) return true; // fe80::/10 link-local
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
    // Check long opaque high-entropy tokens ignoring lease placeholders when allowed
    const cleaned = allowLeasePlaceholder ? text.replace(/__DF_LEASE_[a-f0-9]+__/g, '') : text;
    const tokens = cleaned.match(/[A-Za-z0-9_=-]{36,}/g) || [];
    for (const tok of tokens) {
      if (shannonEntropy(tok) >= 4.2) {
        throw new ArbiterError('ERR_DLP_HIGH_ENTROPY_BLOCKED', 403, 'Blocked suspicious high-entropy outbound payload.');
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
      if (runId && leaseMeta.runId && leaseMeta.runId !== runId) {
        throw new ArbiterError('ERR_LEASE_RUN_MISMATCH', 403, 'Lease token is bound to a different runId.');
      }
    }
    const secretMeta = leaseMeta ? this.secrets.get(leaseMeta.envName) : null;
    if (leaseHeader && (!secretMeta || secretMeta.targetDomain !== egressTarget.hostname)) {
      throw new ArbiterError('ERR_LEASE_DOMAIN_MISMATCH', 403, 'Lease token rejected for non-matching target domain.');
    }
    this.assertEgressCompliance({
      dataClass,
      channel,
      zdrCompliant: Boolean(secretMeta?.zdrCompliant),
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
  async startEgressProxy() {
    if (this.server) return this.listenPort;
    this.server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      try {
        const prepared = await this.evaluateAndPrepareEgress({
          targetUrl: String(req.headers['x-df-target-url'] || ''),
          headers: req.headers,
          body: rawBody,
          leaseHeader: String(req.headers['x-df-lease'] || ''),
          runId: req.headers['x-df-run-id'] ? String(req.headers['x-df-run-id']) : null,
          dataClass: String(req.headers['x-df-data-class'] || 'INTERNAL'),
          channel: String(req.headers['x-df-channel'] || 'API'),
          consumerOauthProxy: req.headers['x-df-oauth-proxy'] === '1',
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, pinnedIps: prepared.pinnedIps }));
      } catch (err) {
        res.writeHead(err?.statusCode === 400 ? 400 : 403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: err?.code || 'ERR_EGRESS_BLOCKED', message: this.redactSecrets(err?.message || 'Blocked') }));
      }
    });
    await new Promise((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.listenPort = this.server.address().port;
    return this.listenPort;
  }

  async stopEgressProxy() {
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(resolve));
    this.server = null;
    this.listenPort = null;
  }
}
