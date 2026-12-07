import crypto from 'node:crypto';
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
  openLedgerDb,
  verifyHashChain,
  withImmediateTx
} from './db.mjs';
import {
  getModelTelemetryStats,
  recordRunTelemetry,
  upsertProviderHealth
} from './telemetry-store.mjs';

const LEASE_EXTEND_DRIFT_MS = 30_000;

/**
 * Normalizes a repository-relative path for deterministic write_set collision checks.
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeRelPath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  let norm = rawPath.trim().replaceAll('\\', '/');
  while (norm.startsWith('./')) {
    norm = norm.slice(2);
  }
  norm = norm.replace(/\/+/g, '/').replace(/^\/+/, '');
  if (norm.length > 1 && norm.endsWith('/')) {
    norm = norm.slice(0, -1);
  }
  return norm.toLowerCase();
}

function pathsOverlap(normA, normB) {
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  if (normA === '.' || normB === '.' || normA === '*' || normB === '*') return true;
  return normA.startsWith(`${normB}/`) || normB.startsWith(`${normA}/`);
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

  getStatus() {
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
      hashChain: this.verifyChain()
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

      // Supersede any stale active assignments for this task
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
        costUsdActual !== null && costUsdActual !== undefined ? Number(costUsdActual) : null,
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

      const effectiveCost = costUsdActual !== null && costUsdActual !== undefined
        ? Number(costUsdActual)
        : (Number(costUsdEstimated) || 0);

      if (task.wave_id && effectiveCost > 0) {
        this.db.prepare(`
          UPDATE waves SET spent_usd = ROUND(spent_usd + ?, 6), updated_at_utc = ? WHERE wave_id = ?
        `).run(effectiveCost, nowUtc, task.wave_id);
      }

      const statsRow = recordRunTelemetry(this.db, {
        providerId: run.provider_id,
        modelId: run.model_id,
        channel: run.channel,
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
    diffDigest,
    verdict,
    findings = [],
    disagreementNotes = null,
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

    return withImmediateTx(this.db, () => {
      const existingEvent = this.db.prepare('SELECT seq FROM events WHERE event_id = ?').get(eventId);
      if (existingEvent) {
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
      if (assignment.provider_id === reviewerProviderId) {
        throw new ArbiterError(
          'ERR_SELF_REVIEW_FORBIDDEN',
          409,
          `Provider "${reviewerProviderId}" cannot review its own assignment.`
        );
      }

      this.db.prepare(`
        INSERT INTO reviews (
          review_id, task_id, assignment_id, reviewer_provider_id, reviewer_model_id,
          reviewer_vendor_family, author_vendor_family, independence_score, head_sha,
          diff_digest, verdict, findings_json, disagreement_notes, created_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        reviewId, taskId, assignmentId, reviewerProviderId, reviewerModelId,
        reviewerVendorFamily, authorVendorFamily, Number(independenceScore) || 0, headSha,
        diffDigest, verdict, JSON.stringify(findings), disagreementNotes, nowUtc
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
        payload: { reviewId, verdict, reviewerProviderId, reviewerModelId, nextState }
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
   * Reconciles orphaned STARTING/RUNNING runs on startup or after reboot/crash.
   */
  reconcileOnBoot({
    currentBootId,
    isProcessAliveFn = defaultIsProcessAlive,
    checkWorktreeEffectFn = defaultCheckWorktreeEffect,
    nowUtc = new Date().toISOString()
  } = {}) {
    return withImmediateTx(this.db, () => {
      const orphanedRuns = this.db
        .prepare("SELECT * FROM runs WHERE state IN ('STARTING', 'RUNNING') ORDER BY created_at_utc ASC")
        .all();

      const reconciled = [];
      for (const run of orphanedRuns) {
        const preSpawnCrash = run.state === 'STARTING';
        const rebooted = Boolean(currentBootId && run.boot_id && run.boot_id !== currentBootId);
        const alive = preSpawnCrash || rebooted ? false : Boolean(isProcessAliveFn(run));
        if (alive) {
          continue;
        }

        const task = this.getTask(run.task_id);
        this.db.prepare(`
          UPDATE runs
          SET state = 'UNKNOWN_PROCESS', error_code = ?, finished_at_utc = ?
          WHERE run_id = ?
        `).run(preSpawnCrash ? 'PRE_SPAWN_CRASH' : (rebooted ? 'HOST_REBOOT' : 'PROCESS_LOST'), nowUtc, run.run_id);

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
          payload: { previousRunState: run.state, preSpawnCrash, rebooted }
        });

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

        appendEvent(this.db, {
          eventId: `reconcile-resolve-${run.run_id}`,
          correlationId: task?.wave_id || run.task_id,
          taskId: run.task_id,
          runId: run.run_id,
          eventType: effect.noEffectProven ? 'RECONCILE_REQUEUED' : 'RECONCILE_NEEDS_OWNER',
          payload: { finalState, finalEffectState, reason: effect.reason || null }
        });

        reconciled.push({
          runId: run.run_id,
          taskId: run.task_id,
          previousRunState: run.state,
          finalState,
          finalEffectState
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
      .prepare('SELECT * FROM reviews WHERE task_id = ? ORDER BY created_at_utc DESC LIMIT 1')
      .get(taskId) ?? null;
    const latestTrain = this.db
      .prepare('SELECT * FROM merge_train WHERE task_id = ? ORDER BY position DESC LIMIT 1')
      .get(taskId) ?? null;

    let derivedState = task.lifecycle_state;
    if (latestTrain) {
      if (latestTrain.status === 'MERGED') derivedState = 'MERGED';
      else if (latestTrain.status === 'READY_FOR_OWNER') derivedState = 'READY_FOR_OWNER';
      else if (latestTrain.status === 'FAILED_BISECTED') derivedState = 'REWORK';
      else if (['WAITING', 'TESTING', 'PASSED'].includes(latestTrain.status)) derivedState = 'TRAIN_QUEUED';
    } else if (latestReview && (!latestAssignment || latestReview.assignment_id === latestAssignment.assignment_id)) {
      if (latestReview.verdict === 'APPROVE') derivedState = 'TRAIN_QUEUED';
      else if (latestReview.verdict === 'CHANGES_REQUESTED') derivedState = 'REWORK';
      else if (latestReview.verdict === 'REJECT') derivedState = 'NEEDS_OWNER';
    } else if (latestRun && (!latestAssignment || latestRun.assignment_id === latestAssignment.assignment_id)) {
      if (latestRun.state === 'STARTING' || latestRun.state === 'RUNNING') {
        derivedState = 'RUNNING';
      } else if (latestRun.state === 'SUCCEEDED' && ['LEASED', 'RUNNING', 'VERIFYING'].includes(task.lifecycle_state)) {
        derivedState = 'VERIFYING';
      } else if (['TIMED_OUT', 'UNKNOWN_PROCESS'].includes(latestRun.state)) {
        derivedState = task.effect_state === 'NO_EFFECT_PROVEN'
          ? 'QUEUED'
          : (task.effect_state === 'UNCONFIRMED_EFFECT' ? 'NEEDS_OWNER' : 'RECONCILING_UNKNOWN');
      } else if (['FAILED', 'KILLED'].includes(latestRun.state)) {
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
      latestTrainStatus: latestTrain?.status ?? null
    };
  }
}
