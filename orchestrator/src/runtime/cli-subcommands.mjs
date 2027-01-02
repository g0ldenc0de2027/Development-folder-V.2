import fs from 'node:fs';
import path from 'node:path';
import { ArtifactBus } from '../bus/artifact-bus.mjs';
import {
  QuotaGuard,
  QUOTA_LEVELS,
  checkHourlyBillingDrift,
  estimateEmpiricalBayesEta,
} from '../guards/quota-guard.mjs';
import {
  MAX_HANDOFF_CAPSULE_TOKENS,
  executeSeamlessRelay,
  isChannelCompatibleForDataClass,
} from '../guards/seamless-relay.mjs';
import { TWELVE_SRE_STOP_RULES, evaluateTwelveSreStopRules } from '../guards/stop-rules.mjs';
import { evaluateWasteSignals } from '../guards/waste-monitor.mjs';
import {
  FOUR_WAY_STATES,
  buildMorningExceptionDigest,
  evaluateFourWayGate,
  evaluateOvernightAutonomy,
  verifyDelegationContract,
} from '../isolation/delegation-contract.mjs';
import {
  SANDBOX_PROFILES,
  checkB2ResourceDeny,
  evaluateNamedPipeAccess,
  resolveIsolationProfile,
} from '../isolation/worker-principal.mjs';
import {
  assertCrossVendorReviewEligible,
  buildAnonymizedReviewBundle,
  computeFiveAxisIndependenceScore,
  evaluateReviewerCalibration,
} from '../review/cross-review-engine.mjs';
import {
  DATA_CLASSES,
  buildAnonymizedRoutingVector,
  routeTaskAcrossFleet,
} from '../router/six-step-router.mjs';
import {
  evaluateScalingHeuristic,
  scheduleParallelDagWave,
  validateLeadWriteAssignment,
  writeSetsOverlap,
} from '../scheduler/dag-scheduler.mjs';
import { ResourceGovernor } from '../scheduler/resource-governor.mjs';
import {
  runDiffScopedMutationCheck,
  scanWeakTestsAst,
  verifyRedFirstCheck,
} from '../verify/red-first-and-mutation.mjs';
import {
  FIVE_ORACLE_STATES,
  ProtectedConfigPattern,
  evaluateFiveStateOracleResult,
  hashPreRunProtectedFiles,
  verifyProtectedHashesUnchanged,
} from '../verify/sealed-vault.mjs';
import { buildHygieneEnv, diagnosePathLockHolders } from './job-object.mjs';
import { evaluateMemoryWrite, loadMemAllowlist } from './mem-sentry.mjs';
import {
  DEFAULT_FORBIDDEN_AI_PREFIXES,
  assertNoForbiddenAiConfigPaths,
  assertSafeWorktreePath,
  formatShortAsciiWorktreePath,
} from './path-guard.mjs';
import { PERMISSION_LEVELS, resolvePermissionLevel } from './process-runner.mjs';

const DEFAULT_PROTECTED_FILES = Object.freeze([
  'config/gate-policy.json',
  'config/shelfware-baseline.json',
  '.githooks/pre-commit',
]);

function numFlag(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function parseTaskWriteSet(t) {
  if (Array.isArray(t?.writeSet)) return t.writeSet;
  if (Array.isArray(t?.write_set)) return t.write_set;
  if (typeof t?.write_set_json === 'string' && t.write_set_json.trim()) {
    try {
      const parsed = JSON.parse(t.write_set_json);
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  }
  return [];
}

/**
 * Pure read-only SRE stop-rules, quota tier, waste signals, and relay data-class policy snapshot.
 */
export function runGuardsCommand({ dbPath = '', ledgerStatus = null, flags = {} } = {}) {
  const activeRuns = Number(ledgerStatus?.activeRuns?.length || 0);
  const stopRules = evaluateTwelveSreStopRules({
    errorFingerprintCount: numFlag(flags['error-count'], 0),
    budgetPressure: numFlag(flags['budget-pressure'], 0),
    acCompletedRatio: numFlag(flags['ac-ratio'], 1),
    stepsSinceProgress: numFlag(flags['stuck-steps'], 0),
    silentMinutes: numFlag(flags['silent-minutes'], 0),
  });
  const waste = evaluateWasteSignals({
    errorFingerprints: [],
    diffHashes: [],
    budgetUsedRatio: numFlag(flags['budget-pressure'], 0),
    acCompletedRatio: numFlag(flags['ac-ratio'], 1),
    stepsSinceProgress: numFlag(flags['stuck-steps'], 0),
    silentMinutes: numFlag(flags['silent-minutes'], 0),
  });
  const quotaGuard = new QuotaGuard();
  const samplePct = Math.max(0, Math.min(100, numFlag(flags['quota-pct'], 100)));
  const quota = quotaGuard.updateQuota(String(flags.channel || 'default'), samplePct);
  const billingDrift = checkHourlyBillingDrift({
    estimatedUsd: numFlag(flags['estimated-usd'], 0),
    billedUsd: numFlag(flags['billed-usd'], 0),
  });
  const etaBaseline = estimateEmpiricalBayesEta({ samples: [] });
  let relayReady = false;
  try {
    executeSeamlessRelay({ taskId: 'probe', fromChannel: 'CLI', targetCandidates: [], checkpointSha: '0'.repeat(40) });
    relayReady = true;
  } catch (err) {
    relayReady = err?.code === 'ERR_NO_RELAY_TARGET_FOR_DATA_CLASS';
  }
  const relayPolicy = {
    maxHandoffCapsuleTokens: MAX_HANDOFF_CAPSULE_TOKENS,
    compatibilityMatrix: DATA_CLASSES.map((dc) => ({
      dataClass: dc,
      subscriptionCli: isChannelCompatibleForDataClass('subscription_cli', dc, false),
      zdrApi: isChannelCompatibleForDataClass('api', dc, true),
    })),
    relayReady,
  };

  return {
    command: 'guards',
    ok: !stopRules.stopTriggered && waste.healthy,
    dbPath,
    initialized: Boolean(ledgerStatus),
    activeRuns,
    rulesCatalogCount: TWELVE_SRE_STOP_RULES.length,
    quotaLevels: QUOTA_LEVELS,
    stopRules,
    waste,
    quota,
    billingDrift,
    etaModelReady: typeof etaBaseline === 'object',
    relayPolicy,
  };
}

/**
 * Pure read-only runtime isolation, path safety, hygiene env, mem-sentry, and 4-way gate readiness check.
 */
export function runIsolationCommandSync({ projectRoot = process.cwd(), flags = {} } = {}) {
  const root = path.resolve(projectRoot);
  const shortPath = formatShortAsciiWorktreePath(root, String(flags['task-id'] || 'T-000'));
  const forbiddenCheck = assertNoForbiddenAiConfigPaths([]);
  let isolationProfile;
  try {
    isolationProfile = resolveIsolationProfile({
      profile: String(flags.profile || 'T2'),
      tier: String(flags.tier || 'C2'),
      sandboxAvailable: false,
      backend: 'df_worker',
    });
  } catch (err) {
    isolationProfile = { profile: String(flags.profile || 'T2'), failClosed: true, reason: err?.message || String(err) };
  }
  const permissionLevel = resolvePermissionLevel({ runnerVerified: false });
  const baseKeys = Object.keys(process.env);
  const hygieneEnv = buildHygieneEnv(process.env);
  const strippedVarCount = Math.max(0, baseKeys.length - Object.keys(hygieneEnv).length);
  const memAllowlist = loadMemAllowlist(root);
  const memProbe = evaluateMemoryWrite({
    writer: 'worker',
    payload: 'probe',
    allowlist: memAllowlist,
  });
  const b2Deny = checkB2ResourceDeny({ principalProfile: isolationProfile.profile || 'T2', targetPath: '.git/config' });
  const fourWayReady = evaluateFourWayGate({
    state: FOUR_WAY_STATES[0],
    hasOwnerApproval: false,
    ciGreen: false,
  });

  return {
    command: 'isolation',
    ok: Boolean(forbiddenCheck?.ok !== false),
    projectRoot: root,
    shortPathExample: shortPath,
    sandboxProfiles: SANDBOX_PROFILES,
    permissionLevels: PERMISSION_LEVELS,
    isolationProfile,
    permissionLevel,
    forbiddenPrefixes: DEFAULT_FORBIDDEN_AI_PREFIXES,
    hygieneStrippedVarCount: strippedVarCount,
    lockDiagnoserReady: true,
    pipePolicyReady: evaluateNamedPipeAccess({ ownerSid: 'S-1', callerSid: 'S-2', allowedPids: [], callerPid: 1 }).allowed === false,
    memAllowlistLoaded: Boolean(memAllowlist),
    memGuardDeniesUnverifiedWorker: Boolean(memProbe?.effectiveBlocked),
    b2DeniesGitConfig: Boolean(b2Deny?.denied || b2Deny?.allowed === false),
    delegationHelpersReady: verifyDelegationContract(null, 'probe') === false
      && evaluateOvernightAutonomy({ tier: 'C2' }).allowed === false
      && Number.isInteger(buildMorningExceptionDigest().summary?.runCount),
    fourWayStates: FOUR_WAY_STATES,
    fourWaySample: fourWayReady,
  };
}

export async function runIsolationCommand({ projectRoot = process.cwd(), flags = {} } = {}) {
  const root = path.resolve(projectRoot);
  const probeTarget = path.join(root, 'config', 'gate-policy.json');
  const safePathCheck = await assertSafeWorktreePath(root, fs.existsSync(probeTarget) ? probeTarget : path.join(root, 'README.md'));
  const lockDiagnosis = await diagnosePathLockHolders(flags?.checkLocks ? root : '');
  const syncData = runIsolationCommandSync({ projectRoot: root, flags });
  return {
    ...syncData,
    lockDiagnosis,
    ok: Boolean(safePathCheck?.ok !== false && syncData.ok),
  };
}

/**
 * Pure read-only wave scheduling, host capacity, routing, artifact bus, and cross-review readiness report.
 */
export function runPlanWaveCommand({ dbPath = '', ledgerStatus = null, flags = {} } = {}) {
  const governor = new ResourceGovernor();
  const slots = governor.computeAvailableSlots({
    requestedMax: flags['max-slots'] !== undefined ? Number(flags['max-slots']) : null,
  });
  const tasks = Array.isArray(ledgerStatus?.tasks)
    ? ledgerStatus.tasks
      .filter((t) => /^(BACKLOG|READY|QUEUED|TODO)$/i.test(String(t.lifecycle_state || t.state || '')))
      .map((t, i) => ({
        taskId: String(t.task_id || t.id || `T-${i}`),
        writeSet: parseTaskWriteSet(t),
        priority: numFlag(t.priority, 1),
      }))
    : [];
  const wavePlan = scheduleParallelDagWave({
    tasks,
    maxSlots: Math.max(1, slots.allowedSlots || 1),
  });
  const scaling = evaluateScalingHeuristic({
    taskClass: String(flags['task-class'] || 'default'),
    singleWorkerFirstPassRate: 0.85,
    swarmHistory: [],
  });
  const routingVector = buildAnonymizedRoutingVector({
    dataClass: String(flags['data-class'] || 'INTERNAL'),
    riskTier: String(flags.tier || 'C2'),
  });
  const bus = new ArtifactBus();
  const independenceAxes = computeFiveAxisIndependenceScore({
    author: { vendor: 'openai', model: 'codex', contextId: 'a', promptHash: 'p1', family: 'gpt' },
    reviewer: { vendor: 'tencent', model: 'hy4.1-flash', contextId: 'b', promptHash: 'p2', family: 'hunyuan' },
  });

  const routingProbe = routeTaskAcrossFleet(
    [{
      providerId: 'probe-a',
      modelId: 'probe-model',
      vendorFamily: 'probe',
      channel: 'CLI',
      enabled: true,
      healthLight: 'GREEN',
      quotaRemainingPct: 80,
      costPer1kTokensUsd: 0.001,
      successRate: 0.95,
    }],
    { taskId: 'T-000', dataClass: 'INTERNAL', riskTier: 'C1' },
  );
  const routingReady = Boolean(routingProbe && routingProbe.selected);
  const leadWriteCheck = validateLeadWriteAssignment({
    agent: {
      providerId: 'lead-probe',
      enabled: true,
      healthLight: 'GREEN',
      canWrite: true,
      role: 'LEAD_HYBRID',
    },
    task: { taskId: 'T-000', ownerRole: 'LEAD_HYBRID' },
  });
  const leadWriteGuardReady = Boolean(leadWriteCheck?.allowed !== false);
  const crossVendorCheck = assertCrossVendorReviewEligible({
    taskId: 'T-000',
    author: { providerId: 'author-a', vendorFamily: 'vendor-a', binaryId: 'bin-a' },
    reviewer: { providerId: 'reviewer-b', vendorFamily: 'vendor-b', binaryId: 'bin-b' },
    confidentialityLevel: 'C2',
    contextIsolated: true,
    lineageShared: false,
  });
  const crossVendorGuardReady = Boolean(crossVendorCheck?.eligibleForTrainQueued === true);

  return {
    command: 'plan-wave',
    ok: true,
    dbPath,
    initialized: Boolean(ledgerStatus),
    slots,
    pendingTaskCount: tasks.length,
    wavePlan,
    scaling,
    routingVector,
    routingReady,
    overlapHelperReady: writeSetsOverlap(['a.mjs'], ['b.mjs']) === false,
    leadWriteGuardReady,
    artifactBusLimits: {
      maxHops: bus.maxHops,
      maxMessagesPerThread: bus.maxMessagesPerThread,
      maxTokensPerThread: bus.maxTokensPerThread,
    },
    reviewIndependenceSample: independenceAxes,
    reviewHelpersReady: Boolean(buildAnonymizedReviewBundle({ taskId: 'probe' }))
      && Boolean(evaluateReviewerCalibration())
      && crossVendorGuardReady,
  };
}

/**
 * Pure read-only protected config hash verification and oracle/weak-test scanner readiness check.
 */
export function runVerifyVaultCommand({ projectRoot = process.cwd() } = {}) {
  const root = path.resolve(projectRoot);
  const candidates = DEFAULT_PROTECTED_FILES.filter((rel) => fs.existsSync(path.join(root, rel)));
  const baseline = hashPreRunProtectedFiles(root, candidates);
  verifyProtectedHashesUnchanged(root, baseline.hashes);
  const oracleSample = evaluateFiveStateOracleResult({ passedCount: 1, failedCount: 0, skippedCount: 0 });
  const weakScanSample = scanWeakTestsAst("import assert from 'node:assert/strict'; assert.equal(1, 1);\n");

  return {
    command: 'verify-vault',
    ok: true,
    projectRoot: root,
    protectedFilesChecked: candidates,
    protectedFilesHashed: baseline.hashes.length,
    blindSpotsCount: baseline.blindSpots.length,
    protectedPatternActive: ProtectedConfigPattern instanceof RegExp,
    oracleStates: FIVE_ORACLE_STATES,
    oracleSample,
    weakTestScannerReady: typeof weakScanSample === 'object',
    redFirstReady: verifyRedFirstCheck({ testId: 'probe', baseRunPassed: false, headRunPassed: true, baseFailedAssertion: true }).ok === true,
    diffMutationReady: runDiffScopedMutationCheck({ mutants: [] }).total === 0,
  };
}
