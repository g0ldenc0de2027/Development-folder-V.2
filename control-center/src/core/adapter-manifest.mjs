import { redactSecrets } from './redaction.mjs';

const VALID_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VALID_TRANSPORTS = Object.freeze(['api-openai', 'api-anthropic', 'acp', 'cli-json', 'pty', 'ide-relay']);
const VALID_BILLING_TYPES = Object.freeze(['subscription', 'api_payg', 'free_promo', 'local']);
const SAFE_SECRET_REF_RE = /^(?:keyring:[a-z0-9._-]+\/[a-z0-9._-]+|env:[A-Z][A-Z0-9_]{1,63})$/;
const SAFE_JSON_PATH_RE = /^\$(?:\.[A-Za-z_][A-Za-z0-9_]*|\[\d+\]){1,12}$/;
const RAW_SECRET_HINT_RE = /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Validates a declarative AI adapter manifest (transport, ToS automation policy,
 * keyring/env secret references, JSONPath event maps, and deprecation fields).
 */
export function validateAdapterManifest(raw) {
  const errors = [];
  const warnings = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['MANIFEST_NOT_OBJECT'], warnings, normalized: null };
  }

  const id = String(raw.id || '').trim().toLowerCase();
  if (!VALID_ID_RE.test(id) || FORBIDDEN_KEYS.has(id)) {
    errors.push('INVALID_MANIFEST_ID');
  }

  const displayName = String(raw.displayName || id).trim();
  const transport = String(raw.transport || '').trim().toLowerCase();
  if (!VALID_TRANSPORTS.includes(transport)) {
    errors.push('INVALID_TRANSPORT');
  }

  const tosRaw = raw.tos && typeof raw.tos === 'object' ? raw.tos : {};
  const autoRaw = tosRaw.automation && typeof tosRaw.automation === 'object' ? tosRaw.automation : {};
  const hasExplicitBilling = Object.prototype.hasOwnProperty.call(autoRaw, 'billingType') && autoRaw.billingType !== undefined;
  const billingTypeRaw = hasExplicitBilling
    ? String(autoRaw.billingType ?? '').trim().toLowerCase()
    : 'subscription';
  const billingType = VALID_BILLING_TYPES.includes(billingTypeRaw) ? billingTypeRaw : 'subscription';
  if (!VALID_BILLING_TYPES.includes(billingTypeRaw)) {
    errors.push('INVALID_BILLING_TYPE');
  }

  const allowTokenProxying = autoRaw.allowTokenProxying === true;
  if (allowTokenProxying) {
    errors.push('TOS_TOKEN_PROXYING_FORBIDDEN');
  }

  const officialCliOnly = autoRaw.officialCliOnly === undefined
    ? billingType === 'subscription'
    : Boolean(autoRaw.officialCliOnly);
  if (billingType === 'subscription' && (!officialCliOnly || transport === 'api-openai' || transport === 'api-anthropic')) {
    errors.push('TOS_SUBSCRIPTION_OFFICIAL_CLI_ONLY');
  }

  const secretRefsRaw = raw.secretRef === undefined || raw.secretRef === null
    ? []
    : (Array.isArray(raw.secretRef) ? raw.secretRef : [raw.secretRef]);
  const secretRef = [];
  for (const entry of secretRefsRaw) {
    const s = String(entry ?? '').trim();
    if (!s) continue;
    if (RAW_SECRET_HINT_RE.test(s) || redactSecrets(s) !== s) {
      errors.push('INLINE_SECRET_FORBIDDEN');
      continue;
    }
    if (!SAFE_SECRET_REF_RE.test(s)) {
      errors.push('INVALID_SECRET_REF');
      continue;
    }
    secretRef.push(s);
  }

  const eventMap = {};
  if (raw.eventMap !== undefined && raw.eventMap !== null) {
    if (typeof raw.eventMap !== 'object' || Array.isArray(raw.eventMap)) {
      errors.push('INVALID_EVENT_MAP_PATH');
    } else {
      for (const k of Object.getOwnPropertyNames(raw.eventMap)) {
        const v = raw.eventMap[k];
        if (FORBIDDEN_KEYS.has(k) || !/^[A-Za-z][A-Za-z0-9_.-]{0,47}$/.test(k)) {
          errors.push('INVALID_EVENT_MAP_PATH');
          continue;
        }
        const jp = String(v ?? '').trim();
        if (!SAFE_JSON_PATH_RE.test(jp)) {
          errors.push('INVALID_EVENT_MAP_PATH');
          continue;
        }
        const segments = jp.slice(1).split(/\.|\[|\]/).filter(Boolean);
        if (segments.some((seg) => FORBIDDEN_KEYS.has(seg))) {
          errors.push('INVALID_EVENT_MAP_PATH');
          continue;
        }
        eventMap[k] = jp;
      }
    }
  }

  const deprecated = raw.deprecated === true;
  const replacedBy = String(raw.replacedBy || '').trim().toLowerCase();
  const sunsetUtc = String(raw.sunsetUtc || '').trim();
  if (deprecated && !replacedBy) {
    warnings.push('DEPRECATED_MISSING_REPLACED_BY');
  }

  const normalized = {
    schemaVersion: 1,
    id,
    displayName,
    transport,
    tos: {
      automation: {
        billingType,
        officialCliOnly,
        allowTokenProxying,
      },
    },
    secretRef,
    eventMap,
    deprecation: {
      deprecated,
      replacedBy,
      sunsetUtc,
    },
  };

  return {
    ok: errors.length === 0,
    errors: [...new Set(errors)],
    warnings,
    normalized,
  };
}

function inferTransport(spec) {
  if (spec?.transport !== undefined && spec?.transport !== null && String(spec.transport).trim() !== '') {
    return String(spec.transport).trim().toLowerCase();
  }
  const mode = String(spec?.executionMode || '').trim().toLowerCase();
  const ch = String(spec?.defaultChannel || '').trim().toUpperCase();
  if (mode === 'cli_headless' || ch === 'CLI') return 'cli-json';
  if (ch === 'API') return 'api-openai';
  return 'ide-relay';
}

function inferBillingType(spec, transport) {
  if (spec?.tos?.automation && Object.prototype.hasOwnProperty.call(spec.tos.automation, 'billingType')) {
    return String(spec.tos.automation.billingType ?? '').trim().toLowerCase();
  }
  const ch = String(spec?.defaultChannel || '').trim().toUpperCase();
  if (transport === 'api-openai' || transport === 'api-anthropic' || ch === 'API') return 'api_payg';
  return 'subscription';
}

/**
 * Derives and validates a declarative adapter manifest from a `providers-catalog.json`
 * or `customProviders` specification object.
 */
export function deriveManifestFromProviderSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return validateAdapterManifest(null);
  }
  const transport = inferTransport(spec);
  const billingType = inferBillingType(spec, transport);
  const envHints = Array.isArray(spec.apiEnvHints)
    ? spec.apiEnvHints
        .map((e) => String(e || '').trim())
        .filter((e) => /^[A-Z][A-Z0-9_]{1,63}$/.test(e))
        .map((e) => `env:${e}`)
    : [];
  const secretRef = spec.secretRef !== undefined ? spec.secretRef : envHints;

  const mode = String(spec?.executionMode || '').trim().toLowerCase();
  const ch = String(spec?.defaultChannel || '').trim().toUpperCase();
  const explicitTransport = String(spec?.transport || '').trim().toLowerCase();
  const candidate = {
    id: spec.id,
    displayName: spec.displayName || spec.id,
    transport,
    tos: {
      automation: {
        billingType,
        officialCliOnly: spec?.tos?.automation?.officialCliOnly ?? (billingType === 'subscription'),
        allowTokenProxying: spec?.tos?.automation?.allowTokenProxying === true,
      },
    },
    secretRef,
    ...(spec.eventMap !== undefined ? { eventMap: spec.eventMap } : {}),
    deprecated: Boolean(spec.deprecated),
    replacedBy: spec.replacedBy || '',
    sunsetUtc: spec.sunsetUtc || '',
  };
  const res = validateAdapterManifest(candidate);
  const effectiveBilling = res.normalized?.tos?.automation?.billingType || billingType;
  if (
    effectiveBilling === 'subscription'
    && (ch === 'API' || ((explicitTransport === 'api-openai' || explicitTransport === 'api-anthropic') && (mode === 'cli_headless' || ch === 'CLI')))
    && !res.errors.includes('TOS_SUBSCRIPTION_OFFICIAL_CLI_ONLY')
  ) {
    res.errors.push('TOS_SUBSCRIPTION_OFFICIAL_CLI_ONLY');
    res.ok = false;
  }
  return res;
}

/**
 * Audits all provider specs in a catalog for manifest validity, ToS compliance, and deprecations.
 */
export function auditProviderCatalogManifests(providers = []) {
  const list = Array.isArray(providers) ? providers : [];
  const manifests = [];
  const violations = [];
  const deprecatedProviders = [];

  for (const spec of list) {
    const res = deriveManifestFromProviderSpec(spec);
    if (res.normalized) manifests.push(res.normalized);
    if (!res.ok) {
      violations.push({
        id: String(spec?.id || 'unknown'),
        errors: res.errors,
        warnings: res.warnings,
      });
    }
    if (res.normalized?.deprecation?.deprecated) {
      deprecatedProviders.push({
        id: res.normalized.id,
        replacedBy: res.normalized.deprecation.replacedBy,
        sunsetUtc: res.normalized.deprecation.sunsetUtc,
      });
    }
  }

  return {
    ok: violations.length === 0,
    total: list.length,
    validCount: list.length - violations.length,
    invalidCount: violations.length,
    deprecatedCount: deprecatedProviders.length,
    violations,
    deprecatedProviders,
    manifests,
  };
}
