import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import {
  ALP_LUT_CRYPTO_PROFILES,
  ALP_LUT_FORBIDDEN_CRYPTO_PROFILES,
  buildAlpLutClientEnvelope,
  evaluateReleasePassport,
} from '../src/core/alp-lut-release-passport.mjs';
import { createPrReleaseGateModule } from '../src/modules/pr-release-gate.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(HERE, '../..');
const CONTRACTS_DIR = path.join(REPO_ROOT, 'contracts');

function compileContract(fileName) {
  const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
  addFormats(ajv);
  const schema = JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, fileName), 'utf8'));
  return ajv.compile(schema);
}

const VALID_SHA_A = 'a'.repeat(64);
const VALID_SHA_B = 'b'.repeat(64);

function makeGreenPassportInput(envelopeHash) {
  return {
    productId: 'radarscout-pro',
    version: '3.5.0',
    commitSha: 'ca33598abcdef',
    generatedAt: '2026-12-28T10:00:00Z',
    gates: {
      g7_tests: { status: 'pass', evidenceRef: 'ci:run-1001/g7-tests' },
      g9_cleanroom: { status: 'pass', evidenceRef: 'ci:run-1002/g9-cleanroom' },
      g10_release_signoff: { status: 'pass', evidenceRef: 'owner:signoff-2026-12-28' },
    },
    windowsInstallerQa: {
      setupVerified: true,
      portableVerified: true,
      secondPcVerified: true,
    },
    sqliteResilience: {
      crashRecoveryVerified: true,
      diskFullRpoRtoVerified: true,
    },
    supplyChain: {
      sbomSha256: VALID_SHA_A,
      osvClean: true,
      sarifClean: true,
      mcpCatalogPinSha256: VALID_SHA_B,
    },
    ...(envelopeHash ? { alpLutEnvelopeHash: envelopeHash } : {}),
  };
}

test('T-581 (ECO-5C): ALP-LUT client envelope validates under AJV Draft 2020-12 strict mode and rejects X25519 (OCI-002)', () => {
  const validate = compileContract('alp-lut.client.v1.schema.json');
  assert.ok(ALP_LUT_CRYPTO_PROFILES.includes('HPKE-P256-OCI002'));
  assert.ok(ALP_LUT_FORBIDDEN_CRYPTO_PROFILES.includes('X25519'));

  const okRes = buildAlpLutClientEnvelope({
    tenantId: 'alethopraxis',
    productId: 'alp-lgf-client',
    licenseId: 'lic-001',
    installId: 'inst-win-01',
    appVersion: '1.2.0',
    channel: 'stable',
    licenseType: 'floating',
    seatLease: { leaseId: 'lease-42', maxSeats: 5, deviceId: 'dev-01' },
    cryptoProfile: 'HPKE-P256-OCI002',
    updateUxPolicy: 'consent',
    dumpPolicy: 'opt-in',
    orderHubAdapter: 'stripe',
    issueHubBridge: 'github',
    offlineGraceDays: 14,
  });
  assert.equal(okRes.ok, true);
  assert.match(okRes.envelope.envelopeHash, /^[0-9a-f]{64}$/);
  assert.equal(validate(okRes.envelope), true, JSON.stringify(validate.errors));

  // OCI-002 explicitly forbids X25519
  const x25519 = buildAlpLutClientEnvelope({
    tenantId: 'alethopraxis',
    productId: 'alp-lgf-client',
    licenseId: 'lic-001',
    installId: 'inst-win-01',
    appVersion: '1.2.0',
    channel: 'stable',
    licenseType: 'commercial',
    cryptoProfile: 'X25519',
    updateUxPolicy: 'silent',
    dumpPolicy: 'default-on',
  });
  assert.equal(x25519.ok, false);
  assert.ok(x25519.errors.includes('ALP_LUT_FORBIDDEN_CRYPTO_X25519_OCI002'));

  // Floating license requires seatLease
  const noLease = buildAlpLutClientEnvelope({
    tenantId: 'alethopraxis',
    productId: 'alp-lgf-client',
    licenseId: 'lic-002',
    installId: 'inst-win-02',
    appVersion: '1.2.0',
    channel: 'beta',
    licenseType: 'floating',
    cryptoProfile: 'Ed25519',
    updateUxPolicy: 'forced',
    dumpPolicy: 'required',
  });
  assert.equal(noLease.ok, false);
  assert.ok(noLease.errors.includes('ALP_LUT_FLOATING_SEAT_LEASE_REQUIRED'));

  // Missing key fields fail closed
  const empty = buildAlpLutClientEnvelope({});
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.includes('ALP_LUT_MISSING_TENANTID'));
});

test('T-581 (ECO-5C): Release Passport (IMP-0163) validates under AJV and enforces G7!=G9!=G10, Win 2nd-PC, SQLite soak, SBOM pin', () => {
  const validate = compileContract('release-passport.v1.schema.json');
  const envRes = buildAlpLutClientEnvelope({
    tenantId: 'alethopraxis',
    productId: 'radarscout-pro',
    licenseId: 'lic-nfr-01',
    installId: 'inst-dev-01',
    appVersion: '3.5.0',
    channel: 'stable',
    licenseType: 'nfr',
    cryptoProfile: 'HPKE-P256-OCI002',
    updateUxPolicy: 'consent',
    dumpPolicy: 'opt-in',
  });
  assert.equal(envRes.ok, true);

  const ready = evaluateReleasePassport(makeGreenPassportInput(envRes.envelope.envelopeHash));
  assert.equal(ready.ok, true);
  assert.equal(ready.verdict, 'READY');
  assert.equal(ready.blockers.length, 0);
  assert.equal(ready.warnings.length, 0);
  assert.equal(validate(ready.passport), true, JSON.stringify(validate.errors));

  // Without ALP-LUT envelope attached -> CONDITIONAL
  const cond = evaluateReleasePassport(makeGreenPassportInput());
  assert.equal(cond.ok, true);
  assert.equal(cond.verdict, 'CONDITIONAL');
  assert.ok(cond.warnings.includes('RP_ALP_LUT_ENVELOPE_UNATTACHED'));
  assert.equal(validate(cond.passport), true, JSON.stringify(validate.errors));

  // Missing explicit generatedAt fails closed
  const noTs = evaluateReleasePassport({ ...makeGreenPassportInput(), generatedAt: '' });
  assert.equal(noTs.ok, false);
  assert.ok(noTs.blockers.includes('RP_MISSING_GENERATED_AT'));

  // G7 === G9 conflation triggers RP_GATE_CONFLATION_G7_G9_G10
  const conflated = makeGreenPassportInput(envRes.envelope.envelopeHash);
  conflated.gates.g9_cleanroom.evidenceRef = conflated.gates.g7_tests.evidenceRef;
  const conflatedRes = evaluateReleasePassport(conflated);
  assert.equal(conflatedRes.ok, false);
  assert.equal(conflatedRes.verdict, 'BLOCKED');
  assert.ok(conflatedRes.blockers.includes('RP_GATE_CONFLATION_G7_G9_G10'));

  // Missing 2nd-PC QA, SQLite disk-full soak, and SBOM SHA trigger blockers
  const gaps = makeGreenPassportInput(envRes.envelope.envelopeHash);
  gaps.windowsInstallerQa.secondPcVerified = false;
  gaps.sqliteResilience.diskFullRpoRtoVerified = false;
  gaps.supplyChain.sbomSha256 = 'not-a-sha';
  const gapsRes = evaluateReleasePassport(gaps);
  assert.equal(gapsRes.ok, false);
  assert.ok(gapsRes.blockers.includes('RP_WIN_SECOND_PC_QA_MISSING'));
  assert.ok(gapsRes.blockers.includes('RP_SQLITE_DISK_FULL_SOAK_MISSING'));
  assert.ok(gapsRes.blockers.includes('RP_SBOM_SHA256_INVALID'));
});

test('T-581 (ECO-5C): pr-release-gate exposes app_release_passport_action with authenticated-read policy', async () => {
  assert.equal(resolveToolAuthClass('app_release_passport_action', { action: 'evaluate_passport' }).authClass, 'authenticated-read');
  assert.equal(resolveToolAuthClass('app_release_passport_action', { action: 'build_alp_lut_envelope' }).authClass, 'authenticated-read');
  assert.equal(resolveToolAuthClass('app_release_passport_action', { action: 'unknown' }).authClass, 'authenticated-write');

  const mod = createPrReleaseGateModule();
  const registry = createModuleRegistry([mod]);
  const ctx = {
    sessionToken: 'test-session-rp',
    store: {
      getConfig: () => ({}),
      readControlConfig: async () => ({}),
      appendOperatorAudit: async () => {},
    },
  };
  const envRes = await registry.invokeTool('app_release_passport_action', {
    action: 'build_alp_lut_envelope',
    payload: {
      tenantId: 'alethopraxis',
      productId: 'radarscout-pro',
      licenseId: 'lic-1',
      installId: 'inst-1',
      appVersion: '3.5.0',
      channel: 'stable',
      licenseType: 'commercial',
      cryptoProfile: 'HPKE-P256-OCI002',
      updateUxPolicy: 'consent',
      dumpPolicy: 'opt-in',
    },
    _appToken: ctx.sessionToken,
  }, ctx);
  assert.equal(envRes.ok, true);

  const rpInput = makeGreenPassportInput(envRes.envelope.envelopeHash);
  delete rpInput.generatedAt;
  const rpRes = await registry.invokeTool('app_release_passport_action', {
    action: 'evaluate_passport',
    payload: rpInput,
    _appToken: ctx.sessionToken,
  }, ctx);
  assert.equal(rpRes.ok, true);
  assert.equal(rpRes.verdict, 'READY');
  assert.ok(rpRes.passport.generatedAt.length >= 10);
});
