import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  TELEMETRY_PROVENANCE_TIERS,
  classifyTelemetryProvenance,
  computeOffPeakSchedulingHint,
  evaluateFailSoftUnofficialQuota,
} from '../src/core/telemetry-provenance.mjs';
import {
  STATUSLINE_MODES,
  formatSafeStatusline,
  renderPlainAsciiGainBar,
  stripAnsiControls,
} from '../src/core/statusline-board.mjs';
import {
  PRIVATE_CATALOG_PREFIXES,
  diffUpstreamModelCatalog,
  evaluatePluginBundleAllowlist,
  evaluateRoePolicy,
  parseAllowlistCsvFailClosed,
  validateOfflineModelCatalog,
} from '../src/core/catalog-roe-policy.mjs';
import {
  MAX_SIDECAR_STREAM_BYTES,
  STRICT_SIDECAR_CSP,
  validateSidecarBootstrapSecret,
  validateSidecarFetchPolicy,
  verifySignedUpdaterManifest,
} from '../src/core/local-session-security.mjs';
import { planBackupBeforePurgeUninstall, writeEnvFileAtomic0600 } from '../src/core/backup-folder.mjs';
import { renderSwarmBoardPanel } from '../src/ui/views/swarm-board.mjs';
import { buildAnalyticsExportRows, formatAnalyticsCsv, renderFleetAnalyticsSummaryBar } from '../src/ui/views/fleet-analytics.mjs';

test('T-612 IMP-0101: 4-tier provenance badges, fail-soft unofficial quota & off-peak scheduling', () => {
  assert.deepEqual(TELEMETRY_PROVENANCE_TIERS, ['official', 'unofficial', 'computed', 'manual']);
  assert.equal(classifyTelemetryProvenance({ hasOfficialApi: true }).tier, 'official');
  assert.equal(classifyTelemetryProvenance({ sourceKind: 'unofficial_plugin' }).isFailSoft, true);
  assert.equal(classifyTelemetryProvenance({ sourceKind: 'local_jsonl' }).tier, 'computed');
  assert.equal(classifyTelemetryProvenance({ isManual: true }).tier, 'manual');

  const degraded = evaluateFailSoftUnofficialQuota({
    pluginId: 'ds-balance',
    probeResult: { ok: false, errorCode: 'TIMEOUT' },
    lastKnown: { value: 42.5, atUtc: '2027-01-01T08:00:00Z' },
    nowUtc: '2027-01-01T09:00:00Z',
  });
  assert.equal(degraded.ok, false);
  assert.equal(degraded.degraded, true);
  assert.equal(degraded.stale, true);
  assert.equal(degraded.value, 42.5);

  // DeepSeek off-peak 16:30–00:30 UTC (overnight wraparound)
  const dsOff = computeOffPeakSchedulingHint({
    providerId: 'deepseek',
    nowUtc: '2027-01-01T23:45:00Z',
    availableChannels: ['api_payg', 'subscription'],
  });
  assert.equal(dsOff.inOffPeakNow, true);
  assert.equal(dsOff.preferredChannel, 'subscription');
  assert.equal(dsOff.prefersSubscriptionOverApi, true);

  const glmPeak = computeOffPeakSchedulingHint({
    providerId: 'glm',
    nowUtc: '2027-01-01T10:00:00Z',
    availableChannels: ['api_payg', 'coding_plan'],
  });
  assert.equal(glmPeak.inOffPeakNow, false);
  assert.equal(glmPeak.preferredChannel, 'coding_plan');
});

test('T-612 IMP-0239: NO_COLOR sanitized statusline, unpriced null disclosure & accessible DF board', () => {
  assert.deepEqual(STATUSLINE_MODES, ['minimal', 'compact', 'full']);
  const injected = '\x1b[31mRED\x1b[0m\x1b]0;evil\x07ok';
  assert.equal(stripAnsiControls(injected).includes('\x1b'), false);

  const line = formatSafeStatusline({
    mode: 'invalid-mode',
    label: injected,
    tokens: 1200,
    costUsd: null,
    noColor: true,
    ledgerReadFailed: true,
  });
  assert.equal(line.mode, 'compact'); // strict allowlist fallback
  assert.equal(line.costUsd, null);
  assert.equal(line.text.includes('N/A'), true);
  assert.equal(line.text.includes('$0.00'), false);
  assert.equal(line.text.includes('[LEDGER_ERR]'), true);
  assert.equal(renderPlainAsciiGainBar(0.5, 10), '[#####-----]');

  const swarmHtml = renderSwarmBoardPanel({ primary: [{ providerId: 'codex', displayName: 'Codex', config: { enabled: true, maxConcurrent: 2 }, health: { light: 'GREEN' } }] });
  assert.equal(swarmHtml.includes('🟢'), false);
  assert.equal(swarmHtml.includes('⏭'), false);
  assert.equal(swarmHtml.includes('df-icon'), true);

  const rows = buildAnalyticsExportRows([{ providerId: 'p', modelId: 'm', windows: { today: { totalTokens: 100, estimatedApiCostUsd: null } } }], 'today');
  assert.equal(rows[0].estimatedApiCostUsd, null);
  assert.equal(formatAnalyticsCsv(rows).includes('""'), true);

  const boardHtml = renderFleetAnalyticsSummaryBar({
    ledgerReadFailed: true,
    provenance: { badgeLabel: 'Official API' },
    modelsBreakdown: [{ providerId: 'p', modelId: 'm', windows: { today: { totalTokens: 100, estimatedApiCostUsd: null } } }],
  }, { usagePeriod: 'today' });
  assert.equal(boardHtml.includes('aria-pressed="true"'), true);
  assert.equal(boardHtml.includes('role="tooltip"'), true);
  assert.equal(boardHtml.includes('role="alert"'), true);
  assert.equal(boardHtml.includes('N/A (unpriced)'), true);
  assert.equal(boardHtml.includes('⬇'), false);
  assert.equal(boardHtml.includes('style='), false);
});

test('T-612 IMP-0244: offline catalog provenance, relTol diff, fail-closed RoE & non-bundle plugin allowlist', () => {
  assert.ok(PRIVATE_CATALOG_PREFIXES.includes('auth/'));
  const badCat = validateOfflineModelCatalog({ catalog: { models: [{ id: 'auth/internal', endpoint: '/v1' }] } });
  assert.equal(badCat.ok, false);
  assert.equal(badCat.code, 'PRIVATE_CATALOG_PREFIX_FORBIDDEN');

  const rawGood = JSON.stringify({ models: [{ id: 'm1', price: 1.0 }] });
  const goodSha = crypto.createHash('sha256').update(rawGood, 'utf8').digest('hex');
  assert.equal(validateOfflineModelCatalog({
    catalog: JSON.parse(rawGood),
    rawCatalogText: rawGood,
    lockEntry: { sha256: goodSha, upstreamCommit: '35c00a2' },
  }).shaVerified, true);
  assert.equal(validateOfflineModelCatalog({
    catalog: JSON.parse(rawGood),
    rawCatalogText: rawGood,
    lockEntry: { sha256: '0'.repeat(64), upstreamCommit: '35c00a2' },
  }).code, 'UPSTREAM_LOCK_SHA256_MISMATCH');

  const drift = diffUpstreamModelCatalog([{ id: 'm1', price: 1.0 }], [{ id: 'm1', price: 1.0 + 1e-13 }, { id: 'm2', price: 2 }]);
  assert.equal(drift.reviewOnly, true);
  assert.equal(drift.changes.length, 1); // m1 within relTol=1e-12, m2 added

  // Empty comma-only allowlist stays EMPTY; wildcard blocked unless explicitly allowed
  assert.deepEqual(parseAllowlistCsvFailClosed(',').entries, []);
  assert.equal(parseAllowlistCsvFailClosed('*').code, 'WILDCARD_NOT_ALLOWED');
  assert.equal(parseAllowlistCsvFailClosed('*', { allowWildcard: true }).wildcard, true);

  // Donor roe.py fixes: trailing DNS dot stripped, invalid regex fails loudly, blackout overrides allow
  assert.equal(evaluateRoePolicy({ targetHost: 'agency.gov.', allowlist: ['agency.gov'] }).code, 'DENY_SENSITIVE_TLD');
  assert.equal(evaluateRoePolicy({ targetHost: 'example.com', allowlist: ['example.com'], forbiddenPatterns: ['[invalid'] }).code, 'INVALID_FORBIDDEN_REGEX');
  assert.equal(evaluateRoePolicy({
    targetHost: 'example.com',
    allowlist: ['example.com'],
    blackouts: [{ startUtc: '2027-01-01T10:00:00Z', endUtc: '2027-01-01T11:00:00Z' }],
    nowUtc: '2027-01-01T10:30:00Z',
  }).code, 'DENY_BLACKOUT_WINDOW');

  // Donor plugin_loader.py fix: allowlist applies to standalone non-PluginBundle items too
  const plugRes = evaluatePluginBundleAllowlist([{ id: 'allowed-p' }, { id: 'rogue-standalone' }], 'allowed-p');
  assert.equal(plugRes.ok, false);
  assert.equal(plugRes.allowed.length, 1);
  assert.equal(plugRes.blocked.length, 1);
});

test('T-612 IMP-0245: stdin-secret sidecar IPC, fetch caps, signed updater & backup-before-purge', () => {
  assert.equal(STRICT_SIDECAR_CSP.includes("script-src 'self'"), true);
  const strongSecret = crypto.randomBytes(32).toString('hex');
  assert.equal(validateSidecarBootstrapSecret({ stdinSecret: strongSecret, argv: ['node', 'main.mjs'] }).ok, true);
  assert.equal(validateSidecarBootstrapSecret({ stdinSecret: strongSecret, argv: ['node', `--launch-token=${strongSecret}`] }).code, 'CLI_ARG_SECRET_LEAK_BLOCKED');
  assert.equal(validateSidecarFetchPolicy({ proxyEnabled: true }).code, 'SIDECAR_PROXY_FORBIDDEN');
  assert.equal(validateSidecarFetchPolicy({ redirect: 'follow' }).code, 'SIDECAR_REDIRECT_FORBIDDEN');
  assert.equal(validateSidecarFetchPolicy({ contentLengthBytes: MAX_SIDECAR_STREAM_BYTES + 1 }).code, 'SIDECAR_STREAM_LIMIT_EXCEEDED');

  const sha = 'a'.repeat(64);
  assert.equal(verifySignedUpdaterManifest({ manifest: { version: '1.0.1', sha256: sha }, expectedSha256: sha, signatureVerified: false }).code, 'UPDATER_SIGNATURE_REQUIRED');
  assert.equal(verifySignedUpdaterManifest({ manifest: { version: '1.0.1', sha256: sha }, expectedSha256: sha, signatureVerified: true }).ok, true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t612-'));
  const backupOutDir = path.join(os.tmpdir(), `df-t612-backup-${process.pid}-${Date.now()}`);
  try {
    const plan = planBackupBeforePurgeUninstall({
      workspaceDir: tmpDir,
      backupDir: backupOutDir,
      volumeDir: path.join(tmpDir, 'vol'),
      backupDigestVerified: false,
    });
    assert.deepEqual(plan.phases, ['BACKUP_WORKSPACE', 'VERIFY_BACKUP_DIGEST', 'PURGE_VOLUME']);
    assert.equal(plan.canPurgeNow, false);

    const envFile = path.join(tmpDir, '.env.test');
    const envRes = writeEnvFileAtomic0600(envFile, 'TEST_KEY=1\n');
    assert.equal(envRes.ok, true);
    assert.equal(fs.readFileSync(envFile, 'utf8'), 'TEST_KEY=1\n');
  // Codex Round 1 regression locks
  assert.equal(validateSidecarBootstrapSecret({ stdinSecret: 'not-a-valid-32-byte-secret-format!!', argv: [] }).code, 'BOOTSTRAP_SECRET_TOO_WEAK');
  assert.equal(validateSidecarFetchPolicy({ receivedBytes: MAX_SIDECAR_STREAM_BYTES + 1 }).code, 'SIDECAR_STREAM_LIMIT_EXCEEDED');
  assert.equal(evaluateRoePolicy({
    targetHost: 'example.com',
    allowlist: ['example.com'],
    blackouts: [{ startUtc: '2027-01-01T10:00:00Z', endUtc: '2027-01-01T11:00:00Z' }],
    nowUtc: '',
  }).code, 'INVALID_NOW_UTC');
  assert.equal(planBackupBeforePurgeUninstall({
    workspaceDir: tmpDir,
    backupDir: path.join(tmpDir, 'vol', 'nested-backup'),
    volumeDir: path.join(tmpDir, 'vol'),
    backupDigestVerified: true,
  }).code, 'BACKUP_INSIDE_PURGE_VOLUME_BLOCKED');
  const nullProbe = evaluateFailSoftUnofficialQuota({ pluginId: 'p', probeResult: { ok: true, value: null }, nowUtc: '2027-01-01T00:00:00Z' });
  assert.equal(nullProbe.ok, false);
  assert.equal(nullProbe.degraded, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
