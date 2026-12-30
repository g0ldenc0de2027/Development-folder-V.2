import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DTCG_COLOR_SPACES,
  createImmutableVisualDiffSnapshot,
  lintDtcgCompositeColorTokens,
  validateVisualDiffStructuredReport,
} from '../src/core/design-studio-craft.mjs';
import {
  DEFAULT_CALL_ANALYSIS_MATURITY,
  aggregateSupplyChainAudit,
  resolveCallAnalysisMaturityStates,
} from '../src/core/wave-d-supply-chain-audit.mjs';
import * as validateExports from '../design-system/validate.mjs';
import { buildWaveDDesignVisualDiagnostics } from '../src/modules/design-system.mjs';
import { buildWaveDSupplyChainDiagnostics } from '../src/modules/spec-gate-security.mjs';

test('T-593 DTCG composite color tokens, alias cycles & logical CSS lint (DF-UI-26, DF-UI-27, AP-105)', () => {
  assert.equal(DTCG_COLOR_SPACES.length, 16);
  assert.equal(new Set(DTCG_COLOR_SPACES).size, 16);
  assert.equal(validateExports.DTCG_COLOR_SPACES.length, 16);

  const clean = lintDtcgCompositeColorTokens([
    { name: 'brand.bg', value: { colorSpace: 'oklch', components: [0.65, 0.08, 220], alpha: 0.9 } },
    { name: 'brand.fg', value: '{brand.bg}', cssProperty: 'margin-inline-start' },
    { name: 'legacy.skip', value: '#11223344' },
  ], { targetColorSpace: 'oklch', ignoreGlobs: ['legacy.*'] });
  assert.equal(clean.ok, true);
  assert.equal(clean.checkedCount, 2);
  assert.equal(clean.ignoredCount, 1);

  const bad = lintDtcgCompositeColorTokens([
    { name: 'bad.hex8', value: '#112233ff' },
    { name: 'bad.alpha', value: { colorSpace: 'oklch', components: [0.5, 0.1, 200], alpha: 1.5 } },
    { name: 'bad.space', value: { colorSpace: 'cmyk', components: [0, 0, 0] } },
    { name: 'drift.space', value: { colorSpace: 'srgb', components: [0.2, 0.3, 0.4] } },
    { name: 'raw.hex', value: '#abcdef' },
    { name: 'alias.missing', value: '{does.not.exist}' },
    { name: 'cyc.a', value: '{cyc.b}' },
    { name: 'cyc.b', value: '{cyc.a}' },
    { name: 'css.phys', value: '{brand.bg}', cssProperty: 'left' },
    { name: 'css.align', value: '{brand.bg}', cssProperty: 'text-align', cssValue: 'right' },
    { name: 'brand.bg', value: { colorSpace: 'oklch', components: [0.5, 0.05, 180] } },
  ], { targetColorSpace: 'oklch', allowLegacyHex: false });

  assert.equal(bad.ok, false);
  const codes = new Set(bad.issues.map((i) => i.code));
  assert.ok(codes.has('ERR_HEX8_FORBIDDEN'));
  assert.ok(codes.has('ERR_INVALID_ALPHA'));
  assert.ok(codes.has('ERR_UNKNOWN_COLOR_SPACE'));
  assert.ok(codes.has('ERR_COLOR_SPACE_DRIFT'));
  assert.ok(codes.has('ERR_LEGACY_HEX_TOKEN'));
  assert.ok(codes.has('ERR_MISSING_ALIAS_TARGET'));
  assert.ok(codes.has('ERR_ALIAS_CYCLE'));
  assert.ok(codes.has('ERR_PHYSICAL_CSS_PROPERTY'));
  const cycles = bad.issues.filter((i) => i.code === 'ERR_ALIAS_CYCLE');
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0].cycle.length, 3);

  // Ignored intermediate node must NOT hide a reachable alias cycle; duplicate names & malformed refs fail!
  const hiddenCycle = lintDtcgCompositeColorTokens([
    { name: 'a', value: '{ign.mid}' },
    { name: 'ign.mid', value: '{b}' },
    { name: 'b', value: '{a}' },
    { name: 'dup', value: { colorSpace: 'oklch', components: [0.5, 0.05, 100] } },
    { name: 'dup', value: { colorSpace: 'oklch', components: [0.6, 0.05, 100] } },
    { name: 'malformed.ref', value: '{unclosed' },
    { name: 'missing.comp', value: { colorSpace: 'oklch' } },
    { name: 'nan.comp', value: { colorSpace: 'oklch', components: [0.5, Number.NaN, 10] } },
  ], { targetColorSpace: 'not-a-space', ignoreGlobs: ['ign.*'] });
  const hiddenCodes = new Set(hiddenCycle.issues.map((i) => i.code));
  assert.ok(hiddenCodes.has('ERR_ALIAS_CYCLE'));
  assert.ok(hiddenCodes.has('ERR_DUPLICATE_TOKEN_NAME'));
  assert.ok(hiddenCodes.has('ERR_MALFORMED_ALIAS_REF'));
  assert.ok(hiddenCodes.has('ERR_INVALID_COMPONENTS'));
  assert.ok(hiddenCodes.has('ERR_UNKNOWN_TARGET_COLOR_SPACE'));
});

test('T-593 structured visual diff & immutable digest-gated snapshot (DF-UI-28, DF-CAL-31, AP-106)', () => {
  const validArtifact = 'rendered-visual-diff-payload';
  const validDigest = '343652e655f63b7ff2921e4484d9575fd960880cc0994f4772771f0e61c5ef56';
  const validDiff = {
    status: 'complete',
    entries: [
      { type: 'LayoutShift', elementId: 'hero-card', deltaX: 0, deltaY: 2, deltaWidth: 0, deltaHeight: 0 },
      { type: 'WordChange', regionId: 'cta-label', beforeHash: 'aaa', afterHash: 'bbb', wordDeltaCount: 1 },
    ],
  };

  const rep = validateVisualDiffStructuredReport(validDiff);
  assert.equal(rep.ok, true);
  assert.equal(rep.layoutShiftCount, 1);
  assert.equal(rep.wordChangeCount, 1);

  const sparseArr = new Array(2);
  sparseArr[0] = { type: 'LayoutShift', elementId: 'ok', deltaX: 0, deltaY: 0, deltaWidth: 0, deltaHeight: 0 };
  assert.equal(validateVisualDiffStructuredReport({ status: 'complete', entries: null }).ok, false);
  assert.equal(validateVisualDiffStructuredReport({ status: 'complete', entries: {} }).ok, false);
  assert.equal(validateVisualDiffStructuredReport({ status: 'complete', entries: sparseArr }).ok, false);

  const badRep = validateVisualDiffStructuredReport({
    entries: [
      { type: 'LayoutShift', elementId: 'x', deltaX: Number.NaN, deltaY: 0, deltaWidth: 0, deltaHeight: 0 },
      { type: 'WordChange', regionId: 'r', beforeHash: 'a', afterHash: '', wordDeltaCount: -1 },
      { type: 'UnknownKind' },
    ],
  });
  assert.equal(badRep.ok, false);
  assert.equal(badRep.issues.length, 3);

  const sharedIds = ['hero-card', 'cta-label'];
  const mutableIgnore = { ignoredIds: sharedIds, backupIds: sharedIds, note: 'initial' };
  const snap = createImmutableVisualDiffSnapshot({
    diff: validDiff,
    ignoreConfig: mutableIgnore,
    artifactDigest: validDigest,
    digestVerifiedByCaller: true,
  });
  assert.equal(snap.earlyExitAllowed, true);
  assert.equal(snap.digestVerified, true);
  assert.equal(snap.ignoredChangeCount, 2);
  assert.equal(snap.unignoredChangeCount, 0);
  // Shared acyclic reference preserved instead of corrupted to null!
  assert.deepEqual(snap.ignored.backupIds, ['hero-card', 'cta-label']);

  // Real SHA-256 mismatch MUST block early exit even when digest has valid 64-hex format!
  const wrongArtifact = createImmutableVisualDiffSnapshot({
    diff: validDiff,
    ignoreConfig: mutableIgnore,
    artifactDigest: validDigest,
    artifactContent: validArtifact,
  });
  assert.equal(wrongArtifact.digestFormatValid, true);
  assert.equal(wrongArtifact.digestVerified, false);
  assert.equal(wrongArtifact.earlyExitAllowed, false);
  assert.ok(wrongArtifact.blockingReasons.includes('ERR_ARTIFACT_DIGEST_UNVERIFIED'));

  // Mutating caller ignoreConfig after snapshot must NOT affect frozen snapshot (AP-106).
  mutableIgnore.ignoredIds.push('extra-id');
  mutableIgnore.note = 'mutated';
  assert.deepEqual(snap.ignored.ignoredIds, ['hero-card', 'cta-label']);
  assert.equal(snap.ignored.note, 'initial');
  assert.throws(() => { snap.ignored.note = 'hack'; }, TypeError);

  const noDigest = createImmutableVisualDiffSnapshot({ diff: validDiff, ignoreConfig: mutableIgnore, artifactDigest: '' });
  assert.equal(noDigest.earlyExitAllowed, false);
  assert.ok(noDigest.blockingReasons.includes('ERR_MISSING_ARTIFACT_DIGEST'));

  const nullEntriesSnap = createImmutableVisualDiffSnapshot({ diff: { status: 'complete', entries: null }, ignoreConfig: {}, artifactDigest: validDigest, digestVerifiedByCaller: true });
  assert.equal(nullEntriesSnap.earlyExitAllowed, false);

  const incomplete = createImmutableVisualDiffSnapshot({ diff: { status: 'running', entries: [] }, ignoreConfig: {}, artifactDigest: validDigest, digestVerifiedByCaller: true });
  assert.equal(incomplete.earlyExitAllowed, false);
  assert.ok(incomplete.blockingReasons.includes('ERR_DIFF_NOT_COMPLETE'));

  const unignored = createImmutableVisualDiffSnapshot({ diff: validDiff, ignoreConfig: { ignoredIds: [] }, artifactDigest: validDigest, digestVerifiedByCaller: true });
  assert.equal(unignored.earlyExitAllowed, false);
  assert.ok(unignored.blockingReasons.includes('ERR_UNIGNORED_CHANGES'));

  const diag = buildWaveDDesignVisualDiagnostics({
    diff: validDiff,
    ignoreConfig: { ignoredIds: ['hero-card', 'cta-label'] },
    artifactDigest: validDigest,
    digestVerifiedByCaller: true,
  });
  assert.equal(diag.colorSpaceCount, 16);
  assert.equal(diag.diffSnapshot.earlyExitAllowed, true);
});

test('T-593 call-analysis maturity, fail-closed OSV audit & license waivers (DF-REL-38, DF-REL-39, AP-108)', () => {
  assert.equal(DEFAULT_CALL_ANALYSIS_MATURITY.go, 'stable');
  assert.equal(DEFAULT_CALL_ANALYSIS_MATURITY.js, 'experimental');

  const disabledAll = resolveCallAnalysisMaturityStates({ enabled: ['go', 'js'], disabled: ['all'] });
  assert.equal(disabledAll.disabledAll, true);
  assert.equal(disabledAll.states.go, 'disabled');
  assert.equal(disabledAll.states.js, 'disabled');
  assert.equal(disabledAll.enabledEcosystems.length, 0);

  const defaultStates = resolveCallAnalysisMaturityStates({ enabled: ['go', 'js'] });
  assert.equal(defaultStates.states.go, 'stable');
  assert.equal(defaultStates.states.js, 'experimental');

  const failedApi = aggregateSupplyChainAudit({
    packages: [{ name: 'pkg-a', licenses: ['MIT'] }],
    apiError: new Error('OSV 503 upstream timeout'),
  });
  assert.equal(failedApi.ok, false);
  assert.equal(failedApi.verdict, 'FAIL');
  assert.equal(failedApi.errorCode, 'ERR_OSV_API_FAILED');
  assert.equal(aggregateSupplyChainAudit({ packages: [], apiError: new Error() }).errorCode, 'ERR_OSV_API_FAILED');
  assert.equal(aggregateSupplyChainAudit({ packages: [], apiError: '   ' }).errorCode, 'ERR_OSV_API_FAILED');

  // Cross-scope CVE waiver MUST NOT waive prohibited license; partial license waiver MUST leave 2nd license unwaived!
  const crossScope = aggregateSupplyChainAudit({
    packages: [{ name: 'pkg-dual', licenses: ['GPL-3.0-only', 'AGPL-3.0-only'] }],
    vulns: [{ id: 'CVE-X', packageName: 'pkg-dual', ecosystem: 'js', called: true }],
    licenseAllowlist: ['MIT'],
    waivers: [
      { id: 'W-CVE', packageName: 'pkg-dual', vulnId: 'CVE-X', reason: 'mitigated' },
      { id: 'W-GPL', packageName: 'pkg-dual', license: 'GPL-3.0-only', reason: 'cli-only' },
    ],
    callAnalysisStates: defaultStates.states,
  });
  assert.equal(crossScope.ok, false);
  assert.equal(crossScope.licenseFindings[0].waived, false);
  assert.deepEqual(crossScope.licenseFindings[0].unwaivedLicenses, ['AGPL-3.0-only']);

  const unknownLic = aggregateSupplyChainAudit({
    packages: [{ name: 'pkg-nolic', licenses: [] }],
    licenseAllowlist: ['MIT'],
  });
  assert.equal(unknownLic.ok, false);
  assert.equal(unknownLic.licenseFindings[0].disallowedLicenses[0], 'UNKNOWN');
  assert.equal(aggregateSupplyChainAudit({ packages: null, vulns: [] }).errorCode, 'ERR_INVALID_AUDIT_INPUT');

  const audit = aggregateSupplyChainAudit({
    packages: [
      { name: 'pkg-mit', licenses: ['MIT'] },
      { name: 'pkg-gpl', licenses: ['GPL-3.0-only', 'MIT'] },
    ],
    vulns: [
      { id: 'CVE-GO-1', packageName: 'mod-go', ecosystem: 'go', called: false },
      { id: 'CVE-JS-1', packageName: 'mod-js', ecosystem: 'js', called: false },
    ],
    licenseAllowlist: ['MIT', 'Apache-2.0'],
    waivers: [
      { id: 'W-1', packageName: 'pkg-gpl', license: 'GPL-3.0-only', reason: 'isolated-cli-only' },
      { id: 'W-UNUSED', packageName: 'pkg-old', vulnId: 'CVE-OLD', reason: 'legacy' },
    ],
    callAnalysisStates: defaultStates.states,
  });

  assert.equal(audit.ok, false);
  assert.equal(audit.uncalledDowngradedCount, 1);
  assert.equal(audit.actionableVulnCount, 1);
  assert.equal(audit.findings.find((f) => f.id === 'CVE-GO-1').callAnalysisDisposition, 'uncalled_verified');
  assert.equal(audit.findings.find((f) => f.id === 'CVE-JS-1').callAnalysisDisposition, 'unverified_experimental_keep');
  assert.equal(audit.licenseFindings[0].waived, true);
  assert.deepEqual(audit.licenseFindings[0].rawLicenses, ['GPL-3.0-only', 'MIT']);
  assert.equal(audit.licenseFindings[0].waivedReason, 'isolated-cli-only');
  assert.equal(audit.usedWaivers.length, 1);
  assert.equal(audit.usedWaivers[0].id, 'W-1');
  assert.equal(audit.unusedWaivers.length, 1);
  assert.equal(audit.unusedWaivers[0].id, 'W-UNUSED');

  const diag = buildWaveDSupplyChainDiagnostics({
    disabled: ['all'],
    packages: [{ name: 'pkg-go', licenses: ['MIT'] }],
    vulns: [{ id: 'CVE-GO-2', packageName: 'pkg-go', ecosystem: 'go', called: false }],
    licenseAllowlist: ['MIT'],
  });
  assert.equal(diag.maturity.disabledAll, true);
  assert.equal(diag.audit.actionableVulnCount, 1);
  assert.equal(diag.audit.findings[0].callAnalysisDisposition, 'unverified_experimental_keep');
});
