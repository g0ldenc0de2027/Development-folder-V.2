/**
 * Live End-to-End ARBITER Canary (`df orch canary`).
 *
 * Runs a real isolated end-to-end workflow in a temporary workspace:
 *   ticket -> ExecutionIntent -> CredentialBroker -> JobObject sandbox -> atomic evidence -> review -> git commit
 * Verifies: SQLite WAL, tasks >= 1, runs >= 1, hashChain.valid === true.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ArbiterLedger } from '../ledger/state-machine.mjs';
import { CredentialBroker, isRestrictedIpAddress } from '../adapters/credential-broker.mjs';
import { runSandboxedCommand } from './process-runner.mjs';

function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^GIT_/i.test(key)) delete env[key];
  }
  env.LC_ALL = 'C';
  return env;
}

function runGit(cwd, args) {
  const res = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: cleanGitEnv(),
    windowsHide: true,
    timeout: 15000,
  });
  if (res.status !== 0) {
    throw new Error(`CANARY_GIT_FAILED: git ${args.join(' ')} -> ${res.stderr || res.stdout}`);
  }
  return String(res.stdout || '').trim();
}

export async function runOrchCanaryCommand({ repoRoot = '' } = {}) {
  const startedAt = Date.now();
  const tmpParent = fs.realpathSync(os.tmpdir());
  const tmpDir = fs.mkdtempSync(path.join(tmpParent, 'df-orch-canary-'));
  const gitRepoDir = path.join(tmpDir, 'workspace');
  const dbPath = path.join(tmpDir, 'runtime.sqlite');
  const intentDbPath = path.join(tmpDir, 'execution-intent.sqlite');
  const evidenceLogPath = path.join(tmpDir, 'evidence.jsonl');
  const manifestPath = path.join(tmpDir, 'evidence.manifest.json');
  const logsDir = path.join(tmpDir, 'logs');
  fs.mkdirSync(gitRepoDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });

  const broker = new CredentialBroker({ allowedDomains: ['api.example.invalid'] });
  const runId = 'run-canary-1';
  let ledger = null;
  let intentStore = null;

  try {
    // 1. Real isolated temp git repository
    runGit(gitRepoDir, ['init', '-b', 'main']);
    runGit(gitRepoDir, ['config', 'user.name', 'DF Canary']);
    runGit(gitRepoDir, ['config', 'user.email', 'canary@example.invalid']);
    runGit(gitRepoDir, ['config', 'commit.gpgsign', 'false']);
    fs.writeFileSync(path.join(gitRepoDir, 'README.md'), '# ARBITER Canary Workspace\n', 'utf8');
    runGit(gitRepoDir, ['add', 'README.md']);
    runGit(gitRepoDir, ['commit', '-m', 'chore: init canary workspace']);
    const baseSha = runGit(gitRepoDir, ['rev-parse', 'HEAD']);

    // 2. Real ARBITER SQLite WAL ledger: lease -> wave -> ticket -> task lease
    ledger = new ArbiterLedger(dbPath);
    if (String(ledger.pragmas.journalMode).toLowerCase() !== 'wal') {
      throw new Error(`CANARY_LEDGER_NOT_WAL: ${ledger.pragmas.journalMode}`);
    }
    const nowUtc = new Date().toISOString();
    ledger.acquireCoordinatorLease({
      principalId: 'canary:arbiter',
      pid: process.pid,
      bootId: 'canary-boot-1',
      nowUtc,
    });
    ledger.createWave({
      waveId: 'W-CANARY-1',
      projectId: 'canary-e2e',
      repoRoot: gitRepoDir,
      nowUtc,
    });
    const canaryTaskId = 'T-999001';
    ledger.setProjectBudget({
      projectId: 'canary-e2e',
      specEpoch: 'v1',
      approvedCapUsd: 10,
      maxConcurrentRuns: 2,
      nowUtc,
    });
    ledger.enqueueTask({
      taskId: canaryTaskId,
      projectId: 'canary-e2e',
      waveId: 'W-CANARY-1',
      title: 'Live ARBITER E2E canary',
      writeSet: ['canary-output.txt'],
      baseSha,
    });
    const canaryCard = ledger.getTask(canaryTaskId);
    const canaryPermit = ledger.issuePermit({
      permitId: 'prm-canary-999001',
      operationKey: 'op-canary-999001',
      projectId: 'canary-e2e',
      taskId: canaryTaskId,
      specEpoch: canaryCard.spec_epoch,
      card: {
        taskId: canaryTaskId,
        projectId: 'canary-e2e',
        specEpoch: canaryCard.spec_epoch,
        baseSha,
        writeSet: ['canary-output.txt'],
      },
      nowUtc,
    });
    const stdoutLogPath = path.join(logsDir, `${runId}.stdout.log`);
    const stderrLogPath = path.join(logsDir, `${runId}.stderr.log`);
    const dispatch = ledger.dispatchTaskWithPermit({
      taskId: canaryTaskId,
      permitId: canaryPermit.permit.permit_id,
      operationKey: 'op-canary-999001',
      assignmentId: 'asgn-canary-999001',
      runId,
      reservationId: 'res-canary-999001',
      outboxId: 'out-canary-999001',
      providerId: 'canary',
      modelId: 'canary-local',
      channel: 'CLI',
      estimatedCapUsd: 1.0,
      stdoutLogPath,
      stderrLogPath,
      bootId: 'canary-boot-1',
      expectedVersion: 1,
      nowUtc,
    });
    const lease = { assignment: dispatch.assignment };

    // 3. Real transactional ExecutionIntent + atomic evidence verification (always from trusted installation, never --project-root)
    const intentStorePath = path.resolve(import.meta.dirname, '..', '..', '..', 'control-center', 'src', 'core', 'execution-intent-store.mjs');
    const { openExecutionIntentStore, verifyExecutionIntentArtifactsReadOnly } = await import(pathToFileURL(intentStorePath).href);
    const candidateDigest = `sha256:${crypto.createHash('sha256').update(baseSha, 'utf8').digest('hex')}`;
    const imageDigest = `sha256:${crypto.createHash('sha256').update('canary-node-runtime', 'utf8').digest('hex')}`;
    const nowMs = Date.now();
    const windowStartUtc = new Date(nowMs - 60_000).toISOString();
    const windowEndUtc = new Date(nowMs + 300_000).toISOString();
    intentStore = openExecutionIntentStore({ dbPath: intentDbPath, evidenceLogPath, manifestPath });
    const intentRes = intentStore.admitExecutionIntent({
      request: {
        idempotencyKey: 'idem-canary-1',
        taskId: canaryTaskId,
        sessionName: 'canary-e2e',
        imageDigest,
        candidateDigest,
        approvalId: 'apr-canary-1',
        windowStartUtc,
        windowEndUtc,
        blackouts: [],
        findingIds: ['F-CANARY-1'],
        workspaceSubpath: '',
      },
      nowUtc: new Date(nowMs).toISOString(),
      approval: {
        approvalId: 'apr-canary-1',
        taskId: canaryTaskId,
        candidateDigest,
        approvedAtUtc: windowStartUtc,
        expiresAtUtc: windowEndUtc,
        status: 'ACTIVE',
      },
      expectedCandidateDigest: candidateDigest,
      allowedWorkspaceRoot: gitRepoDir,
    });
    intentStore.close();
    intentStore = null;
    if (!intentRes?.ok || intentRes.state !== 'admitted') {
      throw new Error(`CANARY_INTENT_ADMISSION_FAILED: ${JSON.stringify(intentRes)}`);
    }
    const evidenceCheck = verifyExecutionIntentArtifactsReadOnly({ dbPath: intentDbPath, evidenceLogPath, manifestPath });
    if (!evidenceCheck?.ok || Number(evidenceCheck.lineCount) < 1) {
      throw new Error(`CANARY_EVIDENCE_VERIFY_FAILED: ${JSON.stringify(evidenceCheck)}`);
    }

    // 4. Real CredentialBroker scoped lease + SSRF check + secret redaction
    const syntheticSecret = `canary-syn-${crypto.randomBytes(8).toString('hex')}`;
    broker.registerSecret({
      envName: 'DF_CANARY_TOKEN',
      secretValue: syntheticSecret,
      targetDomain: 'api.example.invalid',
      zdrCompliant: true,
    });
    const childEnv = broker.issueChildLeaseEnv({ PATH: process.env.PATH || '' }, { runId, ttlMs: 30_000 });
    const leasedValue = String(childEnv.DF_CANARY_TOKEN || '');
    const leaseIssued = Boolean(leasedValue) && leasedValue !== syntheticSecret;
    const redactedOk = !broker.redactSecrets(`leak=${syntheticSecret}`).includes(syntheticSecret);
    const ssrfBlocksMetadata = isRestrictedIpAddress('169.254.169.254') === true;
    if (!leaseIssued || !redactedOk || !ssrfBlocksMetadata) {
      throw new Error(`CANARY_BROKER_FAILED: leaseIssued=${leaseIssued} redactedOk=${redactedOk} ssrf=${ssrfBlocksMetadata}`);
    }

    // 5. Real Win32 JobObject sandboxed execution (fallback check fails closed on Windows)
    ledger.markRunSpawned({
      runId,
      fencingToken: lease.assignment.fencing_token,
      osPid: process.pid,
      osPidStartUtc: new Date().toISOString(),
      bootId: 'canary-boot-1',
      nowUtc: new Date().toISOString(),
    });
    const childScript = "const fs=require('node:fs'); fs.writeFileSync('canary-output.txt','CANARY_OK\\n'); console.log(JSON.stringify({canary:'ok'}));";
    const sandboxRes = await runSandboxedCommand({
      command: process.execPath,
      args: ['-e', childScript],
      cwd: gitRepoDir,
      env: childEnv,
      runId,
      credentialBroker: broker,
      timeoutMs: 15_000,
      runnerVerified: true,
      permissionLevel: 'P1',
      sandboxActive: true,
      readOnlySafe: true,
      sandboxMode: 'job_object',
      useWin32JobObject: process.platform === 'win32',
    });
    fs.writeFileSync(stdoutLogPath, String(sandboxRes.stdout || ''), 'utf8');
    fs.writeFileSync(stderrLogPath, String(sandboxRes.stderr || ''), 'utf8');
    if (!sandboxRes.ok || sandboxRes.exitCode !== 0) {
      throw new Error(`CANARY_SANDBOX_FAILED: exit=${sandboxRes.exitCode} stderr=${String(sandboxRes.stderr || '').slice(0, 200)}`);
    }
    if (process.platform === 'win32' && sandboxRes.jobObjectUsed !== true) {
      throw new Error('CANARY_JOB_OBJECT_NOT_BOUND: Win32 JobObject execution was not confirmed');
    }
    const outputFile = path.join(gitRepoDir, 'canary-output.txt');
    if (!fs.existsSync(outputFile) || fs.readFileSync(outputFile, 'utf8').trim() !== 'CANARY_OK') {
      throw new Error('CANARY_OUTPUT_FILE_MISSING_OR_INVALID');
    }

    // 6. Real commit, completeRun, cross-vendor review & hash-chain verification
    runGit(gitRepoDir, ['add', 'canary-output.txt']);
    runGit(gitRepoDir, ['commit', '-m', 'chore(canary): verified E2E output']);
    const headSha = runGit(gitRepoDir, ['rev-parse', 'HEAD']);
    if (!headSha || headSha === baseSha) {
      throw new Error('CANARY_COMMIT_MISSING');
    }
    ledger.completeRun({
      runId,
      fencingToken: lease.assignment.fencing_token,
      eventId: 'canary-complete-1',
      outcome: 'SUCCEEDED',
      headSha,
      durationSec: Math.round(((Date.now() - startedAt) / 1000) * 100) / 100,
      acceptedOutcome: true,
      nowUtc: new Date().toISOString(),
    });
    const afterRunTask = ledger.getTask(canaryTaskId);
    ledger.transitionTask({
      taskId: canaryTaskId,
      toState: 'IN_REVIEW',
      expectedVersion: afterRunTask.expected_version,
      eventId: 'canary-in-review-1',
      reason: 'Canary artifact verified; entering independent cross-vendor review',
      headSha,
      nowUtc: new Date().toISOString(),
    });
    const diffDigest = crypto.createHash('sha256').update(`${baseSha}..${headSha}`, 'utf8').digest('hex');
    ledger.recordReview({
      taskId: canaryTaskId,
      assignmentId: lease.assignment.assignment_id,
      reviewerProviderId: 'canary-reviewer',
      reviewerModelId: 'canary-review-local',
      reviewerVendorFamily: 'anthropic',
      authorVendorFamily: 'openai',
      independenceScore: 1,
      headSha,
      baseSha,
      diffDigest,
      verdict: 'APPROVE',
      findings: [],
      contextIsolated: true,
      eventId: 'canary-review-1',
      nowUtc: new Date().toISOString(),
    });

    const status = ledger.getStatus({ verifyChain: true });
    const chain = ledger.verifyChain();
    const tasksCount = ledger.db.prepare('SELECT COUNT(*) AS c FROM tasks').get().c;
    const runsCount = ledger.db.prepare('SELECT COUNT(*) AS c FROM runs').get().c;
    if (tasksCount < 1 || runsCount < 1 || !chain.valid || !status.hashChain?.valid) {
      throw new Error(`CANARY_FINAL_ASSERT_FAILED: tasks=${tasksCount} runs=${runsCount} chain=${JSON.stringify(chain)}`);
    }

    return {
      command: 'canary',
      ok: true,
      durationMs: Date.now() - startedAt,
      tasksCount: Number(tasksCount),
      runsCount: Number(runsCount),
      hashChain: chain,
      executionIntent: {
        state: intentRes.state,
        evidenceOk: evidenceCheck.ok,
        evidenceLineCount: Number(evidenceCheck.lineCount),
      },
      credentialBroker: {
        leaseIssued,
        redactedOk,
        ssrfBlocksMetadata,
      },
      sandbox: {
        mode: 'job_object',
        win32JobObjectUsed: Boolean(sandboxRes.jobObjectUsed),
        exitCode: sandboxRes.exitCode,
      },
      commitSha: headSha,
    };
  } finally {
    broker.revokeRunLeases(runId);
    try { intentStore?.close(); } catch { /* ignore */ }
    try { ledger?.close(); } catch { /* ignore */ }
    const resolvedTmp = path.resolve(tmpDir);
    if (resolvedTmp.startsWith(tmpParent + path.sep) && path.basename(resolvedTmp).startsWith('df-orch-canary-')) {
      fs.rmSync(resolvedTmp, { recursive: true, force: true });
    }
  }
}
