/**
 * Wave 7C (T-581, ECO-5C) — Pure L1a ALP-LUT Client Envelope & Release Passport (IMP-0163).
 * Clean-room original code. Strictly pure: only `node:crypto`. Zero IO, clock, randomness, or globals.
 */
import crypto from 'node:crypto';

export const ALP_LUT_SCHEMA_ID = 'df.alp_lut.client.v1';
export const RELEASE_PASSPORT_SCHEMA_ID = 'df.release_passport.v1';

export const ALP_LUT_CHANNELS = Object.freeze(['stable', 'beta', 'canary']);
export const ALP_LUT_LICENSE_TYPES = Object.freeze([
  'demo',
  'trial',
  'personal',
  'commercial',
  'floating',
  'site',
  'nfr',
  'oem',
  'lifetime',
  'subscription',
  'education',
  'custom',
]);
export const ALP_LUT_CRYPTO_PROFILES = Object.freeze(['HPKE-P256-OCI002', 'Ed25519', 'ES256']);
export const ALP_LUT_FORBIDDEN_CRYPTO_PROFILES = Object.freeze(['X25519']);
export const ALP_LUT_UPDATE_UX_POLICIES = Object.freeze(['silent', 'consent', 'forced']);
export const ALP_LUT_DUMP_POLICIES = Object.freeze(['default-on', 'opt-in', 'required', 'off']);
export const ALP_LUT_ORDER_HUB_ADAPTERS = Object.freeze(['manual', 'site', 'stripe', '1c', 'webhook', 'csv']);
export const ALP_LUT_ISSUE_HUB_BRIDGES = Object.freeze(['github', 'alp-lgf', 'gitlab', 'jira', 'azure-devops', 'email', 'webhook']);

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const COMMIT_SHA_RE = /^[0-9a-fA-F]{7,64}$/;
const GATE_STATUSES = new Set(['pass', 'fail', 'pending']);

function canonicalize(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  const sorted = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) {
      sorted[key] = canonicalize(value[key]);
    }
  }
  return sorted;
}

function sha256Canonical(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(canonicalize(obj))).digest('hex');
}

function normStr(val, maxLen = 120) {
  return String(val ?? '').trim().slice(0, maxLen);
}

/**
 * Builds and validates an ALP-LUT client envelope (truth key + policies + OCI-002 crypto guard).
 * Explicitly rejects X25519 per post-G3 OCI-002 incompatibility with OpenBao/YubiHSM.
 */
export function buildAlpLutClientEnvelope(input = {}) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['ALP_LUT_INVALID_INPUT'] };
  }

  const tenantId = normStr(input.tenantId ?? input.key?.tenantId);
  const productId = normStr(input.productId ?? input.key?.productId);
  const licenseId = normStr(input.licenseId ?? input.key?.licenseId);
  const installId = normStr(input.installId ?? input.key?.installId);
  const appVersion = normStr(input.appVersion ?? input.key?.appVersion, 64);
  const channel = normStr(input.channel ?? input.key?.channel, 32).toLowerCase();
  const licenseType = normStr(input.licenseType, 32).toLowerCase();
  const cryptoProfile = normStr(input.cryptoProfile, 40);
  const updateUxPolicy = normStr(input.updateUxPolicy, 24).toLowerCase();
  const dumpPolicy = normStr(input.dumpPolicy, 24).toLowerCase();

  for (const [name, val] of [
    ['tenantId', tenantId],
    ['productId', productId],
    ['licenseId', licenseId],
    ['installId', installId],
    ['appVersion', appVersion],
  ]) {
    if (!val) errors.push(`ALP_LUT_MISSING_${name.toUpperCase()}`);
  }
  if (!ALP_LUT_CHANNELS.includes(channel)) errors.push('ALP_LUT_INVALID_CHANNEL');
  if (!ALP_LUT_LICENSE_TYPES.includes(licenseType)) errors.push('ALP_LUT_INVALID_LICENSE_TYPE');

  if (ALP_LUT_FORBIDDEN_CRYPTO_PROFILES.includes(cryptoProfile.toUpperCase()) || cryptoProfile.toUpperCase() === 'X25519') {
    errors.push('ALP_LUT_FORBIDDEN_CRYPTO_X25519_OCI002');
  } else if (!ALP_LUT_CRYPTO_PROFILES.includes(cryptoProfile)) {
    errors.push('ALP_LUT_INVALID_CRYPTO_PROFILE');
  }

  if (!ALP_LUT_UPDATE_UX_POLICIES.includes(updateUxPolicy)) errors.push('ALP_LUT_INVALID_UPDATE_UX_POLICY');
  if (!ALP_LUT_DUMP_POLICIES.includes(dumpPolicy)) errors.push('ALP_LUT_INVALID_DUMP_POLICY');

  const key = { tenantId, productId, licenseId, installId, appVersion, channel };
  const rawLease = input.seatLease ?? input.key?.seatLease;
  if (licenseType === 'floating') {
    const leaseId = normStr(rawLease?.leaseId);
    const maxSeats = Number(rawLease?.maxSeats);
    if (!leaseId || !Number.isInteger(maxSeats) || maxSeats < 1 || maxSeats > 100000) {
      errors.push('ALP_LUT_FLOATING_SEAT_LEASE_REQUIRED');
    } else {
      const deviceId = normStr(rawLease?.deviceId);
      key.seatLease = deviceId ? { leaseId, maxSeats, deviceId } : { leaseId, maxSeats };
    }
  } else if (rawLease && typeof rawLease === 'object') {
    const leaseId = normStr(rawLease.leaseId);
    const maxSeats = Number(rawLease.maxSeats);
    if (leaseId && Number.isInteger(maxSeats) && maxSeats >= 1 && maxSeats <= 100000) {
      const deviceId = normStr(rawLease.deviceId);
      key.seatLease = deviceId ? { leaseId, maxSeats, deviceId } : { leaseId, maxSeats };
    }
  }

  const envelope = {
    schema_id: ALP_LUT_SCHEMA_ID,
    key,
    licenseType,
    cryptoProfile,
    updateUxPolicy,
    dumpPolicy,
  };

  if (input.orderHubAdapter !== undefined) {
    const adapter = normStr(input.orderHubAdapter, 32).toLowerCase();
    if (!ALP_LUT_ORDER_HUB_ADAPTERS.includes(adapter)) errors.push('ALP_LUT_INVALID_ORDER_HUB_ADAPTER');
    else envelope.orderHubAdapter = adapter;
  }
  if (input.issueHubBridge !== undefined) {
    const bridge = normStr(input.issueHubBridge, 32).toLowerCase();
    if (!ALP_LUT_ISSUE_HUB_BRIDGES.includes(bridge)) errors.push('ALP_LUT_INVALID_ISSUE_HUB_BRIDGE');
    else envelope.issueHubBridge = bridge;
  }
  if (input.offlineGraceDays !== undefined) {
    const days = Number(input.offlineGraceDays);
    if (!Number.isInteger(days) || days < 0 || days > 365) errors.push('ALP_LUT_INVALID_OFFLINE_GRACE_DAYS');
    else envelope.offlineGraceDays = days;
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  envelope.envelopeHash = sha256Canonical(envelope);
  return { ok: true, envelope };
}

function normalizeGateEntry(raw) {
  const statusRaw = normStr(raw?.status || 'pending', 16).toLowerCase();
  return {
    status: GATE_STATUSES.has(statusRaw) ? statusRaw : 'pending',
    evidenceRef: normStr(raw?.evidenceRef || '', 240),
  };
}

/**
 * Evaluates a Release Passport (IMP-0163). Caller MUST pass explicit `generatedAt`.
 * Enforces G7 != G9 != G10 evidence separation, Windows 2nd-PC QA, SQLite soak, and supply-chain pins.
 */
export function evaluateReleasePassport(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, verdict: 'BLOCKED', blockers: ['RP_INVALID_INPUT'], warnings: [], passport: null };
  }
  const generatedAt = normStr(input.generatedAt, 64);
  if (!generatedAt) {
    return { ok: false, verdict: 'BLOCKED', blockers: ['RP_MISSING_GENERATED_AT'], warnings: [], passport: null };
  }

  const blockers = [];
  const warnings = [];
  const productId = normStr(input.productId, 120);
  const version = normStr(input.version, 64);
  const commitSha = normStr(input.commitSha, 64);

  if (!productId) blockers.push('RP_MISSING_PRODUCT_ID');
  if (!version) blockers.push('RP_MISSING_VERSION');
  if (!COMMIT_SHA_RE.test(commitSha)) blockers.push('RP_INVALID_COMMIT_SHA');

  const gates = {
    g7_tests: normalizeGateEntry(input.gates?.g7_tests),
    g9_cleanroom: normalizeGateEntry(input.gates?.g9_cleanroom),
    g10_release_signoff: normalizeGateEntry(input.gates?.g10_release_signoff),
  };

  for (const [gateName, entry] of Object.entries(gates)) {
    if (entry.status !== 'pass') blockers.push(`RP_GATE_NOT_PASSED:${gateName}`);
  }

  const passRefs = [
    gates.g7_tests.evidenceRef,
    gates.g9_cleanroom.evidenceRef,
    gates.g10_release_signoff.evidenceRef,
  ];
  const anyPassMissingRef = Object.values(gates).some((g) => g.status === 'pass' && !g.evidenceRef);
  const nonEmptyRefs = passRefs.filter(Boolean);
  const uniqueRefs = new Set(nonEmptyRefs);
  if (anyPassMissingRef || uniqueRefs.size < nonEmptyRefs.length) {
    blockers.push('RP_GATE_CONFLATION_G7_G9_G10');
  }

  const windowsInstallerQa = {
    setupVerified: Boolean(input.windowsInstallerQa?.setupVerified),
    portableVerified: Boolean(input.windowsInstallerQa?.portableVerified),
    secondPcVerified: Boolean(input.windowsInstallerQa?.secondPcVerified),
  };
  if (!windowsInstallerQa.setupVerified) blockers.push('RP_WIN_SETUP_QA_MISSING');
  if (!windowsInstallerQa.portableVerified) blockers.push('RP_WIN_PORTABLE_QA_MISSING');
  if (!windowsInstallerQa.secondPcVerified) blockers.push('RP_WIN_SECOND_PC_QA_MISSING');

  const sqliteResilience = {
    crashRecoveryVerified: Boolean(input.sqliteResilience?.crashRecoveryVerified),
    diskFullRpoRtoVerified: Boolean(input.sqliteResilience?.diskFullRpoRtoVerified),
  };
  if (!sqliteResilience.crashRecoveryVerified) blockers.push('RP_SQLITE_CRASH_SOAK_MISSING');
  if (!sqliteResilience.diskFullRpoRtoVerified) blockers.push('RP_SQLITE_DISK_FULL_SOAK_MISSING');

  const sbomSha256 = normStr(input.supplyChain?.sbomSha256, 64).toLowerCase();
  const mcpCatalogPinSha256 = normStr(input.supplyChain?.mcpCatalogPinSha256, 64).toLowerCase();
  const supplyChain = {
    sbomSha256,
    osvClean: Boolean(input.supplyChain?.osvClean),
    sarifClean: Boolean(input.supplyChain?.sarifClean),
    mcpCatalogPinSha256,
  };
  if (!SHA256_HEX_RE.test(sbomSha256)) blockers.push('RP_SBOM_SHA256_INVALID');
  if (!supplyChain.osvClean) blockers.push('RP_OSV_NOT_CLEAN');
  if (!supplyChain.sarifClean) blockers.push('RP_SARIF_NOT_CLEAN');
  if (!SHA256_HEX_RE.test(mcpCatalogPinSha256)) blockers.push('RP_MCP_CATALOG_PIN_INVALID');

  const alpLutEnvelopeHash = input.alpLutEnvelopeHash ? normStr(input.alpLutEnvelopeHash, 64).toLowerCase() : undefined;
  if (alpLutEnvelopeHash !== undefined) {
    if (!SHA256_HEX_RE.test(alpLutEnvelopeHash)) {
      blockers.push('RP_ALP_LUT_HASH_INVALID');
    }
  } else {
    warnings.push('RP_ALP_LUT_ENVELOPE_UNATTACHED');
  }

  const verdict = blockers.length > 0 ? 'BLOCKED' : (warnings.length > 0 ? 'CONDITIONAL' : 'READY');
  const passport = {
    schema_id: RELEASE_PASSPORT_SCHEMA_ID,
    productId: productId || 'unknown',
    version: version || '0.0.0',
    commitSha: commitSha || '0000000',
    generatedAt,
    gates,
    windowsInstallerQa,
    sqliteResilience,
    supplyChain,
    ...(alpLutEnvelopeHash && SHA256_HEX_RE.test(alpLutEnvelopeHash) ? { alpLutEnvelopeHash } : {}),
    verdict,
    blockers,
    warnings,
  };
  passport.passportSha256 = sha256Canonical(passport);

  return {
    ok: blockers.length === 0,
    verdict,
    blockers,
    warnings,
    passport,
  };
}
