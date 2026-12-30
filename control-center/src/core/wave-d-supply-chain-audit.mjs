/**
 * Pure L1a Wave D Supply-Chain Audit, Call-Analysis Maturity & License Waiver Policy (T-593).
 * Clean-room adaptations of:
 * - google/osv-scanner (DF-REL-38, DF-REL-39, AP-108):
 *   - explicit `disabled: ['all']` overriding stability-map defaults
 *   - conservative surfacing of uncalled CVEs when call-analysis is experimental/disabled
 *   - fail-closed `ERR_OSV_API_FAILED` on ANY upstream API error (including empty Error())
 *   - strict typed waivers (no cross-scope CVE->license bypass), per-license matching,
 *     raw SPDX license preservation alongside `waivedReason` and `markAsUsed` tracking
 */

export const DEFAULT_CALL_ANALYSIS_MATURITY = Object.freeze({
  go: 'stable',
  rust: 'stable',
  js: 'experimental',
  python: 'experimental',
  java: 'experimental',
});

function normalizeEco(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

/**
 * Resolve effective call-analysis states per ecosystem (DF-REL-38).
 * Explicit `disabled: ['all']` overrides both `enabled` and `maturityMap` defaults.
 */
export function resolveCallAnalysisMaturityStates({
  enabled = [],
  disabled = [],
  maturityMap = DEFAULT_CALL_ANALYSIS_MATURITY,
} = {}) {
  const map = maturityMap && typeof maturityMap === 'object' && !Array.isArray(maturityMap)
    ? maturityMap
    : DEFAULT_CALL_ANALYSIS_MATURITY;
  const disabledSet = new Set((Array.isArray(disabled) ? disabled : []).map(normalizeEco).filter(Boolean));
  const enabledSet = new Set((Array.isArray(enabled) ? enabled : []).map(normalizeEco).filter(Boolean));
  const disabledAll = disabledSet.has('all');

  const allEcosystems = new Set([
    ...Object.keys(map).map(normalizeEco).filter(Boolean),
    ...enabledSet,
    ...[...disabledSet].filter((e) => e !== 'all'),
  ]);

  const states = Object.create(null);
  const enabledEcosystems = [];
  const experimentalEcosystems = [];

  for (const eco of allEcosystems) {
    if (disabledAll || disabledSet.has(eco)) {
      states[eco] = 'disabled';
      continue;
    }
    const baseMaturity = Object.prototype.hasOwnProperty.call(map, eco)
      ? normalizeEco(map[eco])
      : 'experimental';
    const effective = baseMaturity === 'stable' ? 'stable' : 'experimental';
    if (effective === 'stable' || enabledSet.has(eco)) {
      states[eco] = effective;
      enabledEcosystems.push(eco);
      if (effective === 'experimental') experimentalEcosystems.push(eco);
    } else {
      states[eco] = 'experimental';
      experimentalEcosystems.push(eco);
    }
  }

  return {
    states,
    disabledAll,
    enabledEcosystems: enabledEcosystems.sort(),
    experimentalEcosystems: experimentalEcosystems.sort(),
  };
}

/**
 * Aggregate vulnerability, call-analysis, and license waiver findings fail-closed (DF-REL-39, AP-108).
 */
export function aggregateSupplyChainAudit({
  packages = [],
  vulns = [],
  licenseAllowlist = [],
  waivers = [],
  callAnalysisStates = {},
  apiError = null,
} = {}) {
  // Fail-closed whenever apiError is present — even empty new Error() or whitespace message.
  if (apiError !== null && apiError !== undefined && apiError !== false) {
    const rawMsg = typeof apiError === 'object' ? (apiError.message ?? '') : String(apiError);
    const msg = String(rawMsg).trim() || 'UPSTREAM_OSV_API_FAILURE';
    return {
      ok: false,
      verdict: 'FAIL',
      errorCode: 'ERR_OSV_API_FAILED',
      apiError: msg,
      totalPackages: Array.isArray(packages) ? packages.length : 0,
      actionableVulnCount: 0,
      uncalledDowngradedCount: 0,
      unwaivedLicenseViolationCount: 0,
      findings: [],
      licenseFindings: [],
      usedWaivers: [],
      unusedWaivers: [],
    };
  }

  if (!Array.isArray(packages) || !Array.isArray(vulns)) {
    return {
      ok: false,
      verdict: 'FAIL',
      errorCode: 'ERR_INVALID_AUDIT_INPUT',
      apiError: null,
      totalPackages: 0,
      actionableVulnCount: 0,
      uncalledDowngradedCount: 0,
      unwaivedLicenseViolationCount: 0,
      findings: [],
      licenseFindings: [],
      usedWaivers: [],
      unusedWaivers: [],
    };
  }

  const allowSet = new Set((Array.isArray(licenseAllowlist) ? licenseAllowlist : []).map((l) => String(l).trim()).filter(Boolean));
  const waiverEntries = (Array.isArray(waivers) ? waivers : [])
    .filter((w) => w && typeof w === 'object')
    .map((w) => {
      const vulnId = String(w.vulnId ?? '').trim();
      const license = String(w.license ?? '').trim();
      // Derive explicit waiver scope so a vuln waiver can NEVER suppress a license finding!
      const scope = vulnId && !license ? 'vuln' : (!vulnId && license ? 'license' : 'invalid');
      return {
        id: String(w.id ?? ''),
        scope,
        packageName: String(w.packageName ?? '').trim(),
        vulnId,
        license,
        reason: String(w.reason ?? '').trim(),
        markAsUsed: false,
      };
    });

  const stateMap = callAnalysisStates && typeof callAnalysisStates === 'object' && !Array.isArray(callAnalysisStates)
    ? callAnalysisStates
    : Object.create(null);

  const findings = [];
  let actionableVulnCount = 0;
  let uncalledDowngradedCount = 0;
  let malformedInputCount = 0;

  for (const v of vulns) {
    if (!v || typeof v !== 'object') {
      malformedInputCount += 1;
      continue;
    }
    const id = String(v.id ?? '').trim();
    const pkgName = String(v.packageName ?? '').trim();
    const eco = normalizeEco(v.ecosystem);
    const ecoState = Object.prototype.hasOwnProperty.call(stateMap, eco)
      ? normalizeEco(stateMap[eco])
      : 'experimental';
    const isUncalled = v.called === false;

    const matchingWaiver = waiverEntries.find(
      (w) => w.scope === 'vuln' && w.vulnId === id && (!w.packageName || w.packageName === pkgName),
    );
    if (matchingWaiver) matchingWaiver.markAsUsed = true;

    let actionable = true;
    let callAnalysisDisposition = 'called_or_unknown';
    if (matchingWaiver) {
      actionable = false;
      callAnalysisDisposition = 'waived';
    } else if (isUncalled && ecoState === 'stable') {
      actionable = false;
      callAnalysisDisposition = 'uncalled_verified';
      uncalledDowngradedCount += 1;
    } else if (isUncalled) {
      actionable = true;
      callAnalysisDisposition = 'unverified_experimental_keep';
    }

    if (actionable) actionableVulnCount += 1;
    findings.push({
      id,
      packageName: pkgName,
      ecosystem: eco,
      callAnalysisState: ecoState,
      called: v.called ?? null,
      actionable,
      callAnalysisDisposition,
      waivedReason: matchingWaiver ? matchingWaiver.reason : null,
    });
  }

  const licenseFindings = [];
  let unwaivedLicenseViolationCount = 0;
  for (const pkg of packages) {
    if (!pkg || typeof pkg !== 'object') {
      malformedInputCount += 1;
      continue;
    }
    const pkgName = String(pkg.name ?? '').trim();
    const rawLicenses = Array.isArray(pkg.licenses)
      ? pkg.licenses.map((l) => String(l))
      : (typeof pkg.license === 'string' && pkg.license.length > 0 ? [pkg.license] : []);

    const normalizedLicenses = rawLicenses.map((l) => l.trim()).filter(Boolean);

    // When an allowlist is active, missing/unknown license metadata is fail-closed.
    if (allowSet.size > 0 && normalizedLicenses.length === 0) {
      unwaivedLicenseViolationCount += 1;
      licenseFindings.push({
        packageName: pkgName,
        rawLicenses,
        disallowedLicenses: ['UNKNOWN'],
        unwaivedLicenses: ['UNKNOWN'],
        waived: false,
        waivedReason: null,
        waivedReasons: [],
      });
      continue;
    }

    const disallowed = allowSet.size > 0
      ? normalizedLicenses.filter((l) => !allowSet.has(l))
      : [];
    if (disallowed.length === 0) continue;

    // Match EACH prohibited license independently so partial waivers cannot hide unrelated licenses!
    const unwaivedLicenses = [];
    const waivedReasons = [];
    for (const lic of disallowed) {
      const waiver = waiverEntries.find(
        (w) => w.scope === 'license' && w.packageName === pkgName && w.license === lic,
      );
      if (waiver) {
        waiver.markAsUsed = true;
        waivedReasons.push({ license: lic, waiverId: waiver.id, reason: waiver.reason });
      } else {
        unwaivedLicenses.push(lic);
      }
    }

    if (unwaivedLicenses.length > 0) unwaivedLicenseViolationCount += unwaivedLicenses.length;

    licenseFindings.push({
      packageName: pkgName,
      rawLicenses,
      disallowedLicenses: disallowed,
      unwaivedLicenses,
      waived: unwaivedLicenses.length === 0,
      waivedReason: waivedReasons.length > 0 ? waivedReasons[0].reason : null,
      waivedReasons,
    });
  }

  const usedWaivers = waiverEntries.filter((w) => w.markAsUsed);
  const unusedWaivers = waiverEntries.filter((w) => !w.markAsUsed);
  const ok = malformedInputCount === 0 && actionableVulnCount === 0 && unwaivedLicenseViolationCount === 0;

  return {
    ok,
    verdict: ok ? 'PASS' : 'FAIL',
    errorCode: malformedInputCount > 0 ? 'ERR_INVALID_AUDIT_RECORD' : null,
    totalPackages: packages.length,
    malformedInputCount,
    actionableVulnCount,
    uncalledDowngradedCount,
    unwaivedLicenseViolationCount,
    findings,
    licenseFindings,
    usedWaivers,
    unusedWaivers,
  };
}
