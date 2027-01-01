import { execFile, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { discoverWorkspaceTargets, resolveTargetPathById, runDfCli } from '../core/df-runner.mjs';
import {
  DF_STUDIO_MCP_CATEGORIES,
  DF_STUDIO_MCP_TOOLS,
  getDfStudioMcpTool,
  sanitizeDfStudioToolArgs,
} from '../core/df-studio-mcp-catalog.mjs';
import { buildProjectEvidenceReadModel } from '../core/evidence-read-model.mjs';
import {
  EXECUTION_INTENT_STATES,
  evaluateIdempotentIntent,
  resampleExecutionAdmission,
  sanitizeFindingId,
  sanitizeSessionName,
  transitionExecutionIntent,
  validateStartExecutionRequest,
} from '../core/execution-intent.mjs';
import { openExecutionIntentStore, verifyExecutionIntentArtifactsReadOnly } from '../core/execution-intent-store.mjs';
import {
  buildAgyAcpSpawnSpec,
  evaluateAcpPermissionRequest,
} from '../core/agy-acp-policy.mjs';
import {
  buildKeyedDenylistHashes,
  diffRotatedSecrets,
  evaluateCoverageClosureGate,
  lintStrictSkillYamlFrontmatter,
  scanTextWithKeyedDenylist,
} from '../core/leak-guard-policy.mjs';
import { buildOrphanWatchdogSpec, resolvePwshExecutable } from '../core/process-supervisor.mjs';
import {
  redactSecrets,
  sanitizeGitRemote,
  scanZeroEchoPrivacy,
  validateTelemetryPayloadTier,
} from '../core/redaction.mjs';
import {
  evaluateFailClosedCiAggregator,
  evaluateFpDisciplineBenchmark,
  evaluateHistoricalNegativeControl,
  evaluateRatchetingBaseline,
  parseFinalVerdictLine,
  validateEvalConditions,
} from '../core/anti-theatre-evals.mjs';
import {
  checkPrivacyCleanReflow320,
  compareSemanticElements,
  evaluateCalmColourBudget,
  lintPurposeAwareTokens,
} from '../core/design-studio-craft.mjs';
import {
  DEFAULT_CALL_ANALYSIS_MATURITY,
  aggregateSupplyChainAudit,
  resolveCallAnalysisMaturityStates,
} from '../core/wave-d-supply-chain-audit.mjs';
import { computeProjectStateKey, matchSubagentPatternSafe } from '../core/win-safe-io.mjs';
import {
  buildAnchoredMandatoryDenyEntries,
  buildPerToolPluginPolicy,
  buildValidatedSandboxLabelSelector,
  evaluateRegexPolicyCondition,
  normalizeAcpMcpServerConfig,
  planBindingCacheInvalidation,
  resolveAuthorizedTeams,
  sanitizeAgentCardForRouting,
  validateChunkedMcpSkillRequest,
  validateEgressProxyConfig,
  verifyAgentTrustGuardrail,
} from '../core/wave-b-sandbox-governance.mjs';
import {
  createRefcountedOtlpLifecycle,
  createResizableConcurrencyLimiter,
  evaluateGuardScanCoverage,
  formatW3cTraceparent,
  resolveBoundedVariables,
} from '../core/wave-b-evals-transcript.mjs';

const execFileAsync = promisify(execFile);
const MCP_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MCP_SLOW_TOOLS = new Set(['doctor_report', 'gate_run', 'deps_audit', 'handover_cleanroom_verify']);
export const MAX_AGENTS_MD_BYTES = 24000;

/**
 * Ensures root AGENTS.md stays within Antigravity CLI's 24,000-byte context budget (IMP-0097).
 */
export function evaluateAgentsMdSizeGuard(targetDir, { maxBytes = MAX_AGENTS_MD_BYTES } = {}) {
  const limit = Number.isInteger(Number(maxBytes)) && Number(maxBytes) > 0
    ? Number(maxBytes)
    : MAX_AGENTS_MD_BYTES;
  if (!targetDir || typeof targetDir !== 'string') {
    return { ok: true, exists: false, bytes: 0, maxBytes: limit, headroomBytes: limit, code: 'AGENTS_MD_NOT_PRESENT' };
  }
  const agentsPath = path.join(targetDir, 'AGENTS.md');
  try {
    const st = fsSync.lstatSync(agentsPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      return { ok: false, exists: true, bytes: 0, maxBytes: limit, headroomBytes: 0, code: 'AGENTS_MD_UNSAFE_FILE' };
    }
    const bytes = st.size;
    return {
      ok: bytes <= limit,
      exists: true,
      bytes,
      maxBytes: limit,
      headroomBytes: limit - bytes,
      code: bytes <= limit ? 'OK' : 'AGENTS_MD_SIZE_BUDGET_EXCEEDED',
    };
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
      return { ok: true, exists: false, bytes: 0, maxBytes: limit, headroomBytes: limit, code: 'AGENTS_MD_NOT_PRESENT' };
    }
    return { ok: false, exists: true, bytes: 0, maxBytes: limit, headroomBytes: 0, code: 'AGENTS_MD_UNREADABLE' };
  }
}

function cleanChildEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.toUpperCase().startsWith('GIT_')) delete env[k];
  }
  env.GCM_INTERACTIVE = 'never';
  env.NO_COLOR = '1';
  env.TERM = 'dumb';
  env.PYTHONDONTWRITEBYTECODE = '1';
  return env;
}

function toSafeCallerProjectId(targetId) {
  const raw = String(targetId || 'v2:main').replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '');
  return (raw || 'v2-main').slice(0, 64);
}

function truncateText(text, maxChars = 16000) {
  const s = String(text ?? '');
  return s.length > maxChars ? `${s.slice(0, maxChars)}\n... [truncated ${s.length - maxChars} chars]` : s;
}

function redactDeep(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, depth + 1);
    return out;
  }
  return value;
}

function boundMcpData(data, maxChars = 32000) {
  if (data === null || data === undefined) return null;
  try {
    const redacted = redactDeep(data);
    const serialized = JSON.stringify(redacted);
    return serialized && serialized.length <= maxChars ? redacted : null;
  } catch {
    return null;
  }
}

export function invokeDfStudioMcpBridge(roots, targetPath, targetId, toolName, cleanArgs = {}, { timeoutMs = 0 } = {}) {
  if (!roots?.v2Root) return Promise.resolve({ ok: false, recoverable: true, tool: toolName, targetId, error: 'V2_ROOT_NOT_CONFIGURED' });
  const mcpScript = path.join(roots.v2Root, 'scripts', 'df-mcp.ps1');
  const pwsh = resolvePwshExecutable();
  const effectiveTimeout = timeoutMs > 0 ? timeoutMs : (MCP_SLOW_TOOLS.has(toolName) ? 60000 : 30000);
  const cliArgs = [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-File', mcpScript,
    '-ProjectRoot', targetPath,
    '-CallerProjectId', toSafeCallerProjectId(targetId),
    '-CallerRole', 'role:lead-ai',
  ];
  if (roots?.backupsDir) {
    cliArgs.push('-AllowedExternalRoots', String(roots.backupsDir));
  }
  const requestLine = `${JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: toolName, arguments: cleanArgs },
  })}\n`;

  const startedAt = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    let timedOut = false;

    let child;
    try {
      child = spawn(pwsh, cliArgs, {
        cwd: targetPath,
        env: cleanChildEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      resolve({ ok: false, recoverable: false, tool: toolName, targetId, durationMs: Date.now() - startedAt, exitCode: 1, error: redactSecrets(err?.message || String(err)) });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
        } else {
          child.kill('SIGTERM');
        }
      } catch {}
    }, effectiveTimeout);

    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const durationMs = Date.now() - startedAt;
      const rawOut = stdout.trim();
      const cleanErr = redactSecrets(stderr.trim());

      if (timedOut) {
        resolve({ ok: false, recoverable: true, tool: toolName, targetId, durationMs, exitCode: exitCode ?? 124, error: `MCP_BRIDGE_TIMEOUT:${effectiveTimeout}ms`, stderr: truncateText(cleanErr, 2000) });
        return;
      }

      let rpc = null;
      for (const line of rawOut.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && parsed.jsonrpc === '2.0' && parsed.id === 1) {
            rpc = parsed;
            break;
          }
        } catch {}
      }
      if (!rpc) {
        resolve({ ok: false, recoverable: false, tool: toolName, targetId, durationMs, exitCode: exitCode ?? 1, error: cleanErr || 'MCP_BRIDGE_INVALID_OR_EMPTY_RPC', rawText: truncateText(redactSecrets(rawOut), 4000) });
        return;
      }

      if (rpc?.error) {
        resolve({ ok: false, recoverable: false, tool: toolName, targetId, durationMs, exitCode: exitCode ?? 1, error: redactSecrets(rpc.error.message || 'MCP_RPC_ERROR'), data: boundMcpData(rpc.error, 8000) });
        return;
      }

      const result = rpc?.result || {};
      const textItem = Array.isArray(result.content) ? result.content.find((c) => c?.type === 'text') : null;
      const origText = typeof textItem?.text === 'string' ? textItem.text : '';
      let parsedData = result.structuredContent ?? null;
      if (parsedData === null && origText) {
        try { parsedData = JSON.parse(origText); } catch { parsedData = null; }
      }
      const data = boundMcpData(parsedData);
      const rawText = truncateText(redactSecrets(origText), 16000);
      const isErr = Boolean(result.isError);
      const isRecoverable = Boolean(parsedData && typeof parsedData === 'object' && parsedData.recoverable === true);
      resolve({
        ok: !isErr && !isRecoverable && (exitCode === 0 || exitCode === null),
        recoverable: isRecoverable,
        tool: toolName,
        targetId,
        durationMs,
        exitCode: exitCode ?? 0,
        data,
        rawText,
        error: isErr ? redactSecrets(String(parsedData?.error || parsedData?.code || truncateText(origText, 500) || 'MCP_TOOL_ERROR')) : (isRecoverable ? String(parsedData?.code || '') : ''),
        guidance: isRecoverable ? redactSecrets(String(parsedData?.guidance || '')) : '',
      });
    };

    child.stdout.on('data', (chunk) => {
      if (outBytes >= MCP_MAX_OUTPUT_BYTES) return;
      const remain = MCP_MAX_OUTPUT_BYTES - outBytes;
      const slice = chunk.length > remain ? chunk.subarray(0, remain) : chunk;
      stdout += slice.toString('utf8');
      outBytes += slice.length;
    });
    child.stderr.on('data', (chunk) => {
      if (errBytes >= MCP_MAX_OUTPUT_BYTES) return;
      const remain = MCP_MAX_OUTPUT_BYTES - errBytes;
      const slice = chunk.length > remain ? chunk.subarray(0, remain) : chunk;
      stderr += slice.toString('utf8');
      errBytes += slice.length;
    });
    child.on('error', (err) => {
      stderr += err?.message || String(err);
      finish(1);
    });
    child.on('close', (code) => finish(code));
    child.stdin.on('error', () => {});
    child.stdin.end(requestLine, 'utf8');
  });
}

async function readGitHeadSha(projectRoot) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.toUpperCase().startsWith('GIT_')) delete env[k];
  }
  env.GCM_INTERACTIVE = 'never';
  try {
    const { stdout } = await execFileAsync('git', ['-C', projectRoot, 'rev-parse', 'HEAD'], {
      env,
      timeout: 4000,
      windowsHide: true,
    });
    const sha = String(stdout || '').trim();
    return /^[0-9a-f]{40}$/i.test(sha) ? sha : '';
  } catch {
    return '';
  }
}

export function createSpecGateSecurityModule({ mcpExecutor = null } = {}) {
  let lastCheck = null;
  let lastMcpInvocation = null;
  const mcpHistory = [];
  const otlpLifecycle = createRefcountedOtlpLifecycle();
  const concurrencyLimiter = createResizableConcurrencyLimiter({ initialLimit: 2 });

  return {
    id: 'spec-gate-security',
    tools: [
      {
        name: 'app_engineering_check',
        title: 'Run Spec, Deps, SBOM, or Quality Gate Check',
        description: 'Runs Spec Lint, Spec Converge, Deps Audit, CycloneDX SBOM, Task Audit, or background Quality Gate.',
        inputSchema: {
          type: 'object',
          properties: {
            check: {
              type: 'string',
              enum: ['spec_lint', 'spec_converge', 'deps_audit', 'deps_sbom', 'task_audit', 'run_quality_gate', 'security_wave3_audit', 'wave4_quality_eval'],
            },
            targetId: { type: 'string' },
            tier: { type: 'string', enum: ['C1', 'C2', 'C3', 'A', 'R'] },
            strict: { type: 'boolean' },
            scanVulnerabilities: { type: 'boolean' },
            payload: {},
            consentGranted: { type: 'boolean' },
            gitRemoteUrl: { type: 'string', maxLength: 512 },
            frontmatter: { type: 'string', maxLength: 16000 },
            coverageChecks: { type: 'array', maxItems: 100 },
            acpRequest: { type: 'object', additionalProperties: true },
            pattern: { type: 'string', maxLength: 256 },
            sampleText: { type: 'string', maxLength: 8000 },
            denylistTerms: { type: 'array', maxItems: 200 },
            hmacKey: { type: 'string', maxLength: 256 },
            prevSecrets: { type: 'array', maxItems: 200 },
            nextSecrets: { type: 'array', maxItems: 200 },
            conditions: { type: 'array', maxItems: 16 },
            verdictOutput: { type: 'string', maxLength: 4000 },
            baselineResults: { type: 'array', maxItems: 50 },
            treatmentResults: { type: 'array', maxItems: 50 },
            brokenBaselinePassed: { type: 'boolean' },
            fixedTargetPassed: { type: 'boolean' },
            actualCounts: { type: 'object', additionalProperties: true },
            baselineCounts: { type: 'object', additionalProperties: true },
            ownerFiles: { type: 'array', maxItems: 50 },
            needsResults: { type: 'object', additionalProperties: true },
            expectedJobs: { type: 'array', maxItems: 20 },
            swatches: { type: 'array', maxItems: 50 },
            brandGroundScreens: { type: 'number' },
            reflowBoxes: { type: 'array', maxItems: 200 },
            expectedElements: { type: 'array', maxItems: 100 },
            actualElements: { type: 'array', maxItems: 100 },
            designTokens: { type: 'array', maxItems: 200 },
          },
          required: ['check'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store, supervisor } = ctx;
          const check = String(args?.check || '');
          const targets = await discoverWorkspaceTargets(roots);
          const targetPath = resolveTargetPathById(targets, args?.targetId, roots.v2Root);

          if (check === 'wave4_quality_eval') {
            const tempHygieneScript = path.join(roots?.v2Root || targetPath, 'scripts', 'verify-test-temp-hygiene.mjs');
            return {
              ok: true,
              check,
              tempHygieneScriptAvailable: fsSync.existsSync(tempHygieneScript),
              conditionsCheck: Array.isArray(args?.conditions) ? validateEvalConditions(args.conditions) : null,
              verdictParsed: args?.verdictOutput !== undefined ? parseFinalVerdictLine(args.verdictOutput) : null,
              fpBenchmark: (Array.isArray(args?.baselineResults) && Array.isArray(args?.treatmentResults))
                ? evaluateFpDisciplineBenchmark({
                  baselineResults: args.baselineResults,
                  treatmentResults: args.treatmentResults,
                })
                : null,
              negativeControl: (args?.brokenBaselinePassed !== undefined || args?.fixedTargetPassed !== undefined)
                ? evaluateHistoricalNegativeControl({
                  brokenBaselinePassed: Boolean(args?.brokenBaselinePassed),
                  fixedTargetPassed: Boolean(args?.fixedTargetPassed),
                })
                : null,
              ratchet: (args?.actualCounts && args?.baselineCounts)
                ? evaluateRatchetingBaseline({
                  actualCounts: args.actualCounts,
                  baselineCounts: args.baselineCounts,
                  ownerFiles: args.ownerFiles || [],
                })
                : null,
              ciAggregator: (args?.needsResults && Array.isArray(args?.expectedJobs))
                ? evaluateFailClosedCiAggregator({
                  needsResults: args.needsResults,
                  expectedJobs: args.expectedJobs,
                })
                : null,
              calmColour: Array.isArray(args?.swatches)
                ? evaluateCalmColourBudget({
                  swatches: args.swatches,
                  brandGroundScreens: Number(args?.brandGroundScreens || 0),
                })
                : null,
              reflow320: Array.isArray(args?.reflowBoxes)
                ? checkPrivacyCleanReflow320({ boxes: args.reflowBoxes })
                : null,
              semanticCompare: (Array.isArray(args?.expectedElements) && Array.isArray(args?.actualElements))
                ? compareSemanticElements(args.expectedElements, args.actualElements)
                : null,
              tokenLint: Array.isArray(args?.designTokens)
                ? lintPurposeAwareTokens(args.designTokens)
                : null,
            };
          }

          if (check === 'security_wave3_audit') {
            const privacy = args?.payload !== undefined
              ? scanZeroEchoPrivacy(args.payload)
              : null;
            const telemetry = (args?.payload !== undefined && (args?.tier === 'A' || args?.tier === 'R'))
              ? validateTelemetryPayloadTier({
                payload: args.payload,
                tier: args.tier,
                consentGranted: Boolean(args?.consentGranted),
              })
              : null;
            const sanitizedRemote = args?.gitRemoteUrl ? sanitizeGitRemote(args.gitRemoteUrl) : '';
            const yamlLint = args?.frontmatter ? lintStrictSkillYamlFrontmatter(args.frontmatter) : null;
            const closure = Array.isArray(args?.coverageChecks)
              ? evaluateCoverageClosureGate(args.coverageChecks)
              : null;
            const acpDecision = args?.acpRequest
              ? evaluateAcpPermissionRequest({
                ...args.acpRequest,
                allowedRoot: args.acpRequest.allowedRoot || targetPath,
              })
              : null;
            const regexCheck = args?.pattern
              ? matchSubagentPatternSafe(args.pattern, args?.sampleText || '')
              : null;
            let leakScan = null;
            if (Array.isArray(args?.denylistTerms) && args?.hmacKey) {
              const built = buildKeyedDenylistHashes(args.denylistTerms, args.hmacKey);
              leakScan = built.ok
                ? scanTextWithKeyedDenylist(String(args?.sampleText || ''), {
                  hashedDenylist: built.hashes,
                  key: args.hmacKey,
                })
                : built;
            }
            const leakGuardCliScript = path.join(roots?.v2Root || targetPath, 'scripts', 'verify-staged-leak-guard.mjs');
            const leakGuardCliAvailable = fsSync.existsSync(leakGuardCliScript);
            const rotatedDiff = (Array.isArray(args?.prevSecrets) || Array.isArray(args?.nextSecrets)) && args?.hmacKey
              ? diffRotatedSecrets({
                prevEntries: args.prevSecrets || [],
                nextEntries: args.nextSecrets || [],
                hmacKey: args.hmacKey,
              })
              : null;
            return {
              ok: true,
              check,
              projectStateKey: computeProjectStateKey(targetPath),
              acpSpawnSpec: buildAgyAcpSpawnSpec({ disableTelemetry: true }),
              watchdogSpec: buildOrphanWatchdogSpec({ parentPid: process.pid, targetPid: process.pid, bornMs: Date.now() }),
              leakGuardCliAvailable,
              privacy,
              telemetry,
              sanitizedRemote,
              yamlLint,
              closure,
              acpDecision,
              regexCheck,
              leakScan,
              rotatedDiff,
            };
          }

          if (check === 'run_quality_gate') {
            if (!roots.v2Root) throw new Error('V2_ROOT_NOT_CONFIGURED');
            const runningGates = typeof supervisor.listJobs === 'function'
              ? supervisor.listJobs().filter((j) => j.kind === 'quality_gate' && j.status === 'running')
              : [];
            if (runningGates.length >= 2) {
              return { ok: false, errorCode: 'CONCURRENCY_LIMIT_REACHED', activeGates: runningGates.length, maxGates: 2 };
            }
            const gateScript = path.join(targetPath, 'scripts', 'quality-gate.ps1');
            const job = supervisor.launchPowershellJob({
              kind: 'quality_gate',
              ticketId: String(args?.targetId || 'v2:main'),
              agent: 'local_gate',
              cwd: targetPath,
              scriptPath: gateScript,
              args: [],
            });
            await store.appendOperatorAudit('run_quality_gate', String(args?.targetId || 'v2:main'), `job=${job.jobId}`);
            return { ok: true, backgroundJob: job, activeGates: runningGates.length + 1, maxGates: 2 };
          }

          let cliArgs = [];
          if (check === 'spec_lint') {
            cliArgs = ['spec', 'lint', '-ProjectRoot', targetPath, '-Json'];
            if (args?.strict) cliArgs.push('-Strict');
          } else if (check === 'spec_converge') {
            cliArgs = ['spec', 'converge', '-ProjectRoot', targetPath, '-Json'];
          } else if (check === 'deps_audit') {
            cliArgs = ['deps', 'audit', '-ProjectRoot', targetPath, '-Tier', String(args?.tier || 'C2'), '-Json'];
            if (args?.scanVulnerabilities) cliArgs.push('-ScanVulnerabilities');
          } else if (check === 'deps_sbom') {
            cliArgs = ['deps', 'sbom', '-ProjectRoot', targetPath, '-Json'];
          } else if (check === 'task_audit') {
            cliArgs = ['task', 'audit', '-Json'];
          } else {
            throw new Error(`UNSUPPORTED_ENGINEERING_CHECK:${check}`);
          }

          const timeoutMs = check === 'deps_audit' && args?.scanVulnerabilities ? 90000 : 25000;
          const res = await runDfCli(roots, cliArgs, { cwd: targetPath, timeoutMs });
          lastCheck = {
            check,
            targetId: String(args?.targetId || 'v2:main'),
            timestampUtc: new Date().toISOString(),
            ...res,
          };
          await store.appendOperatorAudit(check, String(args?.targetId || 'v2:main'), `ok=${res.ok}`);
          return lastCheck;
        },
      },
      {
        name: 'app_df_studio_mcp_action',
        title: 'DF Studio MCP Cockpit (All 41 Tools)',
        description: 'Lists the 41 df-studio MCP tools and invokes them safely via single-shot stdio JSON-RPC against scripts/df-mcp.ps1.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list_catalog', 'invoke_tool'] },
            tool: { type: 'string' },
            targetId: { type: 'string' },
            params: { type: 'object', additionalProperties: true },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store } = ctx;
          const action = String(args?.action || '');
          if (action === 'list_catalog') {
            const bridgePath = path.join(String(roots?.v2Root || ''), 'scripts', 'df-mcp.ps1');
            const bridgeReady = Boolean(roots?.v2Root) && fsSync.existsSync(bridgePath);
            return {
              ok: true,
              bridgeReady,
              bridgeWarning: bridgeReady ? '' : 'DF_MCP_SCRIPT_NOT_FOUND',
              totalCount: DF_STUDIO_MCP_TOOLS.length,
              categories: DF_STUDIO_MCP_CATEGORIES,
              tools: DF_STUDIO_MCP_TOOLS,
              lastInvocation: lastMcpInvocation,
              history: [...mcpHistory],
            };
          }
          if (action !== 'invoke_tool') {
            throw new Error(`UNSUPPORTED_DF_STUDIO_MCP_ACTION:${action}`);
          }
          const toolName = String(args?.tool || '').trim();
          const toolDef = getDfStudioMcpTool(toolName);
          if (!toolDef) {
            return { ok: false, recoverable: true, code: 'UNKNOWN_DF_STUDIO_MCP_TOOL', guidance: `Инструмент «${toolName}» не найден в каталоге df-studio (41).` };
          }
          let cleanArgs;
          try {
            cleanArgs = sanitizeDfStudioToolArgs(toolName, args?.params || {});
          } catch (err) {
            return { ok: false, recoverable: true, code: 'INVALID_DF_STUDIO_TOOL_ARGS', guidance: String(err?.message || 'Проверьте параметры запуска.'), tool: toolName };
          }
          const targets = await discoverWorkspaceTargets(roots);
          const targetId = String(args?.targetId || 'v2:main');
          const targetPath = resolveTargetPathById(targets, targetId, roots.v2Root);
          const execFn = typeof mcpExecutor === 'function' ? mcpExecutor : invokeDfStudioMcpBridge;
          const mcpTicket = concurrencyLimiter.tryAcquire();
          if (!mcpTicket.acquired) {
            return { ok: false, recoverable: true, code: 'CONCURRENCY_LIMIT_REACHED', guidance: 'Достигнут лимит параллельных вызовов MCP-моста (2).' };
          }
          let res;
          try {
            res = await execFn(roots, targetPath, targetId, toolName, cleanArgs);
          } finally {
            concurrencyLimiter.release(mcpTicket.ticket);
          }
          const record = {
            ...res,
            timestampUtc: new Date().toISOString(),
          };
          lastMcpInvocation = record;
          mcpHistory.unshift({
            tool: toolName,
            targetId,
            ok: Boolean(record.ok),
            recoverable: Boolean(record.recoverable),
            durationMs: Number(record.durationMs) || 0,
            timestampUtc: record.timestampUtc,
          });
          if (mcpHistory.length > 5) mcpHistory.length = 5;
          await store.appendOperatorAudit(`dfmcp:${toolName}`, targetId, `ok=${record.ok}`);
          return record;
        },
      },
    ],

    async getSummary(ctx) {
      const targets = typeof ctx.getWorkspaceTargets === 'function'
        ? await ctx.getWorkspaceTargets()
        : await discoverWorkspaceTargets(ctx.roots);
      let evidenceReadModel = null;
      const alerts = [];
      if (ctx.roots?.v2Root) {
        try {
          const currentHeadSha = await readGitHeadSha(ctx.roots.v2Root);
          evidenceReadModel = buildProjectEvidenceReadModel({
            projectRoot: ctx.roots.v2Root,
            projectId: 'v2:main',
            currentHeadSha: currentHeadSha || undefined,
          });
          if (evidenceReadModel?.counts?.staleCount > 0) {
            alerts.push({
              severity: 'warn',
              code: 'EVIDENCE_STALE',
              title: `Устаревшие доказательства ТЗ: ${evidenceReadModel.counts.staleCount}`,
              message: 'HEAD SHA изменился с момента последнего прогона приёмки.',
            });
          }
        } catch (err) {
          alerts.push({
            severity: 'warn',
            code: 'EVIDENCE_READ_FAILED',
            title: 'Не удалось прочитать модель доказательств ТЗ',
            message: String(err?.message || 'Ошибка чтения spec/traceability'),
          });
        }
      }
      if (lastCheck && lastCheck.ok === false) {
        alerts.push({
          severity: 'warn',
          code: 'SPEC_GATE_LAST_CHECK_FAIL',
          title: `Последняя проверка ${lastCheck.check} завершилась с ошибкой`,
          message: String(lastCheck.stderr || lastCheck.gateStatus || 'Проверьте вкладку ТЗ, Гейты и Deps.'),
        });
      }
      const depsVulnsObj = lastCheck?.check === 'deps_audit' ? lastCheck?.data?.vulnerabilities : null;
      const depsScanCovered = Boolean(
        depsVulnsObj
        && typeof depsVulnsObj === 'object'
        && !Array.isArray(depsVulnsObj)
        && String(depsVulnsObj.status || '').toUpperCase() === 'PASS'
        && Array.isArray(depsVulnsObj.findings),
      );
      const parsedDepsVulns = depsScanCovered
        ? depsVulnsObj.findings
        : (Array.isArray(depsVulnsObj) ? depsVulnsObj : null);
      const waveBGovernance = evaluateWaveBGovernanceCheck({
        cwd: ctx.roots?.v2Root || '.',
        targetsCount: targets.length,
        hasEvidence: Boolean(evidenceReadModel),
        otlpState: otlpLifecycle.getState(),
        limiterState: concurrencyLimiter.getState(),
      });
      const waveDSupplyChain = buildWaveDSupplyChainDiagnostics({
        evaluated: parsedDepsVulns !== null,
        apiError: (depsVulnsObj && typeof depsVulnsObj === 'object' && String(depsVulnsObj.status || '').toUpperCase() === 'FAIL')
          ? String(depsVulnsObj.error || 'DEPS_AUDIT_VULN_SCAN_FAILED')
          : null,
        packages: targets.slice(0, 50).map((t) => ({ name: String(t.id || t.name || t), path: String(t.path || '') })),
        vulns: parsedDepsVulns || [],
        licenseAllowlist: Array.isArray(lastCheck?.data?.licenseAllowlist) ? lastCheck.data.licenseAllowlist : [],
        enabled: Array.isArray(lastCheck?.data?.callAnalysisEnabled) ? lastCheck.data.callAnalysisEnabled : [],
      });
      const agentsMdGuard = evaluateAgentsMdSizeGuard(ctx.roots?.v2Root || '');
      const executionIntentHealth = evaluateExecutionIntentReadiness(ctx.roots?.v2Root || '');
      if (agentsMdGuard.exists && !agentsMdGuard.ok) {
        const isSizeExceeded = agentsMdGuard.code === 'AGENTS_MD_SIZE_BUDGET_EXCEEDED';
        const isUnsafe = agentsMdGuard.code === 'AGENTS_MD_UNSAFE_FILE';
        alerts.push({
          severity: 'warn',
          code: agentsMdGuard.code,
          title: isSizeExceeded
            ? `AGENTS.md превышает бюджет ${agentsMdGuard.maxBytes} байт`
            : (isUnsafe ? 'AGENTS.md отклонен: небезопасный тип файла' : 'Не удалось прочитать AGENTS.md'),
          message: isSizeExceeded
            ? `Текущий размер ${agentsMdGuard.bytes} байт (${agentsMdGuard.code}). Сократите файл во избежание усечения в Antigravity CLI.`
            : (isUnsafe
              ? 'AGENTS.md не должен быть символической ссылкой или каталогом.'
              : 'Проверьте права доступа к корневому AGENTS.md.'),
        });
      }
      return {
        descriptor: {
          id: 'spec-gate-security',
          group: 'engineering',
          title: 'ТЗ, Гейты и Deps',
          shortTitle: 'ТЗ & Deps',
          icon: '⛨',
          order: 70,
          status: 'active',
          badge: lastCheck ? (lastCheck.ok ? 'PASS' : 'WARN') : 'Ready',
        },
        alerts,
        data: {
          targets,
          lastCheck,
          evidenceReadModel,
          agentsMdGuard,
          executionIntentHealth,
          waveBGovernance,
          waveDSupplyChain,
          dfStudioMcp: {
            totalCount: DF_STUDIO_MCP_TOOLS.length,
            categories: DF_STUDIO_MCP_CATEGORIES,
            tools: DF_STUDIO_MCP_TOOLS,
            lastInvocation: lastMcpInvocation,
            history: [...mcpHistory],
          },
        },
      };
    },
  };
}

export function runExecutionIntentAdmission(v2Root, admissionInput) {
  const dir = path.join(v2Root, '.work', 'execution-intent');
  const store = openExecutionIntentStore({
    dbPath: path.join(dir, 'intents.sqlite'),
    evidenceLogPath: path.join(dir, 'evidence.jsonl'),
    manifestPath: path.join(dir, 'evidence.manifest.json'),
  });
  try {
    return store.admitExecutionIntent(admissionInput);
  } finally {
    store.close();
  }
}

export function evaluateExecutionIntentReadiness(v2Root = '') {
  const probeStatesOk = Array.isArray(EXECUTION_INTENT_STATES) && EXECUTION_INTENT_STATES.includes('admitted');
  const sampleReq = validateStartExecutionRequest({
    idempotencyKey: 'probe-intent-0',
    taskId: 'T-PROBE',
    sessionName: 'probe-session',
    imageDigest: `sha256:${'a'.repeat(64)}`,
    candidateDigest: `sha256:${'b'.repeat(64)}`,
    approvalId: 'apr-probe',
    windowStartUtc: '2027-01-01T00:00:00Z',
    windowEndUtc: '2027-01-01T01:00:00Z',
    findingIds: ['IMP-0242'],
  });
  const sampleIdemp = evaluateIdempotentIntent(null, sampleReq.requestDigest || '');
  const sampleResample = resampleExecutionAdmission({
    nowUtc: '2027-01-01T00:30:00Z',
    approval: { status: 'ACTIVE', revoked: false, expiresAtUtc: '2027-01-01T02:00:00Z', candidateDigest: `sha256:${'b'.repeat(64)}` },
    expectedCandidateDigest: `sha256:${'b'.repeat(64)}`,
    windowStartUtc: '2027-01-01T00:00:00Z',
    windowEndUtc: '2027-01-01T01:00:00Z',
  });
  const transitionOk = transitionExecutionIntent('pending', 'reconciling').ok && transitionExecutionIntent('reconciling', 'admitted').ok;
  const sanitizersOk = sanitizeFindingId('IMP-0242').ok && !sanitizeFindingId('../secret').ok && sanitizeSessionName('ok-1').ok;
  let logIntegrity = { ok: true, code: 'NOT_INITIALIZED' };
  if (v2Root) {
    const dir = path.join(v2Root, '.work', 'execution-intent');
    logIntegrity = verifyExecutionIntentArtifactsReadOnly({
      dbPath: path.join(dir, 'intents.sqlite'),
      evidenceLogPath: path.join(dir, 'evidence.jsonl'),
      manifestPath: path.join(dir, 'evidence.manifest.json'),
    });
  }
  return {
    ok: Boolean(probeStatesOk && sampleReq.ok && sampleIdemp.outcome === 'NEW' && sampleResample.ok && transitionOk && sanitizersOk && logIntegrity.ok),
    states: EXECUTION_INTENT_STATES,
    logIntegrity,
  };
}

export function evaluateWaveBGovernanceCheck(input = {}) {
  const mandatoryDenies = buildAnchoredMandatoryDenyEntries(input.cwd || '.', { allowGitConfig: input.allowGitConfig === true });
  const notEvaluated = (reason = 'NO_LIVE_INPUT') => ({ status: 'NOT_EVALUATED', evaluated: false, reason });
  return {
    mandatoryDenies,
    egressProxy: input.proxy ? validateEgressProxyConfig(input.proxy) : notEvaluated('PROXY_CONFIG_NOT_SUPPLIED'),
    regexPolicy: input.pattern ? evaluateRegexPolicyCondition(input.pattern, input.subject || '') : notEvaluated('PATTERN_NOT_SUPPLIED'),
    trustGuard: input.trust ? verifyAgentTrustGuardrail(input.trust) : notEvaluated('TRUST_CONTEXT_NOT_SUPPLIED'),
    teamScope: input.auth ? resolveAuthorizedTeams(input.auth) : notEvaluated('AUTH_CONTEXT_NOT_SUPPLIED'),
    bindingPolicy: input.binding ? buildPerToolPluginPolicy(input.binding) : null,
    invalidationPlan: Array.isArray(input.bindings) && input.bindings.length > 0
      ? planBindingCacheInvalidation(input.bindings, { committed: input.committed === true })
      : notEvaluated('BINDINGS_NOT_SUPPLIED'),
    skillRequest: input.skillReq ? validateChunkedMcpSkillRequest(input.skillReq) : null,
    acpMcp: input.acpServer ? normalizeAcpMcpServerConfig(input.acpServer) : null,
    routedCards: input.cards ? sanitizeAgentCardForRouting(input.cards, input.allowedAgentIds || []) : null,
    sandboxSelector: input.sandboxMeta ? buildValidatedSandboxLabelSelector(input.sandboxMeta, input.sandboxId || '') : null,
    boundedVars: input.vars ? resolveBoundedVariables(input.vars) : null,
    scanCoverage: input.scan ? evaluateGuardScanCoverage(input.scan) : notEvaluated('SCAN_METRICS_NOT_SUPPLIED'),
    otlpState: input.otlpState || notEvaluated('OTLP_LIFECYCLE_NOT_ATTACHED'),
    traceSample: input.traceId && input.spanId ? formatW3cTraceparent(input.traceId, input.spanId, true) : null,
    transcriptSelfTest: {
      ok: mandatoryDenies.ok === true && Array.isArray(mandatoryDenies.entries) && mandatoryDenies.entries.length > 0 && Boolean(input.cwd),
      mode: 'policy_denylist_check',
      targetsCount: Number(input.targetsCount || 0),
      hasEvidence: Boolean(input.hasEvidence),
    },
    limiterReady: input.limiterState || notEvaluated('LIMITER_NOT_ATTACHED'),
  };
}

export function buildWaveDSupplyChainDiagnostics(input = {}) {
  const maturity = resolveCallAnalysisMaturityStates({
    enabled: input.enabled || [],
    disabled: input.disabled || [],
    maturityMap: input.maturityMap || DEFAULT_CALL_ANALYSIS_MATURITY,
  });
  const hasRealScan = input.evaluated === true
    || (input.evaluated !== false && (
      (Array.isArray(input.vulns) && input.vulns.length > 0)
      || Boolean(input.apiError)
    ));
  if (!hasRealScan) {
    return {
      maturity,
      audit: {
        ok: false,
        evaluated: false,
        verdict: 'NOT_EVALUATED',
        reason: 'NO_LIVE_DEPS_AUDIT_DATA',
        totalPackages: Array.isArray(input.packages) ? input.packages.length : 0,
        malformedInputCount: 0,
        actionableVulnCount: 0,
        uncalledDowngradedCount: 0,
        unwaivedLicenseViolationCount: 0,
        findings: [],
        licenseFindings: [],
        usedWaivers: [],
        unusedWaivers: [],
      },
    };
  }
  const audit = aggregateSupplyChainAudit({
    packages: input.packages || [],
    vulns: input.vulns || [],
    licenseAllowlist: input.licenseAllowlist || [],
    waivers: input.waivers || [],
    callAnalysisStates: maturity.states,
    apiError: input.apiError ?? null,
  });
  return { maturity, audit: { ...audit, evaluated: true } };
}
