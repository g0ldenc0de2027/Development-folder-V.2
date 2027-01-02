import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { A2aClient, signAgentCard, verifyAgentCard } from '../adapters/a2a-client.mjs';
import {
  CONFIRMATION_POLICIES,
  CONTRACT_SCHEMAS,
  evaluateConfirmationPolicy,
  validateContractInterface,
} from '../adapters/acp-client.mjs';
import {
  DEFAULT_INSTRUCTION_BYTE_LIMIT,
  NINE_CHANNELS,
  enforceInstructionByteLimit,
} from '../adapters/api-gateway.mjs';
import {
  SEVEN_CONFORMANCE_FIXTURES,
  runSevenFixtureConformance,
} from '../adapters/conformance-runner.mjs';
import {
  CredentialBroker,
  MAX_PIPE_FRAME_BYTES,
  MAX_PIPE_REPLAY_WINDOW,
  createNamedPipeBrokerGuard,
  generateDrEd25519KeyPair,
  isRestrictedIpAddress,
  reconcileGitCasRef,
  sealSecretEnvelope,
  signDrSnapshotEd25519,
  unsealSecretEnvelope,
  verifyDrSnapshotEd25519,
} from '../adapters/credential-broker.mjs';
import { McpHub, computeMcpToolHash } from '../adapters/mcp-hub.mjs';
import {
  buildContractsLock,
  evaluateAmbiguityBreaker,
  extractRepoMap,
  verifyContractsLock,
} from '../context/repo-map.mjs';
import { evaluatePairedContextRuns } from '../eval/paired-context-eval.mjs';
import { routeDeterministicReaction } from '../merge-train/reactions.mjs';
import {
  MAX_PR_FILES_GITHUB_CEILING,
  MergePermitRegistry,
  createDefaultBatchTestRunner,
  runBisectingMergeTrain,
} from '../merge-train/refinery.mjs';
import { buildTargetedReturnPacket } from '../review/targeted-return.mjs';
import { CR_CLASSIFICATIONS, CrEngine } from '../scheduler/cr-engine.mjs';
import {
  SKILL_STAGES,
  SKILL_TIERS,
  SkillLifecycleRegistry,
} from '../skills/skill-lifecycle.mjs';
import { scanSkillBundle } from '../skills/skill-scanner.mjs';
import { AuditTailLedger } from '../telemetry/audit-tail.mjs';
import {
  OTEL_ATTRIBUTE_ALLOWLIST,
  SEVEN_CORRELATION_FIELDS,
  buildSanitizedGenAiSpan,
  exportOtelSpan,
} from '../telemetry/otel-exporter.mjs';
import { WatchdogSupervisor, resolveGovernanceRoleScope } from '../watchdog/supervisor-tiers.mjs';
import {
  intersectCapabilities,
  probeAppContainerSandbox,
  unionCapabilities,
} from './appcontainer-sandbox.mjs';
import { formatCommitTrailers, parseCommitTrailers } from './pull-git.mjs';
import {
  SHARED_CAS_ENV_KEYS,
  SUPPORTED_STACKS,
  buildWorktreeStackEnv,
  listDaemonCleanupHints,
} from './stack-provisioner.mjs';

/**
 * Pure read-only readiness snapshot for A2A, ACP, 9-channel API gateway, conformance, credential broker & MCP hub.
 */
export function runAdaptersCommand() {
  const sampleCard = {
    id: 'df-probe',
    name: 'DF Probe',
    capabilities: [],
    expiresAtUtc: new Date(Date.now() + 60_000).toISOString(),
  };
  const sampleSigned = signAgentCard(sampleCard, 'df-read-only-probe-key');
  const cardOk = Boolean(verifyAgentCard(sampleSigned, 'df-read-only-probe-key'));
  const policySample = evaluateConfirmationPolicy({ policy: 'ConfirmRisky', risk: 'high' });
  const instrSample = enforceInstructionByteLimit('ok', DEFAULT_INSTRUCTION_BYTE_LIMIT);
  const hashSample = computeMcpToolHash({ name: 'probe', description: 'read-only', inputSchema: {} });

  let acpValidatorReady = false;
  try { validateContractInterface('__probe__', null); } catch (err) { acpValidatorReady = err?.code === 'ERR_UNKNOWN_CONTRACT'; }
  const brokerProbe = new CredentialBroker();
  const pipeGuard = createNamedPipeBrokerGuard({
    pipeName: '\\\\.\\pipe\\df-control-probe',
    ownerSid: 'S-1-5-21-1000-2000-3000-1001',
    expectedClientPid: process.pid,
    clientPid: process.pid,
  });
  const pipeFrameOk = pipeGuard.validateFrame({ requestId: 'probe-1', seq: 1, payload: { ok: true } }).ok === true;
  const casProbe = reconcileGitCasRef({
    refName: 'refs/df/probe',
    expectedOldOid: '0'.repeat(40),
    targetNewOid: '1'.repeat(40),
    currentOid: '1'.repeat(40),
  });
  const drKeys = generateDrEd25519KeyPair();
  const drSnap = { kind: 'probe', v: 1 };
  const drSig = signDrSnapshotEd25519(drSnap, drKeys.privateKey);
  const drVerifyOk = verifyDrSnapshotEd25519(drSnap, drSig, drKeys.publicKey);
  const ephemeralEnvelopeKey = crypto.randomBytes(32).toString('hex');
  const sealed = sealSecretEnvelope('ephemeral-token', { envelopeKey: ephemeralEnvelopeKey });
  const unsealOk = unsealSecretEnvelope(sealed, { envelopeKey: ephemeralEnvelopeKey }) === 'ephemeral-token' && JSON.stringify(sealed) === '"<dpapi-sealed>"';
  const hubProbe = new McpHub();
  const probeTool = { name: 'probe', description: 'read-only', inputSchema: {} };
  hubProbe.pinTool('probe', probeTool);
  const a2aProbe = new A2aClient();

  return {
    command: 'adapters',
    ok: Boolean(cardOk && isRestrictedIpAddress('169.254.169.254') && hashSample && pipeFrameOk && casProbe.status === 'ALREADY_APPLIED' && drVerifyOk && unsealOk),
    channelsCount: NINE_CHANNELS.length,
    channels: NINE_CHANNELS,
    confirmationPolicies: CONFIRMATION_POLICIES,
    confirmationPolicySample: policySample,
    acpSchemasCount: Object.keys(CONTRACT_SCHEMAS || {}).length,
    acpValidatorReady,
    conformanceFixturesCount: SEVEN_CONFORMANCE_FIXTURES.length,
    conformanceRunnerReady: false,
    conformanceProbeMode: 'requires_async',
    instructionByteLimit: DEFAULT_INSTRUCTION_BYTE_LIMIT,
    instructionSampleOk: Boolean(instrSample),
    ssrfBlocksMetadata: isRestrictedIpAddress('169.254.169.254'),
    credentialBrokerReady: brokerProbe.sweepExpiredLeases() === 0 && Boolean(brokerProbe.getProxyAuthToken()),
    brokerSecurityControls: {
      pipeMaxFrameBytes: MAX_PIPE_FRAME_BYTES,
      pipeReplayWindow: MAX_PIPE_REPLAY_WINDOW,
      pipeGuardOk: pipeFrameOk,
      casReconcileStatus: casProbe.status,
      drEd25519Ok: drVerifyOk,
      envelopeSealOk: unsealOk,
    },
    mcpHubReady: hubProbe.verifyToolIntegrity('probe', probeTool).ok === true,
    mcpHashSamplePrefix: String(hashSample || '').slice(0, 12),
    a2aReady: Boolean(a2aProbe) && cardOk,
  };
}

/**
 * Async adapters readiness check that genuinely awaits the conformance runner fail-closed probe.
 */
export async function runAdaptersCommandAsync() {
  const base = runAdaptersCommand();
  let conformanceFailClosedOk = false;
  let conformanceRunnerReady = false;
  try {
    const res = await runSevenFixtureConformance({ providerId: '' });
    conformanceFailClosedOk = res?.ok === false || res?.passed === false;
    conformanceRunnerReady = conformanceFailClosedOk;
  } catch (err) {
    conformanceFailClosedOk = err?.code === 'ERR_INVALID_CONFORMANCE_ARGS';
    conformanceRunnerReady = conformanceFailClosedOk;
  }
  return {
    ...base,
    ok: Boolean(base.ok && conformanceFailClosedOk),
    conformanceRunnerReady,
    conformanceProbeMode: 'live_awaited',
    conformanceFailClosedOk,
  };
}

/**
 * Pure read-only repo-map, contracts lock, ambiguity breaker, paired eval & targeted return readiness snapshot.
 */
export function runContextMapCommand({ flags = {} } = {}) {
  const repoMap = extractRepoMap([]);
  const ambiguity = evaluateAmbiguityBreaker({
    structuredTokens: 0,
    text: String(flags.query || '').slice(0, 4096),
    riskTriggers: [],
  });
  const lock = buildContractsLock([]);
  const lockCheck = verifyContractsLock(lock, []);

  return {
    command: 'context-map',
    ok: Boolean(lockCheck?.ok !== false),
    repoMapReady: Boolean(repoMap),
    ambiguity,
    contractsLockValid: Boolean(lockCheck?.ok !== false),
    pairedContextEvalReady: Boolean(evaluatePairedContextRuns([])),
    targetedReturnReady: Boolean(buildTargetedReturnPacket({ taskId: 'probe', failureSummary: 'probe' })),
  };
}

/**
 * Pure read-only merge-train, commit trailer roundtrip, CR engine, stack provisioner & reaction routing snapshot.
 */
export function runMergeTrainCommand() {
  const formatted = formatCommitTrailers({ taskId: 'T-000', leaseEpoch: 1 });
  const parsed = parseCommitTrailers(formatted);
  const trailerRoundtripOk = parsed?.taskId === 'T-000' && Number(parsed?.leaseEpoch) === 1;
  const reactionSample = routeDeterministicReaction({
    eventType: 'ci_failure',
    runId: 'probe-run',
    ownerAgent: 'probe-agent',
  });
  const hints = listDaemonCleanupHints('node');
  const stackEnvSample = buildWorktreeStackEnv({
    stackId: SUPPORTED_STACKS[0],
    casRootDir: path.join(os.tmpdir(), 'df-cas-probe'),
    worktreeDir: path.join(os.tmpdir(), 'df-wt-probe'),
  });

  const permitRegistryProbe = new MergePermitRegistry();
  const batchRunnerProbe = createDefaultBatchTestRunner(() => ({ ok: true }));
  const crEngineProbe = new CrEngine();

  return {
    command: 'merge-train',
    ok: trailerRoundtripOk,
    maxPrFilesCeiling: MAX_PR_FILES_GITHUB_CEILING,
    permitRegistryReady: Boolean(permitRegistryProbe),
    bisectTrainReady: false,
    bisectProbeMode: 'requires_async',
    defaultBatchRunnerReady: Boolean(batchRunnerProbe),
    trailerRoundtripOk,
    reactionSample,
    crClassifications: CR_CLASSIFICATIONS,
    crEngineReady: Boolean(crEngineProbe.formatCrId()),
    supportedStacks: [...SUPPORTED_STACKS],
    sharedCasEnvKeys: SHARED_CAS_ENV_KEYS,
    stackEnvBuilderReady: Boolean(stackEnvSample && typeof stackEnvSample === 'object'),
    daemonCleanupHintsCount: Array.isArray(hints) ? hints.length : 0,
  };
}

/**
 * Async merge-train readiness probe awaiting runBisectingMergeTrain on an empty batch.
 */
export async function runMergeTrainCommandAsync() {
  const base = runMergeTrainCommand();
  let bisectTrainReady = false;
  let bisectProbeError = null;
  try {
    const res = await runBisectingMergeTrain({
      prs: [{
        prNumber: 0,
        baseSha: '0'.repeat(40),
        headSha: '1'.repeat(40),
        mergeResultSha: '2'.repeat(40),
        squashSha: '3'.repeat(40),
      }],
      expectedBaseSha: '0'.repeat(40),
      testBatchFn: async () => ({ ok: true }),
    });
    bisectTrainReady = Boolean(
      res && typeof res === 'object'
      && Array.isArray(res.permits) && res.permits.length === 1
      && Array.isArray(res.rejected) && res.rejected.length === 0
    );
  } catch (err) {
    bisectTrainReady = false;
    bisectProbeError = String(err?.code || err?.message || 'BISECT_PROBE_FAILED');
  }
  return {
    ...base,
    ok: Boolean(base.ok && bisectTrainReady),
    bisectTrainReady,
    bisectProbeMode: 'live_awaited',
    ...(bisectProbeError ? { bisectProbeError } : {}),
  };
}

/**
 * Pure read-only skill lifecycle/scanner, OTel allowlist, audit tail & watchdog supervisor snapshot.
 */
export function runTelemetryAuditCommand() {
  const skillScan = scanSkillBundle({ name: 'probe', body: 'read-only check' });
  const probeCorrelation = Object.fromEntries(SEVEN_CORRELATION_FIELDS.map((k) => [k, 'probe']));
  const span = buildSanitizedGenAiSpan({ name: 'gen_ai.probe', correlation: probeCorrelation, attributes: {} });
  const scope = resolveGovernanceRoleScope('hq-probe');

  const skillRegProbe = new SkillLifecycleRegistry();
  let auditTailReady = false;
  try { new AuditTailLedger(''); } catch (err) { auditTailReady = err?.code === 'ERR_AUDIT_TAIL_PATH_REQUIRED'; }
  const watchdogProbe = new WatchdogSupervisor();
  const witnessProbe = watchdogProbe.runWitnessCycle({ runs: [{ runId: 'probe', probeFailed: true }] });

  return {
    command: 'telemetry-audit',
    ok: Boolean(span && skillScan),
    skillStages: SKILL_STAGES,
    skillTiers: SKILL_TIERS,
    skillRegistryReady: Boolean(skillRegProbe),
    skillScanSampleOk: Boolean(skillScan),
    auditTailReady,
    correlationFieldsCount: SEVEN_CORRELATION_FIELDS.length,
    otelAllowlistCount: OTEL_ATTRIBUTE_ALLOWLIST.length,
    otelHttpExporterReady: false,
    otelProbeMode: 'requires_async',
    watchdogReady: witnessProbe[0]?.presumedDead === false,
    governanceScopeSample: scope,
  };
}

/**
 * Async telemetry-audit readiness probe awaiting exportOtelSpan skip path (no external network call).
 */
export async function runTelemetryAuditCommandAsync() {
  const base = runTelemetryAuditCommand();
  const probeCorrelation = Object.fromEntries(SEVEN_CORRELATION_FIELDS.map((k) => [k, 'probe']));
  const span = buildSanitizedGenAiSpan({ name: 'gen_ai.probe', correlation: probeCorrelation, attributes: {} });
  let otelHttpExporterReady = false;
  try {
    const res = await exportOtelSpan({ span, endpoint: '' });
    otelHttpExporterReady = res?.ok === false && res?.skipped === true;
  } catch {
    otelHttpExporterReady = false;
  }
  return {
    ...base,
    ok: Boolean(base.ok && otelHttpExporterReady),
    otelHttpExporterReady,
    otelProbeMode: 'live_awaited',
  };
}

/**
 * Runs a real Windows AppContainer isolation self-probe (blocks outside write & P0 write, allows P1 workspace write).
 */
export async function runSandboxProbeCommand({ flags = {} } = {}) {
  const capReadOnly = intersectCapabilities({ workspaceRead: true, workspaceWrite: true }, { workspaceRead: true });
  const capUnion = unionCapabilities({ workspaceRead: true }, { networkLoopback: true });
  const probe = await probeAppContainerSandbox({
    workspaceDir: typeof flags.workspace === 'string' ? flags.workspace : '',
    outsideProbeDir: typeof flags.outside === 'string' ? flags.outside : '',
  });
  return {
    command: 'sandbox-probe',
    ...probe,
    capabilityAlgebraOk: capReadOnly.workspaceWrite === false && capUnion.networkLoopback === true,
  };
}
