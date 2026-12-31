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
import { CredentialBroker, isRestrictedIpAddress } from '../adapters/credential-broker.mjs';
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

  return {
    command: 'adapters',
    ok: Boolean(cardOk && isRestrictedIpAddress('169.254.169.254') && hashSample),
    channelsCount: NINE_CHANNELS.length,
    channels: NINE_CHANNELS,
    confirmationPolicies: CONFIRMATION_POLICIES,
    confirmationPolicySample: policySample,
    acpSchemasCount: Object.keys(CONTRACT_SCHEMAS || {}).length,
    acpValidatorReady: typeof validateContractInterface === 'function',
    conformanceFixturesCount: SEVEN_CONFORMANCE_FIXTURES.length,
    conformanceRunnerReady: typeof runSevenFixtureConformance === 'function',
    instructionByteLimit: DEFAULT_INSTRUCTION_BYTE_LIMIT,
    instructionSampleOk: Boolean(instrSample),
    ssrfBlocksMetadata: isRestrictedIpAddress('169.254.169.254'),
    credentialBrokerReady: typeof CredentialBroker === 'function',
    mcpHubReady: typeof McpHub === 'function',
    mcpHashSamplePrefix: String(hashSample || '').slice(0, 12),
    a2aReady: typeof A2aClient === 'function' && cardOk,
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
    pairedContextEvalReady: typeof evaluatePairedContextRuns === 'function',
    targetedReturnReady: typeof buildTargetedReturnPacket === 'function',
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

  return {
    command: 'merge-train',
    ok: trailerRoundtripOk,
    maxPrFilesCeiling: MAX_PR_FILES_GITHUB_CEILING,
    permitRegistryReady: typeof MergePermitRegistry === 'function',
    bisectTrainReady: typeof runBisectingMergeTrain === 'function',
    defaultBatchRunnerReady: typeof createDefaultBatchTestRunner === 'function',
    trailerRoundtripOk,
    reactionSample,
    crClassifications: CR_CLASSIFICATIONS,
    crEngineReady: typeof CrEngine === 'function',
    supportedStacks: [...SUPPORTED_STACKS],
    sharedCasEnvKeys: SHARED_CAS_ENV_KEYS,
    stackEnvBuilderReady: Boolean(stackEnvSample && typeof stackEnvSample === 'object'),
    daemonCleanupHintsCount: Array.isArray(hints) ? hints.length : 0,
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

  return {
    command: 'telemetry-audit',
    ok: Boolean(span && skillScan),
    skillStages: SKILL_STAGES,
    skillTiers: SKILL_TIERS,
    skillRegistryReady: typeof SkillLifecycleRegistry === 'function',
    skillScanSampleOk: Boolean(skillScan),
    auditTailReady: typeof AuditTailLedger === 'function',
    correlationFieldsCount: SEVEN_CORRELATION_FIELDS.length,
    otelAllowlistCount: OTEL_ATTRIBUTE_ALLOWLIST.length,
    otelHttpExporterReady: typeof exportOtelSpan === 'function',
    watchdogReady: typeof WatchdogSupervisor === 'function',
    governanceScopeSample: scope,
  };
}
