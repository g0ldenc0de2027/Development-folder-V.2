import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {
  ACTIVE_TASK_STATES,
  ALLOWED_TRANSITIONS,
  CHANNELS,
  RUN_STATES,
  TASK_STATES
} from './schema.mjs';
import {
  ArbiterError,
  appendEvent,
  computeCardHash,
  openLedgerDb,
  verifyHashChain,
  withImmediateTx
} from './db.mjs';
import {
  getModelTelemetryStats,
  recordRunTelemetry,
  updateCliFreshness,
  upsertProviderHealth
} from './telemetry-store.mjs';
import { getPermit, issuePermit, revokePermit, consumePermitInTx } from './permits.mjs';
import {
  getBudgetSnapshot,
  invalidateReservationsOnSpecEpochChange,
  recordAcceptedOutcome,
  recordIncrementalSpend,
  releaseReservationNoEffectInTx,
  reserveBudgetInTx,
  setProjectBudget,
  settleReservationInTx,
  validateOptionalCostUsd
} from './budget-tx.mjs';
import { recordPilotSubmission } from './pilot-parser.mjs';

const LEASE_EXTEND_DRIFT_MS = 30_000;

/**
 * Computes a deterministic host boot identifier aligned with CLI reconcile buckets (60s granularity).
 * @returns {string}
 */
export function computeCurrentBootId() {
  const bootEpochBucket = Math.floor((Date.now() - os.uptime() * 1000) / 60_000) * 60_000;
  return `${os.hostname()}:${bootEpochBucket}`;
}

/**
 * Normalizes a repository-relative path for deterministic write_set collision checks.
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeRelPath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  let norm = rawPath.trim().replaceAll('\\', '/').replace(/\/+/g, '/');
  if (!norm) return '';
  norm = path.posix.normalize(norm).replace(/^\/+/, '');
  if (norm.startsWith('./')) {
    norm = norm.slice(2);
  }
  if (norm.length > 1 && norm.endsWith('/')) {
    norm = norm.slice(0, -1);
  }
  return norm.toLowerCase();
}

function globBasePrefix(normPath) {
  const wildcardMatch = /[*?\[]/.exec(normPath);
  if (!wildcardMatch) {
    return { rawPrefix: normPath, base: normPath, hasWildcard: false, endsAtDirBoundary: true };
  }
  const rawPrefix = normPath.slice(0, wildcardMatch.index);
  const endsAtDirBoundary = rawPrefix.length === 0 || rawPrefix.endsWith('/');
  let base = rawPrefix;
  while (base.endsWith('/') && base.length > 1) {
    base = base.slice(0, -1);
  }
  if (base === '/') base = '';
  return { rawPrefix, base, hasWildcard: true, endsAtDirBoundary };
}

function pathsOverlap(normA, normB) {
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  const ga = globBasePrefix(normA);
  const gb = globBasePrefix(normB);
  if (normA === '.' || normB === '.' || normA === '*' || normB === '*' || ga.base === '' || gb.base === '' || ga.base === '.' || gb.base === '.') {
    return true;
  }
  if (ga.base === gb.base) return true;
  if (gb.base.startsWith(`${ga.base}/`) || ga.base.startsWith(`${gb.base}/`)) return true;
  if (ga.hasWildcard && !ga.endsAtDirBoundary && gb.base.startsWith(ga.base)) return true;
  if (gb.hasWildcard && !gb.endsAtDirBoundary && ga.base.startsWith(gb.base)) return true;
  return false;
}

/**
 * Detects overlapping file/directory scopes between two write_sets.
 * @param {string[]} setA
 * @param {string[]} setB
 * @returns {string[]}
 */
export function writeSetsOverlap(setA, setB) {
  const normA = (Array.isArray(setA) ? setA : []).map(normalizeRelPath).filter(Boolean);
  const normB = (Array.isArray(setB) ? setB : []).map(normalizeRelPath).filter(Boolean);
  const overlaps = new Set();
  for (const a of normA) {
    for (const b of normB) {
      if (pathsOverlap(a, b)) {
        overlaps.add(a.length >= b.length ? a : b);
      }
    }
  }
  return [...overlaps];
}

function parseJsonArray(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function addSecondsIso(isoUtc, seconds) {
  const ms = Date.parse(isoUtc);
  const base = Number.isFinite(ms) ? ms : Date.now();
  return new Date(base + seconds * 1000).toISOString();
}

function defaultIsProcessAlive(run) {
  if (!run?.os_pid || !Number.isInteger(run.os_pid) || run.os_pid <= 0) {
    return false;
  }
  try {
    process.kill(run.os_pid, 0);
    return true;
  } catch {
    return false;
  }
}

function defaultCheckWorktreeEffect(_task, run) {
  if (run?.state === 'STARTING' && !run?.os_pid) {
    return { noEffectProven: true, reason: 'CRASH_BEFORE_PROCESS_SPAWN' };
  }
  return { noEffectProven: false, reason: 'SPAWNED_RUN_REQUIRES_EFFECT_AUDIT' };
}

/**
 * ARBITER transactional coordinator ledger and deterministic task/assignment/run state machine.
 */
export class ArbiterLedger {
  /**
   * @param {string} dbPath
   * @param {{ allowMemory?: boolean }} [options]
   */
  constructor(dbPath, options = {}) {
    const { db, dbPath: resolvedPath, pragmas } = openLedgerDb(dbPath, options);
    this.db = db;
    this.dbPath = resolvedPath;
    this.pragmas = pragmas;
  }

  close() {
    this.db.close();
  }

  verifyChain() {
    return verifyHashChain(this.db);
  }

  listEvents({ limit = 50, taskId = null } = {}) {
    const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 50));
    if (taskId) {
      return this.db
        .prepare('SELECT * FROM events WHERE task_id = ? ORDER BY seq DESC LIMIT ?')
        .all(taskId, safeLimit);
    }
    return this.db
      .prepare('SELECT * FROM events ORDER BY seq DESC LIMIT ?')
      .all(safeLimit);
  }

  getStats(filters = {}) {
    return getModelTelemetryStats(this.db, filters);
  }

  upsertProviderHealth(params) {
    return upsertProviderHealth(this.db, params);
  }

  updateCliFreshness(params) {
    return updateCliFreshness(this.db, params);
  }

  issuePermit(params) {
    return issuePermit(this.db, params);
  }

  revokePermit(params) {
    return revokePermit(this.db, params);
  }

  getPermit(permitId) {
    return getPermit(this.db, permitId);
  }

  setProjectBudget(params) {
    return setProjectBudget(this.db, params);
  }

  getBudgetSnapshot(params) {
    return getBudgetSnapshot(this.db, params);
  }

  recordIncrementalSpend(params) {
    return recordIncrementalSpend(this.db, params);
  }

  settleReservation(params) {
    return settleReservationInTx(this.db, params);
  }

  invalidateSpecEpochReservations(params) {
    return invalidateReservationsOnSpecEpochChange(this.db, params);
  }

  recordAcceptedOutcome(params) {
    return recordAcceptedOutcome(this.db, params);
  }

  recordPilotSubmission(params) {
    return recordPilotSubmission(this.db, params);
  }

  getDispatchOutbox(outboxId) {
    return this.db.prepare('SELECT * FROM dispatch_outbox WHERE outbox_id = ?').get(outboxId) ?? null;
  }

  getOutboxByRun(runId) {
    return this.db.prepare('SELECT * FROM dispatch_outbox WHERE run_id = ?').get(runId) ?? null;
  }

  getCoordinatorLease() {
    return this.db.prepare('SELECT * FROM coordinator_leases WHERE id = 1').get() ?? null;
  }

  getTask(taskId) {
    return this.db.prepare('SELECT * FROM tasks WHERE task_id = ?').get(taskId) ?? null;
  }

  getAssignment(assignmentId) {
    return this.db.prepare('SELECT * FROM assignments WHERE assignment_id = ?').get(assignmentId) ?? null;
  }

  getRun(runId) {
    return this.db.prepare('SELECT * FROM runs WHERE run_id = ?').get(runId) ?? null;
  }

  getStatus({ verifyChain = true } = {}) {
    const stateRows = this.db
      .prepare('SELECT lifecycle_state AS state, COUNT(*) AS cnt FROM tasks GROUP BY lifecycle_state')
      .all();
    const stateCounts = {};
    let totalTasks = 0;
    for (const row of stateRows) {
      stateCounts[row.state] = Number(row.cnt);
      totalTasks += Number(row.cnt);
    }

    const activeRuns = Number(
      this.db.prepare("SELECT COUNT(*) AS cnt FROM runs WHERE state IN ('STARTING', 'RUNNING')").get().cnt
    );
    const totalWaves = Number(this.db.prepare('SELECT COUNT(*) AS cnt FROM waves').get().cnt);
    const telemetry = this.getStats();

    return {
      dbPath: this.dbPath,
      pragmas: this.pragmas,
      coordinatorLease: this.getCoordinatorLease(),
      wavesCount: totalWaves,
      tasksTotal: totalTasks,
      tasksByState: stateCounts,
      activeRunsCount: activeRuns,
      telemetrySummary: telemetry.summary,
      hashChain: verifyChain ? this.verifyChain() : { skipped: true, reason: 'FAST_STATUS_MODE' }
    };
  }

  /**
   * Acquires or rotates the single-coordinator lease epoch.
   */
  acquireCoordinatorLease({
    principalId,
    pid = process.pid,
    pidStartUtc,
    bootId,
    ttlSec = 60,
    nowUtc = new Date().toISOString()
  }) {
    if (!principalId || !bootId) {
      throw new ArbiterError('ERR_INVALID_LEASE_ARGS', 400, 'principalId and bootId are required.');
    }
    const startUtc = pidStartUtc || nowUtc;
    const expiresUtc = addSecondsIso(nowUtc, Math.max(5, Number(ttlSec) || 60));

    return withImmediateTx(this.db, () => {
      const existing = this.getCoordinatorLease();
      const nextEpoch = existing ? Number(existing.lease_epoch) + 1 : 1;

      this.db.prepare(`
        INSERT INTO coordinator_leases (id, principal_id, pid, pid_start_utc, boot_id, lease_epoch, heartbeat_utc, expires_utc)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          principal_id = excluded.principal_id,
          pid = excluded.pid,
          pid_start_utc = excluded.pid_start_utc,
          boot_id = excluded.boot_id,
          lease_epoch = excluded.lease_epoch,
          heartbeat_utc = excluded.heartbeat_utc,
          expires_utc = excluded.expires_utc
      `).run(principalId, pid, startUtc, bootId, nextEpoch, nowUtc, expiresUtc);

      appendEvent(this.db, {
        eventId: `lease-acquire-${nextEpoch}-${crypto.randomUUID()}`,
        correlationId: `coordinator-${nextEpoch}`,
        eventType: 'COORDINATOR_LEASE_ACQUIRED',
        payload: { principalId, pid, bootId, leaseEpoch: nextEpoch, expiresUtc }
      });

      return this.getCoordinatorLease();
    });
  }

  /**
   * Renews coordinator lease and detects Sleep/Hibernate wall-clock jumps to avoid false lease kills.
   */
  heartbeatCoordinatorLease({
    principalId,
    leaseEpoch,
    ttlSec = 60,
    nowUtc = new Date().toISOString(),
    prevMonotonicMs = null,
    nowMonotonicMs = null,
    prevWallMs = null
  }) {
    const ttl = Math.max(5, Number(ttlSec) || 60);
    return withImmediateTx(this.db, () => {
      const existing = this.getCoordinatorLease();
      if (!existing) {
        throw new ArbiterError('ERR_NO_COORDINATOR_LEASE', 404, 'No active coordinator lease.');
      }
      if (existing.principal_id !== principalId || Number(existing.lease_epoch) !== Number(leaseEpoch)) {
        throw new ArbiterError(
          'ERR_STALE_LEASE_EPOCH',
          409,
          'Coordinator lease principal or epoch mismatch.',
          { expectedEpoch: existing.lease_epoch, suppliedEpoch: leaseEpoch }
        );
      }

      const nowWallMs = Date.parse(nowUtc);
      let sleepDetected = false;
      let driftMs = 0;
      if (
        prevMonotonicMs !== null &&
        nowMonotonicMs !== null &&
        prevWallMs !== null &&
        Number.isFinite(nowWallMs)
      ) {
        const wallDelta = nowWallMs - Number(prevWallMs);
        const monoDelta = Number(nowMonotonicMs) - Number(prevMonotonicMs);
        driftMs = wallDelta - monoDelta;
        if (driftMs > LEASE_EXTEND_DRIFT_MS) {
          sleepDetected = true;
        }
      }

      const expiresUtc = addSecondsIso(nowUtc, ttl);
      this.db.prepare(`
        UPDATE coordinator_leases
        SET heartbeat_utc = ?, expires_utc = ?
        WHERE id = 1 AND lease_epoch = ?
      `).run(nowUtc, expiresUtc, leaseEpoch);

      if (sleepDetected) {
        appendEvent(this.db, {
          eventId: `sleep-extend-${leaseEpoch}-${nowWallMs}-${crypto.randomUUID().slice(0, 8)}`,
          correlationId: `coordinator-${leaseEpoch}`,
          eventType: 'SLEEP_HIBERNATE_EXTENDED',
          payload: { principalId, leaseEpoch, driftMs, previousExpiresUtc: existing.expires_utc, expiresUtc }
        });
      }

      return {
        sleepDetected,
        driftMs,
        lease: this.getCoordinatorLease()
      };
    });
  }

  createWave({
    waveId,
    projectId,
    repoRoot,
    targetMode = 'HYBRID',
    specEpoch = 'v1',
    status = 'ACTIVE',
    budgetCapUsd = 25,
    nowUtc = new Date().toISOString()
  }) {
    if (!waveId || !projectId || !repoRoot) {
      throw new ArbiterError('ERR_INVALID_WAVE', 400, 'waveId, projectId, and repoRoot are required.');
    }
    return withImmediateTx(this.db, () => {
      this.db.prepare(`
        INSERT INTO waves (wave_id, project_id, repo_root, target_mode, spec_epoch, status, budget_cap_usd, spent_usd, created_at_utc, updated_at_utc)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(waveId, projectId, repoRoot, targetMode, specEpoch, status, Number(budgetCapUsd) || 0, nowUtc, nowUtc);

      appendEvent(this.db, {
        eventId: `wave-create-${waveId}`,
        correlationId: waveId,
        eventType: 'WAVE_CREATED',
        payload: { waveId, projectId, targetMode, specEpoch, budgetCapUsd }
      });

      return this.db.prepare('SELECT * FROM waves WHERE wave_id = ?').get(waveId);
    });
  }

  enqueueTask({
    taskId,
    projectId,
    waveId = null,
    title,
    ownerRole = 'WORKER',
    tier = 'C2',
    riskProfile = 'Standard',
    dataClass = 'INTERNAL',
    autonomyMode = 'A1',
    specEpoch = 'v1',
    rulesPin = 'default',
    kbPin = {},
    writeSet = [],
    denySet = [],
    taskPacket = {},
    baseSha,
    maxRevisions = 3,
    budgetCapUsd = 5,
    nowUtc = new Date().toISOString()
  }) {
    if (!taskId || !projectId || !title || !baseSha) {
      throw new ArbiterError('ERR_INVALID_TASK', 400, 'taskId, projectId, title, and baseSha are required.');
    }
    return withImmediateTx(this.db, () => {
      this.db.prepare(`
        INSERT INTO tasks (
          task_id, project_id, wave_id, title, owner_role, tier, risk_profile, data_class, autonomy_mode,
          spec_epoch, rules_pin, kb_pin_json, write_set_json, deny_set_json, task_packet_json,
          lifecycle_state, effect_state, cancel_intent, cancel_epoch, base_sha,
          revision_count, max_revisions, budget_cap_usd, expected_version, created_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', 'NONE', 'NONE', 0, ?, 0, ?, ?, 1, ?, ?)
      `).run(
        taskId, projectId, waveId, title, ownerRole, tier, riskProfile, dataClass, autonomyMode,
        specEpoch, rulesPin, JSON.stringify(kbPin), JSON.stringify(writeSet), JSON.stringify(denySet),
        JSON.stringify(taskPacket), baseSha, Number(maxRevisions) || 3, Number(budgetCapUsd) || 0,
        nowUtc, nowUtc
      );

      appendEvent(this.db, {
        eventId: `task-enqueue-${taskId}`,
        correlationId: waveId || taskId,
        taskId,
        eventType: 'TASK_QUEUED',
        payload: { taskId, projectId, ownerRole, writeSet, baseSha }
      });

      return this.getTask(taskId);
    });
  }

  /**
   * Checks whether candidate write_set overlaps any currently active task in the same project.
   */
  checkWriteSetCollision(projectId, candidateWriteSet, excludeTaskId = null) {
    const placeholders = ACTIVE_TASK_STATES.map(() => '?').join(', ');
    const rows = this.db.prepare(`
      SELECT task_id, lifecycle_state, write_set_json
      FROM tasks
      WHERE project_id = ?
        AND lifecycle_state IN (${placeholders})
    `).all(projectId, ...ACTIVE_TASK_STATES);

    const collisions = [];
    for (const row of rows) {
      if (excludeTaskId && row.task_id === excludeTaskId) continue;
      const existingWriteSet = parseJsonArray(row.write_set_json);
      const overlappingPaths = writeSetsOverlap(candidateWriteSet, existingWriteSet);
      if (overlappingPaths.length > 0) {
        collisions.push({
          taskId: row.task_id,
          lifecycleState: row.lifecycle_state,
          overlappingPaths
        });
      }
    }

    return {
      hasCollision: collisions.length > 0,
      collisions
    };
  }

  /**
   * Single-transaction permit consumption + budget reservation + outbox/assignment/run creation.
   */
  dispatchTaskWithPermit({
    taskId,
    permitId,
    operationKey,
    cardHash = null,
    reservationId = `res-${crypto.randomUUID().slice(0, 12)}`,
    estimatedCapUsd,
    providerId,
    modelId,
    channel,
    effortLevel = 'default',
    authModeActual = 'subscription',
    routingReason = 'manual',
    fallbackChain = [],
    expectedVersion,
    worktreePath = null,
    branchName = null,
    stdoutLogPath,
    stderrLogPath,
    bootId = computeCurrentBootId(),
    runId = `run-${crypto.randomUUID().slice(0, 12)}`,
    assignmentId = `asgn-${taskId}-${crypto.randomUUID().slice(0, 8)}`,
    outboxId = `obx-${crypto.randomUUID().slice(0, 12)}`,
    nowUtc = new Date().toISOString()
  }) {
    if (!CHANNELS.includes(channel)) {
      throw new ArbiterError('ERR_INVALID_CHANNEL', 400, `Unsupported channel "${channel}".`);
    }
    if (!operationKey || !permitId || !stdoutLogPath || !stderrLogPath) {
      throw new ArbiterError(
        'ERR_INVALID_DISPATCH_ARGS',
        400,
        'operationKey, permitId, stdoutLogPath, and stderrLogPath are required.'
      );
    }

    try {
      return withImmediateTx(this.db, () => {
        const task = this.getTask(taskId);
      if (!task) {
        throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${taskId}" not found.`);
      }

      const permitRow = getPermit(this.db, permitId);
      const resolvedCardHash = cardHash || permitRow?.card_hash || computeCardHash({
        taskId,
        projectId: task.project_id,
        specEpoch: task.spec_epoch,
        baseSha: task.base_sha,
        writeSet: parseJsonArray(task.write_set_json)
      });

      const existingOutbox = this.db
        .prepare('SELECT * FROM dispatch_outbox WHERE operation_key = ?')
        .get(operationKey);
      if (existingOutbox) {
        if (existingOutbox.task_id !== taskId || existingOutbox.permit_id !== permitId) {
          throw new ArbiterError(
            'ERR_OPERATION_KEY_CONFLICT',
            409,
            `Dispatch operationKey "${operationKey}" already bound to a different task or permit.`,
            {
              operationKey,
              expectedTaskId: existingOutbox.task_id,
              suppliedTaskId: taskId,
              expectedPermitId: existingOutbox.permit_id,
              suppliedPermitId: permitId
            }
          );
        }
        if (existingOutbox.card_hash !== resolvedCardHash) {
          throw new ArbiterError(
            'ERR_OPERATION_KEY_CARD_MISMATCH',
            409,
            `Dispatch operationKey "${operationKey}" already exists with a different card_hash.`,
            {
              operationKey,
              expectedCardHash: existingOutbox.card_hash,
              suppliedCardHash: resolvedCardHash
            }
          );
        }
        const existingRun = this.getRun(existingOutbox.run_id);
        const existingAsgn = this.getAssignment(existingOutbox.assignment_id);
        return {
          duplicate: true,
          applied: false,
          task: this.getTask(existingOutbox.task_id),
          assignment: existingAsgn,
          run: existingRun,
          permit: getPermit(this.db, existingOutbox.permit_id),
          reservation: this.db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(existingOutbox.reservation_id),
          outbox: existingOutbox,
          fencingToken: existingAsgn?.fencing_token ?? null
        };
      }

      if (expectedVersion !== undefined && Number(task.expected_version) !== Number(expectedVersion)) {
        throw new ArbiterError(
          'ERR_CAS_CONFLICT',
          409,
          `CAS conflict dispatching task "${taskId}": expected version ${expectedVersion}, actual ${task.expected_version}.`,
          { taskId, expectedVersion, actualVersion: task.expected_version }
        );
      }

      const activeRunForTask = this.db.prepare(`
        SELECT run_id, state FROM runs WHERE task_id = ? AND state IN ('STARTING', 'RUNNING') LIMIT 1
      `).get(taskId);
      if (activeRunForTask) {
        throw new ArbiterError(
          'ERR_CONCURRENT_RUN_ACTIVE',
          409,
          `Task "${taskId}" already has an active run "${activeRunForTask.run_id}" (${activeRunForTask.state}).`,
          { taskId, activeRunId: activeRunForTask.run_id }
        );
      }

      if (task.lifecycle_state === 'PAUSED') {
        const pausedRuns = this.db.prepare("SELECT run_id FROM runs WHERE task_id = ? AND state = 'PAUSED'").all(taskId);
        for (const pr of pausedRuns) {
          this.db.prepare(`
            UPDATE runs SET state = 'INTERRUPTED', error_code = 'RESUMED_SUPERSEDED', finished_at_utc = COALESCE(finished_at_utc, ?)
            WHERE run_id = ?
          `).run(nowUtc, pr.run_id);
          const pausedOutbox = this.getOutboxByRun(pr.run_id);
          if (pausedOutbox?.reservation_id) {
            releaseReservationNoEffectInTx(this.db, { reservationId: pausedOutbox.reservation_id, nowUtc });
          }
          if (pausedOutbox) {
            this.db.prepare("UPDATE dispatch_outbox SET status = 'RESUMED_SUPERSEDED', updated_at_utc = ? WHERE outbox_id = ?")
              .run(nowUtc, pausedOutbox.outbox_id);
          }
        }
      }

      if (['INDETERMINATE', 'UNCONFIRMED_EFFECT'].includes(task.effect_state) || task.lifecycle_state === 'RECONCILING_UNKNOWN') {
        throw new ArbiterError(
          'ERR_INDETERMINATE_EFFECT_BLOCKS_RETRY',
          409,
          `Task "${taskId}" has unresolved effect_state "${task.effect_state}" and cannot retry until no_effect_proven.`,
          { taskId, effectState: task.effect_state, lifecycleState: task.lifecycle_state }
        );
      }

      if (!['QUEUED', 'REWORK', 'PAUSED'].includes(task.lifecycle_state)) {
        throw new ArbiterError(
          'ERR_INVALID_TRANSITION',
          409,
          `Cannot dispatch task "${taskId}" from state "${task.lifecycle_state}".`,
          { taskId, currentState: task.lifecycle_state }
        );
      }

      const budgetSnap = getBudgetSnapshot(this.db, { projectId: task.project_id, specEpoch: task.spec_epoch });
      if (!budgetSnap) {
        throw new ArbiterError(
          'ERR_BUDGET_NOT_CONFIGURED',
          404,
          `Project budget not configured for project="${task.project_id}", specEpoch="${task.spec_epoch}".`
        );
      }

      const projectActiveRuns = Number(this.db.prepare(`
        SELECT COUNT(*) AS cnt
        FROM runs r
        JOIN tasks t ON r.task_id = t.task_id
        WHERE t.project_id = ? AND r.state IN ('STARTING', 'RUNNING')
      `).get(task.project_id).cnt);
      if (projectActiveRuns >= budgetSnap.maxConcurrentRuns) {
        throw new ArbiterError(
          'ERR_MAX_CONCURRENT_RUNS',
          429,
          `Project "${task.project_id}" reached max_concurrent_runs (${budgetSnap.maxConcurrentRuns}).`,
          { projectId: task.project_id, activeRuns: projectActiveRuns, maxConcurrentRuns: budgetSnap.maxConcurrentRuns }
        );
      }

      const writeSet = parseJsonArray(task.write_set_json);
      const collisionCheck = this.checkWriteSetCollision(task.project_id, writeSet, taskId);
      if (collisionCheck.hasCollision) {
        throw new ArbiterError(
          'ERR_WRITE_SET_COLLISION',
          409,
          `Write-set collision detected for task "${taskId}".`,
          { taskId, collisions: collisionCheck.collisions }
        );
      }

      const reserved = reserveBudgetInTx(this.db, {
        reservationId,
        projectId: task.project_id,
        waveId: task.wave_id,
        taskId,
        specEpoch: task.spec_epoch,
        capUsd: estimatedCapUsd ?? task.budget_cap_usd,
        nowUtc
      });

      const consumedPermit = consumePermitInTx(this.db, {
        permitId,
        operationKey,
        target: 'DISPATCH',
        cardHash: resolvedCardHash,
        taskId,
        specEpoch: task.spec_epoch,
        writeScopeDigest: computeCardHash(writeSet),
        reservationId,
        nowUtc
      });

      const lease = this.getCoordinatorLease();
      const leaseEpoch = lease ? Number(lease.lease_epoch) : 1;
      const fencingToken = crypto.randomUUID();

      this.db.prepare(`
        UPDATE assignments
        SET status = 'SUPERSEDED', finished_at_utc = COALESCE(finished_at_utc, ?)
        WHERE task_id = ? AND status IN ('CREATED', 'ACTIVE')
      `).run(nowUtc, taskId);

      const priorCountRow = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM assignments WHERE task_id = ?')
        .get(taskId);
      const attemptNo = Number(priorCountRow.cnt) + 1;
      const nextRevision = task.lifecycle_state === 'REWORK'
        ? Number(task.revision_count) + 1
        : Number(task.revision_count);

      this.db.prepare(`
        INSERT INTO assignments (
          assignment_id, task_id, revision_no, attempt_no, provider_id, model_id, channel,
          auth_mode_actual, fencing_token, lease_epoch, status, routing_reason, fallback_chain_json, started_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)
      `).run(
        assignmentId, taskId, nextRevision, attemptNo, providerId, modelId, channel,
        authModeActual, fencingToken, leaseEpoch, routingReason, JSON.stringify(fallbackChain), nowUtc
      );

      const normalizedEffort = typeof effortLevel === 'string' && effortLevel.trim().length > 0
        ? effortLevel.trim().toLowerCase()
        : 'default';

      this.db.prepare(`
        INSERT INTO runs (
          run_id, assignment_id, task_id, provider_id, model_id, channel, effort_level, state,
          boot_id, stdout_log_path, stderr_log_path, last_progress_utc, last_probe_utc, created_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'STARTING', ?, ?, ?, ?, ?, ?)
      `).run(
        runId, assignmentId, taskId, providerId, modelId, channel, normalizedEffort,
        bootId || null, stdoutLogPath, stderrLogPath, nowUtc, nowUtc, nowUtc
      );

      this.db.prepare('UPDATE reservations SET run_id = ?, updated_at_utc = ? WHERE reservation_id = ?').run(
        runId,
        nowUtc,
        reservationId
      );

      this.db.prepare(`
        INSERT INTO dispatch_outbox (
          outbox_id, operation_key, project_id, task_id, assignment_id, run_id,
          permit_id, reservation_id, card_hash, effect_axis, cancel_state, stop_epoch,
          status, created_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'POSSIBLE', 'NONE', ?, 'DISPATCHED', ?, ?)
      `).run(
        outboxId, operationKey, task.project_id, taskId, assignmentId, runId,
        permitId, reservationId, resolvedCardHash, Number(task.cancel_epoch) || 0, nowUtc, nowUtc
      );

      this.db.prepare(`
        UPDATE tasks
        SET lifecycle_state = 'RUNNING',
            effect_state = 'POSSIBLE',
            revision_count = ?,
            worktree_path = COALESCE(?, worktree_path),
            branch_name = COALESCE(?, branch_name),
            expected_version = expected_version + 1,
            updated_at_utc = ?
        WHERE task_id = ? AND expected_version = ?
      `).run(nextRevision, worktreePath, branchName, nowUtc, taskId, task.expected_version);

      appendEvent(this.db, {
        eventId: `dispatch-${outboxId}`,
        correlationId: task.wave_id || taskId,
        taskId,
        runId,
        eventType: 'DISPATCH_COMMITTED',
        payload: {
          outboxId,
          operationKey,
          permitId,
          reservationId,
          assignmentId,
          providerId,
          modelId,
          channel,
          effortLevel: normalizedEffort,
          attemptNo,
          revisionNo: nextRevision,
          fencingToken
        }
      });

      return {
        duplicate: false,
        applied: true,
        task: this.getTask(taskId),
        assignment: this.getAssignment(assignmentId),
        run: this.getRun(runId),
        permit: consumedPermit,
        reservation: this.db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(reservationId),
        outbox: this.getDispatchOutbox(outboxId),
        fencingToken
      };
      });
    } catch (err) {
      if (err instanceof ArbiterError && err.code === 'ERR_PERMIT_EXPIRED') {
        withImmediateTx(this.db, () => {
          this.db.prepare("UPDATE permits SET state = 'EXPIRED' WHERE permit_id = ? AND state = 'ISSUED'").run(permitId);
        });
      }
      throw err;
    }
  }

  /**
   * Transitions a run to PAUSED after letting the active tool step finish cleanly.
   * A PAUSED run survives SIGKILL / coordinator restart as PAUSED without error downgrade.
   */
  pauseRun({
    runId,
    fencingToken,
    activeToolCallId = null,
    observation = null,
    eventId = `pause-${runId}-${crypto.randomUUID().slice(0, 8)}`,
    nowUtc = new Date().toISOString()
  }) {
    return withImmediateTx(this.db, () => {
      const existingEvent = this.db.prepare('SELECT seq FROM events WHERE event_id = ?').get(eventId);
      if (existingEvent) {
        const currentRun = this.getRun(runId);
        return { duplicate: true, paused: true, run: currentRun, task: currentRun ? this.getTask(currentRun.task_id) : null };
      }

      const run = this.getRun(runId);
      if (!run) {
        throw new ArbiterError('ERR_RUN_NOT_FOUND', 404, `Run "${runId}" not found.`);
      }
      if (!['STARTING', 'RUNNING'].includes(run.state)) {
        throw new ArbiterError('ERR_INVALID_TRANSITION', 409, `Cannot pause run "${runId}" in state "${run.state}".`);
      }
      const assignment = this.getAssignment(run.assignment_id);
      if (!assignment || assignment.status !== 'ACTIVE' || assignment.fencing_token !== fencingToken) {
        throw new ArbiterError('ERR_STALE_FENCING_TOKEN', 409, 'Stale fencing token on pauseRun.');
      }

      const task = this.getTask(run.task_id);
      const pausePayload = observation ? { activeToolCallId, observation } : null;
      this.db.prepare(`
        UPDATE runs
        SET state = 'PAUSED',
            result_json = COALESCE(?, result_json),
            last_progress_utc = ?
        WHERE run_id = ?
      `).run(pausePayload ? JSON.stringify(pausePayload) : null, nowUtc, runId);

      this.db.prepare(`
        UPDATE tasks
        SET lifecycle_state = 'PAUSED',
            expected_version = expected_version + 1,
            updated_at_utc = ?
        WHERE task_id = ?
      `).run(nowUtc, task.task_id);

      this.db.prepare(`
        UPDATE dispatch_outbox
        SET status = 'PAUSED', updated_at_utc = ?
        WHERE run_id = ?
      `).run(nowUtc, runId);

      appendEvent(this.db, {
        eventId,
        correlationId: task.wave_id || task.task_id,
        taskId: task.task_id,
        runId,
        eventType: 'RUN_PAUSED',
        payload: { activeToolCallId, observation, preservedWriteSet: true }
      });

      return {
        duplicate: false,
        paused: true,
        run: this.getRun(runId),
        task: this.getTask(task.task_id)
      };
    });
  }

  /**
   * Interrupts a hanging model/tool call (<= 5s SLA) and emits paired InterruptEvent + AgentErrorEvent
   * sharing the exact same tool_call_id so a resumed run feeds the error back to the model.
   */
  interruptRun({
    runId,
    fencingToken,
    toolCallId,
    elapsedMs = 0,
    reason = 'OPERATOR_INTERRUPT',
    eventId = `interrupt-${runId}-${crypto.randomUUID().slice(0, 8)}`,
    nowUtc = new Date().toISOString()
  }) {
    if (!toolCallId) {
      throw new ArbiterError('ERR_TOOL_CALL_ID_REQUIRED', 400, 'toolCallId is required for interruptRun.');
    }

    return withImmediateTx(this.db, () => {
      const existingEvent = this.db.prepare('SELECT seq FROM events WHERE event_id = ?').get(eventId);
      if (existingEvent) {
        const currentRun = this.getRun(runId);
        return { duplicate: true, interrupted: true, run: currentRun, task: currentRun ? this.getTask(currentRun.task_id) : null };
      }

      const run = this.getRun(runId);
      if (!run) {
        throw new ArbiterError('ERR_RUN_NOT_FOUND', 404, `Run "${runId}" not found.`);
      }
      if (!['STARTING', 'RUNNING', 'PAUSED'].includes(run.state)) {
        throw new ArbiterError('ERR_INVALID_TRANSITION', 409, `Cannot interrupt run "${runId}" in state "${run.state}".`);
      }
      const assignment = this.getAssignment(run.assignment_id);
      if (!assignment || assignment.status !== 'ACTIVE' || assignment.fencing_token !== fencingToken) {
        throw new ArbiterError('ERR_STALE_FENCING_TOKEN', 409, 'Stale fencing token on interruptRun.');
      }

      const task = this.getTask(run.task_id);
      const nextCancelEpoch = Number(task.cancel_epoch) + 1;
      const classification = { kind: 'cancelled', retryable: true };

      this.db.prepare(`
        UPDATE runs
        SET state = 'INTERRUPTED', error_code = ?, finished_at_utc = ?
        WHERE run_id = ?
      `).run(reason, nowUtc, runId);

      this.db.prepare(`
        UPDATE assignments
        SET status = 'FAILED', finished_at_utc = ?
        WHERE assignment_id = ?
      `).run(nowUtc, assignment.assignment_id);

      this.db.prepare(`
        UPDATE tasks
        SET lifecycle_state = 'RECONCILING_UNKNOWN',
            effect_state = 'INDETERMINATE',
            cancel_intent = 'STOPPED',
            cancel_epoch = ?,
            expected_version = expected_version + 1,
            updated_at_utc = ?
        WHERE task_id = ?
      `).run(nextCancelEpoch, nowUtc, task.task_id);

      const outbox = this.getOutboxByRun(runId);
      if (outbox?.reservation_id) {
        settleReservationInTx(this.db, {
          reservationId: outbox.reservation_id,
          usageUnknown: true,
          nowUtc
        });
      }

      this.db.prepare(`
        UPDATE dispatch_outbox
        SET effect_axis = 'INDETERMINATE',
            cancel_state = 'STOPPED',
            stop_epoch = ?,
            status = 'INTERRUPTED',
            recovery_reason = 'user_interrupt',
            classification_json = ?,
            updated_at_utc = ?
        WHERE run_id = ?
      `).run(nextCancelEpoch, JSON.stringify(classification), nowUtc, runId);

      const withinSla = Number(elapsedMs) <= 5000;
      appendEvent(this.db, {
        eventId,
        correlationId: task.wave_id || task.task_id,
        taskId: task.task_id,
        runId,
        eventType: 'RUN_INTERRUPTED',
        payload: { toolCallId, elapsedMs: Number(elapsedMs) || 0, withinSla, reason, stopEpoch: nextCancelEpoch }
      });

      appendEvent(this.db, {
        eventId: `${eventId}-agent-error`,
        correlationId: task.wave_id || task.task_id,
        taskId: task.task_id,
        runId,
        eventType: 'AGENT_ERROR_EVENT',
        payload: {
          tool_call_id: toolCallId,
          recovery_reason: 'user_interrupt',
          classification,
          message: `Run interrupted by operator during tool call ${toolCallId}.`
        }
      });

      return {
        duplicate: false,
        interrupted: true,
        withinSla,
        toolCallId,
        stopEpoch: nextCancelEpoch,
        run: this.getRun(runId),
        task: this.getTask(task.task_id),
        outbox: this.getOutboxByRun(runId)
      };
    });
  }

  /**
   * Marks a timeout after an external call started as INDETERMINATE (never FAILED),
   * books conservative UNKNOWN!=0 budget liability, and blocks blind retry until read-back.
   */
  markExternalEffectTimeout({
    runId,
    fencingToken,
    worstCaseUsd = null,
    eventId = `timeout-ind-${runId}`,
    nowUtc = new Date().toISOString()
  }) {
    return withImmediateTx(this.db, () => {
      const existingEvent = this.db.prepare('SELECT seq FROM events WHERE event_id = ?').get(eventId);
      if (existingEvent) {
        const currentRun = this.getRun(runId);
        return { duplicate: true, run: currentRun, task: currentRun ? this.getTask(currentRun.task_id) : null };
      }

      const run = this.getRun(runId);
      if (!run) {
        throw new ArbiterError('ERR_RUN_NOT_FOUND', 404, `Run "${runId}" not found.`);
      }
      const assignment = this.getAssignment(run.assignment_id);
      if (!assignment || assignment.status !== 'ACTIVE' || assignment.fencing_token !== fencingToken) {
        throw new ArbiterError('ERR_STALE_FENCING_TOKEN', 409, 'Stale fencing token on markExternalEffectTimeout.');
      }
      const task = this.getTask(run.task_id);

      this.db.prepare(`
        UPDATE runs
        SET state = 'TIMED_OUT', error_code = 'EXTERNAL_EFFECT_TIMEOUT_INDETERMINATE', finished_at_utc = ?
        WHERE run_id = ?
      `).run(nowUtc, runId);

      this.db.prepare(`
        UPDATE assignments
        SET status = 'RECONCILING', finished_at_utc = COALESCE(finished_at_utc, ?)
        WHERE assignment_id = ?
      `).run(nowUtc, assignment.assignment_id);

      this.db.prepare(`
        UPDATE tasks
        SET lifecycle_state = 'RECONCILING_UNKNOWN',
            effect_state = 'INDETERMINATE',
            expected_version = expected_version + 1,
            updated_at_utc = ?
        WHERE task_id = ?
      `).run(nowUtc, task.task_id);

      const outbox = this.getOutboxByRun(runId);
      if (outbox) {
        this.db.prepare(`
          UPDATE dispatch_outbox
          SET effect_axis = 'INDETERMINATE',
              status = 'INDETERMINATE',
              recovery_reason = 'external_timeout',
              updated_at_utc = ?
          WHERE outbox_id = ?
        `).run(nowUtc, outbox.outbox_id);

        settleReservationInTx(this.db, {
          reservationId: outbox.reservation_id,
          usageUnknown: true,
          worstCaseUsd,
          nowUtc
        });
      }

      appendEvent(this.db, {
        eventId,
        correlationId: task.wave_id || task.task_id,
        taskId: task.task_id,
        runId,
        eventType: 'RUN_TIMEOUT_INDETERMINATE',
        payload: { effectState: 'INDETERMINATE', retryBlockedUntilReadBack: true }
      });

      return {
        duplicate: false,
        run: this.getRun(runId),
        task: this.getTask(task.task_id),
        outbox: this.getOutboxByRun(runId)
      };
    });
  }

  /**
   * Resolves an INDETERMINATE / RECONCILING_UNKNOWN task via external read-back evidence.
   */
  resolveEffectReadBack({
    taskId,
    runId = null,
    noEffectProven,
    evidence = '',
    eventId = `readback-${taskId}-${crypto.randomUUID().slice(0, 8)}`,
    nowUtc = new Date().toISOString()
  }) {
    return withImmediateTx(this.db, () => {
      const existingEvent = this.db.prepare('SELECT seq FROM events WHERE event_id = ?').get(eventId);
      if (existingEvent) {
        return { duplicate: true, task: this.getTask(taskId) };
      }

      const task = this.getTask(taskId);
      if (!task) {
        throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${taskId}" not found.`);
      }
      if (!['RECONCILING_UNKNOWN', 'NEEDS_OWNER', 'RUNNING'].includes(task.lifecycle_state)) {
        throw new ArbiterError(
          'ERR_INVALID_TRANSITION',
          409,
          `Cannot resolve effect read-back for task "${taskId}" in state "${task.lifecycle_state}".`
        );
      }

      const outbox = runId ? this.getOutboxByRun(runId) : this.db.prepare(
        'SELECT * FROM dispatch_outbox WHERE task_id = ? ORDER BY created_at_utc DESC LIMIT 1'
      ).get(taskId);
      if (runId && outbox && outbox.task_id !== taskId) {
        throw new ArbiterError(
          'ERR_RUN_TASK_MISMATCH',
          409,
          `Run "${runId}" belongs to task "${outbox.task_id}", not "${taskId}".`
        );
      }

      const finalState = noEffectProven ? 'QUEUED' : 'NEEDS_OWNER';
      const finalEffectState = noEffectProven ? 'NO_EFFECT_PROVEN' : 'APPLIED';
      const finalAxis = noEffectProven ? 'NONE' : 'APPLIED';

      this.db.prepare(`
        UPDATE tasks
        SET lifecycle_state = ?,
            effect_state = ?,
            expected_version = expected_version + 1,
            updated_at_utc = ?
        WHERE task_id = ?
      `).run(finalState, finalEffectState, nowUtc, taskId);

      if (outbox) {
        this.db.prepare(`
          UPDATE dispatch_outbox
          SET effect_axis = ?,
              status = ?,
              updated_at_utc = ?
          WHERE outbox_id = ?
        `).run(finalAxis, noEffectProven ? 'RESOLVED_NO_EFFECT' : 'RESOLVED_APPLIED_NEEDS_OWNER', nowUtc, outbox.outbox_id);

        if (noEffectProven && outbox.reservation_id) {
          releaseReservationNoEffectInTx(this.db, {
            reservationId: outbox.reservation_id,
            nowUtc
          });
        } else if (!noEffectProven && outbox.reservation_id) {
          const resRow = this.db.prepare('SELECT state FROM reservations WHERE reservation_id = ?').get(outbox.reservation_id);
          if (resRow && resRow.state === 'ACTIVE') {
            settleReservationInTx(this.db, { reservationId: outbox.reservation_id, usageUnknown: true, nowUtc });
          }
        }
      }

      appendEvent(this.db, {
        eventId,
        correlationId: task.wave_id || taskId,
        taskId,
        runId: runId || outbox?.run_id || null,
        eventType: noEffectProven ? 'EFFECT_NO_EFFECT_PROVEN' : 'EFFECT_APPLIED_REQUIRES_OWNER',
        payload: { finalState, finalEffectState, evidence }
      });

      return {
        duplicate: false,
        noEffectProven: Boolean(noEffectProven),
        task: this.getTask(taskId),
        outbox: outbox ? this.getDispatchOutbox(outbox.outbox_id) : null
      };
    });
  }

  /**
   * Opens a new Revision (separate from Attempt) when goal, acceptance criteria, or spec_epoch change.
   */
  openRevision({
    taskId,
    newSpecEpoch = null,
    reason = '',
    updatedTaskPacket = null,
    eventId = `rev-${taskId}-${crypto.randomUUID().slice(0, 8)}`,
    nowUtc = new Date().toISOString()
  }) {
    return withImmediateTx(this.db, () => {
      const existingEvent = this.db.prepare('SELECT seq FROM events WHERE event_id = ?').get(eventId);
      if (existingEvent) {
        return this.getTask(taskId);
      }

      const task = this.getTask(taskId);
      if (!task) {
        throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${taskId}" not found.`);
      }
      if (['MERGED', 'CANCELLED'].includes(task.lifecycle_state)) {
        throw new ArbiterError('ERR_TERMINAL_TASK', 409, `Cannot open revision on terminal task "${taskId}".`);
      }

      const oldSpecEpoch = task.spec_epoch;
      const targetEpoch = newSpecEpoch || oldSpecEpoch;
      const nextRevision = Number(task.revision_count) + 1;

      this.db.prepare(`
        UPDATE runs
        SET state = 'INTERRUPTED', error_code = 'REVISION_SUPERSEDED', finished_at_utc = COALESCE(finished_at_utc, ?)
        WHERE task_id = ? AND state IN ('STARTING', 'RUNNING', 'PAUSED')
      `).run(nowUtc, taskId);

      this.db.prepare(`
        UPDATE assignments
        SET status = 'SUPERSEDED', finished_at_utc = COALESCE(finished_at_utc, ?)
        WHERE task_id = ? AND status IN ('CREATED', 'ACTIVE', 'RECONCILING')
      `).run(nowUtc, taskId);

      invalidateReservationsOnSpecEpochChange(this.db, {
        projectId: task.project_id,
        taskId,
        oldSpecEpoch,
        newSpecEpoch: targetEpoch,
        nowUtc
      });

      this.db.prepare(`
        UPDATE tasks
        SET lifecycle_state = 'QUEUED',
            cancel_intent = 'NONE',
            spec_epoch = ?,
            revision_count = ?,
            task_packet_json = COALESCE(?, task_packet_json),
            expected_version = expected_version + 1,
            updated_at_utc = ?
        WHERE task_id = ?
      `).run(
        targetEpoch,
        nextRevision,
        updatedTaskPacket ? JSON.stringify(updatedTaskPacket) : null,
        nowUtc,
        taskId
      );

      appendEvent(this.db, {
        eventId,
        correlationId: task.wave_id || taskId,
        taskId,
        eventType: 'TASK_REVISION_OPENED',
        payload: { oldSpecEpoch, newSpecEpoch: targetEpoch, revisionNo: nextRevision, reason }
      });

      return this.getTask(taskId);
    });
  }

  /**
   * Atomically leases a QUEUED or REWORK task to a specific provider + model + channel with CAS & fencing token.
   */
  leaseTask({
    taskId,
    assignmentId = `asgn-${taskId}-${crypto.randomUUID().slice(0, 8)}`,
    providerId,
    modelId,
    channel,
    authModeActual = 'subscription',
    routingReason = 'manual',
    fallbackChain = [],
    expectedVersion,
    worktreePath = null,
    branchName = null,
    nowUtc = new Date().toISOString()
  }) {
    if (!CHANNELS.includes(channel)) {
      throw new ArbiterError('ERR_INVALID_CHANNEL', 400, `Unsupported channel "${channel}".`);
    }

    return withImmediateTx(this.db, () => {
      const task = this.getTask(taskId);
      if (!task) {
        throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${taskId}" not found.`);
      }
      if (!['QUEUED', 'REWORK'].includes(task.lifecycle_state)) {
        throw new ArbiterError(
          'ERR_INVALID_TRANSITION',
          409,
          `Cannot lease task "${taskId}" from state "${task.lifecycle_state}".`,
          { taskId, currentState: task.lifecycle_state }
        );
      }
      if (expectedVersion !== undefined && Number(task.expected_version) !== Number(expectedVersion)) {
        throw new ArbiterError(
          'ERR_CAS_CONFLICT',
          409,
          `CAS conflict leasing task "${taskId}": expected version ${expectedVersion}, actual ${task.expected_version}.`,
          { taskId, expectedVersion, actualVersion: task.expected_version }
        );
      }

      const writeSet = parseJsonArray(task.write_set_json);
      const collisionCheck = this.checkWriteSetCollision(task.project_id, writeSet, taskId);
      if (collisionCheck.hasCollision) {
        throw new ArbiterError(
          'ERR_WRITE_SET_COLLISION',
          409,
          `Write-set collision detected for task "${taskId}".`,
          { taskId, collisions: collisionCheck.collisions }
        );
      }

      const lease = this.getCoordinatorLease();
      const leaseEpoch = lease ? Number(lease.lease_epoch) : 1;
      const fencingToken = crypto.randomUUID();

      // Supersede any stale active assignments and prior APPROVE reviews for this task
      this.db.prepare(`
        UPDATE assignments
        SET status = 'SUPERSEDED', finished_at_utc = COALESCE(finished_at_utc, ?)
        WHERE task_id = ? AND status IN ('CREATED', 'ACTIVE')
      `).run(nowUtc, taskId);
      this.db.prepare(`
        UPDATE reviews
        SET verdict = 'SUPERSEDED'
        WHERE task_id = ? AND verdict = 'APPROVE'
      `).run(taskId);

      const priorCountRow = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM assignments WHERE task_id = ?')
        .get(taskId);
      const attemptNo = Number(priorCountRow.cnt) + 1;
      const nextRevision = task.lifecycle_state === 'REWORK'
        ? Number(task.revision_count) + 1
        : Number(task.revision_count);

      this.db.prepare(`
        INSERT INTO assignments (
          assignment_id, task_id, revision_no, attempt_no, provider_id, model_id, channel,
          auth_mode_actual, fencing_token, lease_epoch, status, routing_reason, fallback_chain_json, started_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)
      `).run(
        assignmentId, taskId, nextRevision, attemptNo, providerId, modelId, channel,
        authModeActual, fencingToken, leaseEpoch, routingReason, JSON.stringify(fallbackChain), nowUtc
      );

      this.db.prepare(`
        UPDATE tasks
        SET lifecycle_state = 'LEASED',
            revision_count = ?,
            worktree_path = COALESCE(?, worktree_path),
            branch_name = COALESCE(?, branch_name),
            expected_version = expected_version + 1,
            updated_at_utc = ?
        WHERE task_id = ? AND expected_version = ?
      `).run(nextRevision, worktreePath, branchName, nowUtc, taskId, task.expected_version);

      appendEvent(this.db, {
        eventId: `task-lease-${assignmentId}`,
        correlationId: task.wave_id || taskId,
        taskId,
        eventType: 'TASK_LEASED',
        payload: { assignmentId, providerId, modelId, channel, attemptNo, revisionNo: nextRevision, fencingToken }
      });

      return {
        task: this.getTask(taskId),
        assignment: this.getAssignment(assignmentId),
        fencingToken
      };
    });
  }

  /**
   * Commits a pre-spawn STARTING run record BEFORE spawning the OS worker process.
   */
  beginPreSpawnRun({
    runId = `run-${crypto.randomUUID().slice(0, 12)}`,
    taskId,
    assignmentId,
    fencingToken,
    stdoutLogPath,
    stderrLogPath,
    bootId,
    nowUtc = new Date().toISOString()
  }) {
    if (!stdoutLogPath || !stderrLogPath) {
      throw new ArbiterError('ERR_INVALID_RUN_LOGS', 400, 'stdoutLogPath and stderrLogPath are required.');
    }

    return withImmediateTx(this.db, () => {
      const assignment = this.getAssignment(assignmentId);
      if (!assignment || assignment.task_id !== taskId) {
        throw new ArbiterError('ERR_ASSIGNMENT_NOT_FOUND', 404, `Assignment "${assignmentId}" not found for "${taskId}".`);
      }
      if (assignment.status !== 'ACTIVE' || assignment.fencing_token !== fencingToken) {
        throw new ArbiterError(
          'ERR_STALE_FENCING_TOKEN',
          409,
          'Stale or inactive fencing token on beginPreSpawnRun.',
          { assignmentId, status: assignment.status }
        );
      }

      const task = this.getTask(taskId);
      if (!task || task.lifecycle_state !== 'LEASED') {
        throw new ArbiterError(
          'ERR_INVALID_TRANSITION',
          409,
          `Task "${taskId}" must be LEASED before starting run (current: "${task?.lifecycle_state}").`
        );
      }

      this.db.prepare(`
        INSERT INTO runs (
          run_id, assignment_id, task_id, provider_id, model_id, channel, state,
          boot_id, stdout_log_path, stderr_log_path, last_progress_utc, last_probe_utc, created_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, 'STARTING', ?, ?, ?, ?, ?, ?)
      `).run(
        runId, assignmentId, taskId, assignment.provider_id, assignment.model_id, assignment.channel,
        bootId || null, stdoutLogPath, stderrLogPath, nowUtc, nowUtc, nowUtc
      );

      this.db.prepare(`
        UPDATE tasks
        SET lifecycle_state = 'RUNNING',
            effect_state = 'UNKNOWN_PENDING',
            expected_version = expected_version + 1,
            updated_at_utc = ?
        WHERE task_id = ?
      `).run(nowUtc, taskId);

      appendEvent(this.db, {
        eventId: `run-starting-${runId}`,
        correlationId: task.wave_id || taskId,
        taskId,
        runId,
        eventType: 'RUN_STARTING',
        payload: { assignmentId, providerId: assignment.provider_id, modelId: assignment.model_id, channel: assignment.channel }
      });

      return {
        run: this.getRun(runId),
        task: this.getTask(taskId)
      };
    });
  }

  /**
   * Transitions a pre-spawn STARTING run to RUNNING once OS process PID & start timestamp are captured.
   */
  markRunSpawned({
    runId,
    fencingToken,
    osPid,
    osPidStartUtc,
    bootId,
    externalSessionId = null,
    nowUtc = new Date().toISOString()
  }) {
    return withImmediateTx(this.db, () => {
      const run = this.getRun(runId);
      if (!run) {
        throw new ArbiterError('ERR_RUN_NOT_FOUND', 404, `Run "${runId}" not found.`);
      }
      const assignment = this.getAssignment(run.assignment_id);
      if (!assignment || assignment.status !== 'ACTIVE' || assignment.fencing_token !== fencingToken) {
        throw new ArbiterError('ERR_STALE_FENCING_TOKEN', 409, 'Stale fencing token on markRunSpawned.');
      }

      this.db.prepare(`
        UPDATE runs
        SET state = 'RUNNING',
            os_pid = ?,
            os_pid_start_utc = ?,
            boot_id = ?,
            external_session_id = COALESCE(?, external_session_id),
            last_progress_utc = ?,
            last_probe_utc = ?
        WHERE run_id = ?
      `).run(osPid, osPidStartUtc || nowUtc, bootId || run.boot_id, externalSessionId, nowUtc, nowUtc, runId);

      appendEvent(this.db, {
        eventId: `run-spawned-${runId}`,
        correlationId: run.task_id,
        taskId: run.task_id,
        runId,
        eventType: 'RUN_SPAWNED',
        payload: { osPid, bootId }
      });

      return this.getRun(runId);
    });
  }

  /**
   * Updates worker progress cursor with fencing token validation.
   */
  recordRunProgress({ runId, fencingToken, progressCursor, nowUtc = new Date().toISOString() }) {
    return withImmediateTx(this.db, () => {
      const run = this.getRun(runId);
      if (!run) {
        throw new ArbiterError('ERR_RUN_NOT_FOUND', 404, `Run "${runId}" not found.`);
      }
      const assignment = this.getAssignment(run.assignment_id);
      if (!assignment || assignment.status !== 'ACTIVE' || assignment.fencing_token !== fencingToken) {
        throw new ArbiterError('ERR_STALE_FENCING_TOKEN', 409, 'Stale fencing token on recordRunProgress.');
      }

      this.db.prepare(`
        UPDATE runs
        SET progress_cursor = ?, last_progress_utc = ?, last_probe_utc = ?, probe_fail_streak = 0
        WHERE run_id = ?
      `).run(Number(progressCursor) || 0, nowUtc, nowUtc, runId);

      return this.getRun(runId);
    });
  }

  /**
   * Idempotently completes a run, enforces fencing token & CAS, transitions task state, and updates model_telemetry_stats.
   */
  completeRun({
    runId,
    fencingToken,
    eventId,
    outcome,
    headSha = null,
    tokensIn = 0,
    tokensCached = 0,
    tokensOut = 0,
    quotaUnits = 0,
    costUsdActual = null,
    costUsdEstimated = 0,
    cacheSavingsUsd = 0,
    durationSec = 0,
    locAdded = 0,
    locDeleted = 0,
    wasteRatio = 0,
    wasteSignals = [],
    errorCode = null,
    resultPayload = null,
    scopeViolation = false,
    oracleFailure = false,
    domain = null,
    domainScore = null,
    effortLevel = null,
    acceptedOutcome = false,
    nowUtc = new Date().toISOString()
  }) {
    if (!['SUCCEEDED', 'FAILED', 'TIMED_OUT', 'KILLED', 'UNKNOWN_PROCESS'].includes(outcome)) {
      throw new ArbiterError('ERR_INVALID_RUN_OUTCOME', 400, `Unsupported run outcome "${outcome}".`);
    }
    if (!eventId) {
      throw new ArbiterError('ERR_INVALID_EVENT_ID', 400, 'eventId is required for idempotent completeRun.');
    }

    return withImmediateTx(this.db, () => {
      const existingEvent = this.db
        .prepare('SELECT seq, event_hash FROM events WHERE event_id = ?')
        .get(eventId);
      if (existingEvent) {
        const currentRun = this.getRun(runId);
        const currentTask = currentRun ? this.getTask(currentRun.task_id) : null;
        return {
          duplicate: true,
          applied: false,
          run: currentRun,
          task: currentTask,
          eventSeq: existingEvent.seq
        };
      }

      const validatedActualUsd = validateOptionalCostUsd(costUsdActual, 'costUsdActual');

      const run = this.getRun(runId);
      if (!run) {
        throw new ArbiterError('ERR_RUN_NOT_FOUND', 404, `Run "${runId}" not found.`);
      }
      const assignment = this.getAssignment(run.assignment_id);
      if (!assignment || assignment.status !== 'ACTIVE' || assignment.fencing_token !== fencingToken) {
        throw new ArbiterError(
          'ERR_STALE_FENCING_TOKEN',
          409,
          'Stale or inactive fencing token on completeRun.',
          { runId, assignmentStatus: assignment?.status ?? null }
        );
      }
      const task = this.getTask(run.task_id);
      if (!task) {
        throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${run.task_id}" not found.`);
      }

      const succeeded = outcome === 'SUCCEEDED';
      const timeoutOrCrash = outcome === 'TIMED_OUT' || outcome === 'UNKNOWN_PROCESS';
      const nextAssignmentStatus = succeeded
        ? 'COMPLETED'
        : (timeoutOrCrash ? 'RECONCILING' : 'FAILED');

      let nextTaskState;
      let nextEffectState = task.effect_state;
      if (succeeded) {
        nextTaskState = 'VERIFYING';
        nextEffectState = 'DIFF_CAPTURED';
      } else if (timeoutOrCrash) {
        nextTaskState = 'RECONCILING_UNKNOWN';
        nextEffectState = 'UNKNOWN_PENDING';
      } else {
        nextTaskState = Number(task.revision_count) + 1 >= Number(task.max_revisions)
          ? 'NEEDS_OWNER'
          : 'REWORK';
      }

      this.db.prepare(`
        UPDATE runs
        SET state = ?,
            tokens_in = ?,
            tokens_cached = ?,
            tokens_out = ?,
            quota_units = ?,
            cost_usd_actual = ?,
            cost_usd_estimated = ?,
            cache_savings_usd = ?,
            duration_sec = ?,
            loc_added = ?,
            loc_deleted = ?,
            waste_ratio = ?,
            waste_signals_json = ?,
            error_code = ?,
            result_json = ?,
            finished_at_utc = ?
        WHERE run_id = ?
      `).run(
        outcome,
        Math.max(0, Number(tokensIn) || 0),
        Math.max(0, Number(tokensCached) || 0),
        Math.max(0, Number(tokensOut) || 0),
        Math.max(0, Number(quotaUnits) || 0),
        validatedActualUsd,
        Math.max(0, Number(costUsdEstimated) || 0),
        Math.max(0, Number(cacheSavingsUsd) || 0),
        Math.max(0, Number(durationSec) || 0),
        Math.max(0, Number(locAdded) || 0),
        Math.max(0, Number(locDeleted) || 0),
        Math.max(0, Number(wasteRatio) || 0),
        JSON.stringify(Array.isArray(wasteSignals) ? wasteSignals : []),
        errorCode,
        resultPayload ? JSON.stringify(resultPayload) : null,
        nowUtc,
        runId
      );

      this.db.prepare(`
        UPDATE assignments SET status = ?, finished_at_utc = ? WHERE assignment_id = ?
      `).run(nextAssignmentStatus, nowUtc, assignment.assignment_id);

      this.db.prepare(`
        UPDATE tasks
        SET lifecycle_state = ?,
            effect_state = ?,
            head_sha = COALESCE(?, head_sha),
            expected_version = expected_version + 1,
            updated_at_utc = ?
        WHERE task_id = ? AND expected_version = ?
      `).run(nextTaskState, nextEffectState, headSha, nowUtc, task.task_id, task.expected_version);

      if (headSha) {
        this.db.prepare(`
          UPDATE reviews
          SET verdict = 'SUPERSEDED'
          WHERE task_id = ? AND verdict = 'APPROVE' AND head_sha != ?
        `).run(task.task_id, headSha);
      }

      const effectiveCost = validatedActualUsd !== null
        ? validatedActualUsd
        : (Number(costUsdEstimated) || 0);

      const outbox = this.getOutboxByRun(runId);
      if (outbox?.reservation_id) {
        const hasActual = validatedActualUsd !== null;
        settleReservationInTx(this.db, {
          reservationId: outbox.reservation_id,
          actualUsd: validatedActualUsd,
          usageUnknown: !hasActual,
          acceptedOutcome: Boolean(acceptedOutcome),
          nowUtc
        });
        this.db.prepare(`
          UPDATE dispatch_outbox
          SET effect_axis = ?, status = ?, updated_at_utc = ?
          WHERE outbox_id = ?
        `).run(
          succeeded ? 'APPLIED' : (nextEffectState === 'UNKNOWN_PENDING' ? 'INDETERMINATE' : 'NONE'),
          `RUN_${outcome}`,
          nowUtc,
          outbox.outbox_id
        );
      }

      if (task.wave_id && effectiveCost > 0) {
        this.db.prepare(`
          UPDATE waves SET spent_usd = ROUND(spent_usd + ?, 6), updated_at_utc = ? WHERE wave_id = ?
        `).run(effectiveCost, nowUtc, task.wave_id);
      }

      const effectiveEffort = effortLevel || run.effort_level || 'default';
      if (effortLevel) {
        this.db.prepare('UPDATE runs SET effort_level = ? WHERE run_id = ?').run(effectiveEffort, runId);
      }

      const statsRow = recordRunTelemetry(this.db, {
        providerId: run.provider_id,
        modelId: run.model_id,
        channel: run.channel,
        effortLevel: effectiveEffort,
        succeeded,
        firstPass: succeeded && Number(task.revision_count) === 0,
        rework: nextTaskState === 'REWORK',
        scopeViolation: Boolean(scopeViolation),
        oracleFailure: Boolean(oracleFailure),
        timeoutOrCrash,
        tokensIn,
        tokensCached,
        tokensOut,
        costUsd: effectiveCost,
        cacheSavingsUsd,
        durationSec,
        wasteRatio,
        domain,
        domainScore,
        nowUtc
      });

      const evt = appendEvent(this.db, {
        eventId,
        correlationId: task.wave_id || task.task_id,
        taskId: task.task_id,
        runId,
        eventType: 'RUN_COMPLETED',
        payload: {
          outcome,
          nextTaskState,
          providerId: run.provider_id,
          modelId: run.model_id,
          channel: run.channel,
          effectiveCost
        }
      });

      return {
        duplicate: false,
        applied: true,
        run: this.getRun(runId),
        task: this.getTask(task.task_id),
        stats: statsRow,
        eventSeq: evt.seq
      };
    });
  }

  /**
   * Transitions a task strictly according to ALLOWED_TRANSITIONS + CAS expected_version + idempotent eventId.
   */
  transitionTask({
    taskId,
    toState,
    expectedVersion,
    eventId,
    reason = '',
    effectState = null,
    cancelIntent = null,
    headSha = null,
    nowUtc = new Date().toISOString()
  }) {
    if (!TASK_STATES.includes(toState)) {
      throw new ArbiterError('ERR_INVALID_STATE', 400, `Unknown target state "${toState}".`);
    }
    if (!eventId) {
      throw new ArbiterError('ERR_INVALID_EVENT_ID', 400, 'eventId is required.');
    }

    return withImmediateTx(this.db, () => {
      const existingEvent = this.db
        .prepare('SELECT seq FROM events WHERE event_id = ?')
        .get(eventId);
      if (existingEvent) {
        return { duplicate: true, applied: false, task: this.getTask(taskId), eventSeq: existingEvent.seq };
      }

      const task = this.getTask(taskId);
      if (!task) {
        throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${taskId}" not found.`);
      }
      if (expectedVersion !== undefined && Number(task.expected_version) !== Number(expectedVersion)) {
        throw new ArbiterError(
          'ERR_CAS_CONFLICT',
          409,
          `CAS conflict on task "${taskId}": expected ${expectedVersion}, actual ${task.expected_version}.`,
          { taskId, expectedVersion, actualVersion: task.expected_version }
        );
      }

      const allowed = ALLOWED_TRANSITIONS[task.lifecycle_state] || [];
      if (!allowed.includes(toState)) {
        throw new ArbiterError(
          'ERR_INVALID_TRANSITION',
          400,
          `Illegal transition ${task.lifecycle_state} -> ${toState} for task "${taskId}".`,
          { from: task.lifecycle_state, to: toState, allowed }
        );
      }

      const nextCancelEpoch = cancelIntent && cancelIntent !== 'NONE' && cancelIntent !== task.cancel_intent
        ? Number(task.cancel_epoch) + 1
        : Number(task.cancel_epoch);

      this.db.prepare(`
        UPDATE tasks
        SET lifecycle_state = ?,
            effect_state = COALESCE(?, effect_state),
            cancel_intent = COALESCE(?, cancel_intent),
            cancel_epoch = ?,
            head_sha = COALESCE(?, head_sha),
            expected_version = expected_version + 1,
            updated_at_utc = ?
        WHERE task_id = ? AND expected_version = ?
      `).run(
        toState,
        effectState,
        cancelIntent,
        nextCancelEpoch,
        headSha,
        nowUtc,
        taskId,
        task.expected_version
      );

      const evt = appendEvent(this.db, {
        eventId,
        correlationId: task.wave_id || taskId,
        taskId,
        eventType: 'TASK_TRANSITIONED',
        payload: { from: task.lifecycle_state, to: toState, reason }
      });

      return {
        duplicate: false,
        applied: true,
        task: this.getTask(taskId),
        eventSeq: evt.seq
      };
    });
  }

  /**
   * Canonical validator for whether an APPROVE review certifies the current task revision and assignment.
   */
  evaluateReviewValidity(task, latestAssignment, review, { contextIsolated = true } = {}) {
    const threshold = (task?.confidentiality_level === 'C3' || task?.routing_mode === 'LEAD_HYBRID') ? 0.85 : 0.65;
    if (!review || review.verdict !== 'APPROVE') {
      return { valid: false, reason: 'NOT_APPROVED', threshold };
    }
    if (!latestAssignment || review.assignment_id !== latestAssignment.assignment_id || latestAssignment.status === 'EXPIRED') {
      return { valid: false, reason: 'STALE_OR_EXPIRED_ASSIGNMENT', threshold };
    }
    if (!task?.head_sha || !review.head_sha || review.head_sha !== task.head_sha) {
      return { valid: false, reason: 'HEAD_SHA_MISMATCH', threshold };
    }
    if (review.base_sha && task.base_sha && review.base_sha !== task.base_sha) {
      return { valid: false, reason: 'BASE_SHA_MISMATCH', threshold };
    }
    if (!String(review.diff_digest || '').trim()) {
      return { valid: false, reason: 'DIFF_DIGEST_MISSING', threshold };
    }
    const reviewerVendor = String(review.reviewer_vendor_family || '').trim().toLowerCase();
    const authorVendor = String(review.author_vendor_family || '').trim().toLowerCase();
    if (!reviewerVendor || !authorVendor || reviewerVendor === authorVendor) {
      return { valid: false, reason: 'SELF_REVIEW_OR_SAME_VENDOR', threshold };
    }
    if (latestAssignment.provider_id && review.reviewer_provider_id === latestAssignment.provider_id) {
      return { valid: false, reason: 'SAME_PROVIDER_REVIEW', threshold };
    }
    if (contextIsolated === false) {
      return { valid: false, reason: 'CONTEXT_NOT_ISOLATED', threshold };
    }
    const score = Number(review.independence_score);
    if (!Number.isFinite(score) || score < threshold) {
      return { valid: false, reason: 'INDEPENDENCE_SCORE_TOO_LOW', threshold };
    }
    return { valid: true, reason: null, threshold };
  }

  /**
   * Records an independent cross-vendor review (self_review: false enforced even for LEAD_HYBRID).
   */
  recordReview({
    reviewId = `rev-${crypto.randomUUID().slice(0, 10)}`,
    taskId,
    assignmentId,
    reviewerProviderId,
    reviewerModelId,
    reviewerVendorFamily,
    authorVendorFamily,
    independenceScore,
    headSha,
    baseSha = null,
    diffDigest,
    verdict,
    findings = [],
    disagreementNotes = null,
    contextIsolated = true,
    eventId = `review-${reviewId}`,
    nowUtc = new Date().toISOString()
  }) {
    if (!['APPROVE', 'CHANGES_REQUESTED', 'REJECT'].includes(verdict)) {
      throw new ArbiterError('ERR_INVALID_REVIEW_VERDICT', 400, `Unsupported review verdict "${verdict}".`);
    }
    const reviewerVendor = String(reviewerVendorFamily || '').trim().toLowerCase();
    const authorVendor = String(authorVendorFamily || '').trim().toLowerCase();
    if (!reviewerVendor || !authorVendor || reviewerVendor === authorVendor) {
      throw new ArbiterError(
        'ERR_SELF_REVIEW_FORBIDDEN',
        409,
        `Independent cross-vendor review required (author="${authorVendorFamily}", reviewer="${reviewerVendorFamily}").`,
        { authorVendorFamily, reviewerVendorFamily, selfReviewAllowed: false }
      );
    }
    if (!String(diffDigest || '').trim()) {
      throw new ArbiterError('ERR_REVIEW_DIFF_DIGEST_REQUIRED', 400, `Review for task "${taskId}" requires a non-empty diffDigest.`);
    }
    const effectiveBaseSha = baseSha === null || baseSha === undefined || String(baseSha).trim() === ''
      ? null
      : String(baseSha);

    return withImmediateTx(this.db, () => {
      const existingEvent = this.db
        .prepare('SELECT seq, task_id, event_type, payload_json FROM events WHERE event_id = ?')
        .get(eventId);
      if (existingEvent) {
        let prevPayload = {};
        try {
          prevPayload = JSON.parse(existingEvent.payload_json || '{}') || {};
        } catch {
          prevPayload = {};
        }
        const conflict =
          existingEvent.task_id !== taskId ||
          existingEvent.event_type !== 'REVIEW_RECORDED' ||
          prevPayload.verdict !== verdict ||
          prevPayload.reviewerProviderId !== reviewerProviderId ||
          ('assignmentId' in prevPayload && prevPayload.assignmentId !== assignmentId) ||
          ('headSha' in prevPayload && prevPayload.headSha !== headSha) ||
          ('diffDigest' in prevPayload && prevPayload.diffDigest !== diffDigest) ||
          (effectiveBaseSha !== null && 'baseSha' in prevPayload && prevPayload.baseSha !== effectiveBaseSha);
        if (conflict) {
          throw new ArbiterError(
            'ERR_IDEMPOTENCY_CONFLICT',
            409,
            `Event "${eventId}" already exists with conflicting review payload.`,
            { eventId, taskId }
          );
        }
        return {
          duplicate: true,
          applied: false,
          review: this.db.prepare('SELECT * FROM reviews WHERE review_id = ?').get(reviewId),
          task: this.getTask(taskId)
        };
      }

      const task = this.getTask(taskId);
      if (!task) {
        throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${taskId}" not found.`);
      }
      if (task.lifecycle_state !== 'IN_REVIEW') {
        throw new ArbiterError(
          'ERR_INVALID_TRANSITION',
          409,
          `Task "${taskId}" must be IN_REVIEW before recording review (current: "${task.lifecycle_state}").`
        );
      }
      const assignment = this.getAssignment(assignmentId);
      if (!assignment || assignment.task_id !== taskId) {
        throw new ArbiterError('ERR_ASSIGNMENT_NOT_FOUND', 404, `Assignment "${assignmentId}" not found.`);
      }
      const latestAssignment = this.db
        .prepare('SELECT * FROM assignments WHERE task_id = ? ORDER BY attempt_no DESC LIMIT 1')
        .get(taskId);
      if (!latestAssignment || latestAssignment.assignment_id !== assignmentId || assignment.status === 'EXPIRED' || assignment.status === 'SUPERSEDED') {
        throw new ArbiterError(
          'ERR_STALE_ASSIGNMENT',
          409,
          `Assignment "${assignmentId}" is not the active/latest assignment for task "${taskId}".`,
          { taskId, assignmentId, latestAssignmentId: latestAssignment?.assignment_id ?? null }
        );
      }
      if (assignment.provider_id === reviewerProviderId) {
        throw new ArbiterError(
          'ERR_SELF_REVIEW_FORBIDDEN',
          409,
          `Provider "${reviewerProviderId}" cannot review its own assignment.`
        );
      }
      if (!task.head_sha || headSha !== task.head_sha) {
        throw new ArbiterError(
          'ERR_REVIEW_HEAD_SHA_MISMATCH',
          409,
          `Review headSha "${headSha}" does not match current task head_sha "${task.head_sha}".`,
          { taskId, expectedHeadSha: task.head_sha, receivedHeadSha: headSha }
        );
      }
      if (effectiveBaseSha !== null && effectiveBaseSha !== task.base_sha) {
        throw new ArbiterError(
          'ERR_REVIEW_BASE_SHA_MISMATCH',
          409,
          `Review baseSha "${effectiveBaseSha}" does not match current task base_sha "${task.base_sha}".`,
          { taskId, expectedBaseSha: task.base_sha, receivedBaseSha: effectiveBaseSha }
        );
      }
      const storedBaseSha = effectiveBaseSha || task.base_sha;

      const numericScore = Number(independenceScore);
      if (verdict === 'APPROVE') {
        if (contextIsolated !== true) {
          throw new ArbiterError(
            'ERR_REVIEW_CONTEXT_NOT_ISOLATED',
            403,
            `APPROVE review for "${taskId}" requires isolated reviewer context.`
          );
        }
        const validity = this.evaluateReviewValidity(task, latestAssignment, {
          verdict,
          assignment_id: assignmentId,
          head_sha: headSha,
          base_sha: storedBaseSha,
          diff_digest: diffDigest,
          reviewer_vendor_family: reviewerVendorFamily,
          author_vendor_family: authorVendorFamily,
          reviewer_provider_id: reviewerProviderId,
          independence_score: Number.isFinite(numericScore) ? numericScore : -1
        }, { contextIsolated });
        if (!validity.valid) {
          throw new ArbiterError(
            validity.reason === 'INDEPENDENCE_SCORE_TOO_LOW' ? 'ERR_INDEPENDENCE_SCORE_TOO_LOW' : 'ERR_REVIEW_INVALID',
            403,
            `Review cannot qualify for TRAIN_QUEUED (${validity.reason}; score=${numericScore}, threshold=${validity.threshold}).`,
            { taskId, reason: validity.reason, independenceScore: numericScore, threshold: validity.threshold }
          );
        }
      }

      this.db.prepare(`
        INSERT INTO reviews (
          review_id, task_id, assignment_id, reviewer_provider_id, reviewer_model_id,
          reviewer_vendor_family, author_vendor_family, independence_score, head_sha,
          base_sha, diff_digest, verdict, findings_json, disagreement_notes, created_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        reviewId, taskId, assignmentId, reviewerProviderId, reviewerModelId,
        reviewerVendorFamily, authorVendorFamily, Number.isFinite(numericScore) ? numericScore : 0, headSha,
        storedBaseSha, diffDigest, verdict, JSON.stringify(findings), disagreementNotes, nowUtc
      );

      let nextState;
      if (verdict === 'APPROVE') {
        nextState = 'TRAIN_QUEUED';
      } else if (verdict === 'CHANGES_REQUESTED') {
        nextState = Number(task.revision_count) + 1 >= Number(task.max_revisions)
          ? 'NEEDS_OWNER'
          : 'REWORK';
      } else {
        nextState = 'NEEDS_OWNER';
      }

      this.db.prepare(`
        UPDATE tasks
        SET lifecycle_state = ?, expected_version = expected_version + 1, updated_at_utc = ?
        WHERE task_id = ?
      `).run(nextState, nowUtc, taskId);

      appendEvent(this.db, {
        eventId,
        correlationId: task.wave_id || taskId,
        taskId,
        eventType: 'REVIEW_RECORDED',
        payload: {
          reviewId,
          assignmentId,
          verdict,
          reviewerProviderId,
          reviewerModelId,
          headSha,
          baseSha: storedBaseSha,
          diffDigest,
          nextState
        }
      });

      return {
        duplicate: false,
        applied: true,
        review: this.db.prepare('SELECT * FROM reviews WHERE review_id = ?').get(reviewId),
        task: this.getTask(taskId)
      };
    });
  }

  /**
   * Reconciles orphaned STARTING/RUNNING runs on startup or after reboot/SIGKILL crash.
   * Respects LastBootUpTimeUtc, Windows PID+StartTime reuse checks, and preserves PAUSED runs cleanly.
   */
  reconcileOnBoot({
    currentBootId,
    lastBootUpTimeUtc = null,
    isProcessAliveFn = defaultIsProcessAlive,
    verifyPidStartTimeFn = null,
    checkWorktreeEffectFn = defaultCheckWorktreeEffect,
    nowUtc = new Date().toISOString()
  } = {}) {
    return withImmediateTx(this.db, () => {
      const orphanedRuns = this.db
        .prepare("SELECT * FROM runs WHERE state IN ('STARTING', 'RUNNING') ORDER BY created_at_utc ASC")
        .all();

      const lastBootMs = lastBootUpTimeUtc ? Date.parse(lastBootUpTimeUtc) : NaN;
      const reconciled = [];
      for (const run of orphanedRuns) {
        const preSpawnCrash = run.state === 'STARTING';
        const bootIdChanged = Boolean(currentBootId && run.boot_id && run.boot_id !== 'boot-local' && run.boot_id !== currentBootId);
        const pidStartMs = run.os_pid_start_utc ? Date.parse(run.os_pid_start_utc) : NaN;
        const restartedAfterPid = Number.isFinite(lastBootMs) && Number.isFinite(pidStartMs) && lastBootMs > pidStartMs;
        const rebooted = bootIdChanged || restartedAfterPid;

        let alive = false;
        let pidReused = false;
        if (!preSpawnCrash && !rebooted) {
          alive = Boolean(isProcessAliveFn(run));
          if (alive && typeof verifyPidStartTimeFn === 'function' && !verifyPidStartTimeFn(run)) {
            alive = false;
            pidReused = true;
          }
        }
        if (alive) {
          continue;
        }

        const errCode = preSpawnCrash
          ? 'PRE_SPAWN_CRASH'
          : (rebooted ? 'HOST_REBOOT' : (pidReused ? 'PID_REUSED_DEAD' : 'PROCESS_LOST'));

        const task = this.getTask(run.task_id);
        this.db.prepare(`
          UPDATE runs
          SET state = 'UNKNOWN_PROCESS', error_code = ?, finished_at_utc = ?
          WHERE run_id = ?
        `).run(errCode, nowUtc, run.run_id);

        this.db.prepare(`
          UPDATE assignments
          SET status = 'RECONCILING', finished_at_utc = COALESCE(finished_at_utc, ?)
          WHERE assignment_id = ? AND status = 'ACTIVE'
        `).run(nowUtc, run.assignment_id);

        if (task && ['LEASED', 'RUNNING'].includes(task.lifecycle_state)) {
          this.db.prepare(`
            UPDATE tasks
            SET lifecycle_state = 'RECONCILING_UNKNOWN',
                effect_state = 'UNKNOWN_PENDING',
                expected_version = expected_version + 1,
                updated_at_utc = ?
            WHERE task_id = ?
          `).run(nowUtc, task.task_id);
        }

        appendEvent(this.db, {
          eventId: `reconcile-detect-${run.run_id}`,
          correlationId: task?.wave_id || run.task_id,
          taskId: run.task_id,
          runId: run.run_id,
          eventType: 'RUN_CRASH_DETECTED',
          payload: { previousRunState: run.state, preSpawnCrash, rebooted, pidReused, errCode }
        });

        const classification = { kind: 'internal', retryable: false };
        if (!preSpawnCrash) {
          appendEvent(this.db, {
            eventId: `reconcile-agent-err-${run.run_id}`,
            correlationId: task?.wave_id || run.task_id,
            taskId: run.task_id,
            runId: run.run_id,
            eventType: 'AGENT_ERROR_EVENT',
            payload: {
              recovery_reason: 'server_restart',
              classification,
              errCode
            }
          });
        }

        const effect = checkWorktreeEffectFn(task, run) || { noEffectProven: false };
        const finalState = effect.noEffectProven ? 'QUEUED' : 'NEEDS_OWNER';
        const finalEffectState = effect.noEffectProven ? 'NO_EFFECT_PROVEN' : 'UNCONFIRMED_EFFECT';

        this.db.prepare(`
          UPDATE tasks
          SET lifecycle_state = ?,
              effect_state = ?,
              expected_version = expected_version + 1,
              updated_at_utc = ?
          WHERE task_id = ?
        `).run(finalState, finalEffectState, nowUtc, run.task_id);

        const outbox = this.getOutboxByRun(run.run_id);
        if (outbox) {
          this.db.prepare(`
            UPDATE dispatch_outbox
            SET effect_axis = ?,
                status = ?,
                recovery_reason = ?,
                classification_json = ?,
                updated_at_utc = ?
            WHERE outbox_id = ?
          `).run(
            effect.noEffectProven ? 'NONE' : 'INDETERMINATE',
            effect.noEffectProven ? 'RECONCILED_NO_EFFECT' : 'RECONCILED_NEEDS_OWNER',
            'server_restart',
            JSON.stringify(classification),
            nowUtc,
            outbox.outbox_id
          );

          if (outbox.reservation_id) {
            if (effect.noEffectProven) {
              releaseReservationNoEffectInTx(this.db, { reservationId: outbox.reservation_id, nowUtc });
            } else {
              recordIncrementalSpend(this.db, { reservationId: outbox.reservation_id, usageUnknown: true, nowUtc });
            }
          }
        }

        appendEvent(this.db, {
          eventId: `reconcile-resolve-${run.run_id}`,
          correlationId: task?.wave_id || run.task_id,
          taskId: run.task_id,
          runId: run.run_id,
          eventType: effect.noEffectProven ? 'RECONCILE_REQUEUED' : 'RECONCILE_NEEDS_OWNER',
          payload: { finalState, finalEffectState, reason: effect.reason || null, pidReused, rebooted }
        });

        reconciled.push({
          runId: run.run_id,
          taskId: run.task_id,
          previousRunState: run.state,
          finalState,
          finalEffectState,
          recoveryReason: preSpawnCrash ? null : 'server_restart'
        });
      }

      return {
        inspectedCount: orphanedRuns.length,
        reconciledCount: reconciled.length,
        reconciled
      };
    });
  }

  /**
   * Computes truth-derived task state from underlying runs/reviews/train rows and detects state drift.
   */
  computeDerivedTaskStatus(taskId) {
    const task = this.getTask(taskId);
    if (!task) {
      throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${taskId}" not found.`);
    }

    const latestAssignment = this.db
      .prepare('SELECT * FROM assignments WHERE task_id = ? ORDER BY attempt_no DESC LIMIT 1')
      .get(taskId) ?? null;
    const latestRun = this.db
      .prepare('SELECT * FROM runs WHERE task_id = ? ORDER BY created_at_utc DESC LIMIT 1')
      .get(taskId) ?? null;
    const latestReview = this.db
      .prepare('SELECT * FROM reviews WHERE task_id = ? ORDER BY created_at_utc DESC, rowid DESC LIMIT 1')
      .get(taskId) ?? null;
    const latestTrain = this.db
      .prepare("SELECT * FROM merge_train WHERE task_id = ? AND status != 'SUPERSEDED' ORDER BY position DESC LIMIT 1")
      .get(taskId) ?? null;

    const reviewEval = latestReview ? this.evaluateReviewValidity(task, latestAssignment, latestReview) : null;
    let derivedState = task.lifecycle_state;
    if (latestTrain) {
      if (latestTrain.status === 'MERGED') derivedState = 'MERGED';
      else if (latestTrain.status === 'READY_FOR_OWNER') derivedState = 'READY_FOR_OWNER';
      else if (latestTrain.status === 'FAILED_BISECTED') derivedState = 'REWORK';
      else if (['WAITING', 'TESTING', 'PASSED'].includes(latestTrain.status)) derivedState = 'TRAIN_QUEUED';
    } else if (latestReview && latestReview.verdict !== 'SUPERSEDED' && (!latestAssignment || latestReview.assignment_id === latestAssignment.assignment_id)) {
      if (latestReview.verdict === 'APPROVE') {
        if (reviewEval?.valid) derivedState = 'TRAIN_QUEUED';
      } else if (latestReview.verdict === 'CHANGES_REQUESTED') derivedState = 'REWORK';
      else if (latestReview.verdict === 'REJECT') derivedState = 'NEEDS_OWNER';
    } else if (latestRun && (!latestAssignment || latestRun.assignment_id === latestAssignment.assignment_id)) {
      if (latestRun.state === 'STARTING' || latestRun.state === 'RUNNING') {
        derivedState = 'RUNNING';
      } else if (latestRun.state === 'PAUSED') {
        derivedState = 'PAUSED';
      } else if (latestRun.state === 'SUCCEEDED' && ['LEASED', 'RUNNING', 'VERIFYING'].includes(task.lifecycle_state)) {
        derivedState = 'VERIFYING';
      } else if (['TIMED_OUT', 'UNKNOWN_PROCESS'].includes(latestRun.state)) {
        derivedState = task.effect_state === 'NO_EFFECT_PROVEN'
          ? 'QUEUED'
          : (task.effect_state === 'UNCONFIRMED_EFFECT' ? 'NEEDS_OWNER' : 'RECONCILING_UNKNOWN');
      } else if (['FAILED', 'KILLED', 'INTERRUPTED'].includes(latestRun.state)) {
        derivedState = Number(task.revision_count) + 1 >= Number(task.max_revisions) ? 'NEEDS_OWNER' : 'REWORK';
      }
    }

    return {
      taskId,
      persistedState: task.lifecycle_state,
      derivedState,
      driftDetected: derivedState !== task.lifecycle_state,
      latestAssignmentStatus: latestAssignment?.status ?? null,
      latestRunState: latestRun?.state ?? null,
      latestReviewVerdict: latestReview?.verdict ?? null,
      latestReviewValid: reviewEval ? reviewEval.valid : null,
      latestReviewInvalidReason: reviewEval && !reviewEval.valid ? reviewEval.reason : null,
      latestTrainStatus: latestTrain?.status ?? null
    };
  }
}
