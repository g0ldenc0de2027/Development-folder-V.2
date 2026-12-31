import crypto from 'node:crypto';
import {
  ACTIVE_TASK_STATES,
  CHANNELS,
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
  settleReservationInTx
} from './budget-tx.mjs';
import { recordPilotSubmission } from './pilot-parser.mjs';

const LEASE_EXTEND_DRIFT_MS = 30_000;

import {
  computeCurrentBootId,
  computeLastBootUpTimeUtc,
  defaultVerifyPidStartTime,
  recordFailureTelemetry,
  findUnresolvedEffectsForTask,
  normalizeRelPath,
  writeSetsOverlap,
  parseJsonArray,
  parseJsonArrayStrict,
  addSecondsIso,
} from './state-machine-helpers.mjs';
export {
  computeCurrentBootId,
  computeLastBootUpTimeUtc,
  defaultVerifyPidStartTime,
  normalizeRelPath,
  writeSetsOverlap,
};
import { attachArbiterLifecycleMethods } from './state-machine-lifecycle.mjs';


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
    forceTakeover = false,
    nowUtc = new Date().toISOString()
  }) {
    if (!principalId || !bootId) {
      throw new ArbiterError('ERR_INVALID_LEASE_ARGS', 400, 'principalId and bootId are required.');
    }
    const startUtc = pidStartUtc || nowUtc;
    const expiresUtc = addSecondsIso(nowUtc, Math.max(5, Number(ttlSec) || 60));

    return withImmediateTx(this.db, () => {
      const existing = this.getCoordinatorLease();
      if (existing && !forceTakeover && existing.principal_id !== principalId) {
        const existingExpMs = Date.parse(existing.expires_utc);
        const nowMs = Date.parse(nowUtc);
        if (!(Number.isFinite(existingExpMs) && Number.isFinite(nowMs)) || existingExpMs > nowMs) {
          throw new ArbiterError(
            'ERR_COORDINATOR_LEASE_HELD',
            409,
            `Coordinator lease is held by "${existing.principal_id}" until ${existing.expires_utc}.`,
            { heldBy: existing.principal_id, expiresUtc: existing.expires_utc, leaseEpoch: Number(existing.lease_epoch) }
          );
        }
      }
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
    bootId = null,
    pid = null,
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
      if (existing.boot_id && typeof bootId === 'string' && bootId && existing.boot_id !== bootId) {
        throw new ArbiterError('ERR_STALE_LEASE_BOOT_ID', 409, 'Coordinator lease boot_id mismatch.');
      }
      if (existing.pid && Number.isInteger(pid) && pid > 0 && Number(existing.pid) !== pid) {
        throw new ArbiterError('ERR_STALE_LEASE_PID', 409, 'Coordinator lease pid mismatch.');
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
      const existingWriteSet = parseJsonArrayStrict(row.write_set_json, `tasks(${row.task_id}).write_set_json`, { required: true });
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
      const computedCardHash = computeCardHash({
        taskId,
        projectId: task.project_id,
        specEpoch: task.spec_epoch,
        baseSha: task.base_sha,
        writeSet: parseJsonArrayStrict(task.write_set_json, `tasks(${taskId}).write_set_json`, { required: true })
      });
      const resolvedCardHash = cardHash || permitRow?.card_hash || computedCardHash;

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

      if (cardHash) {
        const matchesPermit = Boolean(permitRow?.card_hash && cardHash === permitRow.card_hash);
        const matchesComputed = cardHash === computedCardHash;
        if (!matchesPermit && !matchesComputed) {
          throw new ArbiterError('ERR_PERMIT_CARD_HASH_MISMATCH', 409, 'Supplied cardHash does not match permit or computed task card hash.');
        }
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
            if (pausedOutbox.effect_axis === 'NONE') {
              releaseReservationNoEffectInTx(this.db, { reservationId: pausedOutbox.reservation_id, nowUtc });
            } else {
              settleReservationInTx(this.db, { reservationId: pausedOutbox.reservation_id, usageUnknown: true, nowUtc });
            }
          }
          if (pausedOutbox) {
            this.db.prepare("UPDATE dispatch_outbox SET status = 'RESUMED_SUPERSEDED', updated_at_utc = ? WHERE outbox_id = ?")
              .run(nowUtc, pausedOutbox.outbox_id);
          }
        }
      }

      const unresolvedEffects = findUnresolvedEffectsForTask(this.db, taskId);
      if (
        unresolvedEffects.length > 0
        || ['UNKNOWN_PENDING', 'INDETERMINATE', 'UNCONFIRMED_EFFECT'].includes(task.effect_state)
        || task.lifecycle_state === 'RECONCILING_UNKNOWN'
      ) {
        throw new ArbiterError(
          'ERR_INDETERMINATE_EFFECT_BLOCKS_RETRY',
          409,
          `Task "${taskId}" has unresolved external effect debt (effect_state="${task.effect_state}", pending=${unresolvedEffects.length}) and cannot retry until resolved.`,
          {
            taskId,
            effectState: task.effect_state,
            lifecycleState: task.lifecycle_state,
            unresolvedEffects: unresolvedEffects.map((e) => ({
              outboxId: e.outbox_id,
              operationKey: e.operation_key,
              runId: e.run_id,
              effectAxis: e.effect_axis,
              status: e.status
            }))
          }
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

      const writeSet = parseJsonArrayStrict(task.write_set_json, `tasks(${taskId}).write_set_json`, { required: true });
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
      this.db.prepare(`
        UPDATE reviews SET verdict = 'SUPERSEDED'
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
        SET status = 'RECONCILING', finished_at_utc = ?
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

      recordFailureTelemetry(this.db, run, false, nowUtc);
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
      if (!['STARTING', 'RUNNING'].includes(run.state)) {
        throw new ArbiterError('ERR_INVALID_TRANSITION', 409, `Cannot timeout run "${runId}" from terminal/non-active state "${run.state}".`);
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

      recordFailureTelemetry(this.db, run, true, nowUtc);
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
   * Opens a new Revision (separate from Attempt) when goal, acceptance criteria, or spec_epoch change.
   * Preserves unresolved external effect debt (Audit A3 O01) across revisions.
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
      const activeEffects = this.db.prepare(`
        SELECT o.outbox_id, o.reservation_id, r.assignment_id, res.state AS reservation_state
        FROM runs r JOIN dispatch_outbox o ON o.run_id = r.run_id
        LEFT JOIN reservations res ON res.reservation_id = o.reservation_id
        WHERE r.task_id = ? AND r.state IN ('STARTING', 'RUNNING', 'PAUSED')
          AND o.effect_axis IN ('POSSIBLE', 'INDETERMINATE')
      `).all(taskId);
      for (const outbox of activeEffects) {
        this.db.prepare(`
          UPDATE dispatch_outbox SET effect_axis = 'INDETERMINATE', status = 'INDETERMINATE',
            recovery_reason = 'revision_superseded', updated_at_utc = ? WHERE outbox_id = ?
        `).run(nowUtc, outbox.outbox_id);
        this.db.prepare(`
          UPDATE assignments SET status = 'RECONCILING', finished_at_utc = COALESCE(finished_at_utc, ?)
          WHERE assignment_id = ?
        `).run(nowUtc, outbox.assignment_id);
        if (outbox.reservation_id && outbox.reservation_state === 'ACTIVE') {
          settleReservationInTx(this.db, { reservationId: outbox.reservation_id, usageUnknown: true, nowUtc });
        }
      }
      const unresolvedEffects = findUnresolvedEffectsForTask(this.db, taskId);
      const unresolvedAssignmentIds = new Set(unresolvedEffects.map((e) => e.assignment_id));

      this.db.prepare(`
        UPDATE runs
        SET state = 'INTERRUPTED', error_code = 'REVISION_SUPERSEDED', finished_at_utc = COALESCE(finished_at_utc, ?)
        WHERE task_id = ? AND state IN ('STARTING', 'RUNNING', 'PAUSED')
      `).run(nowUtc, taskId);

      // Preserve RECONCILING assignments that still carry unresolved external effect debt.
      const candidateAssignments = this.db.prepare(`
        SELECT assignment_id, status FROM assignments
        WHERE task_id = ? AND status IN ('CREATED', 'ACTIVE', 'RECONCILING')
      `).all(taskId);
      for (const asgn of candidateAssignments) {
        if (asgn.status === 'RECONCILING' && unresolvedAssignmentIds.has(asgn.assignment_id)) {
          continue;
        }
        this.db.prepare(`
          UPDATE assignments
          SET status = 'SUPERSEDED', finished_at_utc = COALESCE(finished_at_utc, ?)
          WHERE assignment_id = ?
        `).run(nowUtc, asgn.assignment_id);
      }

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
        payload: {
          oldSpecEpoch,
          newSpecEpoch: targetEpoch,
          revisionNo: nextRevision,
          reason,
          unresolvedEffectCount: unresolvedEffects.length,
          unresolvedOperationKeys: unresolvedEffects.map((e) => e.operation_key)
        }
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
      const unresolvedLease = findUnresolvedEffectsForTask(this.db, taskId);
      if (
        unresolvedLease.length > 0
        || ['UNKNOWN_PENDING', 'INDETERMINATE', 'UNCONFIRMED_EFFECT'].includes(task.effect_state)
        || task.lifecycle_state === 'RECONCILING_UNKNOWN'
      ) {
        throw new ArbiterError(
          'ERR_INDETERMINATE_EFFECT_BLOCKS_RETRY',
          409,
          `Task "${taskId}" has unresolved external effect debt and cannot be leased until resolved.`,
          {
            taskId,
            effectState: task.effect_state,
            unresolvedCount: unresolvedLease.length
          }
        );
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

      const writeSet = parseJsonArrayStrict(task.write_set_json, `tasks(${taskId}).write_set_json`, { required: true });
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
        UPDATE reviews SET verdict = 'SUPERSEDED'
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
}

attachArbiterLifecycleMethods(ArbiterLedger.prototype);
